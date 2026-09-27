#!/usr/bin/env python3
"""Personal-finance CLI for the Hermes skill.

Stdlib only. Talks to the Cashflow app's integration API (PF_API_BASE,
PF_INTEGRATION_TOKEN) to answer finance questions with exact numbers, and to
record loan/stock changes. Every read prints JSON with `as_of`, a resolved
`window` where one applies, and `notes[]`. Errors print `{"error": ...}` to
stderr and exit non-zero.
"""
from __future__ import annotations

import argparse
import json
import os
import sys
import urllib.error
import urllib.request
from datetime import date, datetime, timedelta
from decimal import Decimal

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import pf_math as fm  # noqa: E402

try:
    from zoneinfo import ZoneInfo
    BERLIN = ZoneInfo("Europe/Berlin")
except Exception:  # pragma: no cover
    BERLIN = None

DEFAULT_BASE = "https://web-production-5ebee.up.railway.app"


class PfError(Exception):
    pass


def today_berlin() -> date:
    if BERLIN is not None:
        return datetime.now(BERLIN).date()
    return date.today()


# --- HTTP -------------------------------------------------------------------

def _base_url() -> str:
    return os.environ.get("PF_API_BASE", DEFAULT_BASE).rstrip("/")


def _token() -> str:
    tok = os.environ.get("PF_INTEGRATION_TOKEN")
    if not tok:
        raise PfError("PF_INTEGRATION_TOKEN is not set")
    return tok


def fetch(method: str, path: str, params: dict = None, body: dict = None) -> dict:
    """Single HTTP call. Kept as one seam so tests can monkeypatch it."""
    url = _base_url() + path
    if params:
        from urllib.parse import urlencode
        clean = {k: v for k, v in params.items() if v is not None}
        if clean:
            url += "?" + urlencode(clean)
    data = json.dumps(body).encode("utf-8") if body is not None else None
    req = urllib.request.Request(url, data=data, method=method)
    req.add_header("X-Integration-Token", _token())
    if data is not None:
        req.add_header("Content-Type", "application/json")
    try:
        with urllib.request.urlopen(req, timeout=30) as resp:
            raw = resp.read()
            return json.loads(raw) if raw else {}
    except urllib.error.HTTPError as e:
        detail = e.read().decode("utf-8", "replace")
        try:
            detail = json.loads(detail).get("detail", detail)
        except Exception:
            pass
        raise PfError(f"{method} {path} -> {e.code}: {detail}")
    except urllib.error.URLError as e:
        raise PfError(f"{method} {path} failed: {e.reason}")


def fetch_all_pages(path: str, limit: int = 1000) -> list:
    """Page through since/next_cursor, keep latest version per id, drop
    tombstones."""
    cursor = None
    latest = {}
    while True:
        page = fetch("GET", path, params={"since": cursor, "limit": limit})
        for row in page.get("data", []):
            latest[row["id"]] = row
        cursor = page.get("next_cursor")
        if not cursor:
            break
    return [r for r in latest.values() if not r.get("deleted")]


def get_finances() -> dict:
    return fetch("GET", "/v1/integrations/finances")


def get_expenses() -> list:
    return fetch_all_pages("/v1/integrations/expenses")


def get_savings_history() -> list:
    return fetch_all_pages("/v1/integrations/savings-history")


# --- window resolution --------------------------------------------------

def parse_last(spec: str, today: date, calendar: bool) -> tuple:
    n_str, unit = spec[:-1], spec[-1]
    n = int(n_str)
    if unit == "d":
        lo = today - timedelta(days=n - 1)
        hi = today
        note = f"last {n}d = {lo.isoformat()}..{hi.isoformat()} (today plus the {n - 1} days before it)"
    elif unit == "w":
        if calendar:
            this_monday = fm.start_of_week(today)
            lo = this_monday - timedelta(weeks=n - 1)
            hi = today
            note = f"last {n}w (calendar) = Monday {lo.isoformat()} through today {hi.isoformat()}"
        else:
            lo = today - timedelta(days=7 * n - 1)
            hi = today
            note = f"last {n}w (rolling) = {lo.isoformat()}..{hi.isoformat()} ({7 * n} days)"
    elif unit == "m":
        if calendar:
            first_this_month = today.replace(day=1)
            y, m = first_this_month.year, first_this_month.month
            total = y * 12 + (m - 1) - (n - 1)
            ly, lm = divmod(total, 12)
            lo = date(ly, lm + 1, 1)
            hi = today
            note = f"last {n}m (calendar) = 1st of {lo.isoformat()[:7]} through today {hi.isoformat()}"
        else:
            total = today.year * 12 + (today.month - 1) - n
            ly, lm = divmod(total, 12)
            last_day = fm._last_day_of_month(ly, lm + 1)
            day = min(today.day, last_day)
            lo = date(ly, lm + 1, day) + timedelta(days=1)
            hi = today
            note = f"last {n}m = {n} calendar months back to the same day+1: {lo.isoformat()}..{hi.isoformat()}"
    else:
        raise PfError(f"bad --last spec: {spec}")
    return lo, hi, note


def resolve_window(args, today: date) -> tuple:
    notes = []
    if getattr(args, "last", None):
        lo, hi, note = parse_last(args.last, today, args.calendar)
        notes.append(note)
    elif getattr(args, "from_", None) or getattr(args, "to", None):
        if not (args.from_ and args.to):
            raise PfError("--from and --to must both be given")
        lo, hi = date.fromisoformat(args.from_), date.fromisoformat(args.to)
    elif getattr(args, "month", None):
        y, m = (int(x) for x in args.month.split("-"))
        b = fm.month_bounds(date(y, m, 1))
        lo, hi = date.fromisoformat(b["lo"]), date.fromisoformat(b["hi"])
    else:
        b = fm.month_bounds(today)
        lo, hi = date.fromisoformat(b["lo"]), date.fromisoformat(b["hi"])
        notes.append("no window given; defaulted to the current calendar month")
    return lo, hi, notes


# --- name resolution ------------------------------------------------------

def resolve_by_name_or_id(items: list, needle: str, id_key: str, name_key: str) -> dict:
    for item in items:
        if str(item.get(id_key)) == needle:
            return item
    exact = [i for i in items if str(i.get(name_key, "")).lower() == needle.lower()]
    if len(exact) == 1:
        return exact[0]
    if len(exact) > 1:
        raise PfError("multiple matches: " + ", ".join(f"{i.get(name_key)} ({i.get(id_key)})" for i in exact))
    substr = [i for i in items if needle.lower() in str(i.get(name_key, "")).lower()]
    if len(substr) == 1:
        return substr[0]
    if len(substr) > 1:
        raise PfError("multiple matches: " + ", ".join(f"{i.get(name_key)} ({i.get(id_key)})" for i in substr))
    raise PfError(f"no match for {needle!r}")


# --- output helper ---------------------------------------------------------

def emit(obj: dict):
    print(json.dumps(obj, indent=2, sort_keys=False, default=str))


# --- read commands ----------------------------------------------------------

def cmd_spend(args, today: date):
    expenses = get_expenses()
    lo, hi, notes = resolve_window(args, today)
    lo_s, hi_s = lo.isoformat(), hi.isoformat()

    if args.category:
        expenses = [e for e in expenses if (e.get("category") or "").lower() == args.category.lower()]
    needle = args.vendor or args.name
    if needle:
        n = needle.lower()
        expenses = [
            e for e in expenses
            if n in (e.get("name") or "").lower() or n in (e.get("vendor") or "").lower()
        ]

    one_off = [e for e in fm.one_off_expenses(expenses) if fm.in_range(e.get("date", ""), lo_s, hi_s)]
    one_off_total = sum((fm.num(e.get("amount")) for e in one_off), Decimal(0))

    recurring_occ = []
    for e in expenses:
        if e.get("isRecurring"):
            recurring_occ.extend(fm.recurring_occurrences(e, lo, hi))
    recurring_total = sum((Decimal(str(o["amount"])) for o in recurring_occ), Decimal(0))

    breakdown = {}
    by = args.by
    if by == "day":
        for e in one_off:
            breakdown[e["date"]] = breakdown.get(e["date"], Decimal(0)) + fm.num(e.get("amount"))
        for o in recurring_occ:
            breakdown[o["date"]] = breakdown.get(o["date"], Decimal(0)) + Decimal(str(o["amount"]))
    elif by == "week":
        for e in one_off:
            wk = fm.start_of_week(date.fromisoformat(e["date"])).isoformat()
            breakdown[wk] = breakdown.get(wk, Decimal(0)) + fm.num(e.get("amount"))
        for o in recurring_occ:
            wk = fm.start_of_week(date.fromisoformat(o["date"])).isoformat()
            breakdown[wk] = breakdown.get(wk, Decimal(0)) + Decimal(str(o["amount"]))
    elif by == "category":
        for e in one_off + [{"category": None, "amount": o["amount"]} for o in []]:
            cat = e.get("category") or "Other"
            breakdown[cat] = breakdown.get(cat, Decimal(0)) + fm.num(e.get("amount"))
        for e in expenses:
            if e.get("isRecurring"):
                occs = fm.recurring_occurrences(e, lo, hi)
                if occs:
                    cat = e.get("category") or "Other"
                    breakdown[cat] = breakdown.get(cat, Decimal(0)) + sum(
                        (Decimal(str(o["amount"])) for o in occs), Decimal(0)
                    )
    elif by == "vendor":
        for e in one_off:
            v = e.get("vendor") or e.get("name") or "Unknown"
            breakdown[v] = breakdown.get(v, Decimal(0)) + fm.num(e.get("amount"))

    breakdown_out = {k: fm.q2(v) for k, v in sorted(breakdown.items())}

    emit({
        "as_of": today.isoformat(),
        "window": {"from": lo_s, "to": hi_s},
        "total": fm.q2(one_off_total + recurring_total),
        "one_off_total": fm.q2(one_off_total),
        "recurring_total": fm.q2(recurring_total),
        "count": len(one_off) + len(recurring_occ),
        "breakdown": breakdown_out,
        "recurring_occurrences": recurring_occ,
        "notes": notes + [
            "recurring items are counted by their due date inside the window, "
            "not their monthly-equivalent amount",
        ],
    })


def cmd_month(args, today: date):
    month_str = args.month or today.strftime("%Y-%m")
    y, m = (int(x) for x in month_str.split("-"))
    ref = date(y, m, 1)
    b = fm.month_bounds(ref)
    lo, hi = b["lo"], b["hi"]

    expenses = get_expenses()
    finances = get_finances()
    income = finances.get("income") or {}
    income_total = fm.num(income.get("salaryMe")) + fm.num(income.get("salaryPartner"))

    spent = fm.month_spend(expenses, lo, hi)

    ef = finances.get("emergencyFund") or {}
    to_fund = fm.fund_contributed_in_month(ef.get("contributions"), lo, hi)

    budget = fm.month_budget(income_total, spent, to_fund)

    lo_d, hi_d = date.fromisoformat(lo), date.fromisoformat(hi)
    due_date_total = Decimal(0)
    for e in expenses:
        if e.get("isRecurring"):
            occs = fm.recurring_occurrences(e, lo_d, hi_d)
            due_date_total += sum((Decimal(str(o["amount"])) for o in occs), Decimal(0))
        elif fm.in_range(e.get("date", ""), lo, hi):
            due_date_total += fm.num(e.get("amount"))

    emit({
        "as_of": today.isoformat(),
        "window": {"from": lo, "to": hi},
        **budget,
        "spent_by_due_date": fm.q2(due_date_total),
        "notes": [
            "`spent` matches the app's This Month card: one-offs dated in the "
            "month, plus every recurring row at its monthly-equivalent amount "
            "(the row counts even if its actual due date falls outside the month)",
            "`spent_by_due_date` instead counts each recurring row only on the "
            "date(s) it is actually due inside the window; the two differ when "
            "a recurring row's frequency isn't monthly, or its due date this "
            "month lands outside [1st, last]",
        ],
    })


def cmd_loans(args, today: date):
    finances = get_finances()
    loans = finances.get("loans") or []
    out = []
    for loan in loans:
        bal = fm.current_balance(loan)
        derived = fm.remaining_balance(
            loan.get("monthlyPayment"), loan.get("interestRate"),
            loan.get("termMonths"), loan.get("installmentsPaid"),
        )
        term = loan.get("termMonths")
        paid = loan.get("installmentsPaid") or 0
        left = (term - paid) if term else None
        payoff_month = None
        if left is not None and left > 0:
            total = today.year * 12 + (today.month - 1) + left
            py, pm = divmod(total, 12)
            payoff_month = f"{py:04d}-{pm + 1:02d}"
        out.append({
            "id": loan.get("id"), "name": loan.get("name"), "lender": loan.get("lender"),
            "current_balance": fm.q2(bal),
            "monthly_interest": fm.q2(fm.monthly_interest(loan)),
            "interest_rate": loan.get("interestRate"),
            "monthly_payment": loan.get("monthlyPayment"),
            "installments_left": left,
            "payoff_month": payoff_month,
            "balance_source": "schedule" if derived is not None else "stored",
        })
    avalanche = [l.get("name") for l in fm.sort_by_avalanche(loans)]
    emit({
        "as_of": today.isoformat(),
        "loans": out,
        "total_balance": fm.q2(fm.total_loan_balance(loans)),
        "avalanche_order": avalanche,
        "notes": [
            "current_balance is derived from the amortisation schedule when a "
            "loan has monthlyPayment and termMonths; otherwise it falls back "
            "to the stored balance (see balance_source per loan)",
        ],
    })


def cmd_stocks(args, today: date):
    finances = get_finances()
    stocks = finances.get("stocks") or []
    by_symbol = {}
    for s in stocks:
        sym = s.get("symbol")
        by_symbol.setdefault(sym, []).append(s)
    aggregates = []
    for sym, lots in sorted(by_symbol.items()):
        qty = sum((fm.num(l.get("quantity")) for l in lots), Decimal(0))
        cost = sum((fm.num(l.get("quantity")) * fm.num(l.get("buyPrice")) for l in lots), Decimal(0))
        avg_cost = (cost / qty) if qty > 0 else Decimal(0)
        value = sum(
            (fm.num(l.get("quantity")) * (fm.num(l.get("currentPrice")) or fm.num(l.get("buyPrice"))) for l in lots),
            Decimal(0),
        )
        aggregates.append({
            "symbol": sym, "quantity": fm.q2(qty), "average_cost": fm.q2(avg_cost), "value": fm.q2(value),
        })
    emit({
        "as_of": today.isoformat(),
        "lots": [
            {**s, "value": fm.q2(fm.num(s.get("quantity")) * (fm.num(s.get("currentPrice")) or fm.num(s.get("buyPrice"))))}
            for s in stocks
        ],
        "aggregates": aggregates,
        "notes": [
            "values are cost basis unless currentPrice was explicitly updated "
            "(a currentPrice of 0 is treated as \"never fetched\" and falls "
            "back to buyPrice)",
        ],
    })


def cmd_portfolio(args, today: date):
    finances = get_finances()
    portfolio = finances.get("portfolio") or []
    total = sum((fm.num(p.get("currentValue")) for p in portfolio), Decimal(0))
    emit({
        "as_of": today.isoformat(),
        "portfolio": portfolio,
        "total_value": fm.q2(total),
        "notes": ["mutual-fund / portfolio values are typed in by hand, not fetched"],
    })


def cmd_emergency_fund(args, today: date):
    month_str = args.month or today.strftime("%Y-%m")
    y, m = (int(x) for x in month_str.split("-"))
    b = fm.month_bounds(date(y, m, 1))
    finances = get_finances()
    ef = finances.get("emergencyFund") or {}
    current = fm.num(ef.get("currentAmount"))
    target = fm.num(ef.get("targetAmount"))
    contributions_in_month = [
        c for c in (ef.get("contributions") or []) if fm.in_range(c.get("date", ""), b["lo"], b["hi"])
    ]
    to_fund = fm.fund_contributed_in_month(ef.get("contributions"), b["lo"], b["hi"])

    expenses = get_expenses()
    essentials = fm.monthly_essentials(expenses)
    runway = fm.runway_months(current, essentials)

    emit({
        "as_of": today.isoformat(),
        "window": {"from": b["lo"], "to": b["hi"]},
        "current_amount": fm.q2(current),
        "target_amount": fm.q2(target),
        "gap": fm.q2(max(Decimal(0), target - current)),
        "percent": fm.q2((current / target * 100)) if target > 0 else None,
        "contributions_in_month": contributions_in_month,
        "contributed_in_month": fm.q2(to_fund),
        "monthly_essentials": fm.q2(essentials),
        "runway_months": (fm.q2(runway) if runway is not None else None),
        "notes": ["runway_months = currentAmount / monthlyEssentials; null when essentials are 0"],
    })


def cmd_networth(args, today: date):
    finances = get_finances()
    stocks = finances.get("stocks") or []
    portfolio = finances.get("portfolio") or []
    nwd = finances.get("netWorthData")
    loans = finances.get("loans") or []

    breakdown = fm.asset_breakdown(nwd, stocks, portfolio)
    assets = fm.total_assets(breakdown)

    loan_total = fm.total_loan_balance(loans)
    notes = []
    if not loans and nwd and nwd.get("remainingLoan") is not None:
        liabilities = fm.num(nwd.get("remainingLoan"))
        notes.append("no loans on file; liabilities fell back to netWorthData.remainingLoan (components/NetWorth.tsx:36-38)")
    else:
        liabilities = loan_total

    out = {
        "as_of": today.isoformat(),
        "assets": breakdown.as_dict(),
        "total_assets": fm.q2(assets),
        "total_liabilities": fm.q2(liabilities),
        "net_worth": fm.q2(assets - liabilities),
        "notes": notes + ["net-worth snapshots (history) are recorded by hand, not derived live"],
    }
    if args.history:
        out["history"] = get_savings_history()
    emit(out)


def cmd_income(args, today: date):
    finances = get_finances()
    income = finances.get("income") or {}
    salary_me = fm.num(income.get("salaryMe"))
    salary_partner = fm.num(income.get("salaryPartner"))
    emit({
        "as_of": today.isoformat(),
        "salary_me": fm.q2(salary_me),
        "salary_partner": fm.q2(salary_partner),
        "total": fm.q2(salary_me + salary_partner),
        "notes": [],
    })


def cmd_recurring(args, today: date):
    expenses = get_expenses()
    recurring = [e for e in expenses if e.get("isRecurring")]
    items = []
    total = Decimal(0)
    for e in recurring:
        amt = fm.monthly_amount(e)
        total += amt
        items.append({
            "id": e.get("id"), "name": e.get("name"), "category": e.get("category"),
            "frequency": e.get("recurringFrequency") or "monthly",
            "native_amount": fm.q2(fm.num(e.get("amount"))),
            "monthly_equivalent": fm.q2(amt),
            "is_subscription": fm.is_subscription(e),
        })
    emit({
        "as_of": today.isoformat(),
        "items": items,
        "monthly_total": fm.q2(total),
        "notes": ["a missing frequency is treated as monthly"],
    })


def cmd_subscriptions(args, today: date):
    expenses = get_expenses()
    subs = [e for e in expenses if e.get("isRecurring") and fm.is_subscription(e)]
    items = []
    total = Decimal(0)
    for e in subs:
        amt = fm.monthly_amount(e)
        total += amt
        items.append({
            "id": e.get("id"), "name": e.get("name"), "category": e.get("category"),
            "frequency": e.get("recurringFrequency") or "monthly",
            "monthly_equivalent": fm.q2(amt),
        })
    emit({
        "as_of": today.isoformat(),
        "items": items,
        "monthly_total": fm.q2(total),
        "notes": ["the stored isSubscription flag wins; otherwise a name regex "
                  "and a category/cadence heuristic decide (see expenseSummary.ts)"],
    })


def cmd_find(args, today: date):
    expenses = get_expenses()
    needle = args.text.lower()
    matches = [
        e for e in expenses
        if needle in (e.get("name") or "").lower() or needle in (e.get("vendor") or "").lower()
    ]
    if getattr(args, "last", None) or getattr(args, "from_", None) or getattr(args, "month", None):
        lo, hi, notes = resolve_window(args, today)
        matches = [e for e in matches if fm.in_range(e.get("date", ""), lo.isoformat(), hi.isoformat())]
    else:
        notes = []
    emit({
        "as_of": today.isoformat(),
        "matches": matches,
        "count": len(matches),
        "total": fm.q2(sum((fm.num(e.get("amount")) for e in matches), Decimal(0))),
        "notes": notes,
    })


def cmd_snapshot(args, today: date):
    finances = get_finances()
    expenses = get_expenses()
    month_str = today.strftime("%Y-%m")
    b = fm.month_bounds(today)
    income = finances.get("income") or {}
    income_total = fm.num(income.get("salaryMe")) + fm.num(income.get("salaryPartner"))
    spent = fm.month_spend(expenses, b["lo"], b["hi"])
    ef = finances.get("emergencyFund") or {}
    to_fund = fm.fund_contributed_in_month(ef.get("contributions"), b["lo"], b["hi"])
    budget = fm.month_budget(income_total, spent, to_fund)

    stocks = finances.get("stocks") or []
    portfolio = finances.get("portfolio") or []
    nwd = finances.get("netWorthData")
    loans = finances.get("loans") or []
    breakdown = fm.asset_breakdown(nwd, stocks, portfolio)
    assets = fm.total_assets(breakdown)
    loan_total = fm.total_loan_balance(loans)
    liabilities = loan_total if (loans or not nwd) else fm.num((nwd or {}).get("remainingLoan"))

    emit({
        "as_of": today.isoformat(),
        "month": month_str,
        "budget": budget,
        "net_worth": fm.q2(assets - liabilities),
        "total_assets": fm.q2(assets),
        "total_liabilities": fm.q2(liabilities),
        "loans": [{"name": l.get("name"), "current_balance": fm.q2(fm.current_balance(l))} for l in loans],
        "stocks_value": fm.q2(sum(
            (fm.num(s.get("quantity")) * (fm.num(s.get("currentPrice")) or fm.num(s.get("buyPrice"))) for s in stocks),
            Decimal(0),
        )),
        "emergency_fund": {"current": fm.q2(fm.num(ef.get("currentAmount"))), "target": fm.q2(fm.num(ef.get("targetAmount")))},
        "notes": ["compact snapshot; run the specific subcommand for detail"],
    })


# --- write commands ----------------------------------------------------------

def cmd_loan_add(args, today: date):
    finances = get_finances() if args.dry_run else None
    body = {"name": args.name, "interestRate": args.rate, "monthlyPayment": args.payment}
    if args.balance is not None:
        body["balance"] = args.balance
    if args.term is not None:
        body["termMonths"] = args.term
    if args.paid is not None:
        body["installmentsPaid"] = args.paid
    if args.lender is not None:
        body["lender"] = args.lender

    if args.dry_run:
        after = dict(body)
        if "installmentsPaid" in after and "termMonths" in after:
            after["installmentsPaid"] = min(after["installmentsPaid"], after["termMonths"])
        after.setdefault("balance", 0)
        emit({"dry_run": True, "before": None, "after": after, "effect": "would create a new loan"})
        return

    result = fetch("POST", "/v1/integrations/loans", body=body)
    emit({"dry_run": False, **result})


def cmd_loan_update(args, today: date):
    finances = get_finances()
    loan = resolve_by_name_or_id(finances.get("loans") or [], args.identifier, "id", "name")
    changes = {}
    for key, val in (
        ("name", args.name), ("balance", args.balance), ("interestRate", args.rate),
        ("monthlyPayment", args.payment), ("termMonths", args.term),
        ("installmentsPaid", args.paid), ("lender", args.lender),
    ):
        if val is not None:
            changes[key] = val
    if not changes:
        raise PfError("nothing to update")

    after = {**loan, **changes}
    if args.dry_run:
        emit({"dry_run": True, "before": loan, "after": after, "effect": "would update this loan"})
        return

    result = fetch("PATCH", f"/v1/integrations/loans/{loan['id']}", body=changes)
    emit({"dry_run": False, **result})


def _simulate_payment(loan: dict, count: int) -> dict:
    after = dict(loan)
    has_schedule = fm.num(loan.get("monthlyPayment")) > 0 and int(fm.num(loan.get("termMonths"))) > 0
    if has_schedule:
        term = int(fm.num(loan.get("termMonths")))
        paid = int(fm.num(loan.get("installmentsPaid")))
        if paid >= term:
            raise PfError("every installment of this loan is already paid")
        after["installmentsPaid"] = min(term, paid + count)
    else:
        payment = fm.num(loan.get("monthlyPayment"))
        if payment <= 0:
            raise PfError("loan has no monthly payment to apply; update its balance instead")
        rate = fm.num(loan.get("interestRate")) / Decimal(100) / Decimal(12)
        balance = fm.num(loan.get("balance"))
        for _ in range(count):
            if balance <= 0:
                break
            balance = max(Decimal(0), balance - (payment - balance * rate))
        after["balance"] = fm.q2(balance)
    return after


def cmd_loan_pay(args, today: date):
    finances = get_finances()
    loan = resolve_by_name_or_id(finances.get("loans") or [], args.identifier, "id", "name")
    after = _simulate_payment(loan, args.count)

    if args.dry_run:
        new_balance = fm.q2(fm.current_balance(after))
        emit({
            "dry_run": True, "before": loan, "after": after,
            "effect": {"new_current_balance": new_balance, "installments_recorded": args.count},
        })
        return

    result = fetch("POST", f"/v1/integrations/loans/{loan['id']}/payments", body={"count": args.count})
    server_after = result.get("after") or {}
    emit({
        "dry_run": False, **result,
        "effect": {"new_current_balance": fm.q2(fm.current_balance(server_after))},
    })


def cmd_loan_remove(args, today: date):
    finances = get_finances()
    loan = resolve_by_name_or_id(finances.get("loans") or [], args.identifier, "id", "name")
    if args.dry_run:
        emit({"dry_run": True, "before": loan, "after": None, "effect": "would remove this loan"})
        return
    result = fetch("DELETE", f"/v1/integrations/loans/{loan['id']}")
    emit({"dry_run": False, **result})


def cmd_stock_buy(args, today: date):
    body = {"symbol": args.symbol.upper(), "quantity": args.quantity, "buyPrice": args.price}
    if args.frequency:
        body["frequency"] = args.frequency
    if args.dry_run:
        after = {
            "id": "<server-generated>", "symbol": body["symbol"], "quantity": args.quantity,
            "buyPrice": args.price, "currentPrice": args.price, "frequency": args.frequency or "One-time",
        }
        emit({"dry_run": True, "before": None, "after": after, "effect": "would add a new lot"})
        return
    result = fetch("POST", "/v1/integrations/stocks", body=body)
    emit({"dry_run": False, **result})


def cmd_stock_sell(args, today: date):
    finances = get_finances()
    stocks = finances.get("stocks") or []
    sym = args.symbol.upper()
    lots = [s for s in stocks if str(s.get("symbol", "")).upper() == sym]
    held = sum((fm.num(l.get("quantity")) for l in lots), Decimal(0))
    if not lots:
        raise PfError(f"no {sym} lots held")
    qty = fm.num(args.quantity)
    if qty > held + Decimal("0.000000001"):
        raise PfError(f"cannot sell {args.quantity:g} {sym}; only {held} held")

    if args.dry_run:
        remaining = qty
        before_lots = [dict(l) for l in lots]
        after_lots = []
        for lot in lots:
            if remaining > Decimal("0.000000001"):
                q = fm.num(lot.get("quantity"))
                take = min(q, remaining)
                remaining -= take
                left = q - take
                if left <= Decimal("0.000000001"):
                    continue
                lot = {**lot, "quantity": fm.q2(left)}
            after_lots.append(lot)
        emit({"dry_run": True, "before": before_lots, "after": after_lots, "effect": f"FIFO sell of {args.quantity:g} {sym}"})
        return

    result = fetch("POST", f"/v1/integrations/stocks/{sym}/sell", body={"quantity": args.quantity})
    emit({"dry_run": False, **result})


def cmd_stock_price(args, today: date):
    finances = get_finances()
    sym = args.symbol.upper()
    lots = [s for s in (finances.get("stocks") or []) if str(s.get("symbol", "")).upper() == sym]
    if not lots:
        raise PfError(f"no {sym} lots held")
    if args.dry_run:
        after = [{**l, "currentPrice": args.price} for l in lots]
        emit({"dry_run": True, "before": lots, "after": after, "effect": f"sets currentPrice to {args.price} on every {sym} lot"})
        return
    result = fetch("PUT", f"/v1/integrations/stocks/{sym}/price", body={"currentPrice": args.price})
    emit({"dry_run": False, **result})


def cmd_stock_update(args, today: date):
    finances = get_finances()
    stocks = finances.get("stocks") or []
    lot = resolve_by_name_or_id(stocks, args.id, "id", "symbol")
    changes = {}
    for key, val in (("quantity", args.quantity), ("buyPrice", args.buy_price), ("currentPrice", args.current_price)):
        if val is not None:
            changes[key] = val
    if not changes:
        raise PfError("nothing to update")
    after = {**lot, **changes}
    if args.dry_run:
        emit({"dry_run": True, "before": lot, "after": after, "effect": "would update this lot"})
        return
    result = fetch("PATCH", f"/v1/integrations/stocks/{lot['id']}", body=changes)
    emit({"dry_run": False, **result})


def cmd_stock_remove(args, today: date):
    finances = get_finances()
    stocks = finances.get("stocks") or []
    lot = resolve_by_name_or_id(stocks, args.id, "id", "symbol")
    if args.dry_run:
        emit({"dry_run": True, "before": lot, "after": None, "effect": "would remove this lot"})
        return
    result = fetch("DELETE", f"/v1/integrations/stocks/{lot['id']}")
    emit({"dry_run": False, **result})


# --- argument parsing ---------------------------------------------------------

def _add_window_args(p, required=False):
    p.add_argument("--last")
    p.add_argument("--from", dest="from_")
    p.add_argument("--to")
    p.add_argument("--month")
    p.add_argument("--calendar", action="store_true")


def build_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(prog="pf.py")
    p.add_argument("--today", help="override today's date (YYYY-MM-DD), for tests")
    sub = p.add_subparsers(dest="command", required=True)

    sp = sub.add_parser("spend")
    _add_window_args(sp)
    sp.add_argument("--category")
    sp.add_argument("--vendor")
    sp.add_argument("--name")
    sp.add_argument("--by", choices=["day", "week", "category", "vendor"], default="category")
    sp.set_defaults(func=cmd_spend)

    sp = sub.add_parser("month")
    sp.add_argument("month", nargs="?")
    sp.set_defaults(func=cmd_month)

    sp = sub.add_parser("loans")
    sp.set_defaults(func=cmd_loans)

    sp = sub.add_parser("stocks")
    sp.set_defaults(func=cmd_stocks)

    sp = sub.add_parser("portfolio")
    sp.set_defaults(func=cmd_portfolio)

    sp = sub.add_parser("emergency-fund")
    sp.add_argument("--month")
    sp.set_defaults(func=cmd_emergency_fund)

    sp = sub.add_parser("networth")
    sp.add_argument("--history", action="store_true")
    sp.set_defaults(func=cmd_networth)

    sp = sub.add_parser("income")
    sp.set_defaults(func=cmd_income)

    sp = sub.add_parser("recurring")
    sp.set_defaults(func=cmd_recurring)

    sp = sub.add_parser("subscriptions")
    sp.set_defaults(func=cmd_subscriptions)

    sp = sub.add_parser("find")
    sp.add_argument("text")
    _add_window_args(sp)
    sp.set_defaults(func=cmd_find)

    sp = sub.add_parser("snapshot")
    sp.set_defaults(func=cmd_snapshot)

    loan = sub.add_parser("loan")
    loan_sub = loan.add_subparsers(dest="loan_command", required=True)

    la = loan_sub.add_parser("add")
    la.add_argument("--name", required=True)
    la.add_argument("--balance", type=float)
    la.add_argument("--rate", type=float, required=True)
    la.add_argument("--payment", type=float, required=True)
    la.add_argument("--term", type=int)
    la.add_argument("--paid", type=int)
    la.add_argument("--lender")
    la.add_argument("--dry-run", action="store_true")
    la.set_defaults(func=cmd_loan_add)

    lu = loan_sub.add_parser("update")
    lu.add_argument("identifier")
    lu.add_argument("--name")
    lu.add_argument("--balance", type=float)
    lu.add_argument("--rate", type=float)
    lu.add_argument("--payment", type=float)
    lu.add_argument("--term", type=int)
    lu.add_argument("--paid", type=int)
    lu.add_argument("--lender")
    lu.add_argument("--dry-run", action="store_true")
    lu.set_defaults(func=cmd_loan_update)

    lp = loan_sub.add_parser("pay")
    lp.add_argument("identifier")
    lp.add_argument("--count", type=int, default=1)
    lp.add_argument("--dry-run", action="store_true")
    lp.set_defaults(func=cmd_loan_pay)

    lr = loan_sub.add_parser("remove")
    lr.add_argument("identifier")
    lr.add_argument("--dry-run", action="store_true")
    lr.set_defaults(func=cmd_loan_remove)

    stock = sub.add_parser("stock")
    stock_sub = stock.add_subparsers(dest="stock_command", required=True)

    sb = stock_sub.add_parser("buy")
    sb.add_argument("symbol")
    sb.add_argument("quantity", type=float)
    sb.add_argument("price", type=float)
    sb.add_argument("--frequency", choices=["One-time", "Monthly", "Bi-monthly"])
    sb.add_argument("--dry-run", action="store_true")
    sb.set_defaults(func=cmd_stock_buy)

    ss = stock_sub.add_parser("sell")
    ss.add_argument("symbol")
    ss.add_argument("quantity", type=float)
    ss.add_argument("--dry-run", action="store_true")
    ss.set_defaults(func=cmd_stock_sell)

    spr = stock_sub.add_parser("price")
    spr.add_argument("symbol")
    spr.add_argument("price", type=float)
    spr.add_argument("--dry-run", action="store_true")
    spr.set_defaults(func=cmd_stock_price)

    su = stock_sub.add_parser("update")
    su.add_argument("id")
    su.add_argument("--quantity", type=float)
    su.add_argument("--buy-price", type=float)
    su.add_argument("--current-price", type=float)
    su.add_argument("--dry-run", action="store_true")
    su.set_defaults(func=cmd_stock_update)

    sr = stock_sub.add_parser("remove")
    sr.add_argument("id")
    sr.add_argument("--dry-run", action="store_true")
    sr.set_defaults(func=cmd_stock_remove)

    return p


def main(argv=None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    today = date.fromisoformat(args.today) if args.today else today_berlin()
    try:
        args.func(args, today)
    except PfError as e:
        print(json.dumps({"error": str(e)}), file=sys.stderr)
        return 1
    except Exception as e:  # pragma: no cover - safety net
        print(json.dumps({"error": f"{type(e).__name__}: {e}"}), file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
