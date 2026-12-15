"""Repository layer encapsulating all PostgreSQL reads/writes for the corpus.

Keeping SQL inside repositories decouples ingestion, retrieval, and API logic
from database details and makes every layer cleanly testable.
"""

from __future__ import annotations

import uuid
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import UTC, datetime

from sqlalchemy import func, select
from sqlalchemy.dialects.postgresql import distinct_on
from sqlalchemy.orm import Session

from dostgpt.db.models import ChatTrace, Chunk, Document, DocumentVersion, IngestionRun


@dataclass(frozen=True, slots=True)
class ChunkInput:
    """Normalized chunk payload ready to be persisted under a DocumentVersion."""

    chunk_index: int
    section_path: str
    content: str
    contextual_text: str
    chunk_hash: str
    token_count: int
    embedding: list[float]


class CorpusRepository:
    """Data-access layer for documents, SCD Type 2 versions, and hybrid chunks."""

    def __init__(self, session: Session) -> None:
        self.session = session

    def upsert_document(
        self,
        *,
        url: str,
        program: str,
        program_name: str,
        doc_type: str,
        title: str,
    ) -> Document:
        """Return existing Document by canonical `url` (updating metadata), or create one."""
        # Pattern 1: Fetch 1 row by URL (returns Document or None)
        stmt = select(Document).where(Document.url == url)
        doc = self.session.scalar(stmt)

        if doc is not None:
            # Pattern 4: Mutate attributes on an existing ORM object -> SQL UPDATE
            doc.program = program
            doc.program_name = program_name
            doc.doc_type = doc_type
            doc.title = title
        else:
            # Pattern 3: Create and stage a new ORM object -> SQL INSERT
            doc = Document(
                url=url,
                program=program,
                program_name=program_name,
                doc_type=doc_type,
                title=title,
            )
            self.session.add(doc)

        # Send SQL to Postgres inside the current transaction so `doc.id` is ready
        self.session.flush()
        return doc

    def get_active_version(self, document_id: uuid.UUID) -> DocumentVersion | None:
        """Return the currently active SCD Type 2 version for `document_id`, if any."""
        stmt = select(DocumentVersion).where(
            DocumentVersion.document_id == document_id,
            DocumentVersion.is_current.is_(True),
        )
        return self.session.scalar(stmt)

    def touch_version_verified(self, version: DocumentVersion) -> None:
        """Refresh `last_verified_at` when an unchanged document is re-verified."""
        version.last_verified_at = datetime.now(UTC)
        self.session.flush()

    def get_reusable_embeddings(self, chunk_hashes: Sequence[str]) -> dict[str, list[float]]:
        """Look up existing embeddings by `chunk_hash` in ONE SQL query (no N+1 loop)."""
        if not chunk_hashes:
            return {}

        unique_hashes = set(chunk_hashes)

        stmt = (
            select(Chunk.chunk_hash, Chunk.embedding)
            .where(Chunk.chunk_hash.in_(unique_hashes))
            .ext(distinct_on(Chunk.chunk_hash))
        )

        rows = self.session.execute(stmt).all()

        return {chunk_hash: [float(v) for v in embedding] for chunk_hash, embedding in rows}

    def publish_new_version(
        self,
        *,
        document_id: uuid.UUID,
        content_hash: str,
        raw_markdown: str,
        academic_year: str | None,
        chunks: Sequence[ChunkInput],
    ) -> tuple[DocumentVersion, bool]:
        """Atomically publish a new SCD Type 2 version if `content_hash` changed.

        Returns `(version, created)` where `created` is `False` when the current
        active version already has the same `content_hash` (refreshing only
        `last_verified_at`), and `True` when a new version and its chunks are inserted.
        """
        now = datetime.now(UTC)
        stmt = select(DocumentVersion).where(
            DocumentVersion.document_id == document_id,
            DocumentVersion.is_current.is_(True),
        )
        active = self.session.scalar(stmt)

        if active is not None and active.content_hash == content_hash:
            active.last_verified_at = now
            self.session.flush()
            return active, False

        next_version = (active.version_number + 1) if active is not None else 1
        if active is not None:
            active.is_current = False
            active.valid_to = now
            self.session.flush()

        new_version = DocumentVersion(
            document_id=document_id,
            version_number=next_version,
            content_hash=content_hash,
            raw_markdown=raw_markdown,
            academic_year=academic_year,
            is_current=True,
            valid_from=now,
            valid_to=None,
            last_verified_at=now,
        )
        self.session.add(new_version)
        self.session.flush()

        self.session.add_all(
            [
                Chunk(
                    document_version_id=new_version.id,
                    chunk_index=c.chunk_index,
                    section_path=c.section_path,
                    content=c.content,
                    contextual_text=c.contextual_text,
                    chunk_hash=c.chunk_hash,
                    token_count=c.token_count,
                    embedding=c.embedding,
                )
                for c in chunks
            ]
        )
        self.session.flush()
        return new_version, True


class TraceRepository:
    """Data-access layer for LLMOps request traces, user feedback, and corpus stats."""

    def __init__(self, session: Session) -> None:
        self.session = session

    def log_trace(
        self,
        *,
        trace_id: uuid.UUID,
        session_id: str | None,
        redacted_query: str,
        resolved_query: str,
        intent: str,
        abstained: bool,
        blocked_reason: str | None,
        model: str,
        prompt_version: str,
        target_programs: Sequence[str],
        academic_year: str | None,
        top_relevance_score: float,
        valid_citation_count: int,
        invalid_citation_count: int,
        retrieval_ms: float,
        total_ms: float,
        prompt_tokens: int,
        output_tokens: int,
    ) -> ChatTrace:
        trace = ChatTrace(
            id=trace_id,
            session_id=session_id,
            redacted_query=redacted_query,
            resolved_query=resolved_query,
            intent=intent,
            abstained=abstained,
            blocked_reason=blocked_reason,
            model=model,
            prompt_version=prompt_version,
            target_programs=",".join(target_programs),
            academic_year=academic_year,
            top_relevance_score=top_relevance_score,
            valid_citation_count=valid_citation_count,
            invalid_citation_count=invalid_citation_count,
            retrieval_ms=retrieval_ms,
            total_ms=total_ms,
            prompt_tokens=prompt_tokens,
            output_tokens=output_tokens,
        )
        self.session.add(trace)
        self.session.flush()
        return trace

    def set_feedback(self, trace_id: uuid.UUID, feedback: int) -> bool:
        """Record user thumbs-up (+1) or thumbs-down (-1) on an existing trace."""
        row = self.session.get(ChatTrace, trace_id)
        if row is None:
            return False
        row.user_feedback = feedback
        self.session.flush()
        return True

    def corpus_status(self) -> dict[str, object]:
        """Return active document/chunk counts and latest ingestion run summary."""
        active_docs = (
            self.session.scalar(
                select(func.count(DocumentVersion.id)).where(DocumentVersion.is_current.is_(True))
            )
            or 0
        )
        total_versions = self.session.scalar(select(func.count(DocumentVersion.id))) or 0
        active_chunks = (
            self.session.scalar(
                select(func.count(Chunk.id))
                .join(DocumentVersion, Chunk.document_version_id == DocumentVersion.id)
                .where(DocumentVersion.is_current.is_(True))
            )
            or 0
        )
        latest_run = self.session.scalar(
            select(IngestionRun).order_by(IngestionRun.started_at.desc()).limit(1)
        )
        return {
            "active_documents": int(active_docs),
            "total_versions": int(total_versions),
            "active_chunks": int(active_chunks),
            "last_ingestion_at": (
                latest_run.finished_at.isoformat()
                if latest_run and latest_run.finished_at
                else None
            ),
            "last_ingestion_status": latest_run.status if latest_run else None,
        }

    def telemetry_summary(self) -> dict[str, object]:
        """Return aggregate PII-free LLMOps telemetry + corpus freshness stats."""
        total = int(self.session.scalar(select(func.count(ChatTrace.id))) or 0)
        abstained = int(
            self.session.scalar(
                select(func.count(ChatTrace.id)).where(ChatTrace.abstained.is_(True))
            )
            or 0
        )
        avg_total_ms = float(self.session.scalar(select(func.avg(ChatTrace.total_ms))) or 0.0)
        avg_retrieval_ms = float(
            self.session.scalar(select(func.avg(ChatTrace.retrieval_ms))) or 0.0
        )
        thumbs_up = int(
            self.session.scalar(
                select(func.count(ChatTrace.id)).where(ChatTrace.user_feedback == 1)
            )
            or 0
        )
        thumbs_down = int(
            self.session.scalar(
                select(func.count(ChatTrace.id)).where(ChatTrace.user_feedback == -1)
            )
            or 0
        )

        intent_rows = self.session.execute(
            select(ChatTrace.intent, func.count(ChatTrace.id)).group_by(ChatTrace.intent)
        ).all()
        model_rows = self.session.execute(
            select(ChatTrace.model, func.count(ChatTrace.id)).group_by(ChatTrace.model)
        ).all()

        return {
            "total_requests": total,
            "abstention_rate": round(abstained / total, 4) if total > 0 else 0.0,
            "avg_latency_ms": round(avg_total_ms, 1),
            "avg_retrieval_ms": round(avg_retrieval_ms, 1),
            "thumbs_up": thumbs_up,
            "thumbs_down": thumbs_down,
            "intent_counts": {str(intent): int(cnt) for intent, cnt in intent_rows},
            "model_counts": {str(model): int(cnt) for model, cnt in model_rows},
            "corpus": self.corpus_status(),
        }
