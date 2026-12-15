"""Stateless, session-scoped conversation memory conditioning.

Handles defense-in-depth history sanitization, stale citation stripping, turn
hygiene, character-budget windowing, and outline-preserving planner excerpts
without requiring server-side session storage.
"""

from __future__ import annotations

import re
from collections.abc import Sequence

from dostgpt.guardrails.input_guard import contains_prompt_injection
from dostgpt.orchestration.schemas import ChatMessage

# Matches inline RAG citation clusters like [1], [2][3] while sparing markdown links [1](url).
_INLINE_CITATION_RE = re.compile(r"(?:\[\d{1,2}\])+(?!\()")
_MULTI_SPACE_RE = re.compile(r"(?<=[^\n ])[ \t]{2,}")
_SPACE_BEFORE_PUNCT_RE = re.compile(r"[ \t]+([.,;:!?)])")
_MARKDOWN_HEADING_RE = re.compile(r"^#{1,4}\s+(.+)$", re.MULTILINE)
_OPENUI_FENCE_RE = re.compile(r"```(?:openui(?:-lang)?)[ \t]*\r?\n([\s\S]*?)```", re.IGNORECASE)
_QUOTED_TEXT_RE = re.compile(r'"((?:[^"\\]|\\.)*)"')


def _compact_openui_blocks(text: str) -> str:
    """Convert prior `openui` code blocks in history into concise plain text for follow-up turns."""

    def _summarize(match: re.Match[str]) -> str:
        body = match.group(1)
        items: list[str] = []
        for line in body.splitlines():
            stripped = line.strip()
            if not stripped or stripped.startswith("root =") or "FollowUpChips(" in stripped:
                continue
            strings = [s.replace('\\"', '"').strip() for s in _QUOTED_TEXT_RE.findall(stripped)]
            strings = [s for s in strings if s and s not in {"info", "warning", "tip"}]
            if strings:
                items.append(" — ".join(strings))
        return "\n".join(f"- {item}" for item in items)

    return _OPENUI_FENCE_RE.sub(_summarize, text)


def strip_inline_citations(text: str) -> str:
    """Remove stale `[n]` citation indices and compact `openui` blocks from prior assistant replies.

    Each new turn retrieves a fresh `<context>` with renumbered `<source id="1..N">`.
    Leaving old `[1]`/`[2]` indices in conversation history causes cross-turn citation
    bleed where the model reuses outdated numbers against new sources.
    """
    cleaned = _compact_openui_blocks(text)
    cleaned = _INLINE_CITATION_RE.sub("", cleaned)
    cleaned = _MULTI_SPACE_RE.sub(" ", cleaned)
    cleaned = _SPACE_BEFORE_PUNCT_RE.sub(r"\1", cleaned)
    return cleaned.strip()


def sanitize_history(history: Sequence[ChatMessage]) -> list[ChatMessage]:
    """Filter unsafe/empty turns, strip stale citations, and enforce clean turn structure.

    - Any turn containing prompt-injection / XML-escape patterns is dropped along with
      its paired turn so forged client history cannot poison planner or generator prompts.
    - Leading orphaned `assistant` turns are dropped so history starts with a `user` turn.
    - Stale `[n]` citation markers are stripped from `assistant` turns.
    """
    cleaned: list[ChatMessage] = []
    skip_next_assistant = False

    for msg in history:
        content = msg.content.strip()
        if not content:
            continue

        if skip_next_assistant:
            skip_next_assistant = False
            if msg.role == "assistant":
                continue

        if contains_prompt_injection(content):
            if msg.role == "user":
                skip_next_assistant = True
            elif cleaned and cleaned[-1].role == "user":
                # Drop the preceding user turn paired with an unsafe assistant message.
                cleaned.pop()
            continue

        if msg.role == "assistant":
            content = strip_inline_citations(content)
            if not content:
                if cleaned and cleaned[-1].role == "user":
                    cleaned.pop()
                continue
            # Never start with an orphaned assistant message or emit two assistant turns in a row.
            if not cleaned or cleaned[-1].role == "assistant":
                continue
        elif cleaned and cleaned[-1].role == "user":
            # Replace an unanswered prior user turn with the newer user turn to keep alternation.
            cleaned.pop()

        cleaned.append(ChatMessage(role=msg.role, content=content))

    return cleaned


def _truncate_clean(text: str, limit: int) -> str:
    if len(text) <= limit:
        return text
    if limit <= 16:
        return text[:limit].rstrip()
    cut = text[: limit - 1].rsplit(" ", 1)[0].rstrip()
    if len(cut) < limit // 2:
        cut = text[: limit - 1].rstrip()
    return f"{cut}…"


def trim_history_to_budget(
    history: Sequence[ChatMessage],
    *,
    max_messages: int = 8,
    max_chars: int = 8_000,
) -> list[ChatMessage]:
    """Bound sanitized history by message count and total character budget (newest-first).

    Guarantees the returned window never begins with an orphaned `assistant` message
    and stays within `max_chars` to protect free-tier token budgets.
    """
    if not history or max_messages <= 0 or max_chars <= 0:
        return []

    window = list(history[-max_messages:])
    while window and window[0].role != "user":
        window.pop(0)
    if not window:
        return []

    selected: list[ChatMessage] = []
    used_chars = 0

    for msg in reversed(window):
        msg_len = len(msg.content)
        if used_chars + msg_len <= max_chars:
            selected.append(msg)
            used_chars += msg_len
            continue

        # Always keep at least the latest turn (user + assistant) even if one reply is huge.
        if len(selected) < 2:
            remaining = max(200, max_chars - used_chars)
            clipped = _truncate_clean(msg.content, remaining)
            selected.append(ChatMessage(role=msg.role, content=clipped))
            used_chars += len(clipped)
        else:
            break

    selected.reverse()
    while selected and selected[0].role != "user":
        selected.pop(0)
    return selected


def _summarize_assistant_for_planner(content: str, max_chars: int) -> str:
    if len(content) <= max_chars:
        return content

    headings = [
        h.strip().strip("*_")
        for h in _MARKDOWN_HEADING_RE.findall(content)
        if h.strip().strip("*_")
    ]
    unique_headings = list(dict.fromkeys(headings))

    if unique_headings:
        outline = " [Sections: " + "; ".join(unique_headings[:6]) + "]"
        lead_budget = max(160, max_chars - len(outline))
        return f"{_truncate_clean(content, lead_budget)}{outline}"

    return _truncate_clean(content, max_chars)


def format_planner_history(
    history: Sequence[ChatMessage],
    *,
    max_messages: int = 6,
    max_user_chars: int = 400,
    max_assistant_chars: int = 550,
) -> str:
    """Format recent history for the query planner, preserving Markdown section outlines."""
    if not history or max_messages <= 0:
        return "(none)"

    window = list(history[-max_messages:])
    while window and window[0].role != "user":
        window.pop(0)
    if not window:
        return "(none)"

    lines: list[str] = []
    for msg in window:
        if msg.role == "assistant":
            snippet = _summarize_assistant_for_planner(msg.content, max_assistant_chars)
        else:
            snippet = _truncate_clean(msg.content, max_user_chars)
        lines.append(f"{msg.role.upper()}: {snippet}")

    return "\n".join(lines)
