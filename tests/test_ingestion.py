"""Unit tests for Markdown front-matter loading, header-aware chunking, HTML/Markdown cleanup, retrieval, and UI."""

from pathlib import Path

from bs4 import BeautifulSoup

from dostgpt.config import settings
from dostgpt.ingestion.loader import load_documents, parse_markdown
from dostgpt.ingestion.splitter import chunk_documents
from dostgpt.retrieval.reranker import (
    _rerank_text,
    contextualize_query,
    detect_programs,
)
from dostgpt.retrieval.vectorstore import _lexical_search
from dostgpt.scraping.extractor import _clean_markdown, _promote_pseudo_headings
from dostgpt.scraping.sites import SITES
from ui.app import get_config, index


def test_env_settings_loaded():
    assert "3.8" in settings.gemini_llm_model
    assert settings.max_new_tokens >= 4096
    assert settings.top_k_final >= 4


def test_parse_markdown_front_matter():
    raw = (
        "---\n"
        "title: DOST-SEI S&T Undergraduate Scholarships\n"
        "program: ugs\n"
        "count: 42\n"
        "---\n\n"
        "# DOST-SEI S&T Undergraduate Scholarships\n\n"
        "## Schedule\n\n"
        "Online Application Period: 17 August 2026 - 17 September 2026.\n"
    )
    meta, body = parse_markdown(raw)
    assert meta["title"] == "DOST-SEI S&T Undergraduate Scholarships"
    assert meta["program"] == "ugs"
    assert meta["count"] == "42"  # coerced to string for Chroma
    assert body.startswith("# DOST-SEI")


def test_chunk_documents_preserves_sections_and_context():
    doc = {
        "text": (
            "# DOST-SEI S&T Undergraduate Scholarships\n\n"
            "## Schedule\n\n"
            "Application starts 17 August 2026.\n\n"
            "## Privileges\n\n"
            "Monthly Living Allowance: PHP 8,000/month.\n"
        ),
        "metadata": {
            "source": "ugs/index.md",
            "title": "DOST-SEI S&T Undergraduate Scholarships",
            "program": "ugs",
            "program_name": "DOST-SEI S&T Undergraduate Scholarships",
        },
    }
    chunks = chunk_documents([doc], target_size=30, max_size=500)
    assert len(chunks) == 2
    assert chunks[0]["metadata"]["section"] == "Schedule"
    assert "17 August 2026" in chunks[0]["text"]
    assert chunks[0]["embed_text"].startswith(
        "DOST-SEI S&T Undergraduate Scholarships\nDOST-SEI S&T Undergraduate Scholarships > Schedule\n\n"
    )
    assert chunks[0]["id"] != chunks[1]["id"]


def test_chunk_documents_merges_empty_headings_and_splits_h3():
    doc = {
        "text": (
            "# ASTHRDP\n\n"
            "## ELIGIBILITY\n\n"
            "## Must be\n\n"
            "Filipino citizen not more than 50 years old.\n\n"
            "## SUBMIT REQUIREMENTS TO\n\n"
            "### Ateneo de Manila University (ADMU)\n\n"
            + ("ADMU priority programs and contact info. " * 15)
            + "\n\n### University of the Philippines Diliman (UPD)\n\n"
            + ("UPD priority programs and contact info. " * 15)
        ),
        "metadata": {
            "source": "asthrdp/index.md",
            "title": "ASTHRDP",
            "program": "asthrdp",
            "program_name": "ASTHRDP",
        },
    }
    chunks = chunk_documents(
        [doc],
        target_size=400,
        max_size=700,
    )
    # Empty "## ELIGIBILITY" is merged with "## Must be" instead of emitted as an orphan
    assert "ELIGIBILITY, Must be" in chunks[0]["metadata"]["section"]
    assert "50 years old" in chunks[0]["text"]
    # Large "## SUBMIT REQUIREMENTS TO" is split cleanly by "### University"
    sections = [c["metadata"]["section"] for c in chunks]
    assert any("Ateneo de Manila University" in s for s in sections)
    assert any("University of the Philippines Diliman" in s for s in sections)


def test_clean_markdown_normalizes_headings_and_deduplicates():
    raw = (
        "# About the\n"
        "## Science Education Institute\n\n"
        "# MANDATES\n\n"
        "Undertake science education and training.\n\n"
        "✖\n\n"
        "Undertake science education and training.\n"
    )
    cleaned = _clean_markdown(raw, "DOST Science Education Institute (SEI)")
    assert cleaned.startswith("# DOST Science Education Institute (SEI)\n\n")
    assert "## About the Science Education Institute" in cleaned
    assert "## MANDATES" in cleaned
    assert "✖" not in cleaned
    assert cleaned.count("Undertake science education and training.") == 1


def test_promote_pseudo_headings():
    html = (
        '<div class="content-modal">'
        '<p class="uppercase font-bold text-2xl">Types of Scholarship</p>'
        '<p class="font-bold text-xl">Merit</p>'
        "<p>Awarded to students with high aptitude in science and mathematics.</p>"
        "</div>"
    )
    soup = BeautifulSoup(html, "html.parser")
    _promote_pseudo_headings(soup)
    assert soup.find("h2").get_text() == "Types of Scholarship"
    assert soup.find("h3").get_text() == "Merit"


def test_sites_scope_filters_out_exam_results_and_governance():
    portal = next(s for s in SITES if s.key == "scholarships_portal")
    assert portal.allows("/")
    assert not portal.allows("/2025UGSResults")
    assert not portal.allows("/BestForIPScholarship/2026Qualifiers")

    sei = next(s for s in SITES if s.key == "sei")
    assert sei.allows("/about")
    assert not sei.allows("/procurement")
    assert not sei.allows("/citizens-charter")


def test_load_documents_from_tmp(tmp_path: Path):
    sub = tmp_path / "ugs"
    sub.mkdir()
    (sub / "index.md").write_text(
        "---\ntitle: Test UGS\nprogram: ugs\n---\n\n# Test UGS\n\n## Eligibility\n\nGrade 12 STEM.\n",
        encoding="utf-8",
    )
    docs = load_documents(str(tmp_path))
    assert len(docs) == 1
    assert docs[0]["metadata"]["source"] == "ugs/index.md"
    assert docs[0]["metadata"]["program"] == "ugs"


def test_rerank_text_includes_program_and_section_header():
    candidate = {
        "text": "| Stipend | 30,000/mo. | 38,000/mo. |",
        "metadata": {
            "program_name": "Accelerated Science and Technology Human Resource Development Program (ASTHRDP)",
            "title": "Accelerated Science and Technology Human Resource Development Program (ASTHRDP)",
            "section": "SCHOLARSHIP PRIVILEGES",
        },
    }
    text = _rerank_text(candidate)
    assert "ASTHRDP" in text
    assert "SCHOLARSHIP PRIVILEGES" in text
    assert "30,000/mo." in text


def test_contextualize_query_resolves_conversation_history():
    assert "jlss" in detect_programs("What is the minimum GWA for JLSS?")
    history = [
        {"role": "user", "content": "Tell me about the ERDT scholarship."},
        {"role": "assistant", "content": "ERDT is the Engineering Research and Development for Technology program."},
    ]
    resolved, progs = contextualize_query("What are the requirements?", history=history)
    assert "erdt" in progs
    assert "Engineering Research and Development for Technology" in resolved


def test_lexical_search_finds_exact_form_and_policy_facts():
    results = _lexical_search("What is Form C in the Undergraduate Scholarship application?", k=5)
    assert any("Good Moral Character" in r["text"] for r in results)


def test_fastapi_ui_endpoints():
    home = index()
    assert Path(home.path).exists()
    assert "DOST-GPT" in Path(home.path).read_text(encoding="utf-8")

    data = get_config()
    assert data["llm_model"] == settings.gemini_llm_model
    assert len(data["programs"]) >= 8
