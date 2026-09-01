import chromadb
from google import genai
from google.genai import types
from tenacity import retry, retry_if_exception, stop_after_attempt, wait_exponential

from dostgpt.config import settings

_client = genai.Client(api_key=settings.google_api_key)

def _is_rate_limited(exc: BaseException) -> bool:
    return "RESOURCE_EXHAUSTED" in str(exc) or "429" in str(exc)

@retry(
    retry=retry_if_exception(_is_rate_limited),
    wait=wait_exponential(multiplier=5, min=5, max=60),
    stop=stop_after_attempt(6),
)

def _embed_call(batch: list[str], task_type: str):
    return _client.models.embed_content(
        model=settings.gemini_embed_model,
        contents=batch,
        config=types.EmbedContentConfig(task_type=task_type),
    )

def embed_texts(texts: list[str], task_type: str, batch_size: int = 100) -> list[list[float]]:
    """Embed many texts in as few API calls as possible.

    Gemini's embedding endpoint accepts a LIST of texts per request and
    returns a matching list of embeddings — one call can cover up to
    ~100 texts. batch_size caps each request so a large knowledge base
    still splits into a handful of calls instead of one call per text.
    """
    all_embeddings = []
    for i in range(0, len(texts), batch_size):
        batch = texts[i:i + batch_size]
        result = _embed_call(batch, task_type)
        all_embeddings.extend(e.values for e in result.embeddings)
    return all_embeddings

def embed_text(text: str, task_type: str = "RETRIEVAL_DOCUMENT") -> list[float]:
    return embed_texts([text], task_type=task_type)[0]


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
    texts = [c["text"] for c in chunks]
    embeddings = embed_texts(texts, task_type="RETRIEVAL_DOCUMENT")
    documents = texts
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