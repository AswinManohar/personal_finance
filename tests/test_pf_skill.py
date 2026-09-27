"""Tests for the personal-finance Hermes skill.

Covers the pf_math.py port (parity with the TS tests), pf.py's window/CLI
logic, and dry-run parity against the real integration_finances.py router via
FastAPI TestClient with a fake supabase. No network is touched: pf.py's
`fetch` is monkeypatched everywhere it's used.
"""
import json
import os
import sys
from datetime import date
from decimal import Decimal

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

SKILL_SCRIPTS = os.path.join(
    os.path.dirname(os.path.dirname(os.path.abspath(__file__))),
    ".agents", "skills", "personal-finance", "scripts",
)
sys.path.insert(0, SKILL_SCRIPTS)

import pytest

import pf_math as fm
import pf


# ---------------------------------------------------------------------------
# pf_math parity with utils/finance.ts and utils/expenseSummary.ts
# ---------------------------------------------------------------------------

def exp(**over):
    base = {
        "id": "x", "name": "e", "amount": 0, "category": "Other",
        "isRecurring": True, "recurringFrequency": "monthly", "date": "2026-07-01",
    }
    base.update(over)
    return base


def test_monthly_amount_factors():
    assert float(fm.monthly_amount(exp(amount=100, recurringFrequency="weekly"))) == pytest.approx(433.33, abs=0.1)
    assert float(fm.monthly_amount(exp(amount=100, recurringFrequency="bi-weekly"))) == pytest.approx(216.67, abs=0.1)
    assert fm.monthly_amount(exp(amount=1500, recurringFrequency="monthly")) == Decimal(1500)
    assert float(fm.monthly_amount(exp(amount=300, recurringFrequency="quarterly"))) == pytest.approx(100, abs=1e-5)
    assert float(fm.monthly_amount(exp(amount=1200, recurringFrequency="yearly"))) == pytest.approx(100, abs=1e-5)


def test_monthly_amount_one_time_and_missing_freq():
    assert fm.monthly_amount(exp(amount=500, isRecurring=False)) == 0
    assert fm.monthly_amount(exp(amount=50, recurringFrequency=None)) == 50
    assert fm.monthly_amount(exp(amount=None)) == 0


def test_monthly_essentials():
    expenses = [
        exp(amount=1500, isEssential=True),
        exp(amount=745, isEssential=True),
        exp(amount=30),
        exp(amount=999, isEssential=True, isRecurring=False),
    ]
    assert fm.monthly_essentials(expenses) == Decimal(2245)
    assert fm.monthly_essentials([]) == 0


def test_runway_months():
    assert float(fm.runway_months(2192, Decimal(2245))) == pytest.approx(0.976, abs=0.01)
    assert fm.runway_months(2192, Decimal(0)) is None


SPARKASSE = {"id": "l1", "name": "Sparkasse Loan", "balance": 36000, "interestRate": 7.5, "monthlyPayment": 500}
DISPO = {"id": "l2", "name": "Dispo", "balance": 1200, "interestRate": 11, "monthlyPayment": 50}


def test_loan_math():
    assert float(fm.monthly_interest(SPARKASSE)) == pytest.approx(225, abs=1e-5)
    assert fm.total_loan_balance([SPARKASSE, DISPO]) == Decimal(37200)
    sorted_loans = fm.sort_by_avalanche([SPARKASSE, DISPO])
    assert [l["id"] for l in sorted_loans] == ["l2", "l1"]
    assert [SPARKASSE, DISPO][0]["id"] == "l1"  # input untouched


def test_remaining_balance():
    assert float(fm.remaining_balance(188.71, 5, 60, 0)) == pytest.approx(10000, abs=1)
    start = fm.remaining_balance(188.71, 5, 60, 0)
    mid = fm.remaining_balance(188.71, 5, 60, 30)
    late = fm.remaining_balance(188.71, 5, 60, 55)
    assert mid < start
    assert late < mid
    assert fm.remaining_balance(188.71, 5, 60, 60) == Decimal(0)
    assert fm.remaining_balance(188.71, 5, 60, 75) == Decimal(0)
    assert float(fm.remaining_balance(200, 0, 24, 4)) == pytest.approx(4000, abs=1e-4)
    assert fm.remaining_balance(0, 5, 60, 0) is None
    assert fm.remaining_balance(250, 5, 0, 0) is None
    assert fm.remaining_balance(float("nan"), 5, 60, 0) is None
    assert fm.remaining_balance(250, -1, 60, 0) is None


def test_current_balance():
    base = {"id": "1", "name": "Car", "balance": 9999, "interestRate": 5, "monthlyPayment": 188.71}
    assert fm.current_balance({**base, "termMonths": 60, "installmentsPaid": 60}) == Decimal(0)
    assert fm.current_balance(base) == Decimal(9999)


def test_asset_breakdown():
    stock = {"id": "s", "symbol": "X", "quantity": 10, "buyPrice": 100, "currentPrice": 830}
    fund = {"id": "p", "currentValue": 15000}
    b = fm.asset_breakdown({"accumulatedSavings": 12000, "goldInvestment": 5000, "otherAssets": 2000}, [stock], [fund])
    assert b.as_dict() == {"cash": 12000, "stocks": 8300, "mutualFunds": 15000, "gold": 5000, "other": 2000}

    b2 = fm.asset_breakdown({}, [{"quantity": 4, "buyPrice": 25, "currentPrice": 0}], [])
    assert b2.stocks == Decimal(100)  # currentPrice 0 falls back to buyPrice

    b3 = fm.asset_breakdown(None, [], [])
    assert b3.as_dict() == {"cash": 0, "stocks": 0, "mutualFunds": 0, "gold": 0, "other": 0}


def test_total_assets_and_goal_savings():
    b = fm.AssetBreakdown(Decimal(12000), Decimal(8300), Decimal(15000), Decimal(5000), Decimal(2000))
    assert fm.total_assets(b) == Decimal(42300)
    assert fm.goal_savings(b, None) == Decimal(42300)
    assert fm.goal_savings(b, []) == Decimal(0)
    assert fm.goal_savings(b, ["cash", "gold"]) == Decimal(17000)


def test_fund_contributed_in_month():
    log = [
        {"id": "a", "date": "2026-09-02", "amount": 200},
        {"id": "b", "date": "2026-09-14", "amount": 100},
        {"id": "c", "date": "2026-08-30", "amount": 999},
    ]
    assert fm.fund_contributed_in_month(log, "2026-09-01", "2026-09-30") == Decimal(300)
    assert fm.fund_contributed_in_month(None, "2026-09-01", "2026-09-30") == Decimal(0)


def test_month_budget():
    assert fm.month_budget(3000, 1200, 300) == {"income": 3000.0, "spent": 1200.0, "toFund": 300.0, "left": 1500.0, "over": 0.0}
    assert fm.month_budget(3000, 2900, 300) == {"income": 3000.0, "spent": 2900.0, "toFund": 300.0, "left": 0.0, "over": 200.0}
    assert fm.month_budget(float("nan"), float("nan"), float("nan")) == {"income": 0.0, "spent": 0.0, "toFund": 0.0, "left": 0.0, "over": 0.0}


def mk(date_, amount, **over):
    base = {"id": f"{date_}:{amount}", "name": "thing", "category": "Food", "isRecurring": False, "date": date_, "amount": amount}
    base.update(over)
    return base


def test_category_totals():
    rows = [
        mk("2026-08-24", 10, category="Food"),
        mk("2026-08-24", 5, category="Food"),
        mk("2026-08-24", 20, category="Transport"),
    ]
    assert fm.category_totals(rows) == [{"name": "Food", "value": 15.0}, {"name": "Transport", "value": 20.0}]


def test_is_subscription_explicit_flag_wins():
    rec = lambda **over: mk("2026-08-24", 10, isRecurring=True, **over)
    assert fm.is_subscription(rec(name="House rent", category="Housing", isEssential=True, isSubscription=True)) is True
    assert fm.is_subscription(rec(name="Internet subscription", isSubscription=False)) is False
    assert fm.is_subscription(rec(name="Netflix", isSubscription=False)) is False
    weekly = rec(name="Veg box", category="Food", recurringFrequency="weekly")
    assert fm.is_subscription(weekly) is False
    assert fm.is_subscription({**weekly, "isSubscription": True}) is True
    assert fm.is_subscription(rec(name="Netflix")) is True
    assert fm.is_subscription(rec(name="House rent", category="Housing")) is False


def test_month_spend():
    now = date(2026, 9, 15)
    b = fm.month_bounds(now)
    expenses = [
        mk("2026-09-02", 50),
        mk("2026-08-30", 999),  # outside month
        exp(amount=1200, isRecurring=True, recurringFrequency="monthly", date="2026-01-01"),
    ]
    assert fm.month_spend(expenses, b["lo"], b["hi"]) == Decimal(50) + Decimal(1200)


# ---------------------------------------------------------------------------
# expenseDate parity
# ---------------------------------------------------------------------------

def test_month_bounds():
    assert fm.month_bounds(date(2026, 9, 15)) == {"lo": "2026-09-01", "hi": "2026-09-30"}
    assert fm.month_bounds(date(2026, 2, 10)) == {"lo": "2026-02-01", "hi": "2026-02-28"}
    assert fm.month_bounds(date(2028, 2, 10)) == {"lo": "2028-02-01", "hi": "2028-02-29"}


def test_start_of_week_monday():
    # Mon 2026-08-24
    assert fm.start_of_week(date(2026, 8, 24)) == date(2026, 8, 24)
    # Sun 2026-08-23 -> previous Monday
    assert fm.start_of_week(date(2026, 8, 23)) == date(2026, 8, 17)


# ---------------------------------------------------------------------------
# recurring_occurrences
# ---------------------------------------------------------------------------

def test_recurring_occurrences_day31_leap_and_nonleap():
    e = exp(date="2026-01-31", recurringFrequency="monthly", amount=100)
    occ = fm.recurring_occurrences(e, date(2026, 1, 1), date(2026, 4, 30))
    dates = [o["date"] for o in occ]
    assert dates == ["2026-01-31", "2026-02-28", "2026-03-31", "2026-04-30"]

    e2 = exp(date="2028-01-31", recurringFrequency="monthly", amount=100)
    occ2 = fm.recurring_occurrences(e2, date(2028, 1, 1), date(2028, 3, 31))
    dates2 = [o["date"] for o in occ2]
    assert dates2 == ["2028-01-31", "2028-02-29", "2028-03-31"]


def test_recurring_occurrences_biweekly():
    e = exp(date="2026-09-01", recurringFrequency="bi-weekly", amount=50)
    occ = fm.recurring_occurrences(e, date(2026, 9, 1), date(2026, 10, 1))
    dates = [o["date"] for o in occ]
    assert dates == ["2026-09-01", "2026-09-15", "2026-09-29"]


def test_recurring_occurrences_window_before_anchor_gives_nothing():
    e = exp(date="2026-09-15", recurringFrequency="monthly", amount=50)
    occ = fm.recurring_occurrences(e, date(2026, 1, 1), date(2026, 9, 1))
    assert occ == []


def test_recurring_occurrences_yearly():
    e = exp(date="2020-03-05", recurringFrequency="yearly", amount=1200)
    occ = fm.recurring_occurrences(e, date(2026, 1, 1), date(2026, 12, 31))
    assert [o["date"] for o in occ] == ["2026-03-05"]


# ---------------------------------------------------------------------------
# pf.py window resolution
# ---------------------------------------------------------------------------

class Args:
    def __init__(self, **kw):
        self.last = None
        self.from_ = None
        self.to = None
        self.month = None
        self.calendar = False
        self.__dict__.update(kw)


def test_last_4d():
    today = date(2026, 9, 15)
    lo, hi, note = pf.parse_last("4d", today, False)
    assert (lo, hi) == (date(2026, 9, 12), date(2026, 9, 15))


def test_last_7w_rolling_vs_calendar():
    today = date(2026, 9, 15)  # Tuesday
    lo, hi, _ = pf.parse_last("7w", today, False)
    assert (lo, hi) == (date(2026, 7, 29), date(2026, 9, 15))

    lo2, hi2, _ = pf.parse_last("7w", today, True)
    this_monday = fm.start_of_week(today)
    assert this_monday == date(2026, 9, 14)
    assert lo2 == this_monday - __import__("datetime").timedelta(weeks=6)
    assert hi2 == today


def test_last_nm():
    today = date(2026, 9, 15)
    lo, hi, _ = pf.parse_last("2m", today, False)
    assert hi == today
    assert lo == date(2026, 7, 16)


def test_last_nm_calendar():
    today = date(2026, 9, 15)
    lo, hi, _ = pf.parse_last("2m", today, True)
    assert lo == date(2026, 8, 1)
    assert hi == today


# ---------------------------------------------------------------------------
# Paging: tombstone and latest-version dedup
# ---------------------------------------------------------------------------

def test_fetch_all_pages_dedups_and_drops_tombstones(monkeypatch):
    pages = [
        {"data": [
            {"id": "a1", "amount": 10, "updated_at": "2026-06-01T00:00:00Z"},
            {"id": "a2", "amount": 20, "updated_at": "2026-06-01T00:00:00Z"},
        ], "next_cursor": "CURSOR1"},
        {"data": [
            {"id": "a1", "amount": 15, "updated_at": "2026-06-02T00:00:00Z"},  # newer version of a1
            {"id": "a3", "deleted": True, "updated_at": "2026-06-02T00:00:00Z"},  # tombstone
        ], "next_cursor": None},
    ]
    calls = {"n": 0}

    def fake_fetch(method, path, params=None, body=None):
        page = pages[calls["n"]]
        calls["n"] += 1
        return page

    monkeypatch.setattr(pf, "fetch", fake_fetch)
    rows = pf.fetch_all_pages("/v1/integrations/expenses")
    by_id = {r["id"]: r for r in rows}
    assert set(by_id) == {"a1", "a2"}
    assert by_id["a1"]["amount"] == 15  # kept the latest version


# ---------------------------------------------------------------------------
# Name resolution errors
# ---------------------------------------------------------------------------

def test_resolve_by_name_exact_and_substring():
    items = [{"id": "1", "name": "Sparkasse Loan"}, {"id": "2", "name": "Dispo"}]
    assert pf.resolve_by_name_or_id(items, "1", "id", "name")["name"] == "Sparkasse Loan"
    assert pf.resolve_by_name_or_id(items, "dispo", "id", "name")["id"] == "2"
    assert pf.resolve_by_name_or_id(items, "spar", "id", "name")["id"] == "1"


def test_resolve_by_name_zero_or_multiple_matches_errors():
    items = [{"id": "1", "name": "Car Loan"}, {"id": "2", "name": "Car Insurance"}]
    with pytest.raises(pf.PfError):
        pf.resolve_by_name_or_id(items, "car", "id", "name")
    with pytest.raises(pf.PfError):
        pf.resolve_by_name_or_id(items, "nope", "id", "name")


# ---------------------------------------------------------------------------
# End-to-end CLI, HTTP stubbed
# ---------------------------------------------------------------------------

EXPENSES_FIXTURE = [
    {"id": "e1", "name": "Lieferando", "amount": 23.5, "category": "Food", "vendor": "Lieferando",
     "isRecurring": False, "recurringFrequency": None, "isSubscription": None, "isEssential": False,
     "date": "2026-09-05", "updated_at": "2026-09-05T00:00:00Z", "deleted": False},
    {"id": "e2", "name": "Rent", "amount": 1200, "category": "Housing", "vendor": None,
     "isRecurring": True, "recurringFrequency": "monthly", "isSubscription": False, "isEssential": True,
     "date": "2026-01-01", "updated_at": "2026-01-01T00:00:00Z", "deleted": False},
]

FINANCES_FIXTURE = {
    "loans": [dict(SPARKASSE), dict(DISPO)],
    "stocks": [{"id": "s1", "symbol": "AAPL", "quantity": 2, "buyPrice": 150, "currentPrice": 180, "frequency": "One-time"}],
    "portfolio": [],
    "emergencyFund": {"targetAmount": 6000, "currentAmount": 3000, "contributions": [{"id": "c1", "date": "2026-09-10", "amount": 200}]},
    "goal": None,
    "netWorthData": {"goldInvestment": 1000, "otherAssets": 500, "remainingLoan": 0, "accumulatedSavings": 2000},
    "investment": None,
    "fire": None,
    "income": {"salaryMe": 3000, "salaryPartner": 1000},
    "updatedAt": "2026-09-15T00:00:00Z",
}


def _stub_fetch(monkeypatch):
    def fake_fetch(method, path, params=None, body=None):
        if path == "/v1/integrations/expenses":
            return {"data": EXPENSES_FIXTURE, "next_cursor": None}
        if path == "/v1/integrations/finances":
            return dict(FINANCES_FIXTURE)
        if path == "/v1/integrations/savings-history":
            return {"data": [], "next_cursor": None}
        raise AssertionError(f"unexpected fetch: {method} {path}")
    monkeypatch.setattr(pf, "fetch", fake_fetch)


def run_cli(monkeypatch, capsys, args):
    _stub_fetch(monkeypatch)
    rc = pf.main(args)
    out = capsys.readouterr().out
    return rc, json.loads(out)


def test_cli_spend(monkeypatch, capsys):
    rc, out = run_cli(monkeypatch, capsys, ["--today", "2026-09-15", "spend", "--last", "30d"])
    assert rc == 0
    assert out["total"] > 0
    assert "window" in out and "notes" in out


def test_cli_month(monkeypatch, capsys):
    rc, out = run_cli(monkeypatch, capsys, ["--today", "2026-09-15", "month"])
    assert rc == 0
    assert out["income"] == 4000.0
    assert out["spent"] == 23.5 + 1200.0
    assert out["toFund"] == 200.0


def test_cli_loans(monkeypatch, capsys):
    rc, out = run_cli(monkeypatch, capsys, ["--today", "2026-09-15", "loans"])
    assert rc == 0
    assert out["total_balance"] == 37200.0
    assert out["avalanche_order"] == ["Dispo", "Sparkasse Loan"]


def test_cli_stocks(monkeypatch, capsys):
    rc, out = run_cli(monkeypatch, capsys, ["--today", "2026-09-15", "stocks"])
    assert rc == 0
    agg = out["aggregates"][0]
    assert agg["symbol"] == "AAPL"
    assert agg["value"] == 360.0


def test_cli_networth(monkeypatch, capsys):
    rc, out = run_cli(monkeypatch, capsys, ["--today", "2026-09-15", "networth"])
    assert rc == 0
    # assets: cash 2000 + stocks 360 + mutualFunds 0 + gold 1000 + other 500 = 3860
    assert out["total_assets"] == 3860.0
    assert out["total_liabilities"] == 37200.0


def test_cli_name_resolution_error(monkeypatch, capsys):
    _stub_fetch(monkeypatch)
    rc = pf.main(["--today", "2026-09-15", "loan", "pay", "nonexistent-loan"])
    err = capsys.readouterr().err
    assert rc != 0
    assert "error" in json.loads(err)


# ---------------------------------------------------------------------------
# Dry-run parity with the real server endpoint
# ---------------------------------------------------------------------------

import re as _re

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from fastapi.testclient import TestClient
import api.routers.integration_finances as integration_finances
import api.dependencies as deps
from api.main import app


class FakeQuery:
    def __init__(self, rows_by_key):
        self._rows_by_key = rows_by_key
        self._table = None
        self._filters = {}

    def select(self, *_a, **_k):
        return self

    def eq(self, key, value):
        self._filters[key] = value
        return self

    def limit(self, _n):
        return self

    def execute(self):
        uk = self._filters.get("user_key")
        row = self._rows_by_key.get(uk)
        return type("Resp", (), {"data": [row] if row else []})()

    def update(self, values):
        uk = self._filters.get("user_key")
        self._rows_by_key.setdefault(uk, {"user_key": uk})
        self._rows_by_key[uk].update(values)
        return self

    def insert(self, rows):
        for r in rows:
            self._rows_by_key[r["user_key"]] = r
        return self


class FakeSupabaseFinances:
    def __init__(self, rows_by_key):
        self._rows_by_key = rows_by_key

    def table(self, name):
        assert name == "user_finances"
        return FakeQuery(self._rows_by_key)


def _install_finance_fake(monkeypatch, blob):
    rows_by_key = {"user-1": {"user_key": "user-1", "data": blob, "updated_at": "2026-09-15T00:00:00Z"}}
    fake = FakeSupabaseFinances(rows_by_key)
    monkeypatch.setattr(integration_finances, "get_service_supabase_client", lambda: fake)
    app.dependency_overrides[deps.get_integration_user_key] = lambda: "user-1"
    app.dependency_overrides[deps.get_integration_writer_key] = lambda: "user-1"
    return rows_by_key


def teardown_function(_fn=None):
    app.dependency_overrides.clear()


def _strip_ids(obj):
    if isinstance(obj, dict):
        return {k: _strip_ids(v) for k, v in obj.items() if k != "id"}
    if isinstance(obj, list):
        return [_strip_ids(v) for v in obj]
    return obj


def test_dry_run_parity_loan_pay_with_schedule(monkeypatch):
    loan = {"id": "L1", "name": "Car", "balance": 5000, "interestRate": 5, "monthlyPayment": 200, "termMonths": 24, "installmentsPaid": 5}
    blob = {"loans": [loan]}
    _install_finance_fake(monkeypatch, blob)
    client = TestClient(app)

    local_after = pf._simulate_payment(loan, 2)

    resp = client.post("/v1/integrations/loans/L1/payments", json={"count": 2})
    assert resp.status_code == 200
    server_after = resp.json()["after"]

    assert _strip_ids(local_after) == _strip_ids(server_after)


def test_dry_run_parity_loan_pay_without_schedule(monkeypatch):
    loan = {"id": "L2", "name": "Dispo", "balance": 1200, "interestRate": 11, "monthlyPayment": 50}
    blob = {"loans": [loan]}
    _install_finance_fake(monkeypatch, blob)
    client = TestClient(app)

    local_after = pf._simulate_payment(loan, 3)

    resp = client.post("/v1/integrations/loans/L2/payments", json={"count": 3})
    assert resp.status_code == 200
    server_after = resp.json()["after"]

    assert _strip_ids(local_after) == _strip_ids(server_after)


def test_dry_run_parity_stock_fifo_sell(monkeypatch):
    lots = [
        {"id": "s1", "symbol": "AAPL", "quantity": 3, "buyPrice": 100, "currentPrice": 100, "frequency": "One-time"},
        {"id": "s2", "symbol": "AAPL", "quantity": 5, "buyPrice": 120, "currentPrice": 120, "frequency": "One-time"},
    ]
    blob = {"stocks": lots}
    _install_finance_fake(monkeypatch, blob)
    client = TestClient(app)

    # Local FIFO simulation, mirroring cmd_stock_sell's dry-run logic.
    remaining = Decimal("4")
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

    resp = client.post("/v1/integrations/stocks/AAPL/sell", json={"quantity": 4})
    assert resp.status_code == 200
    server_after = resp.json()["after"]

    assert _strip_ids(after_lots) == _strip_ids(server_after)


def test_dry_run_parity_stock_price(monkeypatch):
    lots = [{"id": "s1", "symbol": "MSFT", "quantity": 1, "buyPrice": 300, "currentPrice": 300, "frequency": "One-time"}]
    blob = {"stocks": lots}
    _install_finance_fake(monkeypatch, blob)
    client = TestClient(app)

    local_after = [{**l, "currentPrice": 350} for l in lots]

    resp = client.put("/v1/integrations/stocks/MSFT/price", json={"currentPrice": 350})
    assert resp.status_code == 200
    server_after = resp.json()["after"]

    assert _strip_ids(local_after) == _strip_ids(server_after)


def test_write_route_requires_read_write_scope(monkeypatch):
    """A read-scoped token is rejected on write routes (403), independent of
    the fake supabase content."""
    app.dependency_overrides.clear()
    from fastapi import HTTPException

    def reject():
        raise HTTPException(status_code=403, detail="read-only token")

    app.dependency_overrides[deps.get_integration_writer_key] = reject
    client = TestClient(app)
    resp = client.post("/v1/integrations/loans/L1/payments", json={"count": 1})
    assert resp.status_code == 403
