"use client";

import React, { createContext, useContext, useMemo, useState } from "react";
import { createLibrary, defineComponent, useIsStreaming } from "@openuidev/react-lang";
import { motion } from "framer-motion";
import {
  AlertTriangle,
  ArrowUpRight,
  Calendar,
  Check,
  Compass,
  ExternalLink,
  Info,
  Search,
  Sparkles,
} from "lucide-react";
import { z } from "zod/v4";

const TRUSTED_LINK_SUFFIXES = [
  "science-scholarships.ph",
  "dost.gov.ph",
  "gov.ph",
  "edu.ph",
];

function sanitizeOfficialUrl(raw?: string): string | null {
  if (!raw) return null;
  try {
    const parsed = new URL(raw.trim());
    if (parsed.protocol !== "https:") return null;
    const host = parsed.hostname.toLowerCase().replace(/\.$/, "");
    const allowed = TRUSTED_LINK_SUFFIXES.some(
      (suffix) => host === suffix || host.endsWith(`.${suffix}`),
    );
    return allowed ? parsed.toString() : null;
  } catch {
    return null;
  }
}

export interface OpenUIInteractionHandlers {
  onCitationClick?: (index: number) => void;
  onPromptSelect?: (prompt: string) => void;
}

export const OpenUIInteractionContext = createContext<OpenUIInteractionHandlers>({});

interface ChecklistStateValue {
  checkedMap: Record<string, boolean>;
  toggleItem: (key: string) => void;
}

const ChecklistContext = createContext<ChecklistStateValue | null>(null);
const ComparisonColumnsContext = createContext<number | null>(null);

function CitationBadges({ citations }: { citations?: number[] }) {
  const { onCitationClick } = useContext(OpenUIInteractionContext);
  if (!citations || citations.length === 0) return null;

  const unique = Array.from(
    new Set(citations.filter((n) => Number.isInteger(n) && n > 0)),
  );
  if (unique.length === 0) return null;

  return (
    <span className="inline-flex flex-wrap items-center gap-1 align-baseline">
      {unique.map((num) => (
        <button
          key={num}
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onCitationClick?.(num);
          }}
          className="inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-full bg-blue-600/[0.08] px-1.5 font-mono text-[10.5px] font-medium text-blue-700 transition-all duration-150 hover:bg-blue-600 hover:text-white hover:scale-105 active:scale-95"
          title={`Inspect official source [${num}]`}
        >
          {num}
        </button>
      ))}
    </span>
  );
}

/* -------------------------------------------------------------------------- */
/* Child Item Components                                                      */
/* -------------------------------------------------------------------------- */

export const BenefitItem = defineComponent({
  name: "BenefitItem",
  description:
    "A single financial privilege or allowance item inside PrivilegeGrid.",
  props: z.object({
    label: z.string().describe("Privilege name, e.g. 'Monthly Living Allowance'"),
    amount: z.string().describe("Exact PHP amount or entitlement, e.g. 'PHP 8,000/month'"),
    citations: z
      .array(z.number().int().positive())
      .optional()
      .describe("1-based source numbers backing this entitlement"),
    note: z
      .string()
      .optional()
      .describe("Optional short condition or frequency note"),
  }),
  component: ({ props }) => (
    <div className="group flex flex-col justify-between gap-1.5 rounded-xl border border-slate-200/75 bg-white/95 p-3.5 transition-all duration-200 hover:border-blue-200/90 hover:shadow-[0_6px_20px_-12px_rgba(37,99,235,0.22)]">
      <div className="flex items-start justify-between gap-2">
        <span className="text-[12.5px] font-medium leading-snug text-slate-600">
          {props.label}
        </span>
        <CitationBadges citations={props.citations} />
      </div>
      <div className="text-[16px] font-semibold tracking-tight text-slate-950">
        {props.amount}
      </div>
      {props.note && (
        <p className="text-[12px] leading-relaxed text-slate-500">{props.note}</p>
      )}
    </div>
  ),
});

export const TimelineStep = defineComponent({
  name: "TimelineStep",
  description: "One dated milestone inside DeadlineTimeline.",
  props: z.object({
    date: z.string().describe("Exact date or period, e.g. '17 August 2026'"),
    event: z.string().describe("Milestone title, e.g. 'Start of Online Application'"),
    citations: z
      .array(z.number().int().positive())
      .optional()
      .describe("1-based source numbers backing this date"),
    detail: z.string().optional().describe("Optional short clarification"),
  }),
  component: ({ props }) => (
    <li className="relative pb-4 pl-6 last:pb-0">
      <span
        aria-hidden="true"
        className="absolute left-[4.5px] top-[7px] h-2 w-2 rounded-full bg-blue-600 ring-4 ring-blue-600/10"
      />
      <div className="flex flex-wrap items-center gap-2">
        <span className="inline-flex items-center gap-1 rounded-full bg-blue-600/[0.07] px-2.5 py-0.5 font-mono text-[11.5px] font-medium text-blue-700">
          <Calendar className="h-3 w-3" />
          {props.date}
        </span>
        <CitationBadges citations={props.citations} />
      </div>
      <div className="mt-1 text-[14px] font-semibold text-slate-900">
        {props.event}
      </div>
      {props.detail && (
        <p className="mt-0.5 text-[12.5px] leading-relaxed text-slate-500">
          {props.detail}
        </p>
      )}
    </li>
  ),
});

export const ChecklistItem = defineComponent({
  name: "ChecklistItem",
  description:
    "An interactive checkable eligibility criterion or documentary requirement inside EligibilityChecklist.",
  props: z.object({
    label: z.string().describe("Requirement or form name"),
    citations: z
      .array(z.number().int().positive())
      .optional()
      .describe("1-based source numbers backing this item"),
    detail: z.string().optional().describe("Optional specific condition or rule"),
    tag: z
      .string()
      .optional()
      .describe("Short optional pill such as 'Required', 'STEM', 'If applicable'"),
    url: z
      .string()
      .optional()
      .describe("Optional official HTTPS URL to the form or portal from retrieved sources"),
  }),
  component: ({ props, statementId }) => {
    const checklist = useContext(ChecklistContext);
    const isStreaming = useIsStreaming();
    const itemKey = statementId ?? props.label;
    const isChecked = Boolean(checklist?.checkedMap[itemKey]);
    const safeUrl = sanitizeOfficialUrl(props.url);

    return (
      <div
        role="checkbox"
        aria-checked={isChecked}
        tabIndex={isStreaming ? -1 : 0}
        onClick={() => {
          if (!isStreaming) checklist?.toggleItem(itemKey);
        }}
        onKeyDown={(e) => {
          if (!isStreaming && (e.key === "Enter" || e.key === " ")) {
            e.preventDefault();
            checklist?.toggleItem(itemKey);
          }
        }}
        className={`flex cursor-pointer items-start gap-3 rounded-xl border px-3.5 py-2.5 transition-all duration-150 select-none ${
          isChecked
            ? "border-emerald-200/90 bg-emerald-50/40"
            : "border-slate-200/70 bg-white/90 hover:border-slate-300/90"
        }`}
      >
        <span
          className={`mt-0.5 flex h-[18px] w-[18px] shrink-0 items-center justify-center rounded-md border transition-colors ${
            isChecked
              ? "border-emerald-600 bg-emerald-600 text-white"
              : "border-slate-300 bg-white text-transparent"
          }`}
        >
          <Check className="h-3 w-3 stroke-[2.75]" />
        </span>

        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <span
              className={`text-[13.5px] font-medium leading-snug transition-colors ${
                isChecked ? "text-slate-500 line-through" : "text-slate-900"
              }`}
            >
              {props.label}
            </span>
            {props.tag && (
              <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[10.5px] font-medium text-slate-600">
                {props.tag}
              </span>
            )}
            {safeUrl && (
              <a
                href={safeUrl}
                target="_blank"
                rel="noopener noreferrer"
                onClick={(e) => e.stopPropagation()}
                className="inline-flex items-center gap-0.5 rounded-full bg-blue-50 px-2 py-0.5 text-[10.5px] font-medium text-blue-700 hover:bg-blue-100"
              >
                <span>Form</span>
                <ExternalLink className="h-2.5 w-2.5" />
              </a>
            )}
            <CitationBadges citations={props.citations} />
          </div>
          {props.detail && (
            <p className="mt-0.5 text-[12.5px] leading-relaxed text-slate-500">
              {props.detail}
            </p>
          )}
        </div>
      </div>
    );
  },
});

export const ComparisonRow = defineComponent({
  name: "ComparisonRow",
  description: "One comparison row inside ProgramComparison.",
  props: z.object({
    metric: z.string().describe("First column label (program or criterion name)"),
    values: z
      .array(z.string())
      .describe("Array of strings for the remaining columns in exact order"),
    citations: z
      .array(z.number().int().positive())
      .optional()
      .describe("1-based source numbers backing this row"),
  }),
  component: ({ props }) => {
    const expectedValueCols = useContext(ComparisonColumnsContext);
    const rawValues = props.values ?? [];
    const colCount = expectedValueCols ?? rawValues.length;
    const cells =
      colCount > 0
        ? Array.from({ length: colCount }, (_, i) => rawValues[i] ?? "—")
        : rawValues;

    return (
      <tr className="border-b border-slate-100/80 last:border-b-0 transition-colors hover:bg-slate-50/50">
        <td className="px-3.5 py-2.5 align-top font-medium text-slate-900">
          <div className="flex flex-wrap items-center gap-1.5">
            <span>{props.metric}</span>
            <CitationBadges citations={props.citations} />
          </div>
        </td>
        {cells.map((val, idx) => (
          <td key={idx} className="px-3.5 py-2.5 align-top text-slate-700">
            {val}
          </td>
        ))}
      </tr>
    );
  },
});

/* -------------------------------------------------------------------------- */
/* Primary DOST-SEI Widgets                                                   */
/* -------------------------------------------------------------------------- */

export const PrivilegeGrid = defineComponent({
  name: "PrivilegeGrid",
  description:
    "Responsive grid of financial privileges, stipends, and allowances for a DOST-SEI scholarship program.",
  props: z.object({
    title: z.string().describe("Widget heading, e.g. 'S&T Undergraduate Privileges'"),
    items: z
      .array(BenefitItem.ref)
      .describe("List of BenefitItem entitlements"),
    subtitle: z
      .string()
      .optional()
      .describe("Optional program or academic year context"),
  }),
  component: ({ props, renderNode }) => (
    <section className="rounded-2xl border border-slate-200/80 bg-slate-50/60 p-4">
      <div className="mb-3">
        <h4 className="text-[14.5px] font-semibold tracking-tight text-slate-950">
          {props.title}
        </h4>
        {props.subtitle && (
          <p className="mt-0.5 text-[12.5px] text-slate-500">{props.subtitle}</p>
        )}
      </div>
      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
        {(props.items ?? []).map((item, idx) => (
          <React.Fragment key={idx}>{renderNode(item)}</React.Fragment>
        ))}
      </div>
    </section>
  ),
});

export const DeadlineTimeline = defineComponent({
  name: "DeadlineTimeline",
  description:
    "Chronological timeline of official application, test permit, exam, and release dates.",
  props: z.object({
    title: z.string().describe("Timeline title, e.g. '2027 Undergraduate Application Schedule'"),
    steps: z.array(TimelineStep.ref).describe("Ordered list of TimelineStep milestones"),
    cycle: z
      .string()
      .optional()
      .describe("Academic year or cycle label, e.g. 'AY 2027-2028'"),
  }),
  component: ({ props, renderNode }) => (
    <section className="rounded-2xl border border-slate-200/80 bg-white/90 p-4">
      <div className="mb-3.5 flex flex-wrap items-center justify-between gap-2">
        <h4 className="text-[14.5px] font-semibold tracking-tight text-slate-950">
          {props.title}
        </h4>
        {props.cycle && (
          <span className="rounded-full border border-blue-200/80 bg-blue-50/70 px-2.5 py-0.5 font-mono text-[11px] font-medium text-blue-700">
            {props.cycle}
          </span>
        )}
      </div>
      <ol className="relative ml-1 before:absolute before:bottom-2 before:left-[8px] before:top-2 before:w-px before:bg-slate-200">
        {(props.steps ?? []).map((step, idx) => (
          <React.Fragment key={idx}>{renderNode(step)}</React.Fragment>
        ))}
      </ol>
    </section>
  ),
});

export const EligibilityChecklist = defineComponent({
  name: "EligibilityChecklist",
  description:
    "Interactive self-check list for scholarship eligibility criteria or required application documents/forms.",
  props: z.object({
    title: z.string().describe("Checklist heading"),
    items: z
      .array(ChecklistItem.ref)
      .describe("List of ChecklistItem entries"),
    subtitle: z.string().optional().describe("Optional short instruction or scope"),
  }),
  component: ({ props, renderNode }) => {
    const [checkedMap, setCheckedMap] = useState<Record<string, boolean>>({});
    const total = props.items?.length ?? 0;
    const checkedCount = Object.values(checkedMap).filter(Boolean).length;
    const pct = total > 0 ? Math.round((checkedCount / total) * 100) : 0;

    const ctxValue = useMemo<ChecklistStateValue>(
      () => ({
        checkedMap,
        toggleItem: (key: string) =>
          setCheckedMap((prev) => ({ ...prev, [key]: !prev[key] })),
      }),
      [checkedMap],
    );

    return (
      <ChecklistContext.Provider value={ctxValue}>
        <section className="rounded-2xl border border-slate-200/80 bg-slate-50/60 p-4">
          <div className="mb-3 flex flex-wrap items-start justify-between gap-2">
            <div>
              <h4 className="text-[14.5px] font-semibold tracking-tight text-slate-950">
                {props.title}
              </h4>
              {props.subtitle && (
                <p className="mt-0.5 text-[12.5px] text-slate-500">
                  {props.subtitle}
                </p>
              )}
            </div>
            {total > 0 && (
              <span className="rounded-full bg-white px-2.5 py-0.5 font-mono text-[11px] font-medium text-slate-600 ring-1 ring-slate-200/80">
                {checkedCount}/{total} checked
              </span>
            )}
          </div>

          {total > 0 && (
            <div className="mb-3 h-1.5 w-full overflow-hidden rounded-full bg-slate-200/75">
              <div
                className="h-full rounded-full bg-emerald-500 transition-all duration-300 ease-out"
                style={{ width: `${pct}%` }}
              />
            </div>
          )}

          <div className="space-y-2">
            {(props.items ?? []).map((item, idx) => (
              <React.Fragment key={idx}>{renderNode(item)}</React.Fragment>
            ))}
          </div>
        </section>
      </ChecklistContext.Provider>
    );
  },
});

export const ProgramComparison = defineComponent({
  name: "ProgramComparison",
  description:
    "Side-by-side structured comparison table across two or more DOST-SEI programs or tracks.",
  props: z.object({
    title: z.string().describe("Comparison heading"),
    columns: z
      .array(z.string())
      .describe(
        "All column headers including the first column, e.g. ['Program', 'Target Level', 'Monthly Stipend']",
      ),
    rows: z.array(ComparisonRow.ref).describe("ComparisonRow items"),
  }),
  component: ({ props, renderNode }) => {
    const isStreaming = useIsStreaming();
    const [filterText, setFilterText] = useState("");
    const rawCols = (props.columns ?? []).filter(
      (c): c is string => typeof c === "string" && c.trim().length > 0,
    );
    const rows = props.rows ?? [];
    const maxValuesLen = rows.reduce((max, row) => {
      const node = row as { props?: { values?: unknown } } | null | undefined;
      const len = Array.isArray(node?.props?.values) ? node.props.values.length : 0;
      return Math.max(max, len);
    }, 0);

    // Self-healing header alignment:
    // - If columns includes the first-column header (columns.length === maxValuesLen + 1), use directly.
    // - If columns omitted the first-column header (columns.length === maxValuesLen), prepend "Feature".
    // - Once streaming completes, trim any trailing headers that have no row values at all.
    let headers: string[];
    if (maxValuesLen > 0 && rawCols.length === maxValuesLen) {
      headers = ["Feature", ...rawCols];
    } else if (!isStreaming && maxValuesLen > 0 && rawCols.length > maxValuesLen + 1) {
      headers = rawCols.slice(0, maxValuesLen + 1);
    } else if (rawCols.length > 0) {
      headers = rawCols;
    } else {
      headers = ["Feature", ...Array.from({ length: maxValuesLen }, (_, i) => `Column ${i + 1}`)];
    }

    const expectedValueCols = Math.max(0, headers.length - 1);
    const query = filterText.trim().toLowerCase();
    const visibleRows = query
      ? rows.filter((row) => {
          const node = row as
            | { props?: { metric?: string; values?: string[] } }
            | null
            | undefined;
          const haystack = [
            node?.props?.metric ?? "",
            ...(Array.isArray(node?.props?.values) ? node.props.values : []),
          ]
            .join(" ")
            .toLowerCase();
          return haystack.includes(query);
        })
      : rows;

    return (
      <ComparisonColumnsContext.Provider value={expectedValueCols}>
        <section className="overflow-hidden rounded-2xl border border-slate-200/80 bg-white/95">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200/75 bg-slate-50/70 px-4 py-3">
            <h4 className="text-[14.5px] font-semibold tracking-tight text-slate-950">
              {props.title}
            </h4>
            {rows.length >= 5 && (
              <div className="relative">
                <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                <input
                  type="text"
                  value={filterText}
                  onChange={(e) => setFilterText(e.target.value)}
                  disabled={isStreaming}
                  placeholder="Filter rows..."
                  aria-label="Filter comparison rows"
                  className="w-40 rounded-full border border-slate-200 bg-white py-1 pl-7 pr-3 text-[12px] text-slate-700 placeholder:text-slate-400 focus:border-blue-400 focus:outline-none sm:w-48"
                />
              </div>
            )}
          </div>
          <div className="overflow-x-auto">
            <table className="min-w-full border-collapse text-left text-[13.5px]">
              <thead className="bg-slate-50/90 text-slate-600">
                <tr>
                  {headers.map((col, idx) => (
                    <th
                      key={idx}
                      className="border-b border-slate-200/80 px-3.5 py-2.5 text-[11.5px] font-semibold uppercase tracking-wider text-slate-500"
                    >
                      {col}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {visibleRows.length > 0 ? (
                  visibleRows.map((row, idx) => (
                    <React.Fragment key={idx}>{renderNode(row)}</React.Fragment>
                  ))
                ) : (
                  <tr>
                    <td
                      colSpan={Math.max(1, headers.length)}
                      className="px-4 py-4 text-center text-[13px] text-slate-400"
                    >
                      No matching rows for &ldquo;{filterText}&rdquo;.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </section>
      </ComparisonColumnsContext.Provider>
    );
  },
});

export const InfoCallout = defineComponent({
  name: "InfoCallout",
  description:
    "Highlighted note or warning box for critical rules (disqualification warnings, return of service, email rules).",
  props: z.object({
    title: z.string().describe("Short callout heading"),
    body: z.string().describe("Concise factual message"),
    tone: z
      .enum(["info", "warning", "tip"])
      .optional()
      .describe("Visual tone: 'info', 'warning', or 'tip'"),
    citations: z
      .array(z.number().int().positive())
      .optional()
      .describe("1-based source numbers"),
  }),
  component: ({ props }) => {
    const tone = props.tone ?? "info";
    const styles =
      tone === "warning"
        ? "border-amber-200/90 bg-amber-50/70 text-amber-950"
        : tone === "tip"
          ? "border-emerald-200/90 bg-emerald-50/60 text-emerald-950"
          : "border-blue-200/80 bg-blue-50/60 text-slate-900";
    const Icon =
      tone === "warning" ? AlertTriangle : tone === "tip" ? Sparkles : Info;
    const iconColor =
      tone === "warning"
        ? "text-amber-600"
        : tone === "tip"
          ? "text-emerald-600"
          : "text-blue-600";

    return (
      <div className={`flex items-start gap-3 rounded-2xl border p-3.5 ${styles}`}>
        <Icon className={`mt-0.5 h-4 w-4 shrink-0 ${iconColor}`} />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[13.5px] font-semibold">{props.title}</span>
            <CitationBadges citations={props.citations} />
          </div>
          <p className="mt-0.5 text-[13px] leading-relaxed opacity-90">
            {props.body}
          </p>
        </div>
      </div>
    );
  },
});

export const FollowUpChips = defineComponent({
  name: "FollowUpChips",
  description:
    "Clickable follow-up scholarship questions that the student can tap to continue the conversation.",
  props: z.object({
    prompts: z
      .array(z.string())
      .describe("2 to 3 concise, relevant DOST-SEI follow-up questions"),
  }),
  component: ({ props }) => {
    const { onPromptSelect } = useContext(OpenUIInteractionContext);
    const isStreaming = useIsStreaming();
    const prompts = (props.prompts ?? []).filter((p) => p && p.trim().length > 0);
    if (prompts.length === 0) return null;

    return (
      <div className="flex flex-wrap items-center gap-2 pt-0.5">
        {prompts.slice(0, 3).map((prompt, idx) => (
          <button
            key={idx}
            type="button"
            disabled={isStreaming}
            onClick={() => onPromptSelect?.(prompt)}
            className="inline-flex items-center gap-1.5 rounded-full border border-slate-200/90 bg-white px-3 py-1.5 text-left text-[12.5px] font-medium text-slate-700 shadow-[0_1px_2px_rgba(15,23,42,0.03)] transition-all duration-150 hover:border-blue-300 hover:bg-blue-50/50 hover:text-blue-800 active:scale-[0.98] disabled:cursor-default disabled:opacity-50"
          >
            <span>{prompt}</span>
            <ArrowUpRight className="h-3.5 w-3.5 shrink-0 text-slate-400" />
          </button>
        ))}
      </div>
    );
  },
});

export const CourseDirectory = defineComponent({
  name: "CourseDirectory",
  description:
    "Searchable directory of DOST-SEI priority S&T degree courses or consortium partner universities.",
  props: z.object({
    title: z.string().describe("Directory heading, e.g. 'ASTHRDP Partner Universities'"),
    items: z
      .array(z.string())
      .describe("List of priority courses or partner university names"),
    citations: z
      .array(z.number().int().positive())
      .optional()
      .describe("1-based source numbers backing this directory"),
    subtitle: z.string().optional().describe("Optional scope note"),
  }),
  component: ({ props }) => {
    const isStreaming = useIsStreaming();
    const [search, setSearch] = useState("");
    const allItems = (props.items ?? []).filter((s) => typeof s === "string" && s.trim().length > 0);
    const q = search.trim().toLowerCase();
    const filtered = q ? allItems.filter((item) => item.toLowerCase().includes(q)) : allItems;

    return (
      <section className="rounded-2xl border border-slate-200/80 bg-slate-50/60 p-4">
        <div className="mb-3 flex flex-wrap items-start justify-between gap-2">
          <div>
            <div className="flex flex-wrap items-center gap-1.5">
              <h4 className="text-[14.5px] font-semibold tracking-tight text-slate-950">
                {props.title}
              </h4>
              <CitationBadges citations={props.citations} />
            </div>
            {props.subtitle && (
              <p className="mt-0.5 text-[12.5px] text-slate-500">{props.subtitle}</p>
            )}
          </div>
          <span className="rounded-full bg-white px-2.5 py-0.5 font-mono text-[11px] font-medium text-slate-600 ring-1 ring-slate-200/80">
            {filtered.length}/{allItems.length}
          </span>
        </div>

        <div className="relative mb-3">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            disabled={isStreaming}
            placeholder="Filter courses or universities..."
            aria-label="Filter courses or universities"
            className="w-full rounded-xl border border-slate-200/90 bg-white py-2 pl-8 pr-3 text-[13px] text-slate-800 placeholder:text-slate-400 focus:border-blue-400 focus:outline-none"
          />
        </div>

        {filtered.length > 0 ? (
          <div className="flex max-h-56 flex-wrap gap-1.5 overflow-y-auto pr-1">
            {filtered.map((item, idx) => (
              <span
                key={idx}
                className="inline-flex items-center rounded-lg border border-slate-200/80 bg-white px-2.5 py-1 text-[12.5px] text-slate-700"
              >
                {item}
              </span>
            ))}
          </div>
        ) : (
          <p className="py-3 text-center text-[12.5px] text-slate-400">
            No matches for &ldquo;{search}&rdquo;.
          </p>
        )}
      </section>
    );
  },
});

type ScreenerLevel =
  | "g12_stem"
  | "g12_nonstem_top5"
  | "college_2nd_yr"
  | "grad_stem"
  | "educator";

const SCREENER_LEVELS: { id: ScreenerLevel; label: string }[] = [
  { id: "g12_stem", label: "Grade 12 (STEM)" },
  { id: "g12_nonstem_top5", label: "Grade 12 (Non-STEM Top 5%)" },
  { id: "college_2nd_yr", label: "Regular 2nd-Year College" },
  { id: "grad_stem", label: "BS / MS Graduate (S&T / Eng'g)" },
  { id: "educator", label: "Science / Math Teacher or Faculty" },
];

export const EligibilityScreener = defineComponent({
  name: "EligibilityScreener",
  description:
    "Interactive DOST-SEI scholarship matcher letting students select their academic level, citizenship, and IP status to discover matching scholarship programs.",
  props: z.object({
    title: z.string().describe("Screener heading, e.g. 'Find Your Matching DOST-SEI Scholarship'"),
    citations: z
      .array(z.number().int().positive())
      .optional()
      .describe("1-based source numbers backing the eligibility guidance"),
    subtitle: z.string().optional().describe("Optional short helper note"),
  }),
  component: ({ props }) => {
    const { onPromptSelect } = useContext(OpenUIInteractionContext);
    const isStreaming = useIsStreaming();
    const [level, setLevel] = useState<ScreenerLevel>("g12_stem");
    const [filipino, setFilipino] = useState(true);
    const [isIp, setIsIp] = useState(false);

    const matches = useMemo(() => {
      if (!filipino) {
        return [] as { name: string; note: string; prompt: string }[];
      }
      const list: { name: string; note: string; prompt: string }[] = [];
      if (level === "g12_stem" || level === "g12_nonstem_top5") {
        list.push({
          name: "S&T Undergraduate Scholarships (RA 7687 & Merit)",
          note: "For graduating/past Grade 12 students with no prior college units.",
          prompt: "What are the complete eligibility rules, forms, and benefits for the DOST S&T Undergraduate Scholarship?",
        });
        if (isIp) {
          list.push({
            name: "BEST for IP Scholarship Program (NVSU)",
            note: "For NCIP-recognized Indigenous Peoples incoming freshmen at NVSU (household income ≤ PHP 400,000/yr).",
            prompt: "Tell me about the BEST for IP Scholarship Program eligibility, priority courses, and requirements.",
          });
        }
      } else if (level === "college_2nd_yr") {
        list.push({
          name: "Junior Level Science Scholarships — JLSS (Merit, RA 7687, RA 10612)",
          note: "For regular 2nd-year college students in priority S&T courses with GWA ≥ 83% and no failing/conditional marks.",
          prompt: "What are the eligibility requirements, GWA cutoff, and benefits of the JLSS scholarship?",
        });
      } else if (level === "grad_stem") {
        list.push(
          {
            name: "ASTHRDP (MS / PhD in Sciences)",
            note: "Full-time graduate studies at NSC consortium universities (age ≤ 50).",
            prompt: "What are the eligibility requirements, partner universities, and stipends for ASTHRDP?",
          },
          {
            name: "ERDT (MS / PhD in Engineering)",
            note: "Full-time graduate engineering studies at ERDT consortium universities (age ≤ 50).",
            prompt: "What are the eligibility criteria, benefits, and partner universities for ERDT?",
          },
          {
            name: "STRAND (Regional Graduate S&T)",
            note: "Graduate STEM degrees at regional STRAND delivering universities (age ≤ 50).",
            prompt: "Explain STRAND 1, STRAND 2, and STRAND-N graduate scholarships.",
          },
          {
            name: "Foreign Graduate Scholarships (FGS)",
            note: "Specialized MS/PhD abroad (including USask, UAlberta, France Excellence; age ≤ 50).",
            prompt: "What are the eligibility requirements and partner programs under DOST Foreign Graduate Scholarships?",
          },
        );
      } else if (level === "educator") {
        list.push(
          {
            name: "CBPSME (MS / PhD in Science & Math Education)",
            note: "For qualified S&T teachers, DepEd personnel, and TEI faculty at NCGSME universities (full-time & UPOU part-time).",
            prompt: "What are the CBPSME eligibility requirements, DepEd rules, and benefits?",
          },
          {
            name: "STRAND (Faculty Development in Regions)",
            note: "Strengthens faculty profiles in regional universities pursuing graduate STEM degrees.",
            prompt: "What are the eligibility criteria and privileges for STRAND faculty applicants?",
          },
        );
      }
      return list;
    }, [level, filipino, isIp]);

    return (
      <section className="rounded-2xl border border-slate-200/80 bg-slate-50/70 p-4">
        <div className="mb-3 flex flex-wrap items-start justify-between gap-2">
          <div>
            <div className="flex flex-wrap items-center gap-1.5">
              <Compass className="h-4 w-4 text-blue-600" />
              <h4 className="text-[14.5px] font-semibold tracking-tight text-slate-950">
                {props.title}
              </h4>
              <CitationBadges citations={props.citations} />
            </div>
            {props.subtitle && (
              <p className="mt-0.5 text-[12.5px] text-slate-500">{props.subtitle}</p>
            )}
          </div>
        </div>

        <div className="space-y-3">
          <div>
            <div className="mb-1.5 text-[11.5px] font-semibold uppercase tracking-wider text-slate-500">
              1. Academic Profile
            </div>
            <div className="flex flex-wrap gap-1.5">
              {SCREENER_LEVELS.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  disabled={isStreaming}
                  onClick={() => setLevel(opt.id)}
                  className={`rounded-full px-3 py-1 text-[12px] font-medium transition-colors ${
                    level === opt.id
                      ? "bg-blue-600 text-white shadow-xs"
                      : "border border-slate-200/90 bg-white text-slate-700 hover:border-blue-300"
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-4 text-[12.5px] text-slate-700">
            <label className="inline-flex cursor-pointer items-center gap-2 select-none">
              <input
                type="checkbox"
                checked={filipino}
                disabled={isStreaming}
                onChange={(e) => setFilipino(e.target.checked)}
                className="h-3.5 w-3.5 rounded border-slate-300 text-blue-600 focus:ring-blue-500"
              />
              <span>Filipino citizen</span>
            </label>
            {(level === "g12_stem" || level === "g12_nonstem_top5") && (
              <label className="inline-flex cursor-pointer items-center gap-2 select-none">
                <input
                  type="checkbox"
                  checked={isIp}
                  disabled={isStreaming}
                  onChange={(e) => setIsIp(e.target.checked)}
                  className="h-3.5 w-3.5 rounded border-slate-300 text-blue-600 focus:ring-blue-500"
                />
                <span>NCIP-recognized Indigenous Peoples (IP)</span>
              </label>
            )}
          </div>

          <div className="space-y-2 border-t border-slate-200/75 pt-3">
            <div className="text-[11.5px] font-semibold uppercase tracking-wider text-slate-500">
              Matching DOST-SEI Programs ({matches.length})
            </div>
            {matches.length === 0 ? (
              <p className="rounded-xl border border-amber-200/80 bg-amber-50/70 px-3.5 py-2.5 text-[12.5px] text-amber-900">
                All DOST-SEI scholarships require Filipino citizenship (natural-born for undergraduate programs).
              </p>
            ) : (
              matches.map((m) => (
                <div
                  key={m.name}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200/80 bg-white p-3"
                >
                  <div className="min-w-0 flex-1">
                    <div className="text-[13.5px] font-semibold text-slate-900">{m.name}</div>
                    <p className="mt-0.5 text-[12px] text-slate-500">{m.note}</p>
                  </div>
                  <button
                    type="button"
                    disabled={isStreaming}
                    onClick={() => onPromptSelect?.(m.prompt)}
                    className="inline-flex shrink-0 items-center gap-1 rounded-full border border-blue-200 bg-blue-50/70 px-2.5 py-1 text-[11.5px] font-medium text-blue-700 transition-colors hover:bg-blue-600 hover:text-white"
                  >
                    <span>Explore</span>
                    <ArrowUpRight className="h-3 w-3" />
                  </button>
                </div>
              ))
            )}
          </div>
        </div>
      </section>
    );
  },
});

/* -------------------------------------------------------------------------- */
/* Root Container & Library Registry                                          */
/* -------------------------------------------------------------------------- */

const WidgetUnion = z.union([
  PrivilegeGrid.ref,
  DeadlineTimeline.ref,
  EligibilityChecklist.ref,
  ProgramComparison.ref,
  CourseDirectory.ref,
  EligibilityScreener.ref,
  InfoCallout.ref,
  FollowUpChips.ref,
]);

export const WidgetGroup = defineComponent({
  name: "WidgetGroup",
  description:
    "Root container stacking one or more DOST-SEI interactive UI widgets.",
  props: z.object({
    widgets: z.array(WidgetUnion).describe("Ordered list of widgets to display"),
  }),
  component: ({ props, renderNode }) => (
    <motion.div
      initial={{ opacity: 0, y: 6 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.24, ease: [0.22, 1, 0.36, 1] }}
      className="my-3 space-y-3"
    >
      {(props.widgets ?? []).map((widget, idx) => (
        <React.Fragment key={idx}>{renderNode(widget)}</React.Fragment>
      ))}
    </motion.div>
  ),
});

export const dostOpenUILibrary = createLibrary({
  root: "WidgetGroup",
  components: [
    WidgetGroup,
    PrivilegeGrid,
    BenefitItem,
    DeadlineTimeline,
    TimelineStep,
    EligibilityChecklist,
    ChecklistItem,
    ProgramComparison,
    ComparisonRow,
    CourseDirectory,
    EligibilityScreener,
    InfoCallout,
    FollowUpChips,
  ],
});
