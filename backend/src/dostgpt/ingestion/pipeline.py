"""End-to-end incremental ingestion pipeline with two-level SHA-256 hashing & audit trail."""

from __future__ import annotations

import logging
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from datetime import UTC, datetime

from sqlalchemy import select
from sqlalchemy.orm import Session

from dostgpt.core.gemini import embed_texts
from dostgpt.db.models import Chunk, IngestionRun
from dostgpt.db.repositories import ChunkInput, CorpusRepository
from dostgpt.db.session import get_session
from dostgpt.ingestion.chunker import chunk_markdown
from dostgpt.ingestion.hashing import normalize_markdown, sha256_hex
from dostgpt.ingestion.schemas import ExtractedDocument

logger = logging.getLogger(__name__)

EmbedFn = Callable[[Sequence[str]], list[list[float]]]


@dataclass(slots=True)
class IngestionSummary:
    """Counters summarizing one ingestion run."""

    docs_checked: int = 0
    docs_new: int = 0
    docs_updated: int = 0
    docs_unchanged: int = 0
    chunks_embedded: int = 0
    chunks_reused: int = 0
    errors: int = 0


def _default_document_embedder(texts: Sequence[str]) -> list[list[float]]:
    return embed_texts(texts, task_type="RETRIEVAL_DOCUMENT")


def ingest_document(
    session: Session,
    doc_payload: ExtractedDocument,
    *,
    embed_fn: EmbedFn = _default_document_embedder,
    summary: IngestionSummary | None = None,
) -> None:
    """Incrementally ingest ONE document using two-level content/chunk hashing."""
    stats = summary if summary is not None else IngestionSummary()
    stats.docs_checked += 1

    repo = CorpusRepository(session)
    normalized_md = normalize_markdown(doc_payload.markdown)
    content_hash = sha256_hex(normalized_md)

    doc = repo.upsert_document(
        url=doc_payload.url,
        program=doc_payload.program,
        program_name=doc_payload.program_name,
        doc_type=doc_payload.doc_type,
        title=doc_payload.title,
    )

    # Level 1 short-circuit: skip chunking & embedding if document content is identical
    active = repo.get_active_version(doc.id)
    if active is not None and active.content_hash == content_hash:
        repo.touch_version_verified(active)
        stats.docs_unchanged += 1
        logger.info("[%s] unchanged: %s", doc.program, doc.title)
        return

    drafts = chunk_markdown(
        normalized_md,
        program_name=doc.program_name,
        title=doc.title,
        academic_year=doc_payload.academic_year,
    )
    if not drafts:
        logger.warning("[%s] produced 0 chunks; skipping %s", doc.program, doc.url)
        return

    # Level 2 short-circuit: reuse stored embeddings for unchanged chunks in ONE SQL query
    reusable = repo.get_reusable_embeddings([d.chunk_hash for d in drafts])
    missing_hashes: list[str] = []
    missing_texts: list[str] = []
    seen_missing: set[str] = set()

    for draft in drafts:
        if draft.chunk_hash not in reusable and draft.chunk_hash not in seen_missing:
            seen_missing.add(draft.chunk_hash)
            missing_hashes.append(draft.chunk_hash)
            missing_texts.append(draft.contextual_text)

    new_embeddings: dict[str, list[float]] = {}
    if missing_texts:
        vectors = embed_fn(missing_texts)
        if len(vectors) != len(missing_hashes):
            raise RuntimeError(
                f"Embedder returned {len(vectors)} vectors for {len(missing_hashes)} chunks"
            )
        new_embeddings = dict(zip(missing_hashes, vectors, strict=True))

    chunk_inputs: list[ChunkInput] = []
    for draft in drafts:
        if draft.chunk_hash in reusable:
            vector = reusable[draft.chunk_hash]
            stats.chunks_reused += 1
        else:
            vector = new_embeddings[draft.chunk_hash]
            stats.chunks_embedded += 1

        chunk_inputs.append(
            ChunkInput(
                chunk_index=draft.chunk_index,
                section_path=draft.section_path,
                content=draft.content,
                contextual_text=draft.contextual_text,
                chunk_hash=draft.chunk_hash,
                token_count=draft.token_count,
                embedding=vector,
            )
        )

    is_update = active is not None
    version, created = repo.publish_new_version(
        document_id=doc.id,
        content_hash=content_hash,
        raw_markdown=normalized_md,
        academic_year=doc_payload.academic_year,
        chunks=chunk_inputs,
    )
    if created:
        if is_update:
            stats.docs_updated += 1
            logger.info(
                "[%s] updated -> v%d (%d chunks): %s",
                doc.program,
                version.version_number,
                len(chunk_inputs),
                doc.title,
            )
        else:
            stats.docs_new += 1
            logger.info(
                "[%s] new -> v%d (%d chunks): %s",
                doc.program,
                version.version_number,
                len(chunk_inputs),
                doc.title,
            )


def ingest_documents_batch(
    docs: Sequence[ExtractedDocument],
    *,
    embed_fn: EmbedFn = _default_document_embedder,
) -> IngestionSummary:
    """Ingest a sequence of ExtractedDocuments with an `ingestion_runs` audit row.

    Each document commits in its own transaction so one malformed document never
    rolls back healthy documents already processed.
    """
    summary = IngestionSummary()
    error_messages: list[str] = []

    with get_session() as run_session:
        run = IngestionRun(status="running")
        run_session.add(run)
        run_session.flush()
        run_id = run.id

    for doc_payload in docs:
        try:
            with get_session() as doc_session:
                ingest_document(doc_session, doc_payload, embed_fn=embed_fn, summary=summary)
        except Exception as exc:
            summary.errors += 1
            msg = f"{doc_payload.url}: {exc}"
            error_messages.append(msg)
            logger.exception("Failed ingesting %s", doc_payload.url)

    status = "succeeded"
    if summary.errors > 0:
        status = "failed" if summary.errors == summary.docs_checked else "partial_failure"

    with get_session() as finish_session:
        run_row = finish_session.get(IngestionRun, run_id)
        if run_row is not None:
            run_row.finished_at = datetime.now(UTC)
            run_row.status = status
            run_row.docs_checked = summary.docs_checked
            run_row.docs_new = summary.docs_new
            run_row.docs_updated = summary.docs_updated
            run_row.docs_unchanged = summary.docs_unchanged
            run_row.chunks_embedded = summary.chunks_embedded
            run_row.chunks_reused = summary.chunks_reused
            run_row.error_summary = "\n".join(error_messages) if error_messages else None

    return summary


def reembed_corpus(
    session: Session,
    *,
    embed_fn: EmbedFn = _default_document_embedder,
) -> tuple[int, int]:
    """Re-embed every stored Chunk (current and historical versions) in place.

    Deduplicates identical `contextual_text` payloads before calling `embed_fn` so
    reused chunks across SCD Type 2 versions are only embedded once.
    Returns `(total_chunks_updated, unique_texts_embedded)`.
    """
    chunks = list(session.scalars(select(Chunk).order_by(Chunk.id)).all())
    if not chunks:
        return 0, 0

    unique_texts = list(dict.fromkeys(c.contextual_text for c in chunks))
    vectors = embed_fn(unique_texts)
    if len(vectors) != len(unique_texts):
        raise RuntimeError(
            f"Embedder returned {len(vectors)} vectors for {len(unique_texts)} unique chunk texts"
        )

    vec_by_text = dict(zip(unique_texts, vectors, strict=True))
    for chunk in chunks:
        chunk.embedding = vec_by_text[chunk.contextual_text]
    session.flush()
    return len(chunks), len(unique_texts)
