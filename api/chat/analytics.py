from __future__ import annotations

import re
from dataclasses import dataclass, field
from datetime import date, datetime, timedelta
from decimal import Decimal, InvalidOperation
from typing import Iterable, Optional, Union
from zoneinfo import ZoneInfo

BERLIN = ZoneInfo("Europe/Berlin")
TWO = Decimal("0.01")

MONTHLY_FACTORS: dict[str, Decimal] = {
    "weekly": Decimal(52) / Decimal(12),
    "bi-weekly": Decimal(26) / Decimal(12),
    "monthly": Decimal(1),
    "quarterly": Decimal(1) / Decimal(3),
    "yearly": Decimal(1) / Decimal(12),
}

FREQ_STEP: dict[str, tuple[str, int]] = {
    "weekly": ("days", 7),
    "bi-weekly": ("days", 14),
    "monthly": ("months", 1),
    "quarterly": ("months", 3),
    "yearly": ("months", 12),
}

SUBSCRIPTION_NAME_RE = re.compile(
    r"netflix|spotify|prime|disney|gym|icloud|storage|membership|subscription|apple|youtube",
    re.I,
)

ALL_GOAL_SOURCES = ("cash", "stocks", "mutualFunds", "gold", "other")
VALID_OWNERS = ("all", "me", "partner")
VALID_GROUP_BY = ("category", "month", "owner", "vendor")
MAX_LAST_DAYS = 3650
MAX_OCCURRENCES = 5_000


def today_berlin() -> date:
    return datetime.now(BERLIN).date()


def num(v) -> Decimal:
    """Coerce any value to a finite Decimal; invalid input becomes 0."""
    if v is None:
        return Decimal(0)
    if isinstance(v, bool):
        return Decimal(1) if v else Decimal(0)
    if isinstance(v, Decimal):
        return v if v.is_finite() else Decimal(0)
    try:
        d = Decimal(str(v))
    except (InvalidOperation, ValueError, TypeError):
        return Decimal(0)
    return d if d.is_finite() else Decimal(0)


def q2(v: Decimal) -> float:
    return float(v.quantize(TWO))


def _owner(expense: dict) -> str:
    return "partner" if expense.get("owner") == "partner" else "me"


def _normalize_owner_filter(owner: Optional[str]) -> str:
    cleaned = (owner or "all").strip().lower()
    if cleaned not in VALID_OWNERS:
        raise ValueError(f"Invalid owner filter {owner!r}; expected one of {VALID_OWNERS}")
    return cleaned


def _parse_date(value: Union[str, date]) -> date:
    if isinstance(value, date) and not isinstance(value, datetime):
        return value
    if isinstance(value, datetime):
        return value.date()
    if isinstance(value, str):
        return date.fromisoformat(value.strip()[:10])
    raise ValueError(f"Invalid date value: {value!r}")


def _safe_expense_date(expense: dict) -> Optional[date]:
    raw = expense.get("date")
    if not raw:
        return None
    try:
        return _parse_date(raw)
    except ValueError:
        return None


def _last_day_of_month(year: int, month: int) -> int:
    if month == 12:
        return 31
    nxt = date(year, month + 1, 1)
    return (nxt - timedelta(days=1)).day


def month_bounds(ref: date) -> tuple[date, date]:
    lo = date(ref.year, ref.month, 1)
    hi = date(ref.year, ref.month, _last_day_of_month(ref.year, ref.month))
    return lo, hi


def _add_months_clamped(d: date, months: int) -> date:
    total = d.year * 12 + (d.month - 1) + months
    year, month_zero = divmod(total, 12)
    month = month_zero + 1
    day = min(d.day, _last_day_of_month(year, month))
    return date(year, month, day)


def monthly_amount(expense: dict) -> Decimal:
    if not expense.get("isRecurring"):
        return Decimal(0)
    freq = expense.get("recurringFrequency") or "monthly"
    factor = MONTHLY_FACTORS.get(freq, Decimal(1))
    return num(expense.get("amount")) * factor


def monthly_essentials(expenses: Iterable[dict]) -> Decimal:
    return sum((monthly_amount(e) for e in expenses if e.get("isEssential")), Decimal(0))


def runway_months(liquid_cash, essentials_per_month: Decimal) -> Optional[Decimal]:
    if essentials_per_month > 0:
        return num(liquid_cash) / essentials_per_month
    return None


def is_subscription(expense: dict) -> bool:
    stored = expense.get("isSubscription")
    if stored is not None:
        return bool(stored)
    if SUBSCRIPTION_NAME_RE.search(expense.get("name") or ""):
        return True
    freq = expense.get("recurringFrequency")
    is_monthly = not freq or freq == "monthly"
    return bool(
        (not expense.get("isEssential"))
        and is_monthly
        and expense.get("category") in ("Entertainment", "Other")
    )


def occurrences_in_window(expense: dict, lo: date, hi: date) -> list[dict]:
    if not expense.get("isRecurring"):
        return []
    anchor = _safe_expense_date(expense)
    if anchor is None or anchor > hi:
        return []
    freq = expense.get("recurringFrequency") or "monthly"
    kind, step = FREQ_STEP.get(freq, FREQ_STEP["monthly"])

    amt = num(expense.get("amount"))
    occurrences: list[dict] = []
    n = 0
    while n <= 100_000 and len(occurrences) < MAX_OCCURRENCES:
        try:
            if kind == "days":
                occ = anchor + timedelta(days=step * n)
            else:
                occ = _add_months_clamped(anchor, step * n)
        except (OverflowError, ValueError):
            break
        if occ > hi:
            break
        if occ >= lo and occ >= anchor:
            occurrences.append(
                {
                    "id": expense.get("id"),
                    "name": expense.get("name") or "",
                    "vendor": expense.get("vendor"),
                    "category": expense.get("category") or "Other",
                    "owner": _owner(expense),
                    "date": occ.isoformat(),
                    "amount_decimal": amt,
                    "amount": q2(amt),
                    "is_recurring": True,
                }
            )
        n += 1
    return occurrences


def remaining_balance(
    monthly_payment, annual_rate_percent, term_months, installments_paid=0
) -> Optional[Decimal]:
    pmt = num(monthly_payment)
    rate = num(annual_rate_percent)
    term = int(num(term_months))
    paid = int(num(installments_paid))

    if pmt <= 0 or term <= 0 or rate < 0 or paid < 0:
        return None

    left = term - paid
    if left <= 0:
        return Decimal(0)

    r = rate / Decimal(100) / Decimal(12)
    if r == 0:
        return pmt * left

    one_plus_r = Decimal(1) + r
    factor = Decimal(str(float(one_plus_r) ** (-left)))
    return pmt * ((Decimal(1) - factor) / r)


def current_balance(loan: dict) -> Decimal:
    derived = remaining_balance(
        loan.get("monthlyPayment"),
        loan.get("interestRate"),
        loan.get("termMonths"),
        loan.get("installmentsPaid"),
    )
    return num(loan.get("balance")) if derived is None else derived


def monthly_interest(loan: dict) -> Decimal:
    return current_balance(loan) * (num(loan.get("interestRate")) / Decimal(100)) / Decimal(12)


def total_loan_balance(loans: Iterable[dict]) -> Decimal:
    return sum((current_balance(loan) for loan in loans), Decimal(0))


def sort_by_avalanche(loans: list[dict]) -> list[dict]:
    return sorted(loans, key=lambda l: num(l.get("interestRate")), reverse=True)


@dataclass
class AssetBreakdown:
    cash: Decimal
    stocks: Decimal
    mutual_funds: Decimal
    gold: Decimal
    other: Decimal

    def total(self) -> Decimal:
        return self.cash + self.stocks + self.mutual_funds + self.gold + self.other


def asset_breakdown(
    net_worth_data: Optional[dict], stocks: list[dict], portfolio: list[dict]
) -> AssetBreakdown:
    nwd = net_worth_data or {}
    stocks_val = sum(
        (num(s.get("quantity")) * (num(s.get("currentPrice")) or num(s.get("buyPrice"))) for s in stocks),
        Decimal(0),
    )
    mutual_funds_val = sum((num(p.get("currentValue")) for p in portfolio), Decimal(0))
    return AssetBreakdown(
        cash=num(nwd.get("accumulatedSavings")),
        stocks=stocks_val,
        mutual_funds=mutual_funds_val,
        gold=num(nwd.get("goldInvestment")),
        other=num(nwd.get("otherAssets")),
    )


def goal_savings(breakdown: AssetBreakdown, sources: Optional[Iterable[str]] = None) -> Decimal:
    keys = list(sources) if sources is not None else list(ALL_GOAL_SOURCES)
    mapping = {
        "cash": breakdown.cash,
        "stocks": breakdown.stocks,
        "mutualFunds": breakdown.mutual_funds,
        "gold": breakdown.gold,
        "other": breakdown.other,
    }
    return sum((mapping.get(k, Decimal(0)) for k in keys), Decimal(0))


def fund_contributed_in_month(contributions: Optional[Iterable[dict]], lo: str, hi: str) -> Decimal:
    total = Decimal(0)
    for c in contributions or []:
        if not isinstance(c, dict):
            continue
        d = c.get("date")
        if isinstance(d, str) and lo <= d <= hi:
            total += num(c.get("amount"))
    return total


@dataclass
class HouseholdFinanceData:
    expenses: list[dict] = field(default_factory=list)
    income: dict = field(default_factory=lambda: {"salaryMe": 0, "salaryPartner": 0})
    finances_blob: dict = field(default_factory=dict)
    savings_history: list[dict] = field(default_factory=list)
    pending_captures_count: int = 0
    connected_owners: list[str] = field(default_factory=list)
    as_of: date = field(default_factory=today_berlin)


def _pending_note(data: HouseholdFinanceData) -> Optional[str]:
    if data.pending_captures_count > 0:
        n = data.pending_captures_count
        noun = "capture is" if n == 1 else "captures are"
        return (
            f"{n} pending Gmail {noun} awaiting confirmation in Expenses "
            "and not yet included in these figures."
        )
    return None


def _validate_last_days(last_days: Optional[int]) -> Optional[int]:
    if last_days is None:
        return None
    if (
        isinstance(last_days, bool)
        or not isinstance(last_days, int)
        or last_days < 1
        or last_days > MAX_LAST_DAYS
    ):
        raise ValueError(f"last_days must be an integer between 1 and {MAX_LAST_DAYS}")
    return last_days


def _resolve_default_window(
    as_of: date,
    start_date: Optional[Union[str, date]],
    end_date: Optional[Union[str, date]],
    last_days: Optional[int] = None,
) -> tuple[date, date, list[str]]:
    days_opt = _validate_last_days(last_days)
    notes: list[str] = []
    try:
        if start_date is None and end_date is None:
            hi = as_of
            if days_opt is not None:
                lo = hi - timedelta(days=days_opt - 1)
            else:
                lo = hi - timedelta(days=29)
                notes.append(f"No date range specified; defaulted to the last 30 days ({lo.isoformat()} to {hi.isoformat()}).")
        elif start_date is None and end_date is not None:
            hi = _parse_date(end_date)
            days = days_opt if days_opt is not None else 30
            lo = hi - timedelta(days=days - 1)
        else:
            lo = _parse_date(start_date)
            hi = _parse_date(end_date) if end_date is not None else as_of
            if days_opt is not None:
                notes.append("Explicit start_date was provided; ignored last_days.")
    except OverflowError as exc:
        raise ValueError("Date range is out of supported bounds") from exc

    if lo > hi:
        lo, hi = hi, lo
        notes.append("start_date was after end_date; dates were swapped.")
    return lo, hi, notes


def _is_recurring_or_subscription(expense: dict) -> bool:
    return bool(expense.get("isRecurring")) or expense.get("isSubscription") is True


def _collect_window_entries(
    expenses: list[dict],
    lo: date,
    hi: date,
    *,
    owner: str = "all",
    category: Optional[str] = None,
    include_recurring: bool = True,
) -> tuple[list[dict], Decimal, Decimal]:
    cat_lower = category.strip().lower() if category else None
    lo_s, hi_s = lo.isoformat(), hi.isoformat()

    entries: list[dict] = []
    one_off_total = Decimal(0)
    recurring_total = Decimal(0)

    for e in expenses:
        row_owner = _owner(e)
        if owner != "all" and row_owner != owner:
            continue
        row_cat = e.get("category") or "Other"
        if cat_lower and row_cat.lower() != cat_lower:
            continue

        if not include_recurring and _is_recurring_or_subscription(e):
            continue

        if e.get("isRecurring"):
            for occ in occurrences_in_window(e, lo, hi):
                recurring_total += occ["amount_decimal"]
                entries.append(occ)
        else:
            d = _safe_expense_date(e)
            if d is None:
                continue
            d_s = d.isoformat()
            if lo_s <= d_s <= hi_s:
                amt = num(e.get("amount"))
                one_off_total += amt
                entries.append(
                    {
                        "id": e.get("id"),
                        "name": e.get("name") or "",
                        "vendor": e.get("vendor"),
                        "category": row_cat,
                        "owner": row_owner,
                        "date": d_s,
                        "amount_decimal": amt,
                        "amount": q2(amt),
                        "is_recurring": False,
                    }
                )

    return entries, one_off_total, recurring_total


@dataclass
class _SpendBucket:
    total: Decimal = Decimal(0)
    count: int = 0


def query_spending(
    data: HouseholdFinanceData,
    *,
    owner: str = "all",
    start_date: Optional[Union[str, date]] = None,
    end_date: Optional[Union[str, date]] = None,
    last_days: Optional[int] = None,
    category: Optional[str] = None,
    group_by: str = "category",
    include_recurring: bool = True,
) -> dict:
    owner_norm = _normalize_owner_filter(owner)
    group_norm = (group_by or "category").strip().lower()
    if group_norm not in VALID_GROUP_BY:
        raise ValueError(f"Invalid group_by {group_by!r}; expected one of {VALID_GROUP_BY}")

    lo, hi, notes = _resolve_default_window(data.as_of, start_date, end_date, last_days=last_days)
    entries, one_off_total, recurring_total = _collect_window_entries(
        data.expenses,
        lo,
        hi,
        owner=owner_norm,
        category=category,
        include_recurring=include_recurring,
    )
    total = one_off_total + recurring_total

    buckets: dict[str, _SpendBucket] = {}
    for item in entries:
        if group_norm == "category":
            key = item["category"]
        elif group_norm == "month":
            key = item["date"][:7]
        elif group_norm == "owner":
            key = item["owner"]
        else:
            key = item["vendor"] or item["name"] or "Unknown"

        bucket = buckets.setdefault(key, _SpendBucket())
        bucket.total += item["amount_decimal"]
        bucket.count += 1

    if group_norm == "month":
        sorted_keys = sorted(buckets.keys())
    else:
        sorted_keys = sorted(buckets.keys(), key=lambda k: (-buckets[k].total, k))

    groups = [
        {
            "key": k,
            "total_eur": q2(buckets[k].total),
            "count": buckets[k].count,
            "share_pct": q2((buckets[k].total / total) * Decimal(100)) if total > 0 else 0.0,
        }
        for k in sorted_keys
    ]

    top_sorted = sorted(
        entries,
        key=lambda item: (-item["amount_decimal"], item["date"]),
    )[:10]
    top_expenses = [
        {
            "id": item["id"],
            "name": item["name"],
            "vendor": item["vendor"],
            "category": item["category"],
            "owner": item["owner"],
            "date": item["date"],
            "amount_eur": q2(item["amount_decimal"]),
            "is_recurring": item["is_recurring"],
        }
        for item in top_sorted
    ]

    if include_recurring:
        notes.append("Recurring expenses are counted by their due-date occurrences inside the window.")
    else:
        notes.append("Recurring expenses and subscriptions are excluded from this query.")

    if owner_norm == "partner" and not any(_owner(e) == "partner" for e in data.expenses):
        notes.append("No partner expenses are logged yet.")

    pending = _pending_note(data)
    if pending:
        notes.append(pending)

    return {
        "as_of": data.as_of.isoformat(),
        "window": {"from": lo.isoformat(), "to": hi.isoformat()},
        "owner": owner_norm,
        "category": category,
        "group_by": group_norm,
        "include_recurring": include_recurring,
        "total_eur": q2(total),
        "one_off_total_eur": q2(one_off_total),
        "recurring_total_eur": q2(recurring_total),
        "count": len(entries),
        "groups": groups,
        "top_expenses": top_expenses,
        "notes": notes,
    }


def search_expenses(
    data: HouseholdFinanceData,
    *,
    query: str,
    owner: str = "all",
    start_date: Optional[Union[str, date]] = None,
    end_date: Optional[Union[str, date]] = None,
    last_days: Optional[int] = None,
    category: Optional[str] = None,
    min_amount: Optional[float] = None,
    max_amount: Optional[float] = None,
    include_recurring: bool = True,
    limit: int = 25,
) -> dict:
    owner_norm = _normalize_owner_filter(owner)
    days_opt = _validate_last_days(last_days)
    clamped_limit = max(1, min(int(limit), 100))
    notes: list[str] = []

    lo_s: Optional[str] = None
    hi_s: Optional[str] = None
    window: Optional[dict] = None
    try:
        if start_date is None and end_date is None:
            if days_opt is not None:
                hi = data.as_of
                lo = hi - timedelta(days=days_opt - 1)
                lo_s, hi_s = lo.isoformat(), hi.isoformat()
                window = {"from": lo_s, "to": hi_s}
        elif start_date is None and end_date is not None and days_opt is not None:
            hi = _parse_date(end_date)
            lo = hi - timedelta(days=days_opt - 1)
            lo_s, hi_s = lo.isoformat(), hi.isoformat()
            window = {"from": lo_s, "to": hi_s}
        else:
            lo = _parse_date(start_date) if start_date is not None else date(1900, 1, 1)
            hi = _parse_date(end_date) if end_date is not None else data.as_of
            if start_date is not None and days_opt is not None:
                notes.append("Explicit start_date was provided; ignored last_days.")
            if lo > hi:
                lo, hi = hi, lo
                notes.append("start_date was after end_date; dates were swapped.")
            lo_s, hi_s = lo.isoformat(), hi.isoformat()
            window = {"from": lo_s if start_date is not None else None, "to": hi_s}
    except OverflowError as exc:
        raise ValueError("Date range is out of supported bounds") from exc

    raw_query = (query or "").strip().lower()
    tokens = [t for t in re.split(r"[\s,;:/_-]+", raw_query) if t]
    cat_lower = category.strip().lower() if category else None
    min_d = num(min_amount) if min_amount is not None else None
    max_d = num(max_amount) if max_amount is not None else None

    matched: list[tuple[dict, Decimal, str]] = []
    for e in data.expenses:
        if not include_recurring and _is_recurring_or_subscription(e):
            continue

        row_owner = _owner(e)
        if owner_norm != "all" and row_owner != owner_norm:
            continue

        row_cat = e.get("category") or "Other"
        if cat_lower and row_cat.lower() != cat_lower:
            continue

        d = _safe_expense_date(e)
        d_s = d.isoformat() if d is not None else ""
        if lo_s is not None and hi_s is not None:
            if not d_s or not (lo_s <= d_s <= hi_s):
                continue

        amt = num(e.get("amount"))
        if min_d is not None and amt < min_d:
            continue
        if max_d is not None and amt > max_d:
            continue

        if raw_query:
            haystack = " ".join(
                part for part in (e.get("name"), e.get("vendor"), row_cat) if part
            ).lower()
            if raw_query not in haystack and not all(tok in haystack for tok in tokens):
                continue

        matched.append((e, amt, d_s))

    matched.sort(key=lambda pair: (pair[2], pair[1], (pair[0].get("name") or "").lower()), reverse=True)
    total = sum((amt for _, amt, _ in matched), Decimal(0))
    truncated = len(matched) > clamped_limit

    if not include_recurring:
        notes.append("Recurring expenses and subscriptions are excluded from this search.")

    if truncated:
        notes.append(f"Showing first {clamped_limit} of {len(matched)} matching expenses; total reflects all {len(matched)} matches.")

    pending = _pending_note(data)
    if pending:
        notes.append(pending)

    return {
        "as_of": data.as_of.isoformat(),
        "query": query,
        "owner": owner_norm,
        "window": window,
        "include_recurring": include_recurring,
        "total_eur": q2(total),
        "count": len(matched),
        "truncated": truncated,
        "matches": [
            {
                "id": e.get("id"),
                "name": e.get("name") or "",
                "vendor": e.get("vendor"),
                "category": e.get("category") or "Other",
                "owner": _owner(e),
                "date": d_s or None,
                "amount_eur": q2(amt),
                "is_recurring": bool(e.get("isRecurring")),
                "recurring_frequency": e.get("recurringFrequency"),
            }
            for e, amt, d_s in matched[:clamped_limit]
        ],
        "notes": notes,
    }


def compare_owners(
    data: HouseholdFinanceData,
    *,
    start_date: Optional[Union[str, date]] = None,
    end_date: Optional[Union[str, date]] = None,
    last_days: Optional[int] = None,
    category: Optional[str] = None,
    include_recurring: bool = True,
) -> dict:
    lo, hi, notes = _resolve_default_window(data.as_of, start_date, end_date, last_days=last_days)
    entries, _, _ = _collect_window_entries(
        data.expenses,
        lo,
        hi,
        owner="all",
        category=category,
        include_recurring=include_recurring,
    )

    totals: dict[str, Decimal] = {"me": Decimal(0), "partner": Decimal(0)}
    counts: dict[str, int] = {"me": 0, "partner": 0}
    cats: dict[str, dict[str, Decimal]] = {"me": {}, "partner": {}, "combined": {}}

    for item in entries:
        ow = item["owner"]
        cat = item["category"]
        amt = item["amount_decimal"]
        totals[ow] += amt
        counts[ow] += 1
        cats[ow][cat] = cats[ow].get(cat, Decimal(0)) + amt
        cats["combined"][cat] = cats["combined"].get(cat, Decimal(0)) + amt

    combined_total = totals["me"] + totals["partner"]
    combined_count = counts["me"] + counts["partner"]

    def _fmt_cats(cat_map: dict[str, Decimal]) -> dict[str, float]:
        return {
            k: q2(v)
            for k, v in sorted(cat_map.items(), key=lambda kv: (-kv[1], kv[0]))
        }

    def _owner_block(ow: str) -> dict:
        t = totals[ow]
        share = q2((t / combined_total) * Decimal(100)) if combined_total > 0 else 0.0
        return {
            "total_eur": q2(t),
            "count": counts[ow],
            "share_pct": share,
            "by_category": _fmt_cats(cats[ow]),
        }

    partner_ever = any(_owner(e) == "partner" for e in data.expenses)
    if not partner_ever:
        notes.append("Partner has 0 expenses logged overall.")
    elif counts["partner"] == 0:
        notes.append("Partner has 0 expenses in this window.")

    if include_recurring:
        notes.append("Recurring expenses are counted by their due-date occurrences inside the window.")
    else:
        notes.append("Recurring expenses and subscriptions are excluded from this comparison.")

    pending = _pending_note(data)
    if pending:
        notes.append(pending)

    return {
        "as_of": data.as_of.isoformat(),
        "window": {"from": lo.isoformat(), "to": hi.isoformat()},
        "category": category,
        "include_recurring": include_recurring,
        "me": _owner_block("me"),
        "partner": _owner_block("partner"),
        "combined": {
            "total_eur": q2(combined_total),
            "count": combined_count,
            "share_pct": 100.0 if combined_total > 0 else 0.0,
            "by_category": _fmt_cats(cats["combined"]),
        },
        "notes": notes,
    }


def _extra_incoming_in_window(
    income: dict, lo_s: str, hi_s: str
) -> tuple[Decimal, Decimal, Decimal]:
    me = Decimal(0)
    partner = Decimal(0)
    raw_entries = income.get("entries") if isinstance(income, dict) else None
    if not isinstance(raw_entries, list):
        return Decimal(0), Decimal(0), Decimal(0)
    for entry in raw_entries:
        if not isinstance(entry, dict):
            continue
        d = entry.get("date")
        if not isinstance(d, str):
            continue
        d_s = d.strip()[:10]
        if not d_s or not (lo_s <= d_s <= hi_s):
            continue
        amt = num(entry.get("amount"))
        if amt <= 0:
            continue
        if entry.get("owner") == "partner":
            partner += amt
        else:
            me += amt
    return me + partner, me, partner


def get_monthly_budget(
    data: HouseholdFinanceData,
    *,
    year: Optional[int] = None,
    month: Optional[int] = None,
) -> dict:
    y = data.as_of.year if year is None else int(year)
    m = data.as_of.month if month is None else int(month)
    if not (1 <= m <= 12):
        raise ValueError(f"Invalid month {m}; expected 1..12")
    if not (1900 <= y <= 2999):
        raise ValueError(f"Invalid year {y}")

    lo, hi = month_bounds(date(y, m, 1))
    lo_s, hi_s = lo.isoformat(), hi.isoformat()

    salary_me = num(data.income.get("salaryMe"))
    salary_partner = num(data.income.get("salaryPartner"))
    extra_total, _extra_me, _extra_partner = _extra_incoming_in_window(data.income, lo_s, hi_s)
    income_total = salary_me + salary_partner + extra_total

    one_off_me = Decimal(0)
    one_off_partner = Decimal(0)
    recurring_bills_monthly = Decimal(0)
    subscriptions_monthly = Decimal(0)

    for e in data.expenses:
        if e.get("isRecurring"):
            m_amt = monthly_amount(e)
            if is_subscription(e):
                subscriptions_monthly += m_amt
            else:
                recurring_bills_monthly += m_amt
        else:
            d = _safe_expense_date(e)
            if d is None:
                continue
            d_s = d.isoformat()
            if lo_s <= d_s <= hi_s:
                amt = num(e.get("amount"))
                if _owner(e) == "partner":
                    one_off_partner += amt
                else:
                    one_off_me += amt

    one_off_total = one_off_me + one_off_partner
    essential_monthly = monthly_essentials(data.expenses)
    total_monthly_spend = one_off_total + recurring_bills_monthly + subscriptions_monthly
    net_surplus = income_total - total_monthly_spend
    unspent_savings = max(Decimal(0), net_surplus)
    savings_rate_pct = q2((net_surplus / income_total) * Decimal(100)) if income_total > 0 else None

    ef = data.finances_blob.get("emergencyFund") if isinstance(data.finances_blob, dict) else None
    to_fund = fund_contributed_in_month(
        ef.get("contributions") if isinstance(ef, dict) else None, lo_s, hi_s
    )
    remainder_after_fund = income_total - total_monthly_spend - to_fund

    notes = [
        "Matches Cashflow's This Month card: one-off expenses dated in the month plus every recurring row at its monthly-equivalent amount.",
    ]
    pending = _pending_note(data)
    if pending:
        notes.append(pending)

    return {
        "as_of": data.as_of.isoformat(),
        "month": f"{y:04d}-{m:02d}",
        "window": {"from": lo_s, "to": hi_s},
        "income": {
            "salary_me": q2(salary_me),
            "salary_partner": q2(salary_partner),
            "extra_incoming": q2(extra_total),
            "total": q2(income_total),
        },
        "one_off_spend": {
            "total": q2(one_off_total),
            "me": q2(one_off_me),
            "partner": q2(one_off_partner),
        },
        "recurring_bills_monthly": q2(recurring_bills_monthly),
        "subscriptions_monthly": q2(subscriptions_monthly),
        "essential_monthly": q2(essential_monthly),
        "total_monthly_spend": q2(total_monthly_spend),
        "emergency_fund_contributed": q2(to_fund),
        "left_after_fund": q2(max(Decimal(0), remainder_after_fund)),
        "over_after_fund": q2(max(Decimal(0), -remainder_after_fund)),
        "net_surplus": q2(net_surplus),
        "unspent_savings": q2(unspent_savings),
        "savings_rate_pct": savings_rate_pct,
        "notes": notes,
    }


def get_recurring_and_subscriptions(
    data: HouseholdFinanceData,
    *,
    owner: str = "all",
) -> dict:
    owner_norm = _normalize_owner_filter(owner)

    bills: list[tuple[Decimal, dict]] = []
    subscriptions: list[tuple[Decimal, dict]] = []
    bills_monthly = Decimal(0)
    subs_monthly = Decimal(0)

    for e in data.expenses:
        if not e.get("isRecurring"):
            continue
        row_owner = _owner(e)
        if owner_norm != "all" and row_owner != owner_norm:
            continue

        m_amt = monthly_amount(e)
        sub = is_subscription(e)
        item = {
            "id": e.get("id"),
            "name": e.get("name") or "",
            "vendor": e.get("vendor"),
            "category": e.get("category") or "Other",
            "owner": row_owner,
            "frequency": e.get("recurringFrequency") or "monthly",
            "native_amount_eur": q2(num(e.get("amount"))),
            "monthly_equivalent_eur": q2(m_amt),
            "annualized_eur": q2(m_amt * Decimal(12)),
            "is_essential": bool(e.get("isEssential")),
            "is_subscription": sub,
            "anchor_date": e.get("date"),
        }
        if sub:
            subs_monthly += m_amt
            subscriptions.append((m_amt, item))
        else:
            bills_monthly += m_amt
            bills.append((m_amt, item))

    bills.sort(key=lambda pair: (-pair[0], pair[1]["name"].lower()))
    subscriptions.sort(key=lambda pair: (-pair[0], pair[1]["name"].lower()))
    total_monthly = bills_monthly + subs_monthly

    notes = [
        "Explicit isSubscription flag takes precedence; otherwise Cashflow's name and category/cadence heuristic classifies bills vs subscriptions.",
        "Missing recurring frequency is treated as monthly.",
    ]
    if owner_norm == "partner" and not any(
        e.get("isRecurring") and _owner(e) == "partner" for e in data.expenses
    ):
        notes.append("No partner recurring expenses or subscriptions are logged.")
    pending = _pending_note(data)
    if pending:
        notes.append(pending)

    return {
        "as_of": data.as_of.isoformat(),
        "owner": owner_norm,
        "bills_monthly_eur": q2(bills_monthly),
        "bills_annualized_eur": q2(bills_monthly * Decimal(12)),
        "subscriptions_monthly_eur": q2(subs_monthly),
        "subscriptions_annualized_eur": q2(subs_monthly * Decimal(12)),
        "total_monthly_eur": q2(total_monthly),
        "total_annualized_eur": q2(total_monthly * Decimal(12)),
        "bills": [item for _, item in bills],
        "subscriptions": [item for _, item in subscriptions],
        "notes": notes,
    }


def get_financial_overview(data: HouseholdFinanceData) -> dict:
    blob = data.finances_blob if isinstance(data.finances_blob, dict) else {}
    loans_raw = [l for l in (blob.get("loans") or []) if isinstance(l, dict)]
    stocks_raw = [s for s in (blob.get("stocks") or []) if isinstance(s, dict)]
    portfolio_raw = [p for p in (blob.get("portfolio") or []) if isinstance(p, dict)]
    nwd = blob.get("netWorthData") if isinstance(blob.get("netWorthData"), dict) else None
    ef = blob.get("emergencyFund") if isinstance(blob.get("emergencyFund"), dict) else {}
    goal = blob.get("goal") if isinstance(blob.get("goal"), dict) else None
    fire = blob.get("fire") if isinstance(blob.get("fire"), dict) else None

    salary_me = num(data.income.get("salaryMe"))
    salary_partner = num(data.income.get("salaryPartner"))
    income_total = salary_me + salary_partner

    breakdown = asset_breakdown(nwd, stocks_raw, portfolio_raw)
    total_assets = breakdown.total()

    notes: list[str] = []

    loans_out: list[dict] = []
    total_monthly_payment = Decimal(0)
    total_monthly_interest = Decimal(0)
    for loan in loans_raw:
        bal = current_balance(loan)
        derived = remaining_balance(
            loan.get("monthlyPayment"),
            loan.get("interestRate"),
            loan.get("termMonths"),
            loan.get("installmentsPaid"),
        )
        m_int = monthly_interest(loan)
        m_pmt = num(loan.get("monthlyPayment"))
        total_monthly_payment += m_pmt
        total_monthly_interest += m_int

        term = int(num(loan.get("termMonths"))) if loan.get("termMonths") else None
        paid = int(num(loan.get("installmentsPaid"))) if loan.get("installmentsPaid") is not None else 0
        left = max(0, term - paid) if term else None
        payoff_month = None
        if left is not None and left > 0:
            total_m = data.as_of.year * 12 + (data.as_of.month - 1) + left
            py, pm = divmod(total_m, 12)
            payoff_month = f"{py:04d}-{pm + 1:02d}"

        loans_out.append(
            {
                "id": loan.get("id"),
                "name": loan.get("name"),
                "lender": loan.get("lender"),
                "current_balance": q2(bal),
                "monthly_interest": q2(m_int),
                "monthly_payment": q2(m_pmt),
                "interest_rate": q2(num(loan.get("interestRate"))),
                "installments_left": left,
                "payoff_month": payoff_month,
                "balance_source": "schedule" if derived is not None else "stored",
            }
        )

    loan_balance_total = total_loan_balance(loans_raw)
    if not loans_raw and nwd and nwd.get("remainingLoan") is not None:
        total_liabilities = num(nwd.get("remainingLoan"))
        notes.append("No itemized loans on file; liabilities fell back to netWorthData.remainingLoan.")
    else:
        total_liabilities = loan_balance_total

    net_worth = total_assets - total_liabilities

    stocks_by_symbol: dict[str, list[dict]] = {}
    for s in stocks_raw:
        sym = str(s.get("symbol") or "").upper()
        stocks_by_symbol.setdefault(sym, []).append(s)
    stocks_summary = []
    for sym, lots in sorted(stocks_by_symbol.items()):
        qty = sum((num(l.get("quantity")) for l in lots), Decimal(0))
        cost = sum((num(l.get("quantity")) * num(l.get("buyPrice")) for l in lots), Decimal(0))
        val = sum(
            (num(l.get("quantity")) * (num(l.get("currentPrice")) or num(l.get("buyPrice"))) for l in lots),
            Decimal(0),
        )
        avg_cost = (cost / qty) if qty > 0 else Decimal(0)
        stocks_summary.append(
            {
                "symbol": sym,
                "quantity": q2(qty),
                "average_cost": q2(avg_cost),
                "value_eur": q2(val),
            }
        )
    if stocks_raw:
        notes.append("Stock values use stored currentPrice when > 0, otherwise buyPrice (cost basis).")

    portfolio_summary = [
        {
            "id": p.get("id"),
            "name": p.get("name"),
            "current_value_eur": q2(num(p.get("currentValue"))),
        }
        for p in portfolio_raw
    ]

    ef_target = num(ef.get("targetAmount"))
    ef_current = num(ef.get("currentAmount"))
    ef_gap = max(Decimal(0), ef_target - ef_current)
    essentials = monthly_essentials(data.expenses)
    runway = runway_months(ef_current, essentials)

    savings_goal_out = None
    if goal:
        g_target = num(goal.get("targetAmount"))
        g_sources = goal.get("sources") if isinstance(goal.get("sources"), list) else None
        g_current = goal_savings(breakdown, g_sources)
        savings_goal_out = {
            "name": goal.get("name"),
            "target_amount": q2(g_target),
            "target_date": goal.get("targetDate"),
            "sources": g_sources if g_sources is not None else list(ALL_GOAL_SOURCES),
            "current_progress": q2(g_current),
            "gap": q2(max(Decimal(0), g_target - g_current)),
            "percent": q2((g_current / g_target) * Decimal(100)) if g_target > 0 else None,
        }

    history_sorted = sorted(
        [h for h in data.savings_history if isinstance(h, dict)],
        key=lambda h: str(h.get("created_at") or ""),
        reverse=True,
    )[:6]
    recent_history = [
        {
            "id": h.get("id"),
            "created_at": h.get("created_at"),
            "net_worth": q2(num(h.get("net_worth"))),
            "total_assets": q2(num(h.get("total_assets"))),
            "total_liabilities": q2(num(h.get("total_liabilities"))),
            "savings_amount": q2(num(h.get("savings_amount"))),
            "investment_amount": q2(num(h.get("investment_amount"))),
            "gold_amount": q2(num(h.get("gold_amount"))),
            "stock_amount": q2(num(h.get("stock_amount"))),
        }
        for h in history_sorted
    ]

    if loans_raw:
        notes.append(
            "Loan current_balance is derived from the amortisation schedule when monthlyPayment and termMonths are present."
        )
    pending = _pending_note(data)
    if pending:
        notes.append(pending)

    cur_budget = get_monthly_budget(data)

    return {
        "as_of": data.as_of.isoformat(),
        "income": {
            "salary_me": q2(salary_me),
            "salary_partner": q2(salary_partner),
            "extra_incoming_this_month": cur_budget["income"]["extra_incoming"],
            "total": q2(income_total),
        },
        "assets": {
            "cash": q2(breakdown.cash),
            "stocks": q2(breakdown.stocks),
            "mutual_funds": q2(breakdown.mutual_funds),
            "gold": q2(breakdown.gold),
            "other": q2(breakdown.other),
            "total": q2(total_assets),
        },
        "stocks": stocks_summary,
        "portfolio": portfolio_summary,
        "loans": {
            "items": loans_out,
            "total_balance": q2(loan_balance_total),
            "total_monthly_payment": q2(total_monthly_payment),
            "total_monthly_interest": q2(total_monthly_interest),
            "avalanche_order": [l.get("name") for l in sort_by_avalanche(loans_raw)],
        },
        "total_liabilities": q2(total_liabilities),
        "net_worth": q2(net_worth),
        "emergency_fund": {
            "target": q2(ef_target),
            "current": q2(ef_current),
            "gap": q2(ef_gap),
            "percent": q2((ef_current / ef_target) * Decimal(100)) if ef_target > 0 else None,
            "monthly_essentials": q2(essentials),
            "runway_months": q2(runway) if runway is not None else None,
        },
        "savings_goal": savings_goal_out,
        "fire": fire,
        "current_month_unspent_savings": cur_budget["unspent_savings"],
        "current_month_savings_rate_pct": cur_budget["savings_rate_pct"],
        "recent_savings_history": recent_history,
        "notes": notes,
    }


def _validate_month_count(value, name: str) -> int:
    if isinstance(value, bool) or not isinstance(value, int) or not (1 <= value <= 12):
        raise ValueError(f"{name} must be an integer between 1 and 12")
    return value


def _recurring_in_month(matching_recurring: list[dict], lo: date, hi: date) -> Decimal:
    total = Decimal(0)
    for e in matching_recurring:
        if _safe_expense_date(e) is None:
            total += monthly_amount(e)
        else:
            for occ in occurrences_in_window(e, lo, hi):
                total += occ["amount_decimal"]
    return total


def forecast_expenses(
    data: HouseholdFinanceData,
    *,
    months_ahead: int = 3,
    lookback_months: int = 3,
    owner: str = "all",
) -> dict:
    owner_norm = _normalize_owner_filter(owner)
    months_ahead = _validate_month_count(months_ahead, "months_ahead")
    lookback_months = _validate_month_count(lookback_months, "lookback_months")

    current_month_start = date(data.as_of.year, data.as_of.month, 1)

    matching_recurring: list[dict] = []
    matching_one_offs: list[tuple[date, Decimal, str]] = []
    for e in data.expenses:
        row_owner = _owner(e)
        if owner_norm != "all" and row_owner != owner_norm:
            continue
        if e.get("isRecurring"):
            matching_recurring.append(e)
        else:
            d = _safe_expense_date(e)
            if d is None:
                continue
            matching_one_offs.append((d, num(e.get("amount")), e.get("category") or "Other"))

    baseline_months: list[dict] = []
    baseline_one_offs: list[Decimal] = []
    baseline_one_off_counts: list[int] = []
    baseline_cat_oneoff: dict[str, Decimal] = {}

    for k in range(lookback_months, 0, -1):
        m_start = _add_months_clamped(current_month_start, -k)
        lo, hi = month_bounds(m_start)

        one_off_total = Decimal(0)
        one_off_count = 0
        for d, amt, cat in matching_one_offs:
            if lo <= d <= hi:
                one_off_total += amt
                one_off_count += 1
                baseline_cat_oneoff[cat] = baseline_cat_oneoff.get(cat, Decimal(0)) + amt

        recurring_total = _recurring_in_month(matching_recurring, lo, hi)
        baseline_one_offs.append(one_off_total)
        baseline_one_off_counts.append(one_off_count)
        baseline_months.append(
            {
                "month": f"{lo.year:04d}-{lo.month:02d}",
                "one_off_eur": q2(one_off_total),
                "recurring_eur": q2(recurring_total),
                "total_eur": q2(one_off_total + recurring_total),
                "one_off_count": one_off_count,
            }
        )

    recurring_monthly = sum((monthly_amount(e) for e in matching_recurring), Decimal(0))
    avg_variable_monthly = sum(baseline_one_offs, Decimal(0)) / Decimal(lookback_months)
    min_variable = min(baseline_one_offs)
    max_variable = max(baseline_one_offs)
    expected_monthly_total = recurring_monthly + avg_variable_monthly
    low_monthly_total = recurring_monthly + min_variable
    high_monthly_total = recurring_monthly + max_variable

    notes: list[str] = [
        f"Forecast combines scheduled recurring bills with the {lookback_months}-month average of one-off spending across complete calendar months ({baseline_months[0]['month']} to {baseline_months[-1]['month']})."
    ]

    active_one_offs = [
        amt for amt, cnt in zip(baseline_one_offs, baseline_one_off_counts) if cnt > 0
    ]
    empty_months = [m["month"] for m in baseline_months if m["one_off_count"] == 0]
    active_only_monthly_total: Optional[float] = None
    if 0 < len(active_one_offs) < lookback_months:
        active_avg_var = sum(active_one_offs, Decimal(0)) / Decimal(len(active_one_offs))
        active_only_monthly_total = q2(recurring_monthly + active_avg_var)
        notes.append(
            f"Baseline month(s) {', '.join(empty_months)} had 0 one-off expenses logged, which lowers the {lookback_months}-month variable average; across the {len(active_one_offs)} active month(s), average variable spend was €{q2(active_avg_var):.2f}/mo (€{active_only_monthly_total:.2f}/mo with recurring)."
        )

    forecast_months: list[dict] = []
    horizon_total = Decimal(0)
    for k in range(0, months_ahead):
        m_start = _add_months_clamped(current_month_start, k)
        lo, hi = month_bounds(m_start)

        scheduled_recurring = _recurring_in_month(matching_recurring, lo, hi)
        expected_total = scheduled_recurring + avg_variable_monthly
        low_total = scheduled_recurring + min_variable
        high_total = scheduled_recurring + max_variable
        horizon_total += expected_total

        forecast_months.append(
            {
                "month": f"{lo.year:04d}-{lo.month:02d}",
                "scheduled_recurring_eur": q2(scheduled_recurring),
                "expected_variable_eur": q2(avg_variable_monthly),
                "expected_total_eur": q2(expected_total),
                "low_total_eur": q2(low_total),
                "high_total_eur": q2(high_total),
            }
        )

    rec_by_cat: dict[str, Decimal] = {}
    for e in matching_recurring:
        cat = e.get("category") or "Other"
        rec_by_cat[cat] = rec_by_cat.get(cat, Decimal(0)) + monthly_amount(e)

    all_categories = set(rec_by_cat.keys()) | set(baseline_cat_oneoff.keys())
    category_rows: list[tuple[Decimal, str, dict]] = []
    for cat in all_categories:
        rec_cat = rec_by_cat.get(cat, Decimal(0))
        var_cat = baseline_cat_oneoff.get(cat, Decimal(0)) / Decimal(lookback_months)
        fc_cat = rec_cat + var_cat
        share_pct = (
            q2((fc_cat / expected_monthly_total) * Decimal(100))
            if expected_monthly_total > 0
            else 0.0
        )
        category_rows.append(
            (
                fc_cat,
                cat,
                {
                    "category": cat,
                    "recurring_monthly_eur": q2(rec_cat),
                    "avg_variable_monthly_eur": q2(var_cat),
                    "forecast_monthly_eur": q2(fc_cat),
                    "share_pct": share_pct,
                },
            )
        )
    category_rows.sort(key=lambda item: (-item[0], item[1]))
    by_category = [row for _, _, row in category_rows]

    if owner_norm == "partner" and not any(_owner(e) == "partner" for e in data.expenses):
        notes.append("No partner expenses are logged yet.")

    pending = _pending_note(data)
    if pending:
        notes.append(pending)

    return {
        "as_of": data.as_of.isoformat(),
        "owner": owner_norm,
        "lookback_months": lookback_months,
        "months_ahead": months_ahead,
        "baseline_months": baseline_months,
        "recurring_monthly_baseline_eur": q2(recurring_monthly),
        "avg_variable_monthly_eur": q2(avg_variable_monthly),
        "expected_monthly_total_eur": q2(expected_monthly_total),
        "low_monthly_total_eur": q2(low_monthly_total),
        "high_monthly_total_eur": q2(high_monthly_total),
        "active_months_count": len(active_one_offs),
        "empty_baseline_months": empty_months,
        "active_only_monthly_total_eur": active_only_monthly_total,
        "horizon_total_eur": q2(horizon_total),
        "forecast_months": forecast_months,
        "by_category": by_category,
        "notes": notes,
    }
