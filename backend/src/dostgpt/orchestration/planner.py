"""Tiered query planner: zero-cost fast-path + structured Gemini planner for complex turns."""

from __future__ import annotations

import logging
import re
from collections.abc import Sequence

from google.genai import types
from pydantic import BaseModel, Field

from dostgpt.core.config import get_settings
from dostgpt.core.gemini import generate_with_fallback
from dostgpt.ingestion.sites import PROGRAM_NAMES
from dostgpt.orchestration.memory import format_planner_history, sanitize_history
from dostgpt.orchestration.schemas import ChatMessage, IntentType, QueryPlan

logger = logging.getLogger(__name__)

VALID_PROGRAMS: frozenset[str] = frozenset(PROGRAM_NAMES.keys())

_CHITCHAT_PHRASE = (
    r"(?:(?:hi+|hello+|hey+)(?:\s+there)?|good\s+(?:morning|afternoon|evening)|"
    r"thanks?(?:\s+you)?|thank\s+you(?:\s+so\s+much)?|salamat|ty|bye|goodbye|"
    r"how\s+are\s+you|who\s+are\s+you|what\s+can\s+you\s+do)"
)
_CHITCHAT_RE = re.compile(
    rf"^\s*{_CHITCHAT_PHRASE}(?:[\s,!?.]+{_CHITCHAT_PHRASE})*[\s!?.]*$",
    re.IGNORECASE,
)

_COMPARISON_RE = re.compile(
    r"\b(?:compare|comparison|difference|differences|versus|vs\.?|better\s+than|differs?)\b",
    re.IGNORECASE,
)

_HISTORICAL_RE = re.compile(
    r"\b(?:previous|past|last\s+year|history|historical|changed|increase[ds]?|compared\s+to\s+202\d)\b",
    re.IGNORECASE,
)

_YEAR_RANGE_RE = re.compile(r"\b(202\d\s*[-–/]\s*202\d)\b")
_SINGLE_YEAR_RE = re.compile(r"\b(202[0-9]|203\d)\b")

# Anaphora / conversational back-references that require multi-turn rewriting.
_BACKREF_RE = re.compile(
    r"(?:^\s*(?:and|or|but|so)\b|"
    r"\b(?:it|its|they|them|their|theirs|this|that|these|those|former|latter|"
    r"same|both|either|neither|instead|also|too|else|other|another|"
    r"what\s+about|how\s+about)\b)",
    re.IGNORECASE,
)

_DOST_DOMAIN_RE = re.compile(
    r"\b(?:dost|sei|scholar\w*|stipend|allowance|tuition|gwa|ra\s*7687|ra\s*10612|eo\s*128|"
    r"merit|ugs|jlss|asthrdp|erdt|cbpsme|strand|best\s+for\s+ip|fgs|foreign\s+graduate|"
    r"form\s+[c-j]|form\s+e[1-5]|test\s+permit|qualifying\s+exam|return\s+of\s+service|"
    r"priority\s+course|consortium|ncgsme|ssid|e-application|regional\s+office)\b",
    re.IGNORECASE,
)

_PROGRAM_PATTERNS: dict[str, tuple[str, ...]] = {
    "ugs": (
        r"\bundergraduate\b",
        r"\bugs\b",
        r"\bgrade\s*12\b",
        r"\bshs\b",
        r"\bsenior\s+high\b",
        r"\bform\s+[cdghij]\b",
        r"\bform\s+e[1-5]\b",
    ),
    "jlss": (
        r"\bjlss\b",
        r"\bjunior\s+level\b",
        r"\bra\s*10612\b",
        r"\b2nd\s+year\s+college\b",
        r"\bsecond\s+year\s+college\b",
    ),
    "best_ip": (r"\bbest\s+for\s+ip\b", r"\bindigenous\b", r"\bnvsu\b", r"\bncip\b"),
    "asthrdp": (
        r"\basthrdp\b",
        r"\baccelerated\s+science\b",
        r"\bnational\s+science\s+consortium\b",
    ),
    "erdt": (r"\berdt\b", r"\bengineering\s+research\s+and\s+development\b", r"\bmengg\b"),
    "cbpsme": (r"\bcbpsme\b", r"\bcapacity\s+building\b", r"\bncgsme\b"),
    "strand": (
        r"\bstrand-n\b",
        r"\bstrand\s+(?:scholarship|program|graduate|scholars)\b",
        r"\bregional\s+alliance\s+of\s+universities\b",
        r"\bniche\s+centers\b",
    ),
    "fgs": (
        r"\bforeign\s+graduate\b",
        r"\bfgs\b",
        r"\busask\b",
        r"\bualberta\b",
        r"\bphilfrance\b",
    ),
    "sei": (
        r"\beo\s*128\b",
        r"\bsei\s+director\b",
        r"\bregional\s+office",
        r"\bpatriot\b",
        r"\bcart\b",
    ),
}


def detect_programs(text: str) -> list[str]:
    """Detect explicit DOST-SEI program keys referenced in text."""
    return [
        prog
        for prog, patterns in _PROGRAM_PATTERNS.items()
        if any(re.search(pat, text, re.IGNORECASE) for pat in patterns)
    ]


def detect_temporal_scope(text: str) -> tuple[str | None, bool]:
    """Extract explicit cycle/year filter and whether historical cross-year search is needed."""
    include_historical = bool(_HISTORICAL_RE.search(text))
    if match := _YEAR_RANGE_RE.search(text):
        year = re.sub(r"\s*[-–/]\s*", "-", match.group(1))
        return year, include_historical
    if match := _SINGLE_YEAR_RE.search(text):
        return match.group(1), include_historical
    return None, include_historical


class _LLMPlanOutput(BaseModel):
    intent: IntentType
    standalone_query: str = Field(min_length=1)
    sub_queries: list[str] = Field(default_factory=list, max_length=3)
    target_programs: list[str] = Field(default_factory=list)
    academic_year: str | None = None
    include_historical: bool = False


_PLANNER_SYSTEM_PROMPT = """You are the query planner for DOST-GPT, an official assistant strictly
for DOST-SEI (Department of Science and Technology - Science Education Institute) scholarships in
the Philippines.

Analyze the user's latest message (and conversation history if provided) and output a JSON plan:
1. `intent`:
   - "chitchat": greetings, thanks, farewells, asking who you are.
   - "scholarship_qa": factual question about DOST-SEI scholarships, eligibility, stipends, forms,
     deadlines, priority courses, partner universities, regional offices, or SEI history/policies.
   - "comparison": comparing two or more DOST-SEI scholarship programs OR comparing rules/stipends
     across different years.
   - "out_of_scope": unrelated to DOST-SEI (coding help, non-DOST scholarships like CHED/SM, math
     homework, general trivia, politics, personal advice).
2. `standalone_query`: Rewrite follow-up questions to be completely self-contained (resolve "it",
   "that program", "their stipend").
3. `sub_queries`: For "comparison", emit 2–3 focused search queries (one per program/year). For
   single lookups, leave empty `[]`.
4. `target_programs`: Choose only from valid keys:
   ["ugs", "jlss", "best_ip", "asthrdp", "erdt", "cbpsme", "strand", "fgs", "sei",
   "scholarships_portal"]. Leave `[]` if general or ambiguous.
5. `academic_year`: Only set if user explicitly mentions a year/cycle (e.g., "2026", "2027-2028").
6. `include_historical`: Set true ONLY if comparing past vs. current years or asking history."""


def _call_llm_planner(prompt: str) -> _LLMPlanOutput:
    resp, _model = generate_with_fallback(
        contents=prompt,
        utility=True,
        config=types.GenerateContentConfig(
            system_instruction=_PLANNER_SYSTEM_PROMPT,
            temperature=0.0,
            response_mime_type="application/json",
            response_schema=_LLMPlanOutput,
            max_output_tokens=384,
        ),
    )
    if not resp.text:
        raise RuntimeError("Empty response from query planner")
    return _LLMPlanOutput.model_validate_json(resp.text)


def _deterministic_plan(
    question: str,
    *,
    history: Sequence[ChatMessage],
    explicit_program: str | None,
    mode: str = "fast_path",
) -> QueryPlan:
    programs = detect_programs(question)
    if explicit_program and explicit_program in VALID_PROGRAMS and explicit_program not in programs:
        programs.insert(0, explicit_program)

    standalone = question.strip()
    if not programs and history:
        for msg in reversed(history[-6:]):
            prior_progs = detect_programs(msg.content)
            if prior_progs:
                programs = prior_progs
                labels = ", ".join(PROGRAM_NAMES[p] for p in programs)
                standalone = f"{labels} — {standalone}"
                break

    academic_year, include_historical = detect_temporal_scope(question)
    is_comparison = bool(_COMPARISON_RE.search(question)) or len(programs) >= 2
    intent: IntentType = "comparison" if is_comparison else "scholarship_qa"

    sub_queries: list[str] = []
    if intent == "comparison" and len(programs) >= 2:
        sub_queries = [f"{PROGRAM_NAMES[p]} {question.strip()}" for p in programs[:3]]

    return QueryPlan(
        intent=intent,
        standalone_query=standalone,
        sub_queries=sub_queries,
        target_programs=programs,
        academic_year=academic_year,
        include_historical=include_historical,
        planner_mode="fallback" if mode == "fallback" else "fast_path",
    )


def plan_query(
    question: str,
    *,
    history: Sequence[ChatMessage] = (),
    explicit_program: str | None = None,
    use_llm: bool = True,
) -> QueryPlan:
    """Route and plan a user query using zero-cost fast paths before calling Gemini."""
    cleaned = question.strip()

    # Tier 0: Zero-cost chitchat detection
    if _CHITCHAT_RE.match(cleaned):
        return QueryPlan(
            intent="chitchat",
            standalone_query=cleaned,
            target_programs=[explicit_program] if explicit_program in VALID_PROGRAMS else [],
            planner_mode="fast_path",
        )

    settings = get_settings()
    clean_history = sanitize_history(history)
    detected_programs = detect_programs(cleaned)
    has_domain_signal = bool(_DOST_DOMAIN_RE.search(cleaned)) or bool(detected_programs)
    _year, include_historical = detect_temporal_scope(cleaned)
    is_comparison = bool(_COMPARISON_RE.search(cleaned)) or len(detected_programs) >= 2
    can_fast_compare = len(detected_programs) >= 2 and not include_historical

    # A multi-turn message is still self-contained if it explicitly names a DOST-SEI
    # program, has no back-references/pronouns, and is a full question (not a terse fragment).
    is_self_contained_multi_turn = (
        bool(detected_programs)
        and has_domain_signal
        and not _BACKREF_RE.search(cleaned)
        and len(cleaned.split()) >= 5
    )

    # Tier 1: Zero-cost fast path for clear lookups & explicit program comparisons
    if (
        (not clean_history or is_self_contained_multi_turn)
        and (not is_comparison or can_fast_compare)
        and (has_domain_signal or (explicit_program and explicit_program in VALID_PROGRAMS))
    ):
        return _deterministic_plan(
            cleaned,
            history=(),
            explicit_program=explicit_program,
            mode="fast_path",
        )

    if not use_llm:
        plan = _deterministic_plan(
            cleaned,
            history=clean_history,
            explicit_program=explicit_program,
            mode="fast_path",
        )
        if not has_domain_signal and not plan.target_programs:
            return plan.model_copy(update={"intent": "out_of_scope"})
        return plan

    # Tier 2: Structured LLM planner for multi-turn rewrites, comparisons, and ambiguity
    history_block = format_planner_history(
        clean_history,
        max_messages=settings.planner_history_messages,
    )
    program_hint = explicit_program if explicit_program in VALID_PROGRAMS else "(none)"
    prompt = (
        f"Conversation history:\n{history_block}\n\n"
        f"User UI program filter: {program_hint}\n"
        f"Latest user message: {cleaned}"
    )

    try:
        llm_out = _call_llm_planner(prompt)
        valid_progs = [p for p in llm_out.target_programs if p in VALID_PROGRAMS]
        if explicit_program in VALID_PROGRAMS and explicit_program not in valid_progs:
            valid_progs.insert(0, explicit_program)
        return QueryPlan(
            intent=llm_out.intent,
            standalone_query=llm_out.standalone_query.strip(),
            sub_queries=[q.strip() for q in llm_out.sub_queries if q.strip()],
            target_programs=valid_progs,
            academic_year=llm_out.academic_year,
            include_historical=llm_out.include_historical,
            planner_mode="llm_planner",
        )
    except Exception as exc:
        logger.warning("LLM query planner failed (%s); falling back to deterministic plan", exc)
        plan = _deterministic_plan(
            cleaned,
            history=clean_history,
            explicit_program=explicit_program,
            mode="fallback",
        )
        if not has_domain_signal and not plan.target_programs:
            return plan.model_copy(update={"intent": "out_of_scope"})
        return plan
