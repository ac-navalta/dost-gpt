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
    <aside className="flex h-full flex-col border-l border-slate-200/80 bg-white/95 shadow-2xl shadow-slate-900/10 backdrop-blur-xl">
      <div className="flex items-center justify-between px-5 py-4">
        <div>
          <h2 className="text-[14px] font-semibold tracking-tight text-slate-900">
            Sources
          </h2>
          <p className="text-[12px] text-slate-400">
            {sources.length} official DOST-SEI {sources.length === 1 ? "reference" : "references"}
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
          const isHighlighted = highlightedIndex === src.index;
          return (
            <div
              id={`source-card-${src.index}`}
              key={`${src.chunk_id}-${src.index}`}
              className={`rounded-2xl border p-4 transition-all duration-200 ${
                isHighlighted
                  ? "border-blue-500/50 bg-blue-50/40 ring-2 ring-blue-500/15"
                  : isCited
                    ? "border-slate-200/90 bg-white"
                    : "border-slate-100 bg-slate-50/60"
              }`}
            >
              <div className="mb-2 flex flex-wrap items-center gap-1.5">
                <span className="inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-blue-600/10 px-1.5 font-mono text-[10.5px] font-semibold text-blue-700">
                  {src.index}
                </span>
                <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[10.5px] font-medium uppercase tracking-wide text-slate-600">
                  {src.program}
                </span>
                {src.academic_year && (
                  <span
                    className={`rounded-full px-2 py-0.5 text-[10.5px] font-medium ${
                      src.is_current
                        ? "bg-emerald-50 text-emerald-700"
                        : "bg-amber-50 text-amber-700"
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
                  <p className="text-[13px] font-medium leading-snug text-slate-900">
                    {src.title}
                  </p>
                  {src.section_path && (
                    <p className="mt-0.5 truncate text-[11px] text-slate-400">
                      {src.section_path}
                    </p>
                  )}
                </div>
              </div>

              <p className="mt-2.5 text-[12.5px] leading-relaxed text-slate-600 whitespace-pre-line">
                {src.excerpt}
              </p>

              <div className="mt-3 flex items-center justify-between pt-2 text-[11px] text-slate-400">
                <span>Verified {src.last_verified_at}</span>
                <a
                  href={src.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 font-medium text-blue-600 transition-colors hover:text-blue-800"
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
