# DOST-GPT v3 — $0/Month Production Deployment Runbook

Follow these 4 steps to ship DOST-GPT v3 live at **$0/month (no billing card required)**:

---

## Step 1 — Managed PostgreSQL (`pgvector`) on Neon Free

1. Create a free account at [neon.tech](https://neon.tech) and create a project (`dost-gpt`, PostgreSQL 16).
2. Copy the **Pooled Connection String** (replace `postgresql://` with `postgresql+psycopg://` for SQLAlchemy psycopg3):
   ```text
   postgresql+psycopg://<user>:<password>@<ep-host>.neon.tech/neondb?sslmode=require
   ```
3. Run Alembic migrations against Neon once from your terminal:
   ```powershell
   $env:DATABASE_URL="postgresql+psycopg://...neon.tech/neondb?sslmode=require"
   uv --directory backend run alembic upgrade head
   ```
4. Seed the live DOST-SEI corpus into Neon (either locally once or by triggering **Step 4** manually!):
   ```powershell
   uv --directory backend run python -m dostgpt.ingestion.cli
   ```

---

## Step 2 — Containerized FastAPI Backend on Render Free (Docker)

*(Hugging Face Spaces moved Docker SDK behind a paywall; Render Free supports our lean multi-stage `backend/Dockerfile` at $0/month within 512 MB RAM and auto-injects `PORT`.)*

1. Make sure all v3 changes are pushed and merged to `main` on `ac-navalta/dost-gpt`.
2. Create a **New Web Service** at [render.com](https://render.com) connected to `ac-navalta/dost-gpt`.
3. Configure:
   - **Branch:** `main`
   - **Root Directory:** `backend`
   - **Language / Runtime:** `Docker` (auto-detects `backend/Dockerfile`)
   - **Instance Type:** `Free`
   - **Health Check Path:** `/api/v1/health`
4. Add **Environment Variables**:
   - `DATABASE_URL` = your Neon `postgresql+psycopg://...` URL
   - `GOOGLE_API_KEY` = your Google AI Studio Gemini API key
   - `GEMINI_CHAT_MODEL` = `gemini-helium`
   - `GEMINI_CHAT_THINKING_LEVEL` = `medium` *(default; users can adjust per session in the UI slider)*
   - `GEMINI_EMBED_MODEL` = `gemini-embedding-001` *(default; Free Tier compatible and supported through May 14, 2028. To opt into `gemini-embedding-2` on an eligible billing account/region, set `GEMINI_EMBED_MODEL=gemini-embedding-2` and run `uv --directory backend run python -m dostgpt.ingestion.cli --reembed` with Neon's `DATABASE_URL` once to re-embed stored chunks and rebuild the HNSW index)*
   - `CORS_ORIGINS` = `https://<your-app>.vercel.app` *(set to `http://localhost:3000` initially, then update after Step 3)*
5. Verify live health at `https://<your-service>.onrender.com/api/v1/health`.

*(Note: Render Free spins down after 15 minutes of inactivity and wakes in ~30–50s on the first visit; the Next.js frontend automatically pings `/api/v1/health` with retries and displays a `"Waking backend..."` pill.)*

---

## Step 3 — Next.js Web App on Vercel Hobby

1. Go to [vercel.com/new](https://vercel.com/new) and import `ac-navalta/dost-gpt`.
2. Set **Root Directory** = `frontend` (Vercel auto-detects Next.js!).
3. Add **Environment Variable**:
   - `NEXT_PUBLIC_API_URL` = `https://<your-backend-url>` *(no trailing slash)*
4. Click **Deploy**!
5. Copy your new `https://<your-app>.vercel.app` URL and set it as `CORS_ORIGINS` on your backend from Step 2.

---

## Step 4 — Enable Automated Monthly Corpus Refreshes (GitHub Actions)

1. In your GitHub repository → **Settings → Secrets and variables → Actions**, add:
   - `DATABASE_URL` (your Neon `postgresql+psycopg://...` URL)
   - `GOOGLE_API_KEY` (your Google AI Studio Gemini API key)
2. Go to **Actions → Monthly Corpus Refresh → Run workflow** to trigger your first cloud refresh manually.
3. From then on, GitHub Actions automatically crawls all 10 official DOST-SEI sites on the **1st of every month at 02:00 UTC**, skips unchanged documents via SHA-256 hashing, reuses unchanged chunk embeddings, and atomically publishes new SCD Type 2 versions to Neon with zero downtime!
