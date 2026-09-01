from pydantic_settings import BaseSettings


class Settings(BaseSettings):
    google_api_key: str
    gemini_llm_model: str = "gemini-2.5-flash-lite"
    gemini_embed_model: str = "gemini-embedding-001"
    chroma_path: str = "data/vectorstore"
    top_k_candidates: int = 15
    top_k_final: int = 4
    max_distance: float = 0.35
    max_new_tokens: int = 512
    max_memory_turns: int = 3
    reranker_model: str = "cross-encoder/ms-marco-MiniLM-L-6-v2"

    class Config:
        env_file = ".env"

settings = Settings()