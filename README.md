# DOST-GPT v3 — Production Hybrid RAG for DOST-SEI Scholarships

An end-to-end, **$0/month production-grade RAG system** answering questions strictly grounded in official **DOST-SEI (Department of Science and Technology — Science Education Institute)** scholarship documentation.

## Architecture Overview (Three-Plane Design)

1. **Offline Data Plane (`backend/src/dostgpt/ingestion/` + GitHub Actions Monthly Cron)**
   - Polite `robots.txt`-respecting Playwright + `httpx` crawler covering all 10 official DOST-SEI scholarship portals and informational brochures (excluding blank fill-in forms & PII examinee lists).
   - Structure-aware, table-safe **Contextual Retrieval** chunker (`Program + Document + Cycle + Section`).
   - **Two-level SHA-256 content-addressed hashing** (document-level skip + chunk-level embedding reuse) with L2-normalized 768-dim Matryoshka (`gemini-embedding-001`) embeddings.
   - **SCD Type 2 temporal versioning** in PostgreSQL (`is_current` partial unique index, `valid_from`/`valid_to`, `academic_year`) enabling atomic zero-downtime swaps while preserving historical cycles.
2. **Online Serving Plane (`backend/src/dostgpt/{guardrails,orchestration,retrieval,generation,api}/` + `frontend/`)**
   - **Defense-in-Depth Guardrails:** Input length, prompt-injection/XML-delimiter defense, PII redaction before tracing, deterministic retrieval abstention gate, and post-generation `[N]` citation integrity verification.
   - **Tiered Query Orchestrator:** Zero-cost fast-path for greetings and single-turn lookups; structured Gemini planner for multi-turn query rewriting, multi-program comparison decomposition, and out-of-scope routing.
   - **Database-Native Hybrid Retrieval:** PostgreSQL `pgvector` HNSW cosine search + `tsvector` GIN cover-density FTS fused via **Reciprocal Rank Fusion ($k=60$)** with push-down SQL temporal/program filtering and Stage-2 listwise reranking.
   - **FastAPI SSE API + Next.js (Vercel) Frontend:** Real-time token streaming (`meta` -> `token` -> `done`), interactive clickable `[1]` citation inspector drawer, program scope filters, and thumbs-up/down LLMOps feedback loop.
3. **Evaluation & LLMOps Plane (`backend/evals/` + `chat_traces`)**
   - Decoupled Retrieval Ablation Harness (`Hit@1/3/6`, `MRR`, `NDCG@6` across Dense-Only vs. Sparse-Only vs. Hybrid RRF).
   - End-to-End Generation & Safety Harness (Refusal Accuracy, Citation Integrity, and LLM-as-a-Judge Faithfulness/Accuracy).
   - PII-redacted `chat_traces` telemetry table tracking stage latencies, token counts, prompt versions, and user feedback.

## Local Quickstart

```powershell
# 1. Start local PostgreSQL 16 + pgvector
docker compose up -d

# 2. Apply Alembic migrations
uv --directory backend run alembic upgrade head

# 3. Crawl & incrementally ingest DOST-SEI corpus (add --sites ugs for quick test)
uv --directory backend sync --extra ingestion --dev
uv --directory backend run python -m dostgpt.ingestion.cli

# 4. Run FastAPI backend (http://localhost:7860)
uv --directory backend run uvicorn dostgpt.api.app:app --reload --port 7860

# 5. Run Next.js frontend (http://localhost:3000)
Push-Location frontend; npm install; npm run dev; Pop-Location
```

## Quality Gates & Evaluations

```powershell
# Backend lint, formatting, strict typing, and unit/DB integration tests
uv --directory backend run ruff check .
uv --directory backend run ruff format --check .
uv --directory backend run mypy src tests evals
uv --directory backend run pytest

# Offline Retrieval Ablation (Dense vs Sparse vs Hybrid RRF)
uv --directory backend run python -m evals.retrieval_eval

# End-to-End Generation & Guardrail Eval (LLM-as-a-Judge)
uv --directory backend run python -m evals.generation_eval
```

## Documentation
- [System Specification](docs/spec.md)
- [ADR-001: Core System Architecture & $0/Month Stack](docs/decisions/ADR-001-architecture-and-stack.md)
- [ADR-002: Hybrid Retrieval, RRF & Stage-2 Reranking](docs/decisions/ADR-002-hybrid-retrieval-and-reranking.md)
- [ADR-003: Streaming API Contract, Lean Container & Vercel Deployment](docs/decisions/ADR-003-deployment-and-streaming-api.md)
