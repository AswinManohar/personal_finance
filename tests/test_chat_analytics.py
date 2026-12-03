"""Behavioral unit tests for deterministic Decimal finance analytics."""
from __future__ import annotations

import os
import sys
from datetime import date

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import pytest

from api.chat.analytics import (
    HouseholdFinanceData,
    compare_owners,
    forecast_expenses,
    get_financial_overview,
    get_monthly_budget,
    get_recurring_and_subscriptions,
    occurrences_in_window,
    query_spending,
    search_expenses,
)


def _sample_data(*, pending_captures_count: int = 0) -> HouseholdFinanceData:
    return HouseholdFinanceData(
        as_of=date(2026, 3, 20),
        pending_captures_count=pending_captures_count,
        connected_owners=["me", "partner"],
        income={"salaryMe": 4200.0, "salaryPartner": 2800.0},
        expenses=[
            # One-offs in March 2026
            {
                "id": "e1",
                "name": "Weekly groceries",
                "vendor": "REWE",
                "amount": 85.10,
                "category": "Food",
                "isRecurring": False,
                "recurringFrequency": None,
                "isSubscription": None,
                "isEssential": True,
                "date": "2026-03-18",
                "owner": "me",
            },
            {
                "id": "e2",
                "name": "Organic market",
                "vendor": "Alnatura",
                "amount": 44.20,
                "category": "Food",
                "isRecurring": False,
                "recurringFrequency": None,
                "isSubscription": None,
                "isEssential": False,
                "date": "2026-03-15",
                "owner": "partner",
            },
            {
                "id": "e3",
                "name": "DB train ticket",
                "vendor": "Deutsche Bahn",
                "amount": 29.90,
                "category": "Transport",
                "isRecurring": False,
                "recurringFrequency": None,
                "isSubscription": None,
                "isEssential": False,
                "date": "2026-03-10",
                "owner": "partner",
            },
            # One-off in February 2026 (inside 30-day window ending 2026-03-20: 2026-02-19..2026-03-20)
            {
                "id": "e4",
                "name": "Bakery breakfast",
                "vendor": "Kamps",
                "amount": 10.70,
                "category": "Food",
                "isRecurring": False,
                "recurringFrequency": None,
                "isSubscription": None,
                "isEssential": False,
                "date": "2026-02-22",
                "owner": "me",
            },
            # One-off outside 30-day window
            {
                "id": "e5",
                "name": "Winter coat",
                "vendor": "Uniqlo",
                "amount": 120.00,
                "category": "Other",
                "isRecurring": False,
                "recurringFrequency": None,
                "isSubscription": None,
                "isEssential": False,
                "date": "2026-01-15",
                "owner": "me",
            },
            # Recurring monthly bill (essential)
            {
                "id": "r1",
                "name": "Apartment Rent",
                "vendor": "Vonovia",
                "amount": 1400.00,
                "category": "Housing",
                "isRecurring": True,
                "recurringFrequency": "monthly",
                "isSubscription": False,
                "isEssential": True,
                "date": "2026-01-01",
                "owner": "me",
            },
            # Recurring monthly subscription (heuristic via name, isSubscription=None)
            {
                "id": "r2",
                "name": "Netflix",
                "vendor": "Netflix",
                "amount": 17.99,
                "category": "Entertainment",
                "isRecurring": True,
                "recurringFrequency": "monthly",
                "isSubscription": None,
                "isEssential": False,
                "date": "2026-01-05",
                "owner": "partner",
            },
            # Recurring yearly subscription (explicit True)
            {
                "id": "r3",
                "name": "Cloud Backup",
                "vendor": "Backblaze",
                "amount": 120.00,
                "category": "Other",
                "isRecurring": True,
                "recurringFrequency": "yearly",
                "isSubscription": True,
                "isEssential": False,
                "date": "2026-01-10",
                "owner": "me",
            },
            # Recurring weekly essential bill
            {
                "id": "r4",
                "name": "Cleaner",
                "vendor": "Helpling",
                "amount": 60.00,
                "category": "Housing",
                "isRecurring": True,
                "recurringFrequency": "weekly",
                "isSubscription": False,
                "isEssential": True,
                "date": "2026-03-01",
                "owner": "partner",
            },
        ],
        finances_blob={
            "netWorthData": {
                "accumulatedSavings": 15000.0,
                "goldInvestment": 3000.0,
                "otherAssets": 2000.0,
            },
            "stocks": [
                {"id": "s1", "symbol": "AAPL", "quantity": 10, "buyPrice": 150.0, "currentPrice": 200.0},
                # currentPrice == 0 must fall back to buyPrice
                {"id": "s2", "symbol": "AAPL", "quantity": 5, "buyPrice": 180.0, "currentPrice": 0},
                {"id": "s3", "symbol": "MSFT", "quantity": 2, "buyPrice": 350.0},
            ],
            "portfolio": [
                {"id": "p1", "name": "MSCI World ETF", "currentValue": 25000.0},
            ],
            "loans": [
                {
                    "id": "l1",
                    "name": "Car Loan",
                    "lender": "ING",
                    "balance": 9999.0,  # schedule should override stored balance
                    "interestRate": 6.0,
                    "monthlyPayment": 300.0,
                    "termMonths": 36,
                    "installmentsPaid": 12,
                },
                {
                    "id": "l2",
                    "name": "Family Loan",
                    "lender": "Parents",
                    "balance": 2000.0,
                    "interestRate": 0.0,
                    "monthlyPayment": 0.0,  # no schedule -> stored balance
                },
            ],
            "emergencyFund": {
                "targetAmount": 12000.0,
                "currentAmount": 9000.0,
                "contributions": [
                    {"id": "c1", "date": "2026-03-02", "amount": 500.0},
                    {"id": "c2", "date": "2026-02-02", "amount": 500.0},
                ],
            },
            "goal": {
                "name": "House Downpayment",
                "targetAmount": 50000.0,
                "targetDate": "2028-01-01",
                "sources": ["cash", "mutualFunds"],
            },
            "fire": {"targetNumber": 900000, "currentAge": 32, "retirementAge": 50},
        },
        savings_history=[
            {"id": f"h{i}", "created_at": f"2026-0{i}-01T00:00:00Z", "net_worth": 30000 + i * 1000}
            for i in range(1, 9)
        ],
    )


# --- 1. query_spending & recurring expansion ----------------------------------

def test_query_spending_decimal_precision_and_owner_filtering():
    data = HouseholdFinanceData(
        as_of=date(2026, 3, 20),
        expenses=[
            {"id": "1", "name": "A", "amount": 0.1, "category": "Food", "isRecurring": False, "date": "2026-03-01", "owner": "me"},
            {"id": "2", "name": "B", "amount": 0.2, "category": "Food", "isRecurring": False, "date": "2026-03-02", "owner": "me"},
            {"id": "3", "name": "C", "amount": 0.3, "category": "Food", "isRecurring": False, "date": "2026-03-03", "owner": "partner"},
        ],
    )
    all_res = query_spending(data, start_date="2026-03-01", end_date="2026-03-20")
    assert all_res["total_eur"] == 0.6
    assert all_res["count"] == 3

    me_res = query_spending(data, owner="me", start_date="2026-03-01", end_date="2026-03-20")
    assert me_res["total_eur"] == 0.3
    assert me_res["count"] == 2

    partner_res = query_spending(data, owner="partner", start_date="2026-03-01", end_date="2026-03-20")
    assert partner_res["total_eur"] == 0.3
    assert partner_res["count"] == 1


def test_query_spending_recurring_expansion_and_default_30d_window():
    data = _sample_data(pending_captures_count=2)
    # Default window: 2026-02-19 to 2026-03-20 (30 days inclusive)
    # One-offs in window: e1 (85.10) + e2 (44.20) + e3 (29.90) + e4 (10.70) = 169.90
    # Recurring occurrences in [2026-02-19, 2026-03-20]:
    #   r1 Rent (monthly from 2026-01-01): 2026-03-01 -> 1400.00
    #   r2 Netflix (monthly from 2026-01-05): 2026-03-05 -> 17.99
    #   r3 Cloud Backup (yearly from 2026-01-10): none in window
    #   r4 Cleaner (weekly from 2026-03-01): 2026-03-01, 03-08, 03-15 -> 3 * 60 = 180.00
    res = query_spending(data, group_by="owner")
    assert res["window"] == {"from": "2026-02-19", "to": "2026-03-20"}
    assert res["one_off_total_eur"] == 169.90
    assert res["recurring_total_eur"] == 1597.99
    assert res["total_eur"] == 1767.89
    assert res["count"] == 9
    by_owner = {g["key"]: g["total_eur"] for g in res["groups"]}
    # me: 85.10 + 10.70 + 1400.00 = 1495.80
    # partner: 44.20 + 29.90 + 17.99 + 180.00 = 272.09
    assert by_owner == {"me": 1495.80, "partner": 272.09}
    assert any("2 pending Gmail captures" in n for n in res["notes"])

    # Excluding recurring
    one_off_only = query_spending(data, include_recurring=False, group_by="month")
    assert one_off_only["total_eur"] == 169.90
    assert one_off_only["recurring_total_eur"] == 0.0
    assert [g["key"] for g in one_off_only["groups"]] == ["2026-02", "2026-03"]


def test_query_spending_last_days_90_window_and_no_default_note():
    data = _sample_data()
    res = query_spending(data, last_days=90)
    assert res["window"] == {"from": "2025-12-21", "to": "2026-03-20"}
    assert res["one_off_total_eur"] == 289.90  # e1..e4 (169.90) + e5 (120.00)
    assert any(item["id"] == "e5" for item in res["top_expenses"])
    assert not any("defaulted to the last 30 days" in n for n in res["notes"])


def test_last_days_overrides_and_end_date_combinations():
    data = _sample_data()

    # Explicit start_date overrides last_days and adds a note
    res_override = query_spending(data, start_date="2026-03-01", last_days=90, include_recurring=False)
    assert res_override["window"] == {"from": "2026-03-01", "to": "2026-03-20"}
    assert res_override["total_eur"] == 159.20
    assert any("Explicit start_date was provided; ignored last_days." in n for n in res_override["notes"])

    # end_date + last_days computes [end_date - (last_days - 1), end_date]
    res_end = query_spending(data, end_date="2026-03-10", last_days=10, include_recurring=False)
    assert res_end["window"] == {"from": "2026-03-01", "to": "2026-03-10"}
    assert res_end["total_eur"] == 29.90  # e3 on 2026-03-10

    # Same combinations on search_expenses
    s_override = search_expenses(data, query="coat", start_date="2026-03-01", last_days=90)
    assert s_override["window"] == {"from": "2026-03-01", "to": "2026-03-20"}
    assert s_override["count"] == 0
    assert any("Explicit start_date was provided; ignored last_days." in n for n in s_override["notes"])

    s_end = search_expenses(data, query="coat", end_date="2026-01-20", last_days=10)
    assert s_end["window"] == {"from": "2026-01-11", "to": "2026-01-20"}
    assert s_end["count"] == 1
    assert s_end["matches"][0]["id"] == "e5"


@pytest.mark.parametrize("bad_last_days", [0, -5, True, False, 3651, 10**9])
def test_invalid_last_days_raises_value_error(bad_last_days):
    data = _sample_data()
    with pytest.raises(ValueError, match="last_days"):
        query_spending(data, last_days=bad_last_days)
    with pytest.raises(ValueError, match="last_days"):
        compare_owners(data, last_days=bad_last_days)
    with pytest.raises(ValueError, match="last_days"):
        search_expenses(data, query="coat", last_days=bad_last_days)


def test_date_overflow_raises_value_error_and_occurrences_capped():
    data = _sample_data()
    with pytest.raises(ValueError, match="bounds"):
        query_spending(data, end_date="0001-01-01", last_days=30)
    with pytest.raises(ValueError, match="bounds"):
        search_expenses(data, query="coat", end_date="0001-01-01", last_days=30)

    # Weekly recurring over a 200-year span is capped at 5,000 occurrences.
    weekly = {
        "id": "r-cap",
        "name": "Weekly",
        "amount": 10.0,
        "category": "Other",
        "isRecurring": True,
        "recurringFrequency": "weekly",
        "date": "2000-01-01",
        "owner": "me",
    }
    occs = occurrences_in_window(weekly, date(2000, 1, 1), date(2200, 12, 31))
    assert len(occs) == 5_000

    # Anchor near date.max must not raise OverflowError.
    edge = {
        "id": "r-edge",
        "name": "Edge",
        "amount": 10.0,
        "category": "Other",
        "isRecurring": True,
        "recurringFrequency": "weekly",
        "date": "9999-12-28",
        "owner": "me",
    }
    edge_occs = occurrences_in_window(edge, date(9999, 12, 1), date(9999, 12, 31))
    assert [o["date"] for o in edge_occs] == ["9999-12-28"]


def test_recurring_day31_clamping_without_drift():
    row = {
        "id": "r31",
        "name": "Month-end bill",
        "amount": 50.0,
        "category": "Utilities",
        "isRecurring": True,
        "recurringFrequency": "monthly",
        "date": "2026-01-31",
        "owner": "me",
    }
    occs = occurrences_in_window(row, date(2026, 1, 1), date(2026, 4, 30))
    assert [o["date"] for o in occs] == [
        "2026-01-31",
        "2026-02-28",
        "2026-03-31",
        "2026-04-30",
    ]


# --- 2. search_expenses -------------------------------------------------------

def test_search_expenses_multi_token_and_filters():
    data = _sample_data()
    # Multi-token spanning vendor ("REWE") and name ("groceries")
    res = search_expenses(data, query="rewe groceries")
    assert res["count"] == 1
    assert res["total_eur"] == 85.10
    assert res["matches"][0]["id"] == "e1"
    assert res["truncated"] is False

    # Case-insensitive partial match across category + vendor
    food_partner = search_expenses(data, query="food", owner="partner", min_amount=40.0)
    assert food_partner["count"] == 1
    assert food_partner["matches"][0]["vendor"] == "Alnatura"

    # Truncation keeps exact total across all matches
    all_food = search_expenses(data, query="food", limit=1)
    assert all_food["count"] == 3
    assert all_food["truncated"] is True
    assert len(all_food["matches"]) == 1
    assert all_food["matches"][0]["date"] == "2026-03-18"  # newest first
    assert all_food["total_eur"] == 140.00  # 85.10 + 44.20 + 10.70


def test_search_expenses_last_days_window():
    data = _sample_data()
    res_30 = search_expenses(data, query="coat", last_days=30)
    assert res_30["count"] == 0
    assert res_30["window"] == {"from": "2026-02-19", "to": "2026-03-20"}

    res_90 = search_expenses(data, query="coat", last_days=90)
    assert res_90["count"] == 1
    assert res_90["matches"][0]["id"] == "e5"
    assert res_90["window"] == {"from": "2025-12-21", "to": "2026-03-20"}


# --- 3. compare_owners --------------------------------------------------------

def test_compare_owners_breakdown_and_zero_partner_notes():
    data = _sample_data()
    cmp_res = compare_owners(data, start_date="2026-03-01", end_date="2026-03-20", include_recurring=False)
    assert cmp_res["me"]["total_eur"] == 85.10
    assert cmp_res["me"]["count"] == 1
    assert cmp_res["me"]["by_category"] == {"Food": 85.10}
    assert cmp_res["partner"]["total_eur"] == 74.10  # 44.20 + 29.90
    assert cmp_res["partner"]["count"] == 2
    assert cmp_res["partner"]["by_category"] == {"Food": 44.20, "Transport": 29.90}
    assert cmp_res["combined"]["total_eur"] == 159.20
    assert cmp_res["combined"]["by_category"] == {"Food": 129.30, "Transport": 29.90}
    assert round(cmp_res["me"]["share_pct"] + cmp_res["partner"]["share_pct"], 2) == 100.0

    # No partner expenses at all -> explicit note
    me_only = HouseholdFinanceData(
        as_of=date(2026, 3, 20),
        expenses=[
            {"id": "1", "name": "Coffee", "amount": 4.50, "category": "Food", "isRecurring": False, "date": "2026-03-19", "owner": "me"},
        ],
    )
    res_no_partner = compare_owners(me_only)
    assert res_no_partner["partner"]["count"] == 0
    assert any("Partner has 0 expenses logged overall" in n for n in res_no_partner["notes"])

    # Partner has expenses overall, just not in this window
    res_empty_window = compare_owners(data, start_date="2026-01-01", end_date="2026-01-31", include_recurring=False)
    assert res_empty_window["partner"]["count"] == 0
    assert any("Partner has 0 expenses in this window" in n for n in res_empty_window["notes"])


def test_compare_owners_last_days_90_includes_e5():
    data = _sample_data()
    res = compare_owners(data, last_days=90, include_recurring=False)
    assert res["window"] == {"from": "2025-12-21", "to": "2026-03-20"}
    # me: e1 (85.10) + e4 (10.70) + e5 (120.00) = 215.80
    assert res["me"]["total_eur"] == 215.80
    assert res["me"]["count"] == 3
    assert res["me"]["by_category"] == {"Other": 120.0, "Food": 95.8}
    # partner: e2 (44.20) + e3 (29.90) = 74.10
    assert res["partner"]["total_eur"] == 74.10
    assert res["partner"]["count"] == 2
    assert res["combined"]["total_eur"] == 289.90
    assert not any("defaulted to the last 30 days" in n for n in res["notes"])


# --- 4. get_monthly_budget ----------------------------------------------------

def test_get_monthly_budget_matches_cashflow_this_month_math():
    data = _sample_data(pending_captures_count=1)
    budget = get_monthly_budget(data)  # defaults to 2026-03
    assert budget["month"] == "2026-03"
    assert budget["window"] == {"from": "2026-03-01", "to": "2026-03-31"}
    assert budget["income"] == {
        "salary_me": 4200.0,
        "salary_partner": 2800.0,
        "extra_incoming": 0.0,
        "total": 7000.0,
    }
    # March one-offs: me=85.10, partner=44.20+29.90=74.10, total=159.20
    assert budget["one_off_spend"] == {"total": 159.20, "me": 85.10, "partner": 74.10}
    # Recurring bills monthly: Rent (1400) + Cleaner (60 * 52/12 = 260) = 1660.00
    assert budget["recurring_bills_monthly"] == 1660.00
    # Subscriptions monthly: Netflix (17.99) + Cloud Backup (120/12 = 10) = 27.99
    assert budget["subscriptions_monthly"] == 27.99
    # Essential monthly: Rent (1400) + Cleaner (260) = 1660.00 (one-off e1 is not recurring -> monthly_amount=0)
    assert budget["essential_monthly"] == 1660.00
    # Total monthly spend: 159.20 + 1660.00 + 27.99 = 1847.19
    assert budget["total_monthly_spend"] == 1847.19
    # Net surplus: 7000 - 1847.19 = 5152.81
    assert budget["net_surplus"] == 5152.81
    assert budget["unspent_savings"] == 5152.81
    # Savings rate: 5152.81 / 7000 * 100 = 73.61%
    assert budget["savings_rate_pct"] == 73.61
    # Emergency fund contribution in March: 500.00 -> left_after_fund = 4652.81
    assert budget["emergency_fund_contributed"] == 500.00
    assert budget["left_after_fund"] == 4652.81
    assert budget["over_after_fund"] == 0.0
    assert any("1 pending Gmail capture is" in n for n in budget["notes"])


def test_get_monthly_budget_includes_extra_incoming_entries_in_target_month():
    data = HouseholdFinanceData(
        as_of=date(2026, 3, 20),
        income={
            "salaryMe": 3000.0,
            "salaryPartner": 2000.0,
            "entries": [
                # Included (March 2026)
                {"id": "inc-1", "date": "2026-03-05", "amount": 750.50, "source": "Tax refund", "owner": "me"},
                {"id": "inc-2", "date": "2026-03-18", "amount": 249.50, "source": "Freelance", "owner": "partner"},
                # Ignored: other months or non-positive
                {"id": "inc-feb", "date": "2026-02-28", "amount": 1000.0, "source": "Bonus", "owner": "me"},
                {"id": "inc-apr", "date": "2026-04-01", "amount": 500.0, "source": "Dividend", "owner": "me"},
                {"id": "inc-zero", "date": "2026-03-10", "amount": 0, "source": "Zero"},
                {"id": "inc-neg", "date": "2026-03-11", "amount": -50.0, "source": "Negative"},
            ],
        },
        expenses=[
            {
                "id": "e1",
                "name": "Rent",
                "amount": 1500.0,
                "category": "Housing",
                "isRecurring": True,
                "recurringFrequency": "monthly",
                "isSubscription": False,
                "isEssential": True,
                "date": "2026-01-01",
                "owner": "me",
            },
            {
                "id": "e2",
                "name": "Groceries",
                "amount": 300.0,
                "category": "Food",
                "isRecurring": False,
                "date": "2026-03-12",
                "owner": "me",
            },
        ],
    )

    budget = get_monthly_budget(data)
    assert budget["income"] == {
        "salary_me": 3000.0,
        "salary_partner": 2000.0,
        "extra_incoming": 1000.0,
        "total": 6000.0,
    }
    assert budget["total_monthly_spend"] == 1800.0
    assert budget["net_surplus"] == 4200.0
    assert budget["unspent_savings"] == 4200.0
    assert budget["savings_rate_pct"] == 70.0

    # Querying February picks up only the February entry
    feb_budget = get_monthly_budget(data, year=2026, month=2)
    assert feb_budget["income"]["extra_incoming"] == 1000.0
    assert feb_budget["income"]["total"] == 6000.0
    assert feb_budget["total_monthly_spend"] == 1500.0
    assert feb_budget["unspent_savings"] == 4500.0
    assert feb_budget["savings_rate_pct"] == 75.0


def test_get_monthly_budget_unspent_savings_floors_at_zero_when_overspent():
    data = HouseholdFinanceData(
        as_of=date(2026, 3, 20),
        income={"salaryMe": 2000.0, "salaryPartner": 0.0},
        expenses=[
            {
                "id": "e1",
                "name": "Rent",
                "amount": 1800.0,
                "category": "Housing",
                "isRecurring": True,
                "recurringFrequency": "monthly",
                "isSubscription": False,
                "isEssential": True,
                "date": "2026-01-01",
                "owner": "me",
            },
            {
                "id": "e2",
                "name": "Car Repair",
                "amount": 700.0,
                "category": "Transport",
                "isRecurring": False,
                "date": "2026-03-10",
                "owner": "me",
            },
        ],
    )

    budget = get_monthly_budget(data)
    assert budget["income"]["total"] == 2000.0
    assert budget["total_monthly_spend"] == 2500.0
    assert budget["net_surplus"] == -500.0
    assert budget["unspent_savings"] == 0.0
    assert budget["savings_rate_pct"] == -25.0


# --- 5. get_recurring_and_subscriptions ---------------------------------------

def test_get_recurring_and_subscriptions_explicit_and_heuristic():
    data = HouseholdFinanceData(
        as_of=date(2026, 3, 20),
        expenses=[
            # Explicit False overrides name regex ("Apple")
            {
                "id": "1",
                "name": "Apple Equipment Lease",
                "amount": 100.0,
                "category": "Other",
                "isRecurring": True,
                "recurringFrequency": "monthly",
                "isSubscription": False,
                "isEssential": True,
                "date": "2026-01-01",
                "owner": "me",
            },
            # Explicit True overrides category/essential
            {
                "id": "2",
                "name": "Deutschlandticket",
                "amount": 58.0,
                "category": "Transport",
                "isRecurring": True,
                "recurringFrequency": "monthly",
                "isSubscription": True,
                "isEssential": True,
                "date": "2026-01-01",
                "owner": "partner",
            },
            # Heuristic via non-essential monthly Entertainment (isSubscription=None)
            {
                "id": "3",
                "name": "Cinema Pass",
                "amount": 24.0,
                "category": "Entertainment",
                "isRecurring": True,
                "recurringFrequency": "monthly",
                "isSubscription": None,
                "isEssential": False,
                "date": "2026-01-01",
                "owner": "me",
            },
            # Quarterly bill
            {
                "id": "4",
                "name": "Broadcast Fee",
                "amount": 55.08,
                "category": "Utilities",
                "isRecurring": True,
                "recurringFrequency": "quarterly",
                "isSubscription": None,
                "isEssential": True,
                "date": "2026-01-01",
                "owner": "me",
            },
        ],
    )
    res = get_recurring_and_subscriptions(data)
    assert [b["id"] for b in res["bills"]] == ["1", "4"]
    assert [s["id"] for s in res["subscriptions"]] == ["2", "3"]
    assert res["bills_monthly_eur"] == 118.36  # 100 + 55.08/3 (18.36)
    assert res["bills_annualized_eur"] == 1420.32
    assert res["subscriptions_monthly_eur"] == 82.0  # 58 + 24
    assert res["subscriptions_annualized_eur"] == 984.0
    assert res["total_monthly_eur"] == 200.36

    partner_only = get_recurring_and_subscriptions(data, owner="partner")
    assert partner_only["bills"] == []
    assert [s["id"] for s in partner_only["subscriptions"]] == ["2"]
    assert partner_only["total_monthly_eur"] == 58.0


# --- 6. get_financial_overview ------------------------------------------------

def test_get_financial_overview_assets_loans_runway_and_history():
    data = _sample_data(pending_captures_count=3)
    ov = get_financial_overview(data)

    # Assets:
    # cash = 15000
    # stocks = 10*200 (2000) + 5*180 (900, fallback from 0) + 2*350 (700) = 3600
    # mutual_funds = 25000, gold = 3000, other = 2000 -> total = 48600
    assert ov["assets"] == {
        "cash": 15000.0,
        "stocks": 3600.0,
        "mutual_funds": 25000.0,
        "gold": 3000.0,
        "other": 2000.0,
        "total": 48600.0,
    }

    # Loans:
    # l1: PMT=300, 6% annual (0.5%/mo), 24 months left -> 300 * (1 - 1.005^-24)/0.005 = 6768.86
    # l2: stored balance 2000.00
    loans_by_id = {l["id"]: l for l in ov["loans"]["items"]}
    assert loans_by_id["l1"]["balance_source"] == "schedule"
    assert loans_by_id["l1"]["current_balance"] == 6768.86
    assert loans_by_id["l1"]["monthly_interest"] == 33.84
    assert loans_by_id["l1"]["installments_left"] == 24
    assert loans_by_id["l1"]["payoff_month"] == "2028-03"
    assert loans_by_id["l2"]["balance_source"] == "stored"
    assert loans_by_id["l2"]["current_balance"] == 2000.0
    assert ov["loans"]["total_balance"] == 8768.86
    assert ov["loans"]["total_monthly_payment"] == 300.0
    assert ov["loans"]["avalanche_order"] == ["Car Loan", "Family Loan"]

    # Net worth = 48600 - 8768.86 = 39831.14
    assert ov["total_liabilities"] == 8768.86
    assert ov["net_worth"] == 39831.14

    # Emergency fund: current=9000, target=12000, gap=3000, essentials=1660 -> runway = 9000/1660 = 5.42
    ef = ov["emergency_fund"]
    assert ef["target"] == 12000.0
    assert ef["current"] == 9000.0
    assert ef["gap"] == 3000.0
    assert ef["percent"] == 75.0
    assert ef["monthly_essentials"] == 1660.0
    assert ef["runway_months"] == 5.42

    # Savings goal counts only cash (15000) + mutualFunds (25000) = 40000
    assert ov["savings_goal"]["current_progress"] == 40000.0
    assert ov["savings_goal"]["gap"] == 10000.0
    assert ov["savings_goal"]["percent"] == 80.0

    # FIRE preserved
    assert ov["fire"]["targetNumber"] == 900000

    # Recent savings history: latest 6 snapshots newest first (h8 down to h3)
    assert [h["id"] for h in ov["recent_savings_history"]] == ["h8", "h7", "h6", "h5", "h4", "h3"]
    assert any("3 pending Gmail captures" in n for n in ov["notes"])


def test_financial_overview_remaining_loan_fallback_and_zero_essentials():
    data = HouseholdFinanceData(
        as_of=date(2026, 3, 20),
        finances_blob={
            "netWorthData": {"accumulatedSavings": 5000.0, "remainingLoan": 1200.0},
            "emergencyFund": {"targetAmount": 6000.0, "currentAmount": 5000.0},
        },
    )
    ov = get_financial_overview(data)
    assert ov["total_liabilities"] == 1200.0
    assert ov["net_worth"] == 3800.0
    assert ov["emergency_fund"]["runway_months"] is None
    assert any("remainingLoan" in n for n in ov["notes"])


def test_get_financial_overview_exposes_current_month_unspent_savings():
    data = _sample_data()
    data.income["entries"] = [
        {"id": "inc-1", "date": "2026-03-10", "amount": 500.0, "source": "Bank credit", "owner": "me"},
        {"id": "inc-prev", "date": "2026-02-10", "amount": 900.0, "source": "Last month", "owner": "me"},
    ]
    ov = get_financial_overview(data)
    # Total income for March = 7000 + 500 = 7500; March spend = 1847.19
    # Unspent savings = 7500 - 1847.19 = 5652.81; savings rate = 5652.81 / 7500 * 100 = 75.37%
    assert ov["income"]["extra_incoming_this_month"] == 500.0
    assert ov["current_month_unspent_savings"] == 5652.81
    assert ov["current_month_savings_rate_pct"] == 75.37


# --- 7. forecast_expenses -----------------------------------------------------

def test_forecast_expenses_three_month_baseline_decimal_precision_and_categories():
    data = HouseholdFinanceData(
        as_of=date(2026, 3, 20),
        pending_captures_count=1,
        expenses=[
            # Recurring monthly bills (active across baseline + forecast)
            {
                "id": "r-rent",
                "name": "Rent",
                "amount": 1200.00,
                "category": "Housing",
                "isRecurring": True,
                "recurringFrequency": "monthly",
                "date": "2025-11-01",
                "owner": "me",
            },
            {
                "id": "r-gym",
                "name": "Gym",
                "amount": 30.00,
                "category": "Entertainment",
                "isRecurring": True,
                "recurringFrequency": "monthly",
                "date": "2025-11-15",
                "owner": "partner",
            },
            # Recurring without valid anchor date -> monthly_amount fallback
            {
                "id": "r-util",
                "name": "Electricity",
                "amount": 60.00,
                "category": "Utilities",
                "isRecurring": True,
                "recurringFrequency": "monthly",
                "date": None,
                "owner": "me",
            },
            # Baseline month 2025-12: 150.00 (2 items)
            {
                "id": "o1",
                "name": "Groceries Dec",
                "amount": 100.10,
                "category": "Food",
                "isRecurring": False,
                "date": "2025-12-05",
                "owner": "me",
            },
            {
                "id": "o2",
                "name": "Train Dec",
                "amount": 49.90,
                "category": "Transport",
                "isRecurring": False,
                "date": "2025-12-18",
                "owner": "partner",
            },
            # Baseline month 2026-01: 300.00 (2 items)
            {
                "id": "o3",
                "name": "Groceries Jan",
                "amount": 200.00,
                "category": "Food",
                "isRecurring": False,
                "date": "2026-01-10",
                "owner": "me",
            },
            {
                "id": "o4",
                "name": "Shoes Jan",
                "amount": 100.00,
                "category": "Other",
                "isRecurring": False,
                "date": "2026-01-20",
                "owner": "me",
            },
            # Baseline month 2026-02: 450.00 (1 item)
            {
                "id": "o5",
                "name": "Groceries Feb",
                "amount": 450.00,
                "category": "Food",
                "isRecurring": False,
                "date": "2026-02-14",
                "owner": "partner",
            },
            # Partial current month 2026-03 -> must be excluded from baseline
            {
                "id": "o-curr",
                "name": "March Splurge",
                "amount": 999.99,
                "category": "Food",
                "isRecurring": False,
                "date": "2026-03-10",
                "owner": "me",
            },
        ],
    )

    res = forecast_expenses(data)
    assert res["as_of"] == "2026-03-20"
    assert res["owner"] == "all"
    assert res["lookback_months"] == 3
    assert res["months_ahead"] == 3

    assert [m["month"] for m in res["baseline_months"]] == ["2025-12", "2026-01", "2026-02"]
    assert res["baseline_months"] == [
        {"month": "2025-12", "one_off_eur": 150.0, "recurring_eur": 1290.0, "total_eur": 1440.0, "one_off_count": 2},
        {"month": "2026-01", "one_off_eur": 300.0, "recurring_eur": 1290.0, "total_eur": 1590.0, "one_off_count": 2},
        {"month": "2026-02", "one_off_eur": 450.0, "recurring_eur": 1290.0, "total_eur": 1740.0, "one_off_count": 1},
    ]

    assert res["recurring_monthly_baseline_eur"] == 1290.0
    assert res["avg_variable_monthly_eur"] == 300.0
    assert res["expected_monthly_total_eur"] == 1590.0
    assert res["low_monthly_total_eur"] == 1440.0
    assert res["high_monthly_total_eur"] == 1740.0
    assert res["active_months_count"] == 3
    assert res["empty_baseline_months"] == []
    assert res["active_only_monthly_total_eur"] is None

    assert [m["month"] for m in res["forecast_months"]] == ["2026-03", "2026-04", "2026-05"]
    for fm in res["forecast_months"]:
        assert fm["scheduled_recurring_eur"] == 1290.0
        assert fm["expected_variable_eur"] == 300.0
        assert fm["expected_total_eur"] == 1590.0
        assert fm["low_total_eur"] == 1440.0
        assert fm["high_total_eur"] == 1740.0
    assert res["horizon_total_eur"] == 4770.0

    assert [c["category"] for c in res["by_category"]] == [
        "Housing",
        "Food",
        "Utilities",
        "Other",
        "Entertainment",
        "Transport",
    ]
    by_cat = {c["category"]: c for c in res["by_category"]}
    assert by_cat["Housing"] == {
        "category": "Housing",
        "recurring_monthly_eur": 1200.0,
        "avg_variable_monthly_eur": 0.0,
        "forecast_monthly_eur": 1200.0,
        "share_pct": 75.47,
    }
    assert by_cat["Food"] == {
        "category": "Food",
        "recurring_monthly_eur": 0.0,
        "avg_variable_monthly_eur": 250.03,
        "forecast_monthly_eur": 250.03,
        "share_pct": 15.73,
    }
    assert by_cat["Other"]["avg_variable_monthly_eur"] == 33.33
    assert by_cat["Transport"]["avg_variable_monthly_eur"] == 16.63

    assert any("2025-12 to 2026-02" in n for n in res["notes"])
    assert any("1 pending Gmail capture is" in n for n in res["notes"])

    # Exact Decimal horizon sum (3 * (100/3) == 100.00, not 99.99)
    repeating = HouseholdFinanceData(
        as_of=date(2026, 3, 20),
        expenses=[
            {"id": "x1", "name": "A", "amount": 100.00, "category": "Food", "isRecurring": False, "date": "2026-01-10", "owner": "me"},
        ],
    )
    rep_res = forecast_expenses(repeating, months_ahead=3, lookback_months=3)
    assert rep_res["avg_variable_monthly_eur"] == 33.33
    assert rep_res["horizon_total_eur"] == 100.0


def test_forecast_expenses_empty_baseline_month_detection_and_caveat():
    data = HouseholdFinanceData(
        as_of=date(2026, 3, 20),
        expenses=[
            {
                "id": "r1",
                "name": "Rent",
                "amount": 1000.00,
                "category": "Housing",
                "isRecurring": True,
                "recurringFrequency": "monthly",
                "date": "2025-01-01",
                "owner": "me",
            },
            # 2025-12 has 0 one-offs; 2026-01 has 120; 2026-02 has 180
            {
                "id": "o1",
                "name": "Food Jan",
                "amount": 120.00,
                "category": "Food",
                "isRecurring": False,
                "date": "2026-01-12",
                "owner": "me",
            },
            {
                "id": "o2",
                "name": "Food Feb",
                "amount": 180.00,
                "category": "Food",
                "isRecurring": False,
                "date": "2026-02-12",
                "owner": "me",
            },
        ],
    )
    res = forecast_expenses(data)
    assert res["active_months_count"] == 2
    assert res["empty_baseline_months"] == ["2025-12"]
    assert res["avg_variable_monthly_eur"] == 100.0
    assert res["expected_monthly_total_eur"] == 1100.0
    assert res["low_monthly_total_eur"] == 1000.0
    assert res["high_monthly_total_eur"] == 1180.0
    assert res["active_only_monthly_total_eur"] == 1150.0
    assert any(
        "Baseline month(s) 2025-12 had 0 one-off expenses logged" in n
        and "€150.00/mo (€1150.00/mo with recurring)" in n
        for n in res["notes"]
    )


def test_forecast_expenses_irregular_recurring_bill_spikes_forecast_month():
    data = HouseholdFinanceData(
        as_of=date(2026, 3, 20),
        expenses=[
            {
                "id": "r-rent",
                "name": "Rent",
                "amount": 1000.00,
                "category": "Housing",
                "isRecurring": True,
                "recurringFrequency": "monthly",
                "date": "2025-01-01",
                "owner": "me",
            },
            # Yearly bill due in April (monthly equivalent = 50.00)
            {
                "id": "r-ins",
                "name": "Car Insurance",
                "amount": 600.00,
                "category": "Transport",
                "isRecurring": True,
                "recurringFrequency": "yearly",
                "date": "2025-04-15",
                "owner": "me",
            },
            # Quarterly bill due in Feb and May (monthly equivalent = 20.00)
            {
                "id": "r-q",
                "name": "Broadcast Fee",
                "amount": 60.00,
                "category": "Utilities",
                "isRecurring": True,
                "recurringFrequency": "quarterly",
                "date": "2025-11-10",
                "owner": "me",
            },
            {"id": "o1", "name": "Dec", "amount": 300.0, "category": "Food", "isRecurring": False, "date": "2025-12-10", "owner": "me"},
            {"id": "o2", "name": "Jan", "amount": 300.0, "category": "Food", "isRecurring": False, "date": "2026-01-10", "owner": "me"},
            {"id": "o3", "name": "Feb", "amount": 300.0, "category": "Food", "isRecurring": False, "date": "2026-02-10", "owner": "me"},
        ],
    )
    res = forecast_expenses(data, months_ahead=3, lookback_months=3)
    assert res["recurring_monthly_baseline_eur"] == 1070.0
    assert res["expected_monthly_total_eur"] == 1370.0

    by_month = {m["month"]: m for m in res["forecast_months"]}
    assert by_month["2026-03"]["scheduled_recurring_eur"] == 1000.0
    assert by_month["2026-03"]["expected_total_eur"] == 1300.0
    assert by_month["2026-04"]["scheduled_recurring_eur"] == 1600.0
    assert by_month["2026-04"]["expected_total_eur"] == 1900.0
    assert by_month["2026-05"]["scheduled_recurring_eur"] == 1060.0
    assert by_month["2026-05"]["expected_total_eur"] == 1360.0
    assert res["horizon_total_eur"] == 4560.0


def test_forecast_expenses_owner_filtering_and_partner_note():
    data = HouseholdFinanceData(
        as_of=date(2026, 3, 20),
        expenses=[
            {"id": "r1", "name": "Rent", "amount": 1000.0, "category": "Housing", "isRecurring": True, "recurringFrequency": "monthly", "date": "2025-01-01", "owner": "me"},
            {"id": "r2", "name": "Streaming", "amount": 20.0, "category": "Entertainment", "isRecurring": True, "recurringFrequency": "monthly", "date": "2025-01-01", "owner": "partner"},
            {"id": "o1", "name": "Me Food", "amount": 300.0, "category": "Food", "isRecurring": False, "date": "2026-01-05", "owner": "me"},
            {"id": "o2", "name": "Partner Food", "amount": 90.0, "category": "Food", "isRecurring": False, "date": "2026-02-05", "owner": "partner"},
        ],
    )
    me_res = forecast_expenses(data, owner="me")
    assert me_res["owner"] == "me"
    assert me_res["recurring_monthly_baseline_eur"] == 1000.0
    assert me_res["avg_variable_monthly_eur"] == 100.0
    assert me_res["expected_monthly_total_eur"] == 1100.0

    partner_res = forecast_expenses(data, owner="partner")
    assert partner_res["owner"] == "partner"
    assert partner_res["recurring_monthly_baseline_eur"] == 20.0
    assert partner_res["avg_variable_monthly_eur"] == 30.0
    assert partner_res["expected_monthly_total_eur"] == 50.0
    assert not any("No partner expenses" in n for n in partner_res["notes"])

    no_partner = HouseholdFinanceData(
        as_of=date(2026, 3, 20),
        expenses=[
            {"id": "o1", "name": "Me Only", "amount": 60.0, "category": "Food", "isRecurring": False, "date": "2026-01-05", "owner": "me"},
        ],
    )
    empty_partner = forecast_expenses(no_partner, owner="partner")
    assert empty_partner["expected_monthly_total_eur"] == 0.0
    assert any("No partner expenses are logged yet." in n for n in empty_partner["notes"])


@pytest.mark.parametrize("bad_val", [0, -1, 13, True, False, 3.5, "3"])
def test_forecast_expenses_invalid_month_counts_raise_value_error(bad_val):
    data = _sample_data()
    with pytest.raises(ValueError, match="months_ahead"):
        forecast_expenses(data, months_ahead=bad_val)
    with pytest.raises(ValueError, match="lookback_months"):
        forecast_expenses(data, lookback_months=bad_val)


def test_include_recurring_false_excludes_recurring_and_explicit_subscriptions():
    data = HouseholdFinanceData(
        as_of=date(2026, 3, 20),
        expenses=[
            {
                "id": "r1",
                "name": "Rent",
                "amount": 1400.0,
                "category": "Housing",
                "isRecurring": True,
                "recurringFrequency": "monthly",
                "isSubscription": False,
                "date": "2026-01-01",
                "owner": "me",
            },
            {
                "id": "r2",
                "name": "Spotify",
                "amount": 10.99,
                "category": "Entertainment",
                "isRecurring": True,
                "recurringFrequency": "monthly",
                "isSubscription": True,
                "date": "2026-01-05",
                "owner": "me",
            },
            {
                "id": "s1",
                "name": "Annual Gym Pass",
                "amount": 240.0,
                "category": "Other",
                "isRecurring": False,
                "isSubscription": True,
                "date": "2026-03-10",
                "owner": "me",
            },
            {
                "id": "o1",
                "name": "Apple Store Cable",
                "amount": 29.0,
                "category": "Other",
                "isRecurring": False,
                "isSubscription": None,
                "date": "2026-03-12",
                "owner": "me",
            },
        ],
    )

    spend = query_spending(data, last_days=30, include_recurring=False)
    assert spend["total_eur"] == 29.0
    assert spend["count"] == 1
    assert [e["id"] for e in spend["top_expenses"]] == ["o1"]
    assert any("Recurring expenses and subscriptions are excluded" in n for n in spend["notes"])

    cmp_res = compare_owners(data, last_days=30, include_recurring=False)
    assert cmp_res["combined"]["total_eur"] == 29.0
    assert cmp_res["combined"]["count"] == 1

    search_excluded = search_expenses(data, query="", include_recurring=False)
    assert search_excluded["count"] == 1
    assert [m["id"] for m in search_excluded["matches"]] == ["o1"]
    assert search_excluded["include_recurring"] is False
    assert any("Recurring expenses and subscriptions are excluded" in n for n in search_excluded["notes"])

    search_all = search_expenses(data, query="", include_recurring=True)
    assert search_all["count"] == 4
