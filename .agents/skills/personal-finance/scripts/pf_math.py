"""Stdlib port of utils/finance.ts, utils/expenseSummary.ts and utils/expenseDate.ts.

Uses decimal.Decimal throughout so money arithmetic matches the app's numbers
to the cent. Every function here mirrors one TS function; keep them lined up
so a future TS change is easy to re-port.
"""
from __future__ import annotations

import re
from dataclasses import dataclass, field
from datetime import date, timedelta
from decimal import Decimal, InvalidOperation
from typing import Iterable, Optional

TWO = Decimal("0.01")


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
    if not d.is_finite():
        return Decimal(0)
    return d


def q2(v: Decimal) -> float:
    """Round to 2dp and return a plain float, the CLI's output convention."""
    return float(v.quantize(TWO))


MONTHLY_FACTORS = {
    "weekly": Decimal(52) / Decimal(12),
    "bi-weekly": Decimal(26) / Decimal(12),
    "monthly": Decimal(1),
    "quarterly": Decimal(1) / Decimal(3),
    "yearly": Decimal(1) / Decimal(12),
}


def monthly_amount(e: dict) -> Decimal:
    if not e.get("isRecurring"):
        return Decimal(0)
    freq = e.get("recurringFrequency") or "monthly"
    factor = MONTHLY_FACTORS.get(freq, Decimal(1))
    return num(e.get("amount")) * factor


def monthly_essentials(expenses: Iterable[dict]) -> Decimal:
    return sum((monthly_amount(e) for e in expenses if e.get("isEssential")), Decimal(0))


def runway_months(liquid_cash, essentials_per_month: Decimal) -> Optional[Decimal]:
    if essentials_per_month > 0:
        return num(liquid_cash) / essentials_per_month
    return None


def remaining_balance(monthly_payment, annual_rate_percent, term_months, installments_paid=0) -> Optional[Decimal]:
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
    # (1+r)^-left via float pow then convert back (matches JS Math.pow semantics
    # closely enough for money math; JS itself uses IEEE doubles here too).
    factor = Decimal(str(float(one_plus_r) ** (-left)))
    return pmt * ((Decimal(1) - factor) / r)


def current_balance(loan: dict) -> Decimal:
    derived = remaining_balance(
        num(loan.get("monthlyPayment")),
        num(loan.get("interestRate")),
        num(loan.get("termMonths")),
        num(loan.get("installmentsPaid")),
    )
    return num(loan.get("balance")) if derived is None else derived


def monthly_interest(loan: dict) -> Decimal:
    return current_balance(loan) * (num(loan.get("interestRate")) / Decimal(100)) / Decimal(12)


def total_loan_balance(loans: Iterable[dict]) -> Decimal:
    return sum((current_balance(l) for l in loans), Decimal(0))


def sort_by_avalanche(loans: list) -> list:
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

    def as_dict(self):
        return {
            "cash": q2(self.cash),
            "stocks": q2(self.stocks),
            "mutualFunds": q2(self.mutual_funds),
            "gold": q2(self.gold),
            "other": q2(self.other),
        }


ALL_GOAL_SOURCES = ["cash", "stocks", "mutualFunds", "gold", "other"]


def asset_breakdown(net_worth_data: Optional[dict], stocks: list, portfolio: list) -> AssetBreakdown:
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


def total_assets(b: AssetBreakdown) -> Decimal:
    return b.total()


def goal_savings(b: AssetBreakdown, sources=None) -> Decimal:
    keys = sources if sources is not None else ALL_GOAL_SOURCES
    m = {
        "cash": b.cash, "stocks": b.stocks, "mutualFunds": b.mutual_funds,
        "gold": b.gold, "other": b.other,
    }
    return sum((m[k] for k in keys), Decimal(0))


def fund_contributed_in_month(contributions, lo: str, hi: str) -> Decimal:
    total = Decimal(0)
    for c in contributions or []:
        d = c.get("date")
        if d is not None and lo <= d <= hi:
            total += num(c.get("amount"))
    return total


def month_budget(income, spent, toFund) -> dict:
    income_d, spent_d, tofund_d = num(income), num(spent), num(toFund)
    remainder = income_d - spent_d - tofund_d
    return {
        "income": q2(income_d),
        "spent": q2(spent_d),
        "toFund": q2(tofund_d),
        "left": q2(max(Decimal(0), remainder)),
        "over": q2(max(Decimal(0), -remainder)),
    }


# --- expenseSummary.ts ---------------------------------------------------

SUBSCRIPTION_NAME_RE = re.compile(
    r"netflix|spotify|prime|disney|gym|icloud|storage|membership|subscription|apple|youtube", re.I
)


def is_subscription(e: dict) -> bool:
    stored = e.get("isSubscription")
    if stored is not None:
        return bool(stored)
    if SUBSCRIPTION_NAME_RE.search(e.get("name") or ""):
        return True
    freq = e.get("recurringFrequency")
    is_monthly = not freq or freq == "monthly"
    return bool(
        (not e.get("isEssential"))
        and is_monthly
        and e.get("category") in ("Entertainment", "Other")
    )


def one_off_expenses(expenses: Iterable[dict]) -> list:
    return [e for e in expenses if not e.get("isRecurring")]


def in_range(ymd: str, lo: str, hi: str) -> bool:
    return lo <= ymd <= hi


def category_totals(expenses: Iterable[dict]) -> list:
    from collections import OrderedDict
    order = ["Housing", "Food", "Transport", "Utilities", "Entertainment", "Other"]
    sums = OrderedDict((c, Decimal(0)) for c in order)
    for e in expenses:
        cat = e.get("category")
        if cat in sums:
            sums[cat] += num(e.get("amount"))
        else:
            sums.setdefault(cat, Decimal(0))
            sums[cat] += num(e.get("amount"))
    return [{"name": k, "value": q2(v)} for k, v in sums.items() if v > 0]


def monthly_total(expenses: Iterable[dict]) -> Decimal:
    return sum((monthly_amount(e) for e in expenses), Decimal(0))


def month_spend(expenses: list, lo: str, hi: str) -> Decimal:
    one_off = sum(
        (num(e.get("amount")) for e in one_off_expenses(expenses) if in_range(e.get("date", ""), lo, hi)),
        Decimal(0),
    )
    return one_off + monthly_total([e for e in expenses if e.get("isRecurring")])


# --- expenseDate.ts --------------------------------------------------------

def _last_day_of_month(year: int, month: int) -> int:
    if month == 12:
        nxt = date(year + 1, 1, 1)
    else:
        nxt = date(year, month + 1, 1)
    return (nxt - timedelta(days=1)).day


def month_bounds(now: date) -> dict:
    lo = date(now.year, now.month, 1)
    last_day = _last_day_of_month(now.year, now.month)
    hi = date(now.year, now.month, last_day)
    return {"lo": lo.isoformat(), "hi": hi.isoformat()}


def start_of_week(d: date) -> date:
    # Monday=0 ... Sunday=6 in Python's date.weekday(), which already matches
    # the (getDay()+6)%7 trick in the TS source.
    return d - timedelta(days=d.weekday())


# --- recurring expansion ----------------------------------------------------

def _add_months_clamped(d: date, months: int) -> date:
    total = d.year * 12 + (d.month - 1) + months
    year, month = divmod(total, 12)
    month += 1
    last_day = _last_day_of_month(year, month)
    day = min(d.day, last_day)
    return date(year, month, day)


FREQ_STEP = {
    "weekly": ("days", 7),
    "bi-weekly": ("days", 14),
    "monthly": ("months", 1),
    "quarterly": ("months", 3),
    "yearly": ("months", 12),
}


def recurring_occurrences(expense: dict, lo: date, hi: date) -> list:
    """Expand a recurring row from its anchor `date` into occurrences within
    [lo, hi] inclusive, on or after the anchor. Month-based steps are computed
    from the anchor directly (not chained), so a day-31 anchor clamps per
    month independently rather than drifting.
    """
    if not expense.get("isRecurring"):
        return []
    anchor_str = expense.get("date")
    if not anchor_str:
        return []
    anchor = date.fromisoformat(anchor_str)
    freq = expense.get("recurringFrequency") or "monthly"
    kind, step = FREQ_STEP.get(freq, FREQ_STEP["monthly"])

    occurrences = []
    n = 0
    while True:
        if kind == "days":
            occ = anchor + timedelta(days=step * n)
        else:
            occ = _add_months_clamped(anchor, step * n)
        if occ > hi:
            break
        if occ >= lo and occ >= anchor:
            occurrences.append(occ)
        n += 1
        if n > 100000:
            break
    return [
        {"name": expense.get("name"), "date": o.isoformat(), "amount": q2(num(expense.get("amount")))}
        for o in occurrences
    ]
