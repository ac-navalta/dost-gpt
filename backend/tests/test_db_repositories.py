"""Integration tests for CorpusRepository and PostgreSQL SCD Type 2 invariants.

Run locally against Docker Postgres:
    uv --directory backend run pytest tests/test_db_repositories.py
"""

from __future__ import annotations

import uuid
from collections.abc import Iterator
from datetime import UTC, datetime

import pytest
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError, OperationalError
from sqlalchemy.orm import Session

from dostgpt.db.models import EMBEDDING_DIM, Chunk, DocumentVersion
from dostgpt.db.repositories import ChunkInput, CorpusRepository
from dostgpt.db.session import get_engine


def _dummy_vector(seed: float) -> list[float]:
    """Build a deterministic 768-dim vector for testing."""
    return [seed] + [0.0] * (EMBEDDING_DIM - 1)


@pytest.fixture()
def db_session() -> Iterator[Session]:
    """Yield a SQLAlchemy Session wrapped in a rolled-back transaction per test.

    Rolling back the outer transaction after each test keeps Docker Postgres
    100% clean between test runs without truncating tables.
    """
    engine = get_engine()
    try:
        connection = engine.connect()
    except OperationalError:
        pytest.skip("PostgreSQL is not reachable; start Docker Compose to run DB tests.")

    transaction = connection.begin()
    session = Session(bind=connection, join_transaction_mode="create_savepoint")
    try:
        yield session
    finally:
        session.close()
        transaction.rollback()
        connection.close()


def test_upsert_document_creates_then_updates(db_session: Session) -> None:
    repo = CorpusRepository(db_session)
    url = f"https://sei.dost.gov.ph/test/{uuid.uuid4()}"

    doc1 = repo.upsert_document(
        url=url,
        program="ugs",
        program_name="Undergraduate Scholarships",
        doc_type="page",
        title="Original Title",
    )
    doc2 = repo.upsert_document(
        url=url,
        program="ugs",
        program_name="S&T Undergraduate Scholarships",
        doc_type="page",
        title="Updated Title",
    )

    assert doc1.id == doc2.id
    assert doc2.title == "Updated Title"
    assert doc2.program_name == "S&T Undergraduate Scholarships"


def test_publish_new_version_idempotent_and_scd2_swap(db_session: Session) -> None:
    repo = CorpusRepository(db_session)
    doc = repo.upsert_document(
        url=f"https://sei.dost.gov.ph/test/{uuid.uuid4()}",
        program="ugs",
        program_name="S&T Undergraduate Scholarships",
        doc_type="pdf",
        title="2027 Undergraduate Brochure",
    )

    chunk_v1 = ChunkInput(
        chunk_index=0,
        section_path="Privileges",
        content="Monthly living allowance is PHP 8,000.",
        contextual_text="Undergraduate > Privileges: Monthly living allowance is PHP 8,000.",
        chunk_hash="a" * 64,
        token_count=12,
        embedding=_dummy_vector(0.5),
    )

    # 1) Initial publish -> version 1 created
    v1, created1 = repo.publish_new_version(
        document_id=doc.id,
        content_hash="1" * 64,
        raw_markdown="# Privileges\nMonthly living allowance is PHP 8,000.",
        academic_year="2027-2028",
        chunks=[chunk_v1],
    )
    assert created1 is True
    assert v1.version_number == 1
    assert v1.is_current is True
    assert v1.valid_to is None

    # Verify Postgres auto-generated the tsvector column!
    tsv_val = db_session.execute(
        text("SELECT tsv::text FROM chunks WHERE document_version_id = :vid"),
        {"vid": v1.id},
    ).scalar_one()
    assert "allow" in tsv_val
    assert "undergradu" in tsv_val

    # 2) Re-ingesting identical content_hash -> idempotent (no new version!)
    v1_again, created_again = repo.publish_new_version(
        document_id=doc.id,
        content_hash="1" * 64,
        raw_markdown="# Privileges\nMonthly living allowance is PHP 8,000.",
        academic_year="2027-2028",
        chunks=[chunk_v1],
    )
    assert created_again is False
    assert v1_again.id == v1.id
    assert v1_again.version_number == 1

    # 3) New content_hash -> atomic SCD Type 2 swap to version 2
    chunk_v2 = ChunkInput(
        chunk_index=0,
        section_path="Privileges",
        content="Monthly living allowance is PHP 9,000.",
        contextual_text="Undergraduate > Privileges: Monthly living allowance is PHP 9,000.",
        chunk_hash="b" * 64,
        token_count=12,
        embedding=_dummy_vector(0.9),
    )
    v2, created2 = repo.publish_new_version(
        document_id=doc.id,
        content_hash="2" * 64,
        raw_markdown="# Privileges\nMonthly living allowance is PHP 9,000.",
        academic_year="2028-2029",
        chunks=[chunk_v2],
    )
    assert created2 is True
    assert v2.version_number == 2
    assert v2.is_current is True
    assert v2.valid_to is None

    db_session.refresh(v1)
    assert v1.is_current is False
    assert v1.valid_to is not None


def test_get_reusable_embeddings_fetches_existing_hashes(db_session: Session) -> None:
    repo = CorpusRepository(db_session)
    doc = repo.upsert_document(
        url=f"https://sei.dost.gov.ph/test/{uuid.uuid4()}",
        program="jlss",
        program_name="JLSS",
        doc_type="page",
        title="JLSS Overview",
    )

    h1 = "c" * 64
    h2 = "d" * 64
    repo.publish_new_version(
        document_id=doc.id,
        content_hash="3" * 64,
        raw_markdown="JLSS content",
        academic_year="2027-2028",
        chunks=[
            ChunkInput(
                chunk_index=0,
                section_path="Overview",
                content="JLSS requires 83% GWA.",
                contextual_text="JLSS > Overview: JLSS requires 83% GWA.",
                chunk_hash=h1,
                token_count=8,
                embedding=_dummy_vector(0.25),
            )
        ],
    )

    reused = repo.get_reusable_embeddings([h1, h2, h1])
    assert set(reused.keys()) == {h1}
    assert len(reused[h1]) == EMBEDDING_DIM
    assert reused[h1][0] == pytest.approx(0.25)


def test_partial_unique_index_blocks_two_current_versions(db_session: Session) -> None:
    """Prove PostgreSQL itself rejects a bug that leaves two active versions."""
    repo = CorpusRepository(db_session)
    doc = repo.upsert_document(
        url=f"https://sei.dost.gov.ph/test/{uuid.uuid4()}",
        program="erdt",
        program_name="ERDT",
        doc_type="page",
        title="ERDT",
    )
    now = datetime.now(UTC)
    db_session.add(
        DocumentVersion(
            document_id=doc.id,
            version_number=1,
            content_hash="e" * 64,
            raw_markdown="v1",
            is_current=True,
            valid_from=now,
            last_verified_at=now,
        )
    )
    db_session.flush()

    db_session.add(
        DocumentVersion(
            document_id=doc.id,
            version_number=2,
            content_hash="f" * 64,
            raw_markdown="v2",
            is_current=True,
            valid_from=now,
            last_verified_at=now,
        )
    )
    with pytest.raises(IntegrityError):
        db_session.flush()
    db_session.rollback()
    assert db_session.query(Chunk).count() >= 0
