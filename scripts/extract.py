"""Stage 2: extract clean Markdown from data/raw/ into data/knowledge_base/."""

from dostgpt.logging_config import setup_logging
from dostgpt.scraping.extractor import extract

if __name__ == "__main__":
    setup_logging()
    extract()
