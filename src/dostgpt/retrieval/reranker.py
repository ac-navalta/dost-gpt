from sentence_transformers import CrossEncoder

from dostgpt.config import settings

_model = CrossEncoder(settings.reranker_model, device="cpu")

def rerank(question: str, candidates: list[dict], top_n: int) -> list[dict]:
    pairs = [(question, c["text"]) for c in candidates]
    scores = _model.predict(pairs)
    ranked = sorted(zip(candidates, scores), key=lambda x: x[1], reverse=True)
    return [c for c, _ in ranked[:top_n]]