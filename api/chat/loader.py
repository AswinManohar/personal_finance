from __future__ import annotations

from datetime import date, datetime
from typing import Optional
from zoneinfo import ZoneInfo

from api.chat.analytics import HouseholdFinanceData, num, today_berlin

BERLIN = ZoneInfo("Europe/Berlin")

_EXPENSE_SELECT_RUNGS = (
    "id, name, amount, category, vendor, is_recurring, recurring_frequency, "
    "is_subscription, is_essential, owner, date, created_at",
    "id, name, amount, category, vendor, is_recurring, recurring_frequency, "
    "is_subscription, is_essential, date, created_at",
    "id, name, amount, category, vendor, is_recurring, recurring_frequency, "
    "is_essential, date, created_at",
    "id, name, amount, category, vendor, is_recurring, recurring_frequency, "
    "date, created_at",
)

_MISSING_COLUMN_HINTS = (
    "does not exist",
    "schema cache",
    "could not find",
    "owner",
    "is_subscription",
    "is_essential",
)


def _berlin_date(created_at) -> Optional[str]:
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
        return parsed.date().isoformat()


def _is_missing_column_error(exc: Exception) -> bool:
    msg = str(exc).lower()
    return any(hint in msg for hint in _MISSING_COLUMN_HINTS)


def _shape_expense(row: dict) -> dict:
    raw_date = row.get("date")
    if isinstance(raw_date, date) and not isinstance(raw_date, datetime):
        date_str = raw_date.isoformat()
    elif isinstance(raw_date, datetime):
        date_str = raw_date.date().isoformat()
    elif isinstance(raw_date, str) and raw_date.strip():
        date_str = raw_date.strip()[:10]
    else:
        date_str = _berlin_date(row.get("created_at"))

    return {
        "id": row.get("id"),
        "name": row.get("name") or "",
        "amount": float(num(row.get("amount"))),
        "category": row.get("category") or "Other",
        "vendor": row.get("vendor") or None,
        "isRecurring": bool(row.get("is_recurring")),
        "recurringFrequency": row.get("recurring_frequency") or None,
        "isSubscription": row.get("is_subscription"),
        "isEssential": bool(row.get("is_essential")),
        "date": date_str,
        "owner": "partner" if row.get("owner") == "partner" else "me",
    }


def _load_expenses(supabase, user_id: str) -> list[dict]:
    last_exc: Optional[Exception] = None
    for idx, columns in enumerate(_EXPENSE_SELECT_RUNGS):
        try:
            response = (
                supabase.table("user_expenses")
                .select(columns)
                .eq("user_key", user_id)
                .eq("deleted", False)
                .execute()
            )
            rows = response.data or []
            return [_shape_expense(r) for r in rows if isinstance(r, dict)]
        except Exception as exc:
            last_exc = exc
            if idx < len(_EXPENSE_SELECT_RUNGS) - 1 and _is_missing_column_error(exc):
                continue
            raise
    if last_exc is not None:
        raise last_exc
    return []


def _load_finances_blob(supabase, user_id: str) -> dict:
    response = (
        supabase.table("user_finances")
        .select("data")
        .eq("user_key", user_id)
        .limit(1)
        .execute()
    )
    rows = response.data or []
    if not rows:
        return {}
    blob = rows[0].get("data")
    return blob if isinstance(blob, dict) else {}


def _load_income(supabase, user_id: str, blob: dict) -> dict:
    blob_income = blob.get("income") if isinstance(blob, dict) and isinstance(blob.get("income"), dict) else {}
    raw_entries = blob_income.get("entries")
    entries = (
        [
            e
            for e in raw_entries
            if isinstance(e, dict)
            and num(e.get("amount")) > 0
            and isinstance(e.get("date"), str)
            and e.get("date").strip()
        ]
        if isinstance(raw_entries, list)
        else []
    )

    rows = []
    try:
        response = (
            supabase.table("user_income")
            .select("salary_me, salary_partner")
            .eq("user_key", user_id)
            .limit(1)
            .execute()
        )
        rows = response.data or []
    except Exception:
        rows = []

    if rows:
        s_me = num(rows[0].get("salary_me"))
        s_partner = num(rows[0].get("salary_partner"))
        if s_me > 0 or s_partner > 0:
            result: dict = {"salaryMe": float(s_me), "salaryPartner": float(s_partner)}
            if entries:
                result["entries"] = entries
            return result

    result = {
        "salaryMe": float(num(blob_income.get("salaryMe"))),
        "salaryPartner": float(num(blob_income.get("salaryPartner"))),
    }
    if entries:
        result["entries"] = entries
    return result


def _load_savings_history(supabase, user_id: str) -> list[dict]:
    try:
        query = (
            supabase.table("user_savings_history")
            .select(
                "id, created_at, net_worth, total_assets, total_liabilities, "
                "savings_amount, investment_amount, gold_amount, stock_amount"
            )
            .eq("user_key", user_id)
        )
        if hasattr(query, "order"):
            query = query.order("created_at", desc=True)
        response = query.limit(24).execute()
        return [r for r in (response.data or []) if isinstance(r, dict)]
    except Exception:
        return []


def _load_pending_captures_count(supabase, user_id: str) -> int:
    try:
        response = (
            supabase.table("gmail_pending_captures")
            .select("id")
            .eq("user_key", user_id)
            .eq("status", "pending")
            .execute()
        )
        return len(response.data or [])
    except Exception:
        return 0


def _load_connected_owners(supabase, user_id: str) -> list[str]:
    try:
        response = (
            supabase.table("gmail_connections")
            .select("owner")
            .eq("user_key", user_id)
            .execute()
        )
        owners = {
            r.get("owner")
            for r in (response.data or [])
            if isinstance(r, dict) and r.get("owner") in ("me", "partner")
        }
        return [ow for ow in ("me", "partner") if ow in owners]
    except Exception:
        return []


def load_household_finance_data(
    supabase,
    user_id: str,
    today: Optional[date] = None,
) -> HouseholdFinanceData:
    as_of = today or today_berlin()
    expenses = _load_expenses(supabase, user_id)
    finances_blob = _load_finances_blob(supabase, user_id)
    income = _load_income(supabase, user_id, finances_blob)
    savings_history = _load_savings_history(supabase, user_id)
    pending_captures_count = _load_pending_captures_count(supabase, user_id)
    connected_owners = _load_connected_owners(supabase, user_id)

    return HouseholdFinanceData(
        expenses=expenses,
        income=income,
        finances_blob=finances_blob,
        savings_history=savings_history,
        pending_captures_count=pending_captures_count,
        connected_owners=connected_owners,
        as_of=as_of,
    )
