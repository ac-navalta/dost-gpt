"use client";

import React, { useState } from "react";

interface CitationClusterProps {
  indices: number[];
  onSelect?: (index: number, cluster?: number[]) => void;
  className?: string;
}

/**
 * Compact stacked citation element that collapses consecutive inline citations
 * (e.g. `[1][2][3]` or `[1] [2] [3] [4]`) into a single fixed-width stacked pill
 * so inline prose and OpenUI cards never stretch wide.
 *
 * - 1 citation: crisp circular badge (`1`)
 * - 2+ citations: single compact stacked pill (`1 +2`) with subtle layered card
 *   depth; clicking opens Sources to the cluster, while hovering exposes a sleek
 *   mini picker to jump directly to any individual source in the stack.
 */
export function CitationCluster({
  indices,
  onSelect,
  className = "",
}: CitationClusterProps) {
  const [open, setOpen] = useState(false);

  const unique = Array.from(
    new Set(indices.filter((n) => Number.isInteger(n) && n > 0)),
  );
  if (unique.length === 0) return null;

  if (unique.length === 1) {
    const num = unique[0];
    return (
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          onSelect?.(num, unique);
        }}
        className={`ml-1 inline-flex h-[18px] min-w-[18px] -translate-y-[1px] items-center justify-center rounded-full bg-blue-600/[0.09] px-1.5 font-mono text-[10px] font-semibold text-blue-700 transition-all duration-150 hover:bg-blue-600 hover:text-white active:scale-95 align-baseline ${className}`}
        title={`Inspect official source [${num}]`}
      >
        {num}
      </button>
    );
  }

  const lead = unique[0];
  const extraCount = unique.length - 1;
  const stackShadow =
    unique.length === 2
      ? "2px 0 0 -0.5px #fbfbfd, 3.5px 0 0 -0.5px rgba(37, 99, 235, 0.24)"
      : "2px 0 0 -0.5px #fbfbfd, 3.5px 0 0 -0.5px rgba(37, 99, 235, 0.26), 5.5px 0 0 -1px #fbfbfd, 7px 0 0 -1px rgba(37, 99, 235, 0.14)";

  return (
    <span
      className={`relative ml-1 mr-[5px] inline-flex items-center align-baseline ${className}`}
      onMouseEnter={() => setOpen(true)}
      onMouseLeave={() => setOpen(false)}
      onFocus={() => setOpen(true)}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
          setOpen(false);
        }
      }}
    >
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          onSelect?.(lead, unique);
        }}
        style={{ boxShadow: stackShadow }}
        className="inline-flex h-[18px] -translate-y-[1px] items-center gap-0.5 rounded-full bg-blue-600/[0.09] px-1.5 font-mono text-[10px] font-semibold text-blue-700 transition-all duration-150 hover:bg-blue-600 hover:text-white active:scale-95"
        title={`Sources ${unique.join(", ")} — click to inspect`}
        aria-label={`Inspect ${unique.length} cited sources: ${unique.join(", ")}`}
      >
        <span>{lead}</span>
        <span className="text-[9px] font-medium opacity-75">
          +{extraCount}
        </span>
      </button>

      {/* Lightweight hover picker to jump straight to any source in the stack */}
      {open && (
        <span
          role="menu"
          className="absolute bottom-full left-1/2 z-30 -translate-x-1/2 pb-1.5"
        >
          <span className="flex items-center gap-1 rounded-full border border-slate-200/90 bg-white/95 px-1.5 py-1 shadow-lg shadow-slate-900/10 backdrop-blur-md">
            {unique.map((num) => (
              <button
                key={num}
                type="button"
                role="menuitem"
                onClick={(e) => {
                  e.stopPropagation();
                  setOpen(false);
                  onSelect?.(num, [num]);
                }}
                className="inline-flex h-[20px] min-w-[20px] items-center justify-center rounded-full bg-blue-600/[0.08] px-1.5 font-mono text-[10px] font-semibold text-blue-700 transition-colors hover:bg-blue-600 hover:text-white"
                title={`Inspect source [${num}]`}
              >
                {num}
              </button>
            ))}
          </span>
        </span>
      )}
    </span>
  );
}
