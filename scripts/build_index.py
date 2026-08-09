import logging

from dostgpt.ingestion.loader import load_documents
from dostgpt.ingestion.splitter import split_documents_bin_packed
from dostgpt.logging_config import setup_logging
from dostgpt.retrieval.vectorstore import add_chunks

setup_logging()
logger = logging.getLogger(__name__)

docs = load_documents("data/knowledge_base")
logger.info(f"Loaded {len(docs)} documents")

chunks = split_documents_bin_packed(docs)
logger.info(f"Created {len(chunks)} chunks")

add_chunks(chunks)
logger.info("Vector database built successfully")