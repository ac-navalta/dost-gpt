"""Header-aware chunking for knowledge-base Markdown.

Each document is split at its "## " headings. Small neighbouring sections are
packed together up to `target_size` characters so retrieval doesn't return a
pile of tiny fragments; sections longer than `max_size` are split first along
`### ` subheadings (if present) and then on paragraph or line boundaries.

Every chunk carries two texts:
- "text": the chunk itself, shown to the LLM.
- "embed_text": the chunk prefixed with program / title / section. Many
  programs use the same headings ("Eligibility", "Benefits"), so embedding
  that context is what lets "JLSS benefits" find the JLSS chunk rather
  than the undergraduate one.
"""

import hashlib
import re

_H1 = re.compile(r"^#\s+(.+)$", re.MULTILINE)
_H2 = re.compile(r"^##\s+(.+)$", re.MULTILINE)
_H3 = re.compile(r"^###\s+(.+)$", re.MULTILINE)
_MIN_TAIL_CHARS = 150


def _sections(body: str) -> tuple[str, list[tuple[str, str]]]:
    """Return (title, [(section_name, section_text), ...]), merging empty banner headings."""
    title_match = _H1.search(body)
    title = title_match.group(1).strip() if title_match else ""
    body_without_h1 = _H1.sub("", body, count=1).strip() if title_match else body
    raw_sections: list[tuple[str, str]] = []
    for part in re.split(r"(?=^##\s)", body_without_h1, flags=re.MULTILINE):
        part = part.strip()
        if not part:
            continue
        heading = _H2.match(part)
        raw_sections.append((heading.group(1).strip() if heading else "Overview", part))

    # Merge heading-only sections (## Heading with no body text) into the next section
    # so they never get emitted as standalone empty chunks.
    merged: list[tuple[str, str]] = []
    pending_names: list[str] = []
    pending_parts: list[str] = []
    for name, part in raw_sections:
        body_after_h2 = _H2.sub("", part, count=1).strip()
        if not body_after_h2:
            pending_names.append(name)
            pending_parts.append(part)
            continue
        if pending_names:
            combined_name = ", ".join(dict.fromkeys([*pending_names, name]))
            combined_part = "\n\n".join([*pending_parts, part])
            merged.append((combined_name, combined_part))
            pending_names, pending_parts = [], []
        else:
            merged.append((name, part))

    if pending_parts:
        if merged:
            prev_name, prev_part = merged[-1]
            combined_name = ", ".join(dict.fromkeys([prev_name, *pending_names]))
            merged[-1] = (combined_name, "\n\n".join([prev_part, *pending_parts]))
        else:
            merged.append((", ".join(dict.fromkeys(pending_names)), "\n\n".join(pending_parts)))

    return title, merged


def _split_long(text: str, max_size: int) -> list[str]:
    """Split text into pieces <= max_size, preferring paragraph, then line breaks."""
    if len(text) <= max_size:
        return [text]
    for separator in ("\n\n", "\n"):
        raw_parts = text.split(separator)
        if len(raw_parts) > 1:
            # Recursively split any single oversized part first so a short leading
            # heading can pack together with the start of a long list/table.
            parts = [
                sub
                for part in raw_parts
                for sub in (_split_long(part, max_size) if len(part) > max_size else [part])
            ]
            pieces, current = [], ""
            for part in parts:
                if current and len(current) + len(separator) + len(part) > max_size:
                    pieces.append(current)
                    current = part
                else:
                    current = f"{current}{separator}{part}" if current else part
            if current:
                pieces.append(current)
            if len(pieces) >= 2 and len(pieces[-1].strip()) < _MIN_TAIL_CHARS:
                pieces[-2] = f"{pieces[-2]}{separator}{pieces[-1]}"
                pieces.pop()
            return pieces
    return [text[i:i + max_size] for i in range(0, len(text), max_size)]


def _split_section(name: str, text: str, target_size: int, max_size: int) -> list[tuple[list[str], str]]:
    """Split a large `## ` section along `### ` subheadings when present, else paragraph boundaries."""
    h3_parts = [p.strip() for p in re.split(r"(?=^###\s)", text, flags=re.MULTILINE) if p.strip()]
    if len(h3_parts) > 1 and any(_H3.match(p) for p in h3_parts):
        header_line = f"## {name}"
        intro = ""
        raw_sub_blocks: list[tuple[str, str]] = []
        for idx, part in enumerate(h3_parts):
            m3 = _H3.match(part)
            if idx == 0 and not m3:
                intro = part
            else:
                sub_name = m3.group(1).strip() if m3 else name
                raw_sub_blocks.append((f"{name} > {sub_name}", part))

        # Merge empty ### subheadings into the next subsection
        sub_blocks: list[tuple[str, str]] = []
        pending_labels: list[str] = []
        pending_texts: list[str] = []
        for label, part in raw_sub_blocks:
            body_after_h3 = _H3.sub("", part, count=1).strip()
            if not body_after_h3:
                pending_labels.append(label)
                pending_texts.append(part)
                continue
            if pending_labels:
                combined_label = ", ".join(dict.fromkeys([*pending_labels, label]))
                combined_text = "\n\n".join([*pending_texts, part])
                sub_blocks.append((combined_label, combined_text))
                pending_labels, pending_texts = [], []
            else:
                sub_blocks.append((label, part))
        if pending_texts and sub_blocks:
            prev_l, prev_t = sub_blocks[-1]
            sub_blocks[-1] = (", ".join(dict.fromkeys([prev_l, *pending_labels])), "\n\n".join([prev_t, *pending_texts]))

        if sub_blocks:
            if intro:
                first_label, first_part = sub_blocks[0]
                sub_blocks[0] = (first_label, f"{intro}\n\n{first_part}")

            groups: list[tuple[list[str], str]] = []
            cur_names: list[str] = []
            cur_buf = ""
            for sub_label, sub_text in sub_blocks:
                framed_sub = sub_text if sub_text.startswith("## ") else f"{header_line}\n\n{sub_text}"
                if len(framed_sub) > max_size:
                    if cur_buf:
                        groups.append((cur_names, cur_buf))
                        cur_names, cur_buf = [], ""
                    for piece in _split_long(sub_text, max_size):
                        piece_framed = piece if piece.startswith("## ") else f"{header_line}\n\n{piece}"
                        groups.append(([sub_label], piece_framed))
                    continue

                candidate = f"{cur_buf}\n\n{sub_text}" if cur_buf else framed_sub
                if cur_buf and (len(candidate) > target_size or len(candidate) > max_size):
                    groups.append((cur_names, cur_buf))
                    cur_names = [sub_label]
                    cur_buf = framed_sub
                else:
                    cur_names.append(sub_label)
                    cur_buf = candidate
            if cur_buf:
                groups.append((cur_names, cur_buf))
            return groups

    header_line = f"## {name}"
    pieces = _split_long(text, max_size)
    result: list[tuple[list[str], str]] = []
    for idx, piece in enumerate(pieces):
        if idx > 0 and not piece.startswith("## "):
            piece = f"{header_line}\n\n{piece}"
        result.append(([name], piece))
    return result


def chunk_documents(documents: list[dict], target_size: int = 800, max_size: int = 1500) -> list[dict]:
    """documents: output of loader.load_documents. Returns chunks ready for the vector store."""
    chunks = []
    for doc in documents:
        meta = doc["metadata"]
        title, sections = _sections(doc["text"])
        title = title or meta.get("title", meta["source"])
        doc_key = meta.get("source_url") or meta["source"]

        # (section names, text) groups, each <= max_size
        groups: list[tuple[list[str], str]] = []
        names, buffer = [], ""
        for name, text in sections:
            if len(text) > max_size:
                # If buffer holds only a very short intro/heading (< _MIN_TAIL_CHARS),
                # prepend it to the oversized section instead of flushing a tiny orphan.
                if buffer and len(buffer.strip()) < _MIN_TAIL_CHARS and max_size >= 300:
                    name = ", ".join(dict.fromkeys([*names, name]))
                    text = f"{buffer}\n\n{text}"
                    names, buffer = [], ""
                elif buffer:
                    groups.append((names, buffer))
                    names, buffer = [], ""
                groups.extend(_split_section(name, text, target_size, max_size))
                continue
            if buffer and len(buffer) + len(text) > target_size:
                groups.append((names, buffer))
                names, buffer = [], ""
            buffer = f"{buffer}\n\n{text}" if buffer else text
            names.append(name)
        if buffer:
            groups.append((names, buffer))

        program_name = meta.get("program_name", "")
        for i, (section_names, text) in enumerate(groups):
            section = ", ".join(dict.fromkeys(section_names))
            chunk_id = f"{hashlib.sha1(doc_key.encode()).hexdigest()[:12]}-{i}"
            chunks.append({
                "id": chunk_id,
                "text": text,
                "embed_text": f"{program_name}\n{title} > {section}\n\n{text}".strip(),
                "metadata": {**meta, "title": title, "section": section},
            })
    return chunks
