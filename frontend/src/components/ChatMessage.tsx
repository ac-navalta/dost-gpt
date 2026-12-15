"use client";

import React, { useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import {
  BookOpen,
  Check,
  Copy,
  Link2,
  Pencil,
  RotateCcw,
  ThumbsDown,
  ThumbsUp,
} from "lucide-react";
import { AsciiLoader, formatElapsed } from "@/components/AsciiLoader";
import { MarkdownMessage } from "@/components/MarkdownMessage";
import { useSmoothStream } from "@/hooks/useSmoothStream";
import { toCopyableText } from "@/lib/openui/parser";
import type { UIMessage } from "@/lib/types";

interface ChatMessageProps {
  message: UIMessage;
  isBusyGlobal?: boolean;
  onOpenSources: (
    msg: UIMessage,
    citeIdx?: number | null,
    cluster?: number[],
  ) => void;
  onFeedback: (msgId: string, traceId: string, vote: -1 | 1) => void;
  onPromptSelect?: (prompt: string) => void;
  onRetry?: (msgId: string) => void;
  onEdit?: (msgId: string, newContent: string) => void;
}

/**
 * User message rendered as a tactile liquid blob with whisper-quiet Edit, Copy,
 * and Share (?q=) actions revealed on hover/focus.
 */
function UserBlobMessage({
  message,
  isBusyGlobal,
  onEdit,
}: {
  message: UIMessage;
  isBusyGlobal?: boolean;
  onEdit?: (msgId: string, newContent: string) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(message.content);
  const [copied, setCopied] = useState(false);
  const [shared, setShared] = useState(false);
  const editAreaRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    if (!editing) return;
    const el = editAreaRef.current;
    if (!el) return;
    el.focus();
    el.setSelectionRange(el.value.length, el.value.length);
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 180)}px`;
  }, [editing]);

  function startEdit() {
    if (isBusyGlobal) return;
    setDraft(message.content);
    setEditing(true);
  }

  function submitEdit() {
    const cleaned = draft.trim();
    if (!cleaned || isBusyGlobal) return;
    setEditing(false);
    onEdit?.(message.id, cleaned);
  }

  async function handleCopyPrompt() {
    try {
      await navigator.clipboard.writeText(message.content);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      // Clipboard unavailable
    }
  }

  async function handleShareLink() {
    if (typeof window === "undefined") return;
    try {
      const shareUrl = `${window.location.origin}/?q=${encodeURIComponent(
        message.content.slice(0, 500),
      )}`;
      await navigator.clipboard.writeText(shareUrl);
      setShared(true);
      window.setTimeout(() => setShared(false), 1800);
    } catch {
      // Clipboard unavailable
    }
  }

  if (editing) {
    return (
      <motion.div
        layout="position"
        initial={{ opacity: 0.9, scale: 0.98 }}
        animate={{ opacity: 1, scale: 1 }}
        className="flex justify-end"
      >
        <div className="w-full max-w-[90%] sm:max-w-[82%] rounded-2xl border border-dost-200 bg-white p-3 shadow-[0_12px_30px_-14px_rgba(0,172,235,0.28)]">
          <textarea
            ref={editAreaRef}
            value={draft}
            maxLength={1500}
            rows={2}
            onChange={(e) => {
              setDraft(e.target.value);
              e.target.style.height = "auto";
              e.target.style.height = `${Math.min(e.target.scrollHeight, 180)}px`;
            }}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.preventDefault();
                setEditing(false);
              } else if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                submitEdit();
              }
            }}
            aria-label="Edit your message"
            className="w-full resize-none bg-transparent text-[15px] leading-[1.55] text-slate-900 placeholder:text-slate-400 focus:outline-none"
          />
          <div className="mt-2 flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={() => setEditing(false)}
              className="rounded-full px-3 py-1 text-[12px] font-medium text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-800"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={!draft.trim() || isBusyGlobal}
              onClick={submitEdit}
              className="rounded-full bg-dost-600 px-3.5 py-1 text-[12px] font-medium text-white shadow-sm transition-all hover:bg-dost-700 active:scale-95 disabled:opacity-45"
            >
              Save &amp; Send
            </button>
          </div>
        </div>
      </motion.div>
    );
  }

  return (
    <motion.div
      layout="position"
      initial={{
        opacity: 0,
        y: 44,
        x: 16,
      }}
      animate={{
        opacity: 1,
        y: 0,
        x: 0,
      }}
      transition={{
        y: { type: "spring", stiffness: 280, damping: 24, mass: 0.82 },
        x: { type: "spring", stiffness: 260, damping: 24, mass: 0.85 },
        opacity: { duration: 0.18, ease: "easeOut" },
        layout: { type: "spring", stiffness: 320, damping: 32 },
      }}
      className="group flex items-center justify-end gap-1.5"
    >
      {/* Whisper-quiet user turn actions */}
      <div className="flex shrink-0 items-center gap-0.5 opacity-40 transition-opacity duration-150 sm:opacity-0 sm:group-hover:opacity-100 focus-within:opacity-100">
        {onEdit && (
          <button
            type="button"
            disabled={isBusyGlobal}
            onClick={startEdit}
            className="inline-flex h-7 w-7 items-center justify-center rounded-full text-slate-400 transition-all hover:bg-slate-200/70 hover:text-slate-700 active:scale-90 disabled:opacity-35"
            aria-label="Edit message"
            title="Edit & resend"
          >
            <Pencil className="h-3.5 w-3.5" />
          </button>
        )}
        <button
          type="button"
          onClick={() => void handleCopyPrompt()}
          className="inline-flex h-7 w-7 items-center justify-center rounded-full text-slate-400 transition-all hover:bg-slate-200/70 hover:text-slate-700 active:scale-90"
          aria-label="Copy message"
          title="Copy"
        >
          {copied ? (
            <Check className="h-3.5 w-3.5 text-emerald-600" />
          ) : (
            <Copy className="h-3.5 w-3.5" />
          )}
        </button>
        <button
          type="button"
          onClick={() => void handleShareLink()}
          className="inline-flex h-7 w-7 items-center justify-center rounded-full text-slate-400 transition-all hover:bg-slate-200/70 hover:text-slate-700 active:scale-90"
          aria-label="Copy shareable link to this question"
          title={shared ? "Link copied" : "Share question link"}
        >
          {shared ? (
            <Check className="h-3.5 w-3.5 text-emerald-600" />
          ) : (
            <Link2 className="h-3.5 w-3.5" />
          )}
        </button>
      </div>

      <motion.div
        style={{ transformOrigin: "88% 95%" }}
        initial={{
          scaleX: 0.78,
          scaleY: 1.2,
          borderRadius: "28px 28px 8px 28px",
          filter: "blur(3px)",
        }}
        animate={{
          scaleX: [0.78, 1.04, 0.99, 1],
          scaleY: [1.2, 0.94, 1.015, 1],
          borderRadius: [
            "28px 28px 8px 28px",
            "20px 25px 7px 22px",
            "22px 22px 6px 22px",
          ],
          filter: ["blur(3px)", "blur(0px)", "blur(0px)"],
        }}
        transition={{
          duration: 0.56,
          times: [0, 0.48, 0.78, 1],
          ease: [0.22, 1, 0.36, 1],
        }}
        className="relative max-w-[82%] sm:max-w-[76%] overflow-hidden bg-gradient-to-br from-[#009CD6] to-[#0077A8] px-4 py-2.5 sm:px-[18px] sm:py-3 text-white shadow-[0_10px_28px_-10px_rgba(0,156,214,0.48),inset_0_1px_0_rgba(255,255,255,0.24)]"
      >
        {/* Soft one-shot liquid specular sheen as the blob lands */}
        <motion.span
          aria-hidden="true"
          initial={{ x: "-130%", opacity: 0 }}
          animate={{ x: "150%", opacity: [0, 0.55, 0] }}
          transition={{ duration: 0.72, delay: 0.08, ease: [0.22, 1, 0.36, 1] }}
          className="pointer-events-none absolute inset-y-0 -left-1/3 w-2/3 -skew-x-12 bg-gradient-to-r from-transparent via-white/30 to-transparent"
        />

        <p className="relative text-[15px] leading-[1.58] tracking-[-0.005em] whitespace-pre-wrap break-words">
          {message.content}
        </p>
      </motion.div>
    </motion.div>
  );
}

/**
 * Assistant message rendered cleanly directly on the canvas with adaptive
 * word-paced fluid streaming and whisper-quiet actions (Try Again, Regenerate,
 * Copy, Sources, Feedback).
 */
function AssistantStreamMessage({
  message,
  isBusyGlobal,
  onOpenSources,
  onFeedback,
  onPromptSelect,
  onRetry,
}: ChatMessageProps) {
  const [copied, setCopied] = useState(false);
  const [finalElapsedMs, setFinalElapsedMs] = useState<number | null>(null);
  const isGenerating = Boolean(message.isStreaming);
  const { displayedText, isAnimating } = useSmoothStream(
    message.content,
    isGenerating,
    Boolean(message.isError),
  );

  const hasText = displayedText.length > 0;
  const isStoppedEmpty = !isGenerating && !isAnimating && !message.isError && !hasText;
  const showFooter = !isGenerating && !isAnimating && !message.isError && hasText;
  const sourceCount =
    message.validCitations && message.validCitations.length > 0
      ? message.validCitations.length
      : (message.sources?.length ?? 0);

  // Capture generation elapsed duration the moment the model finishes generating
  useEffect(() => {
    if (isGenerating) {
      setFinalElapsedMs(null);
      return;
    }
    if (finalElapsedMs === null) {
      if (typeof message.totalMs === "number" && message.totalMs > 0) {
        setFinalElapsedMs(message.totalMs);
      } else if (typeof message.startedAt === "number") {
        setFinalElapsedMs(Math.max(0, Date.now() - message.startedAt));
      }
    }
  }, [isGenerating, finalElapsedMs, message.totalMs, message.startedAt]);

  async function handleCopy() {
    if (!message.content) return;
    try {
      await navigator.clipboard.writeText(toCopyableText(message.content));
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      // Clipboard unavailable
    }
  }

  return (
    <motion.div
      layout="position"
      initial={{ opacity: 0, y: 12 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{
        duration: 0.36,
        ease: [0.22, 1, 0.36, 1],
        layout: { type: "spring", stiffness: 320, damping: 34 },
      }}
      className="group flex flex-col items-start"
    >
      <div className="w-full max-w-full">
        {/* Bare pure-ASCII waiting indicator while the model thinks & generates */}
        <AnimatePresence initial={false}>
          {isGenerating && !message.isError && (
            <AsciiLoader
              key="ascii-loader"
              stage={message.statusStage}
              label={message.statusLabel}
              isWriting={message.content.length > 0}
              startedAt={message.startedAt}
            />
          )}
        </AnimatePresence>

        {message.isError ? (
          <motion.div
            key="error"
            initial={{ opacity: 0, y: 4 }}
            animate={{ opacity: 1, y: 0 }}
            className="space-y-2.5"
          >
            <p className="text-[14.5px] leading-relaxed text-rose-600/90">
              {displayedText}
            </p>
            {onRetry && (
              <button
                type="button"
                disabled={isBusyGlobal}
                onClick={() => onRetry(message.id)}
                className="inline-flex items-center gap-1.5 rounded-full border border-neutral-200/90 bg-white px-3 py-1.5 text-[12.5px] font-medium text-neutral-700 shadow-sm transition-all hover:border-dost-400 hover:bg-dost-50/70 hover:text-dost-700 active:scale-95 disabled:opacity-45"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                <span>Try again</span>
              </button>
            )}
          </motion.div>
        ) : isStoppedEmpty ? (
          <motion.div
            key="stopped"
            initial={{ opacity: 0, y: 4 }}
            animate={{ opacity: 1, y: 0 }}
            className="flex items-center gap-2.5 text-[13.5px] text-slate-400"
          >
            <span>Response stopped.</span>
            {onRetry && (
              <button
                type="button"
                disabled={isBusyGlobal}
                onClick={() => onRetry(message.id)}
                className="inline-flex items-center gap-1.5 rounded-full border border-neutral-200/90 bg-white px-2.5 py-1 text-[12px] font-medium text-neutral-600 transition-all hover:border-dost-400 hover:text-dost-700 active:scale-95 disabled:opacity-45"
              >
                <RotateCcw className="h-3 w-3" />
                <span>Try again</span>
              </button>
            )}
          </motion.div>
        ) : (
          hasText && (
            <motion.div
              key="markdown"
              initial={{ opacity: 0, y: 4 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.24, ease: [0.22, 1, 0.36, 1] }}
            >
              <MarkdownMessage
                content={displayedText}
                isStreaming={isAnimating}
                onCitationClick={(idx, cluster) =>
                  onOpenSources(message, idx, cluster)
                }
                onPromptSelect={onPromptSelect}
              />
            </motion.div>
          )
        )}

        {/* Whisper-quiet utility actions revealed gently after streaming finishes */}
        {showFooter && (
          <motion.div
            initial={{ opacity: 0, y: 4 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.28, ease: [0.22, 1, 0.36, 1] }}
            className="mt-2.5 flex items-center gap-1.5 text-slate-400"
          >
            {sourceCount > 0 && (
              <button
                type="button"
                onClick={() => onOpenSources(message, null)}
                className="inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[12px] font-medium text-slate-500 transition-all duration-200 hover:bg-slate-200/60 hover:text-slate-800 active:scale-95"
              >
                <BookOpen className="h-3 w-3" />
                <span>
                  {sourceCount} {sourceCount === 1 ? "source" : "sources"}
                </span>
              </button>
            )}

            {finalElapsedMs !== null && finalElapsedMs >= 100 && (
              <span className="px-1 font-mono text-[11px] tabular-nums text-slate-400/75 select-none">
                {formatElapsed(finalElapsedMs)}
              </span>
            )}

            <div className="flex items-center gap-0.5 opacity-60 transition-opacity duration-200 group-hover:opacity-100 focus-within:opacity-100">
              <button
                type="button"
                onClick={() => void handleCopy()}
                className="inline-flex h-7 w-7 items-center justify-center rounded-full text-slate-400 transition-all duration-150 hover:bg-slate-200/60 hover:text-slate-700 active:scale-90"
                aria-label="Copy response"
                title="Copy"
              >
                {copied ? (
                  <Check className="h-3.5 w-3.5 text-emerald-600" />
                ) : (
                  <Copy className="h-3.5 w-3.5" />
                )}
              </button>

              {onRetry && (
                <button
                  type="button"
                  disabled={isBusyGlobal}
                  onClick={() => onRetry(message.id)}
                  className="inline-flex h-7 w-7 items-center justify-center rounded-full text-slate-400 transition-all duration-150 hover:bg-slate-200/60 hover:text-slate-700 active:scale-90 disabled:opacity-35"
                  aria-label="Regenerate response"
                  title="Try again"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                </button>
              )}

              {message.traceId && (
                <>
                  <button
                    type="button"
                    onClick={() => onFeedback(message.id, message.traceId!, 1)}
                    className={`inline-flex h-7 w-7 items-center justify-center rounded-full transition-all duration-150 hover:bg-slate-200/60 active:scale-90 ${
                      message.feedback === 1
                        ? "text-emerald-600"
                        : "text-slate-400 hover:text-slate-700"
                    }`}
                    aria-label="Helpful response"
                    title="Helpful"
                  >
                    <ThumbsUp className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => onFeedback(message.id, message.traceId!, -1)}
                    className={`inline-flex h-7 w-7 items-center justify-center rounded-full transition-all duration-150 hover:bg-slate-200/60 active:scale-90 ${
                      message.feedback === -1
                        ? "text-rose-500"
                        : "text-slate-400 hover:text-slate-700"
                    }`}
                    aria-label="Unhelpful response"
                    title="Not helpful"
                  >
                    <ThumbsDown className="h-3.5 w-3.5" />
                  </button>
                </>
              )}
            </div>
          </motion.div>
        )}
      </div>
    </motion.div>
  );
}

export function ChatMessage(props: ChatMessageProps) {
  if (props.message.role === "user") {
    return (
      <UserBlobMessage
        message={props.message}
        isBusyGlobal={props.isBusyGlobal}
        onEdit={props.onEdit}
      />
    );
  }
  return <AssistantStreamMessage {...props} />;
}
