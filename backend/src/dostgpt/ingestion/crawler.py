"""Polite Playwright + httpx crawler for official DOST-SEI pages and PDFs."""

from __future__ import annotations

import logging
import re
import time
from collections.abc import Sequence
from dataclasses import dataclass
from urllib.parse import urljoin, urlparse
from urllib.robotparser import RobotFileParser

import httpx
from playwright.sync_api import Error as PlaywrightError
from playwright.sync_api import Page, sync_playwright
from tenacity import (
    before_sleep_log,
    retry,
    retry_if_exception_type,
    stop_after_attempt,
    wait_exponential,
)

from dostgpt.core.gemini import build_http_client
from dostgpt.ingestion.sites import DOCUMENT_HOSTS, SITES, Site, classify_pdf

logger = logging.getLogger(__name__)

USER_AGENT = "DOST-GPT-v3/1.0 (non-commercial educational scholarship Q&A; polite crawler)"
REQUEST_DELAY_S = 2.0
PAGE_TIMEOUT_MS = 45_000
RENDER_SETTLE_MS = 1_500
MAX_DOCUMENT_BYTES = 20 * 1024 * 1024


class BlockedError(RuntimeError):
    """Raised when a site serves an anti-bot challenge; never bypass."""


@dataclass(frozen=True, slots=True)
class CrawledAsset:
    """Raw HTML page or PDF bytes fetched from an official DOST-SEI host."""

    url: str
    site_key: str
    kind: str  # "page" | "pdf"
    title: str
    is_news: bool
    html: str | None = None
    pdf_bytes: bytes | None = None


def _get(http: httpx.Client, url: str) -> httpx.Response | None:
    time.sleep(REQUEST_DELAY_S)
    try:
        resp = http.get(url)
    except httpx.HTTPError as exc:
        logger.warning("GET %s failed: %s", url, exc)
        return None
    return resp if resp.status_code == 200 else None


def _routes_from_js(js: str) -> list[str]:
    block = re.search(r"const\s+routes\s*=\s*\{(.*?)\};", js, re.DOTALL)
    if not block:
        return []
    return re.findall(r'"(/[^"]*)"\s*:\s*"[^"]+\.html"', block.group(1))


def _paths_from_sitemap(xml: str, host: str) -> list[str]:
    bare_host = host.removeprefix("www.")
    paths: list[str] = []
    for loc in re.findall(r"<loc>\s*(.*?)\s*</loc>", xml):
        parsed = urlparse(loc)
        if parsed.netloc.removeprefix("www.") == bare_host:
            paths.append(parsed.path or "/")
    return paths


def discover_paths(site: Site, http: httpx.Client) -> list[str]:
    """Return seed paths plus any in-scope paths from routes.js / sitemap.xml."""
    discovered: list[str] = []
    if site.discover_routes:
        resp = _get(http, f"{site.base_url}/scripts/routes.js")
        if resp is not None:
            discovered.extend(_routes_from_js(resp.text))
    if site.discover_sitemap:
        resp = _get(http, f"{site.base_url}/sitemap.xml")
        if resp is not None and "<urlset" in resp.text:
            discovered.extend(_paths_from_sitemap(resp.text, urlparse(site.base_url).netloc))

    paths = list(site.seed_paths)
    for raw_path in discovered:
        path = raw_path.rstrip("/") or "/"
        if path not in paths and site.allows(path):
            paths.append(path)
    return paths


class _RobotsCache:
    def __init__(self, http: httpx.Client) -> None:
        self._http = http
        self._parsers: dict[str, RobotFileParser] = {}

    def allowed(self, url: str) -> bool:
        parsed = urlparse(url)
        origin = f"{parsed.scheme}://{parsed.netloc}"
        if origin not in self._parsers:
            parser = RobotFileParser()
            resp = _get(self._http, f"{origin}/robots.txt")
            parser.parse(resp.text.splitlines() if resp is not None else [])
            self._parsers[origin] = parser
        return self._parsers[origin].can_fetch(USER_AGENT, url)


@retry(
    retry=retry_if_exception_type(PlaywrightError),
    wait=wait_exponential(multiplier=2, min=2, max=15),
    stop=stop_after_attempt(3),
    before_sleep=before_sleep_log(logger, logging.WARNING),
    reraise=True,
)
def _render_page(page: Page, url: str) -> tuple[str, str]:
    time.sleep(REQUEST_DELAY_S)
    page.goto(url, wait_until="domcontentloaded", timeout=PAGE_TIMEOUT_MS)
    page.wait_for_function(
        """() => {
            const m = document.getElementById('main-content');
            if (m && m.children.length === 0) return false;
            const stepBox = document.getElementById('step-container');
            if (stepBox && stepBox.children.length === 0) return false;
            return true;
        }""",
        timeout=PAGE_TIMEOUT_MS,
    )
    try:
        page.wait_for_load_state("networkidle", timeout=15_000)
    except PlaywrightError:
        logger.debug("networkidle timed out on %s after DOM content ready; continuing", url)
    page.wait_for_timeout(RENDER_SETTLE_MS)

    title = str(page.title())
    if "just a moment" in title.lower() or "attention required" in title.lower():
        raise BlockedError(f"{url} returned an anti-bot challenge page")

    # Expand interactive university carousels (ASTHRDP/ERDT/STRAND) and step paginators (UGS/JLSS)
    page.evaluate(
        """() => {
            document.getElementById('loader-container')?.remove();
            const info = document.getElementById('university-info');
            const logos = document.querySelectorAll('#logos-section img');
            if (info && logos.length > 1) {
                const blocks = [];
                logos.forEach(img => { img.click(); blocks.push(info.innerHTML); });
                info.innerHTML = blocks.join('\\n<hr/>\\n');
            }
            const stepBox = document.getElementById('step-container');
            const stepBtns = document.querySelectorAll('#step-pagination .step-btn');
            if (stepBox && stepBtns.length > 1) {
                const steps = [];
                stepBtns.forEach(btn => { btn.click(); steps.push(stepBox.innerHTML); });
                stepBox.innerHTML = steps.join('\\n<hr/>\\n');
            }
        }"""
    )
    return str(page.content()), title


def _extract_pdf_links(html: str, page_url: str, site_host: str) -> list[str]:
    """Extract PDF URLs from href/src/quoted strings (supporting spaces in filenames)."""
    allowed_hosts = {site_host, *DOCUMENT_HOSTS}
    links: list[str] = []
    # Match quoted URLs ("...pdf" or '...pdf') so filenames with spaces are captured cleanly
    pattern = r"""["']([^"'<>]+?\.pdf)(?:[?#][^"'<>]*)?["']"""
    for raw in re.findall(pattern, html, re.IGNORECASE):
        cleaned = raw.strip().replace("&amp;", "&").replace(" ", "%20")
        full_url = urljoin(page_url, cleaned)
        if urlparse(full_url).netloc in allowed_hosts and full_url not in links:
            links.append(full_url)
    return links


def _download_pdf(http: httpx.Client, url: str) -> bytes | None:
    time.sleep(REQUEST_DELAY_S)
    try:
        with http.stream("GET", url) as resp:
            if resp.status_code != 200:
                logger.warning("PDF %s -> HTTP %s", url, resp.status_code)
                return None
            buf = bytearray()
            for chunk in resp.iter_bytes():
                buf.extend(chunk)
                if len(buf) > MAX_DOCUMENT_BYTES:
                    logger.warning("PDF %s exceeds size cap; skipped", url)
                    return None
    except httpx.HTTPError as exc:
        logger.warning("PDF %s failed: %s", url, exc)
        return None
    if not buf.startswith(b"%PDF"):
        logger.warning("URL %s did not return PDF magic bytes; skipped", url)
        return None
    return bytes(buf)


def crawl_sites(sites: Sequence[Site] = SITES, *, include_news: bool = False) -> list[CrawledAsset]:
    """Fetch in-scope HTML pages and linked PDFs politely across `sites`."""
    assets: list[CrawledAsset] = []
    seen_urls: set[str] = set()

    http_client = build_http_client(timeout_s=60.0)
    http_client.headers["User-Agent"] = USER_AGENT
    with (
        http_client as http,
        sync_playwright() as pw,
    ):
        robots = _RobotsCache(http)
        browser = pw.chromium.launch()
        context = browser.new_context(
            user_agent=USER_AGENT,
            viewport={"width": 1366, "height": 900},
        )
        page = context.new_page()

        try:
            for site in sites:
                host = urlparse(site.base_url).netloc
                for path in discover_paths(site, http):
                    if site.is_news(path) and not include_news:
                        continue
                    url = site.base_url + ("" if path == "/" else path)
                    if url in seen_urls or not robots.allowed(url):
                        continue
                    seen_urls.add(url)

                    try:
                        html, title = _render_page(page, url)
                    except BlockedError:
                        raise
                    except PlaywrightError as exc:
                        logger.warning("Render failed for %s: %s", url, exc)
                        continue

                    assets.append(
                        CrawledAsset(
                            url=url,
                            site_key=site.key,
                            kind="page",
                            title=title,
                            is_news=site.is_news(path),
                            html=html,
                        )
                    )
                    logger.info("[%s] crawled page %s (%d KB)", site.key, url, len(html) // 1024)

                    for pdf_url in _extract_pdf_links(html, url, host):
                        if pdf_url in seen_urls or not robots.allowed(pdf_url):
                            continue
                        seen_urls.add(pdf_url)
                        # Skip blank fill-in forms / out-of-scope PDFs BEFORE downloading
                        if classify_pdf(pdf_url, fallback_program=site.key) is None:
                            continue
                        pdf_bytes = _download_pdf(http, pdf_url)
                        if pdf_bytes is not None:
                            assets.append(
                                CrawledAsset(
                                    url=pdf_url,
                                    site_key=site.key,
                                    kind="pdf",
                                    title=urlparse(pdf_url).path.rsplit("/", 1)[-1],
                                    is_news=False,
                                    pdf_bytes=pdf_bytes,
                                )
                            )
                            logger.info(
                                "[%s] downloaded pdf %s (%d KB)",
                                site.key,
                                pdf_url,
                                len(pdf_bytes) // 1024,
                            )
        finally:
            browser.close()

    return assets
