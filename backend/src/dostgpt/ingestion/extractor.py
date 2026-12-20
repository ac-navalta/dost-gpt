"""Deterministic HTML and PDF to clean Markdown extraction."""

from __future__ import annotations

import logging
import re
from typing import TYPE_CHECKING
from urllib.parse import urljoin, urlparse

from google.genai import types

from dostgpt.core.gemini import generate_with_fallback
from dostgpt.ingestion.hashing import extract_academic_year, normalize_markdown
from dostgpt.ingestion.schemas import ExtractedDocument
from dostgpt.ingestion.sites import PROGRAM_NAMES, classify_pdf

if TYPE_CHECKING:
    from bs4 import Tag

    from dostgpt.ingestion.crawler import CrawledAsset

logger = logging.getLogger(__name__)

_NOISE_SELECTORS = (
    "header, footer, nav, script, style, svg, noscript, video, iframe, canvas, input, "
    "#loader-container, #apply-now-widget, #step-pagination, #step-nav, "
    ".close-btn, .visit-announcement-close, .visit-announcement-confirm, "
    "button.info-btn, [aria-hidden='true'], a[href*='/cdn-cgi/']"
)

_SKIP_PAGE_PATHS = {
    "/citizens-charter",
    "/downloads",
    "/Downloads",
    "/ScholarshipResults",
    "/sei-today",
    "/email-addresses",
}

_CARD_SUBLABEL_PREFIXES = (
    "priority programs",
    "project leader:",
    "project lead:",
    "project staff:",
    "program leader:",
    "program coordinator:",
    "program coordinators:",
)


def _promote_pseudo_headings(root: Tag) -> None:
    """Promote Tailwind-styled <p> section titles inside modals/tabs into real <h2>/<h3> tags."""
    for modal in root.select(".content-modal"):
        h1 = modal.find("h1")
        modal_title = h1.get_text(" ", strip=True) if h1 else ""
        for p in modal.select("p"):
            text = p.get_text(" ", strip=True)
            if not text or len(text) > 90:
                continue
            classes = " ".join(p.get("class") or []).lower()
            if "text-2xl" in classes:
                p.name = "h2"
                if modal_title and modal_title.lower() not in text.lower():
                    p.string = f"{modal_title} — {text}"
            elif (
                "text-xl" in classes
                or ("uppercase" in classes and "font-bold" in classes)
                or ("font-bold" in classes and len(text) <= 50)
            ):
                p.name = "h3"

    for p in root.select("[role='tabpanel'] p"):
        if p.name != "p":
            continue
        text = p.get_text(" ", strip=True)
        if not text or len(text) > 90:
            continue
        classes = " ".join(p.get("class") or []).lower()
        if "text-2xl" in classes or ("uppercase" in classes and "font-bold" in classes):
            p.name = "h2"
        elif "text-xl" in classes or ("font-bold" in classes and len(text) <= 50):
            p.name = "h3"

    for heading in root.find_all(["h1", "h2", "h3", "h4", "h5", "h6"]):
        text_lower = heading.get_text(" ", strip=True).lower()
        if any(text_lower.startswith(prefix) for prefix in _CARD_SUBLABEL_PREFIXES):
            heading.name = "p"


def _clean_heading_text(raw: str) -> str:
    text = re.sub(r"\s+", " ", raw).strip()
    text = text.replace("**", "").replace("__", "")
    return text.strip(" :|-")


_DECORATIVE_ONLY_RE = re.compile(r"^[\W_]+$", re.UNICODE)
_DOWNLOAD_LINK_RE = re.compile(r"^\[(?:Download|View List of Examinees)\]\([^)]+\)$", re.IGNORECASE)


def _clean_markdown(raw_md: str, title: str) -> str:
    # Collapse split bullets emitted from icon-styled <li> tags:
    #   "- 1.\n  Print each form..." -> "1. Print each form..."
    #   "- •\n  Readable copy."      -> "- Readable copy."
    text = re.sub(r"(?m)^([ \t]*)-\s+(\d+\.)\s*\n\s*", r"\1\2 ", raw_md)
    text = re.sub(r"(?m)^([ \t]*)-\s+[•▪●]\s*\n\s*", r"\1- ", text)
    # Clean inline double bullets ("- • Text", "- o Text", "- ▪ Text", "• Text")
    text = re.sub(r"(?m)^([ \t]*)-\s+[•●]\s+", r"\1- ", text)
    text = re.sub(r"(?m)^([ \t]*)-\s+[o▪]\s+", r"\1  - ", text)
    text = re.sub(r"(?m)^([ \t]*)[•●]\s+", r"\1- ", text)
    # Collapse accidental multiline link labels: "[Form G - ...\n  Subtitle](url)"
    text = re.sub(r"\[([^\]]*?)\n\s*([^\]]*?)\]\(", r"[\1 — \2](", text)
    # Fix accidental leading bullet inside link brackets: "[- Form C...](url)"
    text = re.sub(r"\[\s*-\s+", "- [", text)

    lines: list[str] = [f"# {title}", ""]
    for raw_line in text.splitlines():
        stripped = raw_line.strip()
        if not stripped:
            lines.append("")
            continue
        if _DOWNLOAD_LINK_RE.match(stripped):
            continue
        # Drop pure decorative/emoji-only lines (e.g., "💰", "✖", "---")
        if _DECORATIVE_ONLY_RE.match(stripped) and "|" not in stripped:
            continue
        if stripped.startswith("#"):
            match = re.match(r"^(#+)\s*(.*)$", stripped)
            if match:
                level = len(match.group(1))
                heading_text = _clean_heading_text(match.group(2))
                if not heading_text:
                    continue
                if heading_text.lower().startswith("note:"):
                    lines.append(f"*{heading_text}*")
                    continue
                prefix = "##" if level <= 2 else "###"
                lines.append(f"{prefix} {heading_text}")
                continue
        lines.append(raw_line)
    return normalize_markdown("\n".join(lines))


def extract_html(html: str, *, title: str, base_url: str = "") -> str:
    """Strip DOM boilerplate, resolve relative links, and convert HTML to clean Markdown."""
    from bs4 import BeautifulSoup, Tag
    from markdownify import markdownify as html_to_md

    soup = BeautifulSoup(html, "html.parser")
    root = soup.find(id="main-content") or soup.find("main") or soup.body or soup
    if isinstance(root, Tag):
        for tag in root.select(_NOISE_SELECTORS):
            tag.decompose()
        for img in root.find_all("img"):
            img.decompose()
        if base_url:
            for link in root.find_all("a", href=True):
                href = str(link["href"]).strip()
                if href and not href.startswith(("#", "mailto:", "tel:", "javascript:")):
                    link["href"] = urljoin(base_url, href.replace(" ", "%20"))
        _promote_pseudo_headings(root)
    raw_md = str(html_to_md(str(root), heading_style="ATX", bullets="-"))
    return _clean_markdown(raw_md, title)


_SPLIT_WORD_PIPE_RE = re.compile(r"[a-z]\s*\|\s*[a-z]")
_SHATTERED_BOLD_CELL_RE = re.compile(r"\*\*[A-Z]{1,3}\*\*\|")
_PDF_BR_RE = re.compile(r"[ \t]*<br\s*/?>[ \t]*", re.IGNORECASE)

_PDF_VISION_PROMPT = """Transcribe this official DOST-SEI PDF into clean, accurate Markdown.

STRICT LAYOUT & TABLE RULES:
1. Multi-panel / tri-fold brochures: Read each visual panel/column separately in natural reading
   order (top-to-bottom within each panel, then left-to-right across panels). NEVER merge text or
   tables from two adjacent brochure panels onto the same row.
2. Exact table alignment: Preserve every row-to-column mapping verbatim. When a cell contains a
   dash (`—` / `-`) or is visually blank, write `—` in that cell — NEVER shift values from an
   adjacent row or column into an empty cell.
3. Checkmark matrices (e.g., Degree Programs × Partner Universities): Instead of wide sparse pipe
   tables with dozens of empty columns, format each degree program as a clear bullet or table row
   explicitly naming ONLY the universities and degree levels (MS / PhD) that have a checkmark (✓)
   on that exact row.
4. Keep all program names, university names, degree names, amounts, dates, emails, phone numbers,
   and form IDs 100% verbatim. Use plain text / Unicode (`—`, `≥`, `×`) with no raw HTML `<br>`."""


def _replace_pdf_br_table_safe(raw_md: str) -> str:
    """Replace `<br>` with `; ` inside Markdown table rows and newlines in prose."""
    out: list[str] = []
    for line in raw_md.splitlines():
        if line.lstrip().startswith("|"):
            out.append(_PDF_BR_RE.sub("; ", line))
        else:
            out.append(_PDF_BR_RE.sub("\n", line))
    return "\n".join(out)


def _looks_like_garbled_pdf_layout(raw_md: str, *, has_landscape_page: bool = False) -> bool:
    """Detect scanned PDFs, landscape multi-panel brochures, or mangled PyMuPDF tables."""
    stripped = raw_md.strip()
    if len(stripped) < 100:
        return True
    if has_landscape_page:
        return True
    if len(_SHATTERED_BOLD_CELL_RE.findall(stripped)) >= 2:
        return True
    return len(_SPLIT_WORD_PIPE_RE.findall(stripped)) >= 3


def _transcribe_scanned_pdf(pdf_bytes: bytes, *, title: str = "") -> str:
    """Transcribe scanned, landscape brochure, or complex matrix PDFs via Gemini multimodal."""
    prompt = f"Document title: {title}\n\n{_PDF_VISION_PROMPT}" if title else _PDF_VISION_PROMPT
    resp, _model = generate_with_fallback(
        contents=[
            types.Part.from_bytes(data=pdf_bytes, mime_type="application/pdf"),
            prompt,
        ],
        config=types.GenerateContentConfig(
            max_output_tokens=32768,
            thinking_config=types.ThinkingConfig(thinking_level=types.ThinkingLevel.MEDIUM),
        ),
    )
    return resp.text or ""


def extract_pdf(pdf_bytes: bytes, *, title: str) -> str:
    """Extract PDF bytes to clean Markdown via PyMuPDF4LLM with layout-aware Gemini vision."""
    import pymupdf
    import pymupdf4llm

    doc = pymupdf.open(stream=pdf_bytes, filetype="pdf")
    try:
        has_landscape_page = any(
            doc.load_page(i).rect.width > doc.load_page(i).rect.height * 1.15
            for i in range(doc.page_count)
        )
        raw_md = str(pymupdf4llm.to_markdown(doc, use_ocr=False, write_images=False))
    finally:
        doc.close()

    raw_md = re.sub(r"</?mark>", "", raw_md)
    raw_md = _replace_pdf_br_table_safe(raw_md)
    raw_md = re.sub(r"(?m)^\s*Page\s+\*{0,2}\d+\*{0,2}\s+of\s+\*{0,2}\d+\*{0,2}\s*$", "", raw_md)
    raw_md = re.sub(r"<!--.*?-->", "", raw_md, flags=re.DOTALL)

    if _looks_like_garbled_pdf_layout(raw_md, has_landscape_page=has_landscape_page):
        logger.info(
            "PDF '%s' has landscape/complex/scanned layout; transcribing with Gemini vision",
            title,
        )
        try:
            vision_md = _transcribe_scanned_pdf(pdf_bytes, title=title)
            if len(vision_md.strip()) >= 100:
                raw_md = _replace_pdf_br_table_safe(vision_md)
        except Exception as exc:
            logger.warning(
                "Gemini vision PDF transcription failed for '%s' (%s); keeping PyMuPDF output",
                title,
                exc,
            )

    return _clean_markdown(raw_md, title)


def _derive_page_title(asset: CrawledAsset) -> str:
    base_name = PROGRAM_NAMES.get(asset.site_key, asset.site_key)
    path = urlparse(asset.url).path.rstrip("/") or "/"
    if path == "/" or path.lower() == "/bestforipscholarship":
        return base_name
    slug_title = path.split("/")[-1].replace("-", " ").title()
    return f"{base_name} — {slug_title}"


def extract_asset(
    asset: CrawledAsset,
    *,
    include_news: bool = False,
) -> ExtractedDocument | None:
    """Convert one CrawledAsset into an ExtractedDocument, or `None` if out-of-scope."""
    if asset.kind == "page":
        path = urlparse(asset.url).path.rstrip("/") or "/"
        if path in _SKIP_PAGE_PATHS or "404 not found" in asset.title.lower():
            return None
        if asset.is_news and not include_news:
            return None
        if not asset.html:
            return None

        title = _derive_page_title(asset)
        markdown = extract_html(asset.html, title=title, base_url=asset.url)
        if len(markdown) < 150:
            return None

        return ExtractedDocument(
            url=asset.url,
            program=asset.site_key,
            program_name=PROGRAM_NAMES.get(asset.site_key, asset.site_key),
            doc_type="news" if asset.is_news else "page",
            title=title,
            academic_year=extract_academic_year(title, asset.url, markdown),
            markdown=markdown,
        )

    if asset.kind == "pdf" and asset.pdf_bytes:
        classified = classify_pdf(asset.url, fallback_program=asset.site_key)
        if classified is None:
            return None
        program, title = classified
        markdown = extract_pdf(asset.pdf_bytes, title=title)
        if len(markdown) < 100:
            return None

        return ExtractedDocument(
            url=asset.url,
            program=program,
            program_name=PROGRAM_NAMES.get(program, program),
            doc_type="pdf",
            title=title,
            academic_year=extract_academic_year(title, asset.url, markdown),
            markdown=markdown,
        )

    return None
