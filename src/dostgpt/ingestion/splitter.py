import re


def split_documents_naive(documents: list[dict], chunk_size: int = 800) -> list[dict]:
    """Fixed-size chunking with no header awareness. Good enough to prove the pipeline works."""
    chunks = []
    for doc in documents:
        text = doc["text"]
        for i in range(0, len(text), chunk_size):
            chunks.append({
                "text": text[i:i + chunk_size],
                "metadata": {"source": doc["source"]},
            })
    return chunks

def _extract_sections(text: str) -> list[dict]:
    """Split raw markdown into header-delimited sections: one entry per
    ## heading, each carrying the H1 title as metadata."""
    sections = re.split(r'(?=^##\s)', text, flags=re.MULTILINE)

    title_match = re.search(r'^#\s+(.+)$', text, re.MULTILINE)
    title = title_match.group(1) if title_match else "Unknown Document"

    parsed = []
    for section in sections:
        section = section.strip()
        if not section:
            continue
        section_match = re.search(r'^##\s+(.+)$', section, re.MULTILINE)
        section_name = section_match.group(1) if section_match else "General"
        parsed.append({"text": section, "document": title, "section": section_name})
    return parsed


def split_documents_bin_packed(
    documents: list[dict], target_size: int = 800, max_size: int = 1500
) -> list[dict]:
    """
    Header-aware bin-packing chunker:
    - Never splits a document mid-section unless that section alone exceeds max_size.
    - Packs multiple small adjacent sections together up to target_size, avoiding a
      pile of tiny near-useless chunks.
    - Oversized sections get split further, on paragraph breaks.
    """
    chunks = []

    for doc in documents:
        sections = _extract_sections(doc["text"])
        bin_text, bin_sections = "", []

        def flush_bin():
            if bin_text.strip():
                chunks.append({
                    "text": bin_text.strip(),
                    "metadata": {
                        "source": doc["source"],
                        "document": bin_sections[0]["document"],
                        "section": ", ".join(s["section"] for s in bin_sections),
                    },
                })

        for section in sections:
            section_text = section["text"]

            if len(section_text) > max_size:
                flush_bin()
                bin_text, bin_sections = "", []
                sub_chunk = ""
                for para in section_text.split("\n\n"):
                    if len(sub_chunk) + len(para) > max_size and sub_chunk:
                        chunks.append({
                            "text": sub_chunk.strip(),
                            "metadata": {
                                "source": doc["source"],
                                "document": section["document"],
                                "section": section["section"],
                            },
                        })
                        sub_chunk = ""
                    sub_chunk += para + "\n\n"
                if sub_chunk.strip():
                    chunks.append({
                        "text": sub_chunk.strip(),
                        "metadata": {
                            "source": doc["source"],
                            "document": section["document"],
                            "section": section["section"],
                        },
                    })
                continue

            if len(bin_text) + len(section_text) > target_size and bin_text:
                flush_bin()
                bin_text, bin_sections = "", []

            bin_text += section_text + "\n\n"
            bin_sections.append(section)

        flush_bin()

    return chunks