"""Strongly-typed application settings loaded from environment variables / .env."""

from functools import lru_cache
from pathlib import Path
from typing import Literal

from pydantic import Field
from pydantic_settings import BaseSettings, SettingsConfigDict

ThinkingLevelName = Literal["minimal", "low", "medium", "high", "xhigh"]

# Repo root is four levels above backend/src/dostgpt/core/config.py
_REPO_ROOT = Path(__file__).resolve().parents[4]
_ENV_FILE = _REPO_ROOT / ".env"


class Settings(BaseSettings):
    """Central configuration validated at startup.

    API secrets default to empty string so offline tooling, unit tests, and
    database migrations can run in CI without requiring live LLM credentials.
    Components that call Gemini explicitly validate `google_api_key` before use.
    """

    model_config = SettingsConfigDict(
        env_file=str(_ENV_FILE) if _ENV_FILE.exists() else None,
        env_file_encoding="utf-8",
        extra="ignore",
    )

    # --- Gemini API (Free-Tier Quota-Aware Multi-Model Routing) ---
    google_api_key: str = ""
    # Primary chat model (Gemini Helium supports minimal..xhigh thinking on Free Tier;
    # chat failover chain routes to Hydrogen / 3.8 Flash / Flash-Lite on 429/503 spikes).
    gemini_chat_model: str = "gemini-helium"
    gemini_chat_thinking_level: ThinkingLevelName = "medium"
    gemini_utility_model: str = "gemini-3.5-flash-lite"
    gemini_fallback_models: str = (
        "gemini-4-hydrogen,gemini-3.8-flash,gemini-3.5-flash-lite,gemini-3.1-flash-lite"
    )
    gemini_utility_fallback_models: str = "gemini-3.1-flash-lite,gemini-3.8-flash,gemini-helium"
    # Default to gemini-embedding-001 (Free Tier compatible, supported through May 14, 2028).
    # gemini-embedding-2 is supported via GEMINI_EMBED_MODEL override + `--reembed`, subject to
    # eligible billing/region access.
    gemini_embed_model: str = "gemini-embedding-001"
    embedding_dimensions: int = Field(default=768, ge=128, le=3072)
    # Bind outbound HTTP sockets to 0.0.0.0 (IPv4) to prevent Windows dual-stack WinError 10051
    gemini_force_ipv4: bool = True

    # --- Database ---
    database_url: str = "postgresql+psycopg://dostgpt:dostgpt@localhost:5432/dostgpt"

    # --- Retrieval & Guardrails ---
    reranker_backend: str = "gemini"  # "gemini" | "none"
    retrieval_dense_k: int = 25
    retrieval_sparse_k: int = 25
    retrieval_rrf_k: int = 60
    retrieval_top_n: int = 6
    abstention_threshold: float = Field(default=0.45, ge=0.0, le=1.0)

    # --- In-Session Conversation Memory ---
    history_max_messages: int = Field(default=8, ge=0, le=20)
    history_max_chars: int = Field(default=8_000, ge=500, le=32_000)
    planner_history_messages: int = Field(default=6, ge=0, le=12)

    # --- App / Runtime ---
    app_env: str = "development"
    log_level: str = "INFO"
    cors_origins: str = "http://localhost:3000"


@lru_cache(maxsize=1)
def get_settings() -> Settings:
    """Return cached singleton Settings instance."""
    return Settings()
