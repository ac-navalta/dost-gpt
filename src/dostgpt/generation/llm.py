from google import genai
from google.genai import types

from dostgpt.config import settings

_client = genai.Client(api_key=settings.google_api_key)

def generate_response(system_prompt: str, history: list[dict], question: str) -> str:
    contents = []
    for turn in history:
        role = "model" if turn["role"] == "assistant" else "user"
        contents.append(types.Content(role=role, parts=[types.Part(text=turn["content"])]))
    contents.append(types.Content(role="user", parts=[types.Part(text=question)]))

    response = _client.models.generate_content(
        model=settings.gemini_llm_model,
        contents=contents,
        config=types.GenerateContentConfig(
            system_instruction=system_prompt,
            temperature=0.2,
            max_output_tokens=settings.max_new_tokens,
        ),
    )
    return response.text