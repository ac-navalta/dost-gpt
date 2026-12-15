"""Deterministic abstention gate and post-generation citation integrity verification."""

from __future__ import annotations

import re
from dataclasses import dataclass

from dostgpt.retrieval.schemas import RetrievalResult

_CITATION_RE = re.compile(r"\[(\d+)\]")


@dataclass(frozen=True, slots=True)
class CitationReport:
    """Verification report for numeric inline citations (`[1]`, `[2]`, ...) in model output."""

    cleaned_answer: str
    valid_citations: list[int]
    invalid_citations: list[int]
    has_grounded_citations: bool


def should_abstain(retrieval: RetrievalResult, *, threshold: float) -> bool:
    """Return True if retrieval evidence is missing or below the confidence floor."""
    if not retrieval.chunks:
        return True
    return retrieval.top_relevance_score < threshold


def build_abstention_message(query: str, *, target_programs: list[str] | None = None) -> str:
    """Return a clear, honest refusal when official documents do not cover the question."""
    _ = query
    scope_hint = ""
    if target_programs:
        joined = ", ".join(p.upper() for p in target_programs)
        scope_hint = f" (filtered to: {joined})"
    return (
        f"I couldn't find verified information about that in the official DOST-SEI scholarship "
        f"documents currently in my knowledge base{scope_hint}.\n\n"
        "For official confirmation, please check the DOST-SEI portals directly at "
        "[sei.dost.gov.ph](https://www.sei.dost.gov.ph) or "
        "[science-scholarships.ph](https://science-scholarships.ph), or try specifying which "
        "DOST-SEI scholarship program (e.g., Undergraduate, JLSS, ASTHRDP, ERDT, CBPSME, STRAND, "
        "BEST for IP, or Foreign Graduate Scholarships) you are asking about."
    )


def verify_citations(answer: str, *, num_sources: int) -> CitationReport:
    """Verify every `[N]` citation marker maps to an actual retrieved source (1..num_sources).

    Removes hallucinated out-of-range markers (e.g., `[9]` when only 6 sources exist)
    so the UI never renders broken citation badges.
    """
    valid: list[int] = []
    invalid: list[int] = []

    def _replace(match: re.Match[str]) -> str:
        idx = int(match.group(1))
        if 1 <= idx <= num_sources:
            if idx not in valid:
                valid.append(idx)
            return match.group(0)
        if idx not in invalid:
            invalid.append(idx)
        return ""

    cleaned = _CITATION_RE.sub(_replace, answer)
    # Collapse inline double spaces left by stripped markers without breaking list indentation
    cleaned = re.sub(r"(?<=\S) {2,}", " ", cleaned).strip()
    valid.sort()
    invalid.sort()

    return CitationReport(
        cleaned_answer=cleaned,
        valid_citations=valid,
        invalid_citations=invalid,
        has_grounded_citations=len(valid) > 0,
    )
