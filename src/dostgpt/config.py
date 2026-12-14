from pathlib import Path

from dotenv import load_dotenv
from pydantic import AliasChoices, Field
from pydantic_settings import BaseSettings, SettingsConfigDict

_PROJECT_ROOT = Path(__file__).resolve().parents[2]
_ENV_FILE = _PROJECT_ROOT / ".env"

# Load .env explicitly so its values are always active even if launched from a subdirectory.
if _ENV_FILE.exists():
    load_dotenv(_ENV_FILE, override=True)


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=str(_ENV_FILE) if _ENV_FILE.exists() else ".env",
        env_file_encoding="utf-8",
        extra="ignore",
    )

    # --- Gemini ---
    google_api_key: str
    gemini_llm_model: str = "gemini-3.8-flash"
    gemini_embed_model: str = "gemini-embedding-001"
    max_new_tokens: int = 5096
    temperature: float = 0.2

    # --- Knowledge base / vector store ---
    knowledge_base_path: str = "data/knowledge_base"
    chroma_path: str = "data/vectorstore"
    collection_name: str = "dostgpt"

    # --- Retrieval ---
    top_k_candidates: int = 25
    top_k_final: int = 6
    # Cosine distance (0 = identical, 1 = unrelated). Candidates farther than
    # this are dropped before reranking. Replaces the old L2-based MAX_DISTANCE.
    max_cosine_distance: float = Field(
        default=0.45,
        validation_alias=AliasChoices("max_cosine_distance", "MAX_COSINE_DISTANCE", "MAX_DISTANCE"),
    )
    reranker_model: str = "cross-encoder/ms-marco-MiniLM-L-6-v2"

    # --- Conversation ---
    max_memory_turns: int = 5

    # --- Server / UI ---
    host: str = "127.0.0.1"
    port: int = 7860


settings = Settings()
