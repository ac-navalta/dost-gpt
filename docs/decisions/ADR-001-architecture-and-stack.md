# ADR-001: Core System Architecture & $0/Month Production Stack

- **Status:** Accepted
- **Date:** 2026-12-14

## Context
DOST-GPT v2 ran as a local prototype using on-disk ChromaDB, an in-memory BM25 index rebuilt at startup, a local PyTorch `CrossEncoder`, and a localhost FastAPI server. While functional locally, v2 lacked:
- Temporal versioning for monthly updates without overwriting historical cycles.
- Incremental hashing to protect Gemini free-tier embedding quotas.
- Serverless/cloud-deployable compute boundaries under a strict **$0/month** budget.

## Decision
We adopt **Topology A (Decoupled Monorepo)** powered by:
1. **Database:** **PostgreSQL 16** with **`pgvector`** (HNSW dense search) and native **`tsvector` + GIN** (sparse full-text search), hosted locally via **Docker Compose** and in production on **Neon Free** (auto-scale-to-zero, no credit card, auto-wake on query).
2. **Temporal Model:** **SCD Type 2** (`documents` -> `document_versions` with `valid_from`, `valid_to`, `is_current`, `academic_year`, `content_hash` -> `chunks`) for atomic swaps and historical retention.
3. **Backend API & Offline Pipeline:** **Python 3.13 + FastAPI + SQLAlchemy + Alembic**, managed with **`uv`** (`uv.lock`), containerized via `Dockerfile` for **Hugging Face Spaces (Docker)** or **Render Free**.
4. **Frontend:** **Next.js (TypeScript)** deployed on **Vercel Hobby**.
5. **Automation & CI/CD:** **GitHub Actions** for PR checks (`ruff`, `mypy`, `pytest`) and scheduled monthly corpus ingestion.

## Alternatives Considered
- **ChromaDB / Local Vector Store:** Rejected because it requires persistent local disk, lacks native ACID relational joins for SCD Type 2 versioning, and separates metadata from full-text search.
- **All-in-Vercel Python Serverless:** Rejected due to 250 MB serverless bundle limits, cold-start/timeout constraints, and inability to optionally host lightweight ONNX rerankers.
- **Google Cloud Run:** Strong platform, but requires linking a billing card, conflicting with our strict zero-billing-risk constraint.
- **Separate Collections Per Year:** Rejected due to evergreen document duplication, cross-year query fan-out complexity, and mid-year revision friction.

## Consequences
- **Positive:** One unified ACID database handles relational metadata, temporal versioning, vector search, and full-text search; Python powers ingestion, retrieval, API, and evals with zero split-brain logic; portable Docker backend avoids vendor lock-in.
- **Trade-offs:** Free-tier backend containers and serverless Postgres can experience occasional cold starts (mitigated via lightweight `/health` warmup and UI loading states), and Gemini free-tier RPM/RPD limits require intent routing, content hashing, and retry/backoff engineering.
