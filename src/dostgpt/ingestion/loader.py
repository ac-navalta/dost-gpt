from pathlib import Path


def load_documents(folder: str) -> list[dict]:
    """Returns list of {"text": ..., "source": ...} for each .md file."""
    docs = []
    for file in Path(folder).glob("*.md"):
        text = file.read_text(encoding="utf-8")
        docs.append({"text": text, "source": file.name})
    return docs