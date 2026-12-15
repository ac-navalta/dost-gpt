"""Structure-aware, table-safe, contextual Markdown chunker."""

from __future__ import annotations

import re
from dataclasses import dataclass

from dostgpt.ingestion.hashing import estimate_tokens, normalize_markdown, sha256_hex

_HEADING_RE = re.compile(r"^(#{1,4})\s+(.+?)\s*#*$")
_TABLE_SEP_RE = re.compile(r"^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)+\|?\s*$")


@dataclass(frozen=True, slots=True)
class DraftChunk:
    """Structured chunk ready for embedding and persistence via ChunkInput."""

    chunk_index: int
    section_path: str
    content: str
    contextual_text: str
    chunk_hash: str
    token_count: int


@dataclass
class _Section:
    path: str
    body: str


def _parse_sections(markdown: str) -> list[_Section]:
    """Split Markdown by headings (#..####) while tracking breadcrumb paths.

    Headings with no body immediately following them simply update the heading
    stack, eliminating orphan heading-only chunks.
    """
    sections: list[_Section] = []
    heading_stack: list[tuple[int, str]] = []
    buf: list[str] = []
    in_fence = False

    def _current_path() -> str:
        return " > ".join(title for _, title in heading_stack) or "Overview"

    def _flush() -> None:
        body = "\n".join(buf).strip()
        buf.clear()
        if body:
            sections.append(_Section(path=_current_path(), body=body))

    for line in markdown.split("\n"):
        stripped = line.strip()
        if stripped.startswith("```"):
            in_fence = not in_fence
            buf.append(line)
            continue

        if not in_fence and (m := _HEADING_RE.match(stripped)):
            _flush()
            level = len(m.group(1))
            title = m.group(2).strip()
            while heading_stack and heading_stack[-1][0] >= level:
                heading_stack.pop()
            heading_stack.append((level, title))
            continue

        buf.append(line)

    _flush()
    return sections


def _is_table_block(block: str) -> bool:
    lines = [ln for ln in block.splitlines() if ln.strip()]
    return len(lines) >= 2 and "|" in lines[0] and bool(_TABLE_SEP_RE.match(lines[1]))


def _split_table(block: str, max_tokens: int) -> list[str]:
    """Split an oversized Markdown table row-by-row, repeating header + separator."""
    lines = [ln for ln in block.splitlines() if ln.strip()]
    header = lines[:2]
    data_rows = lines[2:]
    if not data_rows:
        return [block]

    header_text = "\n".join(header)
    header_tokens = estimate_tokens(header_text)
    chunks: list[str] = []
    current_rows: list[str] = []
    current_tokens = header_tokens

    for row in data_rows:
        row_tokens = estimate_tokens(row)
        if current_rows and current_tokens + row_tokens > max_tokens:
            chunks.append("\n".join([*header, *current_rows]))
            current_rows = [row]
            current_tokens = header_tokens + row_tokens
        else:
            current_rows.append(row)
            current_tokens += row_tokens

    if current_rows:
        chunks.append("\n".join([*header, *current_rows]))
    return chunks


def _split_oversized_text(block: str, max_tokens: int, overlap_tokens: int) -> list[str]:
    """Split an oversized prose block cleanly on word boundaries with overlap."""
    words = block.split()
    max_chars = max_tokens * 4
    overlap_chars = overlap_tokens * 4
    parts: list[str] = []
    start = 0

    while start < len(words):
        end = start
        char_len = 0
        while end < len(words) and (end == start or char_len + len(words[end]) + 1 <= max_chars):
            char_len += len(words[end]) + (1 if end > start else 0)
            end += 1
        parts.append(" ".join(words[start:end]))
        if end >= len(words):
            break

        # Step backwards to create clean word-level overlap
        back_chars = 0
        next_start = end
        while next_start > start + 1 and back_chars < overlap_chars:
            next_start -= 1
            back_chars += len(words[next_start]) + 1
        start = next_start

    return parts


def _split_blocks(body: str) -> list[str]:
    """Split a section body into logical blocks (keeping Markdown tables intact)."""
    blocks: list[str] = []
    current: list[str] = []
    in_table = False

    def _flush() -> None:
        text = "\n".join(current).strip()
        current.clear()
        if text:
            blocks.append(text)

    lines = body.splitlines()
    i = 0
    while i < len(lines):
        line = lines[i]
        stripped = line.strip()

        # Detect start of a Markdown table (header line + separator line)
        if (
            not in_table
            and "|" in stripped
            and i + 1 < len(lines)
            and _TABLE_SEP_RE.match(lines[i + 1].strip())
        ):
            _flush()
            in_table = True
            current.append(line)
            current.append(lines[i + 1])
            i += 2
            continue

        if in_table:
            if "|" in stripped and stripped:
                current.append(line)
                i += 1
                continue
            _flush()
            in_table = False
            # Fall through to handle current non-table line

        if not stripped:
            _flush()
        else:
            current.append(line)
        i += 1

    _flush()
    return blocks


def _pack_section(
    section: _Section,
    *,
    max_tokens: int,
    overlap_tokens: int,
) -> list[_Section]:
    """Pack logical blocks of one section into chunks within `max_tokens`."""
    if estimate_tokens(section.body) <= max_tokens:
        return [section]

    raw_blocks = _split_blocks(section.body)
    atomic_blocks: list[str] = []
    for block in raw_blocks:
        if estimate_tokens(block) <= max_tokens:
            atomic_blocks.append(block)
        elif _is_table_block(block):
            atomic_blocks.extend(_split_table(block, max_tokens))
        else:
            atomic_blocks.extend(_split_oversized_text(block, max_tokens, overlap_tokens))

    packed: list[_Section] = []
    buf: list[str] = []
    buf_tokens = 0

    for block in atomic_blocks:
        b_tokens = estimate_tokens(block)
        if buf and buf_tokens + b_tokens > max_tokens:
            packed.append(_Section(path=section.path, body="\n\n".join(buf)))
            buf = [block]
            buf_tokens = b_tokens
        else:
            buf.append(block)
            buf_tokens += b_tokens

    if buf:
        packed.append(_Section(path=section.path, body="\n\n".join(buf)))

    return packed


def _merge_tiny_sections(
    sections: list[_Section],
    *,
    min_tokens: int,
    max_tokens: int,
) -> list[_Section]:
    """Merge tiny fragments (< `min_tokens`) with a neighbor when budget permits."""
    if len(sections) <= 1:
        return sections

    merged: list[_Section] = []
    merge_cap = int(max_tokens * 1.2)

    for sec in sections:
        if (
            merged
            and estimate_tokens(sec.body) < min_tokens
            and estimate_tokens(merged[-1].body) + estimate_tokens(sec.body) <= merge_cap
        ):
            prev = merged[-1]
            combined_path = prev.path if prev.path == sec.path else f"{prev.path} | {sec.path}"
            merged[-1] = _Section(path=combined_path, body=f"{prev.body}\n\n{sec.body}")
        else:
            merged.append(sec)

    # Handle case where the very first section itself was tiny
    if (
        len(merged) > 1
        and estimate_tokens(merged[0].body) < min_tokens
        and estimate_tokens(merged[0].body) + estimate_tokens(merged[1].body) <= merge_cap
    ):
        first, second = merged[0], merged[1]
        combined_path = first.path if first.path == second.path else f"{first.path} | {second.path}"
        merged[1] = _Section(path=combined_path, body=f"{first.body}\n\n{second.body}")
        merged.pop(0)

    return merged


def build_contextual_text(
    *,
    program_name: str,
    title: str,
    section_path: str,
    academic_year: str | None,
    content: str,
) -> str:
    """Prepend structured metadata so dense & lexical indexes preserve full context."""
    doc_line = f"{title} (Cycle: {academic_year})" if academic_year else title
    return f"Program: {program_name}\nDocument: {doc_line}\nSection: {section_path}\n\n{content}"


def chunk_markdown(
    markdown: str,
    *,
    program_name: str,
    title: str,
    academic_year: str | None = None,
    max_tokens: int = 480,
    min_tokens: int = 60,
    overlap_tokens: int = 48,
) -> list[DraftChunk]:
    """Chunk normalized Markdown into contextually enriched, table-safe DraftChunks."""
    normalized = normalize_markdown(markdown)
    if not normalized:
        return []

    raw_sections = _parse_sections(normalized)
    packed_sections: list[_Section] = []
    for sec in raw_sections:
        packed_sections.extend(
            _pack_section(sec, max_tokens=max_tokens, overlap_tokens=overlap_tokens)
        )

    final_sections = _merge_tiny_sections(
        packed_sections, min_tokens=min_tokens, max_tokens=max_tokens
    )

    drafts: list[DraftChunk] = []
    for idx, sec in enumerate(final_sections):
        contextual = build_contextual_text(
            program_name=program_name,
            title=title,
            section_path=sec.path,
            academic_year=academic_year,
            content=sec.body,
        )
        drafts.append(
            DraftChunk(
                chunk_index=idx,
                section_path=sec.path,
                content=sec.body,
                contextual_text=contextual,
                chunk_hash=sha256_hex(contextual),
                token_count=estimate_tokens(contextual),
            )
        )
    return drafts
