import json
import logging
import os
import signal
import threading
import webbrowser
from pathlib import Path

import uvicorn
from fastapi import FastAPI
from fastapi.responses import FileResponse, JSONResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from dostgpt.config import settings
from dostgpt.pipeline import ask_detailed, stream_ask

logger = logging.getLogger(__name__)

STATIC_DIR = Path(__file__).resolve().parent / "static"

PROGRAM_CATALOG = [
    {
        "key": "",
        "short": "All Programs",
        "name": "All DOST-SEI Programs (Auto-Detect)",
        "category": "All",
        "examples": [
            "What scholarship programs does DOST-SEI offer for undergraduate and graduate students?",
            "Who can apply for the 2027 S&T Undergraduate Scholarship and what are the privileges?",
            "What are the eligibility requirements and benefits of the JLSS scholarship?",
            "Compare the monthly stipend and research grants for MS and PhD scholars under ASTHRDP and ERDT.",
            "What documents are required for CBPSME and how does the DepEd endorsement work?",
            "What are the Foreign Graduate Scholarship programs (USask, UAlberta, France Excellence) and their eligibility criteria?",
        ],
    },
    {
        "key": "ugs",
        "short": "Undergraduate (UGS)",
        "name": "DOST-SEI S&T Undergraduate Scholarships",
        "category": "Undergraduate",
        "examples": [
            "What is the complete schedule for the 2027 Undergraduate Scholarship application and exam?",
            "What are all the financial privileges and allowances for S&T Undergraduate scholars?",
            "What are Forms C to J in the Undergraduate application and how should files be uploaded?",
            "What proof of income is required for each class of worker in the Undergraduate scholarship?",
        ],
    },
    {
        "key": "jlss",
        "short": "Junior Level (JLSS)",
        "name": "DOST-SEI Junior Level Science Scholarships (JLSS)",
        "category": "Undergraduate",
        "examples": [
            "What are the eligibility criteria and minimum GWA required for JLSS applicants?",
            "What is the difference between Merit, RA 7687, and RA 10612 under JLSS?",
            "What are the scholarship privileges and allowances for JLSS qualifiers?",
            "What documents and application steps are required for JLSS?",
        ],
    },
    {
        "key": "best_ip",
        "short": "BEST for IP",
        "name": "BEST for IP Scholarship Program",
        "category": "Undergraduate",
        "examples": [
            "What is the BEST for IP Scholarship Program and which partner university hosts it?",
            "Who is eligible to apply for the BEST for IP scholarship and what is the income threshold?",
            "What priority S&T programs are offered at NVSU Bayombong and Bambang campuses?",
            "What documents must be submitted by BEST for IP applicants vs. provided by NVSU?",
        ],
    },
    {
        "key": "asthrdp",
        "short": "ASTHRDP (MS/PhD)",
        "name": "Accelerated Science and Technology Human Resource Development Program (ASTHRDP)",
        "category": "Graduate",
        "examples": [
            "What are the full scholarship privileges and grants for MS and PhD scholars under ASTHRDP?",
            "Who is eligible for ASTHRDP and what are the documentary requirements?",
            "Which consortium universities are part of ASTHRDP and what priority programs do they offer?",
            "How does the ASTHRDP Sandwich Program and Career Incentive Program (CIP) work?",
        ],
    },
    {
        "key": "erdt",
        "short": "ERDT (Engineering)",
        "name": "Engineering Research and Development for Technology (ERDT)",
        "category": "Graduate",
        "examples": [
            "What are the entitlements and benefits for Master's and Doctoral scholars under ERDT?",
            "Which eight member universities belong to the ERDT consortium and what programs do they offer?",
            "What are the eligibility criteria, application requirements, and terms of the ERDT scholarship?",
            "How does the ERDT Research Enrichment (Sandwich) Program work?",
        ],
    },
    {
        "key": "cbpsme",
        "short": "CBPSME (Education)",
        "name": "Capacity Building Program in Science and Mathematics Education (CBPSME)",
        "category": "Graduate",
        "examples": [
            "Who can apply for CBPSME and what are the special requirements for DepEd teachers?",
            "What are the scholarship privileges for Master's and Doctoral scholars under CBPSME?",
            "Which universities are part of NCGSME for CBPSME and where should requirements be submitted?",
            "What is the CBPSME Part-Time scholarship for science and mathematics teachers?",
        ],
    },
    {
        "key": "strand",
        "short": "STRAND (Regional)",
        "name": "Science and Technology Regional Alliance of Universities for National Development (STRAND)",
        "category": "Graduate",
        "examples": [
            "What is the difference between STRAND 1, STRAND 2, and STRAND-N?",
            "What are the eligibility criteria, requirements, and privileges under STRAND?",
            "Which universities participate in STRAND and who are their project leaders?",
        ],
    },
    {
        "key": "fgs",
        "short": "Foreign Graduate (FGS)",
        "name": "DOST-SEI Foreign Graduate Scholarships",
        "category": "Graduate",
        "examples": [
            "What priority fields of study and privileges are covered under DOST-SEI Foreign Graduate Scholarships?",
            "How do the USask, UAlberta, and France Excellence DOST scholarship programs compare?",
            "What are the eligibility criteria, age limit, and selection procedures for Foreign Graduate Scholarships?",
        ],
    },
    {
        "key": "sei",
        "short": "DOST-SEI Institute",
        "name": "DOST Science Education Institute (SEI)",
        "category": "Institute",
        "examples": [
            "What law created the Science Education Institute (DOST-SEI), and what is its mandate?",
            "Who is the SEI Director and who are the current DOST-SEI leaders?",
            "What scholar formation programs does SEI run (Leadership Camp, Patriot Congress, Technopreneurship)?",
        ],
    },
]


class ChatTurn(BaseModel):
    role: str
    content: str


class ChatRequest(BaseModel):
    message: str
    history: list[ChatTurn] = Field(default_factory=list)
    program: str | None = None


app = FastAPI(title="DOST-GPT", version="0.3.0")
app.mount("/static", StaticFiles(directory=str(STATIC_DIR)), name="static")


@app.get("/")
def index():
    return FileResponse(STATIC_DIR / "index.html")


@app.get("/api/config")
def get_config():
    return {
        "llm_model": settings.gemini_llm_model,
        "embed_model": settings.gemini_embed_model,
        "max_new_tokens": settings.max_new_tokens,
        "temperature": settings.temperature,
        "top_k_candidates": settings.top_k_candidates,
        "top_k_final": settings.top_k_final,
        "max_cosine_distance": settings.max_cosine_distance,
        "max_memory_turns": settings.max_memory_turns,
        "programs": PROGRAM_CATALOG,
    }


@app.post("/api/chat")
def chat_endpoint(req: ChatRequest):
    turns = [
        {"role": t.role, "content": t.content}
        for t in req.history
        if t.role in ("user", "assistant") and t.content.strip()
    ]
    program = req.program.strip() if req.program else None
    result = ask_detailed(req.message, turns, program=program or None)
    return JSONResponse(result)


@app.post("/api/chat/stream")
def chat_stream_endpoint(req: ChatRequest):
    turns = [
        {"role": t.role, "content": t.content}
        for t in req.history
        if t.role in ("user", "assistant") and t.content.strip()
    ]
    program = req.program.strip() if req.program else None

    def event_generator():
        try:
            for event in stream_ask(req.message, turns, program=program or None):
                yield f"data: {json.dumps(event, ensure_ascii=False)}\n\n"
        except Exception as exc:
            logger.exception("Error during streaming chat response")
            err_event = {
                "type": "error",
                "message": f"An error occurred while generating the response: {exc}",
            }
            yield f"data: {json.dumps(err_event, ensure_ascii=False)}\n\n"

    return StreamingResponse(
        event_generator(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )


@app.post("/api/shutdown")
def shutdown_endpoint():
    def _stop():
        os.kill(os.getpid(), signal.SIGINT)

    threading.Timer(0.8, _stop).start()
    return {"status": "Shutting down DOST-GPT — you can close this tab."}


class _ServerLauncher:
    """Provides `.launch()` compatibility for `main.py` while running FastAPI + Uvicorn."""

    def __init__(self, fastapi_app: FastAPI):
        self.app = fastapi_app

    def launch(
        self,
        host: str | None = None,
        port: int | None = None,
        open_browser: bool = True,
    ) -> None:
        bind_host = host or settings.host
        bind_port = port or settings.port
        url = f"http://{bind_host}:{bind_port}"
        logger.info(
            "Starting DOST-GPT server at %s (model=%s, max_new_tokens=%d)",
            url,
            settings.gemini_llm_model,
            settings.max_new_tokens,
        )
        if open_browser:
            threading.Timer(1.2, lambda: webbrowser.open(url)).start()
        uvicorn.run(self.app, host=bind_host, port=bind_port, log_level="info")


demo = _ServerLauncher(app)
