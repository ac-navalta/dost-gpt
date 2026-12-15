# ADR-003: Streaming API Contract, Lean Multi-Stage Container & Vercel Deployment

- **Status:** Accepted
- **Date:** 2026-12-14

## Context
We need to ship DOST-GPT v3 as a tangible web application on **Vercel Hobby ($0/mo)** while keeping all RAG, SQL, and evaluation logic in Python, protecting Gemini free-tier quotas, and supporting real-time token streaming with interactive source verification.

## Decision
1. **Strict API Contract (`backend/src/dostgpt/api/`):**
   - Versioned REST + SSE routes under `/api/v1/`:
     - `POST /api/v1/chat/stream` — Server-Sent Events (`event: meta` -> `event: token` -> `event: done`) so source cards render immediately before generation finishes and tokens stream smoothly.
     - `POST /api/v1/chat` — Synchronous JSON endpoint for automated evals and integrations.
     - `POST /api/v1/feedback` — Records thumbs-up/down into `chat_traces` for the LLMOps flywheel.
     - `GET /api/v1/health`, `/api/v1/programs`, `/api/v1/corpus/status` — Warmup, UI filter hydration, and live freshness indicator.
   - Sliding-window per-IP rate limiting (20 req/min) to prevent accidental abuse of free-tier Gemini keys.
2. **Multi-Stage Lean Container (`backend/Dockerfile`):**
   - Stage 1 builds `.venv` with `uv sync --locked --no-dev` (excluding Chromium/Playwright and test deps).
   - Stage 2 copies only `.venv`, `src/`, and `migrations/` into `python:3.13-slim-bookworm` running as non-root `appuser` (UID 1000, ~100 MB runtime memory — well inside **Render Free's 512 MB RAM** limit and honoring Render's injected `PORT`).
3. **Vercel Frontend (`frontend/`):**
   - Next.js App Router + TypeScript + Tailwind CSS consuming `NEXT_PUBLIC_API_URL` directly via `fetch` ReadableStream SSE parsing (zero heavy third-party chat SDK lock-in).
   - Automatic `/api/v1/health` warmup ping with cold-start retries on mount, displaying a `"Waking backend..."` pill during Render Free 15-minute idle wake-ups.

## Consequences
- **Positive:** Sub-200 MB backend container, clean separation between Vercel edge UI and stateless Python API, instant verifiable `[1]` citation inspection, and full portability across any Docker host.
- **Trade-offs:** Cross-origin requests require explicit `CORS_ORIGINS` configuration on the backend matching the Vercel production/preview URL.
