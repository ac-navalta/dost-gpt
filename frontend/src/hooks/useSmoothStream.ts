"use client";

import { useEffect, useRef, useState } from "react";

/**
 * Adaptive word-paced smooth text streamer.
 *
 * Smooths out bursty SSE token chunks into a continuous, fluid reading flow:
 * - Advances smoothly along word boundaries using requestAnimationFrame
 * - Automatically accelerates when the incoming buffer grows so it never lags
 * - Smoothly drains any tiny remaining tail when the stream finishes
 * - Snaps cleanly on `reset` events or reconciled `done` payloads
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
  const prevTargetRef = useRef<string>(targetText);

  targetRef.current = targetText;
  streamingRef.current = isStreaming;

  // Handle reset / replacement immediately
  useEffect(() => {
    const prev = prevTargetRef.current;
    prevTargetRef.current = targetText;

    // Empty reset from backend `reset` event
    if (targetText.length === 0) {
      displayedLenRef.current = 0;
      setDisplayedText("");
      return;
    }

    // If target was rewritten (e.g., reconciled final answer doesn't start with current slice)
    const currentSlice = targetText.slice(0, displayedLenRef.current);
    if (
      displayedLenRef.current > targetText.length ||
      (prev.length > 0 && !targetText.startsWith(prev.slice(0, Math.min(prev.length, displayedLenRef.current))))
    ) {
      if (!isStreaming) {
        displayedLenRef.current = targetText.length;
        setDisplayedText(targetText);
      } else if (currentSlice.length === 0) {
        displayedLenRef.current = 0;
        setDisplayedText("");
      }
    }
  }, [targetText, isStreaming]);

  useEffect(() => {
    // Respect prefers-reduced-motion: render directly without pacing
    const prefersReduced =
      typeof window !== "undefined" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    if (prefersReduced) {
      displayedLenRef.current = targetText.length;
      setDisplayedText(targetText);
      return;
    }

    if (!isStreaming && displayedLenRef.current >= targetText.length) {
      if (displayedText !== targetText) {
        setDisplayedText(targetText);
      }
      return;
    }

    let rafId = 0;
    let lastTs = performance.now();
    let carry = 0;

    const findNextBoundary = (text: string, from: number, minStep: number): number => {
      const ideal = Math.min(text.length, from + minStep);
      if (ideal >= text.length) return text.length;

      // Look ahead up to 14 chars to land cleanly after a word + trailing space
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
      const currentLen = displayedLenRef.current;
      const remaining = target.length - currentLen;

      if (remaining <= 0) {
        if (!streaming) {
          if (displayedText !== target) {
            setDisplayedText(target);
          }
          return;
        }
        rafId = requestAnimationFrame(tick);
        return;
      }

      // Adaptive velocity: silky baseline + proportional catch-up when bursts arrive
      const charsPerSec = streaming
        ? 46 + remaining * 6.5
        : 220 + remaining * 16;

      carry += charsPerSec * dt;

      if (carry >= 1) {
        const step = Math.floor(carry);
        carry -= step;

        let nextLen: number;
        if (!streaming && remaining <= 12) {
          nextLen = target.length;
        } else {
          nextLen = findNextBoundary(target, currentLen, Math.max(1, step));
        }

        // Prevent overshooting into half-escaped markdown bracket `[1` when `]` is already buffered
        if (
          nextLen < target.length &&
          target[nextLen - 1] === "[" &&
          target.slice(nextLen, nextLen + 4).includes("]")
        ) {
          const closeOffset = target.slice(nextLen, nextLen + 5).indexOf("]");
          if (closeOffset !== -1) {
            nextLen += closeOffset + 1;
          }
        }

        displayedLenRef.current = nextLen;
        setDisplayedText(target.slice(0, nextLen));
      }

      if (displayedLenRef.current < target.length || streaming) {
        rafId = requestAnimationFrame(tick);
      }
    };

    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [targetText, isStreaming]);

  const isAnimating = isStreaming || displayedText.length < targetText.length;

  return { displayedText, isAnimating };
}
