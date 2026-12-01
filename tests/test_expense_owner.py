"""Backend `owner` ('me' | 'partner') contract tests.

Covers Pydantic validation on ExpenseCreate/ExpenseUpdate, persistence through
POST /api/expenses/ and PUT /api/expenses/{id}, and emission plus pre-migration
fallback on GET /v1/integrations/expenses.
"""
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import pytest
from fastapi.testclient import TestClient
from pydantic import ValidationError

import api.dependencies as deps
import api.routers.expenses as expenses_router
import api.routers.integrations as integrations_router
from api.main import app
from api.models import ExpenseCreate, ExpenseUpdate

client = TestClient(app)


# --- Pydantic validation ------------------------------------------------------

def test_expense_create_owner_validation():
    default_exp = ExpenseCreate(name="Coffee", amount=3.5)
    assert default_exp.owner == "me"

    me_exp = ExpenseCreate(name="Lunch", amount=12.0, owner="me")
    assert me_exp.owner == "me"

    partner_exp = ExpenseCreate(name="Groceries", amount=45.0, owner="partner")
    assert partner_exp.owner == "partner"

    with pytest.raises(ValidationError):
        ExpenseCreate(name="Bad", amount=10.0, owner="guest")  # type: ignore[arg-type]

    with pytest.raises(ValidationError):
        ExpenseCreate(name="Empty", amount=10.0, owner="")  # type: ignore[arg-type]


def test_expense_update_owner_validation():
    empty_update = ExpenseUpdate()
    assert empty_update.owner is None

    assert ExpenseUpdate(owner="me").owner == "me"
    assert ExpenseUpdate(owner="partner").owner == "partner"

    with pytest.raises(ValidationError):
        ExpenseUpdate(owner="both")  # type: ignore[arg-type]


# --- POST /api/expenses/ & PUT /api/expenses/{id} -----------------------------

class _ExpenseFakeQuery:
    def __init__(self, writes):
        self._writes = writes
        self._op = None
        self._payload = None

    def select(self, *_a, **_k): return self
    def eq(self, *_a, **_k): return self
    def limit(self, *_a, **_k): return self

    def insert(self, data):
        self._op, self._payload = "insert", data
        return self

    def update(self, data):
        self._op, self._payload = "update", data
        return self

    def execute(self):
        self._writes.append((self._op, self._payload))
        row = {
            "id": "exp-1",
            "user_key": "user-1",
            "name": "Groceries",
            "amount": 42.0,
            "category": "Food",
            "created_at": "2026-12-01T10:00:00+00:00",
            **self._payload,
        }
        return type("Resp", (), {"data": [row]})()


class _ExpenseFakeSupabase:
    def __init__(self):
        self.writes = []

    def table(self, _name):
        return _ExpenseFakeQuery(self.writes)


@pytest.fixture
def expense_fake(monkeypatch):
    fake = _ExpenseFakeSupabase()
    monkeypatch.setattr(expenses_router, "get_supabase_client", lambda: fake)
    app.dependency_overrides[deps.get_current_user_id] = lambda: "user-1"
    yield fake
    app.dependency_overrides.clear()


def test_post_expense_preserves_partner_owner(expense_fake):
    resp = client.post(
        "/api/expenses/",
        json={"name": "REWE", "amount": 54.2, "category": "Food", "owner": "partner"},
    )
    assert resp.status_code == 201, resp.text
    assert expense_fake.writes[-1][1]["owner"] == "partner"
    assert resp.json()["owner"] == "partner"


def test_post_expense_defaults_owner_to_me(expense_fake):
    resp = client.post(
        "/api/expenses/",
        json={"name": "Bakery", "amount": 4.5, "category": "Food"},
    )
    assert resp.status_code == 201, resp.text
    assert resp.json()["owner"] == "me"


def test_post_expense_rejects_invalid_owner(expense_fake):
    resp = client.post(
        "/api/expenses/",
        json={"name": "Bad", "amount": 10.0, "owner": "stranger"},
    )
    assert resp.status_code == 422


def test_put_expense_preserves_owner_update(expense_fake):
    resp = client.put("/api/expenses/exp-1", json={"owner": "partner"})
    assert resp.status_code == 200, resp.text
    assert expense_fake.writes[-1][1] == {"owner": "partner"}
    assert resp.json()["owner"] == "partner"


def test_put_expense_rejects_invalid_owner(expense_fake):
    resp = client.put("/api/expenses/exp-1", json={"owner": "unknown"})
    assert resp.status_code == 422


# --- GET /v1/integrations/expenses --------------------------------------------

class _IntegrationFakeQuery:
    def __init__(self, rows, selects, fail_on_owner=False):
        self._rows = rows
        self._selects = selects
        self._fail_on_owner = fail_on_owner
        self._cols = None

    def select(self, columns, *_a, **_k):
        self._selects.append(columns)
        self._cols = [c.strip() for c in columns.split(",")]
        return self

    def eq(self, *_a, **_k): return self
    def gt(self, *_a, **_k): return self
    def or_(self, *_a, **_k): return self
    def order(self, *_a, **_k): return self
    def limit(self, *_a, **_k): return self

    def execute(self):
        if self._fail_on_owner and self._cols and "owner" in self._cols:
            raise RuntimeError('column user_expenses.owner does not exist')
        projected = [
            {k: v for k, v in r.items() if self._cols is None or k in self._cols}
            for r in self._rows
        ]
        return type("Resp", (), {"data": projected})()


class _IntegrationFakeSupabase:
    def __init__(self, rows, fail_on_owner=False):
        self.rows = rows
        self.selects = []
        self.fail_on_owner = fail_on_owner

    def table(self, _name):
        return _IntegrationFakeQuery(self.rows, self.selects, self.fail_on_owner)


def _install_integration_fake(monkeypatch, rows, *, fail_on_owner=False):
    fake = _IntegrationFakeSupabase(rows, fail_on_owner=fail_on_owner)
    monkeypatch.setattr(integrations_router, "get_service_supabase_client", lambda: fake)
    app.dependency_overrides[deps.get_integration_user_key] = lambda: "user-123"
    return fake


def teardown_function():
    app.dependency_overrides.clear()


def test_integrations_expenses_emits_owner_and_defaults_to_me(monkeypatch):
    rows = [
        {
            "id": "e1", "name": "REWE", "amount": "32.00", "category": "Food",
            "vendor": "REWE", "is_recurring": False, "recurring_frequency": None,
            "is_subscription": None, "is_essential": True, "owner": "partner",
            "date": "2026-12-01", "created_at": "2026-12-01T09:00:00+00:00",
            "updated_at": "2026-12-01T09:00:00+00:00", "deleted": False,
        },
        {
            "id": "e2", "name": "Legacy row", "amount": "15.00", "category": "Other",
            "vendor": None, "is_recurring": False, "recurring_frequency": None,
            "is_subscription": None, "is_essential": False,
            "date": "2026-12-01", "created_at": "2026-12-01T10:00:00+00:00",
            "updated_at": "2026-12-01T10:00:00+00:00", "deleted": False,
        },
        {
            "id": "e3", "name": "Deleted", "amount": "5.00", "category": "Other",
            "owner": "partner", "updated_at": "2026-12-01T11:00:00+00:00", "deleted": True,
        },
    ]
    _install_integration_fake(monkeypatch, rows)

    resp = client.get("/v1/integrations/expenses")
    assert resp.status_code == 200, resp.text
    by_id = {item["id"]: item for item in resp.json()["data"]}
    assert by_id["e1"]["owner"] == "partner"
    assert by_id["e2"]["owner"] == "me"
    assert by_id["e3"] == {"id": "e3", "deleted": True, "updated_at": "2026-12-01T11:00:00+00:00"}


def test_integrations_expenses_falls_back_when_owner_column_missing(monkeypatch):
    rows = [
        {
            "id": "e1", "name": "Pre-migration", "amount": "19.99", "category": "Food",
            "vendor": None, "is_recurring": False, "recurring_frequency": None,
            "is_subscription": None, "is_essential": False,
            "date": "2026-11-30", "created_at": "2026-11-30T10:00:00+00:00",
            "updated_at": "2026-11-30T10:00:00+00:00", "deleted": False,
        },
    ]
    fake = _install_integration_fake(monkeypatch, rows, fail_on_owner=True)

    resp = client.get("/v1/integrations/expenses")
    assert resp.status_code == 200, resp.text
    assert len(fake.selects) == 2
    assert "owner" in fake.selects[0]
    assert "owner" not in fake.selects[1]
    assert resp.json()["data"][0]["owner"] == "me"
    assert resp.json()["data"][0]["date"] == "2026-11-30"
