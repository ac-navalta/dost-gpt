import chromadb
import ollama

from dostgpt.config import settings


def embed_text(text: str) -> list[float]:
    response = ollama.embed(model=settings.ollama_embed_model, input=text)
    return response["embeddings"][0]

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
    embeddings = [embed_text(c["text"]) for c in chunks]
    documents = [c["text"] for c in chunks]
    metadatas = [c["metadata"] for c in chunks]
    collection.add(ids=ids, embeddings=embeddings, documents=documents, metadatas=metadatas)

def query(text: str, k: int):
    collection = get_collection()
    query_embedding = embed_text(text)
    return collection.query(query_embeddings=[query_embedding], n_results=k)