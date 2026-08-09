from dostgpt.config import settings
from dostgpt.generation.llm import generate_response
from dostgpt.generation.prompt import build_prompt
from dostgpt.retrieval.vectorstore import query


def ask(question: str) -> str:
    if not question.strip():
        return "Please enter a question."
    results = query(question, k=settings.top_k_final)
    prompt = build_prompt(question, results)
    return generate_response(prompt)