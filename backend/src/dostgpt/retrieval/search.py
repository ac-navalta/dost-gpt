"""PostgreSQL-native Hybrid Search: pgvector HNSW dense + tsvector GIN sparse + RRF + Rerank."""

from __future__ import annotations

import logging
import re
import time
from collections.abc import Callable
from functools import lru_cache

from sqlalchemy import ColumnElement, Select, func, or_, select
from sqlalchemy.orm import Session

from dostgpt.core.gemini import embed_texts
from dostgpt.db.models import Chunk, Document, DocumentVersion
from dostgpt.retrieval.fusion import reciprocal_rank_fusion
from dostgpt.retrieval.reranker import GeminiListwiseReranker, PassthroughReranker, Reranker
from dostgpt.retrieval.schemas import RetrievalFilter, RetrievalResult, RetrievedChunk

logger = logging.getLogger(__name__)

QueryEmbedFn = Callable[[str], list[float]]

_TOKEN_RE = re.compile(r"[a-z0-9]+")
_CODE_PHRASE_RE = re.compile(
    r"\b(?:form\s+[a-z0-9]+|ra\s+\d+|eo\s+\d+|sy\s+\d{4}|ay\s+\d{4})\b", re.IGNORECASE
)
_DEGREE_OR_UNI_RE = re.compile(
    r"(?:\b(?:bs|bsed|bse|ms|phd|ph\.d\.|bachelor\s+(?:of|in)|master\s+(?:of|in)|doctor\s+of)\s+"
    r"[a-z][a-z\s&-]{2,42}?(?=\s+(?:at|in|under|for|covered|eligible|included|offered|a|an|is|are|or)\b|[?!.,]|$)|"
    r"\b(?:up\s+diliman|up\s+los\s+ba[nñ]os|up\s+manila|up\s+visayas|up\s+open\s+university|"
    r"ateneo\s+de\s+manila|de\s+la\s+salle|map[uú]a|msu-?iit|msu-?marawi|msu-?naawan|"
    r"nueva\s+vizcaya\s+state|university\s+of\s+santo\s+tomas|university\s+of\s+san\s+carlos|"
    r"central\s+luzon\s+state|visayas\s+state|batangas\s+state|central\s+mindanao|"
    r"saint\s+louis\s+university|philippine\s+normal\s+university|dlsu|admu|ust|nvsu|clsu|"
    r"upd|uplb|upm|upv|upou|pnu|usc|vsu|cmu|slu|usep|ustp|batstateu)\b)",
    re.IGNORECASE,
)

CATALOG_PROGRAMS: tuple[str, ...] = (
    "ugs",
    "jlss",
    "best_ip",
    "asthrdp",
    "erdt",
    "cbpsme",
    "strand",
    "fgs",
)
_STOPWORDS = frozenset(
    {
        "a",
        "about",
        "an",
        "and",
        "are",
        "as",
        "at",
        "be",
        "by",
        "can",
        "do",
        "does",
        "dost",
        "for",
        "from",
        "get",
        "how",
        "i",
        "if",
        "in",
        "is",
        "it",
        "may",
        "me",
        "much",
        "must",
        "my",
        "of",
        "on",
        "or",
        "please",
        "program",
        "programs",
        "scholar",
        "scholars",
        "scholarship",
        "scholarships",
        "sei",
        "should",
        "tell",
        "that",
        "the",
        "their",
        "there",
        "these",
        "this",
        "to",
        "under",
        "was",
        "what",
        "when",
        "where",
        "which",
        "who",
        "will",
        "with",
    }
)


@lru_cache(maxsize=256)
def _cached_query_embedding(normalized_query: str) -> tuple[float, ...]:
    vec = embed_texts([normalized_query], task_type="RETRIEVAL_QUERY")[0]
    return tuple(vec)


def default_query_embedder(query: str) -> list[float]:
    """Embed a search query using an LRU cache to protect free-tier Gemini quota."""
    normalized = " ".join(query.strip().lower().split())
    return list(_cached_query_embedding(normalized))


def build_relaxed_tsquery(query: str) -> str:
    """Build a safe PostgreSQL tsquery combining exact code phrases and relaxed OR terms.

    Avoids the strict-AND zero-hit failure mode of `websearch_to_tsquery` on long
    conversational questions while giving phrase matches (e.g., `ra <-> 10612`,
    `form <-> c`) higher cover-density rank via `ts_rank_cd`.
    """
    clauses: list[str] = []
    seen: set[str] = set()

    for phrase in _CODE_PHRASE_RE.findall(query):
        parts = _TOKEN_RE.findall(phrase.lower())
        if len(parts) >= 2:
            expr = " <-> ".join(parts)
            if expr not in seen:
                seen.add(expr)
                clauses.append(f"({expr})")

    for tok in _TOKEN_RE.findall(query.lower()):
        if tok in _STOPWORDS or len(tok) < 2:
            continue
        if tok not in seen:
            seen.add(tok)
            clauses.append(tok)

    return " | ".join(clauses)


def _apply_filters[*Ts](stmt: Select[*Ts], filters: RetrievalFilter) -> Select[*Ts]:
    """Push down SCD Type 2 temporal, program, and doc_type filters into SQL."""
    conditions: list[ColumnElement[bool]] = []

    if filters.academic_year:
        # Match documents targeting the requested cycle/year OR evergreen policies (NULL cycle)
        conditions.append(
            or_(
                DocumentVersion.academic_year.ilike(f"%{filters.academic_year}%"),
                DocumentVersion.academic_year.is_(None),
            )
        )
    elif not filters.include_historical:
        conditions.append(DocumentVersion.is_current.is_(True))

    if filters.programs:
        allowed_programs = set(filters.programs)
        if filters.include_portal_fallback and (allowed_programs & {"ugs", "jlss", "best_ip"}):
            allowed_programs.add("scholarships_portal")
        conditions.append(Document.program.in_(sorted(allowed_programs)))

    if filters.doc_types:
        conditions.append(Document.doc_type.in_(list(filters.doc_types)))

    return stmt.where(*conditions) if conditions else stmt


def _row_to_chunk(
    chunk: Chunk,
    version: DocumentVersion,
    doc: Document,
    *,
    dense_score: float | None = None,
    sparse_score: float | None = None,
) -> RetrievedChunk:
    return RetrievedChunk(
        chunk_id=chunk.id,
        document_id=doc.id,
        document_version_id=version.id,
        chunk_index=chunk.chunk_index,
        program=doc.program,
        program_name=doc.program_name,
        doc_type=doc.doc_type,
        title=doc.title,
        section_path=chunk.section_path,
        url=doc.url,
        academic_year=version.academic_year,
        is_current=version.is_current,
        valid_from=version.valid_from,
        last_verified_at=version.last_verified_at,
        content=chunk.content,
        contextual_text=chunk.contextual_text,
        dense_score=round(dense_score, 4) if dense_score is not None else None,
        sparse_score=round(sparse_score, 4) if sparse_score is not None else None,
    )


def search_dense(
    session: Session,
    query: str,
    *,
    k: int = 25,
    filters: RetrievalFilter | None = None,
    embed_query_fn: QueryEmbedFn = default_query_embedder,
) -> list[RetrievedChunk]:
    """Run pgvector HNSW cosine similarity search with push-down SQL filtering."""
    query_vec = embed_query_fn(query)
    distance_expr = Chunk.embedding.cosine_distance(query_vec).label("distance")

    stmt = (
        select(Chunk, DocumentVersion, Document, distance_expr)
        .join(DocumentVersion, Chunk.document_version_id == DocumentVersion.id)
        .join(Document, DocumentVersion.document_id == Document.id)
    )
    stmt = _apply_filters(stmt, filters or RetrievalFilter())
    stmt = stmt.order_by(distance_expr.asc()).limit(k)

    rows = session.execute(stmt).all()
    results: list[RetrievedChunk] = []
    for chunk, version, doc, distance in rows:
        similarity = max(0.0, 1.0 - float(distance))
        results.append(_row_to_chunk(chunk, version, doc, dense_score=similarity))
    return results


def search_sparse(
    session: Session,
    query: str,
    *,
    k: int = 25,
    filters: RetrievalFilter | None = None,
) -> list[RetrievedChunk]:
    """Run PostgreSQL tsvector + GIN cover-density lexical search."""
    tsquery_str = build_relaxed_tsquery(query)
    if not tsquery_str:
        return []

    tsq = func.to_tsquery("english", tsquery_str)
    # Normalization flag 33 (1 | 32): log-length normalization + [0, 1) compression
    rank_expr = func.ts_rank_cd(Chunk.tsv, tsq, 33).label("rank")

    stmt = (
        select(Chunk, DocumentVersion, Document, rank_expr)
        .join(DocumentVersion, Chunk.document_version_id == DocumentVersion.id)
        .join(Document, DocumentVersion.document_id == Document.id)
        .where(Chunk.tsv.op("@@")(tsq))
    )
    stmt = _apply_filters(stmt, filters or RetrievalFilter())
    stmt = stmt.order_by(rank_expr.desc()).limit(k)

    rows = session.execute(stmt).all()
    return [
        _row_to_chunk(chunk, version, doc, sparse_score=float(rank))
        for chunk, version, doc, rank in rows
    ]


def extract_exact_entities(query: str) -> list[str]:
    """Extract priority degree names or partner university mentions for exact SQL matching."""
    found: list[str] = []
    seen: set[str] = set()
    for match in _DEGREE_OR_UNI_RE.finditer(query):
        phrase = " ".join(match.group(0).strip().split())
        key = phrase.lower()
        if len(phrase) >= 3 and key not in seen:
            seen.add(key)
            found.append(phrase)
    return found[:4]


def search_exact_entities(
    session: Session,
    query: str,
    *,
    k: int = 8,
    filters: RetrievalFilter | None = None,
) -> list[RetrievedChunk]:
    """Exact substring search for degree names and partner universities in long lists."""
    entities = extract_exact_entities(query)
    if not entities:
        return []

    ilike_clauses = [Chunk.contextual_text.ilike(f"%{ent}%") for ent in entities]
    stmt = (
        select(Chunk, DocumentVersion, Document)
        .join(DocumentVersion, Chunk.document_version_id == DocumentVersion.id)
        .join(Document, DocumentVersion.document_id == Document.id)
        .where(or_(*ilike_clauses))
    )
    stmt = _apply_filters(stmt, filters or RetrievalFilter())
    stmt = stmt.order_by(Document.program.asc(), Chunk.chunk_index.asc()).limit(k)

    rows = session.execute(stmt).all()
    return [_row_to_chunk(chunk, version, doc, sparse_score=0.95) for chunk, version, doc in rows]


def retrieve_program_catalog(
    session: Session,
    *,
    programs: tuple[str, ...] = CATALOG_PROGRAMS,
) -> RetrievalResult:
    """Fetch one canonical overview chunk per DOST-SEI program for complete catalog comparisons."""
    t0 = time.perf_counter()
    stmt = (
        select(Chunk, DocumentVersion, Document)
        .join(DocumentVersion, Chunk.document_version_id == DocumentVersion.id)
        .join(Document, DocumentVersion.document_id == Document.id)
        .where(
            DocumentVersion.is_current.is_(True),
            Document.program.in_(list(programs)),
            Document.doc_type == "page",
        )
        .distinct(Document.program)
        .order_by(Document.program.asc(), Chunk.chunk_index.asc())
    )
    rows = session.execute(stmt).all()
    by_program = {
        doc.program: _row_to_chunk(chunk, version, doc, dense_score=0.95).with_scores(
            rrf_score=0.05,
            rerank_score=0.95,
        )
        for chunk, version, doc in rows
    }
    ordered = [by_program[p] for p in programs if p in by_program]
    elapsed_ms = round((time.perf_counter() - t0) * 1000, 1)
    return RetrievalResult(
        chunks=ordered,
        dense_count=len(ordered),
        sparse_count=0,
        fused_count=len(ordered),
        reranker_used="catalog_overview",
        top_relevance_score=0.95 if ordered else 0.0,
        latency_ms=elapsed_ms,
    )


def hybrid_retrieve(
    session: Session,
    query: str,
    *,
    filters: RetrievalFilter | None = None,
    dense_k: int = 25,
    sparse_k: int = 25,
    rrf_k: int = 60,
    dense_weight: float = 1.0,
    sparse_weight: float = 0.35,
    top_n: int = 6,
    embed_query_fn: QueryEmbedFn = default_query_embedder,
    reranker: Reranker | None = None,
) -> RetrievalResult:
    """Execute full two-stage hybrid retrieval: Dense + Sparse -> RRF -> Stage-2 Rerank."""
    t0 = time.perf_counter()
    active_filter = filters or RetrievalFilter()

    dense_hits: list[RetrievedChunk] = []
    try:
        dense_hits = search_dense(
            session,
            query,
            k=dense_k,
            filters=active_filter,
            embed_query_fn=embed_query_fn,
        )
    except Exception as exc:
        logger.warning("Dense search failed (%s); degrading gracefully to sparse-only FTS", exc)

    sparse_hits = search_sparse(session, query, k=sparse_k, filters=active_filter)
    exact_hits = search_exact_entities(session, query, k=8, filters=active_filter)
    if exact_hits:
        seen_sparse = {c.chunk_id for c in exact_hits}
        sparse_hits = exact_hits + [c for c in sparse_hits if c.chunk_id not in seen_sparse]

    fused = reciprocal_rank_fusion(
        dense_hits,
        sparse_hits,
        k=rrf_k,
        dense_weight=dense_weight,
        sparse_weight=sparse_weight,
        top_n=max(top_n * 2, 12),
    )

    active_reranker: Reranker = reranker if reranker is not None else GeminiListwiseReranker()
    if not fused:
        elapsed_ms = round((time.perf_counter() - t0) * 1000, 1)
        return RetrievalResult(
            chunks=[],
            dense_count=len(dense_hits),
            sparse_count=len(sparse_hits),
            fused_count=0,
            reranker_used=active_reranker.name,
            top_relevance_score=0.0,
            latency_ms=elapsed_ms,
        )

    final_chunks = active_reranker.rerank(query, fused, top_n=top_n)
    top_score = max((c.rerank_score or 0.0) for c in final_chunks) if final_chunks else 0.0
    elapsed_ms = round((time.perf_counter() - t0) * 1000, 1)

    return RetrievalResult(
        chunks=final_chunks,
        dense_count=len(dense_hits),
        sparse_count=len(sparse_hits),
        fused_count=len(fused),
        reranker_used=active_reranker.name,
        top_relevance_score=round(top_score, 4),
        latency_ms=elapsed_ms,
    )


def get_default_reranker(backend: str) -> Reranker:
    """Factory selecting configured Stage-2 reranker backend."""
    if backend == "gemini":
        return GeminiListwiseReranker()
    return PassthroughReranker()
