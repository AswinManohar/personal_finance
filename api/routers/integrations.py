"""
Read-only, service-to-service integration endpoints (v1).

Consumed by external aggregators such as Life OS, which pull on a schedule and
on-demand. Every endpoint:

  * is authenticated by a per-user integration token (see get_integration_user_key),
  * is scoped to that single token-owner's data,
  * is read-only (GET only — no create/update/delete here),
  * supports incremental sync via an opaque `since` cursor where applicable.

Writes for loans and stocks — gated behind a `read_write` token — live in
api/routers/integration_finances.py, not here. This module stays read-only.

Recurring-expense semantics (documented for consumers):
  A recurring expense is stored as ONE row of state, not materialized per
  occurrence. The row carries `isRecurring`, `recurringFrequency`
  (weekly | bi-weekly | monthly | quarterly | yearly) and `date` (the anchor /
  first occurrence). Consumers must expand occurrences themselves and must NOT
  count the full amount on every day — otherwise a monthly rent charge would be
  double-counted in a daily rollup.
"""

import base64
import binascii
import re
from datetime import datetime
from zoneinfo import ZoneInfo
from fastapi import APIRouter, Depends, HTTPException, Query
from typing import Optional

from api.dependencies import get_integration_user_key, get_service_supabase_client
from api.models import ExpensesFeed, SavingsHistoryFeed, IncomeSnapshot

BERLIN = ZoneInfo("Europe/Berlin")

router = APIRouter(
    prefix="/v1/integrations",
    tags=["integrations"],
    responses={401: {"description": "Invalid or missing integration token"}},
)


def _require_service_client():
    supabase = get_service_supabase_client()
    if not supabase:
        raise HTTPException(
            status_code=500,
            detail="Integration backend is not configured (service-role key missing)",
        )
    return supabase


def _to_iso(value) -> Optional[str]:
    if value is None:
        return None
    return str(value)


# --- Opaque cursor codec ------------------------------------------------------
# The contract promises an *opaque* cursor (consumers must not parse it). We
# base64url-encode the sort key so the wire format can evolve without breaking
# clients. The sort key is COMPOSITE — "<timestamp>|<row id>" — because the
# timestamp alone loses rows: bulk writes (e.g. pushToCloud) stamp one `now`
# on every record, and a plain gt(timestamp) resume would skip every tied row
# left on the next page. `id` remains the dedup key, so re-pulling the
# boundary row is idempotent.

def _encode_cursor(value: Optional[str], last_id: Optional[str] = None) -> Optional[str]:
    if value is None:
        return None
    raw = str(value) if last_id is None else f"{value}|{last_id}"
    return base64.urlsafe_b64encode(raw.encode("utf-8")).decode("ascii")


_CURSOR_RE = re.compile(r"^[A-Za-z0-9_=-]+$")
_CURSOR_TS_FORBIDDEN_RE = re.compile(r'["\',()\s]')
_CURSOR_ID_RE = re.compile(r"^[A-Za-z0-9_-]{1,128}$")


def _decode_cursor(cursor: Optional[str]) -> Optional[tuple]:
    """Returns (timestamp, last_id) — last_id is None for legacy cursors that
    carried only the timestamp."""
    if not cursor:
        return None
    # urlsafe_b64decode silently drops out-of-alphabet bytes, so validate first
    # to reject obviously bogus cursors instead of querying on garbage.
    if not _CURSOR_RE.fullmatch(cursor):
        raise HTTPException(status_code=400, detail="Malformed `since` cursor")
    try:
        padded = cursor + "=" * (-len(cursor) % 4)
        raw = base64.urlsafe_b64decode(padded.encode("ascii")).decode("utf-8")
    except (binascii.Error, UnicodeDecodeError, ValueError):
        raise HTTPException(status_code=400, detail="Malformed `since` cursor")
    ts, sep, last_id = raw.partition("|")
    if not ts or _CURSOR_TS_FORBIDDEN_RE.search(ts):
        raise HTTPException(status_code=400, detail="Malformed `since` cursor")
    try:
        datetime.fromisoformat(ts.replace("Z", "+00:00"))
    except ValueError:
        raise HTTPException(status_code=400, detail="Malformed `since` cursor")
    if sep:
        if not _CURSOR_ID_RE.fullmatch(last_id):
            raise HTTPException(status_code=400, detail="Malformed `since` cursor")
        return (ts, last_id)
    return (ts, None)


def _apply_since(query, sort_key: str, since_value: Optional[tuple]):
    """Resume strictly after the boundary row without losing timestamp ties.

    rows come back ordered by (sort_key, id); the filter mirrors that:
    sort_key > ts  OR  (sort_key == ts AND id > last_id).
    """
    if since_value is None:
        return query
    ts, last_id = since_value
    if last_id is None:  # legacy timestamp-only cursor
        return query.gt(sort_key, ts)
    return query.or_(
        f'{sort_key}.gt."{ts}",and({sort_key}.eq."{ts}",id.gt."{last_id}")'
    )


def _berlin_date(created_at) -> Optional[str]:
    """Reinterpret a stored instant as the Europe/Berlin calendar day.

    Same rationale as the migration's backfill and resolveExpenseDate on the
    client: this is consulted only for rows written before `date` existed, or
    by a producer (the Telegram bot) that never sets it.
    """
    if not created_at:
        return None
    try:
        parsed = datetime.fromisoformat(str(created_at).replace("Z", "+00:00"))
    except ValueError:
        return None
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=ZoneInfo("UTC"))
    try:
        return parsed.astimezone(BERLIN).date().isoformat()
    except (OverflowError, ValueError):
        # A timestamp at the edge of datetime's range (the write path accepts
        # 9999-12-31T23:59:59Z) cannot be shifted forward into Berlin's
        # offset. The UTC day is the honest fallback; a 500 for the whole
        # feed is not.
        return parsed.date().isoformat()


def _shape_expense(row: dict) -> dict:
    """Map a user_expenses row to the integration contract.

    Deleted rows collapse to a tombstone {id, deleted, updated_at}.
    """
    if row.get("deleted"):
        return {
            "id": row.get("id"),
            "deleted": True,
            "updated_at": _to_iso(row.get("updated_at")),
        }
    return {
        "id": row.get("id"),
        "name": row.get("name"),
        "amount": float(row.get("amount") or 0),
        "category": row.get("category"),
        "vendor": row.get("vendor") or None,
        "isRecurring": bool(row.get("is_recurring")),
        "recurringFrequency": row.get("recurring_frequency") or None,
        # Passed through as the tri-state it is stored as: None is "not
        # decided", and a consumer that flattened it to false would move every
        # undecided subscription onto the bills side.
        "isSubscription": row.get("is_subscription"),
        # Runway (skill's emergency-fund math) treats non-essential spend as
        # the first thing to cut, so it needs this alongside the amount.
        "isEssential": bool(row.get("is_essential")),
        "owner": "partner" if row.get("owner") == "partner" else "me",
        # NOTE: this used to be the full created_at timestamp; it is now the
        # bare YYYY-MM-DD calendar day the money was spent. created_at is
        # still emitted below for a consumer that wants the recorded instant.
        "date": row.get("date") or _berlin_date(row.get("created_at")),
        "created_at": _to_iso(row.get("created_at")),
        "updated_at": _to_iso(row.get("updated_at")),
        "deleted": False,
    }


_EXPENSE_FEED_COLUMNS = (
    "id, name, amount, category, vendor, is_recurring, recurring_frequency, "
    "is_subscription, is_essential, owner, date, created_at, updated_at, deleted"
)
_EXPENSE_FEED_COLUMNS_NO_OWNER = (
    "id, name, amount, category, vendor, is_recurring, recurring_frequency, "
    "is_subscription, is_essential, date, created_at, updated_at, deleted"
)


@router.get("/expenses", response_model=ExpensesFeed, operation_id="integration_expenses_feed")
def expenses_feed(
    since: Optional[str] = Query(
        default=None, description="Opaque cursor from a previous next_cursor; omit for a full backfill"
    ),
    limit: int = Query(default=500, ge=1, le=1000, description="Max records per page"),
    user_key: str = Depends(get_integration_user_key),
):
    """Incremental change feed of expenses, including deletes (tombstones).

    Ordered by `updated_at` ascending so edited and deleted rows resurface.
    `id` is the dedup key — re-pulls are idempotent. `next_cursor` is null once
    the consumer is caught up (a short page), so steady-state polling stops
    cleanly instead of re-fetching the boundary row forever.
    """
    supabase = _require_service_client()
    since_value = _decode_cursor(since)

    def _run_feed(columns: str):
        query = (
            supabase.table("user_expenses")
            .select(columns)
            .eq("user_key", user_key)
        )
        query = _apply_since(query, "updated_at", since_value)
        # Secondary sort on id keeps paging deterministic for equal timestamps.
        return (
            query.order("updated_at", desc=False).order("id", desc=False).limit(limit).execute()
        )

    try:
        try:
            response = _run_feed(_EXPENSE_FEED_COLUMNS)
        except Exception as exc:
            if "owner" not in str(exc).lower():
                raise
            response = _run_feed(_EXPENSE_FEED_COLUMNS_NO_OWNER)
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc))

    rows = response.data or []
    data = [_shape_expense(r) for r in rows]
    next_cursor = (
        _encode_cursor(rows[-1]["updated_at"], rows[-1]["id"]) if len(rows) == limit else None
    )
    return {"data": data, "next_cursor": next_cursor}


@router.get("/savings-history", response_model=SavingsHistoryFeed, operation_id="integration_savings_history")
def savings_history_feed(
    since: Optional[str] = Query(default=None, description="Opaque cursor (created_at) from a previous pull"),
    limit: int = Query(default=500, ge=1, le=1000),
    user_key: str = Depends(get_integration_user_key),
):
    """Net-worth / savings time-series, ordered by `created_at` ascending."""
    supabase = _require_service_client()
    since_value = _decode_cursor(since)

    query = (
        supabase.table("user_savings_history")
        .select(
            "id, created_at, net_worth, total_assets, total_liabilities, "
            "savings_amount, investment_amount, gold_amount, stock_amount"
        )
        .eq("user_key", user_key)
    )
    query = _apply_since(query, "created_at", since_value)

    try:
        response = (
            query.order("created_at", desc=False).order("id", desc=False).limit(limit).execute()
        )
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc))

    rows = response.data or []
    next_cursor = (
        _encode_cursor(rows[-1]["created_at"], rows[-1]["id"]) if len(rows) == limit else None
    )
    return {"data": rows, "next_cursor": next_cursor}


@router.get("/income", response_model=IncomeSnapshot, operation_id="integration_income")
def income_snapshot(user_key: str = Depends(get_integration_user_key)):
    """Current monthly income state for the token owner (not transactional)."""
    supabase = _require_service_client()

    try:
        response = (
            supabase.table("user_income")
            .select("salary_me, salary_partner, updated_at")
            .eq("user_key", user_key)
            .limit(1)
            .execute()
        )
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc))

    if not response.data:
        return {"salaryMe": 0, "salaryPartner": 0, "updatedAt": None}

    row = response.data[0]
    return {
        "salaryMe": float(row.get("salary_me") or 0),
        "salaryPartner": float(row.get("salary_partner") or 0),
        "updatedAt": _to_iso(row.get("updated_at")),
    }
