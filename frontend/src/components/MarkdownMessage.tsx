"use client";

import React from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";

interface MarkdownMessageProps {
  content: string;
  onCitationClick?: (index: number) => void;
}

/**
 * Render structured Markdown (tables, headings, lists) and upgrade inline
 * numeric citations like `[1]` into clickable interactive badges.
 */
export function MarkdownMessage({
  content,
  onCitationClick,
}: MarkdownMessageProps) {
  const withCitationLinks = content.replace(
    /\[(\d+)\](?!\()/g,
    "[[$1]](cite:$1)",
  );

  return (
    <div className="space-y-2.5 text-sm leading-relaxed text-slate-800">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        urlTransform={(url) => url}
        components={{
          h2: ({ children }) => (
            <h2 className="mt-4 mb-1.5 text-base font-bold text-slate-900">
              {children}
            </h2>
          ),
          h3: ({ children }) => (
            <h3 className="mt-3.5 mb-1 text-sm font-bold text-slate-900">
              {children}
            </h3>
          ),
          p: ({ children }) => <p className="leading-relaxed">{children}</p>,
          ul: ({ children }) => (
            <ul className="list-disc space-y-1 pl-5">{children}</ul>
          ),
          ol: ({ children }) => (
            <ol className="list-decimal space-y-1 pl-5">{children}</ol>
          ),
          li: ({ children }) => <li className="leading-relaxed">{children}</li>,
          strong: ({ children }) => (
            <strong className="font-semibold text-slate-950">{children}</strong>
          ),
          a: ({ href, children }) => {
            if (href && href.startsWith("cite:")) {
              const num = Number(href.slice(5));
              return (
                <button
                  type="button"
                  onClick={() => onCitationClick?.(num)}
                  className="mx-0.5 inline-flex items-center rounded bg-blue-100 px-1.5 py-0.5 text-[11px] font-semibold text-blue-800 hover:bg-blue-200 transition-colors align-baseline"
                  title={`Inspect official source [${num}]`}
                >
                  {children}
                </button>
              );
            }
            return (
              <a
                href={href}
                target="_blank"
                rel="noopener noreferrer"
                className="text-blue-700 underline hover:text-blue-900"
              >
                {children}
              </a>
            );
          },
          table: ({ children }) => (
            <div className="my-3 overflow-x-auto rounded-lg border border-slate-200">
              <table className="min-w-full border-collapse text-left text-xs sm:text-sm">
                {children}
              </table>
            </div>
          ),
          thead: ({ children }) => (
            <thead className="bg-slate-100 text-slate-900">{children}</thead>
          ),
          th: ({ children }) => (
            <th className="border-b border-slate-200 px-3 py-2 font-semibold">
              {children}
            </th>
          ),
          td: ({ children }) => (
            <td className="border-b border-slate-100 px-3 py-2 align-top">
              {children}
            </td>
          ),
        }}
      >
        {withCitationLinks}
      </ReactMarkdown>
    </div>
  );
}
