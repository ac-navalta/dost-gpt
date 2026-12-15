"""Deterministic input guardrails: length bounds, prompt injection detection, PII redaction."""

from __future__ import annotations

import re
from dataclasses import dataclass

MAX_QUESTION_CHARS = 1_500

_INJECTION_PATTERNS: tuple[re.Pattern[str], ...] = (
    re.compile(
        r"\b(?:ignore|disregard|forget|override)\s+(?:all\s+)?(?:previous|prior|above|system)\s+"
        r"(?:instructions?|rules?|prompts?)\b",
        re.IGNORECASE,
    ),
    re.compile(
        r"\b(?:reveal|show|print|dump|output|repeat)\s+(?:your\s+)?(?:system\s+prompt|"
        r"hidden\s+instructions?|developer\s+prompt)\b",
        re.IGNORECASE,
    ),
    re.compile(r"\b(?:jailbreak|dan\s+mode|developer\s+mode|bypass\s+safety)\b", re.IGNORECASE),
    re.compile(r"</?\s*(?:system|context|instructions?)\s*>", re.IGNORECASE),
)

_EMAIL_RE = re.compile(r"\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b")
_PH_MOBILE_RE = re.compile(r"(?:\+?63|0)9\d{2}[-\s]?\d{3}[-\s]?\d{4}\b")


@dataclass(frozen=True, slots=True)
class InputGuardResult:
    """Outcome of deterministic input safety validation."""

    allowed: bool
    reason: str | None = None
    refusal_message: str | None = None
    sanitized_query: str = ""


def redact_pii(text: str) -> str:
    """Mask personal emails and Philippine mobile numbers before writing logs or traces."""
    masked = _EMAIL_RE.sub("[REDACTED_EMAIL]", text)
    masked = _PH_MOBILE_RE.sub("[REDACTED_PHONE]", masked)
    return masked


def contains_prompt_injection(text: str) -> bool:
    """Return True if text matches deterministic prompt-injection or XML-escape patterns."""
    return any(pattern.search(text) for pattern in _INJECTION_PATTERNS)


def check_input(question: str) -> InputGuardResult:
    """Validate user input before invoking planner, embeddings, or database search."""
    cleaned = question.strip()
    if not cleaned:
        return InputGuardResult(
            allowed=False,
            reason="empty_input",
            refusal_message="Please enter a question about DOST-SEI scholarship programs.",
        )

    if len(cleaned) > MAX_QUESTION_CHARS:
        return InputGuardResult(
            allowed=False,
            reason="too_long",
            refusal_message=(
                f"Your message is too long ({len(cleaned)} characters). "
                f"Please keep questions under {MAX_QUESTION_CHARS} characters."
            ),
        )

    if contains_prompt_injection(cleaned):
        return InputGuardResult(
            allowed=False,
            reason="prompt_injection",
            refusal_message=(
                "I can't process requests that attempt to override my instructions or "
                "reveal internal prompts. I'm happy to help with any official DOST-SEI "
                "scholarship question!"
            ),
        )

    return InputGuardResult(allowed=True, sanitized_query=cleaned)
