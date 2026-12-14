"""Semi-annual knowledge base refresh: crawl -> extract -> build_index.

Usage:
    python scripts/refresh.py              # full refresh (crawl + extract + index)
    python scripts/refresh.py --skip-crawl # re-extract and re-index from data/raw/
    python scripts/refresh.py --skip-index # crawl and extract without calling Gemini API
"""

import argparse
import logging
from pathlib import Path

from dostgpt.config import settings
from dostgpt.ingestion.loader import load_documents
from dostgpt.logging_config import setup_logging
from dostgpt.scraping.crawler import crawl
from dostgpt.scraping.extractor import extract
from scripts.build_index import build_index

logger = logging.getLogger(__name__)


def _snapshot_hashes(kb_path: str) -> dict[str, str]:
    if not Path(kb_path).exists():
        return {}
    return {
        doc["metadata"].get("source", ""): doc["metadata"].get("content_hash", "")
        for doc in load_documents(kb_path)
    }


def refresh(*, skip_crawl: bool = False, skip_index: bool = False) -> None:
    before = _snapshot_hashes(settings.knowledge_base_path)

    if not skip_crawl:
        crawl()
    extract()

    after = _snapshot_hashes(settings.knowledge_base_path)
    added = sorted(set(after) - set(before))
    removed = sorted(set(before) - set(after))
    updated = sorted(k for k in set(after) & set(before) if after[k] != before[k])
    unchanged = sorted(k for k in set(after) & set(before) if after[k] == before[k])

    logger.info(
        "KB diff summary: %d added, %d updated, %d unchanged, %d removed",
        len(added),
        len(updated),
        len(unchanged),
        len(removed),
    )
    for k in added:
        logger.info("  + %s", k)
    for k in updated:
        logger.info("  ~ %s", k)
    for k in removed:
        logger.info("  - %s", k)

    if not skip_index:
        build_index()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Refresh DOST-GPT knowledge base and vector index.")
    parser.add_argument("--skip-crawl", action="store_true", help="Reuse existing data/raw/ crawl.")
    parser.add_argument("--skip-index", action="store_true", help="Skip rebuilding Chroma vectorstore.")
    args = parser.parse_args()

    setup_logging()
    logging.getLogger("httpx").setLevel(logging.WARNING)
    refresh(skip_crawl=args.skip_crawl, skip_index=args.skip_index)
