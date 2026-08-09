from dostgpt.logging_config import setup_logging
from dostgpt.pipeline import ask, reset_memory

# Kept in sync with tests/eval_questions.md — same 15 questions, each
# paired with a short substring you expect to see in a correct answer.
EVAL_CASES = [
    ("When does the online application period start for 2027?", "17 August 2026"),
    ("What is the monthly living allowance?", "8,000"),
    ("Can a school email address be used to register?", "not allowed"),
    ("What is the annual school fee allowance for undergraduate scholars?", "40,000"),
    ("When is the qualifying examination scheduled?", "November 14-15, 2026"),
    ("What is the deadline for submitting the 2027 undergraduate application?", "17 September 2026"),
    ("What email providers are accepted for registration?", "Gmail"),
    ("What is Form C?", "Good Moral Character"),
    ("What is the maximum file size for each uploaded document?", "5MB"),
    ("What is the thesis allowance?", "10,000"),
    ("Must an applicant be a natural-born Filipino citizen?", "Filipino"),
    ("When will the Test Permit be available for download?", "October 2026"),
    ("When is the scholarship award effective?", "2027-2028"),
    ("Who is the SEI Director?", "Cornelio"),
    ("What law created the Science Education Institute, and when?", "128"),
]

def main():
    setup_logging()
    passed = 0
    for question, expected_substring in EVAL_CASES:
        reset_memory()
        answer = ask(question)
        ok = expected_substring.lower() in answer.lower()
        status = "PASS" if ok else "FAIL"
        passed += ok
        print(f"[{status}] {question}")
        print(f"       expected to contain: {expected_substring!r}")
        print(f"       got: {answer}\n")
    print(f"{passed}/{len(EVAL_CASES)} passed")

if __name__ == "__main__":
    main()