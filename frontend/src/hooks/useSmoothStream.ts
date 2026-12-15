"use client";

import { useEffect, useRef, useState } from "react";
import { canonicalizeHybridContent } from "@/lib/openui/parser";

interface RevealStep {
  endIndex: number;
  kind: "word" | "openui";
}

const OPENUI_FENCE_START_RE = /^```(?:openui(?:-lang)?)\s*$/i;
const FENCE_CLOSE_RE = /^```\s*$/;
const LINE_PREFIX_RE = /^(?:\s*(?:#{1,6}\s+|[-*+]\s+|\d+\.\s+|>\s+))+/;

/**
 * Splits a completed Markdown + OpenUI Lang response into clean atomic reveal
 * steps:
 * - Prose/list/table lines advance token-by-token (keeping list/heading prefixes
 *   attached to their first word and citation clusters atomic).
 * - OpenUI Lang blocks advance statement-by-statement so widgets and child items
 *   cascade in smoothly without skeleton flashes.
 */
function tokenizeForReveal(text: string): RevealStep[] {
  if (!text) return [];
  const steps: RevealStep[] = [];
  const lines = text.split("\n");

  let offset = 0;
  let inOpenUI = false;
  let openUIPendingHeader = false;
  let inCodeBlock = false;

  for (let li = 0; li < lines.length; li++) {
    const line = lines[li];
    const lineStart = offset;
    const lineEnd = offset + line.length;
    const withNewline = li < lines.length - 1 ? lineEnd + 1 : lineEnd;
    offset = withNewline;

    const trimmed = line.trim();

    if (inOpenUI) {
      if (FENCE_CLOSE_RE.test(trimmed)) {
        // Attach closing fence cleanly to the last OpenUI step
        if (steps.length > 0 && steps[steps.length - 1].kind === "openui") {
          steps[steps.length - 1].endIndex = withNewline;
        } else {
          steps.push({ endIndex: withNewline, kind: "openui" });
        }
        inOpenUI = false;
        openUIPendingHeader = false;
        continue;
      }

      if (!trimmed) continue;

      if (openUIPendingHeader && trimmed.startsWith("root")) {
        // Emit opening fence + root together so the container mounts cleanly
        steps.push({ endIndex: withNewline, kind: "openui" });
        openUIPendingHeader = false;
      } else {
        steps.push({ endIndex: withNewline, kind: "openui" });
        openUIPendingHeader = false;
      }
      continue;
    }

    if (inCodeBlock) {
      steps.push({ endIndex: withNewline, kind: "word" });
      if (FENCE_CLOSE_RE.test(trimmed)) {
        inCodeBlock = false;
      }
      continue;
    }

    if (OPENUI_FENCE_START_RE.test(trimmed)) {
      inOpenUI = true;
      openUIPendingHeader = true;
      continue;
    }

    if (trimmed.startsWith("```")) {
      inCodeBlock = true;
      steps.push({ endIndex: withNewline, kind: "word" });
      continue;
    }

    // Blank line or GFM table separator line: attach to previous step cleanly
    if (
      !trimmed ||
      /^\|?[\s:]*-{2,}[\s:]*(?:\|[\s:]*-{2,}[\s:]*)+\|?$/.test(trimmed)
    ) {
      if (steps.length > 0) {
        steps[steps.length - 1].endIndex = withNewline;
      } else {
        steps.push({ endIndex: withNewline, kind: "word" });
      }
      continue;
    }

    // Standard Markdown line: keep heading/list marker glued to first word
    let cursor = 0;
    const prefixMatch = line.match(LINE_PREFIX_RE);
    if (prefixMatch) {
      cursor = prefixMatch[0].length;
    }

    // Tokenize words, keeping markdown links `[label](url)` and citation clusters intact
    const tokenRe =
      /\[[^\]]+\]\([^)]+\)\s*|\[\d+(?:\s*,\s*\d+)*\](?:[ \t]*,?[ \t]*\[\d+(?:\s*,\s*\d+)*\])*\s*|\S+\s*/g;
    tokenRe.lastIndex = cursor;

    let match: RegExpExecArray | null;
    let addedOnLine = false;
    while ((match = tokenRe.exec(line)) !== null) {
      const endInLine = match.index + match[0].length;
      const absEnd =
        endInLine >= line.length ? withNewline : lineStart + endInLine;
      steps.push({ endIndex: absEnd, kind: "word" });
      addedOnLine = true;
    }

    if (!addedOnLine) {
      steps.push({ endIndex: withNewline, kind: "word" });
    }
  }

  // Ensure the final step covers the entire string cleanly
  if (steps.length > 0 && steps[steps.length - 1].endIndex < text.length) {
    steps[steps.length - 1].endIndex = text.length;
  }

  return steps;
}

/**
 * Closes any temporarily unclosed bold `**` marker on the active trailing prose
 * line during token-by-token reveal so raw `**` delimiters never flash mid-phrase.
 */
function closeTrailingBold(slice: string): string {
  // Never touch content inside an unclosed fenced block (e.g. ```openui)
  const fenceCount = slice.match(/^```/gm)?.length ?? 0;
  if (fenceCount % 2 === 1) return slice;

  const lastNl = slice.lastIndexOf("\n");
  const head = lastNl === -1 ? "" : slice.slice(0, lastNl + 1);
  const tail = lastNl === -1 ? slice : slice.slice(lastNl + 1);

  const boldMarkers = tail.match(/\*\*/g);
  if (boldMarkers && boldMarkers.length % 2 === 1) {
    const trimmedEnd = tail.trimEnd();
    const trailingWs = tail.slice(trimmedEnd.length);
    if (!trimmedEnd.endsWith("**")) {
      return `${head}${trimmedEnd}**${trailingWs}`;
    }
  }
  return slice;
}

const SETTLE_TAIL_MS = 260;

/**
 * Post-generation, uninterrupted per-token animated reveal hook.
 *
 * - While `isGenerating` is `true`, holds `displayedText` empty so the calm
 *   waiting/thinking animation runs cleanly without choppy stop-and-wait stalls.
 * - The moment `isGenerating` transitions `true -> false`, reveals the complete
 *   verified answer smoothly token-by-token (and OpenUI statement-by-statement)
 *   in one fluid, uninterrupted wave.
 * - Messages mounted already complete (not generating) or marked `skipReveal`
 *   (e.g. error banners) render immediately without re-animating.
 */
export function useSmoothStream(
  targetText: string,
  isGenerating: boolean,
  skipReveal = false,
): { displayedText: string; isAnimating: boolean } {
  const wasGeneratingRef = useRef<boolean>(isGenerating);
  const [displayedText, setDisplayedText] = useState<string>(() =>
    isGenerating ? "" : targetText,
  );
  const [isRevealing, setIsRevealing] = useState<boolean>(false);

  const rafRef = useRef<number>(0);
  const settleTimerRef = useRef<number>(0);
  const revealedTargetRef = useRef<string>(isGenerating ? "" : targetText);

  useEffect(() => {
    if (isGenerating) {
      wasGeneratingRef.current = true;
      revealedTargetRef.current = "";
      if (rafRef.current) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = 0;
      }
      if (settleTimerRef.current) {
        window.clearTimeout(settleTimerRef.current);
        settleTimerRef.current = 0;
      }
      setDisplayedText("");
      setIsRevealing(false);
      return;
    }

    // Immediate render for empty, error, reduced-motion, or already-settled history
    const prefersReduced =
      typeof window !== "undefined" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    if (
      !targetText ||
      skipReveal ||
      prefersReduced ||
      !wasGeneratingRef.current
    ) {
      revealedTargetRef.current = targetText;
      setDisplayedText(targetText);
      setIsRevealing(false);
      return;
    }

    // Already revealed this exact completed response
    if (revealedTargetRef.current === targetText) {
      return;
    }
    revealedTargetRef.current = targetText;

    // Normalize any unfenced/multiline/kwarg `root = WidgetGroup(...)` blocks into
    // canonical flat fenced ```openui form so raw code never reveals as text.
    const revealText = canonicalizeHybridContent(targetText) || targetText;
    const steps = tokenizeForReveal(revealText);
    if (steps.length === 0) {
      setDisplayedText(revealText);
      setIsRevealing(false);
      return;
    }

    // Smooth per-token cadence: crisp ~22ms per word, gently scaling for long answers
    const wordCount = steps.filter((s) => s.kind === "word").length;
    const wordIntervalMs =
      wordCount > 150 ? Math.max(13, Math.min(22, 3400 / wordCount)) : 22;
    const openuiIntervalMs = 68;

    let stepIdx = 0;
    let lastTs = performance.now();
    let accMs = 0;

    setIsRevealing(true);
    // Reveal token 0 immediately so there's zero blank gap when the loader exits
    const first = steps[0];
    setDisplayedText(
      first.endIndex >= revealText.length
        ? revealText
        : closeTrailingBold(revealText.slice(0, first.endIndex)),
    );
    stepIdx = 1;

    if (stepIdx >= steps.length) {
      setDisplayedText(revealText);
      settleTimerRef.current = window.setTimeout(() => {
        setIsRevealing(false);
      }, SETTLE_TAIL_MS);
      return;
    }

    const tick = (now: number) => {
      const dt = Math.min(now - lastTs, 64);
      lastTs = now;
      accMs += dt;

      let advanced = false;
      while (stepIdx < steps.length) {
        const nextStep = steps[stepIdx];
        const needed =
          nextStep.kind === "openui" ? openuiIntervalMs : wordIntervalMs;
        if (accMs < needed) break;
        accMs -= needed;
        stepIdx++;
        advanced = true;
      }

      if (advanced) {
        const end = steps[stepIdx - 1].endIndex;
        if (end >= revealText.length) {
          setDisplayedText(revealText);
        } else {
          setDisplayedText(closeTrailingBold(revealText.slice(0, end)));
        }
      }

      if (stepIdx >= steps.length) {
        rafRef.current = 0;
        setDisplayedText(revealText);
        // Let the final revealed token finish its smooth slide/unblur before settling
        settleTimerRef.current = window.setTimeout(() => {
          settleTimerRef.current = 0;
          setIsRevealing(false);
        }, SETTLE_TAIL_MS);
        return;
      }

      rafRef.current = requestAnimationFrame(tick);
    };

    rafRef.current = requestAnimationFrame(tick);

    return () => {
      if (rafRef.current) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = 0;
      }
      if (settleTimerRef.current) {
        window.clearTimeout(settleTimerRef.current);
        settleTimerRef.current = 0;
      }
    };
  }, [targetText, isGenerating, skipReveal]);

  return { displayedText, isAnimating: isRevealing };
}
