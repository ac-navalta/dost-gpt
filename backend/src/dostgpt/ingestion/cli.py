"""CLI entrypoint for live crawling, auditable extraction, and incremental ingestion."""

from __future__ import annotations

import argparse
import logging
import re
import sys
from pathlib import Path

from sqlalchemy import text

from dostgpt.core.config import get_settings
from dostgpt.core.logging import configure_logging
from dostgpt.db.session import get_session
from dostgpt.ingestion.crawler import crawl_sites
from dostgpt.ingestion.extractor import extract_asset
from dostgpt.ingestion.pipeline import ingest_documents_batch, reembed_corpus
from dostgpt.ingestion.schemas import ExtractedDocument
from dostgpt.ingestion.sites import SITES, SITES_BY_KEY

logger = logging.getLogger(__name__)


def _slug(text: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", text.lower()).strip("-")[:80] or "doc"


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="Crawl official DOST-SEI websites and incrementally upsert into PostgreSQL."
    )
    parser.add_argument(
        "--sites",
        nargs="+",
        choices=sorted(SITES_BY_KEY.keys()),
        help="Optional subset of site keys to crawl (defaults to all 10 official sites).",
    )
    parser.add_argument(
        "--include-news",
        action="store_true",
        help="Also ingest dated SEI news articles.",
    )
    parser.add_argument(
        "--dry-run",
        action="store_true",
        help="Crawl and extract without writing to Postgres or calling Gemini embeddings.",
    )
    parser.add_argument(
        "--dump-dir",
        type=Path,
        default=None,
        help="Optional directory to save extracted Markdown files for human quality inspection.",
    )
    parser.add_argument(
        "--reembed",
        action="store_true",
        help=(
            "Re-embed all stored chunks in Postgres with the configured GEMINI_EMBED_MODEL "
            "without re-crawling, then rebuild the HNSW vector index."
        ),
    )
    return parser


def _dedupe_superseded_pdfs(docs: list[ExtractedDocument]) -> list[ExtractedDocument]:
    """When a downloads hub lists both 2025 and 2026 editions of the same brochure,
    keep only the latest year so superseded brochures do not pollute current results.
    """
    latest_year_by_key: dict[tuple[str, str], int] = {}
    doc_keys: list[tuple[tuple[str, str], int] | None] = []

    for doc in docs:
        if doc.doc_type != "pdf":
            doc_keys.append(None)
            continue
        year_match = re.search(r"\b(202\d)\b", doc.title)
        if not year_match:
            doc_keys.append(None)
            continue
        year = int(year_match.group(1))
        base_title = re.sub(r"\b202\d\b", "", doc.title).strip().lower()
        base_title = re.sub(r"\s+", " ", base_title)
        key = (doc.program, base_title)
        doc_keys.append((key, year))
        if year > latest_year_by_key.get(key, 0):
            latest_year_by_key[key] = year

    kept: list[ExtractedDocument] = []
    for doc, info in zip(docs, doc_keys, strict=True):
        if info is not None and info[1] < latest_year_by_key[info[0]]:
            logger.info("Skipping superseded older brochure: %s", doc.title)
            continue
        kept.append(doc)
    return kept


def main(argv: list[str] | None = None) -> int:
    configure_logging()
    args = build_parser().parse_args(argv)

    if args.reembed:
        model = get_settings().gemini_embed_model
        logger.info("Re-embedding all stored chunks with '%s'...", model)
        with get_session() as session:
            total_chunks, unique_texts = reembed_corpus(session)
        with get_session() as session:
            session.execute(text("REINDEX INDEX ix_chunks_embedding_hnsw"))
        logger.info(
            "Re-embed complete (%s): chunks_updated=%d unique_texts_embedded=%d (HNSW rebuilt)",
            model,
            total_chunks,
            unique_texts,
        )
        return 0

    selected_sites = tuple(SITES_BY_KEY[k] for k in args.sites) if args.sites else SITES
    logger.info(
        "Starting live crawl for %d site(s): %s",
        len(selected_sites),
        [s.key for s in selected_sites],
    )

    assets = crawl_sites(selected_sites, include_news=args.include_news)
    extracted: list[ExtractedDocument] = []
    for asset in assets:
        doc = extract_asset(asset, include_news=args.include_news)
        if doc is not None:
            extracted.append(doc)
    extracted = _dedupe_superseded_pdfs(extracted)

    logger.info(
        "Extracted %d in-scope documents from %d crawled assets", len(extracted), len(assets)
    )

    if not extracted:
        logger.error("No documents extracted (possible network outage or site error); aborting.")
        return 1

    if args.dump_dir is not None:
        for doc in extracted:
            out_path = args.dump_dir / doc.program / f"{doc.doc_type}-{_slug(doc.title)}.md"
            out_path.parent.mkdir(parents=True, exist_ok=True)
            out_path.write_text(doc.markdown, encoding="utf-8")
        logger.info("Dumped %d extracted Markdown files to %s", len(extracted), args.dump_dir)

    if args.dry_run:
        for doc in extracted:
            logger.info(
                "[DRY-RUN] (%s/%s) %s | cycle=%s | %d chars",
                doc.program,
                doc.doc_type,
                doc.title,
                doc.academic_year or "evergreen",
                len(doc.markdown),
            )
        return 0

    summary = ingest_documents_batch(extracted)
    logger.info(
        "Ingestion complete: checked=%d new=%d updated=%d unchanged=%d "
        "embedded=%d reused=%d errors=%d",
        summary.docs_checked,
        summary.docs_new,
        summary.docs_updated,
        summary.docs_unchanged,
        summary.chunks_embedded,
        summary.chunks_reused,
        summary.errors,
    )
    return 1 if summary.errors and summary.errors == summary.docs_checked else 0


if __name__ == "__main__":
    sys.exit(main())
