"""Lightweight, dependency-free data contracts shared across ingestion stages."""

from __future__ import annotations

from dataclasses import dataclass


@dataclass(frozen=True, slots=True)
class ExtractedDocument:
    """Clean, normalized Markdown document ready for hashing, chunking, and persistence."""

    url: str
    program: str
    program_name: str
    doc_type: str  # "page" | "pdf" | "news"
    title: str
    academic_year: str | None
    markdown: str
