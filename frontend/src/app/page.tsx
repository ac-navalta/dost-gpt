"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AnimatePresence, LayoutGroup, motion } from "framer-motion";
import { ArrowDown, Download, Plus } from "lucide-react";
import { AsciiLogo } from "@/components/AsciiLogo";
import { ChatComposer } from "@/components/ChatComposer";
import { ChatMessage } from "@/components/ChatMessage";
import { SourceDrawer } from "@/components/SourceDrawer";
import { StatusPopover } from "@/components/StatusPopover";
import { fetchHealth, sendFeedback, streamChat } from "@/lib/api";
import { toCopyableText } from "@/lib/openui/parser";
import type { ChatMessageDTO, SourceDTO, ThinkingLevel, UIMessage } from "@/lib/types";

const MAX_HISTORY_MESSAGES = 8;
const THINKING_STORAGE_KEY = "aiko:thinking_level";
const VALID_THINKING_LEVELS: ReadonlySet<ThinkingLevel> = new Set([
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
]);

function isTransientNetworkError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  if (err.name === "TypeError") return true;
  return /network|failed to fetch|load failed|fetch/i.test(err.message);
}

function abortableDelay(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new DOMException("Aborted", "AbortError"));
      return;
    }
    const timer = window.setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      window.clearTimeout(timer);
      reject(new DOMException("Aborted", "AbortError"));
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

function exportSessionToMarkdown(messages: UIMessage[]): void {
  const lines: string[] = [
    "# Aiko — DOST-SEI Scholarship Notes",
    "",
    `_Exported locally on ${new Date().toLocaleString()}_`,
    "",
  ];
  for (const msg of messages) {
    if (msg.isStreaming || msg.isError || !msg.content.trim()) continue;
    if (msg.role === "user") {
      lines.push(`## Q: ${msg.content.trim()}`, "");
    } else {
      lines.push(toCopyableText(msg.content).trim(), "");
      const cited = (msg.sources ?? []).filter((s) => s.cited);
      const refs = cited.length > 0 ? cited : (msg.sources ?? []).slice(0, 5);
      if (refs.length > 0) {
        lines.push("**Sources:**");
        for (const s of refs) {
          lines.push(`- [${s.index}] [${s.title} — ${s.section_path}](${s.url})`);
        }
        lines.push("");
      }
      lines.push("---", "");
    }
  }
  const blob = new Blob([lines.join("\n")], { type: "text/markdown;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `aiko-dost-sei-notes-${new Date().toISOString().slice(0, 10)}.md`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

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
        i++;
      }
    }
  }
  return clean.slice(-maxMessages);
}

interface ConversationTurn {
  key: string;
  user?: UIMessage;
  assistant?: UIMessage;
}

function groupMessagesIntoTurns(messages: UIMessage[]): ConversationTurn[] {
  const turns: ConversationTurn[] = [];
  for (let i = 0; i < messages.length; i++) {
    const msg = messages[i];
    if (msg.role === "user") {
      const next = messages[i + 1];
      if (next?.role === "assistant") {
        turns.push({ key: msg.id, user: msg, assistant: next });
        i++;
      } else {
        turns.push({ key: msg.id, user: msg });
      }
    } else {
      turns.push({ key: msg.id, assistant: msg });
    }
  }
  return turns;
}

export default function HomePage() {
  const [messages, setMessages] = useState<UIMessage[]>([]);
  const [input, setInput] = useState("");
  const [isSending, setIsSending] = useState(false);
  const [showScrollDown, setShowScrollDown] = useState(false);
  const [thinkingLevel, setThinkingLevel] = useState<ThinkingLevel>("medium");

  const [drawerSources, setDrawerSources] = useState<SourceDTO[]>([]);
  const [drawerValidCitations, setDrawerValidCitations] = useState<number[]>(
    [],
  );
  const [highlightedSource, setHighlightedSource] = useState<number | null>(
    null,
  );
  const [highlightedCluster, setHighlightedCluster] = useState<number[]>([]);
  const [drawerOpen, setDrawerOpen] = useState(false);

  const sessionIdRef = useRef<string>(createSessionId());
  const abortControllerRef = useRef<AbortController | null>(null);
  const scrollAreaRef = useRef<HTMLDivElement | null>(null);
  const latestTurnRef = useRef<HTMLDivElement | null>(null);
  const [anchorTurnId, setAnchorTurnId] = useState<string | null>(null);
  const [scrollViewportHeight, setScrollViewportHeight] = useState<number>(0);

  const turns = useMemo(() => groupMessagesIntoTurns(messages), [messages]);
  const hasStarted = messages.length > 0;
  const hasExportableReply = messages.some(
    (m) => m.role === "assistant" && !m.isStreaming && !m.isError && m.content.trim().length > 0,
  );

  // Clean up active stream on unmount
  useEffect(() => {
    return () => {
      abortControllerRef.current?.abort();
    };
  }, []);

  // Hydrate persisted thinking effort level safely on the client
  useEffect(() => {
    if (typeof window === "undefined") return;
    try {
      const saved = window.localStorage.getItem(THINKING_STORAGE_KEY) as ThinkingLevel | null;
      if (saved && VALID_THINKING_LEVELS.has(saved)) {
        setThinkingLevel(saved);
      }
    } catch {
      // Ignore storage access errors in restricted browser contexts
    }
  }, []);

  const handleThinkingLevelChange = useCallback((next: ThinkingLevel) => {
    setThinkingLevel(next);
    if (typeof window === "undefined") return;
    try {
      window.localStorage.setItem(THINKING_STORAGE_KEY, next);
    } catch {
      // Ignore storage access errors in restricted browser contexts
    }
  }, []);

  // Support stateless shareable ?q= links by prefilling the composer (never auto-submitting)
  useEffect(() => {
    if (typeof window === "undefined") return;
    const raw = new URLSearchParams(window.location.search).get("q");
    const prefill = raw ? raw.trim().slice(0, 500) : "";
    if (prefill) {
      setInput(prefill);
      window.history.replaceState({}, "", window.location.pathname);
    }
  }, []);

  // Silent background warmup so cold-start backends wake early without UI clutter
  useEffect(() => {
    let active = true;
    async function warmup() {
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          await fetchHealth();
          return;
        } catch {
          if (!active) return;
          if (attempt < 2) {
            await new Promise((r) => setTimeout(r, 4000));
          }
        }
      }
    }
    void warmup();
    return () => {
      active = false;
    };
  }, []);

  // Close drawer with Escape
  useEffect(() => {
    if (!drawerOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setDrawerOpen(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [drawerOpen]);

  const scrollToBottom = useCallback((smooth = true) => {
    const el = scrollAreaRef.current;
    if (!el) return;
    el.scrollTo({
      top: el.scrollHeight,
      behavior: smooth ? "smooth" : "auto",
    });
  }, []);

  const updateScrollDownIndicator = useCallback(() => {
    const el = scrollAreaRef.current;
    if (!el) return;
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    setShowScrollDown(distanceFromBottom > 84);
  }, []);

  // Track exact scroll container height so the latest turn reserves a clean viewport below the prompt
  useEffect(() => {
    const el = scrollAreaRef.current;
    if (!el || !hasStarted) return;

    const syncHeight = () => {
      setScrollViewportHeight(el.clientHeight);
      updateScrollDownIndicator();
    };
    syncHeight();

    const viewportObserver = new ResizeObserver(syncHeight);
    viewportObserver.observe(el);

    const contentEl = el.firstElementChild;
    const contentObserver = contentEl
      ? new ResizeObserver(() => {
          // Never force scroll downward during streaming — only update the overflow down-arrow indicator
          updateScrollDownIndicator();
        })
      : null;
    if (contentEl && contentObserver) {
      contentObserver.observe(contentEl);
    }

    return () => {
      viewportObserver.disconnect();
      contentObserver?.disconnect();
    };
  }, [hasStarted, updateScrollDownIndicator]);

  // Anchor the active user prompt cleanly at the top when a new turn starts (submit / edit / retry).
  // After anchoring, scroll stays capped so the user's prompt and opening answer are never buried.
  useEffect(() => {
    if (!anchorTurnId || !hasStarted) return;
    const el = scrollAreaRef.current;
    const turnEl = latestTurnRef.current;
    if (!el || !turnEl) return;

    const raf = requestAnimationFrame(() => {
      const topTarget =
        turns.length <= 1 ? 0 : Math.max(0, turnEl.offsetTop - 40);
      el.scrollTo({
        top: topTarget,
        behavior: turns.length <= 1 ? "auto" : "smooth",
      });
      updateScrollDownIndicator();
    });
    return () => cancelAnimationFrame(raf);
  }, [anchorTurnId, hasStarted, turns.length, updateScrollDownIndicator]);

  function handleScroll() {
    updateScrollDownIndicator();
  }

  const handleNewChat = useCallback(() => {
    abortControllerRef.current?.abort();
    abortControllerRef.current = null;
    sessionIdRef.current = createSessionId();
    setAnchorTurnId(null);
    setMessages([]);
    setInput("");
    setIsSending(false);
    setShowScrollDown(false);
    setDrawerOpen(false);
    setDrawerSources([]);
    setDrawerValidCitations([]);
    setHighlightedSource(null);
    setHighlightedCluster([]);
  }, []);

  const handleStop = useCallback(() => {
    abortControllerRef.current?.abort();
    abortControllerRef.current = null;
    setIsSending(false);
    setMessages((prev) =>
      prev.map((m) => (m.isStreaming ? { ...m, isStreaming: false } : m)),
    );
  }, []);

  // Keyboard shortcuts: Esc stops active stream; Ctrl/Cmd+Shift+O starts a fresh ephemeral chat
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key.toLowerCase() === "o") {
        e.preventDefault();
        handleNewChat();
        return;
      }
      if (e.key === "Escape" && isSending && !drawerOpen) {
        const tag = (e.target as HTMLElement | null)?.tagName;
        if (tag !== "TEXTAREA" && tag !== "INPUT") {
          e.preventDefault();
          handleStop();
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isSending, drawerOpen, handleNewChat, handleStop]);

  async function runTurn(
    prefixMessages: UIMessage[],
    promptText: string,
    options: { bypassCache?: boolean; existingUserMsg?: UIMessage } = {},
  ) {
    const trimmed = promptText.trim();
    if (!trimmed || isSending) return;

    const history = buildSessionHistory(prefixMessages);
    const controller = new AbortController();
    abortControllerRef.current = controller;
    setShowScrollDown(false);

    const userMsg: UIMessage = options.existingUserMsg ?? {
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
      startedAt: Date.now(),
    };

    setMessages([...prefixMessages, userMsg, placeholder]);
    setAnchorTurnId(assistantId);
    setIsSending(true);

    let receivedAnyEvent = false;
    const handleStreamEvent = (event: Parameters<typeof streamChat>[0]["onEvent"] extends (e: infer E) => void ? E : never) => {
      if (event.type === "meta" || event.type === "token" || event.type === "done") {
        receivedAnyEvent = true;
      }
      if (event.type === "status") {
        setMessages((prev) =>
          prev.map((m) =>
            m.id === assistantId
              ? { ...m, statusStage: event.stage, statusLabel: event.label }
              : m,
          ),
        );
      } else if (event.type === "meta") {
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
          setHighlightedCluster([]);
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
    };

    try {
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          await streamChat({
            question: trimmed,
            history,
            program: null,
            sessionId: sessionIdRef.current,
            thinkingLevel,
            bypassCache: Boolean(options.bypassCache),
            signal: controller.signal,
            onEvent: handleStreamEvent,
          });
          break;
        } catch (err) {
          if (controller.signal.aborted) return;
          if (attempt === 0 && !receivedAnyEvent && isTransientNetworkError(err)) {
            setMessages((prev) =>
              prev.map((m) =>
                m.id === assistantId
                  ? {
                      ...m,
                      statusStage: "planning",
                      statusLabel: "Waking up server & retrying…",
                    }
                  : m,
              ),
            );
            await abortableDelay(1800, controller.signal);
            continue;
          }
          throw err;
        }
      }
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
                content: `Unable to reach the server right now (${msg}).`,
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

  async function handleSubmit(questionText?: string) {
    const trimmed = (questionText ?? input).trim();
    if (!trimmed || isSending) return;
    setInput("");
    await runTurn(messages, trimmed);
  }

  async function handleRetryMessage(assistantMsgId: string) {
    if (isSending) return;
    const idx = messages.findIndex((m) => m.id === assistantMsgId);
    if (idx <= 0) return;
    // Find the paired user turn directly preceding this assistant reply
    let userIdx = idx - 1;
    while (userIdx >= 0 && messages[userIdx].role !== "user") {
      userIdx--;
    }
    if (userIdx < 0) return;
    const targetAssistant = messages[idx];
    const pairedUser = messages[userIdx];
    const prefix = messages.slice(0, userIdx);
    await runTurn(prefix, pairedUser.content, {
      bypassCache: !targetAssistant.isError,
      existingUserMsg: pairedUser,
    });
  }

  async function handleEditMessage(userMsgId: string, newContent: string) {
    if (isSending) return;
    const idx = messages.findIndex((m) => m.id === userMsgId);
    if (idx < 0) return;
    const prefix = messages.slice(0, idx);
    await runTurn(prefix, newContent, { bypassCache: false });
  }

  async function handleFeedback(msgId: string, traceId: string, vote: -1 | 1) {
    setMessages((prev) =>
      prev.map((m) => (m.id === msgId ? { ...m, feedback: vote } : m)),
    );
    await sendFeedback(traceId, vote).catch(() => false);
  }

  function openSourcesForMessage(
    msg: UIMessage,
    citeIdx: number | null = null,
    cluster?: number[],
  ) {
    if (!msg.sources || msg.sources.length === 0) return;
    setDrawerSources(msg.sources);
    setDrawerValidCitations(msg.validCitations ?? []);
    setHighlightedSource(citeIdx);
    setHighlightedCluster(
      cluster && cluster.length > 0
        ? cluster
        : citeIdx !== null
          ? [citeIdx]
          : [],
    );
    setDrawerOpen(true);
  }

  return (
    <LayoutGroup>
      <div className="relative flex h-[100dvh] w-full flex-col overflow-hidden bg-[#FBFCFD] text-neutral-950">
        {/* Whisper-quiet floating status panel button (top-right) */}
        <StatusPopover />

        {/* Whisper-quiet floating session controls (top-left) — only appear once a thread exists */}
        <AnimatePresence>
          {hasStarted && (
            <motion.div
              initial={{ opacity: 0, scale: 0.9 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.9 }}
              transition={{ duration: 0.24, ease: [0.22, 1, 0.36, 1] }}
              className="fixed left-4 top-4 z-20 flex items-center gap-2"
            >
              <motion.button
                type="button"
                onClick={handleNewChat}
                initial={{ opacity: 0.45 }}
                animate={{ opacity: 0.45 }}
                whileHover={{ opacity: 1, scale: 1.06 }}
                whileTap={{ scale: 0.92 }}
                className="inline-flex h-9 w-9 items-center justify-center rounded-full bg-white/80 text-slate-600 shadow-sm ring-1 ring-slate-200/70 backdrop-blur-md transition-colors hover:text-slate-950"
                aria-label="New conversation"
                title="New conversation (Ctrl+Shift+O)"
              >
                <Plus className="h-4 w-4" />
              </motion.button>

              {hasExportableReply && (
                <motion.button
                  type="button"
                  onClick={() => exportSessionToMarkdown(messages)}
                  initial={{ opacity: 0, scale: 0.85 }}
                  animate={{ opacity: 0.45, scale: 1 }}
                  whileHover={{ opacity: 1, scale: 1.06 }}
                  whileTap={{ scale: 0.92 }}
                  className="inline-flex h-9 w-9 items-center justify-center rounded-full bg-white/80 text-slate-600 shadow-sm ring-1 ring-slate-200/70 backdrop-blur-md transition-colors hover:text-slate-950"
                  aria-label="Export conversation as Markdown"
                  title="Download session notes (.md)"
                >
                  <Download className="h-4 w-4" />
                </motion.button>
              )}
            </motion.div>
          )}
        </AnimatePresence>

        {/* Main Stage: Centered Boot Welcome -> Pure Minimal Thread */}
        <main className="relative flex flex-1 flex-col min-h-0 overflow-hidden">
          {/* Top region: flex spacer on welcome, scrollable message thread once started */}
          {!hasStarted ? (
            <div className="flex-1" aria-hidden="true" />
          ) : (
            <div className="relative flex-1 min-h-0">
              {/* Soft top fade so scrolling messages dissolve gracefully */}
              <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-x-0 top-0 z-10 h-14 bg-gradient-to-b from-[#FBFCFD] via-[#FBFCFD]/75 to-transparent"
              />

              {/* Pure Minimal Message Thread */}
              <div
                ref={scrollAreaRef}
                onScroll={handleScroll}
                className="relative h-full overflow-y-auto px-4 sm:px-6 scroll-smooth-custom"
              >
                <div className="mx-auto flex w-full max-w-[680px] flex-col gap-9 pb-20 pt-14 sm:pt-16">
                  {turns.map((turn, idx) => {
                    const isLatest = idx === turns.length - 1;
                    const reserveViewport =
                      isLatest && turns.length > 1 && scrollViewportHeight > 0;
                    return (
                      <div
                        key={turn.key}
                        ref={isLatest ? latestTurnRef : undefined}
                        style={
                          reserveViewport
                            ? {
                                minHeight: Math.max(
                                  240,
                                  scrollViewportHeight - 72,
                                ),
                              }
                            : undefined
                        }
                        className="flex flex-col gap-6"
                      >
                        {turn.user && (
                          <ChatMessage
                            key={turn.user.id}
                            message={turn.user}
                            isBusyGlobal={isSending}
                            onOpenSources={openSourcesForMessage}
                            onFeedback={handleFeedback}
                            onPromptSelect={(prompt) => void handleSubmit(prompt)}
                            onRetry={(id) => void handleRetryMessage(id)}
                            onEdit={(id, text) => void handleEditMessage(id, text)}
                          />
                        )}
                        {turn.assistant && (
                          <ChatMessage
                            key={turn.assistant.id}
                            message={turn.assistant}
                            isBusyGlobal={isSending}
                            onOpenSources={openSourcesForMessage}
                            onFeedback={handleFeedback}
                            onPromptSelect={(prompt) => void handleSubmit(prompt)}
                            onRetry={(id) => void handleRetryMessage(id)}
                            onEdit={(id, text) => void handleEditMessage(id, text)}
                          />
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* Soft bottom fade so text dissolves cleanly above the composer & scroll pill */}
              <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-x-0 bottom-0 z-10 h-12 bg-gradient-to-t from-[#FBFCFD] via-[#FBFCFD]/85 to-transparent"
              />
            </div>
          )}

          {/* Boot-up Animated ASCII Logo + Welcome Message (dissolves cleanly in place on first send) */}
          <AnimatePresence mode="popLayout">
            {!hasStarted && (
              <motion.div
                key="welcome-hero"
                initial={{ opacity: 0, y: 14 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{
                  opacity: 0,
                  y: -24,
                  scale: 0.95,
                  filter: "blur(6px)",
                  transition: { duration: 0.28, ease: [0.22, 1, 0.36, 1] },
                }}
                transition={{ duration: 0.55, ease: [0.22, 1, 0.36, 1] }}
                className="mx-auto mb-7 flex w-full max-w-[600px] flex-col items-center px-4 text-center sm:px-6"
              >
                <div className="mb-5">
                  <AsciiLogo />
                </div>
                <motion.h1
                  initial={{ opacity: 0, y: 6, filter: "blur(4px)" }}
                  animate={{ opacity: 1, y: 0, filter: "blur(0px)" }}
                  transition={{
                    delay: 0.14,
                    duration: 0.48,
                    ease: [0.22, 1, 0.36, 1],
                  }}
                  className="text-[24px] sm:text-[28px] font-semibold tracking-[-0.02em] text-slate-900"
                >
                  Hi, I&apos;m Aiko.
                </motion.h1>
                <motion.p
                  initial={{ opacity: 0, y: 6 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{
                    delay: 0.22,
                    duration: 0.45,
                    ease: [0.22, 1, 0.36, 1],
                  }}
                  className="mt-1.5 text-[14.5px] text-slate-400"
                >
                  Ask me anything about DOST-SEI scholarships.
                </motion.p>
              </motion.div>
            )}
          </AnimatePresence>

          {/* Persistent Floating Composer (glides smoothly from center to bottom dock via layout spring) */}
          <motion.div
            layout="position"
            transition={{
              layout: { type: "spring", stiffness: 250, damping: 28, mass: 0.9 },
            }}
            className={`relative z-10 w-full px-4 sm:px-6 ${
              hasStarted
                ? "-mt-8 bg-gradient-to-t from-[#FBFBFD] via-[#FBFBFD]/94 to-transparent pb-3.5 pt-8 sm:pb-4"
                : ""
            }`}
          >
            <div
              className={`relative mx-auto w-full transition-[max-width] duration-500 ease-out ${
                hasStarted ? "max-w-[680px]" : "max-w-[600px]"
              }`}
            >
              {/* Floating Jump-to-Bottom Pill when user scrolls up */}
              <AnimatePresence>
                {hasStarted && showScrollDown && (
                  <motion.button
                    type="button"
                    onClick={() => {
                      scrollToBottom(true);
                    }}
                    initial={{ opacity: 0, y: 10, scale: 0.85 }}
                    animate={{ opacity: 1, y: 0, scale: 1 }}
                    exit={{ opacity: 0, y: 8, scale: 0.85 }}
                    whileHover={{ scale: 1.06 }}
                    whileTap={{ scale: 0.92 }}
                    transition={{
                      type: "spring",
                      stiffness: 380,
                      damping: 26,
                    }}
                    className="absolute -top-11 left-1/2 z-20 -translate-x-1/2 inline-flex h-8 w-8 items-center justify-center rounded-full border border-slate-200/90 bg-white/95 text-slate-600 shadow-md backdrop-blur-md hover:text-slate-950"
                    aria-label="Scroll to latest message"
                  >
                    <ArrowDown className="h-3.5 w-3.5" />
                  </motion.button>
                )}
              </AnimatePresence>

              <ChatComposer
                value={input}
                onChange={setInput}
                onSubmit={() => void handleSubmit()}
                onStop={handleStop}
                isSending={isSending}
                thinkingLevel={thinkingLevel}
                onThinkingLevelChange={handleThinkingLevelChange}
                placeholder={
                  hasStarted ? "Reply to Aiko..." : "Ask Aiko anything..."
                }
                autoFocus
              />

              <motion.p
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                transition={{ delay: 0.32, duration: 0.45 }}
                className="mt-2.5 text-center text-[11.5px] leading-snug text-slate-400/80 select-none"
              >
                Aiko is an AI and can make mistakes. Please double-check
                important details with official DOST-SEI sources.
              </motion.p>
            </div>
          </motion.div>

          {/* Bottom optical-centering spacer on welcome screen */}
          {!hasStarted && <div className="flex-[1.25]" aria-hidden="true" />}
        </main>

        {/* Slide-over Source Drawer (invisible unless a citation or source link is clicked) */}
        <AnimatePresence>
          {drawerOpen && drawerSources.length > 0 && (
            <>
              <motion.div
                key="drawer-backdrop"
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                transition={{ duration: 0.22 }}
                onClick={() => setDrawerOpen(false)}
                className="fixed inset-0 z-30 bg-slate-950/15 backdrop-blur-[2px]"
              />
              <motion.div
                key="drawer-panel"
                initial={{ x: "100%" }}
                animate={{ x: 0 }}
                exit={{ x: "100%" }}
                transition={{
                  type: "spring",
                  stiffness: 320,
                  damping: 34,
                  mass: 0.9,
                }}
                className="fixed inset-y-0 right-0 z-40 w-full max-w-[440px]"
              >
                <SourceDrawer
                  sources={drawerSources}
                  validCitations={drawerValidCitations}
                  highlightedIndex={highlightedSource}
                  highlightedIndices={highlightedCluster}
                  onClose={() => setDrawerOpen(false)}
                />
              </motion.div>
            </>
          )}
        </AnimatePresence>
      </div>
    </LayoutGroup>
  );
}
