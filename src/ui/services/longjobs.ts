/**
 * Read-only discovery of detached "longjob" runs (bin/longjob: one systemd user unit
 * `longjob-<name>.service` + a state dir per job) for the Live view.
 *
 * Everything here is strictly read-only and treats on-disk content as untrusted text.
 * On hosts without longjob (or without systemd) it reports `available: false` and never throws.
 */
import { constants as FS } from "node:fs";
import { lstat, open, readdir } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { isLongjobName, isSessionId, type LongjobInfo } from "./liveTypes";

/** Units carry RuntimeMaxSec=12h; used only when systemd cannot be asked. */
const MAX_RUNTIME_MS = 12 * 60 * 60 * 1000;
const DEFAULT_RECENT_MS = 24 * 60 * 60 * 1000;
const STATUS_MAX_BYTES = 4096;
const SCRIPT_MAX_BYTES = 256 * 1024;
const META_MAX_BYTES = 64 * 1024;
const PROMPT_MAX_BYTES = 2 * 1024 * 1024;
/** Transcript head is read in growing steps, never past the last one. */
const HEAD_STEPS = [64 * 1024, 256 * 1024, 1024 * 1024];
const MTIME_SLACK_MS = 5_000;
// `started` is written (to the second) before claude launches, so a job's transcript cannot
// begin before it; 1 s of slack only. A wider window lets a job started seconds after an
// identical one (same cwd and prompt) pick up the earlier job's transcript.
const MATCH_BEFORE_MS = 1_000;
// A transcript starts before its job ends (`finished` is also truncated to the second).
const MATCH_END_SLACK_MS = 1_000;
const MATCH_AFTER_MS = 10 * 60 * 1000;
/** meta.json is written just before launch; a larger gap to `started` means it belongs to another run. */
const META_BEFORE_START_MS = 10 * 60 * 1000;
const RETRY_RUNNING_MS = 5_000;
const RETRY_ENDED_MS = 5 * 60 * 1000;
const PROBE_TTL_MS = 1_000;
const PROBE_FAIL_TTL_MS = 30_000;
const PROBE_TIMEOUT_MS = 1_500;

/** Names of jobs whose unit is active, or null when systemd could not be queried. */
export type SystemdProbe = () => Promise<Set<string> | null>;

export interface ParsedStatus {
  /** Epoch ms. */
  startedAt?: number;
  finishedAt?: number;
  exitCode?: number;
}

export interface LongjobQueryOptions {
  now?: number;
  recentMs?: number;
  /** Test seam; defaults to one `systemctl --user list-units` call. */
  probe?: SystemdProbe;
}

export function longjobStateDir(): string {
  const override = process.env.LONGJOB_STATE_DIR;
  if (override) return override;
  return join(process.env.HOME || homedir(), ".local", "state", "longjob");
}

function claudeProjectsDir(): string {
  const base = process.env.CLAUDE_CONFIG_DIR || join(process.env.HOME || homedir(), ".claude");
  return join(base, "projects");
}

// ---------------------------------------------------------------------------
// Pure parsers
// ---------------------------------------------------------------------------

function parseTime(value: unknown): number | undefined {
  if (typeof value !== "string" || !value) return undefined;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : undefined;
}

export function parseStatus(text: string): ParsedStatus {
  const out: ParsedStatus = {};
  if (typeof text !== "string") return out;
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    const started = /^started\s+(\S+)/.exec(line);
    if (started) {
      if (out.startedAt === undefined) out.startedAt = parseTime(started[1]);
      continue;
    }
    const finished = /^finished\s+(\S+)(?:\s+exit=(-?\d{1,6}))?/.exec(line);
    if (finished) {
      const at = parseTime(finished[1]);
      if (at === undefined) continue;
      out.finishedAt = at;
      out.exitCode = finished[2] !== undefined ? Number(finished[2]) : undefined;
    }
  }
  return out;
}

export function parseRunScript(text: string): { cwd?: string; model?: string; thread?: string } {
  const out: { cwd?: string; model?: string; thread?: string } = {};
  if (typeof text !== "string") return out;
  const cwd = /^cd "([^"\n]+)"[ \t]*$/m.exec(text);
  if (cwd) out.cwd = cwd[1];
  const model = /--model "([^"\n]*)"/.exec(text);
  if (model && model[1]) out.model = model[1];
  const wake = /"tg:([^":\s]+):([^":\s]+)"/.exec(text);
  if (wake) {
    out.thread = `${wake[1]}:${wake[2]}`;
  } else {
    const post = /^\s*python3 - "[^"\n]*" "([^"\s]+)" "([^"\s]+)" "\$head"/m.exec(text);
    if (post) out.thread = `${post[1]}:${post[2]}`;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Bounded, no-follow file access
// ---------------------------------------------------------------------------

interface HeadRead {
  buf: Buffer;
  size: number;
  mtimeMs: number;
}

/** Read at most `max` bytes from the start of a regular file; never follows a symlink. */
async function readHead(path: string, max: number): Promise<HeadRead | null> {
  let fh: Awaited<ReturnType<typeof open>> | null = null;
  try {
    fh = await open(path, FS.O_RDONLY | FS.O_NOFOLLOW | FS.O_NONBLOCK);
    const st = await fh.stat();
    if (!st.isFile()) return null;
    const want = Math.min(max, st.size);
    const buf = Buffer.allocUnsafe(want);
    let got = 0;
    while (got < want) {
      const { bytesRead } = await fh.read(buf, got, want - got, got);
      if (bytesRead <= 0) break;
      got += bytesRead;
    }
    return { buf: buf.subarray(0, got), size: st.size, mtimeMs: st.mtimeMs };
  } catch {
    return null;
  } finally {
    if (fh) await fh.close().catch(() => {});
  }
}

async function readSmallText(path: string, max: number): Promise<string | null> {
  const head = await readHead(path, max);
  if (!head) return null;
  if (head.size > max) return null;
  return head.buf.toString("utf8");
}

// ---------------------------------------------------------------------------
// systemd
// ---------------------------------------------------------------------------

let probeCache: { at: number; value: Set<string> | null } | null = null;
let probeInFlight: Promise<Set<string> | null> | null = null;

async function runSystemctl(): Promise<Set<string> | null> {
  let proc: ReturnType<typeof Bun.spawn> | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    proc = Bun.spawn(
      [
        // LONGJOB_SYSTEMCTL: test seam for hosts without systemd.
        process.env.LONGJOB_SYSTEMCTL || "systemctl",
        "--user",
        "list-units",
        "longjob-*",
        "--no-legend",
        "--plain",
        "--no-pager",
        "--state=active,activating,deactivating",
      ],
      { stdin: "ignore", stdout: "pipe", stderr: "ignore" },
    );
    const p = proc;
    let timedOut = false;
    timer = setTimeout(() => {
      timedOut = true;
      try {
        p.kill();
      } catch {}
    }, PROBE_TIMEOUT_MS);
    const [text, code] = await Promise.all([new Response(p.stdout as ReadableStream).text(), p.exited]);
    if (timedOut || code !== 0) return null;
    const active = new Set<string>();
    for (const line of text.split("\n")) {
      const unit = line.trim().split(/\s+/)[0] ?? "";
      const m = /^longjob-(.+)\.service$/.exec(unit);
      if (m && isLongjobName(m[1])) active.add(m[1]);
    }
    return active;
  } catch {
    return null;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** Default probe: one systemctl call, shared by concurrent callers and cached briefly. */
export const systemdProbe: SystemdProbe = async () => {
  const now = Date.now();
  if (probeCache) {
    const ttl = probeCache.value ? PROBE_TTL_MS : PROBE_FAIL_TTL_MS;
    if (now - probeCache.at < ttl) return probeCache.value;
  }
  if (!probeInFlight) {
    probeInFlight = runSystemctl()
      .then((value) => {
        probeCache = { at: Date.now(), value };
        return value;
      })
      .finally(() => {
        probeInFlight = null;
      });
  }
  return probeInFlight;
};

// ---------------------------------------------------------------------------
// Session matching
// ---------------------------------------------------------------------------

/** Claude Code's project-dir name for a cwd: every non-alphanumeric char becomes '-'. */
function projectSlug(cwd: string): string {
  return cwd.replace(/[^a-zA-Z0-9]/g, "-");
}

function contentText(content: unknown): string | null {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    const parts: string[] = [];
    for (const block of content) {
      if (block && typeof block === "object" && (block as any).type === "text" && typeof (block as any).text === "string") {
        parts.push((block as any).text);
      } else {
        return null; // tool results etc.: not an initial prompt
      }
    }
    return parts.length ? parts.join("") : null;
  }
  return null;
}

/** First prompt-bearing line in a transcript head: `found` is null when none of the complete lines has one. */
function firstPrompt(buf: Buffer): { content: string; ts: number | undefined } | null {
  let pos = 0;
  while (pos < buf.length) {
    const nl = buf.indexOf(10, pos);
    if (nl === -1) break; // incomplete trailing line: caller may read more
    const line = buf.subarray(pos, nl);
    pos = nl + 1;
    if (line.length < 2) continue;
    // Cheap pre-filter so large unrelated lines are not parsed.
    if (!line.includes('"queue-operation"') && !line.includes('"user"')) continue;
    let entry: any;
    try {
      entry = JSON.parse(line.toString("utf8"));
    } catch {
      continue;
    }
    if (!entry || typeof entry !== "object") continue;
    let content: string | null = null;
    if (entry.type === "queue-operation" && entry.operation === "enqueue") {
      content = contentText(entry.content);
    } else if (entry.type === "user" && entry.message && typeof entry.message === "object") {
      content = contentText(entry.message.content);
    }
    if (content === null) continue;
    return { content, ts: parseTime(entry.timestamp) };
  }
  return null;
}

async function transcriptFirstPrompt(path: string): Promise<{ content: string; ts: number | undefined } | null> {
  for (const step of HEAD_STEPS) {
    const head = await readHead(path, step);
    if (!head) return null;
    const found = firstPrompt(head.buf);
    if (found) return found;
    if (head.size <= step) return null;
  }
  return null;
}

/**
 * Find the transcript of a `claude -p "$(cat prompt.md)"` job: same project dir, written after the
 * job started, and whose first prompt equals the job's prompt. Never guesses from time alone.
 */
export async function matchLongjobSession(job: {
  cwd: string;
  startedAt: number;
  prompt: string;
  finishedAt?: number;
  /** Session ids already attributed to other jobs: never matched again. */
  exclude?: ReadonlySet<string>;
}): Promise<string | null> {
  try {
    if (!job || typeof job.cwd !== "string" || !job.cwd || !Number.isFinite(job.startedAt)) return null;
    if (typeof job.prompt !== "string") return null;
    const prompt = job.prompt.trim();
    if (!prompt) return null;

    const lo = job.startedAt - MATCH_BEFORE_MS;
    let hi = job.startedAt + MATCH_AFTER_MS;
    if (job.finishedAt !== undefined && Number.isFinite(job.finishedAt)) {
      hi = Math.min(hi, job.finishedAt + MATCH_END_SLACK_MS);
    }

    const dir = join(claudeProjectsDir(), projectSlug(job.cwd));
    let entries: import("node:fs").Dirent[];
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return null;
    }

    let best: { id: string; delta: number } | null = null;
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith(".jsonl")) continue;
      const id = entry.name.slice(0, -".jsonl".length);
      if (!isSessionId(id)) continue;
      if (job.exclude?.has(id)) continue;
      const path = join(dir, entry.name);
      let st;
      try {
        st = await lstat(path);
      } catch {
        continue;
      }
      if (!st.isFile() || st.mtimeMs < job.startedAt - MTIME_SLACK_MS) continue;
      const first = await transcriptFirstPrompt(path);
      if (!first || first.ts === undefined) continue;
      if (first.ts < lo || first.ts > hi) continue;
      if (first.content.trim() !== prompt) continue;
      const delta = Math.abs(first.ts - job.startedAt);
      if (!best || delta < best.delta) best = { id, delta };
    }
    return best ? best.id : null;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Caches
// ---------------------------------------------------------------------------

interface StatusEntry {
  mtimeMs: number;
  size: number;
  parsed: ParsedStatus;
}

interface Details {
  key: string;
  model?: string;
  cwd?: string;
  thread?: string;
  metaSessionId?: string;
}

/** name -> parsed status, valid while the status file's mtime/size are unchanged. */
const statusCache = new Map<string, StatusEntry>();
/** name -> run.sh / meta.json facts, valid for one status (mtime,size,startedAt). */
const detailsCache = new Map<string, Details>();
/** `${name}\0${startedAt}` -> matched session id (permanent) */
const matchedCache = new Map<string, string>();
/** `${name}\0${startedAt}` -> epoch ms of the last unsuccessful match attempt */
const missCache = new Map<string, number>();
const matchInFlight = new Map<string, Promise<string | null>>();

/** Test helper: forget everything cached in this module. */
export function resetLongjobCaches(): void {
  statusCache.clear();
  detailsCache.clear();
  matchedCache.clear();
  missCache.clear();
  matchInFlight.clear();
  probeCache = null;
  probeInFlight = null;
}

function pruneCaches(live: Set<string>): void {
  for (const name of statusCache.keys()) if (!live.has(name)) statusCache.delete(name);
  for (const name of detailsCache.keys()) if (!live.has(name)) detailsCache.delete(name);
  for (const cache of [matchedCache, missCache] as Map<string, unknown>[]) {
    for (const key of cache.keys()) {
      if (!live.has(key.slice(0, key.indexOf("\0")))) cache.delete(key);
    }
  }
}

// ---------------------------------------------------------------------------
// Per-job reading
// ---------------------------------------------------------------------------

interface JobStatus {
  name: string;
  dir: string;
  /** null when there is no readable status file. */
  status: StatusEntry | null;
}

/** Cheap path: one lstat, plus a tiny read only when the status file changed. */
async function readJobStatus(root: string, name: string): Promise<JobStatus> {
  const dir = join(root, name);
  const path = join(dir, "status");
  let st;
  try {
    st = await lstat(path);
  } catch {
    statusCache.delete(name);
    return { name, dir, status: null };
  }
  if (!st.isFile()) {
    statusCache.delete(name);
    return { name, dir, status: null };
  }
  const cached = statusCache.get(name);
  if (cached && cached.mtimeMs === st.mtimeMs && cached.size === st.size) {
    return { name, dir, status: cached };
  }
  const head = await readHead(path, STATUS_MAX_BYTES);
  if (!head) {
    statusCache.delete(name);
    return { name, dir, status: null };
  }
  const entry: StatusEntry = {
    mtimeMs: head.mtimeMs,
    size: head.size,
    parsed: parseStatus(head.buf.toString("utf8")),
  };
  statusCache.set(name, entry);
  return { name, dir, status: entry };
}

function classify(
  status: StatusEntry | null,
  name: string,
  active: Set<string> | null,
  now: number,
): LongjobInfo["state"] {
  const parsed = status?.parsed ?? {};
  if (parsed.finishedAt !== undefined) return "finished";
  if (active) return active.has(name) ? "running" : "stopped";
  // systemd unavailable: trust the status file within the unit's maximum runtime.
  if (parsed.startedAt !== undefined && now - parsed.startedAt < MAX_RUNTIME_MS) return "running";
  return "stopped";
}

function str(value: unknown, max = 4096): string | undefined {
  return typeof value === "string" && value.length > 0 && value.length <= max ? value : undefined;
}

async function readDetails(job: JobStatus): Promise<Details> {
  const startedAt = job.status?.parsed.startedAt;
  const key = job.status ? `${job.status.mtimeMs}:${job.status.size}:${startedAt ?? ""}` : "none";
  const cached = detailsCache.get(job.name);
  if (cached && cached.key === key) return cached;

  const details: Details = { key };
  let usedMeta = false;
  const metaText = await readSmallText(join(job.dir, "meta.json"), META_MAX_BYTES);
  if (metaText !== null) {
    try {
      const meta = JSON.parse(metaText);
      if (meta && typeof meta === "object" && !Array.isArray(meta)) {
        const metaStart = parseTime(meta.startedAt);
        // A meta.json left over from an earlier run of the same name must not label this run.
        const stale =
          metaStart !== undefined &&
          startedAt !== undefined &&
          (startedAt < metaStart - MTIME_SLACK_MS || startedAt > metaStart + META_BEFORE_START_MS);
        const nameOk = meta.name === undefined || meta.name === job.name;
        if (!stale && nameOk) {
          usedMeta = true;
          details.model = str(meta.model, 200);
          details.cwd = str(meta.cwd);
          details.thread = str(meta.thread, 200);
          if (isSessionId(meta.sessionId)) details.metaSessionId = meta.sessionId.toLowerCase();
        }
      }
    } catch {
      // corrupt meta.json: fall back to run.sh
    }
  }
  if (!usedMeta) {
    const script = await readHead(join(job.dir, "run.sh"), SCRIPT_MAX_BYTES);
    if (script) {
      const parsed = parseRunScript(script.buf.toString("utf8"));
      details.model = parsed.model;
      details.cwd = parsed.cwd;
      details.thread = parsed.thread;
    }
  }
  detailsCache.set(job.name, details);
  return details;
}

/**
 * Jobs that could own the same transcript as `job` and get first pick: same cwd and prompt,
 * started up to the match window before it (same second: lower name first). Time and prompt
 * cannot tell such jobs apart, so they are resolved oldest first, each taking the earliest
 * transcript still unclaimed. Only a session id recorded in meta.json is proof.
 */
async function elderRivals(job: JobStatus, cwd: string, prompt: string, startedAt: number): Promise<JobStatus[]> {
  const root = dirname(job.dir);
  let entries: import("node:fs").Dirent[];
  try {
    entries = await readdir(root, { withFileTypes: true });
  } catch {
    return [];
  }
  const wanted = prompt.trim();
  const out: JobStatus[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || !isLongjobName(entry.name) || entry.name === job.name) continue;
    try {
      const other = await readJobStatus(root, entry.name);
      const otherStart = other.status?.parsed.startedAt;
      if (otherStart === undefined || otherStart > startedAt || otherStart < startedAt - MATCH_AFTER_MS) continue;
      if (otherStart === startedAt && entry.name > job.name) continue;
      const otherDetails = await readDetails(other);
      if (otherDetails.cwd !== cwd) continue;
      if (!otherDetails.metaSessionId) {
        const otherPrompt = await readSmallText(join(other.dir, "prompt.md"), PROMPT_MAX_BYTES);
        if (otherPrompt === null || otherPrompt.trim() !== wanted) continue;
      }
      out.push(other);
    } catch {
      // unreadable neighbour: not a rival
    }
  }
  const startOf = (j: JobStatus) => j.status?.parsed.startedAt ?? 0;
  out.sort((a, b) => startOf(a) - startOf(b) || a.name.localeCompare(b.name));
  return out;
}

async function resolveMatchedSession(
  job: JobStatus,
  details: Details,
  state: LongjobInfo["state"],
  now: number,
  /** Skip the retry back-off (used when a younger identical job needs this one settled first). */
  force = false,
): Promise<string | undefined> {
  const parsed = job.status?.parsed;
  if (!parsed || parsed.startedAt === undefined || !details.cwd) return undefined;
  const key = `${job.name}\0${parsed.startedAt}`;
  const hit = matchedCache.get(key);
  if (hit) return hit;
  const missedAt = missCache.get(key);
  if (missedAt !== undefined && !force) {
    const wait = state === "running" ? RETRY_RUNNING_MS : RETRY_ENDED_MS;
    const age = now - missedAt;
    if (age >= 0 && age < wait) return undefined;
  }
  let pending = matchInFlight.get(key);
  if (!pending) {
    const startedAt = parsed.startedAt;
    const finishedAt = parsed.finishedAt;
    const cwd = details.cwd;
    pending = (async () => {
      const prompt = await readSmallText(join(job.dir, "prompt.md"), PROMPT_MAX_BYTES);
      if (prompt === null) return null;
      // A transcript belongs to one job: skip those already matched to another job (or to an
      // earlier run of this name), so identical jobs cannot both show the same session.
      const exclude = new Set<string>();
      // Older identical jobs choose first (see elderRivals); whatever they hold is off limits.
      for (const rival of await elderRivals(job, cwd, prompt, startedAt)) {
        const rivalDetails = await readDetails(rival);
        const held = rivalDetails.metaSessionId ?? (await resolveMatchedSession(rival, rivalDetails, "finished", now, true));
        if (held) exclude.add(held);
      }
      for (const [otherKey, id] of matchedCache) if (otherKey !== key) exclude.add(id);
      return matchLongjobSession({ cwd, startedAt, prompt, finishedAt, exclude });
    })()
      .catch(() => null)
      .then((id) => {
        let taken = false;
        if (id) for (const [otherKey, other] of matchedCache) if (otherKey !== key && other === id) taken = true;
        if (id && taken) {
          // Lost a race with another job for the same transcript: retry later, excluding it.
          missCache.set(key, now);
          return null;
        }
        if (id) {
          matchedCache.set(key, id);
          missCache.delete(key);
        } else {
          missCache.set(key, now);
        }
        return id;
      })
      .finally(() => {
        matchInFlight.delete(key);
      });
    matchInFlight.set(key, pending);
  }
  return (await pending) ?? undefined;
}

/** Full inspection: run.sh / meta.json and, when needed, the transcript match. */
async function buildInfo(job: JobStatus, state: LongjobInfo["state"], now: number): Promise<LongjobInfo> {
  const parsed = job.status?.parsed ?? {};
  const info: LongjobInfo = { name: job.name, state };
  if (parsed.startedAt !== undefined) info.startedAt = parsed.startedAt;
  if (parsed.finishedAt !== undefined) info.finishedAt = parsed.finishedAt;
  if (parsed.exitCode !== undefined) info.exitCode = parsed.exitCode;
  try {
    const details = await readDetails(job);
    if (details.model) info.model = details.model;
    if (details.cwd) info.cwd = details.cwd;
    if (details.thread) info.thread = details.thread;
    if (details.metaSessionId) {
      info.sessionId = details.metaSessionId;
      info.sessionSource = "meta";
    } else {
      const matched = await resolveMatchedSession(job, details, state, now);
      if (matched) {
        info.sessionId = matched;
        info.sessionSource = "matched";
      }
    }
  } catch {
    // keep what the status file gave us
  }
  return info;
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

export async function listLongjobs(
  opts: LongjobQueryOptions = {},
): Promise<{ available: boolean; running: LongjobInfo[]; finished: LongjobInfo[] }> {
  const empty = { available: false, running: [] as LongjobInfo[], finished: [] as LongjobInfo[] };
  try {
    const root = longjobStateDir();
    let entries: import("node:fs").Dirent[];
    try {
      entries = await readdir(root, { withFileTypes: true });
    } catch {
      return empty;
    }
    const now = opts.now ?? Date.now();
    const recentMs = opts.recentMs ?? DEFAULT_RECENT_MS;

    // Dirent.isDirectory() is false for symlinks, so symlinked dirs are skipped here.
    const names = entries.filter((e) => e.isDirectory() && isLongjobName(e.name)).map((e) => e.name);
    const jobs = await Promise.all(names.map((name) => readJobStatus(root, name)));
    pruneCaches(new Set(names));

    // Ask systemd only when some job has not recorded an exit.
    let active: Set<string> | null = null;
    if (jobs.some((j) => j.status?.parsed.finishedAt === undefined)) {
      try {
        active = await (opts.probe ?? systemdProbe)();
      } catch {
        active = null;
      }
    }

    const running: Promise<LongjobInfo>[] = [];
    const ended: Promise<LongjobInfo>[] = [];
    for (const job of jobs) {
      const state = classify(job.status, job.name, active, now);
      if (state === "running") {
        running.push(buildInfo(job, state, now));
        continue;
      }
      const parsed = job.status?.parsed ?? {};
      const endedAt = state === "finished" ? parsed.finishedAt : (parsed.startedAt ?? job.status?.mtimeMs);
      if (endedAt === undefined || now - endedAt > recentMs) continue;
      ended.push(buildInfo(job, state, now));
    }

    const runningInfos = await Promise.all(running);
    const endedInfos = await Promise.all(ended);
    const endKey = (j: LongjobInfo) => j.finishedAt ?? j.startedAt ?? 0;
    runningInfos.sort((a, b) => (a.startedAt ?? 0) - (b.startedAt ?? 0) || a.name.localeCompare(b.name));
    endedInfos.sort((a, b) => endKey(b) - endKey(a) || a.name.localeCompare(b.name));
    return { available: true, running: runningInfos, finished: endedInfos };
  } catch {
    return empty;
  }
}

export async function getLongjob(
  name: string,
  opts: Pick<LongjobQueryOptions, "now" | "probe"> = {},
): Promise<LongjobInfo | null> {
  try {
    if (!isLongjobName(name)) return null;
    const root = longjobStateDir();
    let st;
    try {
      st = await lstat(join(root, name));
    } catch {
      return null;
    }
    if (!st.isDirectory()) return null; // lstat: a symlink is not a directory
    const now = opts.now ?? Date.now();
    const job = await readJobStatus(root, name);
    let active: Set<string> | null = null;
    if (job.status?.parsed.finishedAt === undefined) {
      try {
        active = await (opts.probe ?? systemdProbe)();
      } catch {
        active = null;
      }
    }
    return await buildInfo(job, classify(job.status, name, active, now), now);
  } catch {
    return null;
  }
}
