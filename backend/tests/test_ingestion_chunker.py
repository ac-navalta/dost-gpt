"""Unit tests for normalization, temporal extraction, and contextual chunking."""

from dostgpt.ingestion.chunker import chunk_markdown
from dostgpt.ingestion.hashing import extract_academic_year, normalize_markdown, sha256_hex


def test_normalize_markdown_ignores_cosmetic_whitespace() -> None:
    a = "# Eligibility\r\n\r\n\r\n- Natural-born Filipino\u00a0citizen   \r\n"
    b = "# Eligibility\n\n- Natural-born Filipino citizen\u200b\n"
    assert normalize_markdown(a) == normalize_markdown(b)
    assert sha256_hex(normalize_markdown(a)) == sha256_hex(normalize_markdown(b))


def test_extract_academic_year_variants() -> None:
    assert extract_academic_year("2027 UGS Brochure", "https://example.ph", "AY 2027-2028") == (
        "2027-2028"
    )
    assert extract_academic_year("2027 UGS Brochure", "https://example.ph", "General info") == (
        "2027"
    )
    assert extract_academic_year("About DOST-SEI", "https://sei.dost.gov.ph/about", "EO 128") is (
        None
    )


def test_chunk_markdown_tracks_breadcrumbs_and_skips_orphan_headings() -> None:
    md = """
# S&T Undergraduate Scholarships

## Eligibility

### General Qualifications
- Must be a natural-born Filipino citizen of good moral character and in good health.
- Must be a graduating Grade 12 student in a STEM strand or top 5% of non-STEM class.
- Must not have earned any post-secondary or college units prior to the qualifying exam.

### Documentary Requirements
- Form C: Certificate of Good Moral Character signed by the school principal or guidance counselor.
- Form D: Certificate of Good Health signed by a licensed physician from a government hospital.
- Form E1: Principal's certification for STEM strand graduating students applying for the exam.
"""
    chunks = chunk_markdown(
        md,
        program_name="DOST-SEI S&T Undergraduate Scholarships",
        title="2027 Undergraduate Brochure",
        academic_year="2027-2028",
        max_tokens=120,
        min_tokens=40,
    )

    assert len(chunks) == 2
    assert chunks[0].section_path == (
        "S&T Undergraduate Scholarships > Eligibility > General Qualifications"
    )
    assert chunks[1].section_path == (
        "S&T Undergraduate Scholarships > Eligibility > Documentary Requirements"
    )
    # Contextual text carries program + cycle + section; raw content stays clean
    assert "Program: DOST-SEI S&T Undergraduate Scholarships" in chunks[0].contextual_text
    assert "(Cycle: 2027-2028)" in chunks[0].contextual_text
    assert "Program:" not in chunks[0].content


def test_large_markdown_table_repeats_headers_on_every_split_chunk() -> None:
    rows = "\n".join(
        f"| Benefit {i:02d} | PHP {1000 * i:,} per regular semester | PHP {500 * i:,} mid-year |"
        for i in range(1, 25)
    )
    md = (
        "## Scholarship Privileges\n\n"
        "| Privilege | Regular AY | Mid-Year |\n"
        "| :--- | :--- | :--- |\n"
        f"{rows}\n"
    )

    chunks = chunk_markdown(
        md,
        program_name="DOST-SEI JLSS",
        title="JLSS Brochure",
        academic_year="2027-2028",
        max_tokens=160,
    )

    assert len(chunks) >= 3
    for chunk in chunks:
        lines = chunk.content.splitlines()
        assert lines[0] == "| Privilege | Regular AY | Mid-Year |"
        assert lines[1] == "| :--- | :--- | :--- |"


def test_editing_one_section_preserves_other_chunk_hashes() -> None:
    md_v1 = """
## Eligibility
- Must be a natural-born Filipino citizen of good moral character and in good health.
- Must be a graduating Grade 12 student enrolled in a STEM strand or top 5% of non-STEM class.
- Must not have earned any post-secondary or college academic units prior to the exam.

## Financial Privileges
- Monthly living allowance for undergraduate scholars is PHP 8,000 per month during the school year.
- Tuition and other school fees allowance is up to PHP 40,000 per academic year for private HEIs.
- Learning materials and connectivity allowance is PHP 10,000 per academic year for all qualifiers.
"""
    md_v2 = md_v1.replace("PHP 8,000", "PHP 9,000")

    chunks_v1 = chunk_markdown(
        md_v1,
        program_name="DOST-SEI S&T Undergraduate Scholarships",
        title="Undergraduate Brochure",
        academic_year="2027-2028",
        max_tokens=120,
        min_tokens=40,
    )
    chunks_v2 = chunk_markdown(
        md_v2,
        program_name="DOST-SEI S&T Undergraduate Scholarships",
        title="Undergraduate Brochure",
        academic_year="2027-2028",
        max_tokens=120,
        min_tokens=40,
    )

    assert len(chunks_v1) == 2
    assert len(chunks_v2) == 2
    assert chunks_v1[0].chunk_hash == chunks_v2[0].chunk_hash
    assert chunks_v1[1].chunk_hash != chunks_v2[1].chunk_hash
