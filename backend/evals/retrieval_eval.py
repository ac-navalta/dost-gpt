"""Decoupled Retrieval Evaluation Harness (Dense vs Sparse vs Hybrid RRF ablation).

Run locally against Docker Postgres:
    uv --directory backend run python -m evals.retrieval_eval
"""

from __future__ import annotations

import json
import sys
from pathlib import Path
from typing import Any

from dostgpt.db.session import get_session
from dostgpt.retrieval.fusion import reciprocal_rank_fusion
from dostgpt.retrieval.schemas import RetrievalFilter, RetrievedChunk
from dostgpt.retrieval.search import default_query_embedder, search_dense, search_sparse
from evals.metrics import hit_at_k, ndcg_at_k, reciprocal_rank

DATASET_PATH = Path(__file__).resolve().parent / "golden_dataset.json"
REPORT_DIR = Path(__file__).resolve().parent / "reports"


def _is_relevant(chunk: RetrievedChunk, case: dict[str, Any]) -> int:
    expected_prog = case.get("expected_program")
    if expected_prog and chunk.program not in (expected_prog, "scholarships_portal"):
        return 0
    keywords: list[str] = case.get("expected_keywords") or []
    if not keywords:
        return 0
    haystack = chunk.contextual_text.lower()
    return 1 if any(kw.lower() in haystack for kw in keywords) else 0


def evaluate_retrieval(dataset_path: Path = DATASET_PATH) -> dict[str, dict[str, float]]:
    """Run controlled Dense vs Sparse vs Hybrid RRF retrieval ablations."""
    cases: list[dict[str, Any]] = json.loads(dataset_path.read_text(encoding="utf-8"))
    qa_cases = [
        c
        for c in cases
        if not c.get("expect_refusal") and c.get("expected_keywords") and not c.get("history")
    ]

    modes: dict[str, list[dict[str, float]]] = {
        "dense_only": [],
        "sparse_only": [],
        "hybrid_rrf": [],
    }

    with get_session() as session:
        for case in qa_cases:
            q = str(case["question"])
            filters = RetrievalFilter()  # Evaluate unfiltered global search (hardest test!)

            dense_hits = search_dense(
                session, q, k=15, filters=filters, embed_query_fn=default_query_embedder
            )
            sparse_hits = search_sparse(session, q, k=15, filters=filters)
            hybrid_hits = reciprocal_rank_fusion(
                dense_hits, sparse_hits, k=60, dense_weight=1.0, sparse_weight=0.35, top_n=15
            )

            for name, ranked in (
                ("dense_only", dense_hits),
                ("sparse_only", sparse_hits),
                ("hybrid_rrf", hybrid_hits),
            ):
                rels = [_is_relevant(c, case) for c in ranked]
                modes[name].append(
                    {
                        "hit@1": hit_at_k(rels, 1),
                        "hit@3": hit_at_k(rels, 3),
                        "hit@6": hit_at_k(rels, 6),
                        "mrr": reciprocal_rank(rels),
                        "ndcg@6": ndcg_at_k(rels, 6),
                    }
                )

    summary: dict[str, dict[str, float]] = {}
    for name, rows in modes.items():
        n = max(len(rows), 1)
        summary[name] = {
            metric: round(sum(r[metric] for r in rows) / n, 4)
            for metric in ("hit@1", "hit@3", "hit@6", "mrr", "ndcg@6")
        }
        summary[name]["num_cases"] = float(len(rows))
    return summary


def main() -> int:
    summary = evaluate_retrieval()
    REPORT_DIR.mkdir(parents=True, exist_ok=True)
    out_file = REPORT_DIR / "retrieval_ablation.json"
    out_file.write_text(json.dumps(summary, indent=2), encoding="utf-8")

    print("\n=== DOST-GPT v3 Retrieval Ablation (Unfiltered Global Search) ===")
    print(f"{'Mode':<14} {'Hit@1':>8} {'Hit@3':>8} {'Hit@6':>8} {'MRR':>8} {'NDCG@6':>8}")
    print("-" * 60)
    for mode, m in summary.items():
        print(
            f"{mode:<14} {m['hit@1']:>8.3f} {m['hit@3']:>8.3f} "
            f"{m['hit@6']:>8.3f} {m['mrr']:>8.3f} {m['ndcg@6']:>8.3f}"
        )
    print(f"\nSaved report -> {out_file}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
