import ollama

from dostgpt.config import settings


def generate_response(system_prompt: str, history: list[dict], question: str) -> str:
    messages = [{"role": "system", "content": system_prompt}]
    messages.extend(history)
    messages.append({"role": "user", "content": question})

    response = ollama.chat(
        model=settings.ollama_llm_model,
        messages=messages,
        options={"num_predict": settings.max_new_tokens, "temperature": 0.2},
    )
    return response["message"]["content"]