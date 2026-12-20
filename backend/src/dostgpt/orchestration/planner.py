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
from dostgpt.orchestration.schemas import ChatMessage, IntentType, QueryPlan, ResponseLanguage

logger = logging.getLogger(__name__)

VALID_PROGRAMS: frozenset[str] = frozenset(PROGRAM_NAMES.keys())

_CHITCHAT_PHRASE = (
    r"(?:(?:hi+|hello+|hey+)(?:\s+there)?|good\s+(?:morning|afternoon|evening)|"
    r"magandang\s+(?:umaga|hapon|gabi)|k[au]musta(?:\s+(?:ka|na))?|"
    r"maayong\s+(?:buntag|hapon|gabii|aga)|naimbag\s+a\s+(?:bigat|malem|rabii)|"
    r"marhay\s+na\s+(?:aga|hapon|banggi)|maupay\s+nga\s+(?:aga|kulop|gab-i)|"
    r"mayap\s+a\s+(?:abak|gatpanapun|bengi)|"
    r"thanks?(?:\s+you)?|thank\s+you(?:\s+so\s+much)?|(?:maraming\s+)?salamat|"
    r"daghang\s+salamat|madamo\s+(?:gid\s+)?nga\s+salamat|agyamanak(?:\s+unay)?|"
    r"dios\s+mabalos|dakal\s+a\s+salamat|ty|bye|goodbye|"
    r"paalam|how\s+are\s+you|who\s+are\s+you|sino\s+ka|kinsa\s+ka|sin-o\s+ka|what\s+can\s+you\s+do)"
    r"(?:\s+(?:po|ho|gid|man|aiko))*"
)
_CHITCHAT_RE = re.compile(
    rf"^\s*{_CHITCHAT_PHRASE}(?:[\s,!?.]+{_CHITCHAT_PHRASE})*[\s!?.]*$",
    re.IGNORECASE,
)

_COMPARISON_RE = re.compile(
    r"\b(?:compare|comapre|comparison|difference|differences|differentiate|versus|vs\.?|"
    r"better\s+than|differs?|kaibahan|pagkakaiba|ikumpara|ihambing)\b",
    re.IGNORECASE,
)

_CATALOG_RE = re.compile(
    r"(?:\b(?:all|every|list\s+all|list\s+of|available|different|various)\s+"
    r"(?:the\s+)?(?:dost(?:-sei)?\s+)?scholarship(?:\s+programs?|s)?\b|"
    r"\bwhat\s+scholarships?\s+(?:does|do)\s+dost(?:-sei)?\s+offer\b|"
    r"\bcompare\s+(?:and\s+differentiate\s+)?all\s+(?:the\s+)?(?:dost(?:-sei)?\s+)?scholarship|"
    r"\b(?:ano-ano|anu-ano|lahat\s+ng|unsa(?:\s+ang)?|ania\s+dagiti)\s+(?:ang\s+)?(?:mga\s+)?"
    r"(?:dost(?:-sei)?\s+)?scholarship)",
    re.IGNORECASE,
)

_CEBUANO_RE = re.compile(
    r"(?:\b(?:unsa|unsaon|kanus-a|kinsa|ngano|pila|mahimo|daghang|maayong\s+(?:buntag|gabii)|"
    r"kinahanglan|dili|walay|palihug|palihog|iskolarsyip)\b|"
    r"\b(?:asa\s+man|naa\s+ba|pwede\s+ba\s+ko|puwede\s+ba\s+ko)\b)",
    re.IGNORECASE,
)

_HILIGAYNON_RE = re.compile(
    r"(?:\b(?:diin|san-o|tagpila|sin-o|ngaa|indi|gid|kinahanglanon|madamo|"
    r"maayong\s+aga)\b|\b(?:may\s+ara|wala\s+sang)\b)",
    re.IGNORECASE,
)

_ILOCANO_RE = re.compile(
    r"(?:\b(?:kasano|ania|sadino|kaano|apay|agyamanak|mabalin|masapul|dagiti|"
    r"naimbag\s+a\s+(?:bigat|malem|rabii))\b|\b(?:sino\s+ti|saan\s+a|mano\s+ti)\b)",
    re.IGNORECASE,
)

_OTHER_PH_RE = re.compile(
    r"(?:\b(?:marhay|mabalos|maupay|mayap|nuarin|dakal\s+a\s+salamat|nanu)\b|"
    r"\b(?:pira\s+an|hain\s+an|sain\s+an)\b)",
    re.IGNORECASE,
)

_TAGLISH_RE = re.compile(
    r"(?:\b(?:magkano|pwede|puwede|paano|pano|kailan|kelan|ano-ano|anu-ano|ano|bakit|saan|"
    r"sino|ilan|ilang|meron|mayroon|wala|hindi|paki|tulong|tanong|kaibahan|pagkakaiba|"
    r"ikumpara|ihambing|kailangan|dokumento|benepisyo|kurso|unibersidad|iskolar|kahit|"
    r"kapag|kung|yung|iyong|naman|talaga|salamat|k[au]musta|magandang|paalam|mga)\b|"
    r"\bpo\b(?![\s.-]*box\b)|"
    r"\b(?:ang|ng|sa)\s+(?:mga|dost|sei|stipend|gwa|deadline|requirements?|jlss|ugs|"
    r"erdt|asthrdp|cbpsme|strand|fgs|pilipinas|college|shs)\b|"
    r"\bba\s+(?:ako|ang|ito|yun|yan|silang|kayo|tayo)\b)",
    re.IGNORECASE,
)


def detect_response_language(text: str) -> ResponseLanguage:
    """Detect whether the latest user message is English or a Philippine language."""
    if _HILIGAYNON_RE.search(text):
        return "hiligaynon"
    if _CEBUANO_RE.search(text):
        return "cebuano"
    if _ILOCANO_RE.search(text):
        return "ilocano"
    if _OTHER_PH_RE.search(text):
        return "other_ph"
    if _TAGLISH_RE.search(text):
        return "taglish"
    return "en"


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
    r"what\s+about|how\s+about|eh\s+yung|paano\s+naman)\b)",
    re.IGNORECASE,
)

_OFF_TOPIC_SIGNAL_RE = re.compile(
    r"\b(?:put\s+off|set\s+aside|aside\s+from|take\s+a\s+break\s+from|stop\s+talking\s+about|"
    r"not\s+about\s+scholarship|other\s+than\s+dost|ched|sm\s+foundation|megaworld|aboitiz|"
    r"fulbright|chevening|mext|erasmus)\b",
    re.IGNORECASE,
)

_DOST_DOMAIN_RE = re.compile(
    r"\b(?:dost|sei|scholar\w*|iskolar|stipend|allowance|tuition|gwa|ra\s*7687|ra\s*10612|eo\s*128|"
    r"merit|ugs|jlss|asthrdp|erdt|cbpsme|strand|best\s+for\s+ip|fgs|foreign\s+graduate|"
    r"form\s+[c-j]|form\s+e[1-5]|test\s+permit|qualifying\s+exam|return\s+of\s+service|"
    r"priority\s+course\w*|partner\s+universit\w*|delivering\s+institution\w*|consortium|ncgsme|"
    r"ssid|e-application|regional\s+office|benepisyo|dokumento|kurso)\b",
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
    response_language: ResponseLanguage = "en"
    direct_reply: str | None = None


_PLANNER_SYSTEM_PROMPT = """You are the query planner for Aiko (DOST-GPT), an official assistant
strictly for DOST-SEI (Department of Science and Technology - Science Education Institute)
scholarships in the Philippines.

Analyze the user's latest message (and conversation history if provided) and output a JSON plan:
1. `intent`:
   - "chitchat": ONLY greetings, thanks, farewells, asking who you are / what you can do, or pure
     meta-conversational pauses/acknowledgments with NO off-topic question (e.g., "are you there?",
     "let me think", "wait lang", "okay got it", "hold on") in English or any Philippine language.
     NEVER classify "retry", "try again", or "ulit" as "chitchat".
   - "catalog": asking for an overview, list, or broad comparison of ALL DOST-SEI scholarship
     programs (e.g., "what scholarships does DOST offer?", "compare all scholarship programs").
   - "scholarship_qa": factual question about DOST-SEI scholarships, eligibility, stipends, forms,
     deadlines, priority courses, partner universities, regional offices, or SEI history/policies.
   - "comparison": comparing two or three specific DOST-SEI scholarship programs OR comparing
     rules/stipends across different years.
   - "out_of_scope": ANY off-topic question, preference/opinion prompt (e.g., "bananas or
     strawberries?", favorite food/movies), joke, story, trivia, coding, math homework, politics,
     personal advice, non-DOST scholarships (CHED/SM), OR any request to set aside / put off
     scholarship topics — even if playful or casual.
2. `standalone_query`: Rewrite follow-up questions to be completely self-contained (resolve "it",
   "that program", "their stipend"). If the user writes in Filipino, Taglish, Cebuano/Bisaya,
   Hiligaynon, Ilocano, or another Philippine language, translate `standalone_query` into clear
   English search keywords so English document retrieval succeeds.
3. `sub_queries`: For "comparison", emit 2–3 focused English search queries (one per program/year).
   For single lookups or "catalog", leave empty `[]`.
4. `target_programs`: Choose only from valid keys:
   ["ugs", "jlss", "best_ip", "asthrdp", "erdt", "cbpsme", "strand", "fgs", "sei",
   "scholarships_portal"]. Leave `[]` if general, "catalog", or ambiguous.
5. `academic_year`: Only set if user explicitly mentions a year/cycle (e.g., "2026", "2027-2028").
6. `include_historical`: Set true ONLY if comparing past vs. current years or asking history.
7. `response_language`: Classify ONLY the latest user message (never copy history language):
   "en" | "taglish" | "cebuano" | "hiligaynon" | "ilocano" | "other_ph". Default to "en" unless
   the latest user message clearly uses words from a Philippine language.
8. `direct_reply`: ONLY set when `intent` is `"chitchat"` (MUST be `null` for `"out_of_scope"`
   and all other intents). Write a natural, warm 1–2 sentence reply acknowledging the greeting,
   thanks, farewell, or pause in `response_language`. Do NOT re-introduce yourself as Aiko if
   conversation history already has prior turns, NEVER answer off-topic questions, and NEVER state
   any scholarship facts, amounts, deadlines, or policies."""


def _call_llm_planner(prompt: str) -> _LLMPlanOutput:
    resp, _model = generate_with_fallback(
        contents=prompt,
        utility=True,
        config=types.GenerateContentConfig(
            system_instruction=_PLANNER_SYSTEM_PROMPT,
            response_mime_type="application/json",
            response_schema=_LLMPlanOutput,
            max_output_tokens=2048,
            thinking_config=types.ThinkingConfig(thinking_level=types.ThinkingLevel.MINIMAL),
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
        response_language=detect_response_language(question),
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
    detected_language = detect_response_language(cleaned)

    # Tier 0: Zero-cost chitchat detection
    if _CHITCHAT_RE.match(cleaned):
        return QueryPlan(
            intent="chitchat",
            standalone_query=cleaned,
            target_programs=[explicit_program] if explicit_program in VALID_PROGRAMS else [],
            response_language=detected_language,
            planner_mode="fast_path",
        )

    settings = get_settings()
    clean_history = sanitize_history(history)
    detected_programs = detect_programs(cleaned)
    has_domain_signal = bool(_DOST_DOMAIN_RE.search(cleaned)) or bool(detected_programs)
    is_non_english = detected_language != "en"
    _year, include_historical = detect_temporal_scope(cleaned)

    # Tier 0.5: Zero-cost broad catalog overview ("compare all scholarship programs")
    if (
        not detected_programs
        and not explicit_program
        and not include_historical
        and _CATALOG_RE.search(cleaned)
    ):
        return QueryPlan(
            intent="catalog",
            standalone_query="Overview and comparison of all DOST-SEI scholarship programs",
            target_programs=[],
            academic_year=_year,
            include_historical=False,
            response_language=detected_language,
            planner_mode="fast_path",
        )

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

    # Tier 1: Zero-cost fast path for clear English lookups & explicit program comparisons
    # (Philippine-language queries and scope-pivot/non-DOST mentions always go to Tier 2)
    if (
        not is_non_english
        and not _OFF_TOPIC_SIGNAL_RE.search(cleaned)
        and (not clean_history or is_self_contained_multi_turn)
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
        final_language: ResponseLanguage = (
            llm_out.response_language if llm_out.response_language != "en" else detected_language
        )
        raw_direct = (llm_out.direct_reply or "").strip() if llm_out.intent == "chitchat" else ""
        direct_reply = raw_direct[:400] if raw_direct else None
        return QueryPlan(
            intent=llm_out.intent,
            standalone_query=llm_out.standalone_query.strip(),
            sub_queries=[q.strip() for q in llm_out.sub_queries if q.strip()],
            target_programs=valid_progs,
            academic_year=llm_out.academic_year,
            include_historical=llm_out.include_historical,
            response_language=final_language,
            direct_reply=direct_reply,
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
