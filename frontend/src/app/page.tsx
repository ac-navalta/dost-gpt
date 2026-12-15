"use client";

import React, { useEffect, useRef, useState } from "react";
import {
  BookOpen,
  GraduationCap,
  RefreshCw,
  Send,
  ShieldCheck,
  Sparkles,
  ThumbsDown,
  ThumbsUp,
} from "lucide-react";
import { MarkdownMessage } from "@/components/MarkdownMessage";
import { SourceDrawer } from "@/components/SourceDrawer";
import {
  fetchCorpusStatus,
  fetchHealth,
  fetchPrograms,
  sendFeedback,
  streamChat,
} from "@/lib/api";
import type {
  ChatMessageDTO,
  CorpusStatusResponse,
  HealthResponse,
  ProgramInfo,
  SourceDTO,
  UIMessage,
} from "@/lib/types";

const MAX_HISTORY_MESSAGES = 8;

function createSessionId(): string {
  return typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `sess-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

/**
 * Build clean alternating user/assistant history for the current in-memory session.
 * Drops in-flight, errored, blocked, or abstained turns (along with their paired user
 * prompt) so noisy failures never pollute follow-up query rewriting or generation.
 */
function buildSessionHistory(
  messages: UIMessage[],
  maxMessages = MAX_HISTORY_MESSAGES,
): ChatMessageDTO[] {
  const clean: ChatMessageDTO[] = [];
  for (let i = 0; i < messages.length; i++) {
    const msg = messages[i];
    if (msg.isStreaming || !msg.content.trim()) continue;

    if (msg.role === "user") {
      const next = messages[i + 1];
      const nextIsUsableAssistant =
        next?.role === "assistant" &&
        !next.isStreaming &&
        !next.isError &&
        !next.abstained &&
        next.intent !== "blocked" &&
        next.content.trim().length > 0;

      if (nextIsUsableAssistant) {
        clean.push(
          { role: "user", content: msg.content },
          { role: "assistant", content: next.content },
        );
        i++; // consumed paired assistant reply
      }
    }
  }
  return clean.slice(-maxMessages);
}

const STARTER_PROMPTS = [
  "What are the eligibility criteria and deadlines for the 2027 DOST Undergraduate Scholarship?",
  "Compare the monthly stipend and eligibility of DOST Undergraduate vs JLSS.",
  "What is the minimum GWA requirement and return of service under RA 10612 (JLSS)?",
  "What is the monthly stipend for MS and PhD scholars under ASTHRDP?",
];

export default function HomePage() {
  const [messages, setMessages] = useState<UIMessage[]>([]);
  const [input, setInput] = useState("");
  const [selectedProgram, setSelectedProgram] = useState<string | null>(null);
  const [programs, setPrograms] = useState<ProgramInfo[]>([]);
  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [corpus, setCorpus] = useState<CorpusStatusResponse | null>(null);
  const [backendStatus, setBackendStatus] = useState<
    "waking" | "online" | "offline"
  >("waking");
  const [isSending, setIsSending] = useState(false);

  const [drawerSources, setDrawerSources] = useState<SourceDTO[]>([]);
  const [drawerValidCitations, setDrawerValidCitations] = useState<number[]>(
    [],
  );
  const [highlightedSource, setHighlightedSource] = useState<number | null>(
    null,
  );
  const [drawerOpen, setDrawerOpen] = useState(false);

  const sessionIdRef = useRef<string>(createSessionId());
  const abortControllerRef = useRef<AbortController | null>(null);
  const bottomRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    return () => {
      abortControllerRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    let active = true;
    async function warmup() {
      // Retry briefly so Render Free cold-starts (~30-50s wake) don't flash "offline"
      for (let attempt = 0; attempt < 4; attempt++) {
        try {
          const [h, progs, stats] = await Promise.all([
            fetchHealth(),
            fetchPrograms(),
            fetchCorpusStatus().catch(() => null),
          ]);
          if (!active) return;
          setHealth(h);
          setPrograms(progs);
          if (stats) setCorpus(stats);
          setBackendStatus(h.status === "ok" ? "online" : "offline");
          return;
        } catch {
          if (!active) return;
          if (attempt < 3) {
            await new Promise((r) => setTimeout(r, 4000));
          } else {
            setBackendStatus("offline");
          }
        }
      }
    }
    void warmup();
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages]);

  function handleNewChat() {
    abortControllerRef.current?.abort();
    abortControllerRef.current = null;
    sessionIdRef.current = createSessionId();
    setMessages([]);
    setIsSending(false);
    setDrawerOpen(false);
    setDrawerSources([]);
    setDrawerValidCitations([]);
    setHighlightedSource(null);
  }

  async function handleSubmit(questionText?: string) {
    const trimmed = (questionText ?? input).trim();
    if (!trimmed || isSending) return;

    const history = buildSessionHistory(messages);
    const controller = new AbortController();
    abortControllerRef.current = controller;

    const userMsg: UIMessage = {
      id: `u-${Date.now()}`,
      role: "user",
      content: trimmed,
    };
    const assistantId = `a-${Date.now() + 1}`;
    const placeholder: UIMessage = {
      id: assistantId,
      role: "assistant",
      content: "",
      isStreaming: true,
    };

    setMessages((prev) => [...prev, userMsg, placeholder]);
    setInput("");
    setIsSending(true);

    try {
      await streamChat({
        question: trimmed,
        history,
        program: selectedProgram,
        sessionId: sessionIdRef.current,
        signal: controller.signal,
        onEvent: (event) => {
          if (event.type === "meta") {
            setMessages((prev) =>
              prev.map((m) =>
                m.id === assistantId
                  ? {
                      ...m,
                      traceId: event.trace_id,
                      intent: event.intent,
                      abstained: event.abstained,
                      blockedReason: event.blocked_reason,
                      model: event.model,
                      resolvedQuery: event.resolved_query,
                      academicYear: event.academic_year,
                      retrievalMs: event.retrieval_ms,
                      sources: event.sources,
                    }
                  : m,
              ),
            );
            if (event.sources.length > 0) {
              setDrawerSources(event.sources);
              setDrawerValidCitations([]);
              setHighlightedSource(null);
            }
          } else if (event.type === "token") {
            setMessages((prev) =>
              prev.map((m) =>
                m.id === assistantId
                  ? { ...m, content: m.content + event.text }
                  : m,
              ),
            );
          } else if (event.type === "reset") {
            setMessages((prev) =>
              prev.map((m) =>
                m.id === assistantId ? { ...m, content: "" } : m,
              ),
            );
          } else if (event.type === "done") {
            const citedSet = new Set(event.valid_citations);
            setMessages((prev) =>
              prev.map((m) =>
                m.id === assistantId
                  ? {
                      ...m,
                      content: event.answer || m.content,
                      model: event.model || m.model,
                      validCitations: event.valid_citations,
                      sources: m.sources?.map((s) => ({
                        ...s,
                        cited: citedSet.has(s.index),
                      })),
                      totalMs: event.total_ms,
                      isStreaming: false,
                    }
                  : m,
              ),
            );
            setDrawerValidCitations(event.valid_citations);
            setDrawerSources((prev) =>
              prev.map((s) => ({ ...s, cited: citedSet.has(s.index) })),
            );
          } else if (event.type === "error") {
            setMessages((prev) =>
              prev.map((m) =>
                m.id === assistantId
                  ? {
                      ...m,
                      content: event.message,
                      isStreaming: false,
                      isError: true,
                    }
                  : m,
              ),
            );
          }
        },
      });
    } catch (err) {
      if (controller.signal.aborted) {
        return;
      }
      const msg =
        err instanceof Error ? err.message : "Could not reach the DOST-GPT API.";
      setMessages((prev) =>
        prev.map((m) =>
          m.id === assistantId
            ? {
                ...m,
                content: `Unable to reach the backend right now (${msg}). Make sure the FastAPI server is running.`,
                isStreaming: false,
                isError: true,
              }
            : m,
        ),
      );
    } finally {
      if (abortControllerRef.current === controller) {
        abortControllerRef.current = null;
        setIsSending(false);
      }
    }
  }

  async function handleFeedback(msgId: string, traceId: string, vote: -1 | 1) {
    setMessages((prev) =>
      prev.map((m) => (m.id === msgId ? { ...m, feedback: vote } : m)),
    );
    await sendFeedback(traceId, vote).catch(() => false);
  }

  function openSourcesForMessage(msg: UIMessage, citeIdx: number | null = null) {
    if (!msg.sources || msg.sources.length === 0) return;
    setDrawerSources(msg.sources);
    setDrawerValidCitations(msg.validCitations ?? []);
    setHighlightedSource(citeIdx);
    setDrawerOpen(true);
  }

  return (
    <div className="flex h-screen flex-col bg-slate-50">
      {/* Top Header */}
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 bg-white px-4 py-3 sm:px-6">
        <div className="flex items-center gap-2.5">
          <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-blue-700 text-white shadow-sm">
            <GraduationCap className="h-5 w-5" />
          </div>
          <div>
            <h1 className="text-base font-bold tracking-tight text-slate-900">
              DOST-GPT <span className="text-xs font-medium text-blue-700">v3</span>
            </h1>
            <p className="text-xs text-slate-500">
              Grounded Hybrid RAG for Official DOST-SEI Scholarships
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          {/* Live Status / Cold-Start Pill */}
          <div className="inline-flex items-center gap-1.5 rounded-full border border-slate-200 bg-slate-50 px-3 py-1 text-xs font-medium text-slate-700">
            <span
              className={`h-2 w-2 rounded-full ${
                backendStatus === "online"
                  ? "bg-emerald-500"
                  : backendStatus === "waking"
                    ? "animate-pulse bg-amber-400"
                    : "bg-rose-500"
              }`}
            />
            {backendStatus === "online" && corpus
              ? `Live · ${corpus.active_documents} docs / ${corpus.active_chunks} chunks`
              : backendStatus === "waking"
                ? "Waking backend..."
                : "Backend offline"}
          </div>

          {messages.length > 0 && (
            <button
              type="button"
              onClick={handleNewChat}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1 text-xs font-medium text-slate-600 hover:bg-slate-100"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              New Chat
            </button>
          )}
        </div>
      </header>

      {/* Program Filter Bar */}
      <div className="flex items-center gap-1.5 overflow-x-auto border-b border-slate-200 bg-white/80 px-4 py-2 sm:px-6">
        <span className="shrink-0 text-[11px] font-semibold uppercase tracking-wider text-slate-400 mr-1">
          Scope:
        </span>
        <button
          type="button"
          onClick={() => setSelectedProgram(null)}
          className={`shrink-0 rounded-full px-3 py-1 text-xs font-medium transition-colors ${
            selectedProgram === null
              ? "bg-blue-700 text-white"
              : "bg-slate-100 text-slate-700 hover:bg-slate-200"
          }`}
        >
          All Programs
        </button>
        {programs
          .filter((p) => p.key !== "scholarships_portal")
          .map((p) => (
            <button
              key={p.key}
              type="button"
              onClick={() =>
                setSelectedProgram(selectedProgram === p.key ? null : p.key)
              }
              title={p.name}
              className={`shrink-0 rounded-full px-3 py-1 text-xs font-medium uppercase transition-colors ${
                selectedProgram === p.key
                  ? "bg-blue-700 text-white"
                  : "bg-slate-100 text-slate-700 hover:bg-slate-200"
              }`}
            >
              {p.key.replace("_", " ")}
            </button>
          ))}
      </div>

      {/* Main Content Area + Optional Source Drawer */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        <main className="flex flex-1 flex-col min-w-0">
          <div className="flex-1 overflow-y-auto px-4 py-6 sm:px-6">
            <div className="mx-auto max-w-3xl space-y-5">
              {messages.length === 0 ? (
                <div className="py-10 text-center">
                  <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-2xl bg-blue-100 text-blue-700">
                    <Sparkles className="h-6 w-6" />
                  </div>
                  <h2 className="text-xl font-bold text-slate-900">
                    Ask anything about DOST-SEI Scholarships
                  </h2>
                  <p className="mx-auto mt-2 max-w-xl text-sm text-slate-600">
                    Every factual answer is retrieved via PostgreSQL hybrid search
                    (pgvector + Full-Text Search + RRF), reranked, and cited inline
                    to official DOST-SEI documents.
                  </p>

                  <div className="mt-8 grid gap-2.5 text-left sm:grid-cols-2">
                    {STARTER_PROMPTS.map((q) => (
                      <button
                        key={q}
                        type="button"
                        onClick={() => void handleSubmit(q)}
                        className="rounded-xl border border-slate-200 bg-white p-3.5 text-xs sm:text-sm text-slate-700 shadow-sm transition hover:border-blue-400 hover:bg-blue-50/40"
                      >
                        {q}
                      </button>
                    ))}
                  </div>

                  {health && (
                    <div className="mt-6 inline-flex items-center gap-1.5 text-xs text-slate-400">
                      <ShieldCheck className="h-3.5 w-3.5 text-emerald-600" />
                      Model: {health.model} · Prompt {health.prompt_version}
                    </div>
                  )}
                </div>
              ) : (
                messages.map((msg) => (
                  <div
                    key={msg.id}
                    className={`flex ${
                      msg.role === "user" ? "justify-end" : "justify-start"
                    }`}
                  >
                    <div
                      className={`max-w-[92%] sm:max-w-[85%] rounded-2xl px-4 py-3 shadow-sm ${
                        msg.role === "user"
                          ? "bg-blue-700 text-white"
                          : "border border-slate-200 bg-white text-slate-900"
                      }`}
                    >
                      {msg.role === "user" ? (
                        <p className="text-sm leading-relaxed whitespace-pre-wrap">
                          {msg.content}
                        </p>
                      ) : (
                        <>
                          {msg.content ? (
                            <MarkdownMessage
                              content={msg.content}
                              onCitationClick={(idx) =>
                                openSourcesForMessage(msg, idx)
                              }
                            />
                          ) : (
                            <span className="inline-flex items-center gap-1.5 text-xs text-slate-400">
                              <span className="h-2 w-2 animate-bounce rounded-full bg-blue-500" />
                              Searching official DOST-SEI documents...
                            </span>
                          )}

                          {/* Footer Telemetry, Sources Button & Feedback */}
                          {!msg.isStreaming && (
                            <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-2 text-[11px] text-slate-500">
                              <div className="flex flex-wrap items-center gap-2">
                                {msg.sources && msg.sources.length > 0 && (
                                  <button
                                    type="button"
                                    onClick={() => openSourcesForMessage(msg)}
                                    className="inline-flex items-center gap-1 rounded-md bg-blue-50 px-2 py-1 font-semibold text-blue-700 hover:bg-blue-100"
                                  >
                                    <BookOpen className="h-3 w-3" />
                                    {msg.validCitations &&
                                    msg.validCitations.length > 0
                                      ? `${msg.validCitations.length} Cited Sources`
                                      : `${msg.sources.length} Sources`}
                                  </button>
                                )}
                                {msg.intent && (
                                  <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10px]">
                                    {msg.intent}
                                  </span>
                                )}
                                {msg.model && !msg.abstained && (
                                  <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10px]">
                                    {msg.model}
                                  </span>
                                )}
                                {msg.totalMs !== undefined && (
                                  <span>{(msg.totalMs / 1000).toFixed(2)}s</span>
                                )}
                              </div>

                              {msg.traceId && (
                                <div className="flex items-center gap-1">
                                  <button
                                    type="button"
                                    onClick={() =>
                                      void handleFeedback(
                                        msg.id,
                                        msg.traceId!,
                                        1,
                                      )
                                    }
                                    className={`rounded p-1 hover:bg-slate-100 ${
                                      msg.feedback === 1
                                        ? "text-emerald-600"
                                        : "text-slate-400"
                                    }`}
                                    aria-label="Helpful response"
                                  >
                                    <ThumbsUp className="h-3.5 w-3.5" />
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() =>
                                      void handleFeedback(
                                        msg.id,
                                        msg.traceId!,
                                        -1,
                                      )
                                    }
                                    className={`rounded p-1 hover:bg-slate-100 ${
                                      msg.feedback === -1
                                        ? "text-rose-600"
                                        : "text-slate-400"
                                    }`}
                                    aria-label="Unhelpful response"
                                  >
                                    <ThumbsDown className="h-3.5 w-3.5" />
                                  </button>
                                </div>
                              )}
                            </div>
                          )}
                        </>
                      )}
                    </div>
                  </div>
                ))
              )}
              <div ref={bottomRef} />
            </div>
          </div>

          {/* Input Composer */}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void handleSubmit();
            }}
            className="border-t border-slate-200 bg-white px-4 py-3 sm:px-6"
          >
            <div className="mx-auto flex max-w-3xl items-center gap-2">
              <input
                type="text"
                value={input}
                onChange={(e) => setInput(e.target.value)}
                placeholder={
                  selectedProgram
                    ? `Ask about ${selectedProgram.toUpperCase()} scholarships...`
                    : "Ask about DOST-SEI stipends, deadlines, eligibility, or forms..."
                }
                disabled={isSending}
                className="flex-1 rounded-xl border border-slate-300 bg-slate-50 px-4 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-500 focus:bg-white focus:outline-none focus:ring-2 focus:ring-blue-200 disabled:opacity-60"
              />
              <button
                type="submit"
                disabled={isSending || !input.trim()}
                className="inline-flex h-10 w-10 items-center justify-center rounded-xl bg-blue-700 text-white shadow-sm transition hover:bg-blue-800 disabled:cursor-not-allowed disabled:opacity-50"
                aria-label="Send message"
              >
                <Send className="h-4 w-4" />
              </button>
            </div>
          </form>
        </main>

        {/* Grounded Sources Inspector Drawer */}
        {drawerOpen && drawerSources.length > 0 && (
          <div className="w-full max-w-md shrink-0 sm:w-96">
            <SourceDrawer
              sources={drawerSources}
              validCitations={drawerValidCitations}
              highlightedIndex={highlightedSource}
              onClose={() => setDrawerOpen(false)}
            />
          </div>
        )}
      </div>
    </div>
  );
}
