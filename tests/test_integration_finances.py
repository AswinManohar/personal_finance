"""Tests for the read_write Life OS/Hermes finances integration endpoints.

Uses a stateful in-memory fake Supabase client (keyed by user_key for
`user_finances`, fixed rows for `integration_tokens` / `user_income`) so
multi-user isolation, insert-vs-update semantics, and the real auth
dependencies (get_integration_user_key / get_integration_writer_key) are all
exercised for real rather than bypassed with dependency_overrides.
"""
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import pytest
from fastapi.testclient import TestClient

import api.dependencies as deps
import api.routers.integration_finances as integration_finances
from api.main import app


# --- Stateful fake Supabase ----------------------------------------------------

class FakeQuery:
    def __init__(self, table_name, store):
        self._table_name = table_name
        self._store = store  # dict: table_name -> list[dict] (live reference)
        self._filters = []
        self._limit = None
        self._select_cols = None
        self._insert = None
        self._update = None

    def select(self, columns, *_a, **_k):
        self._select_cols = columns
        # Simulate the "scope column absent" case: any select mentioning
        # "scope" on integration_tokens raises, forcing the code's fallback.
        if self._table_name == "integration_tokens" and self._store.get("_no_scope_column") and "scope" in columns:
            raise Exception("column integration_tokens.scope does not exist")
        return self

    def eq(self, key, value):
        self._filters.append((key, value))
        return self

    def limit(self, n):
        self._limit = n
        return self

    def insert(self, data):
        self._insert = data if isinstance(data, list) else [data]
        return self

    def update(self, data):
        self._update = dict(data)
        return self

    def _rows(self):
        return self._store.setdefault(self._table_name, [])

    def _matches(self, row):
        for key, value in self._filters:
            if row.get(key) != value:
                return False
        return True

    def execute(self):
        if self._insert is not None:
            inserted = []
            for record in self._insert:
                row = dict(record)
                self._rows().append(row)
                inserted.append(dict(row))
            return type("Resp", (), {"data": inserted})()

        rows = self._rows()
        matched = [r for r in rows if self._matches(r)]

        if self._update is not None:
            for r in matched:
                r.update(self._update)
            return type("Resp", (), {"data": [dict(r) for r in matched]})()

        if self._limit is not None:
            matched = matched[: self._limit]
        return type("Resp", (), {"data": [dict(r) for r in matched]})()


class FakeSupabase:
    def __init__(self, store):
        self._store = store

    def table(self, name):
        return FakeQuery(name, self._store)


@pytest.fixture
def store():
    return {
        "user_finances": [],
        "integration_tokens": [],
        "user_income": [],
    }


@pytest.fixture
def fake(store):
    return FakeSupabase(store)


@pytest.fixture
def client(monkeypatch, fake):
    monkeypatch.setattr(integration_finances, "get_service_supabase_client", lambda: fake)
    monkeypatch.setattr(deps, "get_service_supabase_client", lambda: fake)
    return TestClient(app)


def teardown_function():
    app.dependency_overrides.clear()


RW_TOKEN = "rw-token-abc"
RO_TOKEN = "ro-token-xyz"
NO_SCOPE_TOKEN = "no-scope-token"
OTHER_USER_TOKEN = "other-user-token"


def _seed_tokens(store, no_scope_col=False):
    if no_scope_col:
        store["_no_scope_column"] = True
    store["integration_tokens"] += [
        {"user_key": "user-a", "scope": "read_write", "token_hash": deps.hash_integration_token(RW_TOKEN)},
        {"user_key": "user-a", "scope": "read", "token_hash": deps.hash_integration_token(RO_TOKEN)},
        {"user_key": "user-a", "scope": "read", "token_hash": deps.hash_integration_token(NO_SCOPE_TOKEN)},
        {"user_key": "user-b", "scope": "read_write", "token_hash": deps.hash_integration_token(OTHER_USER_TOKEN)},
    ]


def _auth(token):
    return {"Authorization": f"Bearer {token}"}


LOAN_ROUTES_WRITE = [
    ("post", "/v1/integrations/loans", {"name": "Car", "interestRate": 5, "monthlyPayment": 100}),
]


def _seed_blob(store, user_key, data):
    store["user_finances"].append({"user_key": user_key, "data": data, "updated_at": "2026-06-01T00:00:00+00:00"})


# --- 1. No token at all ---------------------------------------------------------

@pytest.mark.parametrize("method,path,body", [
    ("get", "/v1/integrations/finances", None),
    ("post", "/v1/integrations/loans", {"name": "x", "interestRate": 1, "monthlyPayment": 1}),
    ("patch", "/v1/integrations/loans/abc", {"name": "y"}),
    ("post", "/v1/integrations/loans/abc/payments", {}),
    ("delete", "/v1/integrations/loans/abc", None),
    ("post", "/v1/integrations/stocks", {"symbol": "AAPL", "quantity": 1, "buyPrice": 1}),
    ("post", "/v1/integrations/stocks/AAPL/sell", {"quantity": 1}),
    ("put", "/v1/integrations/stocks/AAPL/price", {"currentPrice": 1}),
    ("patch", "/v1/integrations/stocks/abc", {"quantity": 1}),
    ("delete", "/v1/integrations/stocks/abc", None),
])
def test_no_token_401(client, method, path, body):
    resp = getattr(client, method)(path, json=body) if body is not None or method in ("patch", "post", "put") else getattr(client, method)(path)
    assert resp.status_code == 401


# --- 2 & 3. read-scope token (and no-scope-column fallback) -> 403 on writes ---

WRITE_CALLS = [
    ("post", "/v1/integrations/loans", {"name": "Car", "interestRate": 5, "monthlyPayment": 100}),
    ("patch", "/v1/integrations/loans/some-id", {"name": "y"}),
    ("post", "/v1/integrations/loans/some-id/payments", {}),
    ("delete", "/v1/integrations/loans/some-id", None),
    ("post", "/v1/integrations/stocks", {"symbol": "AAPL", "quantity": 1, "buyPrice": 1}),
    ("post", "/v1/integrations/stocks/AAPL/sell", {"quantity": 1}),
    ("put", "/v1/integrations/stocks/AAPL/price", {"currentPrice": 1}),
    ("patch", "/v1/integrations/stocks/some-id", {"quantity": 1}),
    ("delete", "/v1/integrations/stocks/some-id", None),
]


@pytest.mark.parametrize("method,path,body", WRITE_CALLS)
def test_read_scope_token_403_on_writes(client, store, method, path, body):
    _seed_tokens(store)
    resp = client.request(method.upper(), path, json=body, headers=_auth(RO_TOKEN))
    assert resp.status_code == 403


@pytest.mark.parametrize("method,path,body", WRITE_CALLS)
def test_missing_scope_column_falls_back_to_read_403(client, store, method, path, body):
    _seed_tokens(store, no_scope_col=True)
    resp = client.request(method.upper(), path, json=body, headers=_auth(NO_SCOPE_TOKEN))
    assert resp.status_code == 403


# --- 4. Empty blob default shape ------------------------------------------------

def test_finances_snapshot_default_shape(client, store):
    _seed_tokens(store)
    resp = client.get("/v1/integrations/finances", headers=_auth(RO_TOKEN))
    assert resp.status_code == 200
    body = resp.json()
    assert body["loans"] == []
    assert body["stocks"] == []
    assert body["portfolio"] == []
    for key in ("emergencyFund", "goal", "netWorthData", "investment", "fire"):
        assert body[key] is None
    assert body["income"] == {"salaryMe": 0.0, "salaryPartner": 0.0}
    assert body["updatedAt"] is None


def test_finances_snapshot_income_precedence_user_income_wins(client, store):
    _seed_tokens(store)
    store["user_income"].append({"user_key": "user-a", "salary_me": "5000", "salary_partner": "1000"})
    _seed_blob(store, "user-a", {"income": {"salaryMe": 1, "salaryPartner": 1}})
    resp = client.get("/v1/integrations/finances", headers=_auth(RO_TOKEN))
    assert resp.json()["income"] == {"salaryMe": 5000.0, "salaryPartner": 1000.0}


def test_finances_snapshot_income_falls_back_to_blob(client, store):
    _seed_tokens(store)
    store["user_income"].append({"user_key": "user-a", "salary_me": "0", "salary_partner": "0"})
    _seed_blob(store, "user-a", {"income": {"salaryMe": 2500, "salaryPartner": 500}})
    resp = client.get("/v1/integrations/finances", headers=_auth(RO_TOKEN))
    assert resp.json()["income"] == {"salaryMe": 2500.0, "salaryPartner": 500.0}


# --- 5. Write leaves other keys untouched ---------------------------------------

def test_write_leaves_other_keys_untouched(client, store):
    _seed_tokens(store)
    goal = {"target": 10000}
    stocks = [{"id": "s1", "symbol": "MSFT", "quantity": 2, "buyPrice": 100, "currentPrice": 100}]
    _seed_blob(store, "user-a", {"goal": goal, "stocks": stocks, "emergencyFund": {"amount": 500}})
    resp = client.post(
        "/v1/integrations/loans",
        json={"name": "Car", "interestRate": 5, "monthlyPayment": 100},
        headers=_auth(RW_TOKEN),
    )
    assert resp.status_code == 201
    row = next(r for r in store["user_finances"] if r["user_key"] == "user-a")
    assert row["data"]["goal"] == goal
    assert row["data"]["stocks"] == stocks
    assert row["data"]["emergencyFund"] == {"amount": 500}


# --- 6. Multi-user isolation -----------------------------------------------------

def test_write_does_not_touch_other_user_row(client, store):
    _seed_tokens(store)
    _seed_blob(store, "user-b", {"loans": [{"id": "keep-me", "name": "Existing"}]})
    resp = client.post(
        "/v1/integrations/loans",
        json={"name": "Car", "interestRate": 5, "monthlyPayment": 100},
        headers=_auth(RW_TOKEN),
    )
    assert resp.status_code == 201
    row_b = next(r for r in store["user_finances"] if r["user_key"] == "user-b")
    assert row_b["data"]["loans"] == [{"id": "keep-me", "name": "Existing"}]
    row_a = next(r for r in store["user_finances"] if r["user_key"] == "user-a")
    assert len(row_a["data"]["loans"]) == 1


# --- 7. Loans ---------------------------------------------------------------------

def _create_loan(client, **overrides):
    body = {"name": "Car", "interestRate": 6, "monthlyPayment": 200}
    body.update(overrides)
    resp = client.post("/v1/integrations/loans", json=body, headers=_auth(RW_TOKEN))
    assert resp.status_code == 201
    return resp.json()["after"]


def test_loan_create(client, store):
    _seed_tokens(store)
    loan = _create_loan(client, balance=5000)
    assert loan["name"] == "Car"
    assert loan["balance"] == 5000
    assert "id" in loan


def test_loan_update(client, store):
    _seed_tokens(store)
    loan = _create_loan(client)
    resp = client.patch(
        f"/v1/integrations/loans/{loan['id']}", json={"name": "Renamed"}, headers=_auth(RW_TOKEN)
    )
    assert resp.status_code == 200
    assert resp.json()["after"]["name"] == "Renamed"


def test_loan_update_unknown_id_404(client, store):
    _seed_tokens(store)
    resp = client.patch("/v1/integrations/loans/nope", json={"name": "x"}, headers=_auth(RW_TOKEN))
    assert resp.status_code == 404


def test_loan_payment_with_schedule_increments_installments(client, store):
    _seed_tokens(store)
    loan = _create_loan(client, monthlyPayment=100, termMonths=12, installmentsPaid=0, balance=1200)
    resp = client.post(f"/v1/integrations/loans/{loan['id']}/payments", json={"count": 3}, headers=_auth(RW_TOKEN))
    assert resp.status_code == 200
    assert resp.json()["after"]["installmentsPaid"] == 3


def test_loan_payment_with_schedule_caps_at_term(client, store):
    _seed_tokens(store)
    loan = _create_loan(client, monthlyPayment=100, termMonths=12, installmentsPaid=10, balance=200)
    resp = client.post(f"/v1/integrations/loans/{loan['id']}/payments", json={"count": 5}, headers=_auth(RW_TOKEN))
    assert resp.json()["after"]["installmentsPaid"] == 12


def test_loan_payment_fully_paid_422(client, store):
    _seed_tokens(store)
    loan = _create_loan(client, monthlyPayment=100, termMonths=12, installmentsPaid=12, balance=0)
    resp = client.post(f"/v1/integrations/loans/{loan['id']}/payments", json={"count": 1}, headers=_auth(RW_TOKEN))
    assert resp.status_code == 422


def test_loan_payment_without_schedule_reduces_principal(client, store):
    _seed_tokens(store)
    loan = _create_loan(client, monthlyPayment=100, balance=1000, interestRate=12)
    resp = client.post(f"/v1/integrations/loans/{loan['id']}/payments", json={"count": 1}, headers=_auth(RW_TOKEN))
    assert resp.status_code == 200
    after = resp.json()["after"]
    # rate = 12/100/12 = 0.01/month; interest = 1000*0.01=10; principal=90
    assert after["balance"] == pytest.approx(910.0)


def test_loan_payment_without_schedule_never_below_zero(client, store):
    _seed_tokens(store)
    loan = _create_loan(client, monthlyPayment=1000, balance=500, interestRate=0)
    resp = client.post(f"/v1/integrations/loans/{loan['id']}/payments", json={"count": 5}, headers=_auth(RW_TOKEN))
    assert resp.json()["after"]["balance"] == 0.0


def test_loan_payment_unknown_id_404(client, store):
    _seed_tokens(store)
    resp = client.post("/v1/integrations/loans/nope/payments", json={"count": 1}, headers=_auth(RW_TOKEN))
    assert resp.status_code == 404


def test_loan_delete(client, store):
    _seed_tokens(store)
    loan = _create_loan(client)
    resp = client.delete(f"/v1/integrations/loans/{loan['id']}", headers=_auth(RW_TOKEN))
    assert resp.status_code == 200
    assert resp.json()["after"] is None
    resp2 = client.get("/v1/integrations/finances", headers=_auth(RO_TOKEN))
    assert resp2.json()["loans"] == []


def test_loan_delete_unknown_id_404(client, store):
    _seed_tokens(store)
    resp = client.delete("/v1/integrations/loans/nope", headers=_auth(RW_TOKEN))
    assert resp.status_code == 404


# --- 8. Stocks ----------------------------------------------------------------

def test_stock_buy_uppercases_symbol_and_sets_current_price(client, store):
    _seed_tokens(store)
    resp = client.post(
        "/v1/integrations/stocks", json={"symbol": "aapl", "quantity": 3, "buyPrice": 150}, headers=_auth(RW_TOKEN)
    )
    assert resp.status_code == 201
    lot = resp.json()["after"]
    assert lot["symbol"] == "AAPL"
    assert lot["currentPrice"] == 150


def test_stock_sell_fifo_across_two_lots(client, store):
    _seed_tokens(store)
    client.post("/v1/integrations/stocks", json={"symbol": "AAPL", "quantity": 5, "buyPrice": 100}, headers=_auth(RW_TOKEN))
    client.post("/v1/integrations/stocks", json={"symbol": "AAPL", "quantity": 5, "buyPrice": 120}, headers=_auth(RW_TOKEN))
    resp = client.post("/v1/integrations/stocks/AAPL/sell", json={"quantity": 7}, headers=_auth(RW_TOKEN))
    assert resp.status_code == 200
    after = resp.json()["after"]
    assert len(after) == 1
    assert after[0]["buyPrice"] == 120
    assert after[0]["quantity"] == pytest.approx(3)


def test_stock_sell_lot_fully_consumed_removed(client, store):
    _seed_tokens(store)
    client.post("/v1/integrations/stocks", json={"symbol": "AAPL", "quantity": 5, "buyPrice": 100}, headers=_auth(RW_TOKEN))
    resp = client.post("/v1/integrations/stocks/AAPL/sell", json={"quantity": 5}, headers=_auth(RW_TOKEN))
    assert resp.json()["after"] == []
    snap = client.get("/v1/integrations/finances", headers=_auth(RO_TOKEN)).json()
    assert snap["stocks"] == []


def test_stock_sell_overselling_422(client, store):
    _seed_tokens(store)
    client.post("/v1/integrations/stocks", json={"symbol": "AAPL", "quantity": 5, "buyPrice": 100}, headers=_auth(RW_TOKEN))
    resp = client.post("/v1/integrations/stocks/AAPL/sell", json={"quantity": 10}, headers=_auth(RW_TOKEN))
    assert resp.status_code == 422


def test_stock_sell_unknown_symbol_404(client, store):
    _seed_tokens(store)
    resp = client.post("/v1/integrations/stocks/NOPE/sell", json={"quantity": 1}, headers=_auth(RW_TOKEN))
    assert resp.status_code == 404


def test_stock_set_price_updates_every_lot(client, store):
    _seed_tokens(store)
    client.post("/v1/integrations/stocks", json={"symbol": "AAPL", "quantity": 5, "buyPrice": 100}, headers=_auth(RW_TOKEN))
    client.post("/v1/integrations/stocks", json={"symbol": "AAPL", "quantity": 5, "buyPrice": 120}, headers=_auth(RW_TOKEN))
    resp = client.put("/v1/integrations/stocks/AAPL/price", json={"currentPrice": 200}, headers=_auth(RW_TOKEN))
    assert resp.status_code == 200
    assert all(lot["currentPrice"] == 200 for lot in resp.json()["after"])


def test_stock_set_price_unknown_symbol_404(client, store):
    _seed_tokens(store)
    resp = client.put("/v1/integrations/stocks/NOPE/price", json={"currentPrice": 1}, headers=_auth(RW_TOKEN))
    assert resp.status_code == 404


def test_stock_patch_edits_one_lot(client, store):
    _seed_tokens(store)
    buy = client.post("/v1/integrations/stocks", json={"symbol": "AAPL", "quantity": 5, "buyPrice": 100}, headers=_auth(RW_TOKEN)).json()["after"]
    resp = client.patch(f"/v1/integrations/stocks/{buy['id']}", json={"quantity": 10}, headers=_auth(RW_TOKEN))
    assert resp.status_code == 200
    assert resp.json()["after"]["quantity"] == 10


def test_stock_patch_unknown_id_404(client, store):
    _seed_tokens(store)
    resp = client.patch("/v1/integrations/stocks/nope", json={"quantity": 1}, headers=_auth(RW_TOKEN))
    assert resp.status_code == 404


def test_stock_delete_removes_one_lot(client, store):
    _seed_tokens(store)
    buy = client.post("/v1/integrations/stocks", json={"symbol": "AAPL", "quantity": 5, "buyPrice": 100}, headers=_auth(RW_TOKEN)).json()["after"]
    resp = client.delete(f"/v1/integrations/stocks/{buy['id']}", headers=_auth(RW_TOKEN))
    assert resp.status_code == 200
    snap = client.get("/v1/integrations/finances", headers=_auth(RO_TOKEN)).json()
    assert snap["stocks"] == []


def test_stock_delete_unknown_id_404(client, store):
    _seed_tokens(store)
    resp = client.delete("/v1/integrations/stocks/nope", headers=_auth(RW_TOKEN))
    assert resp.status_code == 404
