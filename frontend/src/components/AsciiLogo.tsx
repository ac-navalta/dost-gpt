"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import { motion } from "framer-motion";

/**
 * Living ASCII Orbital Crest inspired by DOST's four-ring emblem.
 *
 * Uses a real-time signed-distance orbital field mapped onto crisp monospace
 * characters:
 * - On boot, characters smoothly decode from soft shimmer noise into the crest.
 * - While idle, a subtle luminous wave breathes and orbits through the glyphs.
 * - Pointer hover sends a delicate ripple across nearby characters.
 * - Automatically respects `prefers-reduced-motion`.
 */

const COLS = 29;
const ROWS = 11;

// Ordered density ramp from faint space to crisp core sparkle
const RAMP = [" ", "·", "·", ":", "+", "*", "◦", "○", "◎", "✦"];
const DECODE_GLYPHS = ["·", ":", "+", "*", "◦", "○", "/", "\\", "-", "~"];

interface CellData {
  char: string;
  intensity: number; // 0..1
  isAccent: boolean;
}

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

function evaluateField(
  col: number,
  row: number,
  time: number,
  reveal: number,
  pointer: { x: number; y: number } | null,
): CellData {
  // Normalized coordinates centered at (0, 0), corrected for monospace aspect ratio (~0.52)
  const nx = ((col - (COLS - 1) / 2) / ((COLS - 1) / 2)) * 1.45;
  const ny = ((row - (ROWS - 1) / 2) / ((ROWS - 1) / 2)) * 1.15;

  const r = Math.hypot(nx, ny);
  const angle = Math.atan2(ny, nx);

  // Subtle slow rotation for the four interlocking orbital lobes (DOST-inspired crest)
  const rot = time * 0.42;
  const cosR = Math.cos(rot);
  const sinR = Math.sin(rot);
  const rx = nx * cosR - ny * sinR;
  const ry = nx * sinR + ny * cosR;

  // 4 interlocking circle centers at (±0.42, 0) and (0, ±0.42)
  const offset = 0.43 + Math.sin(time * 1.3) * 0.03;
  const ringRadius = 0.47;
  const d1 = Math.abs(Math.hypot(rx - offset, ry) - ringRadius);
  const d2 = Math.abs(Math.hypot(rx + offset, ry) - ringRadius);
  const d3 = Math.abs(Math.hypot(rx, ry - offset) - ringRadius);
  const d4 = Math.abs(Math.hypot(rx, ry + offset) - ringRadius);
  const minRingDist = Math.min(d1, d2, d3, d4);

  // Crisp ring glow
  const ringField = Math.exp(-Math.pow(minRingDist / 0.145, 2));

  // Center luminous core
  const coreField = Math.exp(-Math.pow(r / 0.24, 2)) * (0.85 + 0.15 * Math.sin(time * 2.2));

  // Orbiting highlight pulse sweeping gently around the crest
  const orbitWave = 0.5 + 0.5 * Math.cos(angle * 2 - time * 1.85);
  const shimmer = 0.72 + 0.28 * orbitWave;

  // Interactive pointer ripple
  let hoverBoost = 0;
  if (pointer) {
    const dx = nx - pointer.x;
    const dy = ny - pointer.y;
    const pd = Math.hypot(dx, dy);
    hoverBoost = Math.exp(-Math.pow(pd / 0.42, 2)) * 0.45;
  }

  let raw = Math.max(ringField * shimmer, coreField) + hoverBoost * (ringField + 0.25);

  // Clip faint outer corners so silhouette stays airy & sculpted
  const radialFade = clamp(1 - Math.max(0, r - 0.92) / 0.36, 0, 1);
  raw *= radialFade;

  // Boot-up center-outward decode reveal
  const distNorm = clamp(r / 1.15, 0, 1);
  const cellReveal = clamp((reveal * 1.45 - distNorm * 0.65) / 0.45, 0, 1);

  if (cellReveal <= 0.02 || raw < 0.12) {
    return { char: " ", intensity: 0, isAccent: false };
  }

  const intensity = clamp(raw * cellReveal, 0, 1);

  // During decode phase, briefly cycle ASCII glyphs before locking to field density
  let char: string;
  if (cellReveal < 0.85) {
    const hash = Math.abs(
      Math.floor(Math.sin(col * 12.9898 + row * 78.233 + Math.floor(time * 16)) * 43758.5453),
    );
    char = DECODE_GLYPHS[hash % DECODE_GLYPHS.length];
  } else {
    const idx = clamp(Math.floor(intensity * (RAMP.length - 1)), 0, RAMP.length - 1);
    char = RAMP[idx];
  }

  // Highlight core and orbital peak in DOST cobalt accent
  const isAccent = coreField > 0.46 || (ringField > 0.72 && orbitWave > 0.76) || hoverBoost > 0.22;

  return { char, intensity, isAccent };
}

export function AsciiLogo() {
  const [time, setTime] = useState(0);
  const [reveal, setReveal] = useState(0);
  const [reducedMotion, setReducedMotion] = useState(false);
  const pointerRef = useRef<{ x: number; y: number } | null>(null);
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
      setTime(0.6);
      return;
    }

    let rafId = 0;
    let start: number | null = null;
    let lastRender = 0;
    const targetFrameMs = 1000 / 26; // crisp 26fps kinetic ASCII cadence

    const tick = (now: number) => {
      if (start === null) start = now;
      if (now - lastRender >= targetFrameMs) {
        const elapsed = (now - start) / 1000;
        setTime(elapsed);
        setReveal(clamp(elapsed / 0.95, 0, 1));
        lastRender = now;
      }
      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [reducedMotion]);

  const rows = useMemo(() => {
    const grid: CellData[][] = [];
    for (let r = 0; r < ROWS; r++) {
      const line: CellData[] = [];
      for (let c = 0; c < COLS; c++) {
        line.push(evaluateField(c, r, time, reveal, pointerRef.current));
      }
      grid.push(line);
    }
    return grid;
  }, [time, reveal]);

  function handlePointerMove(e: React.PointerEvent<HTMLDivElement>) {
    const rect = containerRef.current?.getBoundingClientRect();
    if (!rect) return;
    const x = ((e.clientX - rect.left) / rect.width - 0.5) * 2.9;
    const y = ((e.clientY - rect.top) / rect.height - 0.5) * 2.3;
    pointerRef.current = { x, y };
  }

  function handlePointerLeave() {
    pointerRef.current = null;
  }

  return (
    <motion.div
      ref={containerRef}
      onPointerMove={handlePointerMove}
      onPointerLeave={handlePointerLeave}
      initial={{ opacity: 0, scale: 0.92 }}
      animate={{ opacity: 1, scale: 1 }}
      transition={{ type: "spring", stiffness: 220, damping: 24 }}
      className="relative select-none cursor-default py-1"
      aria-label="Aiko animated ASCII emblem"
      role="img"
    >
      {/* Subtle ambient halo behind the ASCII crest */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 -z-10 mx-auto my-auto h-24 w-24 rounded-full bg-blue-500/[0.07] blur-2xl"
      />

      <pre className="font-mono text-[11px] sm:text-[12.5px] leading-[1.18] tracking-[0.14em] text-center">
        {rows.map((line, rIdx) => (
          <div key={rIdx} className="whitespace-pre">
            {line.map((cell, cIdx) => {
              if (cell.char === " ") {
                return <span key={cIdx}> </span>;
              }
              const opacity = 0.25 + cell.intensity * 0.75;
              return (
                <span
                  key={cIdx}
                  style={{ opacity }}
                  className={
                    cell.isAccent
                      ? "text-blue-600 transition-colors duration-300"
                      : "text-slate-800 transition-colors duration-300"
                  }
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

/**
 * Miniature ASCII orbital glyph used while the assistant is retrieving / thinking
 * before the first streamed token arrives.
 */
const THINKING_FRAMES = [
  "· ∘ ○",
  "∘ ○ ◎",
  "○ ◎ ✦",
  "◎ ✦ ○",
  "✦ ○ ∘",
  "○ ∘ ·",
];

export function AsciiThinking({ label }: { label?: string }) {
  const [frame, setFrame] = useState(0);

  useEffect(() => {
    const id = window.setInterval(() => {
      setFrame((f) => (f + 1) % THINKING_FRAMES.length);
    }, 150);
    return () => window.clearInterval(id);
  }, []);

  return (
    <motion.div
      initial={{ opacity: 0, y: 4, filter: "blur(4px)" }}
      animate={{ opacity: 1, y: 0, filter: "blur(0px)" }}
      exit={{ opacity: 0, y: -3, filter: "blur(3px)" }}
      transition={{ duration: 0.26, ease: [0.22, 1, 0.36, 1] }}
      className="inline-flex items-center gap-2.5 py-1 text-slate-400 select-none"
      aria-live="polite"
    >
      <span className="font-mono text-xs tracking-widest text-blue-600/80">
        {THINKING_FRAMES[frame]}
      </span>
      {label && (
        <span className="text-[13px] font-normal tracking-tight text-slate-400 animate-pulse">
          {label}
        </span>
      )}
    </motion.div>
  );
}
