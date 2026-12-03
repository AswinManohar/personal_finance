from __future__ import annotations

import os
from typing import List

import logfire
from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field, field_validator

from api.chat.agent import (
    ChatAnswer,
    ChatTurn,
    ask_finance_agent,
    finance_chat_agent,
    get_chat_model_name,
)
from api.chat.loader import load_household_finance_data
from api.dependencies import get_current_user_id, get_supabase_client

router = APIRouter(prefix="/chat", tags=["chat"])


class ChatStatusResponse(BaseModel):
    configured: bool
    model: str
    expense_count: int
    me_expense_count: int
    partner_expense_count: int
    pending_captures_count: int
    connected_owners: List[str]


class ChatAskRequest(BaseModel):
    message: str = Field(..., min_length=1, max_length=2000)
    history: List[ChatTurn] = Field(default_factory=list, max_length=20)

    @field_validator("message")
    @classmethod
    def _strip_non_empty(cls, value: str) -> str:
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("message must not be empty")
        return cleaned


def _require_supabase():
    supabase = get_supabase_client()
    if not supabase:
        raise HTTPException(status_code=500, detail="Supabase client is not configured")
    return supabase


@router.get("/status", response_model=ChatStatusResponse, operation_id="chat_status")
async def chat_status(user_id: str = Depends(get_current_user_id)):
    supabase = _require_supabase()
    try:
        data = load_household_finance_data(supabase, user_id)
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc

    me_count = sum(1 for e in data.expenses if e.get("owner") != "partner")
    partner_count = sum(1 for e in data.expenses if e.get("owner") == "partner")
    return ChatStatusResponse(
        configured=bool(os.getenv("OPENAI_API_KEY")),
        model=get_chat_model_name(),
        expense_count=len(data.expenses),
        me_expense_count=me_count,
        partner_expense_count=partner_count,
        pending_captures_count=data.pending_captures_count,
        connected_owners=data.connected_owners,
    )


@router.post("/ask", response_model=ChatAnswer, operation_id="chat_ask")
async def chat_ask(
    payload: ChatAskRequest,
    user_id: str = Depends(get_current_user_id),
):
    supabase = _require_supabase()
    try:
        data = load_household_finance_data(supabase, user_id)
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc

    with logfire.span(
        "finance chat ask",
        user_id=user_id,
        history_len=len(payload.history),
        expense_count=len(data.expenses),
    ):
        try:
            answer = await ask_finance_agent(
                payload.message,
                payload.history,
                data,
                agent=finance_chat_agent,
            )
        except Exception as exc:
            raise HTTPException(
                status_code=503,
                detail={"code": "LLM_UNAVAILABLE", "message": str(exc)},
            ) from exc

        logfire.info(
            "finance chat answered using {tools}",
            tools=answer.tools_used,
            pending_captures=answer.pending_captures_count,
        )
        return answer
