"""Deterministic abstention gate, Markdown/LaTeX cleanup, and citation verification."""

from __future__ import annotations

import re
from dataclasses import dataclass

from dostgpt.retrieval.schemas import RetrievalResult

_CITATION_RE = re.compile(r"\[(\d+)\]")
_FENCED_CODE_RE = re.compile(r"(```[\s\S]*?```)")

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


def sanitize_markdown_output(text: str) -> str:
    """Normalize accidental LaTeX math and raw HTML tags in model output outside code blocks."""
    if not text:
        return ""
    segments = _FENCED_CODE_RE.split(text)
    for idx in range(0, len(segments), 2):
        segments[idx] = _sanitize_segment(segments[idx])
    return "".join(segments)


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

    Also normalizes accidental LaTeX math and raw HTML tags (like `<br>`) and removes
    hallucinated out-of-range markers (e.g., `[9]` when only 6 sources exist) so the UI
    never renders broken citation badges or raw markup.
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

    sanitized = sanitize_markdown_output(answer)
    cleaned = _CITATION_RE.sub(_replace, sanitized)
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
