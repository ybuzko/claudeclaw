/**
 * In-memory registry of Claude runs that are in flight inside this daemon.
 *
 * The runner registers a run when it starts executing (not while it is queued),
 * patches it as facts become known (session id of a fresh session, fallback model),
 * and ends it when the turn returns. Ended entries stay resolvable for a short
 * grace period so a viewer following `run:<id>` can drain the transcript tail.
 *
 * Deliberately free of runner imports (the runner imports this) and of timers:
 * ended entries are pruned lazily whenever the registry is accessed.
 */
import type { LiveRun } from "./ui/services/liveTypes";

/** How long an ended run stays resolvable through getLiveRun(). */
export const LIVE_RUN_GRACE_MS = 5 * 60_000;

export interface LiveRunInit {
  kind: string;
  name: string;
  threadId?: string;
  agentName?: string;
  model: string;
  sessionId?: string;
  cwd: string;
  startedAt?: number;
}

const runs = new Map<string, LiveRun>();

function prune(now: number): void {
  for (const [id, run] of runs) {
    if (run.endedAt !== undefined && now - run.endedAt >= LIVE_RUN_GRACE_MS) runs.delete(id);
  }
}

/** Registers a run that has just started executing. Returns its registry id. */
export function beginLiveRun(init: LiveRunInit): string {
  const startedAt = init.startedAt ?? Date.now();
  prune(Date.now());
  const id = crypto.randomUUID();
  const run: LiveRun = {
    id,
    kind: init.kind,
    name: init.name,
    model: init.model ?? "",
    startedAt,
    cwd: init.cwd,
  };
  if (init.threadId) run.threadId = init.threadId;
  if (init.agentName) run.agentName = init.agentName;
  if (init.sessionId) run.sessionId = init.sessionId;
  runs.set(id, run);
  return id;
}

/**
 * Patches a registered run. Unknown ids and undefined values are ignored, so
 * callers can pass whatever they happen to know without checking first.
 */
export function updateLiveRun(
  id: string | undefined,
  patch: Partial<Pick<LiveRun, "model" | "sessionId" | "cwd">>,
): void {
  if (!id) return;
  const run = runs.get(id);
  if (!run || !patch) return;
  if (typeof patch.model === "string") run.model = patch.model;
  if (typeof patch.sessionId === "string" && patch.sessionId) run.sessionId = patch.sessionId;
  if (typeof patch.cwd === "string" && patch.cwd) run.cwd = patch.cwd;
}

/** Marks a run as ended. It stays resolvable for LIVE_RUN_GRACE_MS, then is pruned. */
export function endLiveRun(id: string | undefined, now: number = Date.now()): void {
  prune(now);
  if (!id) return;
  const run = runs.get(id);
  if (run && run.endedAt === undefined) run.endedAt = now;
}

/** In-flight runs only, oldest first. Returns copies. */
export function listLiveRuns(now: number = Date.now()): LiveRun[] {
  prune(now);
  const out: LiveRun[] = [];
  for (const run of runs.values()) {
    if (run.endedAt === undefined) out.push({ ...run });
  }
  // Array.prototype.sort is stable, so equal start times keep registration order.
  return out.sort((a, b) => a.startedAt - b.startedAt);
}

/** A run that is in flight or ended within the grace period; otherwise null. Returns a copy. */
export function getLiveRun(id: string, now: number = Date.now()): LiveRun | null {
  prune(now);
  const run = runs.get(id);
  return run ? { ...run } : null;
}

const NAME_KINDS: Record<string, string> = {
  telegram: "telegram",
  discord: "discord",
  slack: "slack",
  heartbeat: "heartbeat",
  inject: "inject",
  chat: "chat",
  fork: "fork",
  compact: "compact",
};

/**
 * Best-effort mapping from the runner's (name, threadId) to a small stable kind set:
 * telegram | discord | slack | heartbeat | job | inject | chat | fork | compact | other.
 *
 * Cron jobs are run as `run(job.name, prompt, job.agent ? "agent:<agent>" : job.name, ...)`,
 * so they are recognised by their thread key: it equals the run name, or is `agent:*`.
 * That check comes first so a job that happens to be called "telegram" is still a job.
 * (The runner additionally knows the timeout category and forces "job" from that.)
 */
export function classifyRunKind(name: string, threadId?: string): string {
  const n = (name ?? "").trim().toLowerCase();
  const t = (threadId ?? "").trim();
  if (t && (t === (name ?? "").trim() || t.startsWith("agent:"))) return "job";
  return NAME_KINDS[n] ?? "other";
}

export function _resetLiveRunsForTests(): void {
  runs.clear();
}
