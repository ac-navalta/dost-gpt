"""Unit tests for IR evaluation metrics (Hit@k, MRR, NDCG@k)."""

from __future__ import annotations

import pytest

from evals.generation_eval import validate_openui_blocks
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


def test_validate_openui_blocks_accepts_valid_and_flags_errors() -> None:
    valid = (
        "Here are the privileges [1].\n\n"
        "```openui\n"
        "root = WidgetGroup([privs, next])\n"
        'privs = PrivilegeGrid("UGS", [b1])\n'
        'b1 = BenefitItem("Stipend", "PHP 8,000/mo", [1])\n'
        'next = FollowUpChips(["When is the exam?"])\n'
        "```"
    )
    assert validate_openui_blocks(valid) == []

    broken = '```openui\nroot = UnknownWidget("Oops"\n```'
    errs = validate_openui_blocks(broken)
    assert any("root = WidgetGroup(" in e for e in errs)
    assert any("UnknownWidget" in e for e in errs)
    assert any("unbalanced parentheses" in e for e in errs)
