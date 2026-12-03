from __future__ import annotations

from datetime import date as date_type
import html
import os
from typing import Any, AsyncIterator, Literal, NoReturn, Optional
from urllib.parse import parse_qsl, urlencode, urlparse, urlunparse

from fastapi import APIRouter, Depends, HTTPException, Query, status
from fastapi.responses import HTMLResponse, RedirectResponse
import httpx
from pydantic import BaseModel, Field, field_validator

from api.dependencies import get_current_user_id, get_supabase_client
from api.gmail.crypto import (
    GmailConfigError,
    GmailOAuthConfig,
    decrypt_token,
    encrypt_token,
    load_gmail_oauth_config,
    sign_oauth_state,
    verify_oauth_state,
)
from api.gmail.oauth import (
    GmailOAuthError,
    build_auth_url,
    exchange_code,
    fetch_gmail_profile_email,
    revoke_token,
)
from api.gmail.parser import LineKind, is_addable
from api.gmail.sync import poll_connection
from api.models import Expense, ExpenseCategory, ExpenseOwner

router = APIRouter(prefix="/gmail", tags=["gmail"])

_CONNECTION_SAFE_COLUMNS = (
    "id, owner, email, watermark_ms, last_polled_at, "
    "last_capture_at, last_suspicious_at, last_poll_failed_at, "
    "created_at, updated_at"
)

_MIGRATION_HINT = (
    "Gmail sync tables are missing. Apply "
    "supabase/migrations/20261201_household_gmail_and_owner.sql first."
)


class OAuthStartRequest(BaseModel):
    owner: ExpenseOwner
    return_to: Optional[str] = Field(default=None, max_length=2048)


class OAuthStartResponse(BaseModel):
    auth_url: str
    owner: ExpenseOwner


class GmailConnectionSummary(BaseModel):
    id: str
    owner: ExpenseOwner
    email: str
    last_polled_at: Optional[str] = None
    last_capture_at: Optional[str] = None
    last_suspicious_at: Optional[str] = None
    last_poll_failed_at: Optional[str] = None
    pending_count: int = 0


class ConnectionsResponse(BaseModel):
    configured: bool
    connections: list[GmailConnectionSummary]


class SyncResponse(BaseModel):
    synced: int
    new_captures: int
    failed_owners: list[str]
    connections: list[GmailConnectionSummary]


class PendingGmailCapture(BaseModel):
    id: str
    connection_id: str
    owner: ExpenseOwner
    dedup_key: str
    message_id: str
    kind: LineKind
    counterparty: str
    amount: Optional[float] = None
    raw_line: str
    reason: Optional[str] = None
    posted_at: str
    status: Literal["pending", "confirmed", "dismissed"] = "pending"
    confirmed_expense_id: Optional[str] = None


class PendingCapturesResponse(BaseModel):
    items: list[PendingGmailCapture]


class ConfirmCaptureRequest(BaseModel):
    name: str = Field(..., min_length=1)
    amount: float = Field(..., gt=0)
    category: ExpenseCategory = Field(default=ExpenseCategory.OTHER)
    date: date_type
    owner: Optional[ExpenseOwner] = None
    vendor: Optional[str] = None
    is_essential: Optional[bool] = None

    @field_validator("name")
    @classmethod
    def _strip_non_empty(cls, value: str) -> str:
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("Expense name cannot be blank.")
        return cleaned


class ConfirmCaptureResponse(BaseModel):
    expense: Expense
    capture_id: str


class DismissCaptureResponse(BaseModel):
    capture_id: str
    status: Literal["dismissed"] = "dismissed"


def get_supabase_for_gmail():
    return get_supabase_client()


async def get_gmail_http_client() -> AsyncIterator[httpx.AsyncClient]:
    async with httpx.AsyncClient(timeout=15.0) as client:
        yield client


def _require_supabase():
    supabase = get_supabase_for_gmail()
    if not supabase:
        raise HTTPException(
            status_code=500,
            detail={
                "code": "SUPABASE_NOT_CONFIGURED",
                "message": "Supabase client is not configured on the server.",
            },
        )
    return supabase


def _require_oauth_config() -> GmailOAuthConfig:
    try:
        config = load_gmail_oauth_config()
    except GmailConfigError as exc:
        raise HTTPException(
            status_code=503,
            detail={"code": "GMAIL_OAUTH_NOT_CONFIGURED", "message": str(exc)},
        ) from exc
    if config is None:
        raise HTTPException(
            status_code=503,
            detail={
                "code": "GMAIL_OAUTH_NOT_CONFIGURED",
                "message": (
                    "Google Gmail OAuth is not configured. Set GOOGLE_OAUTH_CLIENT_ID, "
                    "GOOGLE_OAUTH_CLIENT_SECRET, GOOGLE_OAUTH_REDIRECT_URI, and "
                    "GMAIL_TOKEN_ENCRYPTION_KEY."
                ),
            },
        )
    return config


def _is_oauth_configured() -> bool:
    try:
        return load_gmail_oauth_config() is not None
    except GmailConfigError:
        return False


_DEFAULT_ALLOWED_RETURN_ORIGINS: frozenset[str] = frozenset(
    {
        "https://web-production-5ebee.up.railway.app",
        "https://localhost",
        "capacitor://localhost",
        "http://localhost:5173",
        "http://127.0.0.1:5173",
        "http://localhost:3000",
        "http://127.0.0.1:3000",
    }
)


def _allowed_return_origins() -> set[str]:
    origins = set(_DEFAULT_ALLOWED_RETURN_ORIGINS)
    extra = os.getenv("ALLOWED_OAUTH_RETURN_ORIGINS", "")
    for item in extra.split(","):
        cleaned = item.strip()
        if not cleaned:
            continue
        parsed = urlparse(cleaned)
        if parsed.scheme and parsed.netloc:
            origins.add(f"{parsed.scheme}://{parsed.netloc}".lower())
    redirect_uri = os.getenv("GOOGLE_OAUTH_REDIRECT_URI", "").strip()
    if redirect_uri:
        parsed = urlparse(redirect_uri)
        if parsed.scheme and parsed.netloc:
            origins.add(f"{parsed.scheme}://{parsed.netloc}".lower())
    return origins


def _check_return_to(candidate: str) -> Optional[str]:
    if "\r" in candidate or "\n" in candidate:
        return "return_to contains invalid characters."
    parsed = urlparse(candidate)
    if parsed.scheme.lower() not in ("http", "https") or not parsed.netloc:
        return "return_to must be an absolute http:// or https:// URL."
    if parsed.username is not None or parsed.password is not None:
        return "return_to must not include credentials."
    origin = f"{parsed.scheme}://{parsed.netloc}".lower()
    if origin not in _allowed_return_origins():
        return "return_to origin is not allowed."
    return None


def _validate_return_to(return_to: Optional[str]) -> str:
    if not return_to or not return_to.strip():
        return ""
    candidate = return_to.strip()
    error_message = _check_return_to(candidate)
    if error_message is not None:
        raise HTTPException(
            status_code=400,
            detail={"code": "INVALID_RETURN_TO", "message": error_message},
        )
    return candidate


def _safe_return_to_or_empty(raw: Any) -> str:
    if not isinstance(raw, str) or not raw.strip():
        return ""
    candidate = raw.strip()
    if _check_return_to(candidate) is not None:
        return ""
    return candidate


def _append_query_param(url: str, key: str, value: str) -> str:
    parsed = urlparse(url)
    params = [(k, v) for k, v in parse_qsl(parsed.query, keep_blank_values=True) if k != key]
    params.append((key, value))
    return urlunparse(parsed._replace(query=urlencode(params)))


def _is_missing_schema_error(exc: Exception) -> bool:
    msg = str(exc).lower()
    schema_markers = (
        "pgrst205",
        "42p01",
        "42703",
        "does not exist",
        "could not find the table",
        "schema cache",
    )
    target_markers = (
        "gmail_connections",
        "gmail_pending_captures",
        "user_expenses.owner",
        "column \"owner\"",
        "column 'owner'",
    )
    return any(m in msg for m in schema_markers) and any(t in msg for t in target_markers)


def _raise_db_error(exc: Exception) -> NoReturn:
    if isinstance(exc, HTTPException):
        raise exc
    if _is_missing_schema_error(exc):
        raise HTTPException(
            status_code=503,
            detail={"code": "MIGRATION_REQUIRED", "message": _MIGRATION_HINT},
        ) from exc
    raise HTTPException(
        status_code=500,
        detail={"code": "GMAIL_DB_ERROR", "message": str(exc)},
    ) from exc


def _render_callback_html(
    *,
    title: str,
    heading: str,
    body: str,
    ok: bool,
) -> HTMLResponse:
    accent = "#34d399" if ok else "#f87171"
    safe_title = html.escape(title)
    safe_heading = html.escape(heading)
    safe_body = html.escape(body)
    doc = f"""<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>{safe_title}</title>
  <style>
    body {{
      margin: 0;
      min-height: 100vh;
      display: flex;
      align-items: center;
      justify-content: center;
      background: #0b0f17;
      color: #f3f4f6;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      padding: 24px;
    }}
    main {{
      max-width: 440px;
      width: 100%;
      background: #141a26;
      border: 1px solid #263042;
      border-radius: 16px;
      padding: 28px;
      box-shadow: 0 20px 40px rgba(0, 0, 0, 0.35);
    }}
    .dot {{
      width: 12px;
      height: 12px;
      border-radius: 999px;
      background: {accent};
      display: inline-block;
      margin-right: 8px;
      vertical-align: middle;
    }}
    h1 {{
      font-size: 20px;
      margin: 0 0 12px;
    }}
    p {{
      color: #cbd5e1;
      line-height: 1.5;
      margin: 0;
      font-size: 15px;
    }}
  </style>
</head>
<body>
  <main>
    <h1><span class="dot"></span>{safe_heading}</h1>
    <p>{safe_body}</p>
  </main>
</body>
</html>"""
    return HTMLResponse(content=doc, status_code=200 if ok else 400)


def _fetch_connection_summaries(supabase: Any, user_id: str) -> list[GmailConnectionSummary]:
    conn_resp = (
        supabase.table("gmail_connections")
        .select(_CONNECTION_SAFE_COLUMNS)
        .eq("user_key", user_id)
        .execute()
    )
    pending_resp = (
        supabase.table("gmail_pending_captures")
        .select("owner")
        .eq("user_key", user_id)
        .eq("status", "pending")
        .execute()
    )
    pending_counts: dict[str, int] = {}
    for item in pending_resp.data or []:
        item_owner = item.get("owner")
        if item_owner:
            pending_counts[item_owner] = pending_counts.get(item_owner, 0) + 1

    summaries: list[GmailConnectionSummary] = []
    for row in conn_resp.data or []:
        row_owner = row["owner"]
        summaries.append(
            GmailConnectionSummary(
                id=str(row["id"]),
                owner=row_owner,
                email=str(row["email"]),
                last_polled_at=row.get("last_polled_at"),
                last_capture_at=row.get("last_capture_at"),
                last_suspicious_at=row.get("last_suspicious_at"),
                last_poll_failed_at=row.get("last_poll_failed_at"),
                pending_count=pending_counts.get(row_owner, 0),
            )
        )
    summaries.sort(key=lambda c: 0 if c.owner == "me" else 1)
    return summaries


@router.post("/oauth/start", response_model=OAuthStartResponse, operation_id="start_gmail_oauth")
async def start_gmail_oauth(
    body: OAuthStartRequest,
    user_id: str = Depends(get_current_user_id),
):
    """Generate a signed Google OAuth consent URL for the `me` or `partner` slot."""
    config = _require_oauth_config()
    clean_return_to = _validate_return_to(body.return_to)

    state = sign_oauth_state(
        {
            "user_key": user_id,
            "owner": body.owner,
            "return_to": clean_return_to,
        },
        config.encryption_key,
    )
    auth_url = build_auth_url(config.client_id, config.redirect_uri, state)
    return OAuthStartResponse(auth_url=auth_url, owner=body.owner)


@router.get("/oauth/callback", operation_id="gmail_oauth_callback")
async def gmail_oauth_callback(
    code: Optional[str] = None,
    state: Optional[str] = None,
    error: Optional[str] = None,
    http_client: httpx.AsyncClient = Depends(get_gmail_http_client),
):
    """Public Google OAuth redirect handler that stores an encrypted refresh token."""
    config = _require_oauth_config()

    if not state:
        raise HTTPException(
            status_code=400,
            detail={"code": "INVALID_OAUTH_STATE", "message": "Missing OAuth state parameter."},
        )

    try:
        payload = verify_oauth_state(state, config.encryption_key)
    except (ValueError, GmailConfigError) as exc:
        raise HTTPException(
            status_code=400,
            detail={"code": "INVALID_OAUTH_STATE", "message": str(exc)},
        ) from exc

    user_key = payload.get("user_key")
    owner = payload.get("owner")
    if not isinstance(user_key, str) or not user_key.strip() or owner not in ("me", "partner"):
        raise HTTPException(
            status_code=400,
            detail={"code": "INVALID_OAUTH_STATE", "message": "OAuth state payload is invalid."},
        )

    return_to = _safe_return_to_or_empty(payload.get("return_to"))

    if error:
        if return_to:
            return RedirectResponse(
                url=_append_query_param(return_to, "gmail_error", error),
                status_code=302,
            )
        return _render_callback_html(
            title="Gmail Connection Cancelled",
            heading="Gmail connection was not completed",
            body=f"Google returned: {error}. You can close this tab and try again from Cashflow.",
            ok=False,
        )

    if not code:
        if return_to:
            return RedirectResponse(
                url=_append_query_param(return_to, "gmail_error", "missing_code"),
                status_code=302,
            )
        raise HTTPException(
            status_code=400,
            detail={"code": "MISSING_OAUTH_CODE", "message": "Missing authorization code."},
        )

    try:
        tokens = await exchange_code(code, config, http_client)
        email = await fetch_gmail_profile_email(tokens["access_token"], http_client)
    except GmailOAuthError as exc:
        if return_to:
            return RedirectResponse(
                url=_append_query_param(return_to, "gmail_error", exc.code.lower()),
                status_code=302,
            )
        return _render_callback_html(
            title="Gmail Connection Failed",
            heading="Could not finish connecting Gmail",
            body=f"{exc} You can close this tab and request a fresh link from Cashflow.",
            ok=False,
        )

    encrypted_refresh = encrypt_token(tokens["refresh_token"], config.encryption_key)
    supabase = _require_supabase()

    try:
        (
            supabase.table("gmail_connections")
            .upsert(
                {
                    "user_key": user_key,
                    "owner": owner,
                    "email": email,
                    "encrypted_refresh_token": encrypted_refresh,
                    "last_poll_failed_at": None,
                },
                on_conflict="user_key,owner",
            )
            .execute()
        )
    except Exception as exc:
        _raise_db_error(exc)

    if return_to:
        return RedirectResponse(
            url=_append_query_param(return_to, "gmail_connected", owner),
            status_code=302,
        )

    slot_label = "Partner's Gmail" if owner == "partner" else "My Gmail"
    return _render_callback_html(
        title="Gmail Connected",
        heading=f"{slot_label} connected",
        body=f"Connected {email} for Sparkasse Kontowecker sync. You can safely close this tab now.",
        ok=True,
    )


@router.get("/connections", response_model=ConnectionsResponse, operation_id="list_gmail_connections")
async def list_gmail_connections(
    user_id: str = Depends(get_current_user_id),
):
    """List connected household Gmail slots without exposing stored tokens."""
    supabase = _require_supabase()
    configured = _is_oauth_configured()
    try:
        connections = _fetch_connection_summaries(supabase, user_id)
    except Exception as exc:
        _raise_db_error(exc)
    return ConnectionsResponse(configured=configured, connections=connections)


async def _best_effort_revoke_refresh_token(
    encrypted: Any,
    http_client: httpx.AsyncClient,
) -> None:
    if not encrypted:
        return
    try:
        config = load_gmail_oauth_config()
        if config is None:
            return
        refresh_token = decrypt_token(str(encrypted), config.encryption_key)
        await revoke_token(refresh_token, http_client)
    except (GmailConfigError, ValueError, httpx.HTTPError):
        return


@router.delete(
    "/connections/{owner}",
    status_code=status.HTTP_204_NO_CONTENT,
    operation_id="disconnect_gmail",
)
async def disconnect_gmail(
    owner: ExpenseOwner,
    user_id: str = Depends(get_current_user_id),
    http_client: httpx.AsyncClient = Depends(get_gmail_http_client),
):
    """Best-effort revoke Google token and delete the household Gmail connection."""
    supabase = _require_supabase()
    try:
        existing = (
            supabase.table("gmail_connections")
            .select("id, encrypted_refresh_token")
            .eq("user_key", user_id)
            .eq("owner", owner)
            .limit(1)
            .execute()
        )
    except Exception as exc:
        _raise_db_error(exc)

    if not existing.data:
        raise HTTPException(
            status_code=404,
            detail={"code": "CONNECTION_NOT_FOUND", "message": f"No Gmail connection for '{owner}'."},
        )

    await _best_effort_revoke_refresh_token(
        existing.data[0].get("encrypted_refresh_token"),
        http_client,
    )

    try:
        (
            supabase.table("gmail_connections")
            .delete()
            .eq("user_key", user_id)
            .eq("owner", owner)
            .execute()
        )
    except Exception as exc:
        _raise_db_error(exc)

    return None


@router.post("/sync", response_model=SyncResponse, operation_id="sync_gmail")
async def sync_gmail(
    owner: Optional[ExpenseOwner] = Query(default=None),
    user_id: str = Depends(get_current_user_id),
    http_client: httpx.AsyncClient = Depends(get_gmail_http_client),
):
    """Poll connected Gmail account(s) for Sparkasse Kontowecker alerts."""
    config = _require_oauth_config()
    supabase = _require_supabase()

    try:
        query = (
            supabase.table("gmail_connections")
            .select("*")
            .eq("user_key", user_id)
        )
        if owner is not None:
            query = query.eq("owner", owner)
        rows = query.execute().data or []
    except Exception as exc:
        _raise_db_error(exc)

    synced = 0
    new_captures = 0
    failed_owners: list[str] = []

    for row in rows:
        try:
            outcome = await poll_connection(supabase, row, config, http_client)
        except Exception as exc:
            _raise_db_error(exc)
        if outcome.ok:
            synced += 1
            new_captures += outcome.new_captures
        else:
            failed_owners.append(outcome.owner)

    try:
        connections = _fetch_connection_summaries(supabase, user_id)
    except Exception as exc:
        _raise_db_error(exc)

    return SyncResponse(
        synced=synced,
        new_captures=new_captures,
        failed_owners=failed_owners,
        connections=connections,
    )


@router.get("/pending", response_model=PendingCapturesResponse, operation_id="list_pending_gmail_captures")
async def list_pending_gmail_captures(
    user_id: str = Depends(get_current_user_id),
):
    """Return all unreviewed Gmail captures ordered newest first."""
    supabase = _require_supabase()
    try:
        resp = (
            supabase.table("gmail_pending_captures")
            .select("*")
            .eq("user_key", user_id)
            .eq("status", "pending")
            .order("posted_at", desc=True)
            .execute()
        )
    except Exception as exc:
        _raise_db_error(exc)

    items = [PendingGmailCapture.model_validate(row) for row in (resp.data or [])]
    return PendingCapturesResponse(items=items)


@router.post(
    "/pending/{capture_id}/confirm",
    response_model=ConfirmCaptureResponse,
    operation_id="confirm_gmail_capture",
)
async def confirm_gmail_capture(
    capture_id: str,
    body: ConfirmCaptureRequest,
    user_id: str = Depends(get_current_user_id),
):
    """Confirm an addable capture into `user_expenses` idempotently."""
    supabase = _require_supabase()
    try:
        capture_resp = (
            supabase.table("gmail_pending_captures")
            .select("*")
            .eq("id", capture_id)
            .eq("user_key", user_id)
            .limit(1)
            .execute()
        )
    except Exception as exc:
        _raise_db_error(exc)

    if not capture_resp.data:
        raise HTTPException(
            status_code=404,
            detail={"code": "CAPTURE_NOT_FOUND", "message": "Pending Gmail capture not found."},
        )

    capture = capture_resp.data[0]
    kind = str(capture.get("kind", ""))
    if not is_addable(kind):
        raise HTTPException(
            status_code=422,
            detail={
                "code": "CAPTURE_NOT_ADDABLE",
                "message": f"Captures of kind '{kind}' cannot be confirmed as expenses.",
            },
        )

    current_status = capture.get("status")
    if current_status == "confirmed":
        existing_expense_id = capture.get("confirmed_expense_id")
        if existing_expense_id:
            try:
                existing_exp = (
                    supabase.table("user_expenses")
                    .select("*")
                    .eq("id", existing_expense_id)
                    .eq("user_key", user_id)
                    .limit(1)
                    .execute()
                )
            except Exception as exc:
                _raise_db_error(exc)
            if existing_exp.data:
                return ConfirmCaptureResponse(
                    expense=Expense.model_validate(existing_exp.data[0]),
                    capture_id=capture_id,
                )
        raise HTTPException(
            status_code=409,
            detail={
                "code": "CAPTURE_ALREADY_CONFIRMED",
                "message": "Capture is already confirmed, but the linked expense could not be found.",
            },
        )

    if current_status == "dismissed":
        raise HTTPException(
            status_code=409,
            detail={
                "code": "CAPTURE_ALREADY_DISMISSED",
                "message": "This capture was already dismissed.",
            },
        )

    expense_payload: dict[str, Any] = {
        "user_key": user_id,
        "name": body.name,
        "amount": body.amount,
        "category": body.category.value,
        "date": body.date.isoformat(),
        "owner": body.owner or capture["owner"],
        "is_recurring": False,
    }
    if body.vendor is not None:
        expense_payload["vendor"] = body.vendor
    if body.is_essential is not None:
        expense_payload["is_essential"] = body.is_essential

    try:
        insert_resp = supabase.table("user_expenses").insert(expense_payload).execute()
    except Exception as exc:
        _raise_db_error(exc)

    if not insert_resp.data:
        raise HTTPException(
            status_code=500,
            detail={"code": "EXPENSE_INSERT_FAILED", "message": "Failed to create expense."},
        )

    expense_row = insert_resp.data[0]
    try:
        (
            supabase.table("gmail_pending_captures")
            .update(
                {
                    "status": "confirmed",
                    "confirmed_expense_id": expense_row["id"],
                }
            )
            .eq("id", capture_id)
            .eq("user_key", user_id)
            .execute()
        )
    except Exception as exc:
        _raise_db_error(exc)

    return ConfirmCaptureResponse(
        expense=Expense.model_validate(expense_row),
        capture_id=capture_id,
    )


@router.post(
    "/pending/{capture_id}/dismiss",
    response_model=DismissCaptureResponse,
    operation_id="dismiss_gmail_capture",
)
async def dismiss_gmail_capture(
    capture_id: str,
    user_id: str = Depends(get_current_user_id),
):
    """Mark a pending Gmail capture as dismissed so it never reappears."""
    supabase = _require_supabase()
    try:
        capture_resp = (
            supabase.table("gmail_pending_captures")
            .select("id, status")
            .eq("id", capture_id)
            .eq("user_key", user_id)
            .limit(1)
            .execute()
        )
    except Exception as exc:
        _raise_db_error(exc)

    if not capture_resp.data:
        raise HTTPException(
            status_code=404,
            detail={"code": "CAPTURE_NOT_FOUND", "message": "Pending Gmail capture not found."},
        )

    current_status = capture_resp.data[0].get("status")
    if current_status == "confirmed":
        raise HTTPException(
            status_code=409,
            detail={
                "code": "CAPTURE_ALREADY_CONFIRMED",
                "message": "Cannot dismiss a capture that has already been confirmed.",
            },
        )

    if current_status != "dismissed":
        try:
            (
                supabase.table("gmail_pending_captures")
                .update({"status": "dismissed"})
                .eq("id", capture_id)
                .eq("user_key", user_id)
                .execute()
            )
        except Exception as exc:
            _raise_db_error(exc)

    return DismissCaptureResponse(capture_id=capture_id, status="dismissed")
