"""Tests for MRL L2 normalization, future-proof PDF rules, and incremental ingestion."""

from __future__ import annotations

import math
import uuid
from collections.abc import Iterator, Sequence

import pytest
from sqlalchemy.exc import OperationalError
from sqlalchemy.orm import Session

from dostgpt.core.gemini import l2_normalize
from dostgpt.db.models import EMBEDDING_DIM
from dostgpt.db.session import get_engine
from dostgpt.ingestion.pipeline import IngestionSummary, ingest_document
from dostgpt.ingestion.schemas import ExtractedDocument
from dostgpt.ingestion.sites import classify_pdf


def test_l2_normalize_returns_unit_vector() -> None:
    vec = l2_normalize([3.0, 4.0, 0.0])
    assert vec == pytest.approx([0.6, 0.8, 0.0])
    assert math.sqrt(sum(v * v for v in vec)) == pytest.approx(1.0)


def test_classify_pdf_future_proof_rules() -> None:
    assert classify_pdf(
        "https://seibucket.science-scholarships.ph/2028_UG_Scholarship_Brochure.pdf",
        fallback_program="scholarships_portal",
    ) == ("ugs", "2028 Ug Scholarship Brochure")

    # Blank fill-in forms (including Form E5) & qualifier lists must be skipped
    assert (
        classify_pdf(
            "https://seibucket.science-scholarships.ph/2027_DOST_Form_E5.pdf",
            fallback_program="ugs",
        )
        is None
    )
    assert (
        classify_pdf(
            "https://seibucket.science-scholarships.ph/Form_C_Good_Moral.pdf",
            fallback_program="ugs",
        )
        is None
    )
    assert (
        classify_pdf(
            "https://seibucket.science-scholarships.ph/2027_Qualifiers_List.pdf",
            fallback_program="ugs",
        )
        is None
    )


@pytest.fixture()
def db_session() -> Iterator[Session]:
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


def test_two_level_incremental_ingestion_reuses_unchanged_embeddings(db_session: Session) -> None:
    embed_calls: list[list[str]] = []

    def fake_embedder(texts: Sequence[str]) -> list[list[float]]:
        embed_calls.append(list(texts))
        return [[1.0] + [0.0] * (EMBEDDING_DIM - 1) for _ in texts]

    url = f"https://ugs.science-scholarships.ph/test/{uuid.uuid4()}"
    section_a = (
        "## Eligibility\n"
        + "Must be a natural-born Filipino citizen of good moral character and in good health. "
        * 25
    )
    section_b_v1 = (
        "## Financial Privileges\n"
        + "Monthly living allowance is PHP 8,000 per month plus tuition up to PHP 40,000. " * 25
    )
    section_b_v2 = section_b_v1.replace("PHP 8,000", "PHP 9,000")

    doc_v1 = ExtractedDocument(
        url=url,
        program="ugs",
        program_name="DOST-SEI S&T Undergraduate Scholarships",
        doc_type="page",
        title="Undergraduate Overview",
        academic_year="2027-2028",
        markdown=f"{section_a}\n\n{section_b_v1}",
    )

    # Run 1: Brand-new document -> embeds all chunks
    run1 = IngestionSummary()
    ingest_document(db_session, doc_v1, embed_fn=fake_embedder, summary=run1)
    assert run1.docs_new == 1
    assert run1.docs_unchanged == 0
    assert run1.chunks_embedded >= 2
    assert run1.chunks_reused == 0
    assert len(embed_calls) == 1

    # Run 2: Identical content -> Level-1 doc hash short-circuit (0 embed calls!)
    run2 = IngestionSummary()
    ingest_document(db_session, doc_v1, embed_fn=fake_embedder, summary=run2)
    assert run2.docs_unchanged == 1
    assert run2.docs_new == 0
    assert run2.docs_updated == 0
    assert run2.chunks_embedded == 0
    assert len(embed_calls) == 1

    # Run 3: Only Section B changed within the same cycle -> Section A's embedding is reused!
    doc_v2_same_cycle = ExtractedDocument(
        url=url,
        program="ugs",
        program_name="DOST-SEI S&T Undergraduate Scholarships",
        doc_type="page",
        title="Undergraduate Overview",
        academic_year="2027-2028",
        markdown=f"{section_a}\n\n{section_b_v2}",
    )
    run3 = IngestionSummary()
    ingest_document(db_session, doc_v2_same_cycle, embed_fn=fake_embedder, summary=run3)
    assert run3.docs_updated == 1
    assert run3.chunks_reused >= 1
    assert run3.chunks_embedded >= 1
    assert run3.chunks_embedded < run1.chunks_embedded


def test_pdf_layout_corruption_detector_and_table_safe_br() -> None:
    from dostgpt.ingestion.extractor import (
        _looks_like_garbled_pdf_layout,
        _replace_pdf_br_table_safe,
    )

    clean_portrait = (
        "# DOST-SEI Guidelines\n\n"
        "The S&T Undergraduate Scholarships support incoming first-year college students "
        "pursuing priority science, technology, engineering, and mathematics programs."
    )
    assert _looks_like_garbled_pdf_layout(clean_portrait, has_landscape_page=False) is False
    assert _looks_like_garbled_pdf_layout(clean_portrait, has_landscape_page=True) is True

    mangled_strand = (
        "and/or d i|octoral degrees i|in STEM in identified|universities in "
        "|**CR**|**I**|**TERIA**| " + "x" * 120
    )
    assert _looks_like_garbled_pdf_layout(mangled_strand, has_landscape_page=False) is True

    shattered_matrix = (
        "||**ADMU**|**A**|**IM**|**CL**|**SU**|**U**|**S**|**T**|\n"
        "|---|---|---|---|---|---|---|---|---|\n" + "x" * 120
    )
    assert _looks_like_garbled_pdf_layout(shattered_matrix, has_landscape_page=False) is True

    raw_table = "|1<br>Engr. Albert G. Mariño|Chairperson|\nProse line 1<br>Prose line 2"
    cleaned = _replace_pdf_br_table_safe(raw_table)
    assert cleaned.splitlines()[0] == "|1; Engr. Albert G. Mariño|Chairperson|"
    assert cleaned.splitlines()[1] == "Prose line 1"
    assert cleaned.splitlines()[2] == "Prose line 2"


def test_reembed_corpus_updates_all_versions_and_deduplicates_texts(db_session: Session) -> None:
    from sqlalchemy import select

    from dostgpt.db.models import Chunk, DocumentVersion
    from dostgpt.db.repositories import ChunkInput, CorpusRepository
    from dostgpt.ingestion.pipeline import reembed_corpus

    repo = CorpusRepository(db_session)
    doc = repo.upsert_document(
        url=f"https://ugs.science-scholarships.ph/test-reembed/{uuid.uuid4()}",
        program="ugs",
        program_name="UGS",
        doc_type="page",
        title="Reembed Test",
    )
    shared_text = f"shared-reembed-text-{uuid.uuid4()}"
    unique_v2_text = f"unique-v2-text-{uuid.uuid4()}"
    old_vec = [1.0] + [0.0] * (EMBEDDING_DIM - 1)
    new_vec_a = [0.0, 1.0] + [0.0] * (EMBEDDING_DIM - 2)
    new_vec_b = [0.0, 0.0, 1.0] + [0.0] * (EMBEDDING_DIM - 3)

    v1, _ = repo.publish_new_version(
        document_id=doc.id,
        content_hash="a" * 64,
        raw_markdown="v1",
        academic_year="2025-2026",
        chunks=[
            ChunkInput(
                chunk_index=0,
                section_path="Sec",
                content="shared",
                contextual_text=shared_text,
                chunk_hash=uuid.uuid4().hex * 2,
                token_count=4,
                embedding=old_vec,
            )
        ],
    )
    v2, _ = repo.publish_new_version(
        document_id=doc.id,
        content_hash="b" * 64,
        raw_markdown="v2",
        academic_year="2026-2027",
        chunks=[
            ChunkInput(
                chunk_index=0,
                section_path="Sec",
                content="shared",
                contextual_text=shared_text,
                chunk_hash=uuid.uuid4().hex * 2,
                token_count=4,
                embedding=old_vec,
            ),
            ChunkInput(
                chunk_index=1,
                section_path="Sec2",
                content="unique",
                contextual_text=unique_v2_text,
                chunk_hash=uuid.uuid4().hex * 2,
                token_count=4,
                embedding=old_vec,
            ),
        ],
    )

    seen_batches: list[list[str]] = []

    def fake_embedder(texts: Sequence[str]) -> list[list[float]]:
        seen_batches.append(list(texts))
        out: list[list[float]] = []
        for t in texts:
            if t == shared_text:
                out.append(new_vec_a)
            elif t == unique_v2_text:
                out.append(new_vec_b)
            else:
                out.append(old_vec)
        return out

    total_chunks, unique_count = reembed_corpus(db_session, embed_fn=fake_embedder)
    assert total_chunks >= 3
    assert len(seen_batches) == 1
    assert seen_batches[0].count(shared_text) == 1
    assert seen_batches[0].count(unique_v2_text) == 1
    assert unique_count == len(seen_batches[0])

    db_session.expire_all()
    test_chunks = list(
        db_session.scalars(
            select(Chunk)
            .join(DocumentVersion, Chunk.document_version_id == DocumentVersion.id)
            .where(DocumentVersion.id.in_([v1.id, v2.id]))
        ).all()
    )
    assert len(test_chunks) == 3
    for c in test_chunks:
        expected = new_vec_a if c.contextual_text == shared_text else new_vec_b
        assert [float(x) for x in c.embedding][:3] == pytest.approx(expected[:3])
