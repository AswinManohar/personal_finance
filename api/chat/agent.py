from __future__ import annotations

import os
from dataclasses import dataclass, field
from typing import Literal, Optional, Sequence, Union

from pydantic import BaseModel, Field
from pydantic_ai import Agent, RunContext
from pydantic_ai.messages import ModelMessage, ModelRequest, ModelResponse, TextPart, UserPromptPart
from pydantic_ai.usage import UsageLimits

from api.chat import analytics as _analytics
from api.chat.analytics import HouseholdFinanceData


def get_chat_model_name() -> str:
    return os.getenv("OPENAI_MODEL", "gpt-5.1")


@dataclass
class ChatDeps:
    data: HouseholdFinanceData
    tools_used: list[str] = field(default_factory=list)


class ChatTurn(BaseModel):
    role: Literal["user", "assistant"]
    content: str = Field(..., min_length=1, max_length=4000)


class ChatAnswer(BaseModel):
    reply: str
    tools_used: list[str]
    data_as_of: str
    pending_captures_count: int


_SYSTEM_PROMPT = (
    "You are the Cashflow Household Finance Assistant. You answer questions about "
    "household finances for the user (owner='me') and their wife/partner (owner='partner').\n"
    "Rules:\n"
    "1. Always call the provided analytics tools to compute numbers. Never guess, "
    "estimate, or do mental arithmetic.\n"
    "2. Format euro amounts to 2 decimal places (e.g. €123.45).\n"
    "3. Always state the exact date window used for time-scoped figures.\n"
    "4. Surface relevant caveats returned in tool `notes` (for example, pending "
    "unconfirmed Gmail captures or when partner has no logged expenses yet).\n"
    "5. Map pronouns accurately: 'my' / 'I' -> owner='me'; 'my wife' / 'wife' / "
    "'partner' / 'her' -> owner='partner'; 'we' / 'us' / 'our' / 'both' / "
    "'household' -> owner='all'.\n"
    "6. When calculating or analyzing overspending (e.g. 'Where are we overspending?', "
    "'overspending', or where to cut variable spending), always exclude recurring expenses "
    "and subscriptions: pass include_recurring=False to query_spending, compare_owners, and "
    "search_expenses, do not count recurring bills or subscriptions as overspending, and "
    "state explicitly that recurring expenses and subscriptions are excluded.\n"
    "7. Keep answers clear, direct, and concise with short markdown breakdowns when helpful."
)


finance_chat_agent = Agent(
    f"openai:{get_chat_model_name()}",
    deps_type=ChatDeps,
    instructions=_SYSTEM_PROMPT,
    name="finance-chat",
    defer_model_check=True,
)


@finance_chat_agent.instructions
def _date_context(ctx: RunContext[ChatDeps]) -> str:
    return (
        f"Today's date (Europe/Berlin) is {ctx.deps.data.as_of.isoformat()}. "
        "For relative date windows like 'last 7 days', 'last 90 days', or 'last 180 days', "
        "pass last_days=<N>. For calendar ranges like 'last month' or 'in October', "
        "compute explicit YYYY-MM-DD start_date and end_date relative to today's date."
    )


@finance_chat_agent.tool
def query_spending(
    ctx: RunContext[ChatDeps],
    owner: Literal["all", "me", "partner"] = "all",
    start_date: Optional[str] = None,
    end_date: Optional[str] = None,
    last_days: Optional[int] = None,
    category: Optional[str] = None,
    group_by: Literal["category", "month", "owner", "vendor"] = "category",
    include_recurring: bool = True,
) -> dict:
    """Compute exact spending totals and breakdowns over an inclusive YYYY-MM-DD date window.

    Pass last_days (positive integer) for relative windows ending today (or end_date).
    Defaults to the last 30 days ending today when start_date, end_date, and last_days are omitted.
    Set include_recurring=False to exclude recurring expenses and subscriptions (always use include_recurring=False for overspending analysis).
    """
    ctx.deps.tools_used.append("query_spending")
    try:
        return _analytics.query_spending(
            ctx.deps.data,
            owner=owner,
            start_date=start_date,
            end_date=end_date,
            last_days=last_days,
            category=category,
            group_by=group_by,
            include_recurring=include_recurring,
        )
    except (ValueError, OverflowError) as exc:
        return {"error": str(exc)}


@finance_chat_agent.tool
def search_expenses(
    ctx: RunContext[ChatDeps],
    query: str,
    owner: Literal["all", "me", "partner"] = "all",
    start_date: Optional[str] = None,
    end_date: Optional[str] = None,
    last_days: Optional[int] = None,
    category: Optional[str] = None,
    min_amount: Optional[float] = None,
    max_amount: Optional[float] = None,
    include_recurring: bool = True,
    limit: int = 25,
) -> dict:
    """Search expenses by name, vendor, or category with optional owner, date (start_date/end_date or last_days), amount, and include_recurring filters.

    Set include_recurring=False to exclude recurring expenses and subscriptions (always use include_recurring=False for overspending analysis).
    """
    ctx.deps.tools_used.append("search_expenses")
    try:
        return _analytics.search_expenses(
            ctx.deps.data,
            query=query,
            owner=owner,
            start_date=start_date,
            end_date=end_date,
            last_days=last_days,
            category=category,
            min_amount=min_amount,
            max_amount=max_amount,
            include_recurring=include_recurring,
            limit=limit,
        )
    except (ValueError, OverflowError) as exc:
        return {"error": str(exc)}


@finance_chat_agent.tool
def compare_owners(
    ctx: RunContext[ChatDeps],
    start_date: Optional[str] = None,
    end_date: Optional[str] = None,
    last_days: Optional[int] = None,
    category: Optional[str] = None,
    include_recurring: bool = True,
) -> dict:
    """Compare spending side by side between 'me', 'partner', and combined household totals.

    Pass last_days (positive integer) for relative windows ending today (or end_date), or explicit start_date/end_date.
    Defaults to the last 30 days ending today when omitted.
    Set include_recurring=False to exclude recurring expenses and subscriptions (always use include_recurring=False for overspending analysis).
    """
    ctx.deps.tools_used.append("compare_owners")
    try:
        return _analytics.compare_owners(
            ctx.deps.data,
            start_date=start_date,
            end_date=end_date,
            last_days=last_days,
            category=category,
            include_recurring=include_recurring,
        )
    except (ValueError, OverflowError) as exc:
        return {"error": str(exc)}


@finance_chat_agent.tool
def get_monthly_budget(
    ctx: RunContext[ChatDeps],
    year: Optional[int] = None,
    month: Optional[int] = None,
) -> dict:
    """Return monthly income, one-off spend, recurring bills, subscriptions, surplus, and savings rate."""
    ctx.deps.tools_used.append("get_monthly_budget")
    try:
        return _analytics.get_monthly_budget(ctx.deps.data, year=year, month=month)
    except (ValueError, OverflowError) as exc:
        return {"error": str(exc)}


@finance_chat_agent.tool
def get_recurring_and_subscriptions(
    ctx: RunContext[ChatDeps],
    owner: Literal["all", "me", "partner"] = "all",
) -> dict:
    """List recurring bills and subscriptions with monthly-equivalent and annualized EUR totals."""
    ctx.deps.tools_used.append("get_recurring_and_subscriptions")
    try:
        return _analytics.get_recurring_and_subscriptions(ctx.deps.data, owner=owner)
    except (ValueError, OverflowError) as exc:
        return {"error": str(exc)}


@finance_chat_agent.tool
def get_financial_overview(ctx: RunContext[ChatDeps]) -> dict:
    """Return full household overview: income, assets, stocks, portfolio, loans, net worth, emergency fund, runway, goal, FIRE, and savings history."""
    ctx.deps.tools_used.append("get_financial_overview")
    try:
        return _analytics.get_financial_overview(ctx.deps.data)
    except (ValueError, OverflowError) as exc:
        return {"error": str(exc)}


@finance_chat_agent.tool
def forecast_expenses(
    ctx: RunContext[ChatDeps],
    months_ahead: int = 3,
    lookback_months: int = 3,
    owner: Literal["all", "me", "partner"] = "all",
) -> dict:
    """Forecast upcoming monthly expenses from the past N complete calendar months (default 3) of one-off spending plus scheduled recurring bills."""
    ctx.deps.tools_used.append("forecast_expenses")
    try:
        return _analytics.forecast_expenses(
            ctx.deps.data,
            months_ahead=months_ahead,
            lookback_months=lookback_months,
            owner=owner,
        )
    except (ValueError, OverflowError) as exc:
        return {"error": str(exc)}


def _build_message_history(history: Sequence[Union[ChatTurn, dict]]) -> list[ModelMessage]:
    messages: list[ModelMessage] = []
    for raw_turn in history[-20:]:
        if isinstance(raw_turn, ChatTurn):
            role, content = raw_turn.role, raw_turn.content.strip()
        elif isinstance(raw_turn, dict):
            role = raw_turn.get("role")
            content = str(raw_turn.get("content") or "").strip()
        else:
            continue
        if not content:
            continue
        if role == "user":
            messages.append(ModelRequest(parts=[UserPromptPart(content=content)]))
        elif role == "assistant":
            messages.append(ModelResponse(parts=[TextPart(content=content)]))
    return messages


async def ask_finance_agent(
    message: str,
    history: Sequence[Union[ChatTurn, dict]],
    data: HouseholdFinanceData,
    agent: Optional[Agent[ChatDeps, str]] = None,
) -> ChatAnswer:
    active_agent = agent or finance_chat_agent
    deps = ChatDeps(data=data, tools_used=[])
    model_history = _build_message_history(history)
    result = await active_agent.run(
        message,
        deps=deps,
        message_history=model_history if model_history else None,
        usage_limits=UsageLimits(request_limit=10, tool_calls_limit=16),
    )
    deduped_tools = list(dict.fromkeys(deps.tools_used))
    return ChatAnswer(
        reply=str(result.output),
        tools_used=deduped_tools,
        data_as_of=data.as_of.isoformat(),
        pending_captures_count=data.pending_captures_count,
    )
