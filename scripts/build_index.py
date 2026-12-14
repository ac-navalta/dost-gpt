"""Stage 3: chunk data/knowledge_base/ and rebuild the Chroma index (uses the Gemini API)."""

import logging

from dostgpt.config import settings
from dostgpt.ingestion.loader import load_documents
from dostgpt.ingestion.splitter import chunk_documents
from dostgpt.logging_config import setup_logging
from dostgpt.retrieval.vectorstore import rebuild_collection

logger = logging.getLogger(__name__)


def build_index() -> None:
    docs = load_documents(settings.knowledge_base_path)
    if not docs:
        raise SystemExit(f"No documents in {settings.knowledge_base_path}; run scripts/extract.py first.")
    logger.info("Loaded %d documents", len(docs))

    chunks = chunk_documents(docs)
    logger.info("Created %d chunks", len(chunks))

    rebuild_collection(chunks)
    logger.info("Vector database rebuilt at %s", settings.chroma_path)


if __name__ == "__main__":
    setup_logging()
    build_index()
