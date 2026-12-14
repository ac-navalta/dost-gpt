"""Stage 2 of the knowledge-base build: convert raw HTML and PDFs into Markdown.

Reads data/raw/crawl_manifest.json, cleans DOM noise and normalizes heading
hierarchies so every generated file under data/knowledge_base/<program>/<slug>.md
has YAML front-matter, a single `# <Title>`, and `## <Section>` breaks ready for
header-aware chunking.
"""

import hashlib
import logging
import re
import shutil
from pathlib import Path
from urllib.parse import urlparse

import pymupdf
import pymupdf4llm
import yaml
from bs4 import BeautifulSoup, Tag
from google.genai import types
from markdownify import markdownify as md

from dostgpt.config import settings
from dostgpt.gemini import client, gemini_retry
from dostgpt.scraping.crawler import RAW_DIR, RawItem, load_crawl_manifest
from dostgpt.scraping.sites import PROGRAM_NAMES

logger = logging.getLogger(__name__)

KB_DIR = Path("data/knowledge_base")

# Selectors stripped from rendered HTML before converting to Markdown.
_NOISE_SELECTORS = (
    "header, footer, nav, script, style, svg, noscript, video, iframe, canvas, input, "
    "#loader-container, #apply-now-widget, #step-pagination, #step-nav, "
    ".close-btn, .visit-announcement-close, .visit-announcement-confirm, "
    "button.info-btn, [aria-hidden='true'], a[href*='/cdn-cgi/']"
)

# Navigation/hub pages whose content is just links to other crawled pages or PDFs.
_SKIP_PAGE_PATHS = {
    "/citizens-charter",
    "/downloads",
    "/Downloads",
    "/ScholarshipResults",
    "/sei-today",
    "/email-addresses",
}

# Curated mapping of downloaded PDFs (matched by lowercase filename substring)
# to (program_key, clean_title). Blank fill-in forms and superseded 2025
# brochures are intentionally omitted so they don't pollute retrieval.
_CURATED_PDFS: tuple[tuple[str, str, str], ...] = (
    ("2026_ug_scholarship_brochure", "ugs",
     "2026 DOST-SEI S&T Undergraduate Scholarship Brochure & Priority Fields"),
    ("form e5", "ugs",
     "2027 DOST-SEI S&T Undergraduate Application Form E5 (Strengthened SHS Curriculum)"),
    ("2026_asthrdp_brochure", "asthrdp",
     "2026 ASTHRDP Graduate Scholarship Brochure & Partner Universities"),
    ("asthrdpcourse", "asthrdp",
     "ASTHRDP Graduate Programs Offering Matrix by Consortium University"),
    ("2026_cbpsme_full_time", "cbpsme",
     "2026 CBPSME Full-Time Graduate Scholarship Brochure & Partner Universities"),
    ("2026_cbpsme_part-time", "cbpsme",
     "2026 CBPSME Part-Time Graduate Scholarship Brochure (NCGSME)"),
    ("2026_erdt_brochure", "erdt",
     "2026 ERDT Engineering Graduate Scholarship Brochure & Partner Universities"),
    ("2026_strand_brochure", "strand",
     "2026 STRAND Graduate Scholarship Brochure & Partner Universities"),
    ("2026_strand-n_brochure", "strand",
     "2026 STRAND-N (Niche Centers in the Regions) Scholarship Brochure"),
    ("sei-cart-directory", "sei",
     "DOST-SEI Committee on Anti-Red Tape (CART) Directory & Contact Emails"),
)

_CARD_SUBLABEL_PREFIXES = (
    "priority programs",
    "project leader:",
    "project lead:",
    "project staff:",
    "program leader:",
    "program coordinator:",
    "program coordinators:",
)


def _match_curated_pdf(url: str) -> tuple[str, str] | None:
    decoded = urlparse(url).path.replace("%20", " ").replace("%26", "&").lower()
    for pattern, program, title in _CURATED_PDFS:
        if pattern in decoded:
            return program, title
    return None


def _promote_pseudo_headings(root: Tag) -> None:
    """Convert styled <p> section titles inside modals/tabs into <h2>/<h3> tags."""
    for modal in root.select(".content-modal"):
        h1 = modal.find("h1")
        modal_title = h1.get_text(" ", strip=True) if h1 else ""
        if not modal_title:
            first_p = modal.find("p")
            if first_p and "text-2xl" not in " ".join(first_p.get("class") or []).lower():
                candidate_title = first_p.get_text(" ", strip=True)
                if candidate_title and len(candidate_title) <= 90:
                    modal_title = candidate_title
                    first_p.name = "h2"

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

    # Also handle any standalone [role='tabpanel'] outside .content-modal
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

    # University cards in ASTHRDP/ERDT use <h3> for the university name and
    # <h1>PRIORITY PROGRAMS</h1> or <h3>/<h4>Project Leader:...</h4> inside each card;
    # convert those inner labels to bold paragraphs so each university section stays together.
    for h in root.find_all(["h1", "h2", "h3", "h4", "h5", "h6"]):
        text_lower = h.get_text(" ", strip=True).lower()
        if any(text_lower.startswith(prefix) for prefix in _CARD_SUBLABEL_PREFIXES):
            h.name = "p"

    # In SEI's about page, leader cards, strategic goal cards, and core values
    # use <h1> for card subtitles/divisions beneath the section's first <h1>;
    # convert those subsequent <h1>/<h2> tags to paragraphs so each section stays intact.
    for sec in root.select("#leaders-section, #strategic-goals-section, #core-values-section"):
        for h in sec.find_all(["h1", "h2"])[1:]:
            h.name = "p"


def _clean_heading_text(raw_text: str) -> str:
    """Strip nested Markdown bold/italic wrappers and stray punctuation from a heading."""
    text = re.sub(r"\s+", " ", raw_text).strip()
    # Repeatedly strip outer ** / __ / * / _ wrappers
    prev = None
    while prev != text:
        prev = text
        text = re.sub(r"^(\*\*|__|\*|_)\s*(.*?)\s*\1$", r"\2", text).strip()
    # Fix split bold endings like "**SCHOLARSHIP PRIVILEGE** S"
    text = re.sub(r"\*\*([^*]+)\*\*\s*([A-Za-z])\b", r"\1\2", text)
    text = text.replace("**", "").replace("__", "")
    return text.strip(" :|-")


def _clean_markdown(raw_md: str, title: str) -> str:
    """Normalize ATX headings, strip stray UI symbols, and deduplicate blocks."""
    lines: list[str] = []
    in_heading = False
    blank_since_heading = False
    for line in raw_md.splitlines():
        stripped = line.strip()
        if not stripped:
            if in_heading:
                blank_since_heading = True
            lines.append("")
            continue
        # Drop pure decorative lines (single symbols, empty bullets, raw HR spam)
        if stripped in {"✖", "×", "+", "-", "•", "▪", "o", "* * *", "---", "___"}:
            in_heading = False
            blank_since_heading = False
            continue
        if stripped.startswith("#"):
            m = re.match(r"^(#+)\s*(.*)$", stripped)
            if m:
                level = len(m.group(1))
                text = _clean_heading_text(m.group(2))
                if not text:
                    continue
                # Footnotes / disclaimers or card sub-labels extracted as headings should be body lines
                if text.lower().startswith("note:"):
                    lines.append(f"*{text}*")
                    in_heading = False
                    blank_since_heading = False
                    continue
                if any(text.lower().startswith(prefix) for prefix in _CARD_SUBLABEL_PREFIXES):
                    lines.append(f"**{text}**")
                    in_heading = False
                    blank_since_heading = False
                    continue
                # Normalize top-level body headings to ## and subheadings to ###
                norm_prefix = "##" if level <= 2 else "###"
                last_non_empty_idx = next(
                    (idx for idx in range(len(lines) - 1, -1, -1) if lines[idx].strip()),
                    None,
                )
                max_merge_len = 26 if blank_since_heading else 45
                if (
                    in_heading
                    and last_non_empty_idx is not None
                    and lines[last_non_empty_idx].startswith(norm_prefix + " ")
                    and len(lines[last_non_empty_idx]) <= max_merge_len
                ):
                    lines[last_non_empty_idx] = f"{lines[last_non_empty_idx]} {text}"
                    # Once merged, do not chain-merge a third independent heading after a blank line
                    in_heading = False
                else:
                    lines.append(f"{norm_prefix} {text}")
                    in_heading = True
                blank_since_heading = False
                continue
        in_heading = False
        blank_since_heading = False
        lines.append(line.rstrip())

    body = "\n".join(lines)
    body = body.replace("\u00a0", " ").replace("\u2011", "-")
    body = re.sub(r"\n{3,}", "\n\n", body).strip()

    # Deduplicate identical consecutive sections/paragraphs (common in responsive DOMs)
    deduped_blocks: list[str] = []
    seen_large_blocks: set[str] = set()
    for block in re.split(r"\n\n+", body):
        norm = re.sub(r"\s+", " ", block).strip().lower()
        if not norm:
            continue
        if deduped_blocks and re.sub(r"\s+", " ", deduped_blocks[-1]).strip().lower() == norm:
            continue
        if len(norm) > 180 and not norm.startswith("#"):
            if norm in seen_large_blocks:
                continue
            seen_large_blocks.add(norm)
        deduped_blocks.append(block)

    clean_body = "\n\n".join(deduped_blocks)
    return f"# {title}\n\n{clean_body}\n"


def _extract_html(html_path: Path, title: str) -> str:
    soup = BeautifulSoup(html_path.read_text(encoding="utf-8"), "html.parser")
    root = soup.body or soup
    for tag in root.select(_NOISE_SELECTORS):
        tag.decompose()
    for img in root.find_all("img"):
        img.decompose()
    _promote_pseudo_headings(root)

    raw_md = md(str(root), heading_style="ATX", bullets="-")
    return _clean_markdown(raw_md, title)


@gemini_retry
def _transcribe_scanned_pdf(pdf_path: Path) -> str:
    """Fallback for image-only scanned PDFs with no embedded text layer."""
    resp = client.models.generate_content(
        model=settings.gemini_llm_model,
        contents=[
            types.Part.from_bytes(data=pdf_path.read_bytes(), mime_type="application/pdf"),
            "Transcribe this official DOST-SEI document into clean Markdown, preserving all headings, lists, and tables verbatim.",
        ],
    )
    return resp.text or ""


def _extract_pdf(pdf_path: Path, title: str) -> str:
    doc = pymupdf.open(str(pdf_path))
    raw_md = pymupdf4llm.to_markdown(doc, use_ocr=False, write_images=False)
    raw_md = re.sub(r"</?mark>", "", raw_md)
    raw_md = re.sub(r"<!--.*?-->", "", raw_md, flags=re.DOTALL)
    if len(raw_md.strip()) < 100:
        logger.info("PDF %s has no text layer; falling back to Gemini transcription", pdf_path.name)
        raw_md = _transcribe_scanned_pdf(pdf_path)
    return _clean_markdown(raw_md, title)


def _write_kb_file(
    dest: Path,
    *,
    title: str,
    program: str,
    source_url: str,
    doc_type: str,
    fetched_at: str,
    markdown_body: str,
) -> None:
    content_hash = hashlib.sha256(markdown_body.encode("utf-8")).hexdigest()[:16]
    front_matter = {
        "title": title,
        "program": program,
        "program_name": PROGRAM_NAMES.get(program, program),
        "source_url": source_url,
        "doc_type": doc_type,
        "fetched_at": fetched_at,
        "content_hash": content_hash,
    }
    yaml_header = yaml.safe_dump(front_matter, sort_keys=False, allow_unicode=True).strip()
    dest.parent.mkdir(parents=True, exist_ok=True)
    dest.write_text(f"---\n{yaml_header}\n---\n\n{markdown_body}", encoding="utf-8")


def _page_title(item: RawItem) -> str:
    base_name = PROGRAM_NAMES.get(item.site, item.site)
    path = urlparse(item.url).path.rstrip("/") or "/"
    if path == "/" or path.lower() == "/bestforipscholarship":
        return base_name
    slug_title = path.split("/")[-1].replace("-", " ").title()
    return f"{base_name} — {slug_title}"


def extract(
    items: list[RawItem] | None = None,
    kb_dir: Path = KB_DIR,
    include_news: bool = False,
) -> list[Path]:
    """Convert raw crawled items into normalized Markdown files under data/knowledge_base/."""
    if items is None:
        items = load_crawl_manifest()

    shutil.rmtree(kb_dir, ignore_errors=True)
    kb_dir.mkdir(parents=True, exist_ok=True)

    written: list[Path] = []
    for item in items:
        raw_path = RAW_DIR / item.file
        if not raw_path.exists():
            continue

        if item.kind == "page":
            path = urlparse(item.url).path.rstrip("/") or "/"
            if path in _SKIP_PAGE_PATHS:
                continue
            if item.is_news and not include_news:
                continue
            if "404 not found" in item.title.lower():
                continue

            title = _page_title(item)
            markdown_body = _extract_html(raw_path, title)
            if len(markdown_body.strip()) < 150:
                continue

            slug = Path(item.file).stem
            dest = kb_dir / item.site / f"{slug}.md"
            doc_type = "news" if item.is_news else "page"
            _write_kb_file(
                dest,
                title=title,
                program=item.site,
                source_url=item.url,
                doc_type=doc_type,
                fetched_at=item.fetched_at,
                markdown_body=markdown_body,
            )
            written.append(dest)
            logger.info("[%s] wrote %s (%d chars)", item.site, dest.as_posix(), len(markdown_body))

        elif item.kind == "document":
            matched = _match_curated_pdf(item.url)
            if not matched:
                continue
            program, title = matched
            markdown_body = _extract_pdf(raw_path, title)
            if len(markdown_body.strip()) < 100:
                continue

            slug = re.sub(r"-[0-9a-f]{8}$", "", Path(item.file).stem)
            dest = kb_dir / program / f"pdf-{slug}.md"
            _write_kb_file(
                dest,
                title=title,
                program=program,
                source_url=item.url,
                doc_type="pdf",
                fetched_at=item.fetched_at,
                markdown_body=markdown_body,
            )
            written.append(dest)
            logger.info("[%s] wrote %s (%d chars)", program, dest.as_posix(), len(markdown_body))

    logger.info("Extraction complete: %d Markdown files written to %s", len(written), kb_dir.as_posix())
    return written
