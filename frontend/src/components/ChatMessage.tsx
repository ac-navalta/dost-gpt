"use client";

import React, { useEffect, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { BookOpen, Check, Copy, ThumbsDown, ThumbsUp } from "lucide-react";
import { AsciiLoader, formatElapsed } from "@/components/AsciiLoader";
import { MarkdownMessage } from "@/components/MarkdownMessage";
import { useSmoothStream } from "@/hooks/useSmoothStream";
import { toCopyableText } from "@/lib/openui/parser";
import type { UIMessage } from "@/lib/types";

interface ChatMessageProps {
  message: UIMessage;
  onOpenSources: (
    msg: UIMessage,
    citeIdx?: number | null,
    cluster?: number[],
  ) => void;
  onFeedback: (msgId: string, traceId: string, vote: -1 | 1) => void;
  onPromptSelect?: (prompt: string) => void;
}

/**
 * User message rendered as a tactile liquid blob that arcs smoothly upward
 * from the composer with organic squash-and-stretch physics and a soft sheen.
 */
function UserBlobMessage({ content }: { content: string }) {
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
      className="flex justify-end"
    >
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
        className="relative max-w-[85%] sm:max-w-[78%] overflow-hidden bg-gradient-to-br from-[#2563EB] to-[#1D4ED8] px-4 py-2.5 sm:px-[18px] sm:py-3 text-white shadow-[0_10px_28px_-10px_rgba(37,99,235,0.48),inset_0_1px_0_rgba(255,255,255,0.22)]"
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
          {content}
        </p>
      </motion.div>
    </motion.div>
  );
}

/**
 * Assistant message rendered cleanly directly on the canvas with adaptive
 * word-paced fluid streaming and whisper-quiet actions that stay out of the way.
 */
function AssistantStreamMessage({
  message,
  onOpenSources,
  onFeedback,
  onPromptSelect,
}: ChatMessageProps) {
  const [copied, setCopied] = useState(false);
  const [finalElapsedMs, setFinalElapsedMs] = useState<number | null>(null);
  const { displayedText, isAnimating } = useSmoothStream(
    message.content,
    Boolean(message.isStreaming),
  );

  const hasText = displayedText.length > 0;
  const isBusy = Boolean(message.isStreaming) || isAnimating;
  const showFooter = !isBusy && !message.isError && hasText;
  const sourceCount =
    message.validCitations && message.validCitations.length > 0
      ? message.validCitations.length
      : (message.sources?.length ?? 0);

  // Capture final elapsed duration the moment streaming finishes
  useEffect(() => {
    if (!isBusy && finalElapsedMs === null) {
      if (typeof message.totalMs === "number" && message.totalMs > 0) {
        setFinalElapsedMs(message.totalMs);
      } else if (typeof message.startedAt === "number") {
        setFinalElapsedMs(Math.max(0, Date.now() - message.startedAt));
      }
    }
  }, [isBusy, finalElapsedMs, message.totalMs, message.startedAt]);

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
        {/* Claude-style pure-ASCII thinking & generating bubble with live timer */}
        <AnimatePresence initial={false}>
          {isBusy && !message.isError && (
            <AsciiLoader
              key="ascii-loader"
              stage={message.statusStage}
              label={message.statusLabel}
              isWriting={hasText}
              startedAt={message.startedAt}
            />
          )}
        </AnimatePresence>

        {message.isError ? (
          <motion.p
            key="error"
            initial={{ opacity: 0, y: 4 }}
            animate={{ opacity: 1, y: 0 }}
            className="text-[14.5px] leading-relaxed text-rose-600/90"
          >
            {displayedText}
          </motion.p>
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
    return <UserBlobMessage content={props.message.content} />;
  }
  return <AssistantStreamMessage {...props} />;
}
