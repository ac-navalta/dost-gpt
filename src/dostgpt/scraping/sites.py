"""Registry of the DOST-SEI websites that make up the knowledge base.

Every scope decision (which pages to crawl, which to skip) lives here so it
can be reviewed and edited in one place.

Two kinds of site exist:
- Route-table SPAs (SEI, science-scholarships.ph, UGS, JLSS, FGS): the HTML
  shell is empty and /scripts/routes.js maps paths to page fragments. With
  discover_routes=True the crawler reads that table to find every page.
- Static single-page sites (ASTHRDP, CBPSME, ERDT, STRAND): all content
  is in one index.html, so "/" is the only page.
"""

import re
from dataclasses import dataclass


@dataclass(frozen=True)
class Site:
    key: str  # program tag stored on every chunk, e.g. "ugs"
    name: str  # human-readable program name used in prompts
    base_url: str
    seed_paths: tuple[str, ...] = ("/",)
    discover_routes: bool = False  # read /scripts/routes.js for more paths
    discover_sitemap: bool = False  # read /sitemap.xml for more paths
    # Discovered paths must match one of `include` (if given) and none of `exclude`.
    include: tuple[str, ...] = ()
    exclude: tuple[str, ...] = ()
    # Pages whose path matches these are tagged as news (dated, may go stale).
    news_patterns: tuple[str, ...] = ()
    # News pages are only kept if their path also matches one of these.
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


# Exam result and qualifier pages are long lists of students' names: personal
# data with no Q&A value, so they are never crawled.
_RESULT_LISTS = (r"/\d{4}\w*Results", r"Qualifiers")

# SEI also runs science-education programs (robotics, film festivals,
# storybooks, ...) and publishes procurement/governance documents. Neither
# is scholarship information, so they are excluded to keep retrieval focused.
_SEI_OUT_OF_SCOPE = (
    r"^/procurement", r"^/transparency-seal", r"^/good-governance-conditions",
    r"^/annual-report", r"^/data-privacy-policy", r"^/gad-space", r"^/capacity-building",
    r"^/community-building", r"^/recognition$", r"^/learning-resources",
    r"^/attached-agencies", r"^/21st-century-learning-environment-model", r"^/bukas-tuklas",
    r"^/DOST-courseware", r"^/climate-science-youth-camp", r"^/imake-wemake",
    r"^/indiesiyensya", r"^/nulab", r"^/push4science", r"^/strategic-intervention-material",
    r"^/STEM-teach", r"^/children-STEM-storybooks", r"^/tagisang-robotics",
    r"^/virtual-laboratory", r"^/youth-excellence-in-science-awards",
    r"^/national-research-conference-in-science-and-mathematics-education",
    r"^/citizens-charter", r"^/downloads$",
    r"^/stemcg", r"^/r/",
)

# Only news articles whose slug looks scholarship-related are kept.
_SEI_SCHOLARSHIP_NEWS = (
    r"scholar", r"jlss", r"undergraduate", r"asthrdp", r"erdt", r"strand", r"cbpsme",
    r"qualifier", r"exam", r"e-application", r"meco-teco",
)

SITES: tuple[Site, ...] = (
    # Program sites come first: when the same paragraph appears on several
    # sites, the first occurrence is kept, and these are the most specific.
    Site("ugs", "DOST-SEI S&T Undergraduate Scholarships", "https://ugs.science-scholarships.ph",
         discover_routes=True),
    Site("jlss", "DOST-SEI Junior Level Science Scholarships (JLSS)",
         "https://jlss.science-scholarships.ph", discover_routes=True),
    Site("best_ip", "BEST for IP Scholarship Program", "https://science-scholarships.ph",
         seed_paths=("/BestForIPScholarship",)),
    Site("asthrdp", "Accelerated Science and Technology Human Resource Development Program (ASTHRDP)",
         "https://asthrdp.science-scholarships.ph"),
    Site("cbpsme", "Capacity Building Program in Science and Mathematics Education (CBPSME)",
         "https://cbpsme.science-scholarships.ph"),
    Site("erdt", "Engineering Research and Development for Technology (ERDT)",
         "https://erdt.science-scholarships.ph"),
    Site("strand", "Science and Technology Regional Alliance of Universities for National Development (STRAND)",
         "https://strand.science-scholarships.ph"),
    Site("fgs", "DOST-SEI Foreign Graduate Scholarships", "https://fgs.science-scholarships.ph",
         discover_routes=True),
    Site("scholarships_portal", "DOST-SEI Science Scholarships Portal", "https://science-scholarships.ph",
         discover_routes=True,
         exclude=_RESULT_LISTS + (r"^/BestForIPScholarship",)),  # Best for IP has its own entry
    Site("sei", "DOST Science Education Institute (SEI)", "https://www.sei.dost.gov.ph",
         discover_routes=True, discover_sitemap=True,
         exclude=_SEI_OUT_OF_SCOPE,
         news_patterns=(r"^/sei-today/articles/",),
         news_include=_SEI_SCHOLARSHIP_NEWS),
)

# Hosts that documents (PDF) may be downloaded from, in addition to the sites.
DOCUMENT_HOSTS = ("seibucket.science-scholarships.ph",)

# Program keys in the order used for de-duplication (first wins).
PROGRAM_ORDER = tuple(s.key for s in SITES)
PROGRAM_NAMES = {s.key: s.name for s in SITES}
