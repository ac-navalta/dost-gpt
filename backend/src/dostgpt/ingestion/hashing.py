"""Deterministic text normalization, SHA-256 hashing, and temporal metadata helpers."""

from __future__ import annotations

import hashlib
import math
import re

_ZERO_WIDTH_RE = re.compile(r"[\u200b\u200c\u200d\ufeff]")
_MULTI_NEWLINE_RE = re.compile(r"\n{3,}")
_EXPLICIT_AY_RE = re.compile(r"\bAY\s*(202\d)\s*[-–/]\s*(202\d)\b", re.IGNORECASE)
_AY_RANGE_RE = re.compile(r"\b(202\d)\s*[-–/]\s*(202\d)\b")
_HEADING_YEAR_RE = re.compile(r"^#{1,3}\s+(202[4-9]|203\d)\b", re.MULTILINE)
_SINGLE_YEAR_RE = re.compile(r"\b(202[4-9]|203\d)\b")


def normalize_markdown(text: str) -> str:
    """Normalize line endings, invisible characters, and redundant blank lines.

    Running this before hashing guarantees cosmetic formatting diffs (CRLF vs LF,
    trailing spaces) never produce false content-hash mismatches or wasted embeddings.
    """
    cleaned = text.replace("\r\n", "\n").replace("\r", "\n")
    cleaned = cleaned.replace("\u00a0", " ")
    cleaned = _ZERO_WIDTH_RE.sub("", cleaned)
    lines = [line.rstrip() for line in cleaned.split("\n")]
    cleaned = "\n".join(lines)
    cleaned = _MULTI_NEWLINE_RE.sub("\n\n", cleaned)
    return cleaned.strip()


def sha256_hex(text: str) -> str:
    """Return lowercase 64-character SHA-256 hex digest of UTF-8 text."""
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def estimate_tokens(text: str) -> int:
    """Fast, dependency-free token count approximation (~4 chars/token)."""
    stripped = text.strip()
    if not stripped:
        return 0
    return max(1, math.ceil(len(stripped) / 4))


def extract_academic_year(title: str, url: str, markdown: str) -> str | None:
    """Extract an academic year range (e.g., '2027-2028') or cycle year ('2027').

    Priority:
    1. Explicit `AY YYYY-YYYY` mention anywhere in the document (e.g., 'AY 2027-2028').
    2. Year range in title/URL or opening 600 chars.
    3. Standalone cycle year in title/URL or top heading (e.g., '## 2027').
    Returns `None` for evergreen pages with no explicit cycle.
    """
    header_scope = f"{title} {url}"
    if match := _EXPLICIT_AY_RE.search(f"{header_scope}\n{markdown}"):
        return f"{match.group(1)}-{match.group(2)}"

    if match := _AY_RANGE_RE.search(header_scope):
        return f"{match.group(1)}-{match.group(2)}"

    opening = markdown[:600]
    if match := _AY_RANGE_RE.search(opening):
        return f"{match.group(1)}-{match.group(2)}"

    if match := _SINGLE_YEAR_RE.search(header_scope):
        return match.group(1)

    if match := _HEADING_YEAR_RE.search(opening):
        return match.group(1)

    return None
