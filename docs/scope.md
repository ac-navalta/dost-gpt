# DOST-GPT — Scope

## Goal
Answer questions about all DOST-SEI scholarship programs (Undergraduate, JLSS, BEST for IP, ASTHRDP, CBPSME, ERDT, STRAND, Foreign Graduate Scholarships, and general DOST-SEI policies), grounded strictly in official retrieved documents.

## Architecture (v2 — Gemini 3.8 + Hybrid RAG + FastAPI Streaming UI)
- **Knowledge Base Pipeline:** Three-stage semi-annual refresh (`python scripts/refresh.py`):
  1. `scripts/crawl.py` — Polite Playwright + `httpx` crawler fetching official DOST-SEI pages and PDF brochures into `data/raw/` (gitignored).
  2. `scripts/extract.py` — HTML and PDF normalizer producing clean, section-structured Markdown files with YAML front-matter under `data/knowledge_base/<program>/` (committed to git for diff review).
  3. `scripts/build_index.py` — Markdown header- and subheading-aware chunking with contextual embedding prefixes (`Program` + `Title` + `Section`) indexed into Chroma (`cosine` distance) via `gemini-embedding-001`.
- **Hybrid Retrieval & Reranking:** Multi-turn query contextualization + hybrid dense Chroma cosine vector search and in-memory BM25 lexical search (`top_k_candidates=25`, `max_cosine_distance=0.45`) with orphan/sibling section stitching, followed by program-aware CPU CrossEncoder reranking and near-duplicate deduplication (`ms-marco-MiniLM-L-6-v2`, `top_k_final=6`).
- **Generation:** Gemini API (`google-genai`, `gemini-3.8-flash` configured via `.env`, `max_new_tokens=5096`) with streaming SSE output, exponential backoff retry, and structured source-citing system prompt.
- **UI:** FastAPI + Uvicorn web interface (`python main.py`) featuring real-time SSE token streaming, program scope filtering, interactive grounded source citations, multi-session chat history, and Markdown export.

## Out of Scope
- Scholarships from agencies other than DOST-SEI
- Bypassing bot challenges or scraping applicant portals / PII exam result lists
