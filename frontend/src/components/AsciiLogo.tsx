"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import { motion } from "framer-motion";
import {
  applyBootReveal,
  applyCursorHighlight,
  clamp,
  morphGrids,
  STEM_SCENES,
  type AsciiCell,
  type CellRole,
  type PointerState,
} from "@/components/asciiScenes";

/**
 * High-Resolution True-3D Pure-ASCII STEM Morphing Hero Emblem for Aiko.
 *
 * Uses fine-grained 65x25 pure 7-bit ASCII (0x20..0x7E) rendered with run-length
 * span grouping for crisp 30fps performance:
 * - Cycles smoothly through 10 true-3D rotating STEM sculptures:
 *   Atom -> Cell -> DNA -> Protein -> Leaf -> Flask -> Microscope -> Telescope -> Rocket -> Math -> Atom
 * - Hover smoothly orbits the 3D camera + subtly illuminates nearby characters.
 * - Drag rotates freely in 3D with spring return; click morphs immediately to the next sculpture.
 * - Respects `prefers-reduced-motion`.
 */

const HOLD_SEC = 3.8;
const MORPH_SEC = 0.95;
const OPACITY_BUCKETS = [0.24, 0.44, 0.64, 0.84, 1.0];

interface CycleState {
  fromIdx: number;
  toIdx: number;
  morphProgress: number;
  phaseElapsed: number;
}

interface SpanRun {
  text: string;
  role: CellRole;
  opacity: number;
}

function bucketOpacity(intensity: number): number {
  const idx = clamp(
    Math.round(intensity * (OPACITY_BUCKETS.length - 1)),
    0,
    OPACITY_BUCKETS.length - 1,
  );
  return OPACITY_BUCKETS[idx];
}

function groupRowRuns(line: AsciiCell[]): SpanRun[] {
  const runs: SpanRun[] = [];
  for (let i = 0; i < line.length; i++) {
    const cell = line[i];
    const role: CellRole = cell.char === " " ? "empty" : cell.role;
    const opacity = role === "empty" ? 1 : bucketOpacity(cell.intensity);
    const prev = runs[runs.length - 1];
    if (prev && prev.role === role && prev.opacity === opacity) {
      prev.text += cell.char;
    } else {
      runs.push({ text: cell.char, role, opacity });
    }
  }
  return runs;
}

function roleClassName(role: CellRole): string {
  switch (role) {
    case "bright":
      return "text-dost-500 font-bold";
    case "accent":
      return "text-sei-500 font-medium";
    case "structure":
      return "text-neutral-950";
    case "dim":
      return "text-neutral-400";
    default:
      return "";
  }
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

  // Interactive 3D hover + drag orbit state with smooth velocity damping
  const targetPointerRef = useRef<PointerState>({ x: 0, y: 0, active: false });
  const smoothPointerRef = useRef<PointerState>({ x: 0, y: 0, active: false });
  const dragRef = useRef<{
    dragging: boolean;
    moved: boolean;
    startX: number;
    startY: number;
    baseOffsetX: number;
    baseOffsetY: number;
    offsetX: number;
    offsetY: number;
  }>({
    dragging: false,
    moved: false,
    startX: 0,
    startY: 0,
    baseOffsetX: 0,
    baseOffsetY: 0,
    offsetX: 0,
    offsetY: 0,
  });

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
    const targetFrameMs = 1000 / 30; // smooth 30fps 3D kinetic ASCII

    const tick = (now: number) => {
      if (start === null) {
        start = now;
        lastRender = now;
      }

      if (now - lastRender >= targetFrameMs) {
        const dt = Math.min((now - lastRender) / 1000, 0.08);
        const elapsed = (now - start) / 1000;

        // Spring-damped decay of drag offset once released
        if (!dragRef.current.dragging) {
          dragRef.current.offsetX *= 0.92;
          dragRef.current.offsetY *= 0.92;
        }

        const goalX = clamp(
          targetPointerRef.current.x + dragRef.current.offsetX,
          -2.4,
          2.4,
        );
        const goalY = clamp(
          targetPointerRef.current.y + dragRef.current.offsetY,
          -1.6,
          1.6,
        );

        smoothPointerRef.current.x +=
          (goalX - smoothPointerRef.current.x) * 0.16;
        smoothPointerRef.current.y +=
          (goalY - smoothPointerRef.current.y) * 0.16;
        smoothPointerRef.current.active = targetPointerRef.current.active;

        // Advance STEM morph cycle (pause auto-advance while user is actively dragging)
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
        } else if (!dragRef.current.dragging) {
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

  const rowRuns = useMemo(() => {
    const pointer = smoothPointerRef.current;
    const c = cycleRef.current;

    const fromGrid = STEM_SCENES[c.fromIdx].render(time, pointer);
    let grid = fromGrid;

    if (c.morphProgress > 0) {
      const toGrid = STEM_SCENES[c.toIdx].render(time, pointer);
      grid = morphGrids(fromGrid, toGrid, c.morphProgress, time);
    }

    grid = applyCursorHighlight(grid, pointer);
    grid = applyBootReveal(grid, reveal, time);

    return grid.map(groupRowRuns);
  }, [time, reveal]);

  function handlePointerDown(e: React.PointerEvent<HTMLDivElement>) {
    dragRef.current.dragging = true;
    dragRef.current.moved = false;
    dragRef.current.startX = e.clientX;
    dragRef.current.startY = e.clientY;
    dragRef.current.baseOffsetX = dragRef.current.offsetX;
    dragRef.current.baseOffsetY = dragRef.current.offsetY;
    e.currentTarget.setPointerCapture(e.pointerId);
  }

  function handlePointerMove(e: React.PointerEvent<HTMLDivElement>) {
    const rect = containerRef.current?.getBoundingClientRect();
    if (!rect) return;
    const nx = clamp(((e.clientX - rect.left) / rect.width - 0.5) * 2, -1, 1);
    const ny = clamp(((e.clientY - rect.top) / rect.height - 0.5) * 2, -1, 1);
    targetPointerRef.current = { x: nx, y: ny, active: true };

    if (dragRef.current.dragging) {
      const dx = e.clientX - dragRef.current.startX;
      const dy = e.clientY - dragRef.current.startY;
      if (Math.hypot(dx, dy) > 6) {
        dragRef.current.moved = true;
      }
      dragRef.current.offsetX = clamp(
        dragRef.current.baseOffsetX + dx / 65,
        -2.2,
        2.2,
      );
      dragRef.current.offsetY = clamp(
        dragRef.current.baseOffsetY + dy / 65,
        -1.4,
        1.4,
      );
    }
  }

  function handlePointerUp(e: React.PointerEvent<HTMLDivElement>) {
    if (dragRef.current.dragging) {
      dragRef.current.dragging = false;
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
      if (!dragRef.current.moved) {
        triggerNextMorph();
      }
    }
  }

  function handlePointerLeave() {
    if (!dragRef.current.dragging) {
      targetPointerRef.current = { x: 0, y: 0, active: false };
    }
  }

  function triggerNextMorph() {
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
      c.fromIdx = c.toIdx;
      c.toIdx = (c.fromIdx + 1) % STEM_SCENES.length;
      c.morphProgress = 0.001;
      setActiveLabel(STEM_SCENES[c.fromIdx].label);
    }
  }

  return (
    <motion.div
      ref={containerRef}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerUp}
      onPointerLeave={handlePointerLeave}
      initial={{ opacity: 0, scale: 0.92 }}
      animate={{ opacity: 1, scale: 1 }}
      transition={{ type: "spring", stiffness: 220, damping: 24 }}
      className="relative select-none cursor-grab active:cursor-grabbing py-1 touch-none"
      aria-label={`Aiko animated 3D pure-ASCII STEM emblem — ${activeLabel}`}
      title={`${activeLabel} (drag to rotate, click to morph)`}
      role="img"
    >
      {/* Subtle DOST Cyan + SEI Gold ambient glow behind the 3D ASCII sculpture */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 -z-10 mx-auto my-auto h-28 w-36 rounded-full bg-gradient-to-tr from-dost-500/[0.11] via-sei-500/[0.08] to-dost-500/[0.06] blur-2xl"
      />

      <pre className="font-mono text-[6.5px] sm:text-[7.5px] leading-[1.06] tracking-[0.04em] text-center">
        {rowRuns.map((runs, rIdx) => (
          <div key={rIdx} className="whitespace-pre">
            {runs.map((run, idx) =>
              run.role === "empty" ? (
                <React.Fragment key={idx}>{run.text}</React.Fragment>
              ) : (
                <span
                  key={idx}
                  style={{ opacity: run.opacity }}
                  className={roleClassName(run.role)}
                >
                  {run.text}
                </span>
              ),
            )}
          </div>
        ))}
      </pre>
    </motion.div>
  );
}
