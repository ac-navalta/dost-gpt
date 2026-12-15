"""Information Retrieval evaluation metrics: Hit@k, MRR, and NDCG@k."""

from __future__ import annotations

import math
from collections.abc import Sequence


def hit_at_k(relevances: Sequence[int], k: int) -> float:
    """Return 1.0 if at least one relevant item appears in top-k, else 0.0."""
    return 1.0 if any(r > 0 for r in relevances[:k]) else 0.0


def reciprocal_rank(relevances: Sequence[int]) -> float:
    """Return 1 / rank of the first relevant item (1-indexed), or 0.0 if none found."""
    for rank, rel in enumerate(relevances, start=1):
        if rel > 0:
            return 1.0 / rank
    return 0.0


def ndcg_at_k(relevances: Sequence[int], k: int) -> float:
    """Compute Normalized Discounted Cumulative Gain at rank cutoff `k`."""
    window = list(relevances[:k])
    if not window or not any(r > 0 for r in window):
        return 0.0

    dcg = sum(rel / math.log2(rank + 1) for rank, rel in enumerate(window, start=1))
    ideal = sorted(relevances, reverse=True)[:k]
    idcg = sum(rel / math.log2(rank + 1) for rank, rel in enumerate(ideal, start=1))
    return dcg / idcg if idcg > 0 else 0.0
