# ADR-002: Hybrid Retrieval, Reciprocal Rank Fusion (RRF), and Stage-2 Reranking

- **Status:** Accepted
- **Date:** 2026-12-14

## Context
Dense vector search alone misses exact identifiers critical to DOST-SEI scholarship queries (`RA 10612`, `EO 128`, `Form E5`, `83%`, `5MB`, `CBPSME`, `NVSU`). Conversely, lexical search alone misses paraphrases (*"monthly allowance"* vs. *"stipend"*, *"grade requirement"* vs. *"General Weighted Average"*).

In v2, lexical BM25 was rebuilt in memory from disk on startup and merged with dense Chroma results via a hand-tuned `synthetic_distance` formula, followed by a local PyTorch CrossEncoder (`sentence-transformers`, >1.5 GB footprint) that cannot deploy cleanly to lean free-tier containers.

## Decision
1. **Two-Leg Database-Native Hybrid Search (PostgreSQL):**
   - **Dense leg:** `pgvector` HNSW cosine similarity over L2-normalized 768-dim `gemini-embedding-001` vectors (`task_type="RETRIEVAL_QUERY"`); `gemini-embedding-2` (task-prefixed asymmetric retrieval) is also supported via `GEMINI_EMBED_MODEL` override and `cli --reembed`.
   - **Sparse leg:** PostgreSQL native `tsvector` + GIN inverted index using a relaxed OR/phrase `tsquery` ranked via `ts_rank_cd(..., 32)` so natural-language questions do not suffer 0-hit strict-AND collapse.
   - **Push-Down Metadata & Temporal Filtering:** Both legs enforce `WHERE dv.is_current = true` by default (or explicit `academic_year` / `program` filters) inside SQL *before* ranking.
2. **Rank-Based Fusion (Reciprocal Rank Fusion, $k=60$):**
   - Combine dense and sparse candidate lists via $\text{RRF}(d) = \sum_r \frac{w_r}{k + \text{rank}_r(d)}$, avoiding fragile score-scale calibration between cosine similarity and `ts_rank_cd`.
   - Apply same-program Jaccard near-duplicate filtering so identical webpage + PDF brochure paragraphs do not consume multiple final context slots.
3. **Pluggable Stage-2 Reranker (`Reranker` Protocol):**
   - Support `gemini` (single-call structured JSON listwise relevance scoring on top-N RRF candidates, zero container RAM bloat) and `none` (`rrf_only` fast deterministic baseline / graceful degradation under API rate limits), with an extensible `Reranker` protocol for future ONNX/API rerankers.
   - Enforce a strict **minimum relevance score floor** (no silent `relevant or candidates` bypass) to feed the Phase 5 Abstention Gate.

## Consequences
- **Positive:** Zero in-memory index rebuilds, stateless serving plane, sub-100ms hybrid Postgres queries, exact handling of Philippine law/form codes alongside semantic paraphrases, and clean A/B benchmarking of dense-only vs. sparse-only vs. RRF vs. RRF+rerank in Phase 6.
- **Trade-offs:** Listwise Gemini reranking adds 1 lightweight LLM call (~300–500 ms) per complex QA query, mitigated by skipping retrieval/reranking on chitchat/out-of-scope queries in Phase 4 orchestration and falling back cleanly to RRF order on rate-limit errors.
