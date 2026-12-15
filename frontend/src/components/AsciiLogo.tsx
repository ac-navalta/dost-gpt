"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import { motion } from "framer-motion";
import {
  applyBootReveal,
  clamp,
  morphGrids,
  STEM_SCENES,
} from "@/components/asciiScenes";

/**
 * Living Pure-ASCII STEM Morphing Hero Emblem for Aiko.
 *
 * Continuously animates and fluidly particle-morphs through 10 pure 7-bit ASCII
 * science, technology, engineering, and mathematics sculptures in an infinite loop:
 *   Atom -> Cell -> DNA -> Protein -> Leaf -> Flask -> Microscope -> Telescope -> Rocket -> Math -> Atom
 *
 * - Clicking the emblem smoothly triggers an immediate morph to the next sculpture.
 * - Pointer movement gently tilts the 3D/parallax perspective.
 * - Strictly printable 7-bit ASCII characters (0x20..0x7E) — zero Unicode glyphs.
 * - Respects `prefers-reduced-motion` (shows crisp static 3D Atom).
 */

const HOLD_SEC = 3.4;
const MORPH_SEC = 0.95;

interface CycleState {
  fromIdx: number;
  toIdx: number;
  morphProgress: number; // 0 = holding fromIdx, 0..1 = morphing to toIdx
  phaseElapsed: number;
}

export function AsciiLogo() {
  const [time, setTime] = useState(0);
  const [reveal, setReveal] = useState(0);
  const [reducedMotion, setReducedMotion] = useState(false);

  const cycleRef = useRef<CycleState>({
    fromIdx: 0,
    toIdx: 1,
    morphProgress: 0,
    phaseElapsed: 0,
  });
  const [activeLabel, setActiveLabel] = useState(STEM_SCENES[0].label);

  const targetPointerRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
  const smoothPointerRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
  const containerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const media = window.matchMedia("(prefers-reduced-motion: reduce)");
    setReducedMotion(media.matches);
    const onChange = (e: MediaQueryListEvent) => setReducedMotion(e.matches);
    media.addEventListener("change", onChange);
    return () => media.removeEventListener("change", onChange);
  }, []);

  useEffect(() => {
    if (reducedMotion) {
      setReveal(1);
      setTime(0.8);
      return;
    }

    let rafId = 0;
    let start: number | null = null;
    let lastRender = 0;
    const targetFrameMs = 1000 / 28; // crisp 28fps kinetic ASCII motion

    const tick = (now: number) => {
      if (start === null) {
        start = now;
        lastRender = now;
      }

      if (now - lastRender >= targetFrameMs) {
        const dt = Math.min((now - lastRender) / 1000, 0.08);
        const elapsed = (now - start) / 1000;

        // Smooth pointer parallax lerp
        smoothPointerRef.current.x +=
          (targetPointerRef.current.x - smoothPointerRef.current.x) * 0.14;
        smoothPointerRef.current.y +=
          (targetPointerRef.current.y - smoothPointerRef.current.y) * 0.14;

        // Advance STEM cycle state machine (hold -> particle morph -> next scene)
        const c = cycleRef.current;
        if (c.morphProgress > 0) {
          c.morphProgress += dt / MORPH_SEC;
          if (c.morphProgress >= 1) {
            c.fromIdx = c.toIdx;
            c.toIdx = (c.fromIdx + 1) % STEM_SCENES.length;
            c.morphProgress = 0;
            c.phaseElapsed = 0;
            setActiveLabel(STEM_SCENES[c.fromIdx].label);
          }
        } else {
          c.phaseElapsed += dt;
          if (c.phaseElapsed >= HOLD_SEC) {
            c.morphProgress = 0.001;
          }
        }

        setTime(elapsed);
        setReveal(clamp(elapsed / 0.85, 0, 1));
        lastRender = now;
      }

      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [reducedMotion]);

  const rows = useMemo(() => {
    const pointer = smoothPointerRef.current;
    const c = cycleRef.current;

    const fromGrid = STEM_SCENES[c.fromIdx].render(time, pointer);
    let grid = fromGrid;

    if (c.morphProgress > 0) {
      const toGrid = STEM_SCENES[c.toIdx].render(time, pointer);
      grid = morphGrids(fromGrid, toGrid, c.morphProgress, time);
    }

    return applyBootReveal(grid, reveal, time);
  }, [time, reveal]);

  function handlePointerMove(e: React.PointerEvent<HTMLDivElement>) {
    const rect = containerRef.current?.getBoundingClientRect();
    if (!rect) return;
    const x = clamp(((e.clientX - rect.left) / rect.width - 0.5) * 2, -1, 1);
    const y = clamp(((e.clientY - rect.top) / rect.height - 0.5) * 2, -1, 1);
    targetPointerRef.current = { x, y };
  }

  function handlePointerLeave() {
    targetPointerRef.current = { x: 0, y: 0 };
  }

  function handleClickAdvance() {
    if (reducedMotion) {
      const next = (cycleRef.current.fromIdx + 1) % STEM_SCENES.length;
      cycleRef.current.fromIdx = next;
      cycleRef.current.toIdx = (next + 1) % STEM_SCENES.length;
      setActiveLabel(STEM_SCENES[next].label);
      setTime((t) => t + 0.01);
      return;
    }

    const c = cycleRef.current;
    if (c.morphProgress === 0) {
      c.morphProgress = 0.001;
      c.phaseElapsed = HOLD_SEC;
    } else {
      // If clicked mid-morph, smoothly advance target by one
      c.fromIdx = c.toIdx;
      c.toIdx = (c.fromIdx + 1) % STEM_SCENES.length;
      c.morphProgress = 0.001;
      setActiveLabel(STEM_SCENES[c.fromIdx].label);
    }
  }

  return (
    <motion.div
      ref={containerRef}
      onPointerMove={handlePointerMove}
      onPointerLeave={handlePointerLeave}
      onClick={handleClickAdvance}
      initial={{ opacity: 0, scale: 0.92 }}
      animate={{ opacity: 1, scale: 1 }}
      whileTap={{ scale: 0.97 }}
      transition={{ type: "spring", stiffness: 220, damping: 24 }}
      className="relative select-none cursor-pointer py-1"
      aria-label={`Aiko animated pure-ASCII STEM emblem — ${activeLabel}`}
      title={`${activeLabel} (click to morph)`}
      role="img"
    >
      {/* Subtle ambient halo behind the ASCII sculpture */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 -z-10 mx-auto my-auto h-24 w-28 rounded-full bg-blue-500/[0.08] blur-2xl"
      />

      <pre className="font-mono text-[10px] sm:text-[11.5px] leading-[1.12] tracking-[0.06em] text-center">
        {rows.map((line, rIdx) => (
          <div key={rIdx} className="whitespace-pre">
            {line.map((cell, cIdx) => {
              if (cell.role === "empty" || cell.char === " ") {
                return <span key={cIdx}> </span>;
              }

              let colorClass = "text-slate-600";
              if (cell.role === "bright") {
                colorClass = "text-blue-600 font-bold";
              } else if (cell.role === "accent") {
                colorClass = "text-blue-500 font-medium";
              } else if (cell.role === "structure") {
                colorClass = "text-slate-800";
              } else if (cell.role === "dim") {
                colorClass = "text-slate-400";
              }

              return (
                <span
                  key={cIdx}
                  style={{ opacity: cell.intensity }}
                  className={colorClass}
                >
                  {cell.char}
                </span>
              );
            })}
          </div>
        ))}
      </pre>
    </motion.div>
  );
}
