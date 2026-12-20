"use client";

import React, { useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { ArrowUp, Brain, Square } from "lucide-react";
import type { ThinkingLevel } from "@/lib/types";

interface ThinkingStop {
  value: ThinkingLevel;
  label: string;
  shortLabel: string;
  description: string;
}

const THINKING_STOPS: readonly ThinkingStop[] = [
  {
    value: "minimal",
    label: "Minimal",
    shortLabel: "Min",
    description: "Near-instant replies with minimal internal reasoning.",
  },
  {
    value: "low",
    label: "Low",
    shortLabel: "Low",
    description: "Fast responses with light reasoning for simple questions.",
  },
  {
    value: "medium",
    label: "Medium",
    shortLabel: "Med",
    description: "Balanced speed, grounding, and structured output quality.",
  },
  {
    value: "high",
    label: "High",
    shortLabel: "High",
    description: "Deeper reasoning for multi-program comparisons and policies.",
  },
  {
    value: "xhigh",
    label: "XHigh",
    shortLabel: "XHigh",
    description: "Maximum reasoning depth; slower and uses more quota.",
  },
] as const;

interface ChatComposerProps {
  value: string;
  onChange: (value: string) => void;
  onSubmit: () => void;
  onStop?: () => void;
  isSending: boolean;
  thinkingLevel: ThinkingLevel;
  onThinkingLevelChange: (level: ThinkingLevel) => void;
  placeholder?: string;
  autoFocus?: boolean;
}

export function ChatComposer({
  value,
  onChange,
  onSubmit,
  onStop,
  isSending,
  thinkingLevel,
  onThinkingLevelChange,
  placeholder = "Ask anything...",
  autoFocus = false,
}: ChatComposerProps) {
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const justSubmittedAtRef = useRef<number>(0);
  const [pulseKey, setPulseKey] = useState(0);
  const [thinkingOpen, setThinkingOpen] = useState(false);

  const canSend = value.trim().length > 0 && !isSending;
  const activeIdx = Math.max(
    0,
    THINKING_STOPS.findIndex((s) => s.value === thinkingLevel),
  );
  const activeStop = THINKING_STOPS[activeIdx] ?? THINKING_STOPS[2];
  const progressPct = (activeIdx / (THINKING_STOPS.length - 1)) * 100;
  const isNonDefault = thinkingLevel !== "medium";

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

  useEffect(() => {
    if (!thinkingOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        setThinkingOpen(false);
      }
    };
    const onClickOutside = (e: MouseEvent) => {
      if (popoverRef.current && !popoverRef.current.contains(e.target as Node)) {
        setThinkingOpen(false);
      }
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("mousedown", onClickOutside);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("mousedown", onClickOutside);
    };
  }, [thinkingOpen]);

  function triggerSubmit() {
    if (!canSend) return;
    setThinkingOpen(false);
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
      <div className="relative flex items-end gap-1.5 rounded-[26px] border border-neutral-200/90 bg-white/95 pl-5 pr-2.5 py-2.5 shadow-[0_10px_34px_-12px_rgba(0,0,0,0.08),0_2px_8px_-2px_rgba(0,0,0,0.04)] backdrop-blur-xl transition-all duration-300 focus-within:border-dost-500/45 focus-within:shadow-[0_14px_40px_-12px_rgba(0,172,235,0.22),0_0_0_4px_rgba(0,172,235,0.08)]">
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

        {/* Compact Thinking Effort Popover Trigger */}
        <div ref={popoverRef} className="relative shrink-0 pb-0.5">
          <button
            type="button"
            onClick={() => setThinkingOpen((v) => !v)}
            aria-expanded={thinkingOpen}
            aria-haspopup="dialog"
            aria-label={`Thinking effort: ${activeStop.label}`}
            title={`Thinking effort: ${activeStop.label}`}
            className={`inline-flex h-9 items-center gap-1.5 rounded-full px-2.5 text-[12px] font-medium transition-colors duration-200 ${
              thinkingOpen || isNonDefault
                ? "bg-dost-50 text-dost-700 ring-1 ring-dost-200/80 hover:bg-dost-100/70"
                : "text-slate-500 hover:bg-slate-100 hover:text-slate-800"
            }`}
          >
            <Brain className="h-3.5 w-3.5 shrink-0" />
            <span className="hidden sm:inline">{activeStop.label}</span>
          </button>

          <AnimatePresence>
            {thinkingOpen && (
              <motion.div
                role="dialog"
                aria-label="Thinking effort"
                initial={{ opacity: 0, y: 6, scale: 0.96 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={{ opacity: 0, y: 4, scale: 0.96 }}
                transition={{ duration: 0.16, ease: [0.22, 1, 0.36, 1] }}
                className="absolute bottom-full right-0 z-30 mb-3 w-72 max-w-[calc(100vw-2rem)] rounded-2xl border border-slate-200/90 bg-white/95 p-3.5 shadow-[0_20px_50px_-20px_rgba(15,23,42,0.22)] backdrop-blur-xl"
              >
                <div className="mb-3 flex items-center justify-between">
                  <span className="text-[12.5px] font-semibold text-slate-900">
                    Thinking effort
                  </span>
                  <span className="rounded-full bg-dost-50 px-2 py-0.5 font-mono text-[11px] font-medium text-dost-700 ring-1 ring-dost-200/70">
                    {activeStop.label}
                  </span>
                </div>

                <input
                  type="range"
                  min={0}
                  max={THINKING_STOPS.length - 1}
                  step={1}
                  value={activeIdx}
                  onChange={(e) => {
                    const idx = Number(e.target.value);
                    const nextStop = THINKING_STOPS[idx];
                    if (nextStop) onThinkingLevelChange(nextStop.value);
                  }}
                  aria-label="Thinking effort level"
                  aria-valuetext={activeStop.label}
                  style={{
                    background: `linear-gradient(to right, #00aceb 0%, #00aceb ${progressPct}%, #e2e8f0 ${progressPct}%, #e2e8f0 100%)`,
                  }}
                  className="thinking-slider w-full cursor-pointer"
                />

                <div className="mt-2 grid grid-cols-5 gap-0.5">
                  {THINKING_STOPS.map((stop, idx) => {
                    const selected = idx === activeIdx;
                    return (
                      <button
                        key={stop.value}
                        type="button"
                        onClick={() => onThinkingLevelChange(stop.value)}
                        className={`rounded-md py-1 text-center text-[10.5px] transition-colors ${
                          selected
                            ? "font-semibold text-dost-700"
                            : "font-medium text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                        }`}
                      >
                        {stop.shortLabel}
                      </button>
                    );
                  })}
                </div>

                <p className="mt-2.5 border-t border-slate-100 pt-2 text-[11.5px] leading-snug text-slate-500">
                  {activeStop.description}
                </p>
              </motion.div>
            )}
          </AnimatePresence>
        </div>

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
                className="pointer-events-none absolute inset-0 rounded-full bg-dost-500/35"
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
                className="inline-flex h-9 w-9 items-center justify-center rounded-full bg-black text-white shadow-sm transition-colors hover:bg-neutral-800"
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
                    ? "bg-dost-500 text-white shadow-[0_6px_16px_-4px_rgba(0,172,235,0.55)] hover:bg-dost-600"
                    : "bg-neutral-100 text-neutral-300 cursor-default"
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
