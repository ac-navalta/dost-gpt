"""Reciprocal Rank Fusion (RRF) and same-program near-duplicate deduplication."""

from __future__ import annotations

import re
import uuid
from collections.abc import Sequence

from dostgpt.retrieval.schemas import RetrievedChunk

_WORD_RE = re.compile(r"[a-z0-9]+")


def reciprocal_rank_fusion(
    dense_results: Sequence[RetrievedChunk],
    sparse_results: Sequence[RetrievedChunk],
    *,
    k: int = 60,
    dense_weight: float = 1.0,
    sparse_weight: float = 1.0,
    top_n: int | None = None,
) -> list[RetrievedChunk]:
    """Fuse dense and sparse rankings via scale-invariant Reciprocal Rank Fusion.

    Formula: RRF(d) = w_dense / (k + rank_dense(d)) + w_sparse / (k + rank_sparse(d))
    """
    fused: dict[uuid.UUID, RetrievedChunk] = {}
    scores: dict[uuid.UUID, float] = {}

    for rank, chunk in enumerate(dense_results, start=1):
        cid = chunk.chunk_id
        contrib = dense_weight / (k + rank)
        scores[cid] = scores.get(cid, 0.0) + contrib
        existing = fused.get(cid)
        base = existing if existing is not None else chunk
        fused[cid] = base.with_scores(dense_rank=rank, dense_score=chunk.dense_score)

    for rank, chunk in enumerate(sparse_results, start=1):
        cid = chunk.chunk_id
        contrib = sparse_weight / (k + rank)
        scores[cid] = scores.get(cid, 0.0) + contrib
        existing = fused.get(cid)
        base = existing if existing is not None else chunk
        fused[cid] = base.with_scores(sparse_rank=rank, sparse_score=chunk.sparse_score)

    ranked_ids = sorted(
        scores.keys(),
        key=lambda cid: (
            scores[cid],
            fused[cid].dense_score or 0.0,
            fused[cid].sparse_score or 0.0,
        ),
        reverse=True,
    )

    ordered = [fused[cid].with_scores(rrf_score=round(scores[cid], 6)) for cid in ranked_ids]
    return ordered[:top_n] if top_n is not None else ordered


def _token_set(text: str) -> set[str]:
    return set(_WORD_RE.findall(text.lower()))


def deduplicate_near_duplicates(
    chunks: Sequence[RetrievedChunk],
    *,
    top_n: int,
    jaccard_threshold: float = 0.85,
) -> list[RetrievedChunk]:
    """Remove near-duplicate chunks within the same program (e.g., webpage + PDF mirror)."""
    selected: list[RetrievedChunk] = []
    selected_tokens: list[tuple[str, set[str]]] = []
    deferred: list[RetrievedChunk] = []

    for chunk in chunks:
        if len(selected) >= top_n:
            break
        tokens = _token_set(chunk.content)
        is_dup = False
        if len(tokens) >= 12:
            for prev_prog, prev_tokens in selected_tokens:
                if prev_prog != chunk.program:
                    continue
                union = len(tokens | prev_tokens)
                if union and (len(tokens & prev_tokens) / union) >= jaccard_threshold:
                    is_dup = True
                    break
        if is_dup:
            deferred.append(chunk)
        else:
            selected.append(chunk)
            selected_tokens.append((chunk.program, tokens))

    # Only backfill if deduplication left fewer than top_n items
    for chunk in deferred:
        if len(selected) >= top_n:
            break
        selected.append(chunk)

    return selected
