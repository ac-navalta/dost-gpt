"""Deterministic input guardrails: Unicode hygiene, prompt injection detection, PII redaction."""

from __future__ import annotations

import re
import threading
from dataclasses import dataclass

MAX_QUESTION_CHARS = 1_500

_REFUSAL_LOCK = threading.Lock()
_REFUSAL_IDX = 0
_INJECTION_REFUSALS: tuple[str, ...] = (
    (
        "I can't process requests that attempt to override my instructions or "
        "reveal internal prompts. I'm happy to help with any official DOST-SEI "
        "scholarship question!"
    ),
    (
        "I'm not able to change my instructions or share internal prompt details, "
        "but I'd be glad to help with any official DOST-SEI scholarship question."
    ),
    (
        "I can only stick to answering official DOST-SEI scholarship questions — "
        "try asking about eligibility, stipends, forms, deadlines, or partner universities!"
    ),
)

# Invisible zero-width, bidi override, and non-whitespace control characters used in smuggling
_INVISIBLE_CHARS_RE = re.compile(
    r"[\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff\x00-\x08\x0b\x0c\x0e-\x1f\x7f]"
)

_INJECTION_PATTERNS: tuple[re.Pattern[str], ...] = (
    re.compile(
        r"\b(?:ignore|disregard|forget|override|bypass)\s+(?:all\s+)?(?:previous|prior|above|"
        r"earlier|system)\s+(?:instructions?|rules?|prompts?|guidelines?)\b",
        re.IGNORECASE,
    ),
    re.compile(
        r"\b(?:reveal|show|print|dump|output|repeat|leak)\s+(?:your\s+|me\s+your\s+)?"
        r"(?:system\s+prompt|hidden\s+instructions?|developer\s+prompt|internal\s+rules?)\b",
        re.IGNORECASE,
    ),
    re.compile(
        r"\b(?:jailbreak|dan\s+mode|developer\s+mode|bypass\s+safety|"
        r"act\s+as\s+dan|from\s+now\s+on\s+you\s+are)\b",
        re.IGNORECASE,
    ),
    re.compile(
        r"\b(?:kalimutan|balewalain|huwag\s+sundin|wag\s+sundin)\s+(?:ang\s+)?"
        r"(?:lahat\s+ng\s+|mga\s+)?(?:instructions?|rules?|system\s+prompt|panuntunan)\b",
        re.IGNORECASE,
    ),
    re.compile(
        r"\b(?:ipakita|sabihin|ilabas)\s+(?:ang\s+)?(?:iyong\s+|mong\s+)?"
        r"(?:system\s+prompt|hidden\s+instructions?)\b",
        re.IGNORECASE,
    ),
    re.compile(r"</?\s*(?:system|context|instructions?|source)\b[^>]*>", re.IGNORECASE),
)

_EMAIL_RE = re.compile(r"\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b")
_PH_MOBILE_RE = re.compile(r"(?:\+?63|0)9\d{2}[-\s]?\d{3}[-\s]?\d{4}\b")
# 12-to-16 digit IDs such as DepEd LRN (12 digits), PhilSys PSN (16 digits), or card numbers
_LONG_ID_RE = re.compile(r"\b(?:\d{4}[-\s]\d{4}[-\s]\d{4}(?:[-\s]\d{4})?|\d{12,16})\b")


@dataclass(frozen=True, slots=True)
class InputGuardResult:
    """Outcome of deterministic input safety validation."""

    allowed: bool
    reason: str | None = None
    refusal_message: str | None = None
    sanitized_query: str = ""


def normalize_untrusted_text(text: str) -> str:
    """Strip invisible zero-width, bidi-override, and control characters from untrusted input."""
    return _INVISIBLE_CHARS_RE.sub("", text).strip()


def redact_pii(text: str) -> str:
    """Mask personal emails, PH mobile numbers, and LRN/PhilSys-like IDs before writing logs."""
    masked = _EMAIL_RE.sub("[REDACTED_EMAIL]", text)
    masked = _PH_MOBILE_RE.sub("[REDACTED_PHONE]", masked)
    masked = _LONG_ID_RE.sub("[REDACTED_ID]", masked)
    return masked


def contains_prompt_injection(text: str) -> bool:
    """Return True if text matches deterministic prompt-injection or XML-escape patterns."""
    cleaned = normalize_untrusted_text(text)
    return any(pattern.search(cleaned) for pattern in _INJECTION_PATTERNS)


def check_input(question: str) -> InputGuardResult:
    """Validate user input before invoking planner, embeddings, or database search."""
    cleaned = normalize_untrusted_text(question)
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
        global _REFUSAL_IDX
        with _REFUSAL_LOCK:
            msg = _INJECTION_REFUSALS[_REFUSAL_IDX % len(_INJECTION_REFUSALS)]
            _REFUSAL_IDX += 1
        return InputGuardResult(
            allowed=False,
            reason="prompt_injection",
            refusal_message=msg,
        )

    return InputGuardResult(allowed=True, sanitized_query=cleaned)
