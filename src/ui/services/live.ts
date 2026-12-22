/**
 * Read-only "Live" view: what is running now, and a follow of one run's transcript.
 *
 * A client never names a file. It sends a ref (`run:<registry id>` or `lj:<longjob name>`);
 * the ref is validated, looked up in the run registry / longjob state dir, and only the
 * session id found there is turned into a transcript path (inside the Claude projects root).
 */
import { getLiveRun, listLiveRuns } from "../../liveRuns";
import { lookupChatTitle, lookupTopicName, readTopicNames, type TopicNamesData } from "../../topicNames";
import { getLongjob, listLongjobs } from "./longjobs";
import { parseCursor, readTranscriptChunk, resolveTranscriptPath } from "./liveTranscript";
import {
  isLongjobName,
  isSessionId,
  SESSION_ID_RE,
  type LiveEvent,
  type LiveCursor,
  type LiveRun,
  type LongjobInfo,
} from "./liveTypes";

export interface LiveRunEntry extends LiveRun {
  ref: string;
  /** Human-readable label, e.g. "Telegram · topic 2038". */
  title: string;
}

export interface LongjobEntry extends LongjobInfo {
  ref: string;
  /** Topic the job reports to: its learned name, or "topic 2038". Only when `thread` is a Telegram thread. */
  threadTitle?: string;
  /** Key of that topic in the Chats view (`tg:<chatId>:<threadId>`). */
  topicKey?: string;
}

export interface LiveListResponse {
  ok: true;
  now: number;
  runs: LiveRunEntry[];
  longjobs: { available: boolean; running: LongjobEntry[]; finished: LongjobEntry[] };
}

export type LiveRef = { type: "run"; id: string } | { type: "longjob"; name: string };

/** Strict ref parser: anything that is not exactly `run:<uuid>` or `lj:<name>` is rejected. */
export function parseLiveRef(raw: unknown): LiveRef | null {
  if (typeof raw !== "string" || raw.length > 128) return null;
  if (raw.startsWith("run:")) {
    const id = raw.slice(4);
    return SESSION_ID_RE.test(id) ? { type: "run", id: id.toLowerCase() } : null;
  }
  if (raw.startsWith("lj:")) {
    const name = raw.slice(3);
    return isLongjobName(name) ? { type: "longjob", name } : null;
  }
  return null;
}

const KIND_LABELS: Record<string, string> = {
  telegram: "Telegram",
  discord: "Discord",
  slack: "Slack",
  heartbeat: "Heartbeat",
  job: "Job",
  inject: "Injected wake",
  chat: "Web chat",
  fork: "Fork",
  compact: "Compaction",
};

/**
 * `tg:<chat>:<thread>` → the topic's learned name, else "topic <thread>"; `tg:<chat>` → the
 * group's title, else "chat <chat>"; other keys as they are. `names` is the topic-names
 * store when the caller has it (it is optional so the function stays synchronous).
 */
export function describeThread(threadId: string, names?: TopicNamesData | null): string {
  const tg = /^tg:(-?\d+)(?::(\d+))?$/.exec(threadId);
  if (!tg) return threadId;
  if (tg[2]) return (names && lookupTopicName(names, tg[1], tg[2])) || `topic ${tg[2]}`;
  return (names && lookupChatTitle(names, tg[1])) || `chat ${tg[1]}`;
}

export function describeRun(run: LiveRun, names?: TopicNamesData | null): string {
  const label = KIND_LABELS[run.kind];
  const parts: string[] = [];
  if (run.kind === "job") parts.push(`Job · ${run.name}`);
  else if (label) parts.push(label);
  else parts.push(run.name || "Run");
  // A job's thread key is its own name (or agent:<name>), which adds nothing.
  if (run.threadId && run.kind !== "job") parts.push(describeThread(run.threadId, names));
  if (run.agentName) parts.push(`agent ${run.agentName}`);
  return parts.join(" · ");
}

/** `<chatId>:<threadId>` as longjobs record it. Anything else is not linked to a topic. */
const LONGJOB_THREAD_RE = /^-?\d{1,20}:\d{1,20}$/;

/** The list entry for a longjob: its ref, plus the topic it reports to when that is known. */
export function toLongjobEntry(job: LongjobInfo, names?: TopicNamesData | null): LongjobEntry {
  const entry: LongjobEntry = { ...job, ref: `lj:${job.name}` };
  if (typeof job.thread === "string" && LONGJOB_THREAD_RE.test(job.thread)) {
    entry.topicKey = `tg:${job.thread}`;
    entry.threadTitle = describeThread(entry.topicKey, names);
  }
  return entry;
}

export function toLiveRunEntry(run: LiveRun, names?: TopicNamesData | null): LiveRunEntry {
  return { ...run, ref: `run:${run.id}`, title: describeRun(run, names) };
}

export async function buildLiveList(now: number = Date.now()): Promise<LiveListResponse> {
  // Never throws; a host without the file gets the numeric fallbacks.
  const names = await readTopicNames();
  const runs = listLiveRuns().map((run) => toLiveRunEntry(run, names));
  let longjobs: LiveListResponse["longjobs"] = { available: false, running: [], finished: [] };
  try {
    const found = await listLongjobs({ now });
    const withRef = (job: LongjobInfo): LongjobEntry => toLongjobEntry(job, names);
    longjobs = {
      available: found.available,
      running: found.running.map(withRef),
      finished: found.finished.map(withRef),
    };
  } catch {
    // A host without longjobs (or with a broken state dir) simply has no longjob section.
  }
  return { ok: true, now, runs, longjobs };
}

export interface LiveTranscriptResponse {
  ok: true;
  /** "waiting": the session id or its transcript file is not known yet. */
  state: "ready" | "waiting";
  /** The run is no longer executing; once `more` is false there is nothing further to come. */
  ended: boolean;
  /** Session the events/cursor belong to. Send it back with the cursor. */
  session?: string;
  /** True when the client's cursor was for a different session and was discarded. */
  reset?: boolean;
  events: LiveEvent[];
  cursor?: LiveCursor;
  more: boolean;
  historyTruncated?: boolean;
}

export type LiveTranscriptResult =
  | { status: 200; body: LiveTranscriptResponse }
  | { status: 400 | 404; body: { ok: false; error: string } };

interface ResolvedTarget {
  sessionId?: string;
  cwd?: string;
  ended: boolean;
}

async function resolveTarget(ref: LiveRef): Promise<ResolvedTarget | null> {
  if (ref.type === "run") {
    const run = getLiveRun(ref.id);
    if (!run) return null;
    return { sessionId: run.sessionId, cwd: run.cwd, ended: run.endedAt !== undefined };
  }
  const job = await getLongjob(ref.name);
  if (!job) return null;
  return { sessionId: job.sessionId, cwd: job.cwd, ended: job.state !== "running" };
}

/**
 * One follow step. `rawCursor`/`rawSession` come straight from the query string and are
 * validated here; a missing cursor means "initial load" (recent history).
 */
export async function readLiveTranscript(
  rawRef: unknown,
  rawCursor: string | null,
  rawSession: string | null,
): Promise<LiveTranscriptResult> {
  const ref = parseLiveRef(rawRef);
  if (!ref) return { status: 400, body: { ok: false, error: "invalid ref" } };

  let cursor: LiveCursor | null = null;
  if (rawCursor !== null && rawCursor !== "") {
    cursor = parseCursor(rawCursor);
    if (!cursor) return { status: 400, body: { ok: false, error: "invalid cursor" } };
  }
  if (rawSession !== null && rawSession !== "" && !isSessionId(rawSession)) {
    return { status: 400, body: { ok: false, error: "invalid session" } };
  }

  const target = await resolveTarget(ref);
  if (!target) return { status: 404, body: { ok: false, error: "not found" } };

  const waiting: LiveTranscriptResult = {
    status: 200,
    body: { ok: true, state: "waiting", ended: target.ended, events: [], more: false },
  };
  if (!isSessionId(target.sessionId)) return waiting;
  const path = resolveTranscriptPath(target.sessionId, target.cwd);
  if (!path) return waiting;

  // A cursor is only meaningful for the session it was issued for. A run can move to a
  // new session mid-flight (stale-session recovery), so a mismatch restarts the view.
  const session = target.sessionId.toLowerCase();
  const cursorMatches = cursor !== null && !!rawSession && rawSession.toLowerCase() === session;
  const reset = cursor !== null && !cursorMatches;

  const chunk = await readTranscriptChunk(path, cursorMatches ? cursor : null);
  return {
    status: 200,
    body: {
      ok: true,
      state: "ready",
      ended: target.ended,
      session,
      ...(reset ? { reset: true } : {}),
      events: chunk.events,
      cursor: chunk.cursor,
      more: chunk.more,
      ...(chunk.historyTruncated ? { historyTruncated: true } : {}),
    },
  };
}
