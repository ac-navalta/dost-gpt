"""Shared Gemini client and retry policy.

Both embedding and generation hit the same API key and the same per-minute
quotas, so they share one client and one backoff rule instead of each
module building its own.
"""

import logging
import re

from google import genai
from tenacity import RetryCallState, retry, retry_if_exception, stop_after_attempt

from dostgpt.config import settings

logger = logging.getLogger(__name__)

client = genai.Client(api_key=settings.google_api_key)


def _is_retryable(exc: BaseException) -> bool:
    """Rate limits (429) and transient server errors (5xx) are worth retrying."""
    msg = str(exc)
    return any(s in msg for s in ("RESOURCE_EXHAUSTED", "429", "UNAVAILABLE", "503", "500"))


def _wait_seconds(retry_state: RetryCallState) -> float:
    """Honor Gemini's retryDelay hint on 429s, or fall back to exponential backoff."""
    exc = retry_state.outcome.exception() if retry_state.outcome else None
    msg = str(exc or "")
    match = re.search(r"retry(?:Delay['\"]?:\s*['\"]|\s+in\s+)(\d+(?:\.\d+)?)s", msg, re.IGNORECASE)
    if match:
        delay = float(match.group(1)) + 2.0
    elif "429" in msg or "RESOURCE_EXHAUSTED" in msg:
        delay = 62.0
    else:
        delay = min(60.0, 5.0 * (2 ** (retry_state.attempt_number - 1)))
    logger.info("Gemini quota/transient error (attempt %d); waiting %.0fs before retry", retry_state.attempt_number, delay)
    return delay


gemini_retry = retry(
    retry=retry_if_exception(_is_retryable),
    wait=_wait_seconds,
    stop=stop_after_attempt(8),
    reraise=True,
)
