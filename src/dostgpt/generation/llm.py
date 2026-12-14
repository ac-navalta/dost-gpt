import logging
from collections.abc import Iterator

from google.genai import errors as genai_errors
from google.genai import types

from dostgpt.config import settings
from dostgpt.gemini import client, gemini_retry

logger = logging.getLogger(__name__)

FALLBACK_ANSWER = (
    "Sorry, I couldn't generate a response just now. Please try rephrasing your question."
)

_FALLBACK_MODELS = (
    "gemini-3.8-flash-preview",
    "gemini-3.5-flash",
    "gemini-3.5-flash-lite",
    "gemini-3.1-flash-lite-preview",
)


def _build_contents(history: list[dict], question: str) -> list[types.Content]:
    contents = [
        types.Content(
            role="model" if turn["role"] == "assistant" else "user",
            parts=[types.Part(text=turn["content"])],
        )
        for turn in history
        if turn.get("content")
    ]
    contents.append(types.Content(role="user", parts=[types.Part(text=question)]))
    return contents


def _build_config(system_prompt: str) -> types.GenerateContentConfig:
    return types.GenerateContentConfig(
        system_instruction=system_prompt,
        temperature=settings.temperature,
        max_output_tokens=settings.max_new_tokens,
        automatic_function_calling=types.AutomaticFunctionCallingConfig(disable=True),
    )


def _is_model_not_found(exc: BaseException) -> bool:
    msg = str(exc)
    return "404" in msg or "NOT_FOUND" in msg


@gemini_retry
def _generate_with_model(model_name: str, contents: list[types.Content], system_prompt: str):
    return client.models.generate_content(
        model=model_name,
        contents=contents,
        config=_build_config(system_prompt),
    )


def _generate(contents: list[types.Content], system_prompt: str):
    primary = settings.gemini_llm_model
    try:
        return _generate_with_model(primary, contents, system_prompt)
    except (genai_errors.APIError, OSError, RuntimeError, ValueError) as exc:
        if not _is_model_not_found(exc):
            raise
        for candidate_model in _FALLBACK_MODELS:
            if candidate_model == primary:
                continue
            try:
                logger.warning("Model %s returned 404; trying fallback model %s", primary, candidate_model)
                return _generate_with_model(candidate_model, contents, system_prompt)
            except (genai_errors.APIError, OSError, RuntimeError, ValueError) as inner_exc:
                if not _is_model_not_found(inner_exc):
                    raise
        raise


def generate_response(system_prompt: str, history: list[dict], question: str) -> str:
    """history: list of {"role": "user"|"assistant", "content": str}."""
    contents = _build_contents(history, question)
    response = _generate(contents, system_prompt)

    # response.text is None when the model returns no text part, e.g. a
    # safety block or the token budget being spent before any output.
    if not response.text:
        reason = response.candidates[0].finish_reason if response.candidates else "no candidates"
        logger.warning("Empty Gemini response (finish_reason=%s)", reason)
        return FALLBACK_ANSWER
    return response.text


def stream_response(system_prompt: str, history: list[dict], question: str) -> Iterator[str]:
    """Stream response chunks from Gemini, falling back to non-streaming if needed."""
    contents = _build_contents(history, question)
    config = _build_config(system_prompt)
    models_to_try = [settings.gemini_llm_model] + [
        m for m in _FALLBACK_MODELS if m != settings.gemini_llm_model
    ]

    for idx, model_name in enumerate(models_to_try):
        try:
            yielded_any = False
            stream = client.models.generate_content_stream(
                model=model_name,
                contents=contents,
                config=config,
            )
            for chunk in stream:
                text = getattr(chunk, "text", None)
                if text:
                    yielded_any = True
                    yield text
            if yielded_any:
                return
            break
        except (genai_errors.APIError, OSError, RuntimeError, ValueError) as exc:
            if _is_model_not_found(exc) and idx + 1 < len(models_to_try):
                logger.warning("Stream model %s returned 404; trying %s", model_name, models_to_try[idx + 1])
                continue
            logger.warning("Streaming failed (%s); falling back to standard generation", exc)
            break

    yield generate_response(system_prompt, history, question)
