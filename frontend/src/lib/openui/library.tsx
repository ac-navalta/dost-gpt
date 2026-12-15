"use client";

import React, { createContext, useContext, useMemo, useState } from "react";
import { createLibrary, defineComponent, useIsStreaming } from "@openuidev/react-lang";
import { motion } from "framer-motion";
import {
  AlertTriangle,
  ArrowUpRight,
  Calendar,
  Check,
  Info,
  Sparkles,
} from "lucide-react";
import { z } from "zod/v4";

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
  }),
  component: ({ props, statementId }) => {
    const checklist = useContext(ChecklistContext);
    const isStreaming = useIsStreaming();
    const itemKey = statementId ?? props.label;
    const isChecked = Boolean(checklist?.checkedMap[itemKey]);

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
          className={`mt-0.5 flex h-4.5 w-4.5 h-[18px] w-[18px] shrink-0 items-center justify-center rounded-md border transition-colors ${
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

    return (
      <ComparisonColumnsContext.Provider value={expectedValueCols}>
        <section className="overflow-hidden rounded-2xl border border-slate-200/80 bg-white/95">
          <div className="border-b border-slate-200/75 bg-slate-50/70 px-4 py-3">
            <h4 className="text-[14.5px] font-semibold tracking-tight text-slate-950">
              {props.title}
            </h4>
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
                {rows.map((row, idx) => (
                  <React.Fragment key={idx}>{renderNode(row)}</React.Fragment>
                ))}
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

/* -------------------------------------------------------------------------- */
/* Root Container & Library Registry                                          */
/* -------------------------------------------------------------------------- */

const WidgetUnion = z.union([
  PrivilegeGrid.ref,
  DeadlineTimeline.ref,
  EligibilityChecklist.ref,
  ProgramComparison.ref,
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
    InfoCallout,
    FollowUpChips,
  ],
});
