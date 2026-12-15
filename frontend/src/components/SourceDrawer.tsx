"use client";

import React, { useEffect, useMemo } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { ExternalLink, FileText, Globe, X } from "lucide-react";
import type { SourceDTO } from "@/lib/types";

interface SourceDrawerProps {
  sources: SourceDTO[];
  validCitations: number[];
  highlightedIndex: number | null;
  highlightedIndices?: number[];
  onClose: () => void;
}

const PROGRAM_ACRONYMS = new Set([
  "ugs",
  "jlss",
  "asthrdp",
  "erdt",
  "cbpsme",
  "strand",
  "fgs",
  "sei",
  "best_ip",
]);

function formatProgramBadge(program: string): string {
  const key = program.trim().toLowerCase();
  if (key === "scholarships_portal") return "DOST Portal";
  if (PROGRAM_ACRONYMS.has(key)) return key.replace(/_/g, " ").toUpperCase();
  return key
    .split(/[_\s-]+/)
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(" ");
}

function cleanSectionPath(sectionPath: string, title: string): string {
  const trimmed = sectionPath.trim();
  if (!trimmed) return "";
  const prefix = `${title.trim()} >`;
  if (trimmed.toLowerCase().startsWith(prefix.toLowerCase())) {
    return trimmed.slice(prefix.length).trim();
  }
  return trimmed;
}

function closeUnbalancedBold(line: string): string {
  const matches = line.match(/\*\*/g);
  if (matches && matches.length % 2 === 1) {
    return `${line}**`;
  }
  return line;
}

function isTableSeparator(line: string): boolean {
  const t = line.trim();
  return /^\|?[\s:]*-{2,}[\s:]*(?:\|[\s:]*-{2,}[\s:]*)+\|?$/.test(t);
}

function parsePipeCells(line: string): string[] {
  let t = line.trim();
  if (t.startsWith("|")) t = t.slice(1);
  if (t.endsWith("|")) t = t.slice(0, -1);
  return t.split("|").map((c) => c.trim());
}

/**
 * Prepares raw retrieved RAG chunk excerpts for clean Markdown rendering:
 * - Repairs truncated GFM tables (missing trailing `|` or cells, unbalanced `**`)
 *   so remark-gfm always renders crisp HTML tables instead of raw pipe text.
 * - Converts orphan pipe-delimited rows (chunks starting mid-table without a
 *   header separator) into neat readable bulleted items.
 */
function formatSourceExcerpt(raw: string): string {
  if (!raw) return "";
  const lines = raw.replace(/\r\n/g, "\n").split("\n");
  const out: string[] = [];

  let i = 0;
  while (i < lines.length) {
    const cur = lines[i];
    const next = i + 1 < lines.length ? lines[i + 1] : "";

    // Detect proper GFM table starting at i (header) + i+1 (separator)
    if (cur.trim().includes("|") && isTableSeparator(next)) {
      const sepCells = parsePipeCells(next);
      const colCount = Math.max(1, sepCells.length);

      const padRow = (line: string): string => {
        let cleaned = line.trim();
        let hadEllipsis = false;
        if (cleaned.endsWith("...") || cleaned.endsWith("…")) {
          hadEllipsis = true;
          cleaned = cleaned.replace(/(?:\.\.\.|…)$/, "").trim();
        }
        const cells = parsePipeCells(cleaned).map((cell) =>
          closeUnbalancedBold(cell),
        );
        if (hadEllipsis && cells.length > 0) {
          cells[cells.length - 1] = `${cells[cells.length - 1]}…`;
        }
        while (cells.length < colCount) cells.push("");
        return `| ${cells.slice(0, colCount).join(" | ")} |`;
      };

      out.push(padRow(cur));
      out.push(`| ${Array(colCount).fill("---").join(" | ")} |`);
      i += 2;

      while (i < lines.length && lines[i].trim().startsWith("|")) {
        out.push(padRow(lines[i]));
        i++;
      }
      continue;
    }

    // Orphan pipe rows (mid-table chunk fragment with no header separator)
    if (cur.trim().startsWith("|")) {
      const cells = parsePipeCells(cur)
        .map((c) => closeUnbalancedBold(c.replace(/(?:\.\.\.|…)$/, "…")))
        .filter((c) => c.length > 0 && !/^-+$/.test(c));
      if (cells.length >= 2) {
        const [label, ...rest] = cells;
        const cleanLabel = label.replace(/^\*\*|\*\*$/g, "");
        out.push(`- **${cleanLabel}:** ${rest.join(" · ")}`);
      } else if (cells.length === 1) {
        out.push(`- ${cells[0]}`);
      }
      i++;
      continue;
    }

    out.push(closeUnbalancedBold(cur));
    i++;
  }

  return out.join("\n").trim();
}

const sourceMarkdownComponents: React.ComponentProps<
  typeof ReactMarkdown
>["components"] = {
  h1: ({ children }) => (
    <p className="font-semibold text-slate-900">{children}</p>
  ),
  h2: ({ children }) => (
    <p className="font-semibold text-slate-900">{children}</p>
  ),
  h3: ({ children }) => (
    <p className="font-semibold text-slate-800">{children}</p>
  ),
  p: ({ children }) => <p className="leading-[1.6]">{children}</p>,
  ul: ({ children }) => (
    <ul className="list-disc space-y-1 pl-4 marker:text-slate-300">
      {children}
    </ul>
  ),
  ol: ({ children }) => (
    <ol className="list-decimal space-y-1 pl-4 marker:text-slate-400">
      {children}
    </ol>
  ),
  li: ({ children }) => <li className="leading-[1.55]">{children}</li>,
  strong: ({ children }) => (
    <strong className="font-semibold text-slate-800">{children}</strong>
  ),
  em: ({ children }) => <em className="italic text-slate-600">{children}</em>,
  a: ({ href, children }) => (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className="text-dost-700 underline decoration-dost-500/40 underline-offset-2 hover:text-dost-900"
    >
      {children}
    </a>
  ),
  table: ({ children }) => (
    <div className="my-1.5 overflow-x-auto rounded-xl border border-slate-200/80 bg-slate-50/40">
      <table className="min-w-full border-collapse text-left text-[11.5px] leading-snug">
        {children}
      </table>
    </div>
  ),
  thead: ({ children }) => (
    <thead className="bg-slate-100/80 text-slate-600">{children}</thead>
  ),
  th: ({ children }) => (
    <th className="border-b border-slate-200/80 px-2.5 py-1.5 text-[10.5px] font-semibold tracking-tight text-slate-600">
      {children}
    </th>
  ),
  td: ({ children }) => (
    <td className="border-b border-slate-100/90 px-2.5 py-1.5 align-top text-slate-600">
      {children}
    </td>
  ),
};

function SourceExcerpt({ excerpt }: { excerpt: string }) {
  const formatted = useMemo(() => formatSourceExcerpt(excerpt), [excerpt]);

  return (
    <div className="mt-2.5 space-y-2 text-[12.5px] text-slate-600">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={sourceMarkdownComponents}
      >
        {formatted}
      </ReactMarkdown>
    </div>
  );
}

export function SourceDrawer({
  sources,
  validCitations,
  highlightedIndex,
  highlightedIndices = [],
  onClose,
}: SourceDrawerProps) {
  const citedSet = new Set(validCitations);
  const highlightSet = new Set(
    highlightedIndices.length > 0
      ? highlightedIndices
      : highlightedIndex !== null
        ? [highlightedIndex]
        : [],
  );

  useEffect(() => {
    const primary = highlightedIndex ?? highlightedIndices[0] ?? null;
    if (primary === null) return;
    const el = document.getElementById(`source-card-${primary}`);
    el?.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }, [highlightedIndex, highlightedIndices, sources]);

  return (
    <aside className="flex h-full flex-col border-l border-slate-200/80 bg-white/95 shadow-2xl shadow-slate-900/10 backdrop-blur-xl">
      <div className="flex items-center justify-between px-5 py-4">
        <div>
          <h2 className="text-[14px] font-semibold tracking-tight text-slate-900">
            Sources
          </h2>
          <p className="text-[12px] text-slate-400">
            {sources.length} official DOST-SEI{" "}
            {sources.length === 1 ? "reference" : "references"}
          </p>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="inline-flex h-8 w-8 items-center justify-center rounded-full text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-900"
          aria-label="Close sources"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      <div className="flex-1 space-y-3 overflow-y-auto px-5 pb-6 scroll-smooth-custom">
        {sources.map((src) => {
          const isCited = citedSet.has(src.index) || src.cited;
          const isHighlighted = highlightSet.has(src.index);
          const subtitle = cleanSectionPath(src.section_path, src.title);

          return (
            <div
              id={`source-card-${src.index}`}
              key={`${src.chunk_id}-${src.index}`}
              className={`rounded-2xl border p-4 transition-all duration-200 ${
                isHighlighted
                  ? "border-dost-500/50 bg-dost-50/45 ring-2 ring-dost-500/15"
                  : isCited
                    ? "border-neutral-200/90 bg-white"
                    : "border-neutral-100 bg-neutral-50/60"
              }`}
            >
              <div className="mb-2 flex flex-wrap items-center gap-1.5">
                <span className="inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-dost-500/12 px-1.5 font-mono text-[10.5px] font-semibold text-dost-700">
                  {src.index}
                </span>
                <span className="rounded-full bg-neutral-100 px-2.5 py-0.5 text-[10.5px] font-medium text-neutral-700">
                  {formatProgramBadge(src.program)}
                </span>
                {src.academic_year && (
                  <span
                    className={`rounded-full px-2 py-0.5 text-[10.5px] font-medium ${
                      src.is_current
                        ? "bg-dost-50 text-dost-700"
                        : "bg-sei-100 text-sei-700"
                    }`}
                  >
                    {src.academic_year}
                  </span>
                )}
              </div>

              <div className="flex items-start gap-2">
                {src.doc_type === "pdf" ? (
                  <FileText className="mt-0.5 h-3.5 w-3.5 shrink-0 text-slate-400" />
                ) : (
                  <Globe className="mt-0.5 h-3.5 w-3.5 shrink-0 text-slate-400" />
                )}
                <div className="min-w-0">
                  <p className="text-[13px] font-semibold leading-snug text-slate-900">
                    {src.title}
                  </p>
                  {subtitle && (
                    <p className="mt-0.5 truncate text-[11px] text-slate-400">
                      {subtitle}
                    </p>
                  )}
                </div>
              </div>

              <SourceExcerpt excerpt={src.excerpt} />

              <div className="mt-3 flex items-center justify-between pt-2 text-[11px] text-slate-400">
                <span>Verified {src.last_verified_at}</span>
                <a
                  href={src.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 font-medium text-dost-700 transition-colors hover:text-dost-900"
                >
                  Open
                  <ExternalLink className="h-3 w-3" />
                </a>
              </div>
            </div>
          );
        })}
      </div>
    </aside>
  );
}
