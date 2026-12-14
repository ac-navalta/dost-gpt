# DOST-GPT v3 — System Specification

## 1. Mission & Domain Scope
DOST-GPT is a production-grade Retrieval-Augmented Generation (RAG) assistant that answers questions strictly grounded in official **DOST-SEI (Department of Science and Technology — Science Education Institute)** scholarship documentation.

### In Scope
- Official DOST-SEI scholarship programs:
  - S&T Undergraduate Scholarships (`ugs`: RA 7687 & Merit)
  - Junior Level Science Scholarships (`jlss`: RA 7687, Merit, RA 10612)
  - BEST for IP (`best_ip`)
  - ASTHRDP (`asthrdp`), ERDT (`erdt`), CBPSME (`cbpsme`), STRAND (`strand`)
  - Foreign Graduate Scholarships (`fgs`)
  - General DOST-SEI policies, regional offices, forms, and announcements (`sei`, `scholarships_portal`)
- Historical scholarship versions retained for temporal queries (e.g., comparing past vs. current academic years), while defaulting to the **latest active version**.

### Non-Goals (Out of Scope)
- Scholarships outside DOST-SEI (e.g., CHED, SM Foundation, private NGOs).
- Scraping authenticated applicant portals, bypassing CAPTCHAs/bot walls, or storing applicant PII / exam result lists.
- Paid infrastructure — hard budget ceiling of **$0/month**.

---

## 2. Architecture Constraints & SLO Targets

| Dimension | Target / Constraint |
| :--- | :--- |
| **Monthly Infrastructure Cost** | **$0/month** (Vercel Hobby, Neon Free, HF Spaces Docker / Render Free, GitHub Actions, Gemini Free Tier) |
| **Corpus Freshness** | Automated monthly crawl + incremental diff/upsert via GitHub Actions cron |
| **Zero-Downtime Refresh** | Atomic PostgreSQL transaction swap (`is_current` SCD Type 2); users never see an empty/partial index |
| **Latency (Online Serving)** | Warm time-to-first-token (TTFT) <= 2.5s; full streaming SSE response |
| **Grounding & Safety** | 100% cited factual claims; deterministic abstention when retrieval confidence falls below threshold |
| **Evaluation Gates** | Automated retrieval metrics (`Recall@k`, `MRR`, `NDCG`) + LLM-as-a-Judge faithfulness & refusal checks before shipping major changes |

---

## 3. Three-Plane System Boundary
1. **Offline Data Plane (`backend/src/dostgpt/ingestion/`)** — Monthly crawl -> parse -> SHA-256 doc/chunk diff -> batch embed -> transactional Postgres upsert.
2. **Online Serving Plane (`backend/src/dostgpt/{orchestration,retrieval,guardrails,generation,api}/`)** — Stateless FastAPI service + Next.js Vercel frontend.
3. **Evaluation & LLMOps Plane (`backend/evals/`)** — Golden dataset, decoupled retrieval & generation benchmarks, and structured trace logs.
