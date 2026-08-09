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