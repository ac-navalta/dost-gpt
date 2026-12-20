"""Pluggable Stage-2 Reranker backends (Gemini listwise structured scoring + RRF fallback)."""

from __future__ import annotations

import logging
from collections.abc import Sequence
from typing import Protocol

from google.genai import types
from pydantic import BaseModel, Field

from dostgpt.core.gemini import generate_with_fallback
from dostgpt.orchestration.cache import TTLCache
from dostgpt.retrieval.fusion import deduplicate_near_duplicates
from dostgpt.retrieval.schemas import RetrievedChunk

logger = logging.getLogger(__name__)

_RERANK_CACHE: TTLCache[tuple[str, tuple[str, ...]], dict[int, float]] = TTLCache(
    maxsize=256,
    ttl_seconds=900.0,
)


class Reranker(Protocol):
    """Protocol implemented by all Stage-2 rerankers."""

    name: str

    def rerank(
        self,
        query: str,
        candidates: Sequence[RetrievedChunk],
        *,
        top_n: int,
    ) -> list[RetrievedChunk]: ...


class PassthroughReranker:
    """Deterministic Stage-2 baseline preserving RRF rank order (zero API cost)."""

    name: str = "rrf_only"

    def rerank(
        self,
        query: str,
        candidates: Sequence[RetrievedChunk],
        *,
        top_n: int,
    ) -> list[RetrievedChunk]:
        _ = query
        if not candidates:
            return []
        max_rrf = max(c.rrf_score for c in candidates) or 1.0
        scored = [
            c.with_scores(
                rerank_score=round(
                    min(1.0, (0.65 * (c.dense_score or 0.0)) + (0.35 * (c.rrf_score / max_rrf))),
                    4,
                )
            )
            for c in candidates
        ]
        return deduplicate_near_duplicates(scored, top_n=top_n)


class _ScoredItem(BaseModel):
    idx: int = Field(description="1-based index of the candidate passage")
    score: float = Field(ge=0.0, le=1.0, description="Relevance to query from 0.0 to 1.0")


class _RerankResponse(BaseModel):
    scores: list[_ScoredItem]


_RERANK_SYSTEM_PROMPT = """You are a strict relevance judge for DOST-SEI scholarship search.
Given a user query and numbered candidate passages, score EACH passage's relevance to answering
the query on a calibrated 0.0 to 1.0 scale:
- 0.90–1.00: Directly and completely answers the query for the exact program/cycle requested.
- 0.65–0.89: Strongly relevant, contains key facts or partial answer for the right program.
- 0.35–0.64: Loosely related topic or mentions the program without answering the question.
- 0.00–0.34: Wrong scholarship program, unrelated topic, or cannot help answer the query.

Pay strict attention to program boundaries (UGS vs JLSS vs BEST for IP vs ASTHRDP vs ERDT vs
CBPSME vs STRAND vs FGS) and academic years/dates."""


def _call_gemini_reranker(prompt: str) -> _RerankResponse:
    response, _model = generate_with_fallback(
        contents=prompt,
        utility=True,
        config=types.GenerateContentConfig(
            system_instruction=_RERANK_SYSTEM_PROMPT,
            response_mime_type="application/json",
            response_schema=_RerankResponse,
            max_output_tokens=4096,
            thinking_config=types.ThinkingConfig(thinking_level=types.ThinkingLevel.MINIMAL),
        ),
    )
    if not response.text:
        raise RuntimeError("Empty response from Gemini reranker")
    return _RerankResponse.model_validate_json(response.text)


class GeminiListwiseReranker:
    """Single-call listwise reranker powered by Gemini structured JSON output.

    Evaluates top-M RRF candidates jointly in one lightweight call with zero local
    GPU/PyTorch RAM overhead, and gracefully falls back to RRF on API errors.
    """

    name: str = "gemini_listwise"

    def __init__(self, *, max_candidates: int = 12, max_chars_per_passage: int = 2400) -> None:
        self.max_candidates = max_candidates
        self.max_chars_per_passage = max_chars_per_passage
        self._fallback = PassthroughReranker()

    def rerank(
        self,
        query: str,
        candidates: Sequence[RetrievedChunk],
        *,
        top_n: int,
    ) -> list[RetrievedChunk]:
        if not candidates:
            return []

        window = list(candidates[: self.max_candidates])
        cache_key = (
            " ".join(query.strip().lower().split()),
            tuple(str(c.chunk_id) for c in window),
        )
        score_map = _RERANK_CACHE.get(cache_key)
        if score_map is None:
            passages = []
            for idx, c in enumerate(window, start=1):
                snippet = c.contextual_text[: self.max_chars_per_passage]
                passages.append(
                    f"[{idx}] Program={c.program} | Cycle={c.academic_year or 'evergreen'} | "
                    f"Current={c.is_current}\n{snippet}"
                )

            prompt = f"Query: {query}\n\nCandidate Passages:\n\n" + "\n\n---\n\n".join(passages)
            try:
                parsed = _call_gemini_reranker(prompt)
            except Exception as exc:
                logger.warning("Gemini reranker failed (%s); falling back to RRF order", exc)
                return self._fallback.rerank(query, candidates, top_n=top_n)

            score_map = {item.idx: item.score for item in parsed.scores}
            _RERANK_CACHE.set(cache_key, score_map)

        scored: list[RetrievedChunk] = []
        for idx, cand in enumerate(window, start=1):
            llm_score = score_map.get(idx, 0.0)
            scored.append(cand.with_scores(rerank_score=round(llm_score, 4)))

        scored.sort(key=lambda c: (c.rerank_score or 0.0, c.rrf_score), reverse=True)
        return deduplicate_near_duplicates(scored, top_n=top_n)
