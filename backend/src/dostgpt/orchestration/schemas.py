"""Typed contracts for query planning, conversation history, and orchestration."""

from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, Field

IntentType = Literal["chitchat", "scholarship_qa", "comparison", "catalog", "out_of_scope"]
ResponseLanguage = Literal["en", "taglish", "cebuano", "hiligaynon", "ilocano", "other_ph"]


class ChatMessage(BaseModel):
    """One turn in a multi-turn conversation."""

    role: Literal["user", "assistant"]
    content: str = Field(min_length=1, max_length=12_000)


class QueryPlan(BaseModel):
    """Structured execution plan controlling retrieval filters, sub-queries, and routing."""

    intent: IntentType
    standalone_query: str = Field(
        description="Self-contained search query with conversation references resolved."
    )
    sub_queries: list[str] = Field(
        default_factory=list,
        description="Focused sub-queries for comparison intents (empty for single lookup).",
    )
    target_programs: list[str] = Field(
        default_factory=list,
        description="DOST-SEI program keys to filter on (empty means search all programs).",
    )
    academic_year: str | None = Field(
        default=None,
        description="Explicit cycle/year requested by the user (e.g., '2026', '2027-2028').",
    )
    include_historical: bool = Field(
        default=False,
        description="True only when comparing across years or asking about historical changes.",
    )
    response_language: ResponseLanguage = Field(
        default="en",
        description="Target conversational language matching the user's latest message.",
    )
    direct_reply: str | None = Field(
        default=None,
        description=(
            "Short contextual conversational reply emitted by the Tier-2 planner for open-ended "
            "non-factual chitchat turns (e.g., 'Let me think', 'Are you there?')."
        ),
    )
    planner_mode: Literal["fast_path", "llm_planner", "fallback"] = "fast_path"
