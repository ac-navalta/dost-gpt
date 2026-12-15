"use client";

import React, { useEffect } from "react";
import { ExternalLink, FileText, Globe, X } from "lucide-react";
import type { SourceDTO } from "@/lib/types";

interface SourceDrawerProps {
  sources: SourceDTO[];
  validCitations: number[];
  highlightedIndex: number | null;
  onClose: () => void;
}

export function SourceDrawer({
  sources,
  validCitations,
  highlightedIndex,
  onClose,
}: SourceDrawerProps) {
  const citedSet = new Set(validCitations);

  useEffect(() => {
    if (highlightedIndex === null) return;
    const el = document.getElementById(`source-card-${highlightedIndex}`);
    el?.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }, [highlightedIndex, sources]);

  return (
    <aside className="flex h-full flex-col border-l border-slate-200 bg-white">
      <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3">
        <div>
          <h2 className="text-sm font-semibold text-slate-900">
            Grounded Sources ({sources.length})
          </h2>
          <p className="text-xs text-slate-500">
            Verified chunks retrieved via pgvector + FTS + RRF
          </p>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 hover:text-slate-900"
          aria-label="Close sources panel"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      <div className="flex-1 space-y-3 overflow-y-auto p-4">
        {sources.map((src) => {
          const isCited = citedSet.has(src.index) || src.cited;
          const isHighlighted = highlightedIndex === src.index;
          return (
            <div
              id={`source-card-${src.index}`}
              key={`${src.chunk_id}-${src.index}`}
              className={`rounded-xl border p-3.5 transition-all ${
                isHighlighted
                  ? "border-blue-500 bg-blue-50/50 ring-2 ring-blue-200"
                  : isCited
                    ? "border-blue-200 bg-white"
                    : "border-slate-200 bg-slate-50/60"
              }`}
            >
              <div className="mb-2 flex flex-wrap items-center gap-1.5">
                <span className="inline-flex h-5 min-w-5 items-center justify-center rounded bg-blue-700 px-1.5 text-[11px] font-bold text-white">
                  [{src.index}]
                </span>
                <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-medium uppercase text-slate-700">
                  {src.program}
                </span>
                {src.academic_year && (
                  <span
                    className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${
                      src.is_current
                        ? "bg-emerald-100 text-emerald-800"
                        : "bg-amber-100 text-amber-800"
                    }`}
                  >
                    {src.is_current ? `Cycle ${src.academic_year}` : `Archived ${src.academic_year}`}
                  </span>
                )}
                {isCited && (
                  <span className="rounded-full bg-blue-100 px-2 py-0.5 text-[11px] font-semibold text-blue-800">
                    Cited
                  </span>
                )}
              </div>

              <div className="flex items-start gap-1.5">
                {src.doc_type === "pdf" ? (
                  <FileText className="mt-0.5 h-3.5 w-3.5 shrink-0 text-rose-600" />
                ) : (
                  <Globe className="mt-0.5 h-3.5 w-3.5 shrink-0 text-blue-600" />
                )}
                <div className="min-w-0">
                  <p className="text-xs font-semibold text-slate-900 leading-snug">
                    {src.title}
                  </p>
                  <p className="mt-0.5 text-[11px] text-slate-500 truncate">
                    {src.section_path}
                  </p>
                </div>
              </div>

              <p className="mt-2.5 text-xs leading-relaxed text-slate-700 whitespace-pre-line">
                {src.excerpt}
              </p>

              <div className="mt-3 flex items-center justify-between border-t border-slate-100 pt-2 text-[11px] text-slate-500">
                <span>
                  Verified {src.last_verified_at}
                  {src.rerank_score !== null && ` · Rel ${(src.rerank_score * 100).toFixed(0)}%`}
                </span>
                <a
                  href={src.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 font-medium text-blue-700 hover:underline"
                >
                  Official Source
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
