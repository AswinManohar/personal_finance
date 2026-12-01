from pydantic import BaseModel, ConfigDict, Field
from typing import Literal, Optional, List, Union
from enum import Enum
from datetime import date as date_type, datetime

ExpenseOwner = Literal["me", "partner"]

class ExpenseCategory(str, Enum):
    HOUSING = 'Housing'
    FOOD = 'Food'
    TRANSPORT = 'Transport'
    UTILITIES = 'Utilities'
    ENTERTAINMENT = 'Entertainment'
    OTHER = 'Other'

class RecurringFrequency(str, Enum):
    WEEKLY = 'weekly'
    BI_WEEKLY = 'bi-weekly'
    MONTHLY = 'monthly'
    QUARTERLY = 'quarterly'
    YEARLY = 'yearly'

class ExpenseBase(BaseModel):
    name: str = Field(..., min_length=1, description="Name of the expense")
    amount: float = Field(..., gt=0, description="Amount of the expense")
    category: ExpenseCategory = Field(default=ExpenseCategory.OTHER, description="Category of the expense")
    vendor: Optional[str] = Field(default=None, description="Merchant/vendor, e.g. 'REWE', 'Lieferando'")
    is_recurring: bool = Field(default=False, description="Whether the expense is recurring")
    recurring_frequency: Optional[RecurringFrequency] = Field(
        default=None, description="Cadence of a recurring expense (only set when is_recurring is true)"
    )
    # Tri-state on purpose: None means nobody has said, and the client then
    # infers bill-or-subscription from the name. False is a decision.
    is_subscription: Optional[bool] = Field(
        default=None, description="Whether a recurring expense is a subscription rather than a bill; null = not decided"
    )
    date: Optional[date_type] = Field(default=None, description="Calendar date the money was spent")
    owner: ExpenseOwner = Field(default="me", description="Household member who incurred the expense")

class ExpenseCreate(ExpenseBase):
    # Still accepted: the Telegram bot (outside this repo) only ever sends
    # created_at. It is a timestamp, not the expense's day — create_expense
    # derives `date` from it in Europe/Berlin when the caller omits `date`.
    created_at: Optional[datetime] = Field(default=None, description="Timestamp the expense was recorded")

class ExpenseUpdate(BaseModel):
    name: Optional[str] = Field(default=None, min_length=1, description="Name of the expense")
    amount: Optional[float] = Field(default=None, gt=0, description="Amount of the expense")
    category: Optional[ExpenseCategory] = Field(default=None, description="Category of the expense")
    vendor: Optional[str] = Field(default=None, description="Merchant/vendor")
    is_recurring: Optional[bool] = Field(default=None, description="Whether the expense is recurring")
    recurring_frequency: Optional[RecurringFrequency] = Field(default=None, description="Cadence of a recurring expense")
    is_subscription: Optional[bool] = Field(default=None, description="Subscription rather than bill; null = not decided")
    date: Optional[date_type] = Field(default=None, description="Calendar date the money was spent")
    owner: Optional[ExpenseOwner] = Field(default=None, description="Household member who incurred the expense")
    created_at: Optional[datetime] = Field(default=None, description="Timestamp the expense was recorded")

class Expense(ExpenseBase):
    model_config = ConfigDict(from_attributes=True)

    id: Optional[str] = None
    user_key: str
    created_at: Optional[datetime] = None


# --- Integration (Life OS) response models -------------------------------------

class IntegrationExpense(BaseModel):
    """An active expense as exposed to read-only integrations."""
    id: str
    name: str
    amount: float
    category: str
    vendor: Optional[str] = None
    isRecurring: bool = False
    recurringFrequency: Optional[str] = None
    isSubscription: Optional[bool] = Field(
        default=None, description="For a recurring row: subscription (true) or bill (false); null when never decided"
    )
    isEssential: bool = Field(default=False, description="Whether the expense is essential spend (used for runway calculations)")
    owner: ExpenseOwner = Field(default="me", description="Household member who incurred the expense")
    date: Optional[str] = Field(default=None, description="Calendar date the money was spent, YYYY-MM-DD")
    created_at: Optional[str] = Field(
        default=None, description="ISO 8601 instant the row was recorded; kept for consumers that want the timestamp, not just the day"
    )
    updated_at: Optional[str] = Field(default=None, description="ISO 8601 last-modified timestamp; cursor source")
    deleted: bool = False

class IntegrationExpenseTombstone(BaseModel):
    """A deleted expense — only the id, the tombstone flag, and when it happened."""
    id: str
    deleted: bool = True
    updated_at: Optional[str] = None

class ExpensesFeed(BaseModel):
    data: List[Union[IntegrationExpense, IntegrationExpenseTombstone]]
    next_cursor: Optional[str] = Field(
        default=None, description="Opaque cursor to pass as ?since= on the next pull; null when caught up"
    )

class FinancesSnapshot(BaseModel):
    """Everything but expenses in the owner's finances blob, plus income.

    Kept loose on purpose: `extra` fields the app might one day add to the
    blob must never turn into a 500 here. Lists default to `[]`, objects to
    `None`, income defaults to zeros — the same "absent means empty" contract
    as the rest of the integration feeds.
    """
    model_config = ConfigDict(extra="allow")

    loans: List[dict] = Field(default_factory=list)
    stocks: List[dict] = Field(default_factory=list)
    portfolio: List[dict] = Field(default_factory=list)
    emergencyFund: Optional[dict] = None
    goal: Optional[dict] = None
    netWorthData: Optional[dict] = None
    investment: Optional[dict] = None
    fire: Optional[dict] = None
    income: dict = Field(default_factory=dict)
    updatedAt: Optional[str] = None


class SavingsHistoryFeed(BaseModel):
    data: List[dict]
    next_cursor: Optional[str] = None

class IncomeSnapshot(BaseModel):
    salaryMe: float = 0
    salaryPartner: float = 0
    updatedAt: Optional[str] = None
