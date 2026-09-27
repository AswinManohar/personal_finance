"""
Integration endpoints for everything that is not an expense (v1).

The app keeps loans, stocks, the portfolio, the emergency fund and the rest in a
single JSON blob per user (`user_finances.data`). This router exposes that blob
to integrations, and lets a `read_write` token edit two sections of it — loans
and stocks — so an agent such as Hermes can record a loan payment or a trade
from chat.

Every write changes exactly one top-level section and leaves every other key of
the blob as it found it. That is the whole contract that makes a second writer
safe: the app pushes only the sections it changed (see pushToCloud), so an
expense added on the phone no longer carries a stale `loans` back over an edit
made here.

Shapes are the camelCase the app writes (types.ts: Loan, Stock), because the app
reads this blob back verbatim on its next pull.
"""

import math
import uuid
from typing import List, Literal, Optional

from fastapi import APIRouter, Depends, HTTPException, Response
from pydantic import BaseModel, Field, field_validator

from api.dependencies import (
    get_integration_user_key,
    get_integration_writer_key,
    get_service_supabase_client,
)
from api.models import FinancesSnapshot

router = APIRouter(
    prefix="/v1/integrations",
    tags=["integrations"],
    responses={
        401: {"description": "Invalid or missing integration token"},
        403: {"description": "Token is read-only (write routes only)"},
    },
)

# Sections of the blob and what an absent one reads as. Lists default to [],
# objects to null, so a consumer can tell "no loans" from "never set up".
_LIST_SECTIONS = ("loans", "stocks", "portfolio")
_OBJECT_SECTIONS = ("emergencyFund", "goal", "netWorthData", "investment", "fire")


def _require_service_client():
    supabase = get_service_supabase_client()
    if not supabase:
        raise HTTPException(
            status_code=500,
            detail="Integration backend is not configured (service-role key missing)",
        )
    return supabase


def _read_blob(supabase, user_key: str) -> tuple:
    """(data, updated_at, row_exists) for the owner's user_finances row."""
    try:
        response = (
            supabase.table("user_finances")
            .select("data, updated_at")
            .eq("user_key", user_key)
            .limit(1)
            .execute()
        )
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc))
    if not response.data:
        return {}, None, False
    row = response.data[0]
    data = row.get("data")
    return (data if isinstance(data, dict) else {}), row.get("updated_at"), True


def _write_section(supabase, user_key: str, section: str, value) -> None:
    """Replace one top-level key of the blob, keeping every other key.

    Read-modify-write rather than a jsonb `||` in SQL: the window between the
    read and the write is one round trip, against the app's previous behaviour
    of overwriting the whole blob from a copy of any age.
    """
    data, _updated_at, exists = _read_blob(supabase, user_key)
    merged = {**data, section: value}
    try:
        if exists:
            supabase.table("user_finances").update({"data": merged}).eq("user_key", user_key).execute()
        else:
            supabase.table("user_finances").insert([{"user_key": user_key, "data": merged}]).execute()
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc))


def _section_list(data: dict, section: str) -> List[dict]:
    value = data.get(section)
    return [dict(item) for item in value if isinstance(item, dict)] if isinstance(value, list) else []


def _num(value) -> float:
    try:
        n = float(value)
    except (TypeError, ValueError):
        return 0.0
    return n if math.isfinite(n) else 0.0


# --- Read ---------------------------------------------------------------------

def _income(supabase, user_key: str, blob: dict) -> dict:
    """Same precedence as pullFromCloud: the relational row when it holds a
    salary, otherwise the copy inside the blob."""
    try:
        response = (
            supabase.table("user_income")
            .select("salary_me, salary_partner")
            .eq("user_key", user_key)
            .limit(1)
            .execute()
        )
        rows = response.data or []
    except Exception:
        rows = []
    if rows and (_num(rows[0].get("salary_me")) > 0 or _num(rows[0].get("salary_partner")) > 0):
        return {"salaryMe": _num(rows[0].get("salary_me")), "salaryPartner": _num(rows[0].get("salary_partner"))}
    income = blob.get("income") if isinstance(blob.get("income"), dict) else {}
    return {"salaryMe": _num(income.get("salaryMe")), "salaryPartner": _num(income.get("salaryPartner"))}


@router.get("/finances", response_model=FinancesSnapshot, operation_id="integration_finances")
def finances_snapshot(user_key: str = Depends(get_integration_user_key)):
    """Everything in the owner's finances blob, plus income.

    Values are as stored. In particular a stock's `currentPrice` is whatever
    was last typed in — the app never fetches quotes — and defaults to the buy
    price, so stock value is cost basis unless someone updated it.
    """
    supabase = _require_service_client()
    blob, updated_at, _exists = _read_blob(supabase, user_key)
    snapshot = {section: _section_list(blob, section) for section in _LIST_SECTIONS}
    for section in _OBJECT_SECTIONS:
        value = blob.get(section)
        snapshot[section] = value if isinstance(value, dict) else None
    snapshot["income"] = _income(supabase, user_key, blob)
    snapshot["updatedAt"] = str(updated_at) if updated_at is not None else None
    return snapshot


# --- Write: shared --------------------------------------------------------------

def _finite(value: Optional[float]) -> Optional[float]:
    if value is not None and not math.isfinite(value):
        raise ValueError("must be a finite number")
    return value


class _Strict(BaseModel):
    model_config = {"extra": "forbid"}


class LoanCreate(_Strict):
    name: str = Field(..., min_length=1)
    balance: float = Field(default=0, ge=0, description="Outstanding amount; derived from the schedule when one is given")
    interestRate: float = Field(..., ge=0, le=100, description="Annual nominal %, e.g. 7.5")
    monthlyPayment: float = Field(..., ge=0)
    termMonths: Optional[int] = Field(default=None, ge=1, le=1200)
    installmentsPaid: Optional[int] = Field(default=None, ge=0, le=1200)
    lender: Optional[str] = None

    _check_finite = field_validator("balance", "interestRate", "monthlyPayment")(_finite)


class LoanUpdate(_Strict):
    name: Optional[str] = Field(default=None, min_length=1)
    balance: Optional[float] = Field(default=None, ge=0)
    interestRate: Optional[float] = Field(default=None, ge=0, le=100)
    monthlyPayment: Optional[float] = Field(default=None, ge=0)
    termMonths: Optional[int] = Field(default=None, ge=1, le=1200)
    installmentsPaid: Optional[int] = Field(default=None, ge=0, le=1200)
    lender: Optional[str] = None

    _check_finite = field_validator("balance", "interestRate", "monthlyPayment")(_finite)


class LoanPayment(_Strict):
    count: int = Field(default=1, ge=1, le=600, description="How many monthly installments were paid")


class StockCreate(_Strict):
    symbol: str = Field(..., min_length=1, max_length=32)
    quantity: float = Field(..., gt=0)
    buyPrice: float = Field(..., gt=0)
    frequency: Literal["One-time", "Monthly", "Bi-monthly"] = "One-time"

    _check_finite = field_validator("quantity", "buyPrice")(_finite)


class StockUpdate(_Strict):
    quantity: Optional[float] = Field(default=None, gt=0)
    buyPrice: Optional[float] = Field(default=None, gt=0)
    currentPrice: Optional[float] = Field(default=None, gt=0)

    _check_finite = field_validator("quantity", "buyPrice", "currentPrice")(_finite)


class StockSell(_Strict):
    quantity: float = Field(..., gt=0)

    _check_finite = field_validator("quantity")(_finite)


class StockPrice(_Strict):
    currentPrice: float = Field(..., gt=0)

    _check_finite = field_validator("currentPrice")(_finite)


def _find(items: List[dict], item_id: str, kind: str) -> int:
    for index, item in enumerate(items):
        if str(item.get("id")) == item_id:
            return index
    raise HTTPException(status_code=404, detail=f"No {kind} with id {item_id}")


def _has_schedule(loan: dict) -> bool:
    """Mirrors remainingBalance's null check: without these the stored
    balance is the only truth about what is owed."""
    return _num(loan.get("monthlyPayment")) > 0 and int(_num(loan.get("termMonths"))) > 0


# --- Write: loans ---------------------------------------------------------------

@router.post("/loans", status_code=201, operation_id="integration_loan_create")
def create_loan(body: LoanCreate, user_key: str = Depends(get_integration_writer_key)):
    supabase = _require_service_client()
    data, _u, _e = _read_blob(supabase, user_key)
    loans = _section_list(data, "loans")
    loan = {"id": str(uuid.uuid4()), **body.model_dump(exclude_none=True)}
    if "installmentsPaid" in loan and "termMonths" in loan:
        loan["installmentsPaid"] = min(loan["installmentsPaid"], loan["termMonths"])
    _write_section(supabase, user_key, "loans", loans + [loan])
    return {"before": None, "after": loan}


@router.patch("/loans/{loan_id}", operation_id="integration_loan_update")
def update_loan(loan_id: str, body: LoanUpdate, user_key: str = Depends(get_integration_writer_key)):
    changes = body.model_dump(exclude_unset=True)
    if not changes:
        raise HTTPException(status_code=422, detail="Nothing to update")
    if any(value is None for key, value in changes.items() if key != "lender"):
        raise HTTPException(status_code=422, detail="Only `lender` can be cleared with null")
    supabase = _require_service_client()
    data, _u, _e = _read_blob(supabase, user_key)
    loans = _section_list(data, "loans")
    index = _find(loans, loan_id, "loan")
    before = loans[index]
    after = {**before, **changes}
    if after.get("lender") is None:
        after.pop("lender", None)
    loans[index] = after
    _write_section(supabase, user_key, "loans", loans)
    return {"before": before, "after": after}


@router.post("/loans/{loan_id}/payments", operation_id="integration_loan_payment")
def record_loan_payment(loan_id: str, body: LoanPayment, user_key: str = Depends(get_integration_writer_key)):
    """Record `count` monthly installments as paid.

    A loan with a schedule advances `installmentsPaid` (capped at the term) and
    its balance follows from the amortisation formula. A loan without one has
    only a stored balance, so each payment takes off its principal portion:
    the payment minus a month's interest on what is owed, never below zero.
    """
    supabase = _require_service_client()
    data, _u, _e = _read_blob(supabase, user_key)
    loans = _section_list(data, "loans")
    index = _find(loans, loan_id, "loan")
    before = loans[index]
    after = dict(before)

    if _has_schedule(before):
        term = int(_num(before.get("termMonths")))
        paid = int(_num(before.get("installmentsPaid")))
        if paid >= term:
            raise HTTPException(status_code=422, detail="Every installment of this loan is already paid")
        after["installmentsPaid"] = min(term, paid + body.count)
    else:
        payment = _num(before.get("monthlyPayment"))
        if payment <= 0:
            raise HTTPException(status_code=422, detail="Loan has no monthly payment to apply; update its balance instead")
        rate = _num(before.get("interestRate")) / 100 / 12
        balance = _num(before.get("balance"))
        for _ in range(body.count):
            if balance <= 0:
                break
            balance = max(0.0, balance - (payment - balance * rate))
        after["balance"] = round(balance, 2)

    loans[index] = after
    _write_section(supabase, user_key, "loans", loans)
    return {"before": before, "after": after}


@router.delete("/loans/{loan_id}", operation_id="integration_loan_delete")
def delete_loan(loan_id: str, user_key: str = Depends(get_integration_writer_key)):
    supabase = _require_service_client()
    data, _u, _e = _read_blob(supabase, user_key)
    loans = _section_list(data, "loans")
    index = _find(loans, loan_id, "loan")
    before = loans.pop(index)
    _write_section(supabase, user_key, "loans", loans)
    return {"before": before, "after": None}


# --- Write: stocks --------------------------------------------------------------

@router.post("/stocks", status_code=201, operation_id="integration_stock_buy")
def buy_stock(body: StockCreate, user_key: str = Depends(get_integration_writer_key)):
    """Add a lot. Same shape as the app's Add form (components/Stocks.tsx):
    its own row, symbol upper-cased, currentPrice starting at the buy price."""
    supabase = _require_service_client()
    data, _u, _e = _read_blob(supabase, user_key)
    stocks = _section_list(data, "stocks")
    lot = {
        "id": str(uuid.uuid4()),
        "symbol": body.symbol.strip().upper(),
        "quantity": body.quantity,
        "buyPrice": body.buyPrice,
        "currentPrice": body.buyPrice,
        "frequency": body.frequency,
    }
    _write_section(supabase, user_key, "stocks", stocks + [lot])
    return {"before": None, "after": lot}


@router.post("/stocks/{symbol}/sell", operation_id="integration_stock_sell")
def sell_stock(symbol: str, body: StockSell, user_key: str = Depends(get_integration_writer_key)):
    """Take shares off the oldest lots first (lots are appended, so list order
    is age). A lot sold down to zero is removed."""
    supabase = _require_service_client()
    data, _u, _e = _read_blob(supabase, user_key)
    stocks = _section_list(data, "stocks")
    wanted = symbol.strip().upper()
    lots = [s for s in stocks if str(s.get("symbol", "")).upper() == wanted]
    held = sum(_num(s.get("quantity")) for s in lots)
    if not lots:
        raise HTTPException(status_code=404, detail=f"No {wanted} lots held")
    if body.quantity > held + 1e-9:
        raise HTTPException(status_code=422, detail=f"Cannot sell {body.quantity:g} {wanted}; only {held:g} held")

    remaining = body.quantity
    after_stocks: List[dict] = []
    before_lots = [dict(s) for s in lots]
    for stock in stocks:
        if remaining > 1e-9 and str(stock.get("symbol", "")).upper() == wanted:
            quantity = _num(stock.get("quantity"))
            take = min(quantity, remaining)
            remaining -= take
            left = round(quantity - take, 10)
            if left <= 1e-9:
                continue
            stock = {**stock, "quantity": left}
        after_stocks.append(stock)

    _write_section(supabase, user_key, "stocks", after_stocks)
    after_lots = [s for s in after_stocks if str(s.get("symbol", "")).upper() == wanted]
    return {"before": before_lots, "after": after_lots}


@router.put("/stocks/{symbol}/price", operation_id="integration_stock_price")
def set_stock_price(symbol: str, body: StockPrice, user_key: str = Depends(get_integration_writer_key)):
    supabase = _require_service_client()
    data, _u, _e = _read_blob(supabase, user_key)
    stocks = _section_list(data, "stocks")
    wanted = symbol.strip().upper()
    before_lots = [dict(s) for s in stocks if str(s.get("symbol", "")).upper() == wanted]
    if not before_lots:
        raise HTTPException(status_code=404, detail=f"No {wanted} lots held")
    stocks = [
        {**s, "currentPrice": body.currentPrice} if str(s.get("symbol", "")).upper() == wanted else s
        for s in stocks
    ]
    _write_section(supabase, user_key, "stocks", stocks)
    return {"before": before_lots, "after": [s for s in stocks if str(s.get("symbol", "")).upper() == wanted]}


@router.patch("/stocks/{stock_id}", operation_id="integration_stock_update")
def update_stock(stock_id: str, body: StockUpdate, user_key: str = Depends(get_integration_writer_key)):
    changes = body.model_dump(exclude_none=True)
    if not changes:
        raise HTTPException(status_code=422, detail="Nothing to update")
    supabase = _require_service_client()
    data, _u, _e = _read_blob(supabase, user_key)
    stocks = _section_list(data, "stocks")
    index = _find(stocks, stock_id, "stock lot")
    before = stocks[index]
    stocks[index] = {**before, **changes}
    _write_section(supabase, user_key, "stocks", stocks)
    return {"before": before, "after": stocks[index]}


@router.delete("/stocks/{stock_id}", operation_id="integration_stock_delete")
def delete_stock(stock_id: str, user_key: str = Depends(get_integration_writer_key)):
    supabase = _require_service_client()
    data, _u, _e = _read_blob(supabase, user_key)
    stocks = _section_list(data, "stocks")
    index = _find(stocks, stock_id, "stock lot")
    before = stocks.pop(index)
    _write_section(supabase, user_key, "stocks", stocks)
    return {"before": before, "after": None}
