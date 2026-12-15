"""Unit tests for IR evaluation metrics (Hit@k, MRR, NDCG@k)."""

from __future__ import annotations

import pytest

from evals.metrics import hit_at_k, ndcg_at_k, reciprocal_rank


def test_hit_at_k() -> None:
    assert hit_at_k([0, 0, 1, 0], k=3) == 1.0
    assert hit_at_k([0, 0, 1, 0], k=2) == 0.0
    assert hit_at_k([], k=3) == 0.0


def test_reciprocal_rank() -> None:
    assert reciprocal_rank([1, 0, 0]) == 1.0
    assert reciprocal_rank([0, 1, 0]) == pytest.approx(0.5)
    assert reciprocal_rank([0, 0, 0, 1]) == pytest.approx(0.25)
    assert reciprocal_rank([0, 0, 0]) == 0.0


def test_ndcg_at_k() -> None:
    assert ndcg_at_k([1, 1, 0], k=3) == pytest.approx(1.0)
    assert ndcg_at_k([0, 0, 0], k=3) == 0.0
    # Relevant hit at rank 2 scores strictly lower than rank 1
    assert 0.0 < ndcg_at_k([0, 1, 0], k=3) < 1.0
