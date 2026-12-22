/**
 * Shared contract for the read-only "Live" view (running list + transcript follow).
 * Pure types and tiny validators only: no I/O here.
 */

/** A Claude Code session id as it appears in transcript file names. */
export const SESSION_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Longjob names, same rule as bin/longjob (`[a-z0-9-]+`), bounded. */
export const LONGJOB_NAME_RE = /^[a-z0-9][a-z0-9-]{0,99}$/;
/** Subagent ids as used in `subagents/agent-<id>.jsonl`. */
export const AGENT_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

export function isSessionId(value: unknown): value is string {
  return typeof value === "string" && SESSION_ID_RE.test(value);
}

export function isLongjobName(value: unknown): value is string {
  return typeof value === "string" && LONGJOB_NAME_RE.test(value);
}

/** One in-flight (or just-ended) Claude run inside this daemon. */
export interface LiveRun {
  /** Opaque registry id (uuid). Client refers to the run as `run:<id>`. */
  id: string;
  /** "telegram" | "heartbeat" | "job" | "inject" | "chat" | "fork" | other run names. */
  kind: string;
  /** The run name given to the runner (job name, "telegram", "heartbeat", ...). */
  name: string;
  /** Thread key (e.g. `tg:<chatId>:<threadId>`), if the run belongs to one. */
  threadId?: string;
  agentName?: string;
  /** Model as requested (alias or id); may be "" when the CLI default is used. */
  model: string;
  /** Epoch ms. */
  startedAt: number;
  /** Epoch ms; set once the run has ended (kept briefly so a viewer can drain the tail). */
  endedAt?: number;
  /** Unknown for a fresh session until the CLI reports it. */
  sessionId?: string;
  /** Working directory the claude process was spawned in. */
  cwd: string;
}

export interface LongjobInfo {
  name: string;
  /** "running" | "finished" (has an exit code) | "stopped" (ended without recording one). */
  state: "running" | "finished" | "stopped";
  model?: string;
  cwd?: string;
  /** `<chatId>:<threadId>` the job reports to, when known. */
  thread?: string;
  /** Epoch ms. */
  startedAt?: number;
  finishedAt?: number;
  exitCode?: number;
  /** From meta.json when present, otherwise matched from transcripts; undefined if not found (yet). */
  sessionId?: string;
  /** How sessionId was determined. */
  sessionSource?: "meta" | "matched";
}

/** Attribution for an event that came from a subagent transcript. */
export interface LiveAgentRef {
  id: string;
  /** Human label: the Agent tool call's description when known. */
  label: string;
  agentType?: string;
}

export type LiveEventKind =
  | "prompt" // user-authored / injected prompt text
  | "text" // assistant text
  | "thinking" // thinking block; text may be empty (stored redacted)
  | "tool_use"
  | "tool_result"
  | "system" // compaction boundaries and similar markers
  | "message"; // Chats view only: a conversation message (see TopicEvent)

export interface LiveEvent {
  /** Stable unique key: `<agentId or "main">:<line uuid>:<block index>`. */
  id: string;
  /** Epoch ms from the transcript line; 0 if absent. */
  ts: number;
  kind: LiveEventKind;
  /** null = main session; otherwise the subagent it belongs to. */
  agent: LiveAgentRef | null;
  /** Main text: prompt/assistant/thinking text, readable tool input, tool result text, or system note. */
  text: string;
  /** tool_use only. */
  toolName?: string;
  /** tool_use: the block id; tool_result: the id of the call it answers. */
  toolUseId?: string;
  /** tool_use only: one-line summary (command, file path, description...). */
  summary?: string;
  /** tool_result only. */
  isError?: boolean;
  /** True when `text` was cut by the server; `fullLength` holds the original character count. */
  truncated?: boolean;
  fullLength?: number;
}

/**
 * Opaque-to-the-client follow position. Serialized as JSON in the `cursor` query parameter.
 * `m` = byte offset in the main transcript; `s` = byte offsets per subagent id;
 * `since` = epoch ms: subagent files not in `s` and not modified since then are ignored.
 */
export interface LiveCursor {
  m: number;
  s: Record<string, number>;
  since: number;
}

export interface LiveTranscriptChunk {
  events: LiveEvent[];
  cursor: LiveCursor;
  /** True when more data is already available (caller should poll again immediately). */
  more: boolean;
  /** Initial load only: true when older history exists before the returned events. */
  historyTruncated?: boolean;
}
