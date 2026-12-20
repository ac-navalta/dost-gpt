"""Pydantic API DTO schemas forming the strict JSON contract with Next.js frontend."""

from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, Field

from dostgpt.core.config import ThinkingLevelName
from dostgpt.orchestration.schemas import ChatMessage


class ChatRequest(BaseModel):
    question: str = Field(min_length=1, max_length=1500)
    history: list[ChatMessage] = Field(default_factory=list, max_length=20)
    program: str | None = Field(
        default=None,
        pattern=r"^[a-z0-9_]{1,32}$",
        description="Optional DOST-SEI program filter key (e.g., 'ugs', 'jlss', 'asthrdp').",
    )
    session_id: str | None = Field(default=None, max_length=64, pattern=r"^[A-Za-z0-9_-]{1,64}$")
    bypass_cache: bool = Field(
        default=False,
        description="When true (e.g. user clicked Regenerate), skip the single-turn FAQ cache.",
    )
    thinking_level: ThinkingLevelName | None = Field(
        default=None,
        description=(
            "Optional Gemini thinking effort level "
            "('minimal' | 'low' | 'medium' | 'high' | 'xhigh')."
        ),
    )


class SourceDTO(BaseModel):
    index: int
    chunk_id: str
    program: str
    program_name: str
    title: str
    section_path: str
    doc_type: str
    url: str
    academic_year: str | None
    is_current: bool
    last_verified_at: str
    excerpt: str
    rrf_score: float
    rerank_score: float | None
    cited: bool = False


class ChatResponse(BaseModel):
    trace_id: str
    answer: str
    intent: str
    abstained: bool
    blocked_reason: str | None
    model: str
    prompt_version: str
    resolved_query: str
    target_programs: list[str]
    academic_year: str | None
    sources: list[SourceDTO]
    valid_citations: list[int]
    invalid_citations: list[int]
    top_relevance_score: float
    retrieval_ms: float
    total_ms: float
    prompt_tokens: int
    output_tokens: int


class FeedbackRequest(BaseModel):
    trace_id: str
    feedback: Literal[-1, 1]


class FeedbackResponse(BaseModel):
    recorded: bool


class ProgramInfo(BaseModel):
    key: str
    name: str
    base_url: str


class HealthResponse(BaseModel):
    status: Literal["ok", "degraded"]
    database: Literal["up", "down"]
    model: str
    prompt_version: str


class CorpusStatusResponse(BaseModel):
    active_documents: int
    total_versions: int
    active_chunks: int
    last_ingestion_at: str | None
    last_ingestion_status: str | None


class TelemetrySummaryResponse(BaseModel):
    status: Literal["ok", "degraded"]
    model: str
    prompt_version: str
    total_requests: int = 0
    abstention_rate: float = 0.0
    avg_latency_ms: float = 0.0
    avg_retrieval_ms: float = 0.0
    thumbs_up: int = 0
    thumbs_down: int = 0
    intent_counts: dict[str, int] = Field(default_factory=dict)
    model_counts: dict[str, int] = Field(default_factory=dict)
    corpus: CorpusStatusResponse
