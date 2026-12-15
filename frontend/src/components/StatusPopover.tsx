"use client";

import React, { useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { Activity, Database, RefreshCw, ThumbsDown, ThumbsUp, X } from "lucide-react";
import { fetchTelemetrySummary } from "@/lib/api";
import type { TelemetrySummaryResponse } from "@/lib/types";

export function StatusPopover() {
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [data, setData] = useState<TelemetrySummaryResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);

  async function load() {
    setLoading(true);
    setError(null);
    try {
      const summary = await fetchTelemetrySummary();
      setData(summary);
    } catch {
      setError("Backend is waking up or unreachable.");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    if (!open) return;
    void load();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    const onClickOutside = (e: MouseEvent) => {
      if (panelRef.current && !panelRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("mousedown", onClickOutside);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("mousedown", onClickOutside);
    };
  }, [open]);

  const isHealthy = data?.status === "ok";
  const lastSync = data?.corpus.last_ingestion_at
    ? new Date(data.corpus.last_ingestion_at).toLocaleDateString(undefined, {
        year: "numeric",
        month: "short",
        day: "numeric",
      })
    : "—";

  return (
    <div ref={panelRef} className="fixed right-4 top-4 z-20">
      <motion.button
        type="button"
        onClick={() => setOpen((v) => !v)}
        initial={{ opacity: 0, scale: 0.85 }}
        animate={{ opacity: open ? 1 : 0.45, scale: 1 }}
        whileHover={{ opacity: 1, scale: 1.06 }}
        whileTap={{ scale: 0.92 }}
        transition={{ duration: 0.22, ease: [0.22, 1, 0.36, 1] }}
        className="inline-flex h-9 w-9 items-center justify-center rounded-full bg-white/80 text-slate-600 shadow-sm ring-1 ring-slate-200/70 backdrop-blur-md transition-colors hover:text-slate-950"
        aria-label="System and corpus status"
        title="System & Corpus Status"
      >
        <Activity className="h-4 w-4" />
      </motion.button>

      <AnimatePresence>
        {open && (
          <motion.div
            initial={{ opacity: 0, y: -8, scale: 0.96 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -6, scale: 0.96 }}
            transition={{ duration: 0.18, ease: [0.22, 1, 0.36, 1] }}
            className="mt-2 w-80 max-w-[calc(100vw-2rem)] rounded-2xl border border-slate-200/90 bg-white/95 p-4 text-slate-800 shadow-[0_20px_50px_-20px_rgba(15,23,42,0.22)] backdrop-blur-xl"
          >
            <div className="mb-3 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <span
                  className={`h-2 w-2 rounded-full ${
                    error
                      ? "bg-rose-500"
                      : isHealthy
                        ? "bg-emerald-500"
                        : "bg-amber-400 animate-pulse"
                  }`}
                />
                <span className="text-[13px] font-semibold text-slate-950">
                  System &amp; Corpus Status
                </span>
              </div>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => void load()}
                  disabled={loading}
                  className="rounded-full p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700 disabled:opacity-50"
                  aria-label="Refresh status"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
                </button>
                <button
                  type="button"
                  onClick={() => setOpen(false)}
                  className="rounded-full p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                  aria-label="Close status panel"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>

            {error ? (
              <p className="rounded-xl bg-rose-50/70 px-3 py-2 text-[12px] text-rose-700">
                {error}
              </p>
            ) : !data ? (
              <div className="space-y-2 py-2">
                <div className="h-3 w-3/4 animate-pulse rounded bg-slate-100" />
                <div className="h-3 w-1/2 animate-pulse rounded bg-slate-100" />
              </div>
            ) : (
              <div className="space-y-3 text-[12px]">
                <div className="flex flex-wrap items-center gap-1.5 font-mono text-[11px]">
                  <span className="rounded-full bg-dost-50 px-2 py-0.5 text-dost-700 ring-1 ring-dost-200/70">
                    {data.model}
                  </span>
                  <span className="rounded-full bg-sei-50 px-2 py-0.5 text-sei-700 ring-1 ring-sei-200/70">
                    prompt {data.prompt_version}
                  </span>
                </div>

                <div className="rounded-xl border border-slate-200/75 bg-slate-50/70 p-2.5">
                  <div className="mb-1.5 flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                    <Database className="h-3 w-3" />
                    <span>DOST-SEI Corpus</span>
                  </div>
                  <div className="grid grid-cols-3 gap-2 text-center">
                    <div>
                      <div className="text-[14px] font-semibold text-slate-900">
                        {data.corpus.active_documents}
                      </div>
                      <div className="text-[10.5px] text-slate-500">Docs</div>
                    </div>
                    <div>
                      <div className="text-[14px] font-semibold text-slate-900">
                        {data.corpus.active_chunks}
                      </div>
                      <div className="text-[10.5px] text-slate-500">Chunks</div>
                    </div>
                    <div>
                      <div className="text-[12.5px] font-semibold text-slate-900 leading-5">
                        {lastSync}
                      </div>
                      <div className="text-[10.5px] text-slate-500">Last Sync</div>
                    </div>
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-2">
                  <div className="rounded-xl border border-slate-200/75 bg-white p-2.5">
                    <div className="text-[10.5px] text-slate-500">Queries Logged</div>
                    <div className="mt-0.5 text-[15px] font-semibold text-slate-900">
                      {data.total_requests}
                    </div>
                  </div>
                  <div className="rounded-xl border border-slate-200/75 bg-white p-2.5">
                    <div className="text-[10.5px] text-slate-500">Avg Latency</div>
                    <div className="mt-0.5 text-[15px] font-semibold text-slate-900">
                      {data.avg_latency_ms > 0
                        ? `${(data.avg_latency_ms / 1000).toFixed(2)}s`
                        : "—"}
                    </div>
                  </div>
                </div>

                <div className="flex items-center justify-between border-t border-slate-100 pt-2 text-[11.5px] text-slate-500">
                  <span>
                    Abstention:{" "}
                    <strong className="text-slate-800">
                      {Math.round(data.abstention_rate * 100)}%
                    </strong>
                  </span>
                  <span className="inline-flex items-center gap-2.5">
                    <span className="inline-flex items-center gap-1 text-emerald-600">
                      <ThumbsUp className="h-3 w-3" />
                      {data.thumbs_up}
                    </span>
                    <span className="inline-flex items-center gap-1 text-rose-500">
                      <ThumbsDown className="h-3 w-3" />
                      {data.thumbs_down}
                    </span>
                  </span>
                </div>
              </div>
            )}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
