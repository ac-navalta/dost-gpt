"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import {
  clamp,
  downsampleGrid,
  morphGrids,
  STEM_SCENES,
  type AsciiCell,
  type CellRole,
  type PointerState,
} from "@/components/asciiScenes";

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

const MINI_HOLD_SEC = 2.1;
const MINI_MORPH_SEC = 0.65;
const OPACITY_BUCKETS = [0.28, 0.52, 0.76, 1.0];
const IDLE_POINTER: PointerState = { x: 0, y: 0, active: false };

interface SpanRun {
  text: string;
  role: CellRole;
  opacity: number;
}

function groupMiniRow(line: AsciiCell[]): SpanRun[] {
  const runs: SpanRun[] = [];
  for (let i = 0; i < line.length; i++) {
    const cell = line[i];
    const role: CellRole = cell.char === " " ? "empty" : cell.role;
    const opacity =
      role === "empty"
        ? 1
        : OPACITY_BUCKETS[
            clamp(
              Math.round(cell.intensity * (OPACITY_BUCKETS.length - 1)),
              0,
              OPACITY_BUCKETS.length - 1,
            )
          ];
    const prev = runs[runs.length - 1];
    if (prev && prev.role === role && prev.opacity === opacity) {
      prev.text += cell.char;
    } else {
      runs.push({ text: cell.char, role, opacity });
    }
  }
  return runs;
}

function miniRoleClass(role: CellRole): string {
  switch (role) {
    case "bright":
      return "text-dost-500 font-bold";
    case "accent":
      return "text-sei-500";
    case "structure":
      return "text-neutral-900";
    case "dim":
      return "text-neutral-400";
    default:
      return "";
  }
}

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
 * Minimal, borderless waiting indicator featuring a miniaturized live 3D
 * pure-ASCII STEM sculpture (the exact same Atom -> Cell -> DNA -> ... loop
 * as Aiko's hero emblem) paired with quiet shimmering status text and a live timer.
 */
export function AsciiLoader({
  stage,
  label,
  isWriting = false,
  startedAt,
}: AsciiLoaderProps) {
  const fallbackStartRef = useRef<number>(startedAt ?? Date.now());
  const originTime = startedAt ?? fallbackStartRef.current;

  const [time, setTime] = useState(0);
  const [verbTick, setVerbTick] = useState(0);
  const [elapsedMs, setElapsedMs] = useState(() =>
    Math.max(0, Date.now() - originTime),
  );
  const [reducedMotion, setReducedMotion] = useState(false);

  const cycleRef = useRef({
    fromIdx: 0,
    toIdx: 1,
    morphProgress: 0,
    phaseElapsed: 0,
  });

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

  // Brisk 24fps miniature 3D STEM animation + morph cycle
  useEffect(() => {
    if (reducedMotion) {
      setTime(0.8);
      return;
    }

    let rafId = 0;
    let start: number | null = null;
    let lastRender = 0;
    const targetFrameMs = 1000 / 24;

    const tick = (now: number) => {
      if (start === null) {
        start = now;
        lastRender = now;
      }

      if (now - lastRender >= targetFrameMs) {
        const dt = Math.min((now - lastRender) / 1000, 0.08);
        const elapsed = ((now - start) / 1000) * 1.45; // slightly livelier spin at mini scale

        const c = cycleRef.current;
        if (c.morphProgress > 0) {
          c.morphProgress += dt / MINI_MORPH_SEC;
          if (c.morphProgress >= 1) {
            c.fromIdx = c.toIdx;
            c.toIdx = (c.fromIdx + 1) % STEM_SCENES.length;
            c.morphProgress = 0;
            c.phaseElapsed = 0;
          }
        } else {
          c.phaseElapsed += dt;
          if (c.phaseElapsed >= MINI_HOLD_SEC) {
            c.morphProgress = 0.001;
          }
        }

        setTime(elapsed);
        lastRender = now;
      }

      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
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

  const miniRowRuns = useMemo(() => {
    const c = cycleRef.current;
    const fromGrid = STEM_SCENES[c.fromIdx].render(time, IDLE_POINTER);
    const fullGrid =
      c.morphProgress > 0
        ? morphGrids(
            fromGrid,
            STEM_SCENES[c.toIdx].render(time, IDLE_POINTER),
            c.morphProgress,
            time,
          )
        : fromGrid;

    const mini = downsampleGrid(fullGrid, 21, 9);
    return mini.map(groupMiniRow);
  }, [time]);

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
      className="mb-2.5 flex items-center gap-2.5 select-none"
      aria-live="polite"
    >
      {/* Miniaturized live 3D pure-ASCII STEM sculpture (21x9 scaled cleanly to icon size) */}
      <div
        aria-hidden="true"
        className="relative flex h-[34px] w-[46px] shrink-0 items-center justify-center overflow-visible"
      >
        <pre className="origin-center scale-[0.58] font-mono text-[6px] leading-[1.04] tracking-[0.03em] text-center">
          {miniRowRuns.map((runs, rIdx) => (
            <div key={rIdx} className="whitespace-pre">
              {runs.map((run, idx) =>
                run.role === "empty" ? (
                  <React.Fragment key={idx}>{run.text}</React.Fragment>
                ) : (
                  <span
                    key={idx}
                    style={{ opacity: run.opacity }}
                    className={miniRoleClass(run.role)}
                  >
                    {run.text}
                  </span>
                ),
              )}
            </div>
          ))}
        </pre>
      </div>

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
