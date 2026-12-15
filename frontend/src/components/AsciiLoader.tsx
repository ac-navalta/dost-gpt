"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";

/**
 * Pure 7-bit ASCII 3x5 kinetic starburst / mini-atom animation frames.
 * Strictly printable ASCII (0x20..0x7E) — bare and weightless directly on the canvas.
 */
const STARBURST_FRAMES = [
  "  .  \n-(*)-\n  '  ",
  " \\ / \n  @  \n / \\ ",
  "  |  \n~ # ~\n  |  ",
  " / \\ \n  *  \n \\ / ",
  " .+. \n: O :\n '+' ",
  " \\ / \n  +  \n / \\ ",
  "  :  \n- @ -\n  :  ",
  " / \\ \n  o  \n \\ / ",
];

const STAGE_VERBS: Record<string, string[]> = {
  planning: [
    "Thinking...",
    "Pondering...",
    "Untangling your question...",
    "Connecting neurons...",
    "Mapping it out...",
  ],
  retrieving: [
    "Searching DOST-SEI docs...",
    "Spelunking official memos...",
    "Combing scholarship records...",
    "Sifting guidelines...",
    "Cross-checking circulars...",
  ],
  generating: [
    "Synthesizing...",
    "Crystallizing answer...",
    "Brewing a clear reply...",
    "Weaving citations...",
    "Polishing details...",
  ],
  streaming: [
    "Writing...",
    "Composing...",
    "Drafting answer...",
    "Weaving citations...",
    "Wrapping up...",
  ],
  default: [
    "Thinking...",
    "Percolating...",
    "Noodling...",
    "Orbiting ideas...",
    "Calibrating...",
    "Working...",
    "Connecting the dots...",
  ],
};

export function formatElapsed(ms: number): string {
  const safeMs = Math.max(0, ms);
  const seconds = safeMs / 1000;
  if (seconds < 60) {
    return `${seconds.toFixed(1)}s`;
  }
  const mins = Math.floor(seconds / 60);
  const remSecs = Math.floor(seconds % 60);
  return `${mins}m ${String(remSecs).padStart(2, "0")}s`;
}

function normalizeLabel(label?: string): string | null {
  if (!label) return null;
  const cleaned = label.trim().replace(/\u2026/g, "...");
  return cleaned.length > 0 ? cleaned : null;
}

interface AsciiLoaderProps {
  stage?: string;
  label?: string;
  isWriting?: boolean;
  startedAt?: number;
}

/**
 * Minimal, borderless pure-ASCII waiting indicator:
 * - Floating 3x5 pure-ASCII kinetic starburst directly on the canvas (no pill box)
 * - Soft, understated shimmering status phrase
 * - Quiet live monospace timer (0.1s resolution)
 */
export function AsciiLoader({
  stage,
  label,
  isWriting = false,
  startedAt,
}: AsciiLoaderProps) {
  const fallbackStartRef = useRef<number>(startedAt ?? Date.now());
  const originTime = startedAt ?? fallbackStartRef.current;

  const [frame, setFrame] = useState(0);
  const [verbTick, setVerbTick] = useState(0);
  const [elapsedMs, setElapsedMs] = useState(() =>
    Math.max(0, Date.now() - originTime),
  );
  const [reducedMotion, setReducedMotion] = useState(false);

  const effectiveStage = isWriting
    ? "streaming"
    : stage && STAGE_VERBS[stage]
      ? stage
      : "default";

  const normalizedBackendLabel = normalizeLabel(label);

  useEffect(() => {
    setVerbTick(0);
  }, [effectiveStage, normalizedBackendLabel]);

  useEffect(() => {
    const media = window.matchMedia("(prefers-reduced-motion: reduce)");
    setReducedMotion(media.matches);
    const onChange = (e: MediaQueryListEvent) => setReducedMotion(e.matches);
    media.addEventListener("change", onChange);
    return () => media.removeEventListener("change", onChange);
  }, []);

  useEffect(() => {
    if (reducedMotion) return;
    const id = window.setInterval(() => {
      setFrame((f) => (f + 1) % STARBURST_FRAMES.length);
    }, 115);
    return () => window.clearInterval(id);
  }, [reducedMotion]);

  useEffect(() => {
    const id = window.setInterval(() => {
      setVerbTick((t) => t + 1);
    }, 2300);
    return () => window.clearInterval(id);
  }, [effectiveStage]);

  useEffect(() => {
    setElapsedMs(Math.max(0, Date.now() - originTime));
    const id = window.setInterval(() => {
      setElapsedMs(Math.max(0, Date.now() - originTime));
    }, 100);
    return () => window.clearInterval(id);
  }, [originTime]);

  const activePhrase = useMemo(() => {
    const pool = STAGE_VERBS[effectiveStage] ?? STAGE_VERBS.default;
    if (!isWriting && normalizedBackendLabel && verbTick === 0) {
      return normalizedBackendLabel;
    }
    const offset = !isWriting && normalizedBackendLabel ? verbTick - 1 : verbTick;
    return pool[Math.abs(offset) % pool.length];
  }, [effectiveStage, isWriting, normalizedBackendLabel, verbTick]);

  return (
    <motion.div
      layout="position"
      initial={{ opacity: 0, y: 4 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{
        opacity: 0,
        y: -3,
        height: 0,
        marginBottom: 0,
        overflow: "hidden",
        transition: { duration: 0.24, ease: [0.22, 1, 0.36, 1] },
      }}
      transition={{ duration: 0.28, ease: [0.22, 1, 0.36, 1] }}
      className="mb-2.5 flex items-center gap-2 select-none"
      aria-live="polite"
    >
      {/* Bare pure-ASCII kinetic starburst directly on canvas */}
      <pre
        aria-hidden="true"
        className="w-[26px] shrink-0 text-center font-mono text-[7px] font-semibold leading-[1.02] text-blue-600/80"
      >
        {STARBURST_FRAMES[frame]}
      </pre>

      {/* Quiet, understated shimmering status verb */}
      <div className="relative flex h-[18px] items-center overflow-hidden">
        <AnimatePresence mode="wait" initial={false}>
          <motion.span
            key={activePhrase}
            initial={{ opacity: 0, y: 4 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -4 }}
            transition={{ duration: 0.14, ease: [0.22, 1, 0.36, 1] }}
            className="shimmer-text-subtle whitespace-nowrap text-[12.5px] font-normal tracking-[-0.005em]"
          >
            {activePhrase}
          </motion.span>
        </AnimatePresence>
      </div>

      {/* Whisper-quiet live timer */}
      <span className="font-mono text-[11px] font-normal tabular-nums text-slate-400/70">
        {formatElapsed(elapsedMs)}
      </span>
    </motion.div>
  );
}
