"""Registry of official DOST-SEI websites and future-proof PDF inclusion rules."""

from __future__ import annotations

import re
from dataclasses import dataclass
from urllib.parse import unquote, urlparse


@dataclass(frozen=True, slots=True)
class Site:
    """Crawl scope configuration for one official DOST-SEI website."""

    key: str
    name: str
    base_url: str
    seed_paths: tuple[str, ...] = ("/",)
    discover_routes: bool = False
    discover_sitemap: bool = False
    include: tuple[str, ...] = ()
    exclude: tuple[str, ...] = ()
    news_patterns: tuple[str, ...] = ()
    news_include: tuple[str, ...] = ()

    def allows(self, path: str) -> bool:
        if _matches_any(self.exclude, path):
            return False
        if self.is_news(path):
            return not self.news_include or _matches_any(self.news_include, path)
        return not self.include or _matches_any(self.include, path)

    def is_news(self, path: str) -> bool:
        return _matches_any(self.news_patterns, path)


def _matches_any(patterns: tuple[str, ...], path: str) -> bool:
    return any(re.search(p, path, re.IGNORECASE) for p in patterns)


# Exam result & examinee lists contain student PII with no Q&A value; never crawl them.
_RESULT_LISTS = (r"/\d{4}\w*Results", r"Qualifiers", r"examinees?")

_SEI_OUT_OF_SCOPE = (
    r"^/procurement",
    r"^/transparency-seal",
    r"^/good-governance-conditions",
    r"^/annual-report",
    r"^/data-privacy-policy",
    r"^/gad-space",
    r"^/capacity-building",
    r"^/community-building",
    r"^/recognition$",
    r"^/learning-resources",
    r"^/attached-agencies",
    r"^/21st-century-learning-environment-model",
    r"^/bukas-tuklas",
    r"^/DOST-courseware",
    r"^/climate-science-youth-camp",
    r"^/imake-wemake",
    r"^/indiesiyensya",
    r"^/nulab",
    r"^/push4science",
    r"^/strategic-intervention-material",
    r"^/STEM-teach",
    r"^/children-STEM-storybooks",
    r"^/tagisang-robotics",
    r"^/virtual-laboratory",
    r"^/youth-excellence-in-science-awards",
    r"^/national-research-conference-in-science-and-mathematics-education",
    r"^/citizens-charter",
    r"^/downloads$",
    r"^/stemcg",
    r"^/r/",
)

_SEI_SCHOLARSHIP_NEWS = (
    r"scholar",
    r"jlss",
    r"undergraduate",
    r"asthrdp",
    r"erdt",
    r"strand",
    r"cbpsme",
    r"qualifier",
    r"exam",
    r"e-application",
    r"meco-teco",
)

SITES: tuple[Site, ...] = (
    Site(
        "ugs",
        "DOST-SEI S&T Undergraduate Scholarships",
        "https://ugs.science-scholarships.ph",
        discover_routes=True,
        exclude=_RESULT_LISTS,
    ),
    Site(
        "jlss",
        "DOST-SEI Junior Level Science Scholarships (JLSS)",
        "https://jlss.science-scholarships.ph",
        discover_routes=True,
        exclude=_RESULT_LISTS,
    ),
    Site(
        "best_ip",
        "BEST for IP Scholarship Program",
        "https://science-scholarships.ph",
        seed_paths=("/BestForIPScholarship",),
    ),
    Site(
        "asthrdp",
        "Accelerated Science and Technology Human Resource Development Program (ASTHRDP)",
        "https://asthrdp.science-scholarships.ph",
    ),
    Site(
        "cbpsme",
        "Capacity Building Program in Science and Mathematics Education (CBPSME)",
        "https://cbpsme.science-scholarships.ph",
    ),
    Site(
        "erdt",
        "Engineering Research and Development for Technology (ERDT)",
        "https://erdt.science-scholarships.ph",
    ),
    Site(
        "strand",
        (
            "Science and Technology Regional Alliance of Universities "
            "for National Development (STRAND)"
        ),
        "https://strand.science-scholarships.ph",
    ),
    Site(
        "fgs",
        "DOST-SEI Foreign Graduate Scholarships",
        "https://fgs.science-scholarships.ph",
        discover_routes=True,
    ),
    Site(
        "scholarships_portal",
        "DOST-SEI Science Scholarships Portal",
        "https://science-scholarships.ph",
        discover_routes=True,
        exclude=_RESULT_LISTS + (r"^/BestForIPScholarship",),
    ),
    Site(
        "sei",
        "DOST Science Education Institute (SEI)",
        "https://www.sei.dost.gov.ph",
        seed_paths=("/", "/about", "/regional-offices"),
        discover_routes=True,
        discover_sitemap=True,
        exclude=_SEI_OUT_OF_SCOPE,
        news_patterns=(r"^/sei-today/articles/",),
        news_include=_SEI_SCHOLARSHIP_NEWS,
    ),
)

DOCUMENT_HOSTS: tuple[str, ...] = ("seibucket.science-scholarships.ph",)
SITES_BY_KEY: dict[str, Site] = {site.key: site for site in SITES}
PROGRAM_NAMES: dict[str, str] = {site.key: site.name for site in SITES}

# Future-proof PDF rules: match informational PDFs across any year, skip blank fill-in forms.
_PDF_ALLOW_RE = re.compile(
    r"(brochure|guideline|primer|course|directory|priority|advisory|bulletin)",
    re.IGNORECASE,
)
_PDF_REJECT_RE = re.compile(
    r"(form[\s_-]*(?:[cdfghij]|e[1-5])\b|template|sample|checklist[\s_-]*only|qualifier|result)",
    re.IGNORECASE,
)
_PDF_PROGRAM_HINTS: tuple[tuple[str, str], ...] = (
    ("asthrdp", "asthrdp"),
    ("cbpsme", "cbpsme"),
    ("erdt", "erdt"),
    ("strand", "strand"),
    ("jlss", "jlss"),
    ("best_ip", "best_ip"),
    ("ug_", "ugs"),
    ("undergrad", "ugs"),
    ("form e5", "ugs"),
    ("foreign", "fgs"),
    ("cart-directory", "sei"),
)


def classify_pdf(url: str, fallback_program: str) -> tuple[str, str] | None:
    """Return `(program_key, clean_title)` if a discovered PDF is informational, else `None`."""
    filename = unquote(urlparse(url).path.rsplit("/", 1)[-1])
    stem = re.sub(r"\.pdf$", "", filename, flags=re.IGNORECASE)
    normalized = stem.replace("_", " ").replace("-", " ")

    if _PDF_REJECT_RE.search(normalized):
        return None
    if not _PDF_ALLOW_RE.search(normalized):
        return None

    lower_name = stem.lower()
    program = fallback_program
    for hint, prog_key in _PDF_PROGRAM_HINTS:
        if hint in lower_name or hint in normalized.lower():
            program = prog_key
            break

    clean_title = re.sub(r"\s+", " ", normalized).strip().title()
    return program, clean_title
