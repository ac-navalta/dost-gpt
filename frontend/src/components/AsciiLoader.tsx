"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";

/**
 * Pure 7-bit ASCII 3x5 morphing starburst / mini-atom animation frames.
 * Strictly printable ASCII (0x20..0x7E) — inspired by Claude's iconic kinetic
 * starburst spinner paired with Aiko's atomic theme.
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
    "Polishing the details...",
  ],
  streaming: [
    "Writing...",
    "Composing reply...",
    "Drafting grounded answer...",
    "Weaving citations...",
    "Wrapping up...",
  ],
  default: [
    "Thinking...",
    "Percolating...",
    "Noodling...",
    "Orbiting ideas...",
    "Calibrating...",
    "Working on it...",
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
 * Claude-inspired pure-ASCII thinking & generating bubble with:
 * - Animated 3x5 pure-ASCII starburst/atom glyph
 * - Shimmering, stage-aware creative status phrases with smooth vertical roll
 * - Live ticking monospace timer (0.1s resolution)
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

  // Reset cycle cleanly whenever the active stage changes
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

  // Kinetic ASCII starburst cadence
  useEffect(() => {
    if (reducedMotion) return;
    const id = window.setInterval(() => {
      setFrame((f) => (f + 1) % STARBURST_FRAMES.length);
    }, 115);
    return () => window.clearInterval(id);
  }, [reducedMotion]);

  // Creative status phrase rotation (every 2.3s)
  useEffect(() => {
    const id = window.setInterval(() => {
      setVerbTick((t) => t + 1);
    }, 2300);
    return () => window.clearInterval(id);
  }, [effectiveStage]);

  // Live elapsed timer (100ms precision)
  useEffect(() => {
    setElapsedMs(Math.max(0, Date.now() - originTime));
    const id = window.setInterval(() => {
      setElapsedMs(Math.max(0, Date.now() - originTime));
    }, 100);
    return () => window.clearInterval(id);
  }, [originTime]);

  const activePhrase = useMemo(() => {
    const pool = STAGE_VERBS[effectiveStage] ?? STAGE_VERBS.default;
    // Show backend's live stage label first (when not yet streaming text), then playfully cycle
    if (!isWriting && normalizedBackendLabel && verbTick === 0) {
      return normalizedBackendLabel;
    }
    const offset = !isWriting && normalizedBackendLabel ? verbTick - 1 : verbTick;
    return pool[Math.abs(offset) % pool.length];
  }, [effectiveStage, isWriting, normalizedBackendLabel, verbTick]);

  return (
    <motion.div
      layout="position"
      initial={{ opacity: 0, y: 6, scale: 0.96, filter: "blur(4px)" }}
      animate={{ opacity: 1, y: 0, scale: 1, filter: "blur(0px)" }}
      exit={{
        opacity: 0,
        y: -4,
        scale: 0.97,
        height: 0,
        marginBottom: 0,
        overflow: "hidden",
        transition: { duration: 0.28, ease: [0.22, 1, 0.36, 1] },
      }}
      transition={{ duration: 0.32, ease: [0.22, 1, 0.36, 1] }}
      className="mb-3 select-none"
      aria-live="polite"
    >
      <div className="loader-bubble inline-flex items-center gap-2.5 rounded-2xl border border-slate-200/85 bg-white/90 px-3 py-1.5 shadow-[0_6px_22px_-10px_rgba(37,99,235,0.16),0_1px_2px_rgba(15,23,42,0.03)] backdrop-blur-md">
        {/* Pure 7-bit ASCII 3x5 kinetic starburst/atom */}
        <pre
          aria-hidden="true"
          className="w-[34px] shrink-0 text-center font-mono text-[8.5px] font-semibold leading-[1.05] text-blue-600"
        >
          {STARBURST_FRAMES[frame]}
        </pre>

        {/* Smooth vertically rolling shimmering status verb */}
        <div className="relative flex h-[20px] min-w-[116px] items-center overflow-hidden">
          <AnimatePresence mode="wait" initial={false}>
            <motion.span
              key={activePhrase}
              initial={{ opacity: 0, y: 7, filter: "blur(2px)" }}
              animate={{ opacity: 1, y: 0, filter: "blur(0px)" }}
              exit={{ opacity: 0, y: -7, filter: "blur(2px)" }}
              transition={{ duration: 0.24, ease: [0.22, 1, 0.36, 1] }}
              className="shimmer-text whitespace-nowrap text-[13px] font-medium tracking-[-0.01em]"
            >
              {activePhrase}
            </motion.span>
          </AnimatePresence>
        </div>

        {/* Hairline divider + live ticking timer */}
        <span
          aria-hidden="true"
          className="h-3 w-px shrink-0 bg-slate-200/90"
        />
        <span className="min-w-[36px] text-right font-mono text-[11.5px] font-medium tabular-nums text-slate-400">
          {formatElapsed(elapsedMs)}
        </span>
      </div>
    </motion.div>
  );
}
