"""Deterministic abstention gate, Markdown/LaTeX cleanup, and citation verification."""

from __future__ import annotations

import re
import threading
from collections.abc import Sequence
from dataclasses import dataclass
from urllib.parse import urlparse

from dostgpt.retrieval.schemas import RetrievalResult

_ABSTAIN_LOCK = threading.Lock()
_ABSTAIN_IDX = 0

_TRUSTED_URL_SUFFIXES: tuple[str, ...] = (
    "science-scholarships.ph",
    "dost.gov.ph",
    "gov.ph",
    "edu.ph",
)
_PROMPT_LEAK_RE = re.compile(
    r"(?:STRICT\s+GROUNDING\s*&\s*SAFETY\s+RULES:|RESPONSE\s+LANGUAGE:|"
    r"</?(?:context|source)\b[^>]*>)",
    re.IGNORECASE,
)

_CITATION_RE = re.compile(r"\[(\d+)\]")
_FENCED_CODE_RE = re.compile(r"(```[\s\S]*?```)")
_OPENUI_BLOCK_RE = re.compile(r"(```(?:openui(?:-lang)?)[ \t]*\r?\n[\s\S]*?```)", re.IGNORECASE)
_OPENUI_INT_ARRAY_RE = re.compile(r"\[(\s*\d+(?:\s*,\s*\d+)*\s*)\]")
_OPENUI_STRING_LITERAL_RE = re.compile(r'"((?:[^"\\]|\\.)*)"')

# Math delimiters: $$...$$, \[...\], \(...\), and currency-safe inline $...$
_BLOCK_DOLLAR_MATH_RE = re.compile(r"\$\$([\s\S]+?)\$\$")
_BRACKET_MATH_RE = re.compile(r"\\\[([\s\S]+?)\\\]")
_PAREN_MATH_RE = re.compile(r"\\\((.+?)\\\)")
# Inline $...$: single-line, no leading/trailing space inside $...$, never matches `$100 to $200`
_INLINE_DOLLAR_MATH_RE = re.compile(r"(?<!\\)\$(?!\s)([^\n$]+?)(?<!\s)\$")
_MATH_SIGNAL_RE = re.compile(r"\\|[=<>^_×≤≥±÷]|%(?:\s*$)")

_LATEX_WRAPPER_RE = re.compile(
    r"\\(?:text|mathrm|textbf|mathbf|textit|mathit|operatorname|rm)\{([^{}]*)\}"
)
_LATEX_FRAC_RE = re.compile(r"\\frac\{([^{}]+)\}\{([^{}]+)\}")
_LATEX_REPLACEMENTS: tuple[tuple[re.Pattern[str], str], ...] = (
    (re.compile(r"\\times\b"), "×"),
    (re.compile(r"\\cdot\b"), "·"),
    (re.compile(r"\\div\b"), "÷"),
    (re.compile(r"\\pm\b"), "±"),
    (re.compile(r"\\geq\b|\\ge\b"), "≥"),
    (re.compile(r"\\leq\b|\\le\b"), "≤"),
    (re.compile(r"\\neq\b|\\ne\b"), "≠"),
    (re.compile(r"\\approx\b"), "≈"),
    (re.compile(r"\\rightarrow\b|\\to\b"), "→"),
    (re.compile(r"\\leftarrow\b"), "←"),
    (re.compile(r"\\leftrightarrow\b"), "↔"),
    (re.compile(r"\\%"), "%"),
    (re.compile(r"\\\$"), "$"),
    (re.compile(r"\\&"), "&"),
    (re.compile(r"\\_"), "_"),
    (re.compile(r"\\#"), "#"),
    (re.compile(r"\\(?:qquad|quad|,|;|:|!)"), " "),
)

_HTML_BR_RE = re.compile(r"[ \t]*<br\s*/?>[ \t]*", re.IGNORECASE)
_HTML_BOLD_RE = re.compile(r"<(?:b|strong)>(.*?)</(?:b|strong)>", re.IGNORECASE | re.DOTALL)
_HTML_ITALIC_RE = re.compile(r"<(?:i|em)>(.*?)</(?:i|em)>", re.IGNORECASE | re.DOTALL)
_HTML_SUP_SUB_RE = re.compile(r"<(?:sup|sub)>(.*?)</(?:sup|sub)>", re.IGNORECASE | re.DOTALL)
_HTML_WRAPPER_TAG_RE = re.compile(r"</?(?:mark|span|p|div)(?:\s+[^>]*)?>", re.IGNORECASE)
_TABLE_SOFT_JOIN_RE = re.compile(
    r"(?:\b(?:to|of|for|in|and|or|the|a|an|per|with|from|at|by|up)|,)\s*$",
    re.IGNORECASE,
)


@dataclass(frozen=True, slots=True)
class CitationReport:
    """Verification report for numeric inline citations (`[1]`, `[2]`, ...) in model output."""

    cleaned_answer: str
    valid_citations: list[int]
    invalid_citations: list[int]
    has_grounded_citations: bool


def _latex_to_plain(expr: str) -> str:
    """Convert a LaTeX math expression into clean plain text / Unicode."""
    out = expr
    # Unwrap nested \text{...}, \mathrm{...}, etc.
    for _ in range(4):
        updated = _LATEX_WRAPPER_RE.sub(r"\1", out)
        if updated == out:
            break
        out = updated
    out = _LATEX_FRAC_RE.sub(r"\1/\2", out)
    for pattern, repl in _LATEX_REPLACEMENTS:
        out = pattern.sub(repl, out)
    out = out.replace("{", "").replace("}", "")
    out = re.sub(r"[ \t]{2,}", " ", out)
    out = re.sub(r"\s+%", "%", out)
    return out.strip()


def _replace_table_br(line: str) -> str:
    """Replace `<br>` inside a Markdown table row without breaking row structure."""
    if not _HTML_BR_RE.search(line):
        return line

    parts = _HTML_BR_RE.split(line)
    out = parts[0]
    for nxt in parts[1:]:
        nxt_stripped = nxt.lstrip()
        if not nxt_stripped:
            continue
        if (
            nxt_stripped.startswith(("|", "•", "-", "*"))
            or _TABLE_SOFT_JOIN_RE.search(out)
            or out.rstrip().endswith((";", ":", "•"))
        ):
            out = f"{out.rstrip()} {nxt_stripped}"
        else:
            out = f"{out.rstrip()}; {nxt_stripped}"
    return out


def _sanitize_segment(text: str) -> str:
    """Clean LaTeX math and raw HTML artifacts from a non-code Markdown segment."""
    out = _BLOCK_DOLLAR_MATH_RE.sub(lambda m: _latex_to_plain(m.group(1)), text)
    out = _BRACKET_MATH_RE.sub(lambda m: _latex_to_plain(m.group(1)), out)
    out = _PAREN_MATH_RE.sub(lambda m: _latex_to_plain(m.group(1)), out)

    def _replace_inline_dollar(match: re.Match[str]) -> str:
        inner = match.group(1)
        if not _MATH_SIGNAL_RE.search(inner):
            return match.group(0)
        return _latex_to_plain(inner)

    out = _INLINE_DOLLAR_MATH_RE.sub(_replace_inline_dollar, out)

    # Convert safe inline HTML formatting tags to native Markdown
    out = _HTML_BOLD_RE.sub(r"**\1**", out)
    out = _HTML_ITALIC_RE.sub(r"*\1*", out)
    out = _HTML_SUP_SUB_RE.sub(r"\1", out)
    out = _HTML_WRAPPER_TAG_RE.sub("", out)

    # Decode common HTML entities
    out = (
        out.replace("&nbsp;", " ")
        .replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", '"')
        .replace("&#39;", "'")
    )

    # Replace <br> tags: keep table rows intact, convert prose <br> to newlines
    lines = out.splitlines()
    cleaned_lines: list[str] = []
    for line in lines:
        if line.lstrip().startswith("|"):
            cleaned_lines.append(_replace_table_br(line))
        else:
            cleaned_lines.append(_HTML_BR_RE.sub("\n", line))
    out = "\n".join(cleaned_lines)
    return re.sub(r"\n{3,}", "\n\n", out)


def is_trusted_dost_url(url: str) -> bool:
    """Allow only HTTPS links on official DOST-SEI, Philippine government, or .edu.ph hosts."""
    try:
        parsed = urlparse(url.strip())
    except ValueError:
        return False
    if parsed.scheme.lower() != "https" or not parsed.hostname:
        return False
    host = parsed.hostname.lower().rstrip(".")
    return any(host == suffix or host.endswith(f".{suffix}") for suffix in _TRUSTED_URL_SUFFIXES)


def scrub_prompt_leaks(text: str) -> str:
    """Remove accidental echoes of internal prompt headers or XML context tags."""
    return _PROMPT_LEAK_RE.sub("", text)


def _sanitize_openui_block(block: str) -> str:
    """Clean LaTeX/HTML artifacts and strip untrusted URLs inside OpenUI string literals."""

    def _clean_literal(match: re.Match[str]) -> str:
        raw_inner = match.group(1)
        stripped = raw_inner.strip()
        if re.match(r"^(?:https?|javascript|data|vbscript):", stripped, re.IGNORECASE):
            return f'"{stripped}"' if is_trusted_dost_url(stripped) else '""'
        # Skip strings without LaTeX or HTML artifacts to preserve exact escaping
        if not any(tok in raw_inner for tok in ("$", "<br", "<sup", "<b", "<i", "&nbsp;", "\\(")):
            return match.group(0)
        cleaned = _sanitize_segment(raw_inner).replace("\n", " ").replace('"', '\\"')
        return f'"{cleaned}"'

    return _OPENUI_STRING_LITERAL_RE.sub(_clean_literal, block)


def sanitize_markdown_output(text: str) -> str:
    """Normalize accidental LaTeX math, raw HTML tags, prompt leaks, and untrusted OpenUI URLs."""
    if not text:
        return ""
    segments = _FENCED_CODE_RE.split(scrub_prompt_leaks(text))
    for idx, seg in enumerate(segments):
        if idx % 2 == 0:
            segments[idx] = _sanitize_segment(seg)
        elif _OPENUI_BLOCK_RE.fullmatch(seg):
            segments[idx] = _sanitize_openui_block(seg)
    return "".join(segments)


def should_abstain(retrieval: RetrievalResult, *, threshold: float) -> bool:
    """Return True if retrieval evidence is missing or below the confidence floor."""
    if not retrieval.chunks:
        return True
    return retrieval.top_relevance_score < threshold


def build_abstention_message(
    query: str,
    *,
    target_programs: list[str] | None = None,
    recent_replies: Sequence[str] = (),
) -> str:
    """Return a varied, honest refusal when official documents do not cover the question."""
    _ = query
    scope_hint = ""
    if target_programs:
        joined = ", ".join(p.upper() for p in target_programs)
        scope_hint = f" (filtered to: {joined})"
    variants = (
        (
            f"I couldn't find verified information about that in the official DOST-SEI scholarship "
            f"documents currently in my knowledge base{scope_hint}.\n\n"
            "For official confirmation, please check the DOST-SEI portals directly at "
            "[sei.dost.gov.ph](https://www.sei.dost.gov.ph) or "
            "[science-scholarships.ph](https://science-scholarships.ph), or try specifying which "
            "DOST-SEI scholarship program (e.g., Undergraduate, JLSS, ASTHRDP, ERDT, CBPSME, "
            "STRAND, BEST for IP, or Foreign Graduate Scholarships) you are asking about."
        ),
        (
            f"I don't see a verified match for that in the current official DOST-SEI documents"
            f"{scope_hint}, so I don't want to guess.\n\n"
            "You can double-check directly on [sei.dost.gov.ph](https://www.sei.dost.gov.ph) or "
            "[science-scholarships.ph](https://science-scholarships.ph), or rephrase with the "
            "specific DOST-SEI program name (UGS, JLSS, BEST for IP, ASTHRDP, ERDT, CBPSME, "
            "STRAND, or FGS)."
        ),
        (
            f"That specific detail isn't covered in the official DOST-SEI pages and brochures I "
            f"have indexed{scope_hint}.\n\n"
            "Try naming the exact DOST-SEI scholarship track you're asking about, or check the "
            "latest announcements at [sei.dost.gov.ph](https://www.sei.dost.gov.ph) and "
            "[science-scholarships.ph](https://science-scholarships.ph)."
        ),
    )
    used = {r.strip() for r in recent_replies if r.strip()}
    pool = [v for v in variants if v.strip() not in used] or list(variants)
    global _ABSTAIN_IDX
    with _ABSTAIN_LOCK:
        choice = pool[_ABSTAIN_IDX % len(pool)]
        _ABSTAIN_IDX += 1
    return choice


def verify_citations(answer: str, *, num_sources: int) -> CitationReport:
    """Verify every `[N]` citation marker maps to an actual retrieved source (1..num_sources).

    Also normalizes accidental LaTeX math and raw HTML tags (like `<br>`), validates
    numeric citation arrays inside `openui` blocks without breaking syntax, and removes
    hallucinated out-of-range markers (e.g., `[9]` when only 6 sources exist) so the UI
    never renders broken citation badges or raw markup.
    """
    valid: list[int] = []
    invalid: list[int] = []

    def _replace_markdown_cite(match: re.Match[str]) -> str:
        idx = int(match.group(1))
        if 1 <= idx <= num_sources:
            if idx not in valid:
                valid.append(idx)
            return match.group(0)
        if idx not in invalid:
            invalid.append(idx)
        return ""

    def _replace_openui_cites(match: re.Match[str]) -> str:
        nums = [int(tok.strip()) for tok in match.group(1).split(",") if tok.strip().isdigit()]
        kept: list[str] = []
        for idx in nums:
            if 1 <= idx <= num_sources:
                if idx not in valid:
                    valid.append(idx)
                if str(idx) not in kept:
                    kept.append(str(idx))
            elif idx not in invalid:
                invalid.append(idx)
        return f"[{', '.join(kept)}]"

    sanitized = sanitize_markdown_output(answer)
    segments = _OPENUI_BLOCK_RE.split(sanitized)
    for idx, seg in enumerate(segments):
        if idx % 2 == 1:
            segments[idx] = _OPENUI_INT_ARRAY_RE.sub(_replace_openui_cites, seg)
        else:
            part = _CITATION_RE.sub(_replace_markdown_cite, seg)
            # Collapse inline double spaces left by stripped markers without breaking indentation
            segments[idx] = re.sub(r"(?<=\S) {2,}", " ", part)

    cleaned = "".join(segments).strip()
    valid.sort()
    invalid.sort()

    return CitationReport(
        cleaned_answer=cleaned,
        valid_citations=valid,
        invalid_citations=invalid,
        has_grounded_citations=len(valid) > 0,
    )
