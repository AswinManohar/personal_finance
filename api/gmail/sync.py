from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime, timezone
import time
from typing import Any, Optional

import httpx

from api.gmail.crypto import GmailConfigError, GmailOAuthConfig, decrypt_token
from api.gmail.oauth import refresh_access_token
from api.gmail.parser import (
    KONTOWECKER_SENDER,
    decode_rfc2047,
    extract_plain_body,
    get_header,
    looks_transactional,
    parse_kontowecker_email,
)

OVERLAP_MS = 3 * 24 * 60 * 60 * 1000
SEEN_LIMIT = 2000
GMAIL_MESSAGES_URL = "https://gmail.googleapis.com/gmail/v1/users/me/messages"


@dataclass(frozen=True)
class PollOutcome:
    owner: str
    ok: bool
    new_captures: int = 0
    messages_checked: int = 0
    suspicious: bool = False
    invalid_grant: bool = False
    error: Optional[str] = None


def _utc_now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def _parse_internal_date_ms(raw_value: Any) -> int:
    try:
        parsed = int(raw_value)
        if parsed > 0:
            return parsed
    except (TypeError, ValueError):
        pass
    return int(time.time() * 1000)


def _stamp_poll_failure(supabase: Any, conn_id: str, user_key: str, now_iso: str) -> None:
    (
        supabase.table("gmail_connections")
        .update({"last_poll_failed_at": now_iso})
        .eq("id", conn_id)
        .eq("user_key", user_key)
        .execute()
    )


async def poll_connection(
    supabase: Any,
    connection_row: dict[str, Any],
    config: GmailOAuthConfig,
    http_client: httpx.AsyncClient,
) -> PollOutcome:
    """Poll one connected Gmail inbox and persist newly parsed captures idempotently."""
    conn_id = str(connection_row["id"])
    user_key = str(connection_row["user_key"])
    owner = str(connection_row["owner"])
    watermark_ms = int(connection_row.get("watermark_ms") or 0)
    seen_list: list[str] = [str(x) for x in (connection_row.get("seen_message_ids") or [])]
    seen_set = set(seen_list)
    now_iso = _utc_now_iso()

    try:
        refresh_token = decrypt_token(
            str(connection_row["encrypted_refresh_token"]),
            config.encryption_key,
        )
    except (GmailConfigError, ValueError) as exc:
        _stamp_poll_failure(supabase, conn_id, user_key, now_iso)
        return PollOutcome(owner=owner, ok=False, error=str(exc))

    access_token, invalid_grant = await refresh_access_token(
        refresh_token,
        config,
        http_client,
    )
    if not access_token:
        _stamp_poll_failure(supabase, conn_id, user_key, now_iso)
        return PollOutcome(
            owner=owner,
            ok=False,
            invalid_grant=invalid_grant,
            error="Gmail authorization was revoked or expired." if invalid_grant else "Failed to refresh Gmail access token.",
        )

    after_seconds = max(0, watermark_ms - OVERLAP_MS) // 1000
    query = f"from:{KONTOWECKER_SENDER}" + (f" after:{after_seconds}" if after_seconds > 0 else "")
    auth_headers = {"Authorization": f"Bearer {access_token}"}

    try:
        list_resp = await http_client.get(
            GMAIL_MESSAGES_URL,
            params={"q": query, "maxResults": 50},
            headers=auth_headers,
        )
    except httpx.HTTPError as exc:
        _stamp_poll_failure(supabase, conn_id, user_key, now_iso)
        return PollOutcome(owner=owner, ok=False, error=f"Gmail message list failed: {exc}")

    if list_resp.status_code != 200:
        _stamp_poll_failure(supabase, conn_id, user_key, now_iso)
        return PollOutcome(
            owner=owner,
            ok=False,
            error=f"Gmail message list returned HTTP {list_resp.status_code}.",
        )

    try:
        list_payload = list_resp.json()
    except ValueError:
        _stamp_poll_failure(supabase, conn_id, user_key, now_iso)
        return PollOutcome(owner=owner, ok=False, error="Gmail message list returned invalid JSON.")

    messages = (list_payload or {}).get("messages") or []
    message_ids = [str(m["id"]) for m in messages if isinstance(m, dict) and m.get("id")]

    newest_seen = watermark_ms
    rows_to_insert: list[dict[str, Any]] = []
    suspicious = False
    messages_checked = 0

    for msg_id in message_ids:
        if msg_id in seen_set:
            continue

        try:
            msg_resp = await http_client.get(
                f"{GMAIL_MESSAGES_URL}/{msg_id}",
                params={"format": "full"},
                headers=auth_headers,
            )
        except httpx.HTTPError:
            continue

        if msg_resp.status_code != 200:
            continue

        try:
            msg_data = msg_resp.json()
        except ValueError:
            continue

        payload = msg_data.get("payload") if isinstance(msg_data, dict) else None
        if not isinstance(payload, dict):
            continue

        messages_checked += 1
        posted_ms = _parse_internal_date_ms(msg_data.get("internalDate"))
        newest_seen = max(newest_seen, posted_ms)
        posted_at_iso = datetime.fromtimestamp(posted_ms / 1000.0, tz=timezone.utc).isoformat()

        sender = get_header(payload, "From")
        subject = decode_rfc2047(get_header(payload, "Subject"))
        body = extract_plain_body(payload)

        seen_set.add(msg_id)
        seen_list.append(msg_id)

        if not body:
            continue

        lines = parse_kontowecker_email(sender, subject, body)
        if lines is None or len(lines) == 0:
            if looks_transactional(body):
                suspicious = True
            continue

        for idx, line in enumerate(lines):
            rows_to_insert.append(
                {
                    "user_key": user_key,
                    "connection_id": conn_id,
                    "owner": owner,
                    "dedup_key": f"gmail:{owner}:{msg_id}#{idx}",
                    "message_id": msg_id,
                    "kind": line.kind,
                    "counterparty": line.counterparty,
                    "amount": line.amount,
                    "raw_line": line.raw,
                    "reason": line.reason,
                    "posted_at": posted_at_iso,
                    "status": "pending",
                }
            )

    new_captures = 0
    if rows_to_insert:
        upsert_resp = (
            supabase.table("gmail_pending_captures")
            .upsert(
                rows_to_insert,
                on_conflict="user_key,dedup_key",
                ignore_duplicates=True,
            )
            .execute()
        )
        new_captures = len(upsert_resp.data or [])

    update_payload: dict[str, Any] = {
        "watermark_ms": newest_seen,
        "seen_message_ids": seen_list[-SEEN_LIMIT:],
        "last_polled_at": now_iso,
        "last_poll_failed_at": None,
    }
    if new_captures > 0:
        update_payload["last_capture_at"] = now_iso
    if suspicious:
        update_payload["last_suspicious_at"] = now_iso

    (
        supabase.table("gmail_connections")
        .update(update_payload)
        .eq("id", conn_id)
        .eq("user_key", user_key)
        .execute()
    )

    return PollOutcome(
        owner=owner,
        ok=True,
        new_captures=new_captures,
        messages_checked=messages_checked,
        suspicious=suspicious,
    )
