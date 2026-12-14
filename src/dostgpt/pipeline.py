"""Question answering: contextualize -> hybrid retrieve -> filter -> rerank -> generate."""

from collections.abc import Iterator

from dostgpt.config import settings
from dostgpt.generation.llm import generate_response, stream_response
from dostgpt.generation.prompt import build_prompt
from dostgpt.retrieval.reranker import contextualize_query, rerank
from dostgpt.retrieval.vectorstore import query_candidates


def _format_sources(chunks: list[dict]) -> list[dict]:
    sources = []
    for i, c in enumerate(chunks, start=1):
        meta = c.get("metadata") or {}
        text = c.get("text", "").strip()
        sources.append({
            "index": i,
            "program": meta.get("program", "unknown"),
            "program_name": meta.get("program_name", "DOST-SEI"),
            "title": meta.get("title", "Official Document"),
            "section": meta.get("section", "Overview"),
            "doc_type": meta.get("doc_type", "page"),
            "source_url": meta.get("source_url", meta.get("source", "")),
            "fetched_at": meta.get("fetched_at", ""),
            "distance": round(float(c.get("distance", 0.0)), 3),
            "rerank_score": round(float(c.get("rerank_score", 0.0)), 2),
            "excerpt": text[:600] + ("..." if len(text) > 600 else ""),
            "full_text": text,
        })
    return sources


def retrieve_context(
    question: str,
    history: list[dict] | None = None,
    program: str | None = None,
) -> tuple[list[dict], str, list[dict]]:
    """Run query contextualization, hybrid retrieval, filtering, and cross-encoder reranking.

    Returns (top_chunks, resolved_query, recent_history).
    """
    recent = (history or [])[-settings.max_memory_turns * 2:]
    resolved_query, target_programs = contextualize_query(question, recent, program=program)

    candidates = query_candidates(resolved_query, k=settings.top_k_candidates, program=program)
    relevant = [c for c in candidates if c["distance"] <= settings.max_cosine_distance]
    # Greetings and small talk match nothing; still hand the reranker the
    # nearest candidates so the prompt rules decide how to respond.
    top_chunks = rerank(
        resolved_query,
        relevant or candidates,
        top_n=settings.top_k_final,
        target_programs=target_programs,
    )
    return top_chunks, resolved_query, recent


def ask(
    question: str,
    history: list[dict] | None = None,
    program: str | None = None,
) -> str:
    """Answer `question`.

    history: earlier turns as [{"role": "user"|"assistant", "content": str}],
    oldest first. Only the last `max_memory_turns` turns are sent to the LLM.
    The caller owns the history, so separate chat sessions never share memory.
    """
    if not question.strip():
        return "Please enter a question."

    top_chunks, _, recent = retrieve_context(question, history, program=program)
    return generate_response(build_prompt(top_chunks), recent, question)


def ask_detailed(
    question: str,
    history: list[dict] | None = None,
    program: str | None = None,
) -> dict:
    """Return both the generated answer and the retrieved source chunks/metadata."""
    if not question.strip():
        return {
            "answer": "Please enter a question.",
            "sources": [],
            "resolved_query": "",
            "model": settings.gemini_llm_model,
        }

    top_chunks, resolved_query, recent = retrieve_context(question, history, program=program)
    answer = generate_response(build_prompt(top_chunks), recent, question)
    return {
        "answer": answer,
        "sources": _format_sources(top_chunks),
        "resolved_query": resolved_query,
        "model": settings.gemini_llm_model,
    }


def stream_ask(
    question: str,
    history: list[dict] | None = None,
    program: str | None = None,
) -> Iterator[dict]:
    """Yield structured events for SSE streaming: 'sources', 'token', and 'done'."""
    if not question.strip():
        yield {"type": "sources", "sources": [], "resolved_query": "", "model": settings.gemini_llm_model}
        yield {"type": "token", "text": "Please enter a question."}
        yield {"type": "done", "answer": "Please enter a question."}
        return

    top_chunks, resolved_query, recent = retrieve_context(question, history, program=program)
    yield {
        "type": "sources",
        "sources": _format_sources(top_chunks),
        "resolved_query": resolved_query,
        "model": settings.gemini_llm_model,
    }

    system_prompt = build_prompt(top_chunks)
    full_parts: list[str] = []
    for token in stream_response(system_prompt, recent, question):
        full_parts.append(token)
        yield {"type": "token", "text": token}

    yield {"type": "done", "answer": "".join(full_parts)}
