"""Stage 1: crawl the DOST-SEI sites into data/raw/ (needs internet).

Pass optional site keys (e.g. `python scripts/crawl.py ugs jlss`) to re-crawl
only those sites and merge into the existing manifest.
"""

import logging
import sys

from dostgpt.logging_config import setup_logging
from dostgpt.scraping.crawler import crawl
from dostgpt.scraping.sites import SITES

if __name__ == "__main__":
    setup_logging()
    logging.getLogger("httpx").setLevel(logging.WARNING)
    keys = set(sys.argv[1:])
    if keys:
        selected = tuple(s for s in SITES if s.key in keys)
        crawl(selected, clean=False)
    else:
        crawl()
