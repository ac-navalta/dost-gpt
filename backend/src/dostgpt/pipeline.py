"""Unified Online RAG Pipeline wiring guardrails, orchestration, retrieval, and generation."""

from __future__ import annotations

import logging
import time
import uuid
from collections.abc import Iterator, Sequence
from dataclasses import asdict, dataclass, field
from typing import Any

from sqlalchemy.orm import Session

from dostgpt.core.config import ThinkingLevelName, get_settings
from dostgpt.core.gemini import is_retryable_gemini_error
from dostgpt.generation.llm import generate_answer, stream_answer
from dostgpt.generation.prompts import (
    PROMPT_VERSION,
    build_system_instruction,
    get_chitchat_response,
    get_out_of_scope_response,
)
from dostgpt.guardrails.input_guard import check_input, redact_pii
from dostgpt.guardrails.output_guard import (
    build_abstention_message,
    sanitize_markdown_output,
    should_abstain,
    verify_citations,
)
from dostgpt.orchestration.cache import TTLCache
from dostgpt.orchestration.memory import sanitize_history
from dostgpt.orchestration.planner import plan_query
from dostgpt.orchestration.schemas import ChatMessage, QueryPlan
from dostgpt.retrieval.fusion import deduplicate_near_duplicates, reciprocal_rank_fusion
from dostgpt.retrieval.reranker import PassthroughReranker
from dostgpt.retrieval.schemas import RetrievalFilter, RetrievalResult, RetrievedChunk
from dostgpt.retrieval.search import (
    QueryEmbedFn,
    default_query_embedder,
    get_default_reranker,
    hybrid_retrieve,
    retrieve_program_catalog,
)

logger = logging.getLogger(__name__)

# Bounded TTL cache for verified single-turn FAQ responses (protects free-tier quota & slashes TTFT)
_FAQ_CACHE: TTLCache[tuple[str, str, str], RAGResponse] = TTLCache(maxsize=128, ttl_seconds=600.0)


def clear_response_cache() -> None:
    """Clear the in-memory single-turn FAQ response cache."""
    _FAQ_CACHE.clear()


def _faq_cache_key(
    sanitized_query: str,
    explicit_program: str | None,
    thinking_level: str,
) -> tuple[str, str, str]:
    normalized = " ".join(sanitized_query.strip().lower().split())
    return (normalized, (explicit_program or "").strip().lower(), thinking_level.strip().lower())


@dataclass(frozen=True, slots=True)
class SourceCitation:
    """Verified source metadata attached to every RAG answer for UI inspection."""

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
    full_text: str
    rrf_score: float
    rerank_score: float | None
    cited: bool = False


@dataclass(frozen=True, slots=True)
class RAGResponse:
    """Complete synchronous response + end-to-end observability telemetry."""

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
    sources: list[SourceCitation] = field(default_factory=list)
    valid_citations: list[int] = field(default_factory=list)
    invalid_citations: list[int] = field(default_factory=list)
    top_relevance_score: float = 0.0
    retrieval_ms: float = 0.0
    total_ms: float = 0.0
    prompt_tokens: int = 0
    output_tokens: int = 0


def serialize_source_public(s: SourceCitation) -> dict[str, Any]:
    """Serialize a `slots=True` SourceCitation for public API/SSE payloads (omitting full_text)."""
    data = asdict(s)
    data.pop("full_text", None)
    return data


def _to_source_citations(
    chunks: Sequence[RetrievedChunk],
    *,
    cited_indices: set[int] | None = None,
) -> list[SourceCitation]:
    cited = cited_indices or set()
    items: list[SourceCitation] = []
    for idx, c in enumerate(chunks, start=1):
        excerpt = c.content[:420] + ("..." if len(c.content) > 420 else "")
        items.append(
            SourceCitation(
                index=idx,
                chunk_id=str(c.chunk_id),
                program=c.program,
                program_name=c.program_name,
                title=c.title,
                section_path=c.section_path,
                doc_type=c.doc_type,
                url=c.url,
                academic_year=c.academic_year,
                is_current=c.is_current,
                last_verified_at=c.last_verified_at.date().isoformat(),
                excerpt=excerpt,
                full_text=c.content,
                rrf_score=c.rrf_score,
                rerank_score=c.rerank_score,
                cited=idx in cited,
            )
        )
    return items


def _execute_retrieval(
    session: Session,
    plan: QueryPlan,
    *,
    embed_query_fn: QueryEmbedFn,
) -> RetrievalResult:
    settings = get_settings()
    reranker = get_default_reranker(settings.reranker_backend)

    # Broad catalog intent: pull 1 canonical overview chunk per active scholarship program
    if plan.intent == "catalog":
        catalog = retrieve_program_catalog(session)
        if catalog.chunks:
            return catalog

    # Multi-query fan-out for comparison intents: Stage-1 RRF per branch + ONE joint Stage-2 rerank
    if plan.intent == "comparison" and len(plan.sub_queries) >= 2:
        t0 = time.perf_counter()
        stage1_passthrough = PassthroughReranker()
        branch_lists: list[list[RetrievedChunk]] = []
        dense_total = 0
        sparse_total = 0
        for idx, sub_q in enumerate(plan.sub_queries[:3]):
            branch_prog = (plan.target_programs[idx],) if idx < len(plan.target_programs) else ()
            branch_res = hybrid_retrieve(
                session,
                sub_q,
                filters=RetrievalFilter(
                    programs=branch_prog,
                    academic_year=plan.academic_year,
                    include_historical=plan.include_historical,
                ),
                dense_k=max(12, settings.retrieval_dense_k // 2),
                sparse_k=max(12, settings.retrieval_sparse_k // 2),
                rrf_k=settings.retrieval_rrf_k,
                top_n=6,
                embed_query_fn=embed_query_fn,
                reranker=stage1_passthrough,
            )
            dense_total += branch_res.dense_count
            sparse_total += branch_res.sparse_count
            branch_lists.append(branch_res.chunks)

        # Round-robin interleave across branches so every compared program enters the rerank window
        pool: list[RetrievedChunk] = []
        seen_ids: set[uuid.UUID] = set()
        max_len = max((len(b) for b in branch_lists), default=0)
        for slot in range(max_len):
            for b in branch_lists:
                if slot < len(b) and b[slot].chunk_id not in seen_ids:
                    seen_ids.add(b[slot].chunk_id)
                    pool.append(b[slot])
                    if len(pool) >= 12:
                        break
            if len(pool) >= 12:
                break

        reranked = reranker.rerank(plan.standalone_query, pool, top_n=len(pool)) if pool else []
        budget = settings.retrieval_top_n + 2

        # Guarantee balanced representation (up to 2 qualifying chunks per target program first)
        balanced: list[RetrievedChunk] = []
        picked_ids: set[uuid.UUID] = set()
        for prog in plan.target_programs[:3]:
            prog_hits = [
                c
                for c in reranked
                if c.program == prog
                and c.chunk_id not in picked_ids
                and (c.rerank_score or 0.0) >= settings.abstention_threshold
            ]
            for c in prog_hits[:2]:
                picked_ids.add(c.chunk_id)
                balanced.append(c)
        for c in reranked:
            if c.chunk_id not in picked_ids:
                picked_ids.add(c.chunk_id)
                balanced.append(c)

        merged = deduplicate_near_duplicates(balanced, top_n=budget)
        top_score = max((c.rerank_score or 0.0) for c in merged) if merged else 0.0
        elapsed = round((time.perf_counter() - t0) * 1000, 1)
        return RetrievalResult(
            chunks=merged,
            dense_count=dense_total,
            sparse_count=sparse_total,
            fused_count=len(pool),
            reranker_used=reranker.name,
            top_relevance_score=round(top_score, 4),
            latency_ms=elapsed,
        )

    return hybrid_retrieve(
        session,
        plan.standalone_query,
        filters=RetrievalFilter(
            programs=tuple(plan.target_programs),
            academic_year=plan.academic_year,
            include_historical=plan.include_historical,
        ),
        dense_k=settings.retrieval_dense_k,
        sparse_k=settings.retrieval_sparse_k,
        rrf_k=settings.retrieval_rrf_k,
        top_n=settings.retrieval_top_n,
        embed_query_fn=embed_query_fn,
        reranker=reranker,
    )


def answer_question(
    session: Session,
    question: str,
    *,
    history: Sequence[ChatMessage] = (),
    explicit_program: str | None = None,
    thinking_level: ThinkingLevelName | None = None,
    use_llm_planner: bool = True,
    bypass_cache: bool = False,
    embed_query_fn: QueryEmbedFn = default_query_embedder,
) -> RAGResponse:
    """Run the full defense-in-depth RAG pipeline synchronously."""
    t_start = time.perf_counter()
    trace_id = str(uuid.uuid4())
    settings = get_settings()
    effective_thinking: ThinkingLevelName = thinking_level or settings.gemini_chat_thinking_level

    # 1. Deterministic Input Guardrails
    guard = check_input(question)
    if not guard.allowed:
        return RAGResponse(
            trace_id=trace_id,
            answer=guard.refusal_message or "Invalid request.",
            intent="blocked",
            abstained=True,
            blocked_reason=guard.reason,
            model="guardrail",
            prompt_version=PROMPT_VERSION,
            resolved_query=redact_pii(question[:200]),
            target_programs=[],
            academic_year=None,
            total_ms=round((time.perf_counter() - t_start) * 1000, 1),
        )

    # 2. Sanitize In-Session History + Single-Turn FAQ Cache Lookup
    clean_history = sanitize_history(history)
    cache_eligible = (
        not clean_history and use_llm_planner and embed_query_fn is default_query_embedder
    )
    cache_key = _faq_cache_key(guard.sanitized_query, explicit_program, effective_thinking)
    if cache_eligible and not bypass_cache:
        cached = _FAQ_CACHE.get(cache_key)
        if cached is not None:
            return RAGResponse(
                trace_id=trace_id,
                answer=cached.answer,
                intent=cached.intent,
                abstained=False,
                blocked_reason=None,
                model=cached.model,
                prompt_version=PROMPT_VERSION,
                resolved_query=cached.resolved_query,
                target_programs=list(cached.target_programs),
                academic_year=cached.academic_year,
                sources=list(cached.sources),
                valid_citations=list(cached.valid_citations),
                invalid_citations=[],
                top_relevance_score=cached.top_relevance_score,
                retrieval_ms=0.0,
                total_ms=round((time.perf_counter() - t_start) * 1000, 1),
                prompt_tokens=0,
                output_tokens=0,
            )

    recent_replies = [m.content for m in clean_history if m.role == "assistant"]
    plan = plan_query(
        guard.sanitized_query,
        history=clean_history,
        explicit_program=explicit_program,
        use_llm=use_llm_planner,
    )
    response_language = plan.response_language

    if plan.intent == "chitchat":
        cleaned_direct = (
            sanitize_markdown_output(plan.direct_reply).strip() if plan.direct_reply else ""
        )
        chitchat_msg = cleaned_direct or get_chitchat_response(
            response_language,
            guard.sanitized_query,
            recent_replies=recent_replies,
        )
        return RAGResponse(
            trace_id=trace_id,
            answer=chitchat_msg,
            intent="chitchat",
            abstained=False,
            blocked_reason=None,
            model=plan.planner_mode,
            prompt_version=PROMPT_VERSION,
            resolved_query=plan.standalone_query,
            target_programs=plan.target_programs,
            academic_year=None,
            total_ms=round((time.perf_counter() - t_start) * 1000, 1),
        )

    if plan.intent == "out_of_scope":
        return RAGResponse(
            trace_id=trace_id,
            answer=get_out_of_scope_response(response_language, recent_replies=recent_replies),
            intent="out_of_scope",
            abstained=True,
            blocked_reason="out_of_scope",
            model="router",
            prompt_version=PROMPT_VERSION,
            resolved_query=plan.standalone_query,
            target_programs=[],
            academic_year=None,
            total_ms=round((time.perf_counter() - t_start) * 1000, 1),
        )

    # 3. Two-Stage Hybrid Retrieval (pgvector + tsvector -> RRF -> Rerank)
    retrieval = _execute_retrieval(session, plan, embed_query_fn=embed_query_fn)

    # 4. Deterministic Abstention Gate
    if should_abstain(retrieval, threshold=settings.abstention_threshold):
        return RAGResponse(
            trace_id=trace_id,
            answer=build_abstention_message(
                plan.standalone_query,
                target_programs=plan.target_programs,
                recent_replies=recent_replies,
            ),
            intent=plan.intent,
            abstained=True,
            blocked_reason="low_retrieval_confidence",
            model="abstention_gate",
            prompt_version=PROMPT_VERSION,
            resolved_query=plan.standalone_query,
            target_programs=plan.target_programs,
            academic_year=plan.academic_year,
            sources=_to_source_citations(retrieval.chunks),
            top_relevance_score=retrieval.top_relevance_score,
            retrieval_ms=retrieval.latency_ms,
            total_ms=round((time.perf_counter() - t_start) * 1000, 1),
        )

    # 5. Grounded Generation (Gemini Helium) + Citation Verification
    system_instruction = build_system_instruction(
        retrieval.chunks,
        response_language=response_language,
        intent=plan.intent,
        query=plan.standalone_query,
    )
    gen = generate_answer(
        system_instruction=system_instruction,
        question=guard.sanitized_query,
        history=clean_history,
        thinking_level=effective_thinking,
    )
    cit_report = verify_citations(gen.text, num_sources=len(retrieval.chunks))
    sources = _to_source_citations(retrieval.chunks, cited_indices=set(cit_report.valid_citations))

    response_obj = RAGResponse(
        trace_id=trace_id,
        answer=cit_report.cleaned_answer,
        intent=plan.intent,
        abstained=False,
        blocked_reason=None,
        model=gen.model,
        prompt_version=PROMPT_VERSION,
        resolved_query=plan.standalone_query,
        target_programs=plan.target_programs,
        academic_year=plan.academic_year,
        sources=sources,
        valid_citations=cit_report.valid_citations,
        invalid_citations=cit_report.invalid_citations,
        top_relevance_score=retrieval.top_relevance_score,
        retrieval_ms=retrieval.latency_ms,
        total_ms=round((time.perf_counter() - t_start) * 1000, 1),
        prompt_tokens=gen.prompt_tokens,
        output_tokens=gen.output_tokens,
    )
    if cache_eligible and cit_report.has_grounded_citations:
        _FAQ_CACHE.set(cache_key, response_obj)
    return response_obj


def stream_question(
    session: Session,
    question: str,
    *,
    history: Sequence[ChatMessage] = (),
    explicit_program: str | None = None,
    thinking_level: ThinkingLevelName | None = None,
    use_llm_planner: bool = True,
    bypass_cache: bool = False,
    embed_query_fn: QueryEmbedFn = default_query_embedder,
) -> Iterator[dict[str, Any]]:
    """Yield structured SSE event dicts: 'meta', 'token', and 'done'."""
    t_start = time.perf_counter()
    trace_id = str(uuid.uuid4())
    settings = get_settings()
    effective_thinking: ThinkingLevelName = thinking_level or settings.gemini_chat_thinking_level

    guard = check_input(question)
    if not guard.allowed:
        msg = guard.refusal_message or "Invalid request."
        yield {
            "type": "meta",
            "trace_id": trace_id,
            "intent": "blocked",
            "abstained": True,
            "blocked_reason": guard.reason,
            "model": "guardrail",
            "prompt_version": PROMPT_VERSION,
            "resolved_query": redact_pii(question[:200]),
            "target_programs": [],
            "academic_year": None,
            "sources": [],
        }
        yield {"type": "token", "text": msg}
        yield {
            "type": "done",
            "trace_id": trace_id,
            "answer": msg,
            "valid_citations": [],
            "invalid_citations": [],
            "total_ms": round((time.perf_counter() - t_start) * 1000, 1),
            "prompt_tokens": 0,
            "output_tokens": 0,
        }
        return

    clean_history = sanitize_history(history)
    cache_eligible = (
        not clean_history and use_llm_planner and embed_query_fn is default_query_embedder
    )
    cache_key = _faq_cache_key(guard.sanitized_query, explicit_program, effective_thinking)
    if cache_eligible and not bypass_cache:
        cached = _FAQ_CACHE.get(cache_key)
        if cached is not None:
            yield {
                "type": "meta",
                "trace_id": trace_id,
                "intent": cached.intent,
                "abstained": False,
                "blocked_reason": None,
                "model": cached.model,
                "prompt_version": PROMPT_VERSION,
                "resolved_query": cached.resolved_query,
                "target_programs": list(cached.target_programs),
                "academic_year": cached.academic_year,
                "top_relevance_score": cached.top_relevance_score,
                "retrieval_ms": 0.0,
                "sources": [serialize_source_public(s) for s in cached.sources],
            }
            yield {"type": "token", "text": cached.answer}
            yield {
                "type": "done",
                "trace_id": trace_id,
                "model": cached.model,
                "answer": cached.answer,
                "valid_citations": list(cached.valid_citations),
                "invalid_citations": [],
                "total_ms": round((time.perf_counter() - t_start) * 1000, 1),
                "prompt_tokens": 0,
                "output_tokens": 0,
            }
            return

    yield {"type": "status", "stage": "planning", "label": "Understanding your question…"}
    recent_replies = [m.content for m in clean_history if m.role == "assistant"]
    plan = plan_query(
        guard.sanitized_query,
        history=clean_history,
        explicit_program=explicit_program,
        use_llm=use_llm_planner,
    )
    response_language = plan.response_language

    if plan.intent in ("chitchat", "out_of_scope"):
        if plan.intent == "chitchat":
            cleaned_direct = (
                sanitize_markdown_output(plan.direct_reply).strip() if plan.direct_reply else ""
            )
            msg = cleaned_direct or get_chitchat_response(
                response_language,
                guard.sanitized_query,
                recent_replies=recent_replies,
            )
        else:
            msg = get_out_of_scope_response(response_language, recent_replies=recent_replies)
        yield {
            "type": "meta",
            "trace_id": trace_id,
            "intent": plan.intent,
            "abstained": plan.intent == "out_of_scope",
            "blocked_reason": "out_of_scope" if plan.intent == "out_of_scope" else None,
            "model": plan.planner_mode if plan.intent == "chitchat" else "router",
            "prompt_version": PROMPT_VERSION,
            "resolved_query": plan.standalone_query,
            "target_programs": plan.target_programs,
            "academic_year": None,
            "sources": [],
        }
        yield {"type": "token", "text": msg}
        yield {
            "type": "done",
            "trace_id": trace_id,
            "answer": msg,
            "valid_citations": [],
            "invalid_citations": [],
            "total_ms": round((time.perf_counter() - t_start) * 1000, 1),
            "prompt_tokens": 0,
            "output_tokens": 0,
        }
        return

    yield {"type": "status", "stage": "retrieving", "label": "Searching official DOST-SEI docs…"}
    retrieval = _execute_retrieval(session, plan, embed_query_fn=embed_query_fn)
    initial_sources = _to_source_citations(retrieval.chunks)

    if should_abstain(retrieval, threshold=settings.abstention_threshold):
        msg = build_abstention_message(
            plan.standalone_query,
            target_programs=plan.target_programs,
            recent_replies=recent_replies,
        )
        yield {
            "type": "meta",
            "trace_id": trace_id,
            "intent": plan.intent,
            "abstained": True,
            "blocked_reason": "low_retrieval_confidence",
            "model": "abstention_gate",
            "prompt_version": PROMPT_VERSION,
            "resolved_query": plan.standalone_query,
            "target_programs": plan.target_programs,
            "academic_year": plan.academic_year,
            "top_relevance_score": retrieval.top_relevance_score,
            "retrieval_ms": retrieval.latency_ms,
            "sources": [serialize_source_public(s) for s in initial_sources],
        }
        yield {"type": "token", "text": msg}
        yield {
            "type": "done",
            "trace_id": trace_id,
            "answer": msg,
            "valid_citations": [],
            "invalid_citations": [],
            "total_ms": round((time.perf_counter() - t_start) * 1000, 1),
            "prompt_tokens": 0,
            "output_tokens": 0,
        }
        return

    yield {
        "type": "meta",
        "trace_id": trace_id,
        "intent": plan.intent,
        "abstained": False,
        "blocked_reason": None,
        "model": settings.gemini_chat_model,
        "prompt_version": PROMPT_VERSION,
        "resolved_query": plan.standalone_query,
        "target_programs": plan.target_programs,
        "academic_year": plan.academic_year,
        "top_relevance_score": retrieval.top_relevance_score,
        "retrieval_ms": retrieval.latency_ms,
        "sources": [serialize_source_public(s) for s in initial_sources],
    }

    yield {"type": "status", "stage": "generating", "label": "Drafting grounded answer…"}
    system_instruction = build_system_instruction(
        retrieval.chunks,
        response_language=response_language,
        intent=plan.intent,
        query=plan.standalone_query,
    )
    parts: list[str] = []
    prompt_tokens = 0
    output_tokens = 0
    actual_model = settings.gemini_chat_model
    try:
        for delta, p_tok, o_tok, served_model in stream_answer(
            system_instruction=system_instruction,
            question=guard.sanitized_query,
            history=clean_history,
            thinking_level=effective_thinking,
        ):
            actual_model = served_model
            if delta:
                parts.append(delta)
                yield {"type": "token", "text": delta}
            if p_tok:
                prompt_tokens = p_tok
            if o_tok:
                output_tokens = o_tok
        full_text = "".join(parts)
    except Exception as exc:
        if not is_retryable_gemini_error(exc):
            raise
        logger.warning(
            "Mid-stream interruption (%s) after %d chunks; recovering via synchronous fallback",
            type(exc).__name__,
            len(parts),
        )
        gen = generate_answer(
            system_instruction=system_instruction,
            question=guard.sanitized_query,
            history=clean_history,
            thinking_level=effective_thinking,
        )
        if parts:
            yield {"type": "reset"}
        yield {"type": "token", "text": gen.text}
        full_text = gen.text
        actual_model = gen.model
        prompt_tokens = gen.prompt_tokens
        output_tokens = gen.output_tokens
    cit_report = verify_citations(full_text, num_sources=len(retrieval.chunks))
    total_ms = round((time.perf_counter() - t_start) * 1000, 1)
    if cache_eligible and cit_report.has_grounded_citations:
        cited_sources = _to_source_citations(
            retrieval.chunks,
            cited_indices=set(cit_report.valid_citations),
        )
        _FAQ_CACHE.set(
            cache_key,
            RAGResponse(
                trace_id=trace_id,
                answer=cit_report.cleaned_answer,
                intent=plan.intent,
                abstained=False,
                blocked_reason=None,
                model=actual_model,
                prompt_version=PROMPT_VERSION,
                resolved_query=plan.standalone_query,
                target_programs=plan.target_programs,
                academic_year=plan.academic_year,
                sources=cited_sources,
                valid_citations=cit_report.valid_citations,
                invalid_citations=cit_report.invalid_citations,
                top_relevance_score=retrieval.top_relevance_score,
                retrieval_ms=retrieval.latency_ms,
                total_ms=total_ms,
                prompt_tokens=prompt_tokens,
                output_tokens=output_tokens,
            ),
        )
    yield {
        "type": "done",
        "trace_id": trace_id,
        "model": actual_model,
        "answer": cit_report.cleaned_answer,
        "valid_citations": cit_report.valid_citations,
        "invalid_citations": cit_report.invalid_citations,
        "total_ms": total_ms,
        "prompt_tokens": prompt_tokens,
        "output_tokens": output_tokens,
    }


_ = reciprocal_rank_fusion  # exported helper available for future branch fusion upgrades
