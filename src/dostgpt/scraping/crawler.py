"""Stage 1 of the knowledge-base build: fetch every in-scope page and document.

Pages are rendered in headless Chromium because most DOST-SEI sites build
their content in the browser (the raw HTML is an empty shell). Rendered HTML
and downloaded PDFs are written to data/raw/ together with a crawl manifest;
nothing here parses content, so extraction can be re-run without re-crawling.
"""

import hashlib
import json
import logging
import re
import shutil
import time
from dataclasses import asdict, dataclass
from datetime import UTC, datetime
from pathlib import Path
from urllib.parse import urljoin, urlparse
from urllib.robotparser import RobotFileParser

import httpx
from playwright.sync_api import Error as PlaywrightError
from playwright.sync_api import Page, sync_playwright

from dostgpt.scraping.sites import DOCUMENT_HOSTS, SITES, Site

logger = logging.getLogger(__name__)

USER_AGENT = "DOST-GPT-KB-Builder/1.0 (personal non-commercial scholarship Q&A; polite crawler)"
REQUEST_DELAY_S = 2.0  # pause between requests to the same servers
PAGE_TIMEOUT_MS = 45_000
RENDER_SETTLE_MS = 1_500  # extra wait for requestAnimationFrame-driven content
MAX_DOCUMENT_BYTES = 20 * 1024 * 1024

RAW_DIR = Path("data/raw")
CRAWL_MANIFEST = RAW_DIR / "crawl_manifest.json"


class BlockedError(RuntimeError):
    """The site served a bot challenge instead of content. Never try to bypass it."""


@dataclass
class RawItem:
    url: str
    site: str  # Site.key
    kind: str  # "page" | "document"
    file: str  # path relative to RAW_DIR
    title: str
    is_news: bool
    found_on: str  # page URL the item was discovered on ("" for pages)
    fetched_at: str


# ---------------------------------------------------------------- discovery

def _get(http: httpx.Client, url: str) -> httpx.Response | None:
    time.sleep(REQUEST_DELAY_S)
    try:
        resp = http.get(url)
    except httpx.HTTPError as exc:
        logger.warning("GET %s failed: %s", url, exc)
        return None
    return resp if resp.status_code == 200 else None


def _routes_from_js(js: str) -> list[str]:
    """Pull the keys of `const routes = { "/path": "/pages/x.html", ... }`."""
    block = re.search(r"const\s+routes\s*=\s*\{(.*?)\};", js, re.DOTALL)
    if not block:
        return []
    return re.findall(r'"(/[^"]*)"\s*:\s*"[^"]+\.html"', block.group(1))


def _paths_from_sitemap(xml: str, host: str) -> list[str]:
    bare_host = host.removeprefix("www.")
    paths = []
    for loc in re.findall(r"<loc>\s*(.*?)\s*</loc>", xml):
        parsed = urlparse(loc)
        if parsed.netloc.removeprefix("www.") == bare_host:
            paths.append(parsed.path or "/")
    return paths


def discover_paths(site: Site, http: httpx.Client) -> list[str]:
    """Seed paths plus any in-scope paths found in routes.js / sitemap.xml."""
    discovered: list[str] = []
    if site.discover_routes:
        resp = _get(http, f"{site.base_url}/scripts/routes.js")
        if resp:
            discovered += _routes_from_js(resp.text)
    if site.discover_sitemap:
        resp = _get(http, f"{site.base_url}/sitemap.xml")
        if resp and "<urlset" in resp.text:
            discovered += _paths_from_sitemap(resp.text, urlparse(site.base_url).netloc)

    paths = list(site.seed_paths)
    skipped = []
    for path in discovered:
        path = path.rstrip("/") or "/"
        if path in paths:
            continue
        (paths if site.allows(path) else skipped).append(path)
    if skipped:
        logger.info("[%s] skipped %d out-of-scope paths: %s", site.key, len(skipped), skipped)
    return paths


# ---------------------------------------------------------------- robots.txt

class Robots:
    def __init__(self, http: httpx.Client):
        self._http = http
        self._parsers: dict[str, RobotFileParser] = {}

    def allowed(self, url: str) -> bool:
        parsed = urlparse(url)
        origin = f"{parsed.scheme}://{parsed.netloc}"
        if origin not in self._parsers:
            parser = RobotFileParser()
            resp = _get(self._http, f"{origin}/robots.txt")
            parser.parse(resp.text.splitlines() if resp else [])
            self._parsers[origin] = parser
        return self._parsers[origin].can_fetch(USER_AGENT, url)


# ---------------------------------------------------------------- fetching

def _slug(text: str) -> str:
    return re.sub(r"[^A-Za-z0-9]+", "-", text).strip("-").lower() or "index"


def _render(page: Page, url: str) -> tuple[str, str]:
    time.sleep(REQUEST_DELAY_S)
    page.goto(url, wait_until="domcontentloaded", timeout=PAGE_TIMEOUT_MS)
    # The SPA sites wait 4s inside loader.js before injecting #main-content,
    # and then dynamically import /scripts/script.js to populate #step-container.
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
    page.wait_for_load_state("networkidle", timeout=PAGE_TIMEOUT_MS)
    page.wait_for_timeout(RENDER_SETTLE_MS)

    title = page.title()
    if "just a moment" in title.lower() or "attention required" in title.lower():
        raise BlockedError(f"{url} returned a bot challenge page")

    # Drop the 65 KB loading overlay SVG, expand logo-switcher carousels
    # (ASTHRDP, ERDT, STRAND), and expand step paginators (UGS, JLSS).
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
    return page.content(), title


def _document_links(html: str, page_url: str, site_host: str) -> list[str]:
    """PDF URLs referenced anywhere in the rendered page (links, pdf.js viewers, data attributes)."""
    allowed_hosts = {site_host, *DOCUMENT_HOSTS}
    links = []
    for raw in re.findall(r"""["'(=]\s*([^"'()\s<>]+?\.pdf)(?:[?#][^"'()\s<>]*)?["')\s]""", html, re.IGNORECASE):
        url = urljoin(page_url, raw.replace("&amp;", "&"))
        if urlparse(url).netloc in allowed_hosts and url not in links:
            links.append(url)
    return links


def _download(http: httpx.Client, url: str, dest: Path) -> bool:
    time.sleep(REQUEST_DELAY_S)
    try:
        with http.stream("GET", url) as resp:
            if resp.status_code != 200:
                logger.warning("Document %s -> HTTP %s", url, resp.status_code)
                return False
            data = bytearray()
            for block in resp.iter_bytes():
                data += block
                if len(data) > MAX_DOCUMENT_BYTES:
                    logger.warning("Document %s exceeds %d MB, skipped", url, MAX_DOCUMENT_BYTES >> 20)
                    return False
    except httpx.HTTPError as exc:
        logger.warning("Document %s failed: %s", url, exc)
        return False
    if not data.startswith(b"%PDF"):
        logger.warning("Document %s is not a PDF, skipped", url)
        return False
    dest.parent.mkdir(parents=True, exist_ok=True)
    dest.write_bytes(bytes(data))
    return True


def crawl(sites: tuple[Site, ...] = SITES, clean: bool = True) -> list[RawItem]:
    """Fetch every in-scope page and PDF, write them under data/raw/, return the manifest."""
    today = datetime.now(tz=UTC).date().isoformat()
    target_keys = {s.key for s in sites}
    prior_items = (
        [i for i in load_crawl_manifest() if i.site not in target_keys]
        if not clean and CRAWL_MANIFEST.exists()
        else []
    )
    items: list[RawItem] = list(prior_items)
    seen_urls: set[str] = {i.url for i in prior_items}

    if clean:
        # Start from an empty raw folder so pages removed from the sites don't linger.
        shutil.rmtree(RAW_DIR, ignore_errors=True)
    RAW_DIR.mkdir(parents=True, exist_ok=True)

    with (
        httpx.Client(headers={"User-Agent": USER_AGENT}, follow_redirects=True, timeout=60) as http,
        sync_playwright() as pw,
    ):
        robots = Robots(http)
        browser = pw.chromium.launch()
        page = browser.new_context(user_agent=USER_AGENT, viewport={"width": 1366, "height": 900}).new_page()

        for site in sites:
            host = urlparse(site.base_url).netloc
            for path in discover_paths(site, http):
                url = site.base_url + ("" if path == "/" else path)
                if url in seen_urls:
                    continue
                seen_urls.add(url)
                if not robots.allowed(url):
                    logger.info("robots.txt disallows %s, skipped", url)
                    continue
                try:
                    html, title = _render(page, url)
                except BlockedError:
                    raise
                except PlaywrightError as exc:  # timeouts, navigation errors
                    logger.warning("Render %s failed: %s", url, exc)
                    continue

                file = Path("pages") / site.key / f"{_slug(path)}.html"
                (RAW_DIR / file).parent.mkdir(parents=True, exist_ok=True)
                (RAW_DIR / file).write_text(html, encoding="utf-8")
                items.append(RawItem(url, site.key, "page", file.as_posix(), title,
                                     site.is_news(path), "", today))
                logger.info("[%s] page %s (%d KB)", site.key, url, len(html) // 1024)

                for doc_url in _document_links(html, url, host):
                    if doc_url in seen_urls:
                        continue
                    seen_urls.add(doc_url)
                    if not robots.allowed(doc_url):
                        continue
                    name = Path(urlparse(doc_url).path).stem
                    digest = hashlib.sha1(doc_url.encode()).hexdigest()[:8]
                    doc_file = Path("documents") / site.key / f"{_slug(name)}-{digest}.pdf"
                    if _download(http, doc_url, RAW_DIR / doc_file):
                        items.append(RawItem(doc_url, site.key, "document", doc_file.as_posix(),
                                             name, False, url, today))
                        logger.info("[%s] document %s", site.key, doc_url)

        browser.close()

    CRAWL_MANIFEST.write_text(json.dumps([asdict(i) for i in items], indent=2), encoding="utf-8")
    logger.info("Crawl finished: %d pages, %d documents",
                sum(i.kind == "page" for i in items), sum(i.kind == "document" for i in items))
    return items


def load_crawl_manifest() -> list[RawItem]:
    return [RawItem(**d) for d in json.loads(CRAWL_MANIFEST.read_text(encoding="utf-8"))]
