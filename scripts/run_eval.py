import sys

from dostgpt.logging_config import setup_logging
from dostgpt.pipeline import ask

# Kept in sync with tests/eval_questions.md — each question paired with a
# substring (or tuple of equivalent date/format substrings) expected in a grounded answer.
EVAL_CASES: list[tuple[str, str | tuple[str, ...]]] = [
    ("When does the online application period start for 2027?", ("17 August 2026", "August 17, 2026")),
    ("What is the monthly living allowance for undergraduate scholars?", "8,000"),
    ("Can a school email address be used to register?", "not"),
    ("What is the annual school fee allowance for undergraduate scholars?", "40,000"),
    ("When is the qualifying examination scheduled for the 2027 Undergraduate Scholarship?", "November"),
    ("What is the deadline for submitting the 2027 undergraduate application?", ("17 September 2026", "September 17, 2026")),
    ("What email providers are accepted for registration?", "Gmail"),
    ("What is Form C in the Undergraduate Scholarship application?", "Good Moral Character"),
    ("What is the maximum file size for each uploaded document?", "5MB"),
    ("What is the thesis allowance for undergraduate scholars?", "10,000"),
    ("Must an applicant be a natural-born Filipino citizen?", "Filipino"),
    ("When will the Test Permit be available for download for the 2027 Undergraduate Scholarship?", "October 2026"),
    ("When is the 2027 undergraduate scholarship award effective?", "2027-2028"),
    ("Who is the SEI Director?", "Cornelio"),
    ("What law created the Science Education Institute, and when?", "128"),
    ("What is the minimum General Weighted Average (GWA) required for JLSS applicants?", "83%"),
    ("Which state university is DOST-SEI's partner for the BEST for IP Scholarship Program?", "Nueva Vizcaya State University"),
    ("What is the monthly stipend for Master's scholars under ASTHRDP?", "30,000"),
    ("What does CBPSME stand for?", "Capacity Building Program in Science and Mathematics Education"),
    ("What does ERDT stand for?", "Engineering Research and Development for Technology"),
    ("What is the maximum age limit at the time of application for DOST-SEI Foreign Graduate Scholarships?", "50"),
]


def _matches(answer: str, expected: str | tuple[str, ...]) -> bool:
    lower = answer.lower()
    if isinstance(expected, tuple):
        return any(sub.lower() in lower for sub in expected)
    return expected.lower() in lower


def main() -> None:
    sys.stdout.reconfigure(encoding="utf-8")
    setup_logging()
    passed = 0
    for question, expected in EVAL_CASES:
        answer = ask(question)
        ok = _matches(answer, expected)
        status = "PASS" if ok else "FAIL"
        passed += ok
        print(f"[{status}] {question}")
        print(f"       expected to contain: {expected!r}")
        print(f"       got: {answer}\n")
    print(f"{passed}/{len(EVAL_CASES)} passed")


if __name__ == "__main__":
    main()
