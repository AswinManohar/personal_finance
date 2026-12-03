"""Unit tests for api.routers.gmail endpoints and sync idempotency."""

from __future__ import annotations

import base64
import os
import sys
import time
from typing import Any
from urllib.parse import parse_qs, urlparse
import uuid

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from cryptography.fernet import Fernet
from fastapi import FastAPI
from fastapi.testclient import TestClient
import httpx
import pytest

from api.dependencies import get_current_user_id
from api.gmail.crypto import decrypt_token, encrypt_token, sign_oauth_state, verify_oauth_state
import api.routers.gmail as gmail_router


def _b64url(text: str) -> str:
    return base64.urlsafe_b64encode(text.encode("utf-8")).rstrip(b"=").decode("ascii")


# --- Minimal in-memory Supabase fake ------------------------------------------


class _FakeTableQuery:
    def __init__(self, store: dict[str, list[dict[str, Any]]], table: str, missing_tables: set[str]):
        self._store = store
        self._table = table
        self._missing_tables = missing_tables
        self._op = "select"
        self._cols: list[str] | None = None
        self._filters: list[tuple[str, Any]] = []
        self._payload: Any = None
        self._on_conflict: list[str] = []
        self._ignore_duplicates = False
        self._order_col: str | None = None
        self._order_desc = False
        self._limit: int | None = None

    def select(self, columns: str = "*"):
        self._op = "select"
        if columns != "*":
            self._cols = [c.strip() for c in columns.split(",")]
        return self

    def insert(self, data: Any):
        self._op = "insert"
        self._payload = data
        return self

    def upsert(
        self,
        data: Any,
        *,
        on_conflict: str = "",
        ignore_duplicates: bool = False,
        **_kwargs,
    ):
        self._op = "upsert"
        self._payload = data
        self._on_conflict = [c.strip() for c in on_conflict.split(",") if c.strip()]
        self._ignore_duplicates = ignore_duplicates
        return self

    def update(self, data: dict[str, Any]):
        self._op = "update"
        self._payload = data
        return self

    def delete(self):
        self._op = "delete"
        return self

    def eq(self, key: str, value: Any):
        self._filters.append((key, value))
        return self

    def order(self, column: str, *, desc: bool = False):
        self._order_col = column
        self._order_desc = desc
        return self

    def limit(self, count: int):
        self._limit = count
        return self

    def _matches(self, row: dict[str, Any]) -> bool:
        return all(row.get(k) == v for k, v in self._filters)

    def _project(self, row: dict[str, Any]) -> dict[str, Any]:
        if self._cols is None:
            return dict(row)
        return {k: row.get(k) for k in self._cols if k in row}

    def execute(self):
        if self._table in self._missing_tables:
            raise RuntimeError(
                f"Could not find the table 'public.{self._table}' in the schema cache (PGRST205)"
            )

        rows = self._store.setdefault(self._table, [])

        if self._op == "select":
            matched = [r for r in rows if self._matches(r)]
            if self._order_col:
                matched.sort(key=lambda r: r.get(self._order_col) or "", reverse=self._order_desc)
            if self._limit is not None:
                matched = matched[: self._limit]
            return type("Resp", (), {"data": [self._project(r) for r in matched]})()

        if self._op == "insert":
            items = self._payload if isinstance(self._payload, list) else [self._payload]
            inserted = []
            for item in items:
                record = dict(item)
                record.setdefault("id", str(uuid.uuid4()))
                if self._table == "user_expenses":
                    record.setdefault("created_at", "2026-12-01T12:00:00+00:00")
                    record.setdefault("deleted", False)
                rows.append(record)
                inserted.append(dict(record))
            return type("Resp", (), {"data": inserted})()

        if self._op == "upsert":
            items = self._payload if isinstance(self._payload, list) else [self._payload]
            returned = []
            for item in items:
                existing = None
                if self._on_conflict:
                    for candidate in rows:
                        if all(candidate.get(col) == item.get(col) for col in self._on_conflict):
                            existing = candidate
                            break
                if existing is not None:
                    if self._ignore_duplicates:
                        continue
                    existing.update(item)
                    returned.append(dict(existing))
                else:
                    record = dict(item)
                    record.setdefault("id", str(uuid.uuid4()))
                    if self._table == "gmail_connections":
                        record.setdefault("watermark_ms", 0)
                        record.setdefault("seen_message_ids", [])
                    rows.append(record)
                    returned.append(dict(record))
            return type("Resp", (), {"data": returned})()

        if self._op == "update":
            updated = []
            for row in rows:
                if self._matches(row):
                    row.update(self._payload)
                    updated.append(dict(row))
            return type("Resp", (), {"data": updated})()

        if self._op == "delete":
            kept = []
            deleted = []
            for row in rows:
                if self._matches(row):
                    deleted.append(dict(row))
                else:
                    kept.append(row)
            self._store[self._table] = kept
            return type("Resp", (), {"data": deleted})()

        raise AssertionError(f"Unsupported op {self._op}")


class FakeSupabase:
    def __init__(self, *, missing_tables: set[str] | None = None):
        self.tables: dict[str, list[dict[str, Any]]] = {
            "gmail_connections": [],
            "gmail_pending_captures": [],
            "user_expenses": [],
        }
        self.missing_tables: set[str] = set(missing_tables or set())

    def table(self, name: str) -> _FakeTableQuery:
        return _FakeTableQuery(self.tables, name, self.missing_tables)


# --- Local test FastAPI app mounting ONLY gmail.router ------------------------


def _make_app(fake_db: FakeSupabase, transport: httpx.MockTransport | None = None) -> FastAPI:
    app = FastAPI()
    app.include_router(gmail_router.router, prefix="/api")
    app.dependency_overrides[get_current_user_id] = lambda: "user-1"

    async def _http_dep():
        active_transport = transport or httpx.MockTransport(lambda req: httpx.Response(500))
        async with httpx.AsyncClient(transport=active_transport) as client:
            yield client

    app.dependency_overrides[gmail_router.get_gmail_http_client] = _http_dep
    return app


@pytest.fixture
def env_key(monkeypatch):
    key = Fernet.generate_key().decode("ascii")
    monkeypatch.setenv("GOOGLE_OAUTH_CLIENT_ID", "test-client-id")
    monkeypatch.setenv("GOOGLE_OAUTH_CLIENT_SECRET", "test-client-secret")
    monkeypatch.setenv("GOOGLE_OAUTH_REDIRECT_URI", "https://cashflow.example/api/gmail/oauth/callback")
    monkeypatch.setenv("GMAIL_TOKEN_ENCRYPTION_KEY", key)
    return key


def _clear_oauth_env(monkeypatch):
    for var in (
        "GOOGLE_OAUTH_CLIENT_ID",
        "GOOGLE_OAUTH_CLIENT_SECRET",
        "GOOGLE_OAUTH_REDIRECT_URI",
        "GMAIL_TOKEN_ENCRYPTION_KEY",
    ):
        monkeypatch.delenv(var, raising=False)


# --- OAuth start & callback tests ---------------------------------------------


def test_oauth_start_unconfigured_returns_503(monkeypatch):
    _clear_oauth_env(monkeypatch)
    fake_db = FakeSupabase()
    monkeypatch.setattr(gmail_router, "get_supabase_for_gmail", lambda: fake_db)
    client = TestClient(_make_app(fake_db))

    resp = client.post("/api/gmail/oauth/start", json={"owner": "partner"})
    assert resp.status_code == 503
    assert resp.json()["detail"]["code"] == "GMAIL_OAUTH_NOT_CONFIGURED"

    sync_resp = client.post("/api/gmail/sync")
    assert sync_resp.status_code == 503
    assert sync_resp.json()["detail"]["code"] == "GMAIL_OAUTH_NOT_CONFIGURED"

    conns_resp = client.get("/api/gmail/connections")
    assert conns_resp.status_code == 200
    assert conns_resp.json() == {"configured": False, "connections": []}


def test_oauth_start_configured_and_return_to_validation(monkeypatch, env_key):
    fake_db = FakeSupabase()
    monkeypatch.setattr(gmail_router, "get_supabase_for_gmail", lambda: fake_db)
    client = TestClient(_make_app(fake_db))

    bad = client.post(
        "/api/gmail/oauth/start",
        json={"owner": "me", "return_to": "javascript:alert(1)"},
    )
    assert bad.status_code == 400

    # Unallowlisted external origin and userinfo-bearing URLs must be rejected with 400.
    evil = client.post(
        "/api/gmail/oauth/start",
        json={"owner": "me", "return_to": "https://evil.example/steal"},
    )
    assert evil.status_code == 400
    assert evil.json()["detail"]["code"] == "INVALID_RETURN_TO"

    userinfo = client.post(
        "/api/gmail/oauth/start",
        json={"owner": "me", "return_to": "https://cashflow.example@evil.example/steal"},
    )
    assert userinfo.status_code == 400
    assert userinfo.json()["detail"]["code"] == "INVALID_RETURN_TO"

    # Extra origins configured via ALLOWED_OAUTH_RETURN_ORIGINS are accepted.
    monkeypatch.setenv("ALLOWED_OAUTH_RETURN_ORIGINS", "https://custom-app.example")
    allowed_extra = client.post(
        "/api/gmail/oauth/start",
        json={"owner": "me", "return_to": "https://custom-app.example/settings"},
    )
    assert allowed_extra.status_code == 200
    monkeypatch.delenv("ALLOWED_OAUTH_RETURN_ORIGINS", raising=False)

    resp = client.post(
        "/api/gmail/oauth/start",
        json={"owner": "partner", "return_to": "https://cashflow.example/data"},
    )
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["owner"] == "partner"

    parsed = urlparse(body["auth_url"])
    params = parse_qs(parsed.query)
    assert parsed.netloc == "accounts.google.com"
    assert params["access_type"] == ["offline"]
    assert params["prompt"] == ["consent"]
    assert params["scope"] == ["https://www.googleapis.com/auth/gmail.readonly email"]

    state_payload = verify_oauth_state(params["state"][0], env_key)
    assert state_payload["user_key"] == "user-1"
    assert state_payload["owner"] == "partner"
    assert state_payload["return_to"] == "https://cashflow.example/data"


def test_oauth_callback_upserts_encrypted_token_and_redirects_or_renders_html(monkeypatch, env_key):
    fake_db = FakeSupabase()
    monkeypatch.setattr(gmail_router, "get_supabase_for_gmail", lambda: fake_db)

    def handler(request: httpx.Request) -> httpx.Response:
        if str(request.url) == "https://oauth2.googleapis.com/token":
            return httpx.Response(
                200,
                json={
                    "access_token": "ya29.access",
                    "refresh_token": "1//0g-partner-refresh",
                    "expires_in": 3600,
                },
            )
        if str(request.url) == "https://gmail.googleapis.com/gmail/v1/users/me/profile":
            assert request.headers["Authorization"] == "Bearer ya29.access"
            return httpx.Response(200, json={"emailAddress": "partner@gmail.com"})
        return httpx.Response(404)

    app = _make_app(fake_db, httpx.MockTransport(handler))
    client = TestClient(app)

    # 1. With return_to -> 302 redirect with ?gmail_connected=partner
    state_with_redirect = sign_oauth_state(
        {"user_key": "user-1", "owner": "partner", "return_to": "https://cashflow.example/?tab=data"},
        env_key,
    )
    resp = client.get(
        "/api/gmail/oauth/callback",
        params={"code": "auth-code-1", "state": state_with_redirect},
        follow_redirects=False,
    )
    assert resp.status_code == 302
    assert resp.headers["location"] == "https://cashflow.example/?tab=data&gmail_connected=partner"

    assert len(fake_db.tables["gmail_connections"]) == 1
    stored = fake_db.tables["gmail_connections"][0]
    assert stored["email"] == "partner@gmail.com"
    assert stored["encrypted_refresh_token"] != "1//0g-partner-refresh"
    assert decrypt_token(stored["encrypted_refresh_token"], env_key) == "1//0g-partner-refresh"

    # 2. Without return_to (copied link opened on phone) -> 200 HTML page, upserts same slot cleanly
    state_no_redirect = sign_oauth_state(
        {"user_key": "user-1", "owner": "partner", "return_to": ""},
        env_key,
    )
    html_resp = client.get(
        "/api/gmail/oauth/callback",
        params={"code": "auth-code-2", "state": state_no_redirect},
    )
    assert html_resp.status_code == 200
    assert "text/html" in html_resp.headers["content-type"]
    assert "partner@gmail.com" in html_resp.text
    assert len(fake_db.tables["gmail_connections"]) == 1

    # 3. Google ?error=access_denied redirects with ?gmail_error=access_denied
    err_resp = client.get(
        "/api/gmail/oauth/callback",
        params={"error": "access_denied", "state": state_with_redirect},
        follow_redirects=False,
    )
    assert err_resp.status_code == 302
    assert "gmail_error=access_denied" in err_resp.headers["location"]

    # 4. Tampered or expired state -> 400
    bad_resp = client.get(
        "/api/gmail/oauth/callback",
        params={"code": "x", "state": state_no_redirect + "tamper"},
    )
    assert bad_resp.status_code == 400

    expired = sign_oauth_state(
        {"user_key": "user-1", "owner": "me", "return_to": "", "iat": int(time.time()) - 1000},
        env_key,
    )
    exp_resp = client.get("/api/gmail/oauth/callback", params={"code": "x", "state": expired})
    assert exp_resp.status_code == 400

    # 5. Unallowlisted return_to inside signed state is stripped on /callback (renders HTML, no 302)
    evil_state = sign_oauth_state(
        {"user_key": "user-1", "owner": "partner", "return_to": "https://evil.example/steal"},
        env_key,
    )
    stripped_resp = client.get(
        "/api/gmail/oauth/callback",
        params={"code": "auth-code-3", "state": evil_state},
        follow_redirects=False,
    )
    assert stripped_resp.status_code == 200
    assert "text/html" in stripped_resp.headers["content-type"]
    assert "location" not in stripped_resp.headers
    assert "evil.example" not in stripped_resp.text

    stripped_err = client.get(
        "/api/gmail/oauth/callback",
        params={"error": "access_denied", "state": evil_state},
        follow_redirects=False,
    )
    assert stripped_err.status_code == 400
    assert "text/html" in stripped_err.headers["content-type"]
    assert "location" not in stripped_err.headers


# --- Connections list, token redaction, disconnect, pre-migration -------------


def test_connections_never_leak_refresh_token_and_disconnect_revokes(monkeypatch, env_key):
    fake_db = FakeSupabase()
    monkeypatch.setattr(gmail_router, "get_supabase_for_gmail", lambda: fake_db)

    revoked_tokens: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        if str(request.url) == "https://oauth2.googleapis.com/revoke":
            revoked_tokens.append(request.content.decode("utf-8"))
            return httpx.Response(200)
        return httpx.Response(404)

    fake_db.tables["gmail_connections"].append(
        {
            "id": "conn-partner",
            "user_key": "user-1",
            "owner": "partner",
            "email": "wife@gmail.com",
            "encrypted_refresh_token": encrypt_token("1//secret-refresh", env_key),
            "watermark_ms": 100,
            "seen_message_ids": ["m1"],
            "last_polled_at": "2026-12-01T10:00:00+00:00",
        }
    )
    fake_db.tables["gmail_pending_captures"].append(
        {
            "id": "cap-1",
            "user_key": "user-1",
            "connection_id": "conn-partner",
            "owner": "partner",
            "dedup_key": "gmail:partner:m1#0",
            "message_id": "m1",
            "kind": "clean",
            "counterparty": "REWE",
            "amount": 25.5,
            "raw_line": "REWE: -25,50 EUR",
            "posted_at": "2026-12-01T09:00:00+00:00",
            "status": "pending",
        }
    )

    client = TestClient(_make_app(fake_db, httpx.MockTransport(handler)))

    resp = client.get("/api/gmail/connections")
    assert resp.status_code == 200, resp.text
    payload = resp.json()
    assert payload["configured"] is True
    assert len(payload["connections"]) == 1
    conn = payload["connections"][0]
    assert conn["owner"] == "partner"
    assert conn["email"] == "wife@gmail.com"
    assert conn["pending_count"] == 1
    assert "encrypted_refresh_token" not in conn
    assert "secret-refresh" not in resp.text

    del_resp = client.delete("/api/gmail/connections/partner")
    assert del_resp.status_code == 204
    assert len(fake_db.tables["gmail_connections"]) == 0
    assert any("1%2F%2Fsecret-refresh" in body for body in revoked_tokens)

    # Second delete returns 404.
    assert client.delete("/api/gmail/connections/partner").status_code == 404


def test_pre_migration_missing_table_returns_503_migration_required(monkeypatch, env_key):
    fake_db = FakeSupabase(missing_tables={"gmail_connections"})
    monkeypatch.setattr(gmail_router, "get_supabase_for_gmail", lambda: fake_db)
    client = TestClient(_make_app(fake_db))

    resp = client.get("/api/gmail/connections")
    assert resp.status_code == 503
    assert resp.json()["detail"]["code"] == "MIGRATION_REQUIRED"


# --- Sync, idempotency, confirm & dismiss -------------------------------------


def test_sync_confirm_dismiss_and_idempotency_never_resurrects(monkeypatch, env_key):
    fake_db = FakeSupabase()
    monkeypatch.setattr(gmail_router, "get_supabase_for_gmail", lambda: fake_db)

    fake_db.tables["gmail_connections"].append(
        {
            "id": "conn-partner",
            "user_key": "user-1",
            "owner": "partner",
            "email": "wife@gmail.com",
            "encrypted_refresh_token": encrypt_token("1//partner-refresh", env_key),
            "watermark_ms": 0,
            "seen_message_ids": [],
            "last_poll_failed_at": "2026-11-30T10:00:00+00:00",
        }
    )

    body_qp = "\n".join(
        [
            "Guten Tag,",
            "",
            "auf dem Konto *1234 wurden folgende Ums=C3=A4tze verbucht:",
            "",
            "REWE MARKT: -34,90 EUR",
            "DM DROGERIE: -12,40 EUR",
            "ARBEITGEBER GMBH: +2.400,00 EUR",
            "ADVANZIA BANK S.A.: -487,32 EUR",
            "",
            "Neuer Saldo: 1.900,00 EUR",
        ]
    )
    msg_full = {
        "id": "msg-100",
        "internalDate": "1796115600000",
        "payload": {
            "mimeType": "multipart/mixed",
            "headers": [
                {"name": "From", "value": "Kontowecker <noreply@kontowecker.de>"},
                {"name": "Subject", "value": "=?UTF-8?Q?Ihr_Umsatzwecker=3A_4_neue_Ums=C3=A4tze?="},
            ],
            "parts": [
                {
                    "mimeType": "multipart/related",
                    "parts": [{"mimeType": "text/plain", "body": {"data": _b64url(body_qp)}}],
                }
            ],
        },
    }
    suspicious_msg = {
        "id": "msg-101",
        "internalDate": "1796119200000",
        "payload": {
            "mimeType": "text/plain",
            "headers": [
                {"name": "From", "value": "noreply@kontowecker.de"},
                {"name": "Subject", "value": "Neues Format Mitteilung"},
            ],
            "body": {"data": _b64url("Es wurden 55,00 EUR von Ihrem Konto abgebucht.")},
        },
    }

    def handler(request: httpx.Request) -> httpx.Response:
        url = str(request.url)
        if url == "https://oauth2.googleapis.com/token":
            return httpx.Response(200, json={"access_token": "ya29.fresh"})
        if url.startswith("https://gmail.googleapis.com/gmail/v1/users/me/messages?"):
            return httpx.Response(
                200,
                json={"messages": [{"id": "msg-100"}, {"id": "msg-101"}]},
            )
        if url.startswith("https://gmail.googleapis.com/gmail/v1/users/me/messages/msg-100"):
            return httpx.Response(200, json=msg_full)
        if url.startswith("https://gmail.googleapis.com/gmail/v1/users/me/messages/msg-101"):
            return httpx.Response(200, json=suspicious_msg)
        return httpx.Response(404)

    client = TestClient(_make_app(fake_db, httpx.MockTransport(handler)))

    # 1. Sync pulls 4 parsed lines and flags suspicious deafness mail.
    sync_resp = client.post("/api/gmail/sync")
    assert sync_resp.status_code == 200, sync_resp.text
    sync_data = sync_resp.json()
    assert sync_data["synced"] == 1
    assert sync_data["new_captures"] == 4
    assert sync_data["failed_owners"] == []
    assert sync_data["connections"][0]["last_poll_failed_at"] is None
    assert sync_data["connections"][0]["last_suspicious_at"] is not None
    assert sync_data["connections"][0]["last_capture_at"] is not None
    assert fake_db.tables["gmail_connections"][0]["watermark_ms"] == 1796119200000

    # 2. Pending list returns all 4 items.
    pending_resp = client.get("/api/gmail/pending")
    assert pending_resp.status_code == 200
    items = pending_resp.json()["items"]
    assert len(items) == 4
    by_cp = {item["counterparty"]: item for item in items}

    # 3. Confirming incoming or settlement is rejected with 422.
    for non_addable in (by_cp["ARBEITGEBER GMBH"], by_cp["ADVANZIA BANK S.A."]):
        rej = client.post(
            f"/api/gmail/pending/{non_addable['id']}/confirm",
            json={"name": "Nope", "amount": 10.0, "category": "Other", "date": "2026-12-01"},
        )
        assert rej.status_code == 422
        assert rej.json()["detail"]["code"] == "CAPTURE_NOT_ADDABLE"

    # 4. Confirm clean partner capture -> inserts user_expenses with owner='partner'.
    rewe_id = by_cp["REWE MARKT"]["id"]
    confirm_body = {
        "name": "REWE Groceries",
        "amount": 34.9,
        "category": "Food",
        "date": "2026-12-01",
        "vendor": "REWE",
        "is_essential": True,
    }
    conf_1 = client.post(f"/api/gmail/pending/{rewe_id}/confirm", json=confirm_body)
    assert conf_1.status_code == 200, conf_1.text
    exp_1 = conf_1.json()["expense"]
    assert exp_1["owner"] == "partner"
    assert exp_1["name"] == "REWE Groceries"
    assert exp_1["amount"] == 34.9
    assert len(fake_db.tables["user_expenses"]) == 1

    # 5. Repeat confirm on same capture is idempotent (no duplicate expense!).
    conf_2 = client.post(f"/api/gmail/pending/{rewe_id}/confirm", json=confirm_body)
    assert conf_2.status_code == 200, conf_2.text
    assert conf_2.json()["expense"]["id"] == exp_1["id"]
    assert len(fake_db.tables["user_expenses"]) == 1

    # 6. Dismiss DM capture.
    dm_id = by_cp["DM DROGERIE"]["id"]
    dis_resp = client.post(f"/api/gmail/pending/{dm_id}/dismiss")
    assert dis_resp.status_code == 200
    assert dis_resp.json() == {"capture_id": dm_id, "status": "dismissed"}

    # Confirming already-dismissed or dismissing already-confirmed returns 409.
    assert client.post(f"/api/gmail/pending/{dm_id}/confirm", json=confirm_body).status_code == 409
    assert client.post(f"/api/gmail/pending/{rewe_id}/dismiss").status_code == 409

    # 7. Even if seen_message_ids is wiped and Gmail re-delivers msg-100, confirmed
    #    and dismissed captures NEVER resurrect into pending!
    fake_db.tables["gmail_connections"][0]["seen_message_ids"] = []
    resync = client.post("/api/gmail/sync")
    assert resync.status_code == 200
    assert resync.json()["new_captures"] == 0

    remaining = client.get("/api/gmail/pending").json()["items"]
    remaining_ids = {item["id"] for item in remaining}
    assert rewe_id not in remaining_ids
    assert dm_id not in remaining_ids
    assert len(remaining) == 2


def test_sync_records_poll_failure_without_advancing_watermark(monkeypatch, env_key):
    fake_db = FakeSupabase()
    monkeypatch.setattr(gmail_router, "get_supabase_for_gmail", lambda: fake_db)

    fake_db.tables["gmail_connections"].append(
        {
            "id": "conn-me",
            "user_key": "user-1",
            "owner": "me",
            "email": "me@gmail.com",
            "encrypted_refresh_token": encrypt_token("1//revoked-token", env_key),
            "watermark_ms": 5000,
            "seen_message_ids": ["old-1"],
        }
    )

    def handler(request: httpx.Request) -> httpx.Response:
        if str(request.url) == "https://oauth2.googleapis.com/token":
            return httpx.Response(400, json={"error": "invalid_grant"})
        return httpx.Response(500)

    client = TestClient(_make_app(fake_db, httpx.MockTransport(handler)))

    resp = client.post("/api/gmail/sync", params={"owner": "me"})
    assert resp.status_code == 200, resp.text
    data = resp.json()
    assert data["synced"] == 0
    assert data["new_captures"] == 0
    assert data["failed_owners"] == ["me"]
    assert data["connections"][0]["last_poll_failed_at"] is not None
    assert fake_db.tables["gmail_connections"][0]["watermark_ms"] == 5000
    assert fake_db.tables["gmail_connections"][0]["seen_message_ids"] == ["old-1"]
