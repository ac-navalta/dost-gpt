"use client";

import React, { useMemo, useState } from "react";
import { Renderer, type ParseResult } from "@openuidev/react-lang";
import {
  OpenUIInteractionContext,
  dostOpenUILibrary,
  type OpenUIInteractionHandlers,
} from "@/lib/openui/library";

interface OpenUIBlockProps extends OpenUIInteractionHandlers {
  code: string;
  isStreaming: boolean;
}

class OpenUIErrorBoundary extends React.Component<
  { children: React.ReactNode },
  { hasError: boolean }
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false };
  }

  static getDerivedStateFromError(): { hasError: boolean } {
    return { hasError: true };
  }

  override render() {
    if (this.state.hasError) return null;
    return this.props.children;
  }
}

/**
 * Native `@openuidev/react-lang` progressive streaming renderer scoped to DOST-SEI widgets.
 * Renders a subtle shimmer placeholder while awaiting the first valid root statement,
 * and silently omits invalid/empty blocks without crashing surrounding Markdown prose.
 */
export function OpenUIBlock({
  code,
  isStreaming,
  onCitationClick,
  onPromptSelect,
}: OpenUIBlockProps) {
  const [parseResult, setParseResult] = useState<ParseResult | null>(null);

  const handlers = useMemo<OpenUIInteractionHandlers>(
    () => ({ onCitationClick, onPromptSelect }),
    [onCitationClick, onPromptSelect],
  );

  const hasRoot = Boolean(parseResult?.root);

  if (!code.trim() && !isStreaming) {
    return null;
  }

  return (
    <OpenUIErrorBoundary>
      <OpenUIInteractionContext.Provider value={handlers}>
        <div className="w-full">
          {isStreaming && !hasRoot && (
            <div
              aria-hidden="true"
              className="my-3 rounded-2xl border border-slate-200/70 bg-slate-50/70 p-4"
            >
              <div className="h-3.5 w-36 animate-pulse rounded-full bg-slate-200/80" />
              <div className="mt-3 grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                <div className="h-16 animate-pulse rounded-xl bg-white/90 ring-1 ring-slate-200/60" />
                <div className="h-16 animate-pulse rounded-xl bg-white/90 ring-1 ring-slate-200/60" />
              </div>
            </div>
          )}

          {code.trim().length > 0 && (
            <Renderer
              response={code}
              library={dostOpenUILibrary}
              isStreaming={isStreaming}
              onParseResult={setParseResult}
              onAction={(event) => {
                if (event.humanFriendlyMessage && onPromptSelect) {
                  onPromptSelect(event.humanFriendlyMessage);
                }
              }}
            />
          )}
        </div>
      </OpenUIInteractionContext.Provider>
    </OpenUIErrorBoundary>
  );
}
