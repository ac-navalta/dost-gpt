"""Gemini API client, controlled retry + multi-model failover, and L2-normalized MRL embeddings."""

from __future__ import annotations

import logging
import math
import threading
import time
from collections.abc import Iterator, Sequence
from functools import lru_cache
from typing import Any, Literal

import httpx
from google import genai
from google.genai import errors as genai_errors
from google.genai import types
from tenacity import (
    before_sleep_log,
    retry,
    retry_if_exception,
    stop_after_attempt,
    wait_exponential_jitter,
)

from dostgpt.core.config import ThinkingLevelName, get_settings

__all__ = [
    "EMBED_BATCH_SIZE",
    "EmbeddingTaskType",
    "ThinkingLevelName",
    "build_http_client",
    "embed_texts",
    "generate_with_fallback",
    "get_gemini_client",
    "is_retryable_gemini_error",
    "l2_normalize",
    "stream_with_fallback",
]

logger = logging.getLogger(__name__)

EMBED_BATCH_SIZE = 100
EmbeddingTaskType = Literal["RETRIEVAL_DOCUMENT", "RETRIEVAL_QUERY"]


def _is_retryable_gemini_error(exc: BaseException) -> bool:
    """Retry on rate limits (429), transient server errors (5xx), and transport/socket errors."""
    if isinstance(exc, (OSError, httpx.TransportError)):
        return True
    if isinstance(exc, genai_errors.APIError):
        code = getattr(exc, "code", None)
        return code in {408, 429, 500, 502, 503, 504} or code is None
    return False


is_retryable_gemini_error = _is_retryable_gemini_error


def _is_daily_quota_error(exc: BaseException) -> bool:
    """Detect exhausted per-day free-tier quotas so failover occurs immediately (0ms sleep)."""
    if not isinstance(exc, genai_errors.APIError):
        return False
    msg = str(exc)
    return getattr(exc, "code", None) == 429 and ("PerDay" in msg or "PerModelPerDay" in msg)


def _is_transient_online_error(exc: BaseException) -> bool:
    """Online requests retry transient 5xx/RPM/transport blips, but skip sleeping on PerDay 429s."""
    return _is_retryable_gemini_error(exc) and not _is_daily_quota_error(exc)


def _should_trip_circuit(exc: BaseException) -> bool:
    """Only trip per-model circuit breakers on Gemini API errors, never local network blips."""
    return isinstance(exc, genai_errors.APIError) and _is_retryable_gemini_error(exc)


# Used for batch embeddings & offline OCR where waiting out per-minute free-tier caps is desirable
gemini_retry = retry(
    retry=retry_if_exception(_is_retryable_gemini_error),
    wait=wait_exponential_jitter(initial=2.0, max=60.0, jitter=2.0),
    stop=stop_after_attempt(6),
    before_sleep=before_sleep_log(logger, logging.WARNING),
    reraise=True,
)

# Short retry for online serving calls before failing over across `gemini_fallback_models`
_online_retry = retry(
    retry=retry_if_exception(_is_transient_online_error),
    wait=wait_exponential_jitter(initial=0.8, max=3.0, jitter=0.4),
    stop=stop_after_attempt(2),
    before_sleep=before_sleep_log(logger, logging.WARNING),
    reraise=True,
)


def build_http_client(*, timeout_s: float = 120.0, force_ipv4: bool | None = None) -> httpx.Client:
    """Build an httpx client with TCP connect retries and optional IPv4 binding (`0.0.0.0`)."""
    use_ipv4 = get_settings().gemini_force_ipv4 if force_ipv4 is None else force_ipv4
    transport = (
        httpx.HTTPTransport(local_address="0.0.0.0", retries=2)
        if use_ipv4
        else httpx.HTTPTransport(retries=2)
    )
    return httpx.Client(transport=transport, timeout=timeout_s, follow_redirects=True)


@lru_cache(maxsize=1)
def get_gemini_client() -> genai.Client:
    """Lazily construct the Gemini SDK client with explicit timeouts, IPv4 transport, and 1 attempt.

    Disabling the SDK's internal retry (`attempts=1`) prevents retry multiplication
    with our own `tenacity` backoff + multi-model failover chain.
    """
    settings = get_settings()
    api_key = settings.google_api_key.strip()
    if not api_key:
        raise RuntimeError(
            "GOOGLE_API_KEY is not set. Add it to your .env file before calling Gemini APIs."
        )
    return genai.Client(
        api_key=api_key,
        http_options=types.HttpOptions(
            timeout=120_000,
            retry_options=types.HttpRetryOptions(attempts=1),
            httpx_client=build_http_client(timeout_s=120.0, force_ipv4=settings.gemini_force_ipv4),
        ),
    )


_TRANSIENT_COOLDOWN_S = 60.0
_DAILY_QUOTA_COOLDOWN_S = 1800.0
_circuit_lock = threading.Lock()
_circuit_open_until: dict[str, float] = {}


def _is_circuit_open(model: str) -> bool:
    with _circuit_lock:
        return time.monotonic() < _circuit_open_until.get(model, 0.0)


def _trip_circuit(model: str, exc: BaseException) -> float:
    msg = str(exc)
    cooldown = (
        _DAILY_QUOTA_COOLDOWN_S
        if ("PerDay" in msg or "free_tier_requests" in msg)
        else _TRANSIENT_COOLDOWN_S
    )
    with _circuit_lock:
        _circuit_open_until[model] = time.monotonic() + cooldown
    return cooldown


def _reset_circuit(model: str) -> None:
    with _circuit_lock:
        _circuit_open_until.pop(model, None)


def _adapt_config_for_model(
    model: str,
    config: types.GenerateContentConfig,
) -> types.GenerateContentConfig:
    """Clamp or strip `thinking_level` so failover across Gemini families never errors."""
    thinking_cfg = config.thinking_config
    if thinking_cfg is None or thinking_cfg.thinking_level is None:
        return config

    model_key = model.lower()
    if model_key.startswith("gemini-2.5-"):
        if thinking_cfg.thinking_budget is None and thinking_cfg.include_thoughts is None:
            return config.model_copy(update={"thinking_config": None})
        return config.model_copy(
            update={"thinking_config": thinking_cfg.model_copy(update={"thinking_level": None})}
        )

    raw_level = thinking_cfg.thinking_level
    level_val = (
        raw_level.value.lower()
        if isinstance(raw_level, types.ThinkingLevel)
        else str(raw_level).lower()
    )

    if "gemini-helium" in model_key:
        supported: tuple[str, ...] = ("minimal", "low", "medium", "high", "xhigh")
    elif "gemini-4-hydrogen" in model_key or "gemini-4-neon" in model_key:
        supported = ("low", "medium", "high", "xhigh")
    elif (
        "gemini-4-carbon" in model_key
        or "gemini-3.8-flash" in model_key
        or "gemini-3.1-pro" in model_key
    ):
        supported = ("low", "medium", "high")
    elif (
        "gemini-3.6-flash" in model_key
        or "gemini-3.5-flash-lite" in model_key
        or "gemini-3.1-flash-lite" in model_key
        or "gemini-3-flash-preview" in model_key
    ):
        supported = ("minimal", "low", "medium", "high")
    else:
        return config

    if level_val in supported:
        return config

    if level_val == "minimal" and "low" in supported:
        clamped = "low"
    elif level_val == "xhigh" and "high" in supported:
        clamped = "high"
    else:
        return config

    return config.model_copy(
        update={
            "thinking_config": thinking_cfg.model_copy(
                update={"thinking_level": types.ThinkingLevel(clamped.upper())}
            )
        }
    )


def _model_chain(
    primary: str | None = None,
    fallbacks: Sequence[str] | None = None,
    *,
    utility: bool = False,
) -> list[str]:
    settings = get_settings()
    first = (
        primary or (settings.gemini_utility_model if utility else settings.gemini_chat_model)
    ).strip()
    if fallbacks is not None:
        configured_fallbacks = list(fallbacks)
    else:
        raw_fallbacks = (
            settings.gemini_utility_fallback_models if utility else settings.gemini_fallback_models
        )
        configured_fallbacks = [m.strip() for m in raw_fallbacks.split(",") if m.strip()]
    ordered = list(dict.fromkeys([first, *configured_fallbacks]))
    healthy = [m for m in ordered if not _is_circuit_open(m)]
    unhealthy = [m for m in ordered if _is_circuit_open(m)]
    return healthy + unhealthy


@_online_retry
def _generate_once(
    model: str,
    contents: Any,
    config: types.GenerateContentConfig,
) -> types.GenerateContentResponse:
    return get_gemini_client().models.generate_content(
        model=model,
        contents=contents,
        config=config,
    )


def generate_with_fallback(
    *,
    contents: Any,
    config: types.GenerateContentConfig,
    primary_model: str | None = None,
    utility: bool = False,
) -> tuple[types.GenerateContentResponse, str]:
    """Call primary model with quota-aware circuit-breaker failover across fallback chain."""
    chain = _model_chain(primary_model, utility=utility)
    last_exc: Exception | None = None
    for idx, model in enumerate(chain):
        try:
            effective_config = _adapt_config_for_model(model, config)
            resp = _generate_once(model, contents, effective_config)
            _reset_circuit(model)
            return resp, model
        except Exception as exc:
            last_exc = exc
            if _should_trip_circuit(exc):
                cooldown = _trip_circuit(model, exc)
                logger.warning(
                    "Model '%s' unavailable (%s); tripping %ds circuit breaker",
                    model,
                    type(exc).__name__,
                    int(cooldown),
                )
            if idx + 1 < len(chain) and _is_retryable_gemini_error(exc):
                logger.warning(
                    "Failing over from '%s' -> '%s' (%s)",
                    model,
                    chain[idx + 1],
                    type(exc).__name__,
                )
                continue
            raise
    assert last_exc is not None
    raise last_exc


def stream_with_fallback(
    *,
    contents: Any,
    config: types.GenerateContentConfig,
    primary_model: str | None = None,
) -> Iterator[tuple[types.GenerateContentResponse, str]]:
    """Stream from primary model, retrying pre-token blips and failing over on 503/429/transport."""
    chain = _model_chain(primary_model, utility=False)
    for idx, model in enumerate(chain):
        emitted_any = False
        effective_config = _adapt_config_for_model(model, config)
        for attempt in range(2):
            try:
                stream = get_gemini_client().models.generate_content_stream(
                    model=model,
                    contents=contents,
                    config=effective_config,
                )
                for chunk in stream:
                    emitted_any = True
                    yield chunk, model
                _reset_circuit(model)
                return
            except Exception as exc:
                if not emitted_any and attempt == 0 and _is_transient_online_error(exc):
                    logger.warning(
                        "Transient pre-token stream error on '%s' (%s); retrying in 0.8s",
                        model,
                        type(exc).__name__,
                    )
                    time.sleep(0.8)
                    continue
                if _should_trip_circuit(exc):
                    cooldown = _trip_circuit(model, exc)
                    logger.warning(
                        "Stream model '%s' unavailable (%s); tripping %ds circuit breaker",
                        model,
                        type(exc).__name__,
                        int(cooldown),
                    )
                if not emitted_any and idx + 1 < len(chain) and _is_retryable_gemini_error(exc):
                    logger.warning(
                        "Streaming failover from '%s' -> '%s' (%s)",
                        model,
                        chain[idx + 1],
                        type(exc).__name__,
                    )
                    break
                raise


def l2_normalize(vector: Sequence[float]) -> list[float]:
    """Scale a vector to unit L2 norm (required when truncating MRL embeddings to 768 dims)."""
    norm = math.sqrt(sum(v * v for v in vector))
    if norm == 0.0:
        return [0.0 for _ in vector]
    return [float(v) / norm for v in vector]


def _is_embedding_v2(model: str) -> bool:
    return "embedding-2" in model.lower()


def _format_embedding_v2_text(text: str, task_type: EmbeddingTaskType) -> str:
    if task_type == "RETRIEVAL_QUERY":
        return f"task: search result | query: {text}"
    return f"title: none | text: {text}"


@gemini_retry
def _embed_batch(
    batch: list[str],
    *,
    model: str,
    task_type: EmbeddingTaskType,
    dimensions: int,
) -> list[list[float]]:
    if _is_embedding_v2(model):
        # Wrap each text in its own Content so gemini-embedding-2 emits one vector per item
        # instead of aggregating the entire batch into a single embedding.
        contents: Any = [
            types.Content(
                parts=[types.Part.from_text(text=_format_embedding_v2_text(item, task_type))]
            )
            for item in batch
        ]
        embed_config = types.EmbedContentConfig(output_dimensionality=dimensions)
    else:
        contents = batch
        embed_config = types.EmbedContentConfig(
            task_type=task_type,
            output_dimensionality=dimensions,
        )

    response = get_gemini_client().models.embed_content(
        model=model,
        contents=contents,
        config=embed_config,
    )
    if not response.embeddings:
        raise RuntimeError("Gemini embed_content returned no embeddings")

    vectors: list[list[float]] = []
    for item in response.embeddings:
        if item.values is None:
            raise RuntimeError("Gemini embedding item missing values")
        vectors.append(l2_normalize(item.values))
    if len(vectors) != len(batch):
        raise RuntimeError(
            f"Gemini embed_content returned {len(vectors)} vectors for {len(batch)} inputs"
        )
    return vectors


def embed_texts(
    texts: Sequence[str],
    *,
    task_type: EmbeddingTaskType,
) -> list[list[float]]:
    """Batch-embed texts via Gemini using L2-normalized Matryoshka vectors."""
    if not texts:
        return []

    settings = get_settings()
    all_vectors: list[list[float]] = []
    text_list = list(texts)
    for start in range(0, len(text_list), EMBED_BATCH_SIZE):
        batch = text_list[start : start + EMBED_BATCH_SIZE]
        all_vectors.extend(
            _embed_batch(
                batch,
                model=settings.gemini_embed_model,
                task_type=task_type,
                dimensions=settings.embedding_dimensions,
            )
        )
    return all_vectors
