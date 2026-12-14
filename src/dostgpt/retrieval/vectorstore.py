import logging
import math
import re
from collections import Counter
from functools import cache

import chromadb
from google.genai import errors as genai_errors
from google.genai import types

from dostgpt.config import settings
from dostgpt.gemini import client, gemini_retry
from dostgpt.ingestion.loader import load_documents
from dostgpt.ingestion.splitter import chunk_documents

logger = logging.getLogger(__name__)

# Gemini's embedding endpoint accepts up to 100 texts per request.
EMBED_BATCH_SIZE = 100

_TOKEN_RE = re.compile(r"[a-z0-9]+(?:\.[a-z0-9]+)?")
_STOPWORDS = frozenset({
    "a", "an", "and", "are", "as", "at", "be", "by", "can", "do", "does", "for",
    "from", "how", "i", "if", "in", "is", "it", "may", "much", "must", "my", "of",
    "on", "or", "should", "that", "the", "their", "there", "these", "this", "to",
    "under", "was", "what", "when", "where", "which", "who", "will", "with",
})


@gemini_retry
def _embed_call(batch: list[str], task_type: str):
    return client.models.embed_content(
        model=settings.gemini_embed_model,
        contents=batch,
        config=types.EmbedContentConfig(task_type=task_type),
    )


def embed_texts(texts: list[str], task_type: str) -> list[list[float]]:
    """Embed many texts in as few API calls as possible (one call per 100 texts)."""
    embeddings = []
    for i in range(0, len(texts), EMBED_BATCH_SIZE):
        result = _embed_call(texts[i:i + EMBED_BATCH_SIZE], task_type)
        embeddings.extend(e.values for e in result.embeddings)
    return embeddings


def _client() -> chromadb.ClientAPI:
    return chromadb.PersistentClient(path=settings.chroma_path)


def get_collection():
    # Cosine distance suits Gemini embeddings and keeps max_cosine_distance
    # interpretable (0 = identical, 1 = unrelated).
    return _client().get_or_create_collection(
        settings.collection_name, metadata={"hnsw:space": "cosine"}
    )


def _tokenize(text: str) -> list[str]:
    return [tok for tok in _TOKEN_RE.findall(text.lower()) if tok not in _STOPWORDS]


@cache
def _kb_bm25_index() -> tuple[list[dict], list[Counter[str]], dict[str, float], float]:
    """Build an in-memory BM25 index over the knowledge-base chunks for hybrid lexical retrieval."""
    try:
        docs = load_documents(settings.knowledge_base_path)
        chunks = chunk_documents(docs) if docs else []
    except (OSError, ValueError, RuntimeError) as exc:
        logger.warning("Failed to load KB chunks for lexical index: %s", exc)
        chunks = []

    if not chunks:
        try:
            col_data = get_collection().get(include=["documents", "metadatas"])
            chunks = [
                {
                    "id": cid,
                    "text": doc,
                    "embed_text": f"{meta.get('program_name', '')}\n{meta.get('title', '')} > {meta.get('section', '')}\n\n{doc}",
                    "metadata": meta,
                }
                for cid, doc, meta in zip(
                    col_data.get("ids") or [],
                    col_data.get("documents") or [],
                    col_data.get("metadatas") or [],
                )
            ]
        except (OSError, ValueError, RuntimeError, KeyError) as exc:
            logger.warning("Failed to read collection for lexical index: %s", exc)
            chunks = []

    term_freqs: list[Counter[str]] = []
    doc_freqs: Counter[str] = Counter()
    total_len = 0

    for c in chunks:
        searchable = c.get("embed_text") or c["text"]
        tokens = _tokenize(searchable)
        tf = Counter(tokens)
        term_freqs.append(tf)
        total_len += len(tokens)
        for term in tf:
            doc_freqs[term] += 1

    n_docs = max(len(chunks), 1)
    avg_dl = max(total_len / n_docs, 1.0)
    idf = {
        term: math.log(1.0 + (n_docs - df + 0.5) / (df + 0.5))
        for term, df in doc_freqs.items()
    }
    return chunks, term_freqs, idf, avg_dl


def _lexical_search(query: str, k: int, program: str | None = None) -> list[dict]:
    """Retrieve top k chunks using BM25 + exact phrase/code matching."""
    chunks, term_freqs, idf, avg_dl = _kb_bm25_index()
    if not chunks:
        return []

    q_tokens = _tokenize(query)
    if not q_tokens:
        return []

    q_lower = query.lower()
    # Extract multi-word phrases or specific form codes (e.g., "form c", "form e5", "ra 10612", "eo 128")
    special_phrases = re.findall(r"\b(?:form\s+[a-z0-9]+|ra\s+\d+|eo\s+\d+|executive\s+order\s+(?:no\.\s*)?\d+|\d+%|\d+mb)\b", q_lower)

    k1 = 1.5
    b = 0.75
    scored: list[tuple[float, dict]] = []

    for chunk, tf in zip(chunks, term_freqs):
        meta = chunk.get("metadata") or {}
        if program and meta.get("program") not in (program, "scholarships_portal"):
            continue

        dl = sum(tf.values()) or 1
        score = 0.0
        for term in q_tokens:
            freq = tf.get(term, 0)
            if not freq:
                continue
            term_idf = idf.get(term, 0.5)
            score += term_idf * (freq * (k1 + 1.0)) / (freq + k1 * (1.0 - b + b * (dl / avg_dl)))

        if score <= 0:
            continue

        doc_lower = (chunk.get("embed_text") or chunk["text"]).lower()
        for phrase in special_phrases:
            if phrase in doc_lower:
                score += 6.0

        scored.append((score, chunk))

    scored.sort(key=lambda x: x[0], reverse=True)
    top = scored[:k]
    if not top:
        return []

    max_score = max(top[0][0], 1.0)
    results = []
    for rank, (score, chunk) in enumerate(top):
        # Map high BM25 relevance to a cosine-compatible distance within max_cosine_distance
        norm = min(score / max_score, 1.0)
        synthetic_distance = round(0.18 + (1.0 - norm) * 0.22 + rank * 0.005, 4)
        results.append({
            "text": chunk["text"],
            "metadata": chunk["metadata"],
            "distance": synthetic_distance,
            "lexical_score": round(score, 3),
        })
    return results


@cache
def _chroma_id_lookup() -> dict[str, dict]:
    """Map chunk ID -> {text, metadata} from ChromaDB to stitch split/orphan chunks."""
    try:
        data = get_collection().get(include=["documents", "metadatas"])
        return {
            cid: {"id": cid, "text": doc, "metadata": meta}
            for cid, doc, meta in zip(
                data.get("ids") or [],
                data.get("documents") or [],
                data.get("metadatas") or [],
            )
        }
    except (OSError, ValueError, RuntimeError, KeyError):
        return {}


def _stitch_orphan_or_split(doc: str, meta: dict, chunk_id: str | None = None) -> tuple[str, dict]:
    """If a ChromaDB chunk is a tiny heading-only fragment or detached PRIORITY PROGRAMS list,
    stitch its adjacent sibling chunk so context is complete.
    """
    if not chunk_id or "-" not in chunk_id:
        return doc, meta
    lookup = _chroma_id_lookup()
    if not lookup:
        return doc, meta

    prefix, idx_str = chunk_id.rsplit("-", 1)
    if not idx_str.isdigit():
        return doc, meta
    idx = int(idx_str)

    section = (meta.get("section") or "").strip()
    stripped = doc.strip()

    # Case 1: Tiny heading-only fragment (e.g., "## ELIGIBILITY" with no body) -> stitch next chunk
    if len(stripped) < 120:
        next_chunk = lookup.get(f"{prefix}-{idx + 1}")
        if next_chunk:
            next_sec = next_chunk["metadata"].get("section", "")
            merged_sec = ", ".join(dict.fromkeys(filter(None, [section, next_sec])))
            return f"{stripped}\n\n{next_chunk['text'].strip()}", {**meta, "section": merged_sec}

    # Case 2: Detached "PRIORITY PROGRAMS" chunk in ASTHRDP/ERDT -> stitch preceding chunk's university header
    if section == "PRIORITY PROGRAMS" and idx > 0:
        prev_chunk = lookup.get(f"{prefix}-{idx - 1}")
        if prev_chunk and "### " in prev_chunk["text"]:
            last_h3_parts = re.split(r"(?=^###\s)", prev_chunk["text"].strip(), flags=re.MULTILINE)
            uni_header = last_h3_parts[-1].strip()
            # Trim any trailing ### next-university block from the end of this chunk
            current_parts = re.split(r"(?=^###\s)", stripped, flags=re.MULTILINE)
            main_programs = current_parts[0].strip()
            return f"{uni_header}\n\n{main_programs}", meta

    return doc, meta


def rebuild_collection(chunks: list[dict]) -> None:
    """Replace the whole collection with `chunks`.

    Drops the old collection first: Chroma's add() silently skips ids that
    already exist, so adding on top of an old index would keep stale chunks.
    Chunks need "id", "text" (what the LLM sees), "embed_text" (what gets
    embedded) and "metadata".
    """
    client_db = _client()
    if settings.collection_name in [c.name for c in client_db.list_collections()]:
        client_db.delete_collection(settings.collection_name)
    collection = get_collection()

    embeddings = embed_texts([c["embed_text"] for c in chunks], task_type="RETRIEVAL_DOCUMENT")
    collection.add(
        ids=[c["id"] for c in chunks],
        embeddings=embeddings,
        documents=[c["text"] for c in chunks],
        metadatas=[c["metadata"] for c in chunks],
    )
    _kb_bm25_index.cache_clear()
    _chroma_id_lookup.cache_clear()


def query_candidates(text: str, k: int, program: str | None = None) -> list[dict]:
    """Return candidate chunks combining dense ChromaDB vector search and BM25 lexical search."""
    dense_candidates: list[dict] = []
    try:
        query_embedding = embed_texts([text], task_type="RETRIEVAL_QUERY")[0]
        where_filter = {"program": {"$in": [program, "scholarships_portal"]}} if program else None
        try:
            results = get_collection().query(
                query_embeddings=[query_embedding],
                n_results=k,
                where=where_filter,
            )
        except (OSError, ValueError, RuntimeError, KeyError):
            results = get_collection().query(query_embeddings=[query_embedding], n_results=k)

        ids = (results.get("ids") or [[]])[0]
        docs = (results.get("documents") or [[]])[0]
        metas = (results.get("metadatas") or [[]])[0]
        dists = (results.get("distances") or [[]])[0]

        for cid, doc, meta, dist in zip(ids, docs, metas, dists):
            stitched_doc, stitched_meta = _stitch_orphan_or_split(doc, meta, cid)
            dense_candidates.append({
                "text": stitched_doc,
                "metadata": stitched_meta,
                "distance": float(dist),
            })
    except (genai_errors.APIError, OSError, ValueError, RuntimeError, KeyError) as exc:
        logger.warning("Dense vector query failed (%s); falling back to lexical BM25 retrieval", exc)

    lexical_k = max(k // 2, 8)
    lexical_candidates = _lexical_search(text, k=lexical_k, program=program)

    # Fuse dense and lexical candidates, deduplicating by normalized text prefix
    merged: list[dict] = []
    seen_signatures: set[str] = set()

    def _sig(c: dict) -> str:
        meta = c.get("metadata") or {}
        norm = re.sub(r"\s+", " ", c["text"]).strip().lower()[:240]
        return f"{meta.get('program', '')}:{norm}"

    for cand in dense_candidates:
        sig = _sig(cand)
        if sig not in seen_signatures:
            seen_signatures.add(sig)
            merged.append(cand)

    for cand in lexical_candidates:
        sig = _sig(cand)
        if sig not in seen_signatures:
            seen_signatures.add(sig)
            merged.append(cand)

    return merged
