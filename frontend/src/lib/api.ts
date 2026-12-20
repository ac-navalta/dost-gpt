import type {
  ChatMessageDTO,
  CorpusStatusResponse,
  HealthResponse,
  ProgramInfo,
  StreamEvent,
  TelemetrySummaryResponse,
  ThinkingLevel,
} from "./types";

const API_BASE = (
  process.env.NEXT_PUBLIC_API_URL || "http://localhost:7860"
).replace(/\/+$/, "");

export async function fetchHealth(): Promise<HealthResponse> {
  const res = await fetch(`${API_BASE}/api/v1/health`, { cache: "no-store" });
  if (!res.ok) throw new Error(`Health check failed (${res.status})`);
  return (await res.json()) as HealthResponse;
}

export async function fetchPrograms(): Promise<ProgramInfo[]> {
  const res = await fetch(`${API_BASE}/api/v1/programs`, { cache: "no-store" });
  if (!res.ok) throw new Error(`Programs fetch failed (${res.status})`);
  return (await res.json()) as ProgramInfo[];
}

export async function fetchCorpusStatus(): Promise<CorpusStatusResponse> {
  const res = await fetch(`${API_BASE}/api/v1/corpus/status`, {
    cache: "no-store",
  });
  if (!res.ok) throw new Error(`Corpus status fetch failed (${res.status})`);
  return (await res.json()) as CorpusStatusResponse;
}

export async function fetchTelemetrySummary(): Promise<TelemetrySummaryResponse> {
  const res = await fetch(`${API_BASE}/api/v1/telemetry/summary`, {
    cache: "no-store",
  });
  if (!res.ok) throw new Error(`Telemetry summary fetch failed (${res.status})`);
  return (await res.json()) as TelemetrySummaryResponse;
}

export async function sendFeedback(
  traceId: string,
  feedback: -1 | 1,
): Promise<boolean> {
  const res = await fetch(`${API_BASE}/api/v1/feedback`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ trace_id: traceId, feedback }),
  });
  if (!res.ok) return false;
  const data = (await res.json()) as { recorded: boolean };
  return data.recorded;
}

export async function streamChat(params: {
  question: string;
  history: ChatMessageDTO[];
  program: string | null;
  sessionId: string;
  thinkingLevel?: ThinkingLevel;
  bypassCache?: boolean;
  onEvent: (event: StreamEvent) => void;
  signal?: AbortSignal;
}): Promise<void> {
  const res = await fetch(`${API_BASE}/api/v1/chat/stream`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      question: params.question,
      history: params.history,
      program: params.program,
      session_id: params.sessionId,
      bypass_cache: Boolean(params.bypassCache),
      ...(params.thinkingLevel ? { thinking_level: params.thinkingLevel } : {}),
    }),
    signal: params.signal,
  });

  if (!res.ok || !res.body) {
    const raw = await res.text().catch(() => "");
    let detail = raw;
    if (raw) {
      try {
        const parsedErr = JSON.parse(raw) as { detail?: string };
        if (typeof parsedErr.detail === "string") detail = parsedErr.detail;
      } catch {
        // Keep plain-text error body
      }
    }
    throw new Error(detail || `Request failed with HTTP ${res.status}`);
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  const emitFrame = (frame: string) => {
    const dataLine = frame
      .split("\n")
      .find((line) => line.startsWith("data:"));
    if (!dataLine) return;
    const rawJson = dataLine.slice(5).trim();
    if (!rawJson) return;
    const parsed = JSON.parse(rawJson) as StreamEvent;
    params.onEvent(parsed);
  };

  while (true) {
    const { done, value } = await reader.read();
    if (done) {
      buffer += decoder.decode().replace(/\r\n/g, "\n");
      if (buffer.trim()) emitFrame(buffer);
      break;
    }
    buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, "\n");

    const frames = buffer.split("\n\n");
    buffer = frames.pop() ?? "";

    for (const frame of frames) {
      emitFrame(frame);
    }
  }
}
