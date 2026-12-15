"""Unit and Postgres integration tests for hybrid retrieval, RRF, and temporal filtering."""

from __future__ import annotations

import uuid
from collections.abc import Iterator
from datetime import UTC, datetime

import pytest
from sqlalchemy.exc import OperationalError
from sqlalchemy.orm import Session

from dostgpt.db.models import EMBEDDING_DIM
from dostgpt.db.repositories import ChunkInput, CorpusRepository
from dostgpt.db.session import get_engine
from dostgpt.retrieval.fusion import deduplicate_near_duplicates, reciprocal_rank_fusion
from dostgpt.retrieval.reranker import PassthroughReranker
from dostgpt.retrieval.schemas import RetrievalFilter, RetrievedChunk
from dostgpt.retrieval.search import build_relaxed_tsquery, hybrid_retrieve


def _unit_vec(idx: int) -> list[float]:
    v = [0.0] * EMBEDDING_DIM
    v[idx] = 1.0
    return v


def _make_chunk(
    *,
    program: str = "ugs",
    content: str = "Sample scholarship content",
    dense_score: float | None = None,
    sparse_score: float | None = None,
) -> RetrievedChunk:
    now = datetime.now(UTC)
    return RetrievedChunk(
        chunk_id=uuid.uuid4(),
        document_id=uuid.uuid4(),
        document_version_id=uuid.uuid4(),
        chunk_index=0,
        program=program,
        program_name=program.upper(),
        doc_type="page",
        title="Test Doc",
        section_path="Overview",
        url="https://example.ph",
        academic_year="2027-2028",
        is_current=True,
        valid_from=now,
        last_verified_at=now,
        content=content,
        contextual_text=content,
        dense_score=dense_score,
        sparse_score=sparse_score,
    )


def test_build_relaxed_tsquery_preserves_code_phrases() -> None:
    q = build_relaxed_tsquery("What is Form C and RA 10612 under JLSS?")
    assert "(form <-> c)" in q
    assert "(ra <-> 10612)" in q
    assert "jlss" in q
    assert " | " in q


def test_rrf_boosts_consensus_over_single_leg_rank_one() -> None:
    a = _make_chunk(content="Only dense #1", dense_score=0.95)
    b = _make_chunk(content="Consensus chunk", dense_score=0.80, sparse_score=0.60)
    c = _make_chunk(content="Only sparse #1", sparse_score=0.90)

    fused = reciprocal_rank_fusion([a, b], [c, b], k=60)
    assert fused[0].chunk_id == b.chunk_id
    assert fused[0].dense_rank == 2
    assert fused[0].sparse_rank == 2
    assert fused[0].rrf_score == pytest.approx(2 / 62, rel=1e-4)


def test_deduplicate_near_duplicates_removes_same_program_mirrors() -> None:
    shared_text = (
        "Applicants must be natural-born Filipino citizens of good moral character "
        "and in good health graduating from Grade 12 STEM strand."
    )
    page_chunk = _make_chunk(program="ugs", content=shared_text)
    pdf_mirror = _make_chunk(program="ugs", content=shared_text + " Extra period.")
    other_prog = _make_chunk(program="jlss", content=shared_text)

    deduped = deduplicate_near_duplicates([page_chunk, pdf_mirror, other_prog], top_n=2)
    assert len(deduped) == 2
    assert {c.program for c in deduped} == {"ugs", "jlss"}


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


def test_hybrid_retrieve_enforces_scd2_current_and_historical_filters(db_session: Session) -> None:
    repo = CorpusRepository(db_session)
    doc = repo.upsert_document(
        url=f"https://ugs.science-scholarships.ph/test/{uuid.uuid4()}",
        program="ugs",
        program_name="DOST-SEI S&T Undergraduate Scholarships",
        doc_type="page",
        title="Undergraduate Allowances",
    )

    # Version 1 (Historical 2025-2026)
    repo.publish_new_version(
        document_id=doc.id,
        content_hash="1" * 64,
        raw_markdown="Monthly allowance 2025 is PHP 7,000.",
        academic_year="2025-2026",
        chunks=[
            ChunkInput(
                chunk_index=0,
                section_path="Privileges",
                content="Monthly living allowance for 2025-2026 is PHP 7,000.",
                contextual_text="Undergraduate 2025-2026 Privileges: allowance PHP 7,000.",
                chunk_hash="1" * 64,
                token_count=12,
                embedding=_unit_vec(0),
            )
        ],
    )

    # Version 2 (Current 2027-2028)
    repo.publish_new_version(
        document_id=doc.id,
        content_hash="2" * 64,
        raw_markdown="Monthly allowance 2027 is PHP 8,000.",
        academic_year="2027-2028",
        chunks=[
            ChunkInput(
                chunk_index=0,
                section_path="Privileges",
                content="Monthly living allowance for 2027-2028 is PHP 8,000.",
                contextual_text="Undergraduate 2027-2028 Privileges: allowance PHP 8,000.",
                chunk_hash="2" * 64,
                token_count=12,
                embedding=_unit_vec(0),
            )
        ],
    )

    # Default query -> ONLY returns is_current = True (2027-2028, PHP 8,000)
    res_current = hybrid_retrieve(
        db_session,
        "monthly living allowance",
        filters=RetrievalFilter(programs=("ugs",)),
        embed_query_fn=lambda _: _unit_vec(0),
        reranker=PassthroughReranker(),
    )
    contents_current = [
        c.content
        for c in res_current.chunks
        if "PHP 7,000" in c.content or "PHP 8,000" in c.content
    ]
    assert any("PHP 8,000" in t for t in contents_current)
    assert not any("PHP 7,000" in t for t in contents_current)

    # Explicit historical query -> finds archived 2025-2026 version!
    res_hist = hybrid_retrieve(
        db_session,
        "monthly living allowance 2025",
        filters=RetrievalFilter(programs=("ugs",), academic_year="2025-2026"),
        embed_query_fn=lambda _: _unit_vec(0),
        reranker=PassthroughReranker(),
    )
    assert any("PHP 7,000" in c.content for c in res_hist.chunks)


def test_comparison_retrieval_invokes_stage2_reranker_once_and_balances_programs(
    db_session: Session,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from collections.abc import Sequence

    import dostgpt.pipeline as pipeline_mod
    from dostgpt.orchestration.planner import plan_query

    # Seed isolated UGS & JLSS fixtures inside the rollback savepoint (safe on empty CI Postgres)
    repo = CorpusRepository(db_session)
    for prog, label, body in (
        ("ugs", "DOST Undergraduate", "DOST Undergraduate monthly stipend is PHP 8,000."),
        ("jlss", "DOST JLSS", "DOST JLSS monthly stipend is PHP 8,000 for 3rd year scholars."),
    ):
        doc = repo.upsert_document(
            url=f"https://{prog}.science-scholarships.ph/test/{uuid.uuid4()}",
            program=prog,
            program_name=label,
            doc_type="page",
            title=f"{label} Stipend",
        )
        repo.publish_new_version(
            document_id=doc.id,
            content_hash=uuid.uuid4().hex * 2,
            raw_markdown=body,
            academic_year="2026-2027",
            chunks=[
                ChunkInput(
                    chunk_index=0,
                    section_path="Privileges",
                    content=body,
                    contextual_text=f"{label} Privileges: {body}",
                    chunk_hash=uuid.uuid4().hex * 2,
                    token_count=12,
                    embedding=_unit_vec(0),
                )
            ],
        )

    rerank_calls = 0

    class _CountingReranker:
        name = "counting_test"

        def rerank(
            self,
            query: str,
            candidates: Sequence[RetrievedChunk],
            *,
            top_n: int,
        ) -> list[RetrievedChunk]:
            nonlocal rerank_calls
            rerank_calls += 1
            return PassthroughReranker().rerank(query, candidates, top_n=top_n)

    monkeypatch.setattr(pipeline_mod, "get_default_reranker", lambda _b: _CountingReranker())
    plan = plan_query("Compare monthly stipend of DOST Undergraduate vs JLSS")
    result = pipeline_mod._execute_retrieval(
        db_session,
        plan,
        embed_query_fn=lambda _: _unit_vec(0),
    )
    assert rerank_calls == 1
    progs = {c.program for c in result.chunks}
    assert {"ugs", "jlss"} <= progs
