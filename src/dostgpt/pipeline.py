from dostgpt.config import settings
from dostgpt.generation.llm import generate_response
from dostgpt.generation.prompt import build_prompt
from dostgpt.retrieval.reranker import rerank
from dostgpt.retrieval.vectorstore import query_candidates


def ask(question: str) -> str:
    if not question.strip():
        return "Please enter a question."

    candidates = query_candidates(question, k=settings.top_k_candidates)
    filtered = [c for c in candidates if c["distance"] <= settings.max_distance]

    # If the distance filter is too strict and drops everything, fall back to
    # the raw candidates rather than sending an empty context to the LLM.
    if not filtered:
        filtered = candidates

    top_chunks = rerank(question, filtered, top_n=settings.top_k_final)
    prompt = build_prompt(question, top_chunks)
    return generate_response(prompt)