"""Read knowledge-base Markdown files (YAML front-matter + Markdown body)."""

from pathlib import Path

import yaml

FRONT_MATTER_DELIMITER = "---"


def parse_markdown(raw: str) -> tuple[dict[str, str], str]:
    """Split a file into (front-matter dict, body). Files without front-matter get {}."""
    if raw.startswith(FRONT_MATTER_DELIMITER + "\n"):
        end = raw.find("\n" + FRONT_MATTER_DELIMITER + "\n", len(FRONT_MATTER_DELIMITER))
        if end != -1:
            loaded = yaml.safe_load(raw[len(FRONT_MATTER_DELIMITER) + 1:end]) or {}
            meta = {k: str(v) for k, v in loaded.items()}  # Chroma metadata must be scalar
            return meta, raw[end + len(FRONT_MATTER_DELIMITER) + 2:].lstrip()
    return {}, raw


def load_documents(folder: str) -> list[dict]:
    """Return [{"text": body, "metadata": front-matter + "source"}] for every .md under folder."""
    docs = []
    root = Path(folder)
    for file in sorted(root.rglob("*.md")):
        meta, body = parse_markdown(file.read_text(encoding="utf-8"))
        meta["source"] = file.relative_to(root).as_posix()
        docs.append({"text": body, "metadata": meta})
    return docs
