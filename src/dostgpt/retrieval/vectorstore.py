import chromadb
from google import genai
from google.genai import types

from dostgpt.config import settings

_client = genai.Client(api_key=settings.google_api_key)

def embed_text(text: str, task_type: str = "RETRIEVAL_DOCUMENT") -> list[float]:
    result = _client.models.embed_content(
        model=settings.gemini_embed_model,
        contents=text,
        config=types.EmbedContentConfig(task_type=task_type),
    )
    return result.embeddings[0].values


def get_collection():
    client = chromadb.PersistentClient(path=settings.chroma_path)
    return client.get_or_create_collection("dostgpt")

def reset_collection():
    """Delete and recreate the collection so rebuilds start clean.
    Without this, re-running build_index.py after changing the chunker
    would silently keep the OLD chunks — Chroma's add() skips ids that
    already exist rather than overwriting them."""
    client = chromadb.PersistentClient(path=settings.chroma_path)
    client.delete_collection("dostgpt")
    return client.get_or_create_collection("dostgpt")

def add_chunks(chunks: list[dict]):
    collection = reset_collection()
    ids = [str(i) for i in range(len(chunks))]
    embeddings = [embed_text(c["text"], task_type="RETRIEVAL_DOCUMENT") for c in chunks]
    documents = [c["text"] for c in chunks]
    metadatas = [c["metadata"] for c in chunks]
    collection.add(ids=ids, embeddings=embeddings, documents=documents, metadatas=metadatas)

def query(text: str, k: int):
    collection = get_collection()
    query_embedding = embed_text(text, task_type="RETRIEVAL_QUERY")
    return collection.query(query_embeddings=[query_embedding], n_results=k)

def query_candidates(text: str, k: int) -> list[dict]:
    """Like query(), but returns a flat list of {text, metadata, distance}
    dicts instead of Chroma's raw nested result — easier to filter and rerank."""
    results = query(text, k)
    candidates = []
    for doc, meta, dist in zip(
        results["documents"][0], results["metadatas"][0], results["distances"][0]
    ):
        candidates.append({"text": doc, "metadata": meta, "distance": dist})
    return candidates