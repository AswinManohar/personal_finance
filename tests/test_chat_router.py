"""Tests for the Personal Finance Chat router (/api/chat/*) and Supabase loader."""
from __future__ import annotations

import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from pydantic_ai.models.function import AgentInfo, FunctionModel
from pydantic_ai.models.test import TestModel

import api.routers.chat as chat_router
from api.chat.agent import finance_chat_agent
from api.dependencies import get_current_user_id


class FakeQuery:
    def __init__(self, table_name: str, store: dict):
        self._table_name = table_name
        self._store = store
        self._filters: list[tuple[str, object]] = []
        self._order_col: str | None = None
        self._order_desc: bool = False
        self._limit: int | None = None
        self._select_cols: str = "*"

    def select(self, columns: str, *_a, **_k):
        self._select_cols = columns
        if self._table_name in self._store.get("_missing_tables", set()):
            raise Exception(f"relation public.{self._table_name} does not exist")
        missing_cols = self._store.get("_missing_columns", {}).get(self._table_name, set())
        for col in missing_cols:
            if col in columns:
                raise Exception(f"column {self._table_name}.{col} does not exist")
        return self

    def eq(self, key: str, value):
        self._filters.append((key, value))
        return self

    def order(self, col: str, *, desc: bool = False):
        self._order_col = col
        self._order_desc = desc
        return self

    def limit(self, n: int):
        self._limit = n
        return self

    def execute(self):
        rows = list(self._store.get(self._table_name, []))
        matched = [
            dict(r)
            for r in rows
            if all(r.get(k) == v for k, v in self._filters)
        ]
        if self._order_col:
            matched.sort(key=lambda r: str(r.get(self._order_col) or ""), reverse=self._order_desc)
        if self._limit is not None:
            matched = matched[: self._limit]
        return type("Resp", (), {"data": matched})()


class FakeSupabase:
    def __init__(self, store: dict):
        self._store = store

    def table(self, name: str):
        return FakeQuery(name, self._store)


def _build_app() -> FastAPI:
    app = FastAPI()
    app.include_router(chat_router.router, prefix="/api")
    return app


@pytest.fixture
def store() -> dict:
    from api.chat.analytics import today_berlin

    today = today_berlin().isoformat()
    return {
        "user_expenses": [
            {
                "id": "e1",
                "user_key": "user-1",
                "name": "REWE Groceries",
                "vendor": "REWE",
                "amount": 64.50,
                "category": "Food",
                "is_recurring": False,
                "recurring_frequency": None,
                "is_subscription": None,
                "is_essential": True,
                "owner": "me",
                "date": today,
                "deleted": False,
            },
            {
                "id": "e2",
                "user_key": "user-1",
                "name": "DM Drogerie",
                "vendor": "DM",
                "amount": 35.50,
                "category": "Other",
                "is_recurring": False,
                "recurring_frequency": None,
                "is_subscription": None,
                "is_essential": False,
                "owner": "partner",
                "date": today,
                "deleted": False,
            },
            {
                "id": "e-deleted",
                "user_key": "user-1",
                "name": "Deleted item",
                "amount": 999.0,
                "category": "Other",
                "is_recurring": False,
                "owner": "me",
                "date": today,
                "deleted": True,
            },
            {
                "id": "e-other-user",
                "user_key": "user-2",
                "name": "Secret",
                "amount": 500.0,
                "category": "Food",
                "is_recurring": False,
                "owner": "partner",
                "date": today,
                "deleted": False,
            },
        ],
        "user_finances": [
            {
                "user_key": "user-1",
                "data": {
                    "netWorthData": {"accumulatedSavings": 10000.0},
                    "emergencyFund": {"targetAmount": 12000.0, "currentAmount": 10000.0},
                    "loans": [],
                    "stocks": [],
                    "portfolio": [],
                },
            }
        ],
        "user_income": [
            {"user_key": "user-1", "salary_me": 4000.0, "salary_partner": 2500.0},
        ],
        "user_savings_history": [
            {"id": "h1", "user_key": "user-1", "created_at": "2026-03-01T00:00:00Z", "net_worth": 10000.0},
        ],
        "gmail_pending_captures": [
            {"id": "p1", "user_key": "user-1", "status": "pending"},
            {"id": "p2", "user_key": "user-1", "status": "confirmed"},
        ],
        "gmail_connections": [
            {"user_key": "user-1", "owner": "me"},
            {"user_key": "user-1", "owner": "partner"},
        ],
    }


@pytest.fixture
def app_and_client(monkeypatch, store):
    app = _build_app()
    app.dependency_overrides[get_current_user_id] = lambda: "user-1"
    fake = FakeSupabase(store)
    monkeypatch.setattr(chat_router, "get_supabase_client", lambda: fake)
    yield app, TestClient(app)
    app.dependency_overrides.clear()


# --- GET /api/chat/status -----------------------------------------------------

def test_chat_status_counts_and_config(monkeypatch, app_and_client):
    _app, client = app_and_client
    monkeypatch.setenv("OPENAI_API_KEY", "sk-test-key")
    monkeypatch.setenv("OPENAI_MODEL", "gpt-5.1")

    resp = client.get("/api/chat/status")
    assert resp.status_code == 200
    assert resp.json() == {
        "configured": True,
        "model": "gpt-5.1",
        "expense_count": 2,
        "me_expense_count": 1,
        "partner_expense_count": 1,
        "pending_captures_count": 1,
        "connected_owners": ["me", "partner"],
    }


def test_chat_status_pre_migration_fallbacks(monkeypatch, store, app_and_client):
    _app, client = app_and_client
    monkeypatch.delenv("OPENAI_API_KEY", raising=False)
    store["_missing_columns"] = {"user_expenses": {"owner", "is_subscription"}}
    store["_missing_tables"] = {"gmail_pending_captures", "gmail_connections"}
    for row in store["user_expenses"]:
        row.pop("owner", None)
        row.pop("is_subscription", None)

    resp = client.get("/api/chat/status")
    assert resp.status_code == 200
    body = resp.json()
    assert body["configured"] is False
    assert body["expense_count"] == 2
    assert body["me_expense_count"] == 2
    assert body["partner_expense_count"] == 0
    assert body["pending_captures_count"] == 0
    assert body["connected_owners"] == []


# --- POST /api/chat/ask -------------------------------------------------------

def test_chat_ask_invokes_tools_with_test_model(app_and_client):
    import json

    _app, client = app_and_client
    model = TestModel(call_tools=["compare_owners", "get_financial_overview"])

    with finance_chat_agent.override(model=model):
        resp = client.post(
            "/api/chat/ask",
            json={"message": "Compare my spending vs my wife's and summarize our net worth"},
        )

    assert resp.status_code == 200
    body = resp.json()
    assert body["tools_used"] == ["compare_owners", "get_financial_overview"]
    assert body["pending_captures_count"] == 1
    assert len(body["data_as_of"]) == 10
    parsed = json.loads(body["reply"])
    # Deleted expense (999.0) and other user's expense (500.0) are excluded
    assert parsed["compare_owners"]["me"]["total_eur"] == 64.5
    assert parsed["compare_owners"]["partner"]["total_eur"] == 35.5
    assert parsed["compare_owners"]["combined"]["total_eur"] == 100.0
    assert parsed["get_financial_overview"]["net_worth"] == 10000.0


def test_chat_ask_all_seven_tools_run_cleanly(app_and_client):
    _app, client = app_and_client
    with finance_chat_agent.override(model=TestModel()):
        resp = client.post("/api/chat/ask", json={"message": "Give me a full household report"})

    assert resp.status_code == 200
    assert set(resp.json()["tools_used"]) == {
        "query_spending",
        "search_expenses",
        "compare_owners",
        "get_monthly_budget",
        "get_recurring_and_subscriptions",
        "get_financial_overview",
        "forecast_expenses",
    }


def test_chat_ask_invokes_forecast_expenses_with_test_model(store, app_and_client):
    import json
    from datetime import date
    from api.chat.analytics import _add_months_clamped, today_berlin

    _app, client = app_and_client
    today = today_berlin()
    prev_month = _add_months_clamped(date(today.year, today.month, 1), -1)
    prev_anchor = _add_months_clamped(date(today.year, today.month, 1), -4)
    store["user_expenses"].extend(
        [
            {
                "id": "e-hist-1",
                "user_key": "user-1",
                "name": "Historic Groceries",
                "vendor": "REWE",
                "amount": 300.0,
                "category": "Food",
                "is_recurring": False,
                "recurring_frequency": None,
                "is_subscription": None,
                "is_essential": True,
                "owner": "me",
                "date": prev_month.replace(day=10).isoformat(),
                "deleted": False,
            },
            {
                "id": "r-rent",
                "user_key": "user-1",
                "name": "Rent",
                "vendor": "Vonovia",
                "amount": 1000.0,
                "category": "Housing",
                "is_recurring": True,
                "recurring_frequency": "monthly",
                "is_subscription": False,
                "is_essential": True,
                "owner": "me",
                "date": prev_anchor.replace(day=1).isoformat(),
                "deleted": False,
            },
        ]
    )

    model = TestModel(call_tools=["forecast_expenses"])

    with finance_chat_agent.override(model=model):
        resp = client.post(
            "/api/chat/ask",
            json={"message": "Forecast our expenses for the next 3 months"},
        )

    assert resp.status_code == 200
    body = resp.json()
    assert body["tools_used"] == ["forecast_expenses"]
    parsed = json.loads(body["reply"])
    fc = parsed["forecast_expenses"]
    assert fc["owner"] == "all"
    assert fc["lookback_months"] == 3
    assert fc["months_ahead"] == 3
    assert len(fc["baseline_months"]) == 3
    assert len(fc["forecast_months"]) == 3
    assert fc["recurring_monthly_baseline_eur"] == 1000.0
    assert fc["avg_variable_monthly_eur"] == 100.0
    assert fc["expected_monthly_total_eur"] == 1100.0
    assert fc["horizon_total_eur"] == 3300.0
    assert fc["active_months_count"] == 1
    assert fc["active_only_monthly_total_eur"] == 1300.0
    assert [c["category"] for c in fc["by_category"]] == ["Housing", "Food"]


def test_chat_ask_passes_history_to_model(app_and_client):
    _app, client = app_and_client
    seen_contents: list[str] = []

    def inspect_messages(messages, info: AgentInfo):
        for msg in messages:
            for part in msg.parts:
                content = getattr(part, "content", None)
                if isinstance(content, str):
                    seen_contents.append(content)
        from pydantic_ai.messages import ModelResponse, TextPart
        return ModelResponse(parts=[TextPart(content="Checked your history.")])

    with finance_chat_agent.override(model=FunctionModel(inspect_messages)):
        resp = client.post(
            "/api/chat/ask",
            json={
                "message": "What about last month?",
                "history": [
                    {"role": "user", "content": "How much did we spend on Food?"},
                    {"role": "assistant", "content": "You spent €64.50 on Food."},
                ],
            },
        )

    assert resp.status_code == 200
    assert resp.json()["reply"] == "Checked your history."
    assert "How much did we spend on Food?" in seen_contents
    assert "You spent €64.50 on Food." in seen_contents
    assert "What about last month?" in seen_contents


def test_chat_ask_503_when_openai_key_missing(monkeypatch, app_and_client):
    _app, client = app_and_client
    monkeypatch.delenv("OPENAI_API_KEY", raising=False)

    resp = client.post("/api/chat/ask", json={"message": "How much did we spend?"})
    assert resp.status_code == 503
    assert resp.json()["detail"]["code"] == "LLM_UNAVAILABLE"


def test_chat_ask_503_when_model_errors(app_and_client):
    _app, client = app_and_client

    def boom(messages, info: AgentInfo):
        raise RuntimeError("upstream timeout")

    with finance_chat_agent.override(model=FunctionModel(boom)):
        resp = client.post("/api/chat/ask", json={"message": "How much did we spend?"})

    assert resp.status_code == 503
    assert resp.json()["detail"]["code"] == "LLM_UNAVAILABLE"
    assert "upstream timeout" in resp.json()["detail"]["message"]


def test_chat_ask_validation_rejects_empty_and_oversized_inputs(app_and_client):
    _app, client = app_and_client
    with finance_chat_agent.override(model=TestModel()):
        assert client.post("/api/chat/ask", json={"message": ""}).status_code == 422
        assert client.post("/api/chat/ask", json={"message": "   "}).status_code == 422
        assert client.post("/api/chat/ask", json={"message": "x" * 2001}).status_code == 422
        too_many_turns = [{"role": "user", "content": "hi"} for _ in range(21)]
        assert client.post("/api/chat/ask", json={"message": "hi", "history": too_many_turns}).status_code == 422


def test_chat_endpoints_require_authentication(app_and_client):
    app, client = app_and_client
    app.dependency_overrides.clear()

    assert client.get("/api/chat/status").status_code == 401
    assert client.post("/api/chat/ask", json={"message": "hello"}).status_code == 401


def test_chat_ask_injects_as_of_date_in_instructions_before_first_tool_call(app_and_client):
    from api.chat.analytics import today_berlin
    from pydantic_ai.messages import ModelResponse, TextPart

    _app, client = app_and_client
    captured_instructions: list[str] = []

    def inspect_instructions(messages, info: AgentInfo):
        captured_instructions.append(info.instructions or "")
        return ModelResponse(parts=[TextPart(content="Noted today's date.")])

    with finance_chat_agent.override(model=FunctionModel(inspect_instructions)):
        resp = client.post(
            "/api/chat/ask",
            json={"message": "Compare my spending vs my wife's spending in the last 90 days"},
        )

    assert resp.status_code == 200
    expected_date = today_berlin().isoformat()
    assert resp.json()["data_as_of"] == expected_date
    assert len(captured_instructions) == 1
    assert expected_date in captured_instructions[0]
    assert "last_days" in captured_instructions[0]


def test_chat_ask_compare_owners_invalid_last_days_returns_error_dict(app_and_client):
    from pydantic_ai.messages import ModelResponse, TextPart, ToolCallPart, ToolReturnPart

    _app, client = app_and_client
    tool_returns: list[object] = []

    def call_with_zero_last_days(messages, info: AgentInfo):
        for msg in messages:
            for part in msg.parts:
                if isinstance(part, ToolReturnPart) and part.tool_name == "compare_owners":
                    tool_returns.append(part.content)
        if not tool_returns:
            return ModelResponse(
                parts=[ToolCallPart(tool_name="compare_owners", args={"last_days": 0})]
            )
        return ModelResponse(parts=[TextPart(content="Handled invalid last_days cleanly.")])

    with finance_chat_agent.override(model=FunctionModel(call_with_zero_last_days)):
        resp = client.post(
            "/api/chat/ask",
            json={"message": "Compare spending for last 0 days"},
        )

    assert resp.status_code == 200
    assert resp.json()["reply"] == "Handled invalid last_days cleanly."
    assert len(tool_returns) == 1
    assert isinstance(tool_returns[0], dict)
    assert "error" in tool_returns[0]
    assert "last_days" in tool_returns[0]["error"]


def test_chat_ask_huge_last_days_returns_clean_error_not_503(app_and_client):
    from pydantic_ai.messages import ModelResponse, TextPart, ToolCallPart, ToolReturnPart

    _app, client = app_and_client
    tool_returns: list[object] = []

    def call_with_huge_last_days(messages, info: AgentInfo):
        for msg in messages:
            for part in msg.parts:
                if isinstance(part, ToolReturnPart) and part.tool_name == "query_spending":
                    tool_returns.append(part.content)
        if not tool_returns:
            return ModelResponse(
                parts=[ToolCallPart(tool_name="query_spending", args={"last_days": 10**9})]
            )
        return ModelResponse(parts=[TextPart(content="Handled huge last_days cleanly.")])

    with finance_chat_agent.override(model=FunctionModel(call_with_huge_last_days)):
        resp = client.post(
            "/api/chat/ask",
            json={"message": "Spending over the last billion days"},
        )

    assert resp.status_code == 200
    assert resp.json()["reply"] == "Handled huge last_days cleanly."
    assert len(tool_returns) == 1
    assert isinstance(tool_returns[0], dict)
    assert "error" in tool_returns[0]
    assert "last_days" in tool_returns[0]["error"]


def test_chat_ask_instructions_exclude_recurring_and_subscriptions_for_overspending(app_and_client):
    from pydantic_ai.messages import ModelResponse, TextPart

    _app, client = app_and_client
    captured_instructions: list[str] = []

    def inspect_instructions(messages, info: AgentInfo):
        captured_instructions.append(info.instructions or "")
        return ModelResponse(parts=[TextPart(content="Checked overspending rules.")])

    with finance_chat_agent.override(model=FunctionModel(inspect_instructions)):
        resp = client.post(
            "/api/chat/ask",
            json={"message": "Where are we overspending?"},
        )

    assert resp.status_code == 200
    assert len(captured_instructions) == 1
    assert "overspending" in captured_instructions[0].lower()
    assert "include_recurring=False" in captured_instructions[0]


def test_load_income_preserves_entries_even_when_user_income_rows_exist(store):
    from api.chat.loader import _load_income

    blob = {
        "income": {
            "salaryMe": 1000.0,
            "salaryPartner": 500.0,
            "entries": [
                {"id": "inc-1", "date": "2026-03-08", "amount": 450.0, "source": "Refund", "owner": "me"},
                {"id": "inc-2", "date": "2026-03-14", "amount": 200.0, "source": "Bonus", "owner": "partner"},
                # Invalid entries should be dropped
                {"id": "bad-amt", "date": "2026-03-15", "amount": 0, "source": "Zero"},
                {"id": "neg-amt", "date": "2026-03-15", "amount": -10, "source": "Negative"},
                {"id": "no-date", "amount": 100.0, "source": "Missing date"},
                "not-a-dict",
            ],
        }
    }
    fake = FakeSupabase(store)

    income = _load_income(fake, "user-1", blob)
    # Salaries come from user_income table (4000 / 2500), while entries come from blob
    assert income["salaryMe"] == 4000.0
    assert income["salaryPartner"] == 2500.0
    assert income["entries"] == [
        {"id": "inc-1", "date": "2026-03-08", "amount": 450.0, "source": "Refund", "owner": "me"},
        {"id": "inc-2", "date": "2026-03-14", "amount": 200.0, "source": "Bonus", "owner": "partner"},
    ]

    # Without entries, shape stays identical (no "entries" key)
    plain_income = _load_income(fake, "user-1", {})
    assert plain_income == {"salaryMe": 4000.0, "salaryPartner": 2500.0}
