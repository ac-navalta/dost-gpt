"""Structured logging configuration shared across API and offline ingestion."""

from __future__ import annotations

import logging
import sys

from dostgpt.core.config import get_settings


def configure_logging(level: str | None = None) -> None:
    """Configure concise, timestamped stdout logging."""
    resolved = (level or get_settings().log_level).upper()
    logging.basicConfig(
        level=getattr(logging, resolved, logging.INFO),
        format="%(asctime)s | %(levelname)-7s | %(name)s | %(message)s",
        datefmt="%Y-%m-%d %H:%M:%S",
        stream=sys.stdout,
        force=True,
    )
    # Keep noisy HTTP/SDK loggers quiet unless explicitly debugging
    logging.getLogger("httpx").setLevel(logging.WARNING)
    logging.getLogger("httpcore").setLevel(logging.WARNING)
