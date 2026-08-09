# DOST-GPT — Scope

## Goal
Answer questions about DOST-SEI scholarship programs, grounded only in
official retrieved documents. Runs fully local on RTX 2050 (4GB VRAM).

## v1 Definition of Done
Given a question about undergrad eligibility, benefits, or the
application process, the system returns a correct answer sourced from
data/knowledge_base, in under 10 seconds, with no VRAM overflow.

## Hard Constraints
- 4GB VRAM — LLM and reranker must never load onto GPU simultaneously
  beyond that budget. Reranker is pinned to CPU deliberately.
- Windows + PyCharm + PowerShell.
- No internet dependency at inference time (Ollama serves locally).

## Out of scope for v1
- Scholarships from agencies other than DOST-SEI
- Multi-language support
- Any UI beyond a local Gradio app