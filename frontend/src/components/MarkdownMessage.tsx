"use client";

import React, { createContext, useContext, useMemo } from "react";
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

interface MarkdownRenderCtx {
  isStreaming: boolean;
  onCitationClick?: (index: number, cluster?: number[]) => void;
}

const MarkdownRenderContext = createContext<MarkdownRenderCtx>({
  isStreaming: false,
});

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
  return segment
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
}

/**
 * Normalizes accidental LaTeX math and raw HTML tags (such as `<br>`) outside
 * fenced code blocks so revealed and settled responses always render cleanly.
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
 * Renders inline `<br>` sentinels safely and, during active token reveal,
 * wraps each word token in a stable-keyed `.stream-token` span so every newly
 * mounted word glides upward and unblurs ONCE without re-animating earlier words.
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
      const tokens: Array<{ word: string; space: string }> = [];
      const tokenRe = /(\S+)(\s*)|(\s+)/g;
      let m: RegExpExecArray | null;
      while ((m = tokenRe.exec(line)) !== null) {
        if (m[1]) {
          tokens.push({ word: m[1], space: m[2] ?? "" });
        } else if (m[3]) {
          tokens.push({ word: "", space: m[3] });
        }
      }
      return (
        <React.Fragment key={`${childIdx}-l-${lineIdx}`}>
          {lineIdx > 0 && <br />}
          {tokens.length > 0
            ? tokens.map((tok, idx) =>
                tok.word ? (
                  <React.Fragment key={`${childIdx}-${lineIdx}-${idx}`}>
                    <span className="stream-token">{tok.word}</span>
                    {tok.space}
                  </React.Fragment>
                ) : (
                  <React.Fragment key={`${childIdx}-${lineIdx}-${idx}`}>
                    {tok.space}
                  </React.Fragment>
                ),
              )
            : line}
        </React.Fragment>
      );
    });
  });
}

/* -------------------------------------------------------------------------- */
/* Module-level stable ReactMarkdown component overrides                      */
/* (Stable identities prevent React from remounting DOM nodes & restarting    */
/*  CSS per-token animations on every progressive reveal tick!)               */
/* -------------------------------------------------------------------------- */

function MdH1({ children }: { children?: React.ReactNode }) {
  const { isStreaming } = useContext(MarkdownRenderContext);
  return (
    <h1 className="mt-5 mb-2 text-lg font-semibold tracking-tight text-slate-950">
      {animateStreamNode(children, isStreaming)}
    </h1>
  );
}

function MdH2({ children }: { children?: React.ReactNode }) {
  const { isStreaming } = useContext(MarkdownRenderContext);
  return (
    <h2 className="mt-5 mb-1.5 text-[16px] font-semibold tracking-tight text-slate-950">
      {animateStreamNode(children, isStreaming)}
    </h2>
  );
}

function MdH3({ children }: { children?: React.ReactNode }) {
  const { isStreaming } = useContext(MarkdownRenderContext);
  return (
    <h3 className="mt-4 mb-1 text-[15px] font-semibold tracking-tight text-slate-900">
      {animateStreamNode(children, isStreaming)}
    </h3>
  );
}

function MdP({ children }: { children?: React.ReactNode }) {
  const { isStreaming } = useContext(MarkdownRenderContext);
  return (
    <p className="leading-[1.72]">
      {animateStreamNode(children, isStreaming)}
    </p>
  );
}

function MdUl({ children }: { children?: React.ReactNode }) {
  return (
    <ul className="list-disc space-y-1.5 pl-5 marker:text-slate-300">
      {children}
    </ul>
  );
}

function MdOl({ children }: { children?: React.ReactNode }) {
  return (
    <ol className="list-decimal space-y-1.5 pl-5 marker:text-slate-400">
      {children}
    </ol>
  );
}

function MdLi({ children }: { children?: React.ReactNode }) {
  const { isStreaming } = useContext(MarkdownRenderContext);
  return (
    <li className="leading-[1.7] pl-0.5">
      {animateStreamNode(children, isStreaming)}
    </li>
  );
}

function MdStrong({ children }: { children?: React.ReactNode }) {
  const { isStreaming } = useContext(MarkdownRenderContext);
  return (
    <strong className="font-semibold text-slate-950">
      {animateStreamNode(children, isStreaming)}
    </strong>
  );
}

function MdEm({ children }: { children?: React.ReactNode }) {
  const { isStreaming } = useContext(MarkdownRenderContext);
  return (
    <em className="italic text-slate-700">
      {animateStreamNode(children, isStreaming)}
    </em>
  );
}

function MdBlockquote({ children }: { children?: React.ReactNode }) {
  return (
    <blockquote className="border-l-2 border-slate-200 pl-4 italic text-slate-600">
      {children}
    </blockquote>
  );
}

function MdCode({
  className,
  children,
  ...props
}: React.HTMLAttributes<HTMLElement>) {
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
}

function MdPre({ children }: { children?: React.ReactNode }) {
  return <pre className="my-2 overflow-x-auto">{children}</pre>;
}

function MdHr() {
  return <hr className="my-5 border-slate-200/70" />;
}

function MdA({
  href,
  children,
}: {
  href?: string;
  children?: React.ReactNode;
}) {
  const { onCitationClick } = useContext(MarkdownRenderContext);
  if (href && href.startsWith("cite:")) {
    const nums = href
      .slice(5)
      .split(",")
      .map(Number)
      .filter((n) => Number.isInteger(n) && n > 0);
    return <CitationCluster indices={nums} onSelect={onCitationClick} />;
  }
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className="text-dost-600 underline decoration-dost-600/35 underline-offset-2 transition-colors hover:text-dost-800 hover:decoration-dost-600"
    >
      {children}
    </a>
  );
}

function MdTable({ children }: { children?: React.ReactNode }) {
  return (
    <div className="my-3.5 overflow-x-auto rounded-2xl border border-slate-200/80 bg-white/80">
      <table className="min-w-full border-collapse text-left text-[13.5px]">
        {children}
      </table>
    </div>
  );
}

function MdThead({ children }: { children?: React.ReactNode }) {
  return <thead className="bg-slate-50/90 text-slate-700">{children}</thead>;
}

function MdTh({ children }: { children?: React.ReactNode }) {
  const { isStreaming } = useContext(MarkdownRenderContext);
  return (
    <th className="border-b border-slate-200/80 px-3.5 py-2.5 text-xs font-semibold uppercase tracking-wider text-slate-500">
      {animateStreamNode(children, isStreaming)}
    </th>
  );
}

function MdTd({ children }: { children?: React.ReactNode }) {
  const { isStreaming } = useContext(MarkdownRenderContext);
  return (
    <td className="border-b border-slate-100/80 px-3.5 py-2.5 align-top text-slate-700">
      {animateStreamNode(children, isStreaming)}
    </td>
  );
}

const STABLE_MARKDOWN_COMPONENTS: React.ComponentProps<
  typeof ReactMarkdown
>["components"] = {
  h1: MdH1,
  h2: MdH2,
  h3: MdH3,
  p: MdP,
  ul: MdUl,
  ol: MdOl,
  li: MdLi,
  strong: MdStrong,
  em: MdEm,
  blockquote: MdBlockquote,
  code: MdCode,
  pre: MdPre,
  hr: MdHr,
  a: MdA,
  table: MdTable,
  thead: MdThead,
  th: MdTh,
  td: MdTd,
};

const REMARK_PLUGINS = [remarkGfm];
const IDENTITY_URL_TRANSFORM = (url: string) => url;

/**
 * Clean editorial Markdown renderer with:
 * - Stable module-level component overrides so per-token `.stream-token`
 *   animations mount ONCE per newly revealed word and never flicker/reset
 * - Clickable compact stacked inline citations `[1]`
 * - Progressive OpenUI widget segments
 */
export function MarkdownMessage({
  content,
  isStreaming = false,
  onCitationClick,
  onPromptSelect,
}: MarkdownMessageProps) {
  const segments = splitHybridContent(content, isStreaming);
  const ctxValue = useMemo<MarkdownRenderCtx>(
    () => ({ isStreaming, onCitationClick }),
    [isStreaming, onCitationClick],
  );

  return (
    <MarkdownRenderContext.Provider value={ctxValue}>
      <div className="space-y-3 text-[15px] leading-[1.72] text-slate-800 selection:bg-dost-100 selection:text-dost-950">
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
                remarkPlugins={REMARK_PLUGINS}
                urlTransform={IDENTITY_URL_TRANSFORM}
                components={STABLE_MARKDOWN_COMPONENTS}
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
    </MarkdownRenderContext.Provider>
  );
}
