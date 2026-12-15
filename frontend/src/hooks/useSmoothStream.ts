"use client";

import { useEffect, useRef, useState } from "react";

/**
 * Checks whether `index` currently sits inside an unclosed ```openui fence.
 */
function isInsideOpenUIFence(text: string, index: number): boolean {
  const slice = text.slice(0, index);
  const opens = slice.match(/^```(?:openui(?:-lang)?)\s*$/gim)?.length ?? 0;
  if (opens === 0) return false;
  const allFences = slice.match(/^```/gm)?.length ?? 0;
  return allFences % 2 === 1;
}

/**
 * Adaptive, never-pop smooth text streamer.
 *
 * Keeps a single continuous `requestAnimationFrame` loop running for the entire
 * lifetime of an active stream so incoming SSE chunks never stutter or cancel
 * frame pacing:
 * - Caps maximum reveal velocity so large Gemini bursts, cached FAQ answers, or
 *   reconciled `done` payloads glide in fluidly instead of popping all at once.
 * - Lands cleanly on word boundaries (and statement newlines inside ```openui
 *   blocks) so words and UI widgets emerge smoothly in sequence.
 * - Preserves progress across minor `done` citation/markdown reconciliations
 *   without snapping the unrevealed tail.
 */
export function useSmoothStream(
  targetText: string,
  isStreaming: boolean,
): { displayedText: string; isAnimating: boolean } {
  const [displayedText, setDisplayedText] = useState<string>(() =>
    isStreaming ? "" : targetText,
  );

  const displayedLenRef = useRef<number>(isStreaming ? 0 : targetText.length);
  const targetRef = useRef<string>(targetText);
  const streamingRef = useRef<boolean>(isStreaming);
  const rafRef = useRef<number>(0);

  targetRef.current = targetText;
  streamingRef.current = isStreaming;

  // Handle explicit empty reset (`reset` event) or target shrinkage cleanly
  useEffect(() => {
    if (targetText.length === 0) {
      displayedLenRef.current = 0;
      setDisplayedText("");
      return;
    }

    // If reconciled final answer is slightly shorter than already-displayed slice,
    // clamp gracefully without jumping ahead to the full unrevealed tail.
    if (displayedLenRef.current > targetText.length) {
      displayedLenRef.current = targetText.length;
      setDisplayedText(targetText);
    }
  }, [targetText]);

  const needsAnimation =
    isStreaming ||
    displayedLenRef.current < targetText.length ||
    displayedText !== targetText;

  useEffect(() => {
    const prefersReduced =
      typeof window !== "undefined" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    if (prefersReduced) {
      displayedLenRef.current = targetRef.current.length;
      setDisplayedText(targetRef.current);
      return;
    }

    if (!needsAnimation) {
      return;
    }

    // Avoid restarting an already-running continuous rAF loop when new tokens arrive
    if (rafRef.current !== 0) {
      return;
    }

    let lastTs = performance.now();
    let carry = 0;

    const findNextBoundary = (
      text: string,
      from: number,
      minStep: number,
    ): number => {
      const ideal = Math.min(text.length, from + minStep);
      if (ideal >= text.length) return text.length;

      // Inside an OpenUI code fence, prefer landing cleanly at statement line breaks
      // so progressive widgets and child items cascade in smoothly one-by-one.
      if (isInsideOpenUIFence(text, ideal)) {
        const nl = text.indexOf("\n", ideal);
        if (nl !== -1 && nl - ideal <= 64) {
          return nl + 1;
        }
        return ideal;
      }

      // In Markdown prose, look ahead up to 14 chars to land cleanly after a word
      const lookaheadEnd = Math.min(text.length, ideal + 14);
      for (let i = ideal; i < lookaheadEnd; i++) {
        const ch = text[i];
        if (ch === " " || ch === "\n" || ch === "\t") {
          return i + 1;
        }
      }
      return ideal;
    };

    const tick = (now: number) => {
      const dt = Math.min((now - lastTs) / 1000, 0.05);
      lastTs = now;

      const target = targetRef.current;
      const streaming = streamingRef.current;
      const currentLen = Math.min(displayedLenRef.current, target.length);
      const remaining = target.length - currentLen;

      if (remaining <= 0) {
        if (displayedLenRef.current !== target.length) {
          displayedLenRef.current = target.length;
        }
        setDisplayedText((prev) => (prev === target ? prev : target));

        if (!streaming) {
          rafRef.current = 0;
          return;
        }
        rafRef.current = requestAnimationFrame(tick);
        return;
      }

      // Smoothly capped velocity so large chunks / cached answers never pop all at once
      const inOpenUI = isInsideOpenUIFence(target, currentLen);
      const baseSpeed = streaming
        ? 72 + Math.min(remaining * 2.4, 188) // 72..260 chars/s while live streaming
        : 140 + Math.min(remaining * 2.8, 250); // 140..390 chars/s draining tail/cache
      const charsPerSec = inOpenUI ? baseSpeed * 1.45 : baseSpeed;

      carry += charsPerSec * dt;

      if (carry >= 1) {
        const step = Math.floor(carry);
        carry -= step;

        let nextLen: number;
        if (!streaming && remaining <= 10) {
          nextLen = target.length;
        } else {
          nextLen = findNextBoundary(target, currentLen, Math.max(1, step));
        }

        // Avoid splitting inline citation markers like `[1]` mid-bracket
        if (
          nextLen < target.length &&
          target[nextLen - 1] === "[" &&
          target.slice(nextLen, nextLen + 5).includes("]")
        ) {
          const closeOffset = target.slice(nextLen, nextLen + 6).indexOf("]");
          if (closeOffset !== -1) {
            nextLen += closeOffset + 1;
          }
        }

        displayedLenRef.current = nextLen;
        setDisplayedText(target.slice(0, nextLen));
      }

      rafRef.current = requestAnimationFrame(tick);
    };

    rafRef.current = requestAnimationFrame(tick);
  }, [needsAnimation]);

  // Cleanup animation frame on unmount
  useEffect(() => {
    return () => {
      if (rafRef.current !== 0) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = 0;
      }
    };
  }, []);

  const isAnimating =
    isStreaming ||
    displayedText.length < targetText.length ||
    displayedText !== targetText;

  return { displayedText, isAnimating };
}
