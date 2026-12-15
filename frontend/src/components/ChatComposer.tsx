"use client";

import React, { useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { ArrowUp, Square } from "lucide-react";

interface ChatComposerProps {
  value: string;
  onChange: (value: string) => void;
  onSubmit: () => void;
  onStop?: () => void;
  isSending: boolean;
  placeholder?: string;
  autoFocus?: boolean;
}

export function ChatComposer({
  value,
  onChange,
  onSubmit,
  onStop,
  isSending,
  placeholder = "Ask anything...",
  autoFocus = false,
}: ChatComposerProps) {
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const justSubmittedAtRef = useRef<number>(0);
  const [pulseKey, setPulseKey] = useState(0);

  const canSend = value.trim().length > 0 && !isSending;

  // Auto-resize textarea smoothly with content
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    const nextHeight = value ? Math.min(el.scrollHeight, 168) : 36;
    el.style.height = `${Math.max(36, nextHeight)}px`;
  }, [value]);

  useEffect(() => {
    if (autoFocus) {
      textareaRef.current?.focus();
    }
  }, [autoFocus]);

  function triggerSubmit() {
    if (!canSend) return;
    justSubmittedAtRef.current = performance.now();
    setPulseKey((k) => k + 1);
    onSubmit();
  }

  function handleChange(nextValue: string) {
    // Ignore stray newline emitted right after Enter-to-submit
    if (
      (nextValue === "\n" || nextValue === "\r\n") &&
      performance.now() - justSubmittedAtRef.current < 150
    ) {
      return;
    }
    onChange(nextValue);
  }

  function handleKeyDown(e: React.KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      triggerSubmit();
    }
  }

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        triggerSubmit();
      }}
      className="relative w-full"
    >
      <div className="relative flex items-end gap-2 rounded-[26px] border border-slate-200/90 bg-white/95 pl-5 pr-2.5 py-2.5 shadow-[0_10px_34px_-12px_rgba(15,23,42,0.09),0_2px_8px_-2px_rgba(15,23,42,0.04)] backdrop-blur-xl transition-all duration-300 focus-within:border-blue-500/35 focus-within:shadow-[0_14px_40px_-12px_rgba(37,99,235,0.18),0_0_0_4px_rgba(37,99,235,0.06)]">
        <textarea
          ref={textareaRef}
          rows={1}
          value={value}
          onChange={(e) => handleChange(e.target.value)}
          onKeyDown={handleKeyDown}
          placeholder={placeholder}
          aria-label="Message Aiko"
          className="max-h-[168px] min-h-[36px] flex-1 resize-none bg-transparent py-1.5 text-[15px] leading-[1.5] text-slate-900 placeholder:text-slate-400 focus:outline-none"
        />

        <div className="relative shrink-0 pb-0.5">
          {/* Expanding soft liquid ripple when a message launches */}
          <AnimatePresence>
            {pulseKey > 0 && (
              <motion.span
                key={pulseKey}
                aria-hidden="true"
                initial={{ scale: 0.7, opacity: 0.55 }}
                animate={{ scale: 1.9, opacity: 0 }}
                exit={{ opacity: 0 }}
                transition={{ duration: 0.52, ease: [0.22, 1, 0.36, 1] }}
                className="pointer-events-none absolute inset-0 rounded-full bg-blue-500/35"
              />
            )}
          </AnimatePresence>

          <AnimatePresence mode="wait" initial={false}>
            {isSending ? (
              <motion.button
                key="stop"
                type="button"
                onClick={onStop}
                initial={{ scale: 0.72, opacity: 0 }}
                animate={{ scale: 1, opacity: 1 }}
                exit={{ scale: 0.72, opacity: 0 }}
                whileHover={{ scale: 1.05 }}
                whileTap={{ scale: 0.9 }}
                transition={{ type: "spring", stiffness: 420, damping: 24 }}
                className="inline-flex h-9 w-9 items-center justify-center rounded-full bg-slate-900 text-white shadow-sm transition-colors hover:bg-slate-800"
                aria-label="Stop generating"
                title="Stop"
              >
                <Square className="h-3 w-3 fill-current" />
              </motion.button>
            ) : (
              <motion.button
                key="send"
                type="submit"
                disabled={!canSend}
                initial={{ scale: 0.8, opacity: 0 }}
                animate={{
                  scale: canSend ? 1 : 0.94,
                  opacity: 1,
                }}
                exit={{ scale: 0.72, opacity: 0 }}
                whileHover={canSend ? { scale: 1.06 } : undefined}
                whileTap={canSend ? { scale: 0.86 } : undefined}
                transition={{ type: "spring", stiffness: 460, damping: 24 }}
                className={`inline-flex h-9 w-9 items-center justify-center rounded-full transition-colors duration-200 ${
                  canSend
                    ? "bg-blue-600 text-white shadow-[0_6px_16px_-4px_rgba(37,99,235,0.55)] hover:bg-blue-700"
                    : "bg-slate-100 text-slate-300 cursor-default"
                }`}
                aria-label="Send message"
                title="Send"
              >
                <ArrowUp className="h-4 w-4 stroke-[2.25]" />
              </motion.button>
            )}
          </AnimatePresence>
        </div>
      </div>
    </form>
  );
}
