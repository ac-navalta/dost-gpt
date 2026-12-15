export type HybridSegment =
  | { type: "markdown"; content: string }
  | { type: "openui"; code: string; closed: boolean };

const OPENUI_FENCE_START_RE = /^```(?:openui(?:-lang)?)\s*$/i;
const ANY_FENCE_START_RE = /^```([a-z0-9_-]*)\s*$/i;
const FENCE_CLOSE_RE = /^```\s*$/;
const PARTIAL_OPENUI_FENCE_RE =
  /^`{1,3}(?:o(?:p(?:e(?:n(?:u(?:i(?:-l(?:a(?:n(?:g)?)?)?)?)?)?)?)?)?)?$/i;
const ROOT_WIDGET_START_RE = /^\s*root\s*=\s*WidgetGroup\s*\(/;
const FLAT_ASSIGNMENT_RE = /^\s*[a-zA-Z_][a-zA-Z0-9_]*\s*=\s*[A-Z][a-zA-Z0-9_]*\s*\(/;

/**
 * Exact positional parameter order for every DOST-SEI OpenUI component so
 * accidental Python-style keyword arguments (`title="..."`, `prompts=[...]`)
 * emitted by an LLM can be self-healed into valid positional OpenUI Lang.
 */
const COMPONENT_PARAMS: Record<string, { names: string[]; defaults: string[] }> = {
  WidgetGroup: { names: ["widgets"], defaults: ["[]"] },
  PrivilegeGrid: { names: ["title", "items", "subtitle"], defaults: ['""', "[]", '""'] },
  BenefitItem: { names: ["label", "amount", "citations", "note"], defaults: ['""', '""', "[]", '""'] },
  DeadlineTimeline: { names: ["title", "steps", "cycle"], defaults: ['""', "[]", '""'] },
  TimelineStep: { names: ["date", "event", "citations", "detail"], defaults: ['""', '""', "[]", '""'] },
  EligibilityChecklist: { names: ["title", "items", "subtitle"], defaults: ['""', "[]", '""'] },
  ChecklistItem: {
    names: ["label", "citations", "detail", "tag", "url"],
    defaults: ['""', "[]", '""', '""', '""'],
  },
  ProgramComparison: { names: ["title", "columns", "rows"], defaults: ['""', "[]", "[]"] },
  ComparisonRow: { names: ["metric", "values", "citations"], defaults: ['""', "[]", "[]"] },
  CourseDirectory: { names: ["title", "items", "citations", "subtitle"], defaults: ['""', "[]", "[]", '""'] },
  EligibilityScreener: { names: ["title", "citations", "subtitle"], defaults: ['""', "[]", '""'] },
  InfoCallout: { names: ["title", "body", "tone", "citations"], defaults: ['""', '""', '"info"', "[]"] },
  FollowUpChips: { names: ["prompts"], defaults: ["[]"] },
};

/* -------------------------------------------------------------------------- */
/* Lightweight OpenUI Lang AST Parser & Flat Positional Normalizer            */
/* -------------------------------------------------------------------------- */

type ExprNode =
  | { kind: "string"; raw: string }
  | { kind: "literal"; raw: string }
  | { kind: "ident"; name: string }
  | { kind: "array"; items: ExprNode[] }
  | { kind: "call"; name: string; args: Array<{ key?: string; value: ExprNode }> };

class MiniOpenUIParser {
  private pos = 0;
  private readonly src: string;

  constructor(src: string) {
    this.src = src;
  }

  private skipWs(): void {
    while (this.pos < this.src.length) {
      const ch = this.src[this.pos];
      if (ch === " " || ch === "\t" || ch === "\r" || ch === "\n") {
        this.pos++;
      } else {
        break;
      }
    }
  }

  private peek(): string {
    return this.src[this.pos] ?? "";
  }

  private readIdent(): string {
    const start = this.pos;
    while (this.pos < this.src.length && /[a-zA-Z0-9_]/.test(this.src[this.pos])) {
      this.pos++;
    }
    return this.src.slice(start, this.pos);
  }

  private readString(): ExprNode {
    const quote = this.src[this.pos];
    this.pos++;
    let out = "";
    while (this.pos < this.src.length) {
      const ch = this.src[this.pos];
      if (ch === "\\" && this.pos + 1 < this.src.length) {
        const next = this.src[this.pos + 1];
        if (next === quote) {
          out += quote;
        } else if (next === "n") {
          out += " ";
        } else if (next === "\\") {
          out += "\\";
        } else {
          out += next;
        }
        this.pos += 2;
        continue;
      }
      if (ch === quote) {
        this.pos++;
        break;
      }
      out += ch === "\n" || ch === "\r" ? " " : ch;
      this.pos++;
    }
    return { kind: "string", raw: JSON.stringify(out) };
  }

  private parseArray(): ExprNode {
    this.pos++; // '['
    const items: ExprNode[] = [];
    while (this.pos < this.src.length) {
      this.skipWs();
      if (this.peek() === "]") {
        this.pos++;
        break;
      }
      const item = this.parseExpr();
      if (!item) break;
      items.push(item);
      this.skipWs();
      if (this.peek() === ",") {
        this.pos++;
      }
    }
    return { kind: "array", items };
  }

  private parseCall(name: string): ExprNode {
    this.pos++; // '('
    const args: Array<{ key?: string; value: ExprNode }> = [];
    while (this.pos < this.src.length) {
      this.skipWs();
      if (this.peek() === ")") {
        this.pos++;
        break;
      }

      // Check for keyword argument `key = value` or `key: value`
      const saved = this.pos;
      const maybeKey = this.readIdent();
      this.skipWs();
      const sep = this.peek();
      if (maybeKey && (sep === "=" || sep === ":")) {
        this.pos++;
        this.skipWs();
        const val = this.parseExpr();
        if (val) {
          args.push({ key: maybeKey, value: val });
        }
      } else {
        this.pos = saved;
        const val = this.parseExpr();
        if (!val) break;
        args.push({ value: val });
      }

      this.skipWs();
      if (this.peek() === ",") {
        this.pos++;
      }
    }
    return { kind: "call", name, args };
  }

  parseExpr(): ExprNode | null {
    this.skipWs();
    if (this.pos >= this.src.length) return null;
    const ch = this.peek();

    if (ch === '"' || ch === "'") {
      return this.readString();
    }
    if (ch === "[") {
      return this.parseArray();
    }
    if (/[0-9-]/.test(ch)) {
      const start = this.pos;
      this.pos++;
      while (this.pos < this.src.length && /[0-9.]/.test(this.src[this.pos])) {
        this.pos++;
      }
      return { kind: "literal", raw: this.src.slice(start, this.pos) };
    }
    if (/[a-zA-Z_]/.test(ch)) {
      const ident = this.readIdent();
      this.skipWs();
      if (this.peek() === "(") {
        return this.parseCall(ident);
      }
      if (ident === "true" || ident === "false" || ident === "null") {
        return { kind: "literal", raw: ident };
      }
      if (ident === "True") return { kind: "literal", raw: "true" };
      if (ident === "False") return { kind: "literal", raw: "false" };
      if (ident === "None") return { kind: "literal", raw: "null" };
      return { kind: "ident", name: ident };
    }

    // Skip unknown stray character safely
    this.pos++;
    return null;
  }

  parseStatements(): Array<{ id: string; expr: ExprNode }> {
    const stmts: Array<{ id: string; expr: ExprNode }> = [];
    while (this.pos < this.src.length) {
      this.skipWs();
      if (this.pos >= this.src.length) break;
      const saved = this.pos;
      const id = this.readIdent();
      this.skipWs();
      if (id && this.peek() === "=") {
        this.pos++;
        const expr = this.parseExpr();
        if (expr) {
          stmts.push({ id, expr });
          continue;
        }
      }
      // Advance to next line if an unparseable line appears
      this.pos = saved;
      const nextNl = this.src.indexOf("\n", this.pos);
      if (nextNl === -1) break;
      this.pos = nextNl + 1;
    }
    return stmts;
  }
}

/**
 * Normalizes any multiline, nested, or keyword-argument OpenUI Lang block into
 * canonical flat single-line positional OpenUI Lang accepted by `@openuidev/react-lang`.
 * Already-canonical blocks are returned cleanly with minimal overhead.
 */
export function normalizeOpenUICode(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";

  const parser = new MiniOpenUIParser(trimmed);
  const stmts = parser.parseStatements();
  if (stmts.length === 0) return trimmed;

  const hasRoot = stmts.some((s) => s.id === "root");
  if (!hasRoot) return trimmed;

  const usedIds = new Set(stmts.map((s) => s.id));
  let counter = 1;
  const nextVar = (): string => {
    while (usedIds.has(`w${counter}`)) counter++;
    const name = `w${counter}`;
    usedIds.add(name);
    counter++;
    return name;
  };

  const emitted: Array<{ id: string; rhs: string }> = [];

  const formatCallArgs = (
    compName: string,
    args: Array<{ key?: string; value: ExprNode }>,
  ): string[] => {
    const spec = COMPONENT_PARAMS[compName];
    const hasKwargs = args.some((a) => Boolean(a.key));

    if (!spec || !hasKwargs) {
      return args.map((a) => emitExpr(a.value, true));
    }

    const slots: Array<string | undefined> = new Array(spec.names.length).fill(
      undefined,
    );
    let nextPos = 0;

    for (const arg of args) {
      if (arg.key) {
        const idx = spec.names.indexOf(arg.key);
        if (idx !== -1) {
          slots[idx] = emitExpr(arg.value, true);
        }
      } else {
        while (nextPos < slots.length && slots[nextPos] !== undefined) {
          nextPos++;
        }
        if (nextPos < slots.length) {
          slots[nextPos] = emitExpr(arg.value, true);
          nextPos++;
        }
      }
    }

    // Trim trailing omitted optional parameters, filling middle gaps with clean defaults
    let lastFilled = slots.length - 1;
    while (lastFilled >= 0 && slots[lastFilled] === undefined) {
      lastFilled--;
    }
    const ordered: string[] = [];
    for (let i = 0; i <= lastFilled; i++) {
      ordered.push(slots[i] ?? spec.defaults[i] ?? '""');
    }
    return ordered;
  };

  const emitExpr = (node: ExprNode, hoistCalls: boolean): string => {
    if (node.kind === "string" || node.kind === "literal") {
      return node.raw;
    }
    if (node.kind === "ident") {
      return node.name;
    }
    if (node.kind === "array") {
      return `[${node.items.map((it) => emitExpr(it, true)).join(", ")}]`;
    }
    // Function/component call
    const formattedArgs = formatCallArgs(node.name, node.args);
    const callStr = `${node.name}(${formattedArgs.join(", ")})`;
    if (hoistCalls && node.name in COMPONENT_PARAMS) {
      const id = nextVar();
      emitted.push({ id, rhs: callStr });
      return id;
    }
    return callStr;
  };

  const topLevel: Array<{ id: string; rhs: string }> = [];
  for (const stmt of stmts) {
    const rhs = emitExpr(stmt.expr, false);
    topLevel.push({ id: stmt.id, rhs });
  }

  // Ensure `root = ...` always comes first (OpenUI Lang requirement)
  const rootStmt = topLevel.find((s) => s.id === "root");
  const otherTop = topLevel.filter((s) => s.id !== "root");
  const orderedLines: string[] = [];
  if (rootStmt) orderedLines.push(`${rootStmt.id} = ${rootStmt.rhs}`);
  for (const s of otherTop) orderedLines.push(`${s.id} = ${s.rhs}`);
  for (const s of emitted) orderedLines.push(`${s.id} = ${s.rhs}`);

  return orderedLines.join("\n");
}

/**
 * Scans forward from an unfenced `root = WidgetGroup(` line until its balanced
 * closing `)` (plus any trailing flat `id = Component(...)` lines) completes.
 */
function consumeUnfencedOpenUI(
  lines: string[],
  startIdx: number,
): { code: string; endIdx: number; closed: boolean } {
  let depth = 0;
  let inStr: string | null = null;
  let seenOpen = false;
  let i = startIdx;
  const collected: string[] = [];

  for (; i < lines.length; i++) {
    const line = lines[i];
    collected.push(line);

    for (let c = 0; c < line.length; c++) {
      const ch = line[c];
      if (inStr) {
        if (ch === "\\") {
          c++;
          continue;
        }
        if (ch === inStr) inStr = null;
        continue;
      }
      if (ch === '"' || ch === "'") {
        inStr = ch;
        continue;
      }
      if (ch === "(" || ch === "[") {
        depth++;
        seenOpen = true;
      } else if (ch === ")" || ch === "]") {
        depth = Math.max(0, depth - 1);
      }
    }

    if (seenOpen && depth === 0) {
      // Also consume any immediately following flat `id = Component(...)` definitions
      let j = i + 1;
      while (j < lines.length) {
        const nextTrim = lines[j].trim();
        if (!nextTrim) {
          if (j + 1 < lines.length && FLAT_ASSIGNMENT_RE.test(lines[j + 1])) {
            collected.push(lines[j]);
            j++;
            continue;
          }
          break;
        }
        if (FLAT_ASSIGNMENT_RE.test(lines[j])) {
          collected.push(lines[j]);
          j++;
          continue;
        }
        break;
      }
      return {
        code: collected.join("\n").trim(),
        endIdx: j - 1,
        closed: true,
      };
    }
  }

  return {
    code: collected.join("\n").trim(),
    endIdx: lines.length - 1,
    closed: false,
  };
}

/**
 * Split a hybrid Markdown + OpenUI Lang response into ordered display segments.
 *
 * Self-heals common LLM formatting quirks:
 * - Recognizes ```` ```openui ````, ```` ```openui-lang ````, generic code fences
 *   containing `root = WidgetGroup(...)`, AND unfenced bare `root = WidgetGroup(...)`.
 * - Normalizes multiline nested calls and Python-style keyword arguments into
 *   valid flat positional OpenUI Lang automatically.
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
  let otherFenceStart = "";
  let otherCodeBuffer: string[] = [];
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
        const normalized = normalizeOpenUICode(openuiBuffer.join("\n"));
        if (normalized) {
          segments.push({ type: "openui", code: normalized, closed: true });
        }
        openuiBuffer = [];
        inOpenUIBlock = false;
      } else {
        openuiBuffer.push(line);
      }
      continue;
    }

    if (inOtherCodeBlock) {
      if (FENCE_CLOSE_RE.test(trimmed)) {
        const body = otherCodeBuffer.join("\n").trim();
        if (ROOT_WIDGET_START_RE.test(body)) {
          flushMarkdown();
          segments.push({
            type: "openui",
            code: normalizeOpenUICode(body),
            closed: true,
          });
        } else {
          mdBuffer.push(otherFenceStart, ...otherCodeBuffer, line);
        }
        otherCodeBuffer = [];
        otherFenceStart = "";
        inOtherCodeBlock = false;
      } else {
        otherCodeBuffer.push(line);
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

    // Detect unfenced bare `root = WidgetGroup(...)` blocks leaked into Markdown prose
    if (ROOT_WIDGET_START_RE.test(line)) {
      flushMarkdown();
      const consumed = consumeUnfencedOpenUI(lines, i);
      const normalized = normalizeOpenUICode(consumed.code);
      if (normalized) {
        segments.push({
          type: "openui",
          code: normalized,
          closed: consumed.closed,
        });
      }
      i = consumed.endIdx;
      continue;
    }

    if (ANY_FENCE_START_RE.test(trimmed)) {
      inOtherCodeBlock = true;
      otherFenceStart = line;
      otherCodeBuffer = [];
      continue;
    }

    mdBuffer.push(line);
  }

  if (inOpenUIBlock) {
    const rawCode = openuiBuffer.join("\n").trim();
    segments.push({
      type: "openui",
      code: isStreaming ? rawCode : normalizeOpenUICode(rawCode),
      closed: false,
    });
  } else if (inOtherCodeBlock) {
    const body = otherCodeBuffer.join("\n").trim();
    if (ROOT_WIDGET_START_RE.test(body)) {
      flushMarkdown();
      segments.push({
        type: "openui",
        code: isStreaming ? body : normalizeOpenUICode(body),
        closed: false,
      });
    } else {
      mdBuffer.push(otherFenceStart, ...otherCodeBuffer);
      flushMarkdown();
    }
  } else {
    flushMarkdown();
  }

  return segments;
}

/**
 * Rewrites a completed response into canonical Markdown + fenced flat ```openui
 * form so the post-generation token reveal never reveals raw unfenced widget code
 * and cascades widgets statement-by-statement cleanly.
 */
export function canonicalizeHybridContent(raw: string): string {
  const segments = splitHybridContent(raw, false);
  return segments
    .map((seg) =>
      seg.type === "openui"
        ? `\`\`\`openui\n${seg.code}\n\`\`\``
        : seg.content.trim(),
    )
    .filter((part) => part.length > 0)
    .join("\n\n");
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
      if (
        !trimmed ||
        trimmed.startsWith("root =") ||
        trimmed.includes("FollowUpChips(")
      ) {
        continue;
      }
      const strings = Array.from(trimmed.matchAll(/"((?:[^"\\]|\\.)*)"/g))
        .map((m) => m[1].replace(/\\"/g, '"').trim())
        .filter(
          (s) =>
            s.length > 0 && s !== "info" && s !== "warning" && s !== "tip",
        );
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
