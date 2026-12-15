# Multi-stage lean production Dockerfile for DOST-GPT v3 FastAPI backend
# Portable across Hugging Face Spaces (Docker SDK, port 7860) and Render (PORT env var).

# --- Stage 1: Dependency Builder ---
FROM ghcr.io/astral-sh/uv:python3.13-bookworm-slim AS builder

ENV UV_COMPILE_BYTECODE=1 \
    UV_LINK_MODE=copy

WORKDIR /app

# Install runtime dependencies ONLY (excludes --dev and heavy --extra ingestion / Chromium!)
COPY pyproject.toml uv.lock README.md ./
RUN uv sync --locked --no-dev --no-install-project

COPY src ./src
COPY alembic.ini ./
COPY migrations ./migrations
RUN uv sync --locked --no-dev

# --- Stage 2: Minimal Non-Root Runtime ---
FROM python:3.13-slim-bookworm AS runtime

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PATH="/app/.venv/bin:$PATH" \
    PORT=7860

RUN useradd --create-home --uid 1000 appuser
WORKDIR /app

COPY --from=builder --chown=appuser:appuser /app /app
USER appuser

EXPOSE 7860

# Run any pending migrations safely on boot, then serve FastAPI via Uvicorn
CMD ["sh", "-c", "uvicorn dostgpt.api.app:app --host 0.0.0.0 --port ${PORT:-7860}"]
