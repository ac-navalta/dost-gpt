"""Gemini generation client supporting synchronous and SSE streaming modes."""

from __future__ import annotations

from collections.abc import Iterator, Sequence
from dataclasses import dataclass

from google.genai import types

from dostgpt.core.config import ThinkingLevelName, get_settings
from dostgpt.core.gemini import generate_with_fallback, stream_with_fallback
from dostgpt.orchestration.memory import sanitize_history, trim_history_to_budget
from dostgpt.orchestration.schemas import ChatMessage


@dataclass(frozen=True, slots=True)
class GenerationOutput:
    """Completed generation payload with token usage telemetry."""

    text: str
    model: str
    prompt_tokens: int
    output_tokens: int


def _to_genai_contents(
    history: Sequence[ChatMessage],
    question: str,
) -> list[types.Content]:
    settings = get_settings()
    bounded = trim_history_to_budget(
        sanitize_history(history),
        max_messages=settings.history_max_messages,
        max_chars=settings.history_max_chars,
    )
    contents: list[types.Content] = []
    for msg in bounded:
        role = "model" if msg.role == "assistant" else "user"
        contents.append(types.Content(role=role, parts=[types.Part.from_text(text=msg.content)]))
    contents.append(types.Content(role="user", parts=[types.Part.from_text(text=question)]))
    return contents


def generate_answer(
    *,
    system_instruction: str,
    question: str,
    history: Sequence[ChatMessage] = (),
    thinking_level: ThinkingLevelName | None = None,
    max_output_tokens: int = 32768,
) -> GenerationOutput:
    """Run one grounded generation call with automatic multi-model failover."""
    level = thinking_level or get_settings().gemini_chat_thinking_level
    response, actual_model = generate_with_fallback(
        contents=_to_genai_contents(history, question),
        config=types.GenerateContentConfig(
            system_instruction=system_instruction,
            max_output_tokens=max_output_tokens,
            thinking_config=types.ThinkingConfig(thinking_level=types.ThinkingLevel(level.upper())),
        ),
    )
    usage = getattr(response, "usage_metadata", None)
    prompt_tokens = int(getattr(usage, "prompt_token_count", 0) or 0)
    output_tokens = int(getattr(usage, "candidates_token_count", 0) or 0)
    return GenerationOutput(
        text=(response.text or "").strip(),
        model=actual_model,
        prompt_tokens=prompt_tokens,
        output_tokens=output_tokens,
    )


def stream_answer(
    *,
    system_instruction: str,
    question: str,
    history: Sequence[ChatMessage] = (),
    thinking_level: ThinkingLevelName | None = None,
    max_output_tokens: int = 32768,
) -> Iterator[tuple[str, int, int, str]]:
    """Yield `(text_delta, prompt_tokens, output_tokens, actual_model)` chunks with failover."""
    level = thinking_level or get_settings().gemini_chat_thinking_level
    for chunk, actual_model in stream_with_fallback(
        contents=_to_genai_contents(history, question),
        config=types.GenerateContentConfig(
            system_instruction=system_instruction,
            max_output_tokens=max_output_tokens,
            thinking_config=types.ThinkingConfig(thinking_level=types.ThinkingLevel(level.upper())),
        ),
    ):
        delta = chunk.text or ""
        usage = getattr(chunk, "usage_metadata", None)
        p_tok = int(getattr(usage, "prompt_token_count", 0) or 0)
        o_tok = int(getattr(usage, "candidates_token_count", 0) or 0)
        if delta or p_tok or o_tok:
            yield delta, p_tok, o_tok, actual_model
