export type ThinkingLevel = "minimal" | "low" | "medium" | "high" | "xhigh";

export interface ChatMessageDTO {
  role: "user" | "assistant";
  content: string;
}

export interface SourceDTO {
  index: number;
  chunk_id: string;
  program: string;
  program_name: string;
  title: string;
  section_path: string;
  doc_type: string;
  url: string;
  academic_year: string | null;
  is_current: boolean;
  last_verified_at: string;
  excerpt: string;
  rrf_score: number;
  rerank_score: number | null;
  cited: boolean;
}

export interface ProgramInfo {
  key: string;
  name: string;
  base_url: string;
}

export interface HealthResponse {
  status: "ok" | "degraded";
  database: "up" | "down";
  model: string;
  prompt_version: string;
}

export interface CorpusStatusResponse {
  active_documents: number;
  total_versions: number;
  active_chunks: number;
  last_ingestion_at: string | null;
  last_ingestion_status: string | null;
}

export interface TelemetrySummaryResponse {
  status: "ok" | "degraded";
  model: string;
  prompt_version: string;
  total_requests: number;
  abstention_rate: number;
  avg_latency_ms: number;
  avg_retrieval_ms: number;
  thumbs_up: number;
  thumbs_down: number;
  intent_counts: Record<string, number>;
  model_counts: Record<string, number>;
  corpus: CorpusStatusResponse;
}

export interface UIMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  traceId?: string;
  intent?: string;
  abstained?: boolean;
  blockedReason?: string | null;
  model?: string;
  resolvedQuery?: string;
  academicYear?: string | null;
  retrievalMs?: number;
  totalMs?: number;
  sources?: SourceDTO[];
  validCitations?: number[];
  feedback?: -1 | 1 | null;
  isStreaming?: boolean;
  isError?: boolean;
  statusStage?: string;
  statusLabel?: string;
  startedAt?: number;
}

export interface StreamStatusEvent {
  type: "status";
  stage: string;
  label: string;
}

export interface StreamMetaEvent {
  type: "meta";
  trace_id: string;
  intent: string;
  abstained: boolean;
  blocked_reason: string | null;
  model: string;
  prompt_version: string;
  resolved_query: string;
  target_programs: string[];
  academic_year: string | null;
  top_relevance_score?: number;
  retrieval_ms?: number;
  sources: SourceDTO[];
}

export interface StreamTokenEvent {
  type: "token";
  text: string;
}

export interface StreamDoneEvent {
  type: "done";
  trace_id: string;
  model?: string;
  answer: string;
  valid_citations: number[];
  invalid_citations: number[];
  total_ms: number;
  prompt_tokens: number;
  output_tokens: number;
}

export interface StreamResetEvent {
  type: "reset";
}

export interface StreamErrorEvent {
  type: "error";
  message: string;
}

export type StreamEvent =
  | StreamStatusEvent
  | StreamMetaEvent
  | StreamTokenEvent
  | StreamResetEvent
  | StreamDoneEvent
  | StreamErrorEvent;
