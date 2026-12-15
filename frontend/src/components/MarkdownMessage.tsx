"use client";

import React from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { CitationCluster } from "@/components/CitationCluster";
import { OpenUIBlock } from "@/components/OpenUIBlock";
import { splitHybridContent } from "@/lib/openui/parser";

interface MarkdownMessageProps {
  content: string;
  isStreaming?: boolean;
  onCitationClick?: (index: number, cluster?: number[]) => void;
  onPromptSelect?: (prompt: string) => void;
}

const LINE_BREAK_SENTINEL = "\u2028";

function latexToPlain(expr: string): string {
  let out = expr;
  for (let i = 0; i < 4; i++) {
    const next = out.replace(
      /\\(?:text|mathrm|textbf|mathbf|textit|mathit|operatorname|rm)\{([^{}]*)\}/g,
      "$1",
    );
    if (next === out) break;
    out = next;
  }
  out = out
    .replace(/\\frac\{([^{}]+)\}\{([^{}]+)\}/g, "$1/$2")
    .replace(/\\times\b/g, "×")
    .replace(/\\cdot\b/g, "·")
    .replace(/\\div\b/g, "÷")
    .replace(/\\pm\b/g, "±")
    .replace(/\\geq\b|\\ge\b/g, "≥")
    .replace(/\\leq\b|\\le\b/g, "≤")
    .replace(/\\neq\b|\\ne\b/g, "≠")
    .replace(/\\approx\b/g, "≈")
    .replace(/\\rightarrow\b|\\to\b/g, "→")
    .replace(/\\leftarrow\b/g, "←")
    .replace(/\\leftrightarrow\b/g, "↔")
    .replace(/\\%/g, "%")
    .replace(/\\\$/g, "$")
    .replace(/\\&/g, "&")
    .replace(/\\_/g, "_")
    .replace(/\\#/g, "#")
    .replace(/\\(?:qquad|quad|,|;|:|!)/g, " ")
    .replace(/[{}]/g, "")
    .replace(/[ \t]{2,}/g, " ")
    .replace(/\s+%/g, "%");
  return out.trim();
}

function normalizeDisplaySegment(segment: string): string {
  let out = segment
    .replace(/\$\$([\s\S]+?)\$\$/g, (_, expr: string) => latexToPlain(expr))
    .replace(/\\\[([\s\S]+?)\\\]/g, (_, expr: string) => latexToPlain(expr))
    .replace(/\\\((.+?)\\\)/g, (_, expr: string) => latexToPlain(expr))
    .replace(
      /(?<!\\)\$(?!\s)([^\n$]+?)(?<!\s)\$/g,
      (full: string, inner: string) => {
        if (!/\\|[=<>^_×≤≥±÷]|%(?:\s*$)/.test(inner)) return full;
        return latexToPlain(inner);
      },
    )
    .replace(/<(?:b|strong)>([\s\S]*?)<\/(?:b|strong)>/gi, "**$1**")
    .replace(/<(?:i|em)>([\s\S]*?)<\/(?:i|em)>/gi, "*$1*")
    .replace(/<(?:sup|sub)>([\s\S]*?)<\/(?:sup|sub)>/gi, "$1")
    .replace(/<\/?(?:mark|span|p|div)(?:\s+[^>]*)?>/gi, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/[ \t]*<br\s*\/?>[ \t]*/gi, LINE_BREAK_SENTINEL);
  return out;
}

/**
 * Normalizes accidental LaTeX math and raw HTML tags (such as `<br>`) outside
 * fenced code blocks so streamed and settled responses always render cleanly.
 */
function normalizeDisplayMarkdown(content: string): string {
  if (!content) return "";
  const segments = content.split(/(```[\s\S]*?```)/g);
  for (let i = 0; i < segments.length; i += 2) {
    segments[i] = normalizeDisplaySegment(segments[i]);
  }
  return segments.join("");
}

/**
 * Renders inline `<br>` sentinels safely as JSX `<br />` elements and, while
 * streaming, splits plain string children into stable word-indexed spans so
 * each newly revealed word fades & un-blurs smoothly into place.
 */
function animateStreamNode(
  children: React.ReactNode,
  isStreaming: boolean,
): React.ReactNode {
  return React.Children.map(children, (child, childIdx) => {
    if (typeof child !== "string") return child;

    const lines = child.split(LINE_BREAK_SENTINEL);
    if (!isStreaming) {
      if (lines.length === 1) return child;
      return lines.map((line, lineIdx) => (
        <React.Fragment key={`${childIdx}-l-${lineIdx}`}>
          {lineIdx > 0 && <br />}
          {line}
        </React.Fragment>
      ));
    }

    return lines.map((line, lineIdx) => {
      const parts = line.match(/\S+\s*|\s+/g);
      return (
        <React.Fragment key={`${childIdx}-l-${lineIdx}`}>
          {lineIdx > 0 && <br />}
          {parts
            ? parts.map((part, idx) => (
                <span key={`${childIdx}-${lineIdx}-${idx}`} className="stream-token">
                  {part}
                </span>
              ))
            : line}
        </React.Fragment>
      );
    });
  });
}

/**
 * Clean editorial Markdown renderer with:
 * - Fluid per-word blur-fade reveal while streaming
 * - Soft block emergence for newly formed paragraphs, lists, headings, and tables
 * - Clickable minimal inline citations `[1]`
 * - Safe rendering of inline line breaks and plain-text normalization for LaTeX/HTML
 * - Subtle breathing fluid cursor orb at the active tip of the stream
 */
export function MarkdownMessage({
  content,
  isStreaming = false,
  onCitationClick,
  onPromptSelect,
}: MarkdownMessageProps) {
  const segments = splitHybridContent(content, isStreaming);
  const blockAnim = isStreaming ? "stream-block" : "";

  const markdownComponents: React.ComponentProps<typeof ReactMarkdown>["components"] = {
    h1: ({ children }) => (
      <h1
        className={`mt-5 mb-2 text-lg font-semibold tracking-tight text-slate-950 ${blockAnim}`}
      >
        {animateStreamNode(children, isStreaming)}
      </h1>
    ),
    h2: ({ children }) => (
      <h2
        className={`mt-5 mb-1.5 text-[16px] font-semibold tracking-tight text-slate-950 ${blockAnim}`}
      >
        {animateStreamNode(children, isStreaming)}
      </h2>
    ),
    h3: ({ children }) => (
      <h3
        className={`mt-4 mb-1 text-[15px] font-semibold tracking-tight text-slate-900 ${blockAnim}`}
      >
        {animateStreamNode(children, isStreaming)}
      </h3>
    ),
    p: ({ children }) => (
      <p className={`leading-[1.72] ${blockAnim}`}>
        {animateStreamNode(children, isStreaming)}
      </p>
    ),
    ul: ({ children }) => (
      <ul className={`list-disc space-y-1.5 pl-5 marker:text-slate-300 ${blockAnim}`}>
        {children}
      </ul>
    ),
    ol: ({ children }) => (
      <ol className={`list-decimal space-y-1.5 pl-5 marker:text-slate-400 ${blockAnim}`}>
        {children}
      </ol>
    ),
    li: ({ children }) => (
      <li className={`leading-[1.7] pl-0.5 ${blockAnim}`}>
        {animateStreamNode(children, isStreaming)}
      </li>
    ),
    strong: ({ children }) => (
      <strong className="font-semibold text-slate-950">
        {animateStreamNode(children, isStreaming)}
      </strong>
    ),
    em: ({ children }) => (
      <em className="italic text-slate-700">
        {animateStreamNode(children, isStreaming)}
      </em>
    ),
    blockquote: ({ children }) => (
      <blockquote
        className={`border-l-2 border-slate-200 pl-4 italic text-slate-600 ${blockAnim}`}
      >
        {children}
      </blockquote>
    ),
    code: ({ className, children, ...props }) => {
      const isBlock = Boolean(className);
      if (isBlock) {
        return (
          <code
            className={`block overflow-x-auto rounded-xl bg-slate-900/[0.035] p-3.5 font-mono text-[13px] leading-relaxed text-slate-800 ${className ?? ""}`}
            {...props}
          >
            {children}
          </code>
        );
      }
      return (
        <code
          className="rounded-md bg-slate-900/[0.05] px-1.5 py-0.5 font-mono text-[13px] text-slate-800"
          {...props}
        >
          {children}
        </code>
      );
    },
    pre: ({ children }) => (
      <pre className={`my-2 overflow-x-auto ${blockAnim}`}>{children}</pre>
    ),
    hr: () => <hr className="my-5 border-slate-200/70" />,
    a: ({ href, children }) => {
      if (href && href.startsWith("cite:")) {
        const nums = href
          .slice(5)
          .split(",")
          .map(Number)
          .filter((n) => Number.isInteger(n) && n > 0);
        return (
          <CitationCluster indices={nums} onSelect={onCitationClick} />
        );
      }
      return (
        <a
          href={href}
          target="_blank"
          rel="noopener noreferrer"
          className="text-dost-700 underline decoration-dost-500/40 underline-offset-2 transition-colors hover:text-dost-900 hover:decoration-dost-500"
        >
          {children}
        </a>
      );
    },
    table: ({ children }) => (
      <div
        className={`my-3.5 overflow-x-auto rounded-2xl border border-slate-200/80 bg-white/80 ${blockAnim}`}
      >
        <table className="min-w-full border-collapse text-left text-[13.5px]">
          {children}
        </table>
      </div>
    ),
    thead: ({ children }) => (
      <thead className="bg-slate-50/90 text-slate-700">{children}</thead>
    ),
    th: ({ children }) => (
      <th className="border-b border-slate-200/80 px-3.5 py-2.5 text-xs font-semibold uppercase tracking-wider text-slate-500">
        {animateStreamNode(children, isStreaming)}
      </th>
    ),
    td: ({ children }) => (
      <td className="border-b border-slate-100/80 px-3.5 py-2.5 align-top text-slate-700">
        {animateStreamNode(children, isStreaming)}
      </td>
    ),
  };

  return (
    <div className="space-y-3 text-[15px] leading-[1.72] text-neutral-800 selection:bg-dost-100 selection:text-dost-900">
      {segments.map((seg, idx) => {
        if (seg.type === "openui") {
          return (
            <OpenUIBlock
              key={`openui-${idx}`}
              code={seg.code}
              isStreaming={isStreaming && !seg.closed}
              onCitationClick={onCitationClick}
              onPromptSelect={onPromptSelect}
            />
          );
        }

        const normalized = normalizeDisplayMarkdown(seg.content);
        const withCitationLinks = normalized.replace(
          /[ \t]*(?:\[\d+(?:\s*,\s*\d+)*\](?!\()(?:[ \t]*,?[ \t]*\[\d+(?:\s*,\s*\d+)*\](?!\())*)/g,
          (match) => {
            const nums = Array.from(
              new Set(
                (match.match(/\d+/g) ?? [])
                  .map(Number)
                  .filter((n) => Number.isInteger(n) && n > 0),
              ),
            );
            if (nums.length === 0) return match;
            const key = nums.join(",");
            return `[[${key}]](cite:${key})`;
          },
        );

        return (
          <div key={`md-${idx}`} className="space-y-3">
            <ReactMarkdown
              remarkPlugins={[remarkGfm]}
              urlTransform={(url) => url}
              components={markdownComponents}
            >
              {withCitationLinks}
            </ReactMarkdown>
          </div>
        );
      })}

      {isStreaming && (
        <span
          aria-hidden="true"
          className="inline-flex items-center align-middle pl-0.5"
        >
          <span className="stream-orb" />
        </span>
      )}
    </div>
  );
}
