"""Unit tests for tiered query orchestration, temporal detection, and TTL caching."""

from __future__ import annotations

import time

from dostgpt.orchestration.cache import TTLCache
from dostgpt.orchestration.planner import detect_programs, detect_temporal_scope, plan_query
from dostgpt.orchestration.schemas import ChatMessage


def test_chitchat_uses_zero_cost_fast_path() -> None:
    plan = plan_query("Hello! Thank you so much!", use_llm=True)
    assert plan.intent == "chitchat"
    assert plan.planner_mode == "fast_path"


def test_single_turn_domain_question_uses_fast_path() -> None:
    plan = plan_query("What is the monthly stipend for ASTHRDP scholars?", use_llm=True)
    assert plan.intent == "scholarship_qa"
    assert plan.planner_mode == "fast_path"
    assert plan.target_programs == ["asthrdp"]
    assert plan.academic_year is None
    assert plan.include_historical is False


def test_multi_turn_fallback_resolves_prior_program() -> None:
    history = [
        ChatMessage(role="user", content="Tell me about the JLSS scholarship"),
        ChatMessage(role="assistant", content="JLSS supports 3rd year college S&T students."),
    ]
    plan = plan_query("What are the documentary requirements?", history=history, use_llm=False)
    assert plan.intent == "scholarship_qa"
    assert "jlss" in plan.target_programs
    assert "JLSS" in plan.standalone_query


def test_comparison_decomposes_into_sub_queries() -> None:
    plan = plan_query(
        "Compare the monthly stipend and eligibility of DOST Undergraduate vs JLSS.",
        use_llm=True,
    )
    assert plan.intent == "comparison"
    assert plan.planner_mode == "fast_path"
    assert plan.target_programs == ["ugs", "jlss"]
    assert len(plan.sub_queries) == 2


def test_program_detection_avoids_gwa_and_shs_strand_collisions() -> None:
    assert detect_programs("What is the GWA requirement for DOST Undergraduate?") == ["ugs"]
    assert detect_programs("Can non-STEM strand Grade 12 students apply for DOST?") == ["ugs"]
    assert detect_programs("Tell me about the STRAND-N graduate scholarship") == ["strand"]


def test_temporal_scope_extraction() -> None:
    assert detect_temporal_scope("What was the 2026-2027 deadline?") == ("2026-2027", False)
    assert detect_temporal_scope("How has the stipend changed compared to 2025?") == ("2025", True)
    assert detect_temporal_scope("What is the monthly living allowance?") == (None, False)
    assert detect_programs("Explain Form C for Grade 12 applicants") == ["ugs"]


def test_ttl_cache_eviction_and_expiry() -> None:
    cache: TTLCache[str, int] = TTLCache(maxsize=2, ttl_seconds=0.05)
    cache.set("a", 1)
    cache.set("b", 2)
    assert cache.get("a") == 1  # refreshes LRU order so 'b' is oldest
    cache.set("c", 3)
    assert cache.get("b") is None
    assert cache.get("a") == 1
    assert cache.get("c") == 3
    time.sleep(0.06)
    assert cache.get("a") is None
