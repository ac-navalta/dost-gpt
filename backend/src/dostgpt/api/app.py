"""Production FastAPI application with SSE streaming, CORS, rate limiting, and LLMOps tracing."""

from __future__ import annotations

import json
import logging
import threading
import time
import uuid
from collections import deque
from collections.abc import Awaitable, Callable, Iterator
from typing import Any

from fastapi import FastAPI, HTTPException, Request, Response
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import StreamingResponse
from sqlalchemy import text

from dostgpt.api.schemas import (
    ChatRequest,
    ChatResponse,
    CorpusStatusResponse,
    FeedbackRequest,
    FeedbackResponse,
    HealthResponse,
    ProgramInfo,
    SourceDTO,
    TelemetrySummaryResponse,
)
from dostgpt.core.config import get_settings
from dostgpt.core.logging import configure_logging
from dostgpt.db.repositories import TraceRepository
from dostgpt.db.session import get_session
from dostgpt.generation.prompts import PROMPT_VERSION
from dostgpt.guardrails.input_guard import redact_pii
from dostgpt.ingestion.sites import SITES
from dostgpt.pipeline import answer_question, serialize_source_public, stream_question

logger = logging.getLogger(__name__)


_GENERATION_UNAVAILABLE_MSG = (
    "The AI service is temporarily unavailable or rate-limited. Please try again in a few seconds."
)


class _SlidingWindowRateLimiter:
    """In-memory per-IP sliding-window rate limiter protecting free-tier API quotas."""

    def __init__(self, *, max_requests: int = 20, window_seconds: float = 60.0) -> None:
        self._max_requests = max_requests
        self._window_seconds = window_seconds
        self._hits: dict[str, deque[float]] = {}
        self._lock = threading.Lock()

    def allow(self, key: str) -> bool:
        now = time.monotonic()
        cutoff = now - self._window_seconds
        with self._lock:
            bucket = self._hits.get(key)
            if bucket is not None:
                while bucket and bucket[0] <= cutoff:
                    bucket.popleft()
                if not bucket:
                    del self._hits[key]
                    bucket = None
            if bucket is None:
                if len(self._hits) >= 1024:
                    stale = [k for k, q in self._hits.items() if not q or q[-1] <= cutoff]
                    for k in stale:
                        del self._hits[k]
                bucket = deque()
                self._hits[key] = bucket
            if len(bucket) >= self._max_requests:
                return False
            bucket.append(now)
            return True


_rate_limiter = _SlidingWindowRateLimiter(max_requests=20, window_seconds=60.0)
_feedback_limiter = _SlidingWindowRateLimiter(max_requests=30, window_seconds=60.0)
_read_limiter = _SlidingWindowRateLimiter(max_requests=60, window_seconds=60.0)


def _client_ip(request: Request) -> str:
    forwarded = request.headers.get("x-forwarded-for")
    if forwarded:
        return forwarded.split(",")[0].strip()[:64] or "unknown"
    return (request.client.host if request.client else "unknown")[:64]


def _persist_trace_safe(
    *,
    trace_id: str,
    session_id: str | None,
    raw_question: str,
    resolved_query: str,
    intent: str,
    abstained: bool,
    blocked_reason: str | None,
    model: str,
    prompt_version: str,
    target_programs: list[str],
    academic_year: str | None,
    top_relevance_score: float,
    valid_citation_count: int,
    invalid_citation_count: int,
    retrieval_ms: float,
    total_ms: float,
    prompt_tokens: int,
    output_tokens: int,
) -> None:
    """Write PII-redacted LLMOps trace without ever failing the user's response."""
    try:
        with get_session() as db:
            TraceRepository(db).log_trace(
                trace_id=uuid.UUID(trace_id),
                session_id=session_id,
                redacted_query=redact_pii(raw_question[:1500]),
                resolved_query=redact_pii(resolved_query[:1500]),
                intent=intent,
                abstained=abstained,
                blocked_reason=blocked_reason,
                model=model,
                prompt_version=prompt_version,
                target_programs=target_programs,
                academic_year=academic_year,
                top_relevance_score=top_relevance_score,
                valid_citation_count=valid_citation_count,
                invalid_citation_count=invalid_citation_count,
                retrieval_ms=retrieval_ms,
                total_ms=total_ms,
                prompt_tokens=prompt_tokens,
                output_tokens=output_tokens,
            )
    except Exception as exc:
        logger.warning("Failed to persist chat trace %s: %s", trace_id, exc)


def create_app() -> FastAPI:
    configure_logging()
    settings = get_settings()

    app = FastAPI(
        title="DOST-GPT v3 API",
        version="0.3.0",
        description="Production hybrid RAG API for official DOST-SEI scholarship programs.",
    )

    origins = [o.strip() for o in settings.cors_origins.split(",") if o.strip()]
    app.add_middleware(
        CORSMiddleware,
        allow_origins=origins or ["http://localhost:3000"],
        allow_credentials=False,
        allow_methods=["GET", "POST", "OPTIONS"],
        allow_headers=["Content-Type", "Accept"],
    )

    @app.middleware("http")
    async def add_security_headers(
        request: Request,
        call_next: Callable[[Request], Awaitable[Response]],
    ) -> Response:
        response = await call_next(request)
        response.headers.setdefault("X-Content-Type-Options", "nosniff")
        response.headers.setdefault("X-Frame-Options", "DENY")
        response.headers.setdefault("Referrer-Policy", "strict-origin-when-cross-origin")
        response.headers.setdefault(
            "Permissions-Policy",
            "camera=(), microphone=(), geolocation=()",
        )
        response.headers.setdefault(
            "Strict-Transport-Security",
            "max-age=31536000; includeSubDomains",
        )
        return response

    @app.get("/api/v1/health", response_model=HealthResponse)
    def health() -> HealthResponse:
        db_ok = True
        try:
            with get_session() as db:
                db.execute(text("SELECT 1"))
        except Exception:
            db_ok = False
        return HealthResponse(
            status="ok" if db_ok else "degraded",
            database="up" if db_ok else "down",
            model=settings.gemini_chat_model,
            prompt_version=PROMPT_VERSION,
        )

    @app.get("/api/v1/programs", response_model=list[ProgramInfo])
    def list_programs() -> list[ProgramInfo]:
        return [ProgramInfo(key=s.key, name=s.name, base_url=s.base_url) for s in SITES]

    @app.get("/api/v1/corpus/status", response_model=CorpusStatusResponse)
    def corpus_status() -> CorpusStatusResponse:
        with get_session() as db:
            stats = TraceRepository(db).corpus_status()
        return CorpusStatusResponse.model_validate(stats)

    @app.get("/api/v1/telemetry/summary", response_model=TelemetrySummaryResponse)
    def telemetry_summary(request: Request) -> TelemetrySummaryResponse:
        if not _read_limiter.allow(_client_ip(request)):
            raise HTTPException(
                status_code=429,
                detail="Rate limit exceeded. Please wait a moment before refreshing status.",
            )
        try:
            with get_session() as db:
                summary = TraceRepository(db).telemetry_summary()
            return TelemetrySummaryResponse.model_validate(
                {
                    "status": "ok",
                    "model": settings.gemini_chat_model,
                    "prompt_version": PROMPT_VERSION,
                    **summary,
                }
            )
        except Exception as exc:
            logger.warning("Telemetry summary query failed: %s", exc)
            return TelemetrySummaryResponse(
                status="degraded",
                model=settings.gemini_chat_model,
                prompt_version=PROMPT_VERSION,
                corpus=CorpusStatusResponse(
                    active_documents=0,
                    total_versions=0,
                    active_chunks=0,
                    last_ingestion_at=None,
                    last_ingestion_status=None,
                ),
            )

    @app.post("/api/v1/chat", response_model=ChatResponse)
    def chat(req: ChatRequest, request: Request) -> ChatResponse:
        if not _rate_limiter.allow(_client_ip(request)):
            raise HTTPException(
                status_code=429,
                detail="Rate limit exceeded. Please wait a moment before sending another question.",
            )

        try:
            with get_session() as db:
                res = answer_question(
                    db,
                    req.question,
                    history=req.history,
                    explicit_program=req.program,
                    thinking_level=req.thinking_level,
                    bypass_cache=req.bypass_cache,
                )
        except Exception as exc:
            logger.exception("Synchronous chat failed")
            raise HTTPException(status_code=503, detail=_GENERATION_UNAVAILABLE_MSG) from exc

        _persist_trace_safe(
            trace_id=res.trace_id,
            session_id=req.session_id,
            raw_question=req.question,
            resolved_query=res.resolved_query,
            intent=res.intent,
            abstained=res.abstained,
            blocked_reason=res.blocked_reason,
            model=res.model,
            prompt_version=res.prompt_version,
            target_programs=res.target_programs,
            academic_year=res.academic_year,
            top_relevance_score=res.top_relevance_score,
            valid_citation_count=len(res.valid_citations),
            invalid_citation_count=len(res.invalid_citations),
            retrieval_ms=res.retrieval_ms,
            total_ms=res.total_ms,
            prompt_tokens=res.prompt_tokens,
            output_tokens=res.output_tokens,
        )

        return ChatResponse(
            trace_id=res.trace_id,
            answer=res.answer,
            intent=res.intent,
            abstained=res.abstained,
            blocked_reason=res.blocked_reason,
            model=res.model,
            prompt_version=res.prompt_version,
            resolved_query=res.resolved_query,
            target_programs=res.target_programs,
            academic_year=res.academic_year,
            sources=[SourceDTO(**serialize_source_public(s)) for s in res.sources],
            valid_citations=res.valid_citations,
            invalid_citations=res.invalid_citations,
            top_relevance_score=res.top_relevance_score,
            retrieval_ms=res.retrieval_ms,
            total_ms=res.total_ms,
            prompt_tokens=res.prompt_tokens,
            output_tokens=res.output_tokens,
        )

    @app.post("/api/v1/chat/stream")
    def chat_stream(req: ChatRequest, request: Request) -> StreamingResponse:
        if not _rate_limiter.allow(_client_ip(request)):
            raise HTTPException(
                status_code=429,
                detail="Rate limit exceeded. Please wait a moment before sending another question.",
            )

        def _event_generator() -> Iterator[str]:
            meta_snapshot: dict[str, Any] = {}
            done_snapshot: dict[str, Any] = {}
            try:
                with get_session() as db:
                    for event in stream_question(
                        db,
                        req.question,
                        history=req.history,
                        explicit_program=req.program,
                        thinking_level=req.thinking_level,
                        bypass_cache=req.bypass_cache,
                    ):
                        etype = str(event.get("type", "message"))
                        if etype == "meta":
                            meta_snapshot = event
                        elif etype == "done":
                            done_snapshot = event
                        yield f"event: {etype}\ndata: {json.dumps(event)}\n\n"
            except Exception:
                logger.exception("Streaming chat failed")
                err_payload = {"type": "error", "message": _GENERATION_UNAVAILABLE_MSG}
                yield f"event: error\ndata: {json.dumps(err_payload)}\n\n"
                return

            if meta_snapshot and done_snapshot:
                served_model = str(
                    done_snapshot.get("model")
                    or meta_snapshot.get("model")
                    or settings.gemini_chat_model
                )
                _persist_trace_safe(
                    trace_id=str(meta_snapshot.get("trace_id", uuid.uuid4())),
                    session_id=req.session_id,
                    raw_question=req.question,
                    resolved_query=str(meta_snapshot.get("resolved_query", req.question)),
                    intent=str(meta_snapshot.get("intent", "unknown")),
                    abstained=bool(meta_snapshot.get("abstained", False)),
                    blocked_reason=meta_snapshot.get("blocked_reason"),
                    model=served_model,
                    prompt_version=str(meta_snapshot.get("prompt_version", PROMPT_VERSION)),
                    target_programs=list(meta_snapshot.get("target_programs") or []),
                    academic_year=meta_snapshot.get("academic_year"),
                    top_relevance_score=float(meta_snapshot.get("top_relevance_score", 0.0)),
                    valid_citation_count=len(done_snapshot.get("valid_citations") or []),
                    invalid_citation_count=len(done_snapshot.get("invalid_citations") or []),
                    retrieval_ms=float(meta_snapshot.get("retrieval_ms", 0.0)),
                    total_ms=float(done_snapshot.get("total_ms", 0.0)),
                    prompt_tokens=int(done_snapshot.get("prompt_tokens", 0)),
                    output_tokens=int(done_snapshot.get("output_tokens", 0)),
                )

        return StreamingResponse(
            _event_generator(),
            media_type="text/event-stream",
            headers={
                "Cache-Control": "no-cache",
                "Connection": "keep-alive",
                "X-Accel-Buffering": "no",
            },
        )

    @app.post("/api/v1/feedback", response_model=FeedbackResponse)
    def feedback(req: FeedbackRequest, request: Request) -> FeedbackResponse:
        if not _feedback_limiter.allow(_client_ip(request)):
            raise HTTPException(
                status_code=429,
                detail="Rate limit exceeded. Please wait a moment before sending feedback.",
            )
        try:
            tid = uuid.UUID(req.trace_id)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail="Invalid trace_id UUID") from exc

        with get_session() as db:
            ok = TraceRepository(db).set_feedback(tid, req.feedback)
        return FeedbackResponse(recorded=ok)

    return app


app = create_app()
