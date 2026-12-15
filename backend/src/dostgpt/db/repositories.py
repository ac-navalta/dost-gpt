"""Repository layer encapsulating all PostgreSQL reads/writes for the corpus.

Keeping SQL inside repositories decouples ingestion, retrieval, and API logic
from database details and makes every layer cleanly testable.
"""

from __future__ import annotations

import uuid
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import UTC, datetime

from sqlalchemy import select
from sqlalchemy.dialects.postgresql import distinct_on
from sqlalchemy.orm import Session

from dostgpt.db.models import Chunk, Document, DocumentVersion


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
