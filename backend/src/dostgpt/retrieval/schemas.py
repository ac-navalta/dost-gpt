"""Data contracts for hybrid retrieval, filtering, fusion, and reranking."""

from __future__ import annotations

import uuid
from dataclasses import dataclass, replace
from datetime import datetime


@dataclass(frozen=True, slots=True)
class RetrievalFilter:
    """Push-down SQL filters applied atomically during dense and sparse search."""

    programs: tuple[str, ...] = ()
    academic_year: str | None = None
    include_historical: bool = False
    doc_types: tuple[str, ...] = ()
    include_portal_fallback: bool = True


@dataclass(frozen=True, slots=True)
class RetrievedChunk:
    """One retrieved chunk carrying full provenance and multi-stage scoring telemetry."""

    chunk_id: uuid.UUID
    document_id: uuid.UUID
    document_version_id: uuid.UUID
    chunk_index: int
    program: str
    program_name: str
    doc_type: str
    title: str
    section_path: str
    url: str
    academic_year: str | None
    is_current: bool
    valid_from: datetime
    last_verified_at: datetime
    content: str
    contextual_text: str
    dense_rank: int | None = None
    dense_score: float | None = None
    sparse_rank: int | None = None
    sparse_score: float | None = None
    rrf_score: float = 0.0
    rerank_score: float | None = None

    def with_scores(
        self,
        *,
        dense_rank: int | None = None,
        dense_score: float | None = None,
        sparse_rank: int | None = None,
        sparse_score: float | None = None,
        rrf_score: float | None = None,
        rerank_score: float | None = None,
    ) -> RetrievedChunk:
        """Return a copy with updated scoring metadata (immutable dataclass pattern)."""
        return replace(
            self,
            dense_rank=dense_rank if dense_rank is not None else self.dense_rank,
            dense_score=dense_score if dense_score is not None else self.dense_score,
            sparse_rank=sparse_rank if sparse_rank is not None else self.sparse_rank,
            sparse_score=sparse_score if sparse_score is not None else self.sparse_score,
            rrf_score=rrf_score if rrf_score is not None else self.rrf_score,
            rerank_score=rerank_score if rerank_score is not None else self.rerank_score,
        )


@dataclass(frozen=True, slots=True)
class RetrievalResult:
    """Complete output of two-stage hybrid retrieval including stage telemetry."""

    chunks: list[RetrievedChunk]
    dense_count: int
    sparse_count: int
    fused_count: int
    reranker_used: str
    top_relevance_score: float
    latency_ms: float
