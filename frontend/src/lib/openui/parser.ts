export type HybridSegment =
  | { type: "markdown"; content: string }
  | { type: "openui"; code: string; closed: boolean };

const OPENUI_FENCE_START_RE = /^```(?:openui(?:-lang)?)\s*$/i;
const FENCE_CLOSE_RE = /^```\s*$/;
const PARTIAL_OPENUI_FENCE_RE = /^`{1,3}(?:o(?:p(?:e(?:n(?:u(?:i(?:-l(?:a(?:n(?:g)?)?)?)?)?)?)?)?)?)?$/i;

/**
 * Split a hybrid Markdown + OpenUI Lang response into ordered display segments.
 *
 * - Closed ```` ```openui ```` or ```` ```openui-lang ```` fences produce `{ type: "openui", closed: true }`.
 * - An unclosed ```` ```openui ```` fence at the tail of an active stream produces
 *   `{ type: "openui", closed: false }` so `@openuidev/react-lang` renders progressively.
 * - While streaming, a partial opening fence line (like ```` ```open ````) at the very tail is
 *   held back so raw backticks never flash before the widget mounts.
 */
export function splitHybridContent(
  raw: string,
  isStreaming: boolean,
): HybridSegment[] {
  if (!raw) return [];

  const lines = raw.replace(/\r\n/g, "\n").split("\n");
  const segments: HybridSegment[] = [];

  let mdBuffer: string[] = [];
  let inOtherCodeBlock = false;
  let inOpenUIBlock = false;
  let openuiBuffer: string[] = [];

  const flushMarkdown = () => {
    const joined = mdBuffer.join("\n");
    if (joined.trim().length > 0) {
      segments.push({ type: "markdown", content: joined });
    }
    mdBuffer = [];
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();
    const isLastLine = i === lines.length - 1;

    if (inOpenUIBlock) {
      if (FENCE_CLOSE_RE.test(trimmed)) {
        segments.push({
          type: "openui",
          code: openuiBuffer.join("\n").trim(),
          closed: true,
        });
        openuiBuffer = [];
        inOpenUIBlock = false;
      } else {
        openuiBuffer.push(line);
      }
      continue;
    }

    if (inOtherCodeBlock) {
      mdBuffer.push(line);
      if (FENCE_CLOSE_RE.test(trimmed)) {
        inOtherCodeBlock = false;
      }
      continue;
    }

    if (OPENUI_FENCE_START_RE.test(trimmed)) {
      flushMarkdown();
      inOpenUIBlock = true;
      openuiBuffer = [];
      continue;
    }

    // Hold back a trailing partial opening fence while streaming so raw ```open never flashes
    if (
      isStreaming &&
      isLastLine &&
      trimmed.startsWith("`") &&
      PARTIAL_OPENUI_FENCE_RE.test(trimmed)
    ) {
      continue;
    }

    if (trimmed.startsWith("```")) {
      inOtherCodeBlock = true;
    }

    mdBuffer.push(line);
  }

  if (inOpenUIBlock) {
    segments.push({
      type: "openui",
      code: openuiBuffer.join("\n").trim(),
      closed: false,
    });
  } else {
    flushMarkdown();
  }

  return segments;
}

/**
 * Convert hybrid Markdown + OpenUI Lang text into clean human-readable text
 * for clipboard copy (compacting OpenUI blocks into readable bullet lines).
 */
export function toCopyableText(raw: string): string {
  const segments = splitHybridContent(raw, false);
  const parts: string[] = [];

  for (const seg of segments) {
    if (seg.type === "markdown") {
      parts.push(seg.content.trim());
      continue;
    }
    const lines: string[] = [];
    for (const line of seg.code.split("\n")) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("root =") || trimmed.includes("FollowUpChips(")) {
        continue;
      }
      const strings = Array.from(trimmed.matchAll(/"((?:[^"\\]|\\.)*)"/g))
        .map((m) => m[1].replace(/\\"/g, '"').trim())
        .filter((s) => s.length > 0 && s !== "info" && s !== "warning" && s !== "tip");
      if (strings.length > 0) {
        lines.push(`- ${strings.join(" — ")}`);
      }
    }
    if (lines.length > 0) {
      parts.push(lines.join("\n"));
    }
  }

  return parts.join("\n\n").trim();
}
