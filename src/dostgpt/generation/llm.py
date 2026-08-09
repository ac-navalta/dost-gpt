import ollama

from dostgpt.config import settings


def generate_response(prompt: str) -> str:
    response = ollama.generate(
        model=settings.ollama_llm_model,
        prompt=prompt,
        options={"num_predict": settings.max_new_tokens, "temperature": 0.2},
    )
    return response["response"]