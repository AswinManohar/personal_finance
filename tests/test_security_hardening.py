"""Focused security regression tests for the backend hardening pass."""

from __future__ import annotations

import asyncio
import base64
import hashlib
import hmac
import json
import os
from pathlib import Path
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from cryptography.fernet import Fernet
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.kdf.hkdf import HKDF
from fastapi import HTTPException
from fastapi.testclient import TestClient
from pydantic_ai.messages import ModelResponse, TextPart, ToolCallPart, ToolReturnPart
from pydantic_ai.models.function import AgentInfo, FunctionModel
import pytest

import api.dependencies as deps
from api.chat.agent import finance_chat_agent
from api.chat.analytics import (
    HouseholdFinanceData,
    MAX_LAST_DAYS,
    MAX_OCCURRENCES,
    occurrences_in_window,
    query_spending,
)
from api.gmail.crypto import sign_oauth_state, verify_oauth_state
from api.gmail.parser import parse_kontowecker_email
from api.main import app
import api.routers.chat as chat_router
import api.routers.gmail as gmail_router
import api.routers.integrations as integrations_router
import api.routers.statements as statements_router


def _b64url(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode("ascii")


# --- H-1: Open redirect protection in Gmail OAuth -----------------------------


def test_h1_open_redirect_rejected_on_start_and_stripped_on_callback(monkeypatch):
    key = Fernet.generate_key().decode("ascii")
    monkeypatch.setenv("GOOGLE_OAUTH_CLIENT_ID", "cid")
    monkeypatch.setenv("GOOGLE_OAUTH_CLIENT_SECRET", "csecret")
    monkeypatch.setenv("GOOGLE_OAUTH_REDIRECT_URI", "https://cashflow.example/api/gmail/oauth/callback")
    monkeypatch.setenv("GMAIL_TOKEN_ENCRYPTION_KEY", key)
    monkeypatch.delenv("ALLOWED_OAUTH_RETURN_ORIGINS", raising=False)
    monkeypatch.delenv("GMAIL_OAUTH_STATE_SECRET", raising=False)

    app.dependency_overrides[deps.get_current_user_id] = lambda: "user-sec-1"
    try:
        client = TestClient(app)
        for bad_url in (
            "https://evil.example/steal",
            "https://cashflow.example@evil.example/steal",
            "https://user:pass@cashflow.example/data",
            "http://evil.example:8080/phish",
            "javascript:alert(1)",
            "https://cashflow.example/ok\r\nLocation: https://evil.example",
        ):
            resp = client.post(
                "/api/gmail/oauth/start",
                json={"owner": "me", "return_to": bad_url},
            )
            assert resp.status_code == 400, f"Expected 400 for {bad_url!r}, got {resp.status_code}"
            assert resp.json()["detail"]["code"] == "INVALID_RETURN_TO"

        # Signed state containing an unallowlisted origin must not redirect on /callback.
        evil_state = sign_oauth_state(
            {"user_key": "user-sec-1", "owner": "me", "return_to": "https://evil.example/steal"},
            key,
        )
        cb_resp = client.get(
            "/api/gmail/oauth/callback",
            params={"error": "access_denied", "state": evil_state},
            follow_redirects=False,
        )
        assert cb_resp.status_code == 400
        assert "location" not in cb_resp.headers
        assert "text/html" in cb_resp.headers["content-type"]

        assert gmail_router._safe_return_to_or_empty("https://evil.example/steal") == ""
        assert gmail_router._safe_return_to_or_empty("https://user@localhost/path") == ""
        assert gmail_router._safe_return_to_or_empty("https://localhost/app") == "https://localhost/app"
    finally:
        app.dependency_overrides.clear()


# --- H-3: Security headers, CSP, and narrowed CORS ----------------------------


def test_h3_security_headers_csp_and_cors():
    client = TestClient(app)
    resp = client.get("/health")
    assert resp.status_code == 200
    assert resp.headers["x-content-type-options"] == "nosniff"
    assert resp.headers["x-frame-options"] == "DENY"
    assert resp.headers["referrer-policy"] == "no-referrer"
    assert resp.headers["permissions-policy"] == "camera=(), microphone=(), geolocation=()"

    csp = resp.headers["content-security-policy"]
    assert "default-src 'self'" in csp
    assert "script-src 'self'" in csp
    assert "frame-ancestors 'none'" in csp
    assert "https://ognusjgoyvhihypbtgvl.supabase.co" in csp
    assert "https://oauth2.googleapis.com" in csp
    assert "https://gmail.googleapis.com" in csp

    # CORS preflight only allows explicitly configured methods & headers.
    preflight_ok = client.options(
        "/health",
        headers={
            "Origin": "http://localhost:5173",
            "Access-Control-Request-Method": "POST",
            "Access-Control-Request-Headers": "Authorization, Content-Type, X-Personal-Token",
        },
    )
    assert preflight_ok.status_code == 200
    assert "X-Personal-Token" in preflight_ok.headers.get("access-control-allow-headers", "")

    preflight_bad_header = client.options(
        "/health",
        headers={
            "Origin": "http://localhost:5173",
            "Access-Control-Request-Method": "POST",
            "Access-Control-Request-Headers": "X-Disallowed-Header",
        },
    )
    assert preflight_bad_header.status_code == 400


# --- H-4: RLS lockdown migration for gmail_connections ------------------------


def test_h4_gmail_connections_rls_lockdown_migration():
    mig_path = (
        Path(__file__).resolve().parent.parent
        / "supabase"
        / "migrations"
        / "20261203_lock_down_gmail_connections_rls.sql"
    )
    assert mig_path.is_file()
    sql = mig_path.read_text(encoding="utf-8")
    assert "ENABLE ROW LEVEL SECURITY" in sql
    assert 'DROP POLICY IF EXISTS "Users can view their own gmail connections"' in sql
    assert 'DROP POLICY IF EXISTS "Users can insert their own gmail connections"' in sql
    assert 'DROP POLICY IF EXISTS "Users can update their own gmail connections"' in sql
    assert 'DROP POLICY IF EXISTS "Users can delete their own gmail connections"' in sql
    assert "REVOKE ALL ON public.gmail_connections FROM anon, authenticated;" in sql


# --- M-1: PostgREST cursor injection validation -------------------------------


@pytest.mark.parametrize(
    "raw_cursor",
    [
        '2026-06-01T12:00:00+00:00|a1"),user_key.neq."x',
        '2026-06-01T12:00:00+00:00|a1,id.gt.0',
        '2026-06-01T12:00:00+00:00|a1.b2',
        '2026-06-01T12:00:00+00:00|a1(b)',
        '2026-06-01T12:00:00+00:00|',
        '2026-06-01T12:00:00+00:00|' + ('a' * 129),
        '2026-06-01T12:00:00+00:00",id.gt."0|a1',
        '2026-06-01 12:00:00+00:00|a1',
        'not-a-timestamp|a1',
        '2026-06-01T12:00:00+00:00|a1|extra',
    ],
)
def test_m1_postgrest_cursor_injection_rejected(raw_cursor):
    encoded = _b64url(raw_cursor.encode("utf-8"))
    with pytest.raises(HTTPException) as exc_info:
        integrations_router._decode_cursor(encoded)
    assert exc_info.value.status_code == 400


def test_m1_valid_cursors_still_decode():
    legacy = integrations_router._encode_cursor("2026-06-01T12:00:00Z")
    assert integrations_router._decode_cursor(legacy) == ("2026-06-01T12:00:00Z", None)

    composite = integrations_router._encode_cursor(
        "2026-06-01T12:00:00+00:00",
        "550e8400-e29b-41d4-a716-446655440000",
    )
    assert integrations_router._decode_cursor(composite) == (
        "2026-06-01T12:00:00+00:00",
        "550e8400-e29b-41d4-a716-446655440000",
    )


# --- M-2: Strict From: addr-spec matching -------------------------------------


def test_m2_spoofed_from_display_name_rejected():
    body = "auf dem Konto *1234 wurden folgende Umsätze verbucht:\nREWE: -10,00 EUR\n"
    subject = "Ihr Umsatzwecker: 1 neuer Umsatz"

    assert parse_kontowecker_email("noreply@kontowecker.de <attacker@evil.com>", subject, body) is None
    assert parse_kontowecker_email('"noreply@kontowecker.de" <attacker@evil.com>', subject, body) is None

    parsed = parse_kontowecker_email("Sparkasse Kontowecker <noreply@kontowecker.de>", subject, body)
    assert parsed is not None
    assert len(parsed) == 1
    assert parsed[0].counterparty == "REWE"


# --- M-3: Bounded PDF read ----------------------------------------------------


def test_m3_oversized_pdf_read_is_bounded():
    observed_read_sizes: list[int] = []

    class _FakeOversizedUpload:
        async def read(self, size: int = -1) -> bytes:
            observed_read_sizes.append(size)
            assert size > 0, "review_statement must pass a positive byte bound to file.read()"
            return b"x" * size

    with pytest.raises(HTTPException) as exc_info:
        asyncio.run(
            statements_router.review_statement(
                file=_FakeOversizedUpload(),  # type: ignore[arg-type]
                redact=True,
                statement_type="bank",
                redact_names=None,
                user_id="user-1",
                llm=object(),
            )
        )

    assert exc_info.value.status_code == 413
    assert observed_read_sizes == [statements_router.MAX_PDF_BYTES + 1]


# --- M-4: Chat analytics bounds, OverflowError safety, and UsageLimits --------


def test_m4_last_days_huge_returns_clean_error_not_503(monkeypatch):
    from datetime import date

    data = HouseholdFinanceData(as_of=date(2026, 3, 20), expenses=[])
    with pytest.raises(ValueError, match="last_days"):
        query_spending(data, last_days=MAX_LAST_DAYS + 1)

    weekly = {
        "id": "w1",
        "name": "Weekly",
        "amount": 5.0,
        "category": "Other",
        "isRecurring": True,
        "recurringFrequency": "weekly",
        "date": "1950-01-01",
        "owner": "me",
    }
    assert len(occurrences_in_window(weekly, date(1950, 1, 1), date(2150, 1, 1))) == MAX_OCCURRENCES

    # End-to-end via /api/chat/ask: huge last_days yields a tool error dict and HTTP 200, not 503.
    class _EmptyQuery:
        def select(self, *_a, **_k): return self
        def eq(self, *_a, **_k): return self
        def order(self, *_a, **_k): return self
        def limit(self, *_a, **_k): return self
        def execute(self): return type("Resp", (), {"data": []})()

    class _EmptySupabase:
        def table(self, _name): return _EmptyQuery()

    monkeypatch.setattr(chat_router, "get_supabase_client", lambda: _EmptySupabase())
    app.dependency_overrides[deps.get_current_user_id] = lambda: "user-1"

    tool_returns: list[object] = []

    def model_fn(messages, info: AgentInfo):
        for msg in messages:
            for part in msg.parts:
                if isinstance(part, ToolReturnPart) and part.tool_name == "query_spending":
                    tool_returns.append(part.content)
        if not tool_returns:
            return ModelResponse(
                parts=[ToolCallPart(tool_name="query_spending", args={"last_days": 10**9})]
            )
        return ModelResponse(parts=[TextPart(content="Bounds enforced cleanly.")])

    try:
        client = TestClient(app)
        with finance_chat_agent.override(model=FunctionModel(model_fn)):
            resp = client.post("/api/chat/ask", json={"message": "last billion days"})
        assert resp.status_code == 200
        assert resp.json()["reply"] == "Bounds enforced cleanly."
        assert tool_returns and isinstance(tool_returns[0], dict) and "error" in tool_returns[0]
    finally:
        app.dependency_overrides.clear()


# --- M-7: HKDF-SHA256 key separation for OAuth state HMAC ---------------------


def test_m7_oauth_state_hkdf_key_separation(monkeypatch):
    monkeypatch.delenv("GMAIL_OAUTH_STATE_SECRET", raising=False)
    fernet_key = Fernet.generate_key().decode("ascii")

    payload = {"user_key": "u1", "owner": "me", "return_to": "", "iat": int(time.time())}
    state = sign_oauth_state(payload, fernet_key)
    encoded_payload, sig = state.split(".")

    # Forging an HMAC directly with the raw Fernet key must NOT match or verify.
    raw_hmac_sig = _b64url(
        hmac.new(
            fernet_key.encode("utf-8"),
            encoded_payload.encode("ascii"),
            hashlib.sha256,
        ).digest()
    )
    assert sig != raw_hmac_sig
    with pytest.raises(ValueError, match="Invalid OAuth state signature"):
        verify_oauth_state(f"{encoded_payload}.{raw_hmac_sig}", fernet_key)

    # Signature matches HKDF-SHA256 derived subkey with domain-separated info.
    derived = HKDF(
        algorithm=hashes.SHA256(),
        length=32,
        salt=None,
        info=b"cashflow-gmail-oauth-state-v1",
    ).derive(fernet_key.encode("utf-8"))
    expected_sig = _b64url(
        hmac.new(derived, encoded_payload.encode("ascii"), hashlib.sha256).digest()
    )
    assert sig == expected_sig
    assert verify_oauth_state(state, fernet_key)["user_key"] == "u1"

    # Dedicated GMAIL_OAUTH_STATE_SECRET overrides derivation from encryption key.
    monkeypatch.setenv("GMAIL_OAUTH_STATE_SECRET", "dedicated-oauth-state-secret")
    with pytest.raises(ValueError, match="Invalid OAuth state signature"):
        verify_oauth_state(state, fernet_key)
    dedicated_state = sign_oauth_state(payload, fernet_key)
    assert verify_oauth_state(dedicated_state, fernet_key)["user_key"] == "u1"


# --- M-8: Safe personal-token error when env vars are unset -------------------


def test_m8_unconfigured_personal_token_returns_401_without_env_leak(monkeypatch):
    monkeypatch.setattr(deps, "PERSONAL_API_TOKEN", None)
    monkeypatch.setattr(deps, "PERSONAL_USER_ID", None)
    app.dependency_overrides.clear()

    client = TestClient(app)
    resp = client.get("/api/chat/status", headers={"X-Personal-Token": "any-token"})
    assert resp.status_code == 401
    assert resp.json()["detail"] == "Could not validate credentials"
    assert "PERSONAL_API_TOKEN" not in resp.text
    assert "PERSONAL_USER_ID" not in resp.text
