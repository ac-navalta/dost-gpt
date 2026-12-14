import os
import re
from functools import cache

from sentence_transformers import CrossEncoder

from dostgpt.config import settings
from dostgpt.scraping.sites import PROGRAM_NAMES

_WORD_RE = re.compile(r"[a-z0-9]+")

# Keyword patterns used to identify which DOST-SEI program(s) a question or conversation turn refers to.
PROGRAM_PATTERNS: dict[str, tuple[str, ...]] = {
    "ugs": (
        r"\bundergraduate\b",
        r"\bugs\b",
        r"\bgrade\s*12\b",
        r"\bsenior\s+high\b",
        r"\bshs\b",
        r"\bform\s+[cdghij]\b",
        r"\bform\s+e[1-5]\b",
        r"\btest\s+permit\b",
        r"\b2027\b",
    ),
    "jlss": (
        r"\bjlss\b",
        r"\bjunior\s+level\b",
        r"\b(?:2nd|second|3rd|third)\s+year\s+college\b",
        r"\bra\s*10612\b",
        r"\b10612\b",
        r"\bfast-tracked\b",
        r"\bgwa\b",
        r"\bgeneral\s+weighted\s+average\b",
    ),
    "best_ip": (
        r"\bbest\s+for\s+ip\b",
        r"\bindigenous\b",
        r"\bnvsu\b",
        r"\bnueva\s+vizcaya\b",
        r"\bncip\b",
    ),
    "asthrdp": (
        r"\basthrdp\b",
        r"\baccelerated\s+science\b",
        r"\bnational\s+science\s+consortium\b",
    ),
    "erdt": (
        r"\berdt\b",
        r"\bengineering\s+research\s+and\s+development\b",
        r"\bmaster\s+of\s+engineering\b",
        r"\bmengg\b",
    ),
    "cbpsme": (
        r"\bcbpsme\b",
        r"\bcapacity\s+building\s+program\b",
        r"\bscience\s+and\s+mathematics\s+education\b",
        r"\bncgsme\b",
        r"\bteacher\s+education\b",
    ),
    "strand": (
        r"\bstrand(?:-n|\s+[12])?\b",
        r"\bregional\s+alliance\s+of\s+universities\b",
        r"\bniche\s+centers\b",
    ),
    "fgs": (
        r"\bforeign\s+graduate\b",
        r"\bfgs\b",
        r"\busask\b",
        r"\bsaskatchewan\b",
        r"\bualberta\b",
        r"\balberta\b",
        r"\bfrance\s+excellence\b",
        r"\bphilfrance\b",
    ),
    "sei": (
        r"\bsei\s+director\b",
        r"\bcornelio\b",
        r"\bexecutive\s+order\b",
        r"\beo\s*128\b",
        r"\b128\b",
        r"\bcreated\s+the\s+science\s+education\s+institute\b",
        r"\bcart\b",
        r"\bregional\s+offices?\b",
        r"\bpatriot\b",
        r"\bleadership\s+camp\b",
        r"\btechnopreneurship\b",
    ),
}


def detect_programs(text: str) -> set[str]:
    """Return the set of DOST-SEI program keys explicitly mentioned in `text`."""
    found: set[str] = set()
    for prog, patterns in PROGRAM_PATTERNS.items():
        if any(re.search(pat, text, re.IGNORECASE) for pat in patterns):
            found.add(prog)
    return found


def contextualize_query(
    question: str,
    history: list[dict] | None = None,
    program: str | None = None,
) -> tuple[str, set[str]]:
    """Build a context-aware search query and target program set from `question`, `history`, and `program`."""
    explicit_programs = detect_programs(question)
    if program and program in PROGRAM_NAMES:
        explicit_programs.add(program)

    if explicit_programs:
        if program and program not in detect_programs(question):
            prog_label = PROGRAM_NAMES.get(program, program)
            return f"{prog_label}: {question}", explicit_programs
        return question, explicit_programs

    # If the current question doesn't name a program, check recent conversation turns (newest first)
    if history:
        for turn in reversed(history[-6:]):
            turn_programs = detect_programs(turn.get("content", ""))
            if turn_programs:
                names = ", ".join(PROGRAM_NAMES.get(p, p) for p in sorted(turn_programs))
                return f"{names} — {question}", turn_programs

    return question, set()


@cache
def _get_model() -> CrossEncoder:
    prev_offline = os.environ.get("HF_HUB_OFFLINE")
    try:
        os.environ["HF_HUB_OFFLINE"] = "1"
        return CrossEncoder(settings.reranker_model, device="cpu", local_files_only=True)
    except (OSError, RuntimeError, ValueError):
        if prev_offline is None:
            os.environ.pop("HF_HUB_OFFLINE", None)
        else:
            os.environ["HF_HUB_OFFLINE"] = prev_offline
        return CrossEncoder(settings.reranker_model, device="cpu")


def _rerank_text(candidate: dict) -> str:
    """Include program/title/section context so the cross-encoder knows which program a section belongs to."""
    meta = candidate.get("metadata") or {}
    header = " > ".join(
        dict.fromkeys(filter(None, [meta.get("program_name"), meta.get("title"), meta.get("section")]))
    )
    return f"{header}\n\n{candidate['text']}" if header else candidate["text"]


def _token_set(text: str) -> set[str]:
    return set(_WORD_RE.findall(text.lower()))


def _is_near_duplicate(candidate: dict, selected: list[dict], threshold: float = 0.82) -> bool:
    """Avoid filling top_n with near-identical tables from both a program's webpage and its PDF brochure."""
    cand_prog = (candidate.get("metadata") or {}).get("program")
    cand_tokens = _token_set(candidate.get("text", ""))
    if len(cand_tokens) < 12:
        return False
    for existing in selected:
        if (existing.get("metadata") or {}).get("program") != cand_prog:
            continue
        ex_tokens = _token_set(existing.get("text", ""))
        if not ex_tokens:
            continue
        union = len(cand_tokens | ex_tokens)
        if union and (len(cand_tokens & ex_tokens) / union) >= threshold:
            return True
    return False


def rerank(
    question: str,
    candidates: list[dict],
    top_n: int,
    target_programs: set[str] | None = None,
) -> list[dict]:
    if not candidates:
        return []

    inferred_programs = target_programs if target_programs is not None else detect_programs(question)
    pairs = [(question, _rerank_text(c)) for c in candidates]
    raw_scores = _get_model().predict(pairs)

    adjusted_candidates: list[tuple[dict, float]] = []
    for cand, raw_score in zip(candidates, raw_scores, strict=False):
        score = float(raw_score)
        meta = cand.get("metadata") or {}
        cand_prog = meta.get("program", "")

        # Boost chunks belonging to the detected/selected program
        if inferred_programs:
            if cand_prog in inferred_programs:
                score += 1.5
            elif cand_prog == "scholarships_portal" and ({"ugs", "jlss"} & inferred_programs):
                score += 0.8

        # Slight bonus for strong lexical matches
        if cand.get("lexical_score", 0) > 15:
            score += 0.5

        enriched = {**cand, "rerank_score": round(score, 3)}
        adjusted_candidates.append((enriched, score))

    ranked = sorted(adjusted_candidates, key=lambda x: x[1], reverse=True)

    selected: list[dict] = []
    skipped_dups: list[dict] = []
    for cand, _ in ranked:
        if len(selected) >= top_n:
            break
        if _is_near_duplicate(cand, selected):
            skipped_dups.append(cand)
            continue
        selected.append(cand)

    # Backfill if deduplication left fewer than top_n chunks
    for cand in skipped_dups:
        if len(selected) >= top_n:
            break
        selected.append(cand)

    return selected
