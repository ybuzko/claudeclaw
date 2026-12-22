/**
 * Read-only "Chats" view: every conversation the daemon holds (one per Telegram topic,
 * group chat, DM, Discord thread, paperclip project, agent, plus the global session and
 * untracked transcripts), with a preview, and its history in pages.
 *
 * A client never names a file or a session. It sends a topic key (`tg:<chat>:<thread>`,
 * `web`, `agent:<name>`, `session:<uuid>`, …); the key is validated against a strict shape
 * and then has to be found in the daemon's own session files (or, for `session:`, as a
 * transcript in this project's directory). Only the session id found there is turned into
 * a path. Nothing here writes, and nothing talks to Telegram.
 */
import { lstat, readdir, readFile, realpath } from "node:fs/promises";
import { join, sep } from "node:path";
import { listLiveRuns } from "../../liveRuns";
import { sanitizeProjectSlug } from "../../sessionFiles";
import { lookupChatTitle, lookupTopicName, readTopicNames, type TopicNamesData } from "../../topicNames";
import {
  readChatFirstUser,
  readChatPage,
  readChatTail,
  type ChatPreview,
  type ChatTail,
  type TopicMessage,
} from "./chatTranscript";
import { toLiveRunEntry, toLongjobEntry, type LongjobEntry } from "./live";
import { projectSlug, projectsRoot, resolveTranscriptPath } from "./liveTranscript";
import { isSessionId, SESSION_ID_RE, type LiveRun } from "./liveTypes";
import { listLongjobs } from "./longjobs";

export type { TopicMessage } from "./chatTranscript";

export type TopicKind =
  | "telegram-topic"
  | "telegram-chat"
  | "telegram-dm"
  | "discord"
  | "paperclip"
  | "web"
  | "agent"
  | "other";

export interface TopicRunRef {
  /** `run:<id>`, as in /api/live. */
  ref: string;
  title: string;
  startedAt: number;
}

export interface TopicSummary {
  /** Opaque id the client sends back. */
  key: string;
  kind: TopicKind;
  title: string;
  subtitle: string;
  /** True when the title is a learned / configured name rather than a numeric fallback. */
  named: boolean;
  chatId?: string;
  threadId?: string;
  sessionId?: string;
  hasTranscript: boolean;
  /** Epoch ms. */
  lastActiveAt: number;
  turnCount: number;
  preview: ChatPreview | null;
  runs: TopicRunRef[];
  longjobs: { running: LongjobEntry[]; finished: LongjobEntry[] };
  busy: boolean;
}

export interface TopicListResponse {
  ok: true;
  now: number;
  topics: TopicSummary[];
}

export interface TopicMessagesResponse {
  ok: true;
  key: string;
  title: string;
  subtitle: string;
  kind: TopicKind;
  /** Session the page belongs to. Send it back with `before`. */
  session: string | null;
  /** Oldest first. */
  messages: TopicMessage[];
  /** Cursor for the next older page; null at the start of the transcript. */
  older: string | null;
  /** The client's cursor was for another session (the topic was reset): this is a fresh newest page. */
  reset?: boolean;
  runs: TopicRunRef[];
  longjobs: { running: LongjobEntry[]; finished: LongjobEntry[] };
  busy: boolean;
}

export type TopicMessagesResult =
  | { status: 200; body: TopicMessagesResponse }
  | { status: 400 | 404; body: { ok: false; error: string } };

export interface TopicListOptions {
  now?: number;
  /** settings.discord.channelNames: channel / thread id → friendly name. */
  discordChannelNames?: Record<string, string>;
}

// ---------------------------------------------------------------------------
// Keys
// ---------------------------------------------------------------------------

const MAX_KEY_CHARS = 200;
const TG_TOPIC_RE = /^tg:(-?\d{1,20}):(\d{1,20})$/;
const TG_CHAT_RE = /^tg:(-?\d{1,20})$/;
const TG_DM_RE = /^tg:dm:(\d{1,20})$/;
const DISCORD_RE = /^\d{17,19}$/;
const PAPERCLIP_RE = /^paperclip:([A-Za-z0-9][A-Za-z0-9_-]{0,63})$/;
const AGENT_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
/** Any other sessions.json key (job names, `agent:<name>` job threads, `slk:…`): printable, no path characters. */
const OTHER_THREAD_RE = /^[A-Za-z0-9][A-Za-z0-9 _.:@#+-]{0,127}$/;
const ORPHAN_MAX = 20;

interface KeyInfo {
  key: string;
  kind: TopicKind;
  chatId?: string;
  threadId?: string;
  /** Paperclip project, agent name, or the raw sessions.json key of an "other" thread. */
  name?: string;
  /** `session:<uuid>` keys only. */
  orphanId?: string;
}

/** Shape of a sessions.json thread key (also the `threadId` of a live run). Null = not listable. */
function classifyThreadKey(raw: string): KeyInfo | null {
  if (typeof raw !== "string" || !raw || raw.length > MAX_KEY_CHARS) return null;
  let m = TG_TOPIC_RE.exec(raw);
  if (m) return { key: raw, kind: "telegram-topic", chatId: m[1], threadId: m[2] };
  m = TG_DM_RE.exec(raw);
  if (m) return { key: raw, kind: "telegram-dm", chatId: m[1] };
  m = TG_CHAT_RE.exec(raw);
  if (m) return { key: raw, kind: "telegram-chat", chatId: m[1] };
  if (DISCORD_RE.test(raw)) return { key: raw, kind: "discord", threadId: raw };
  m = PAPERCLIP_RE.exec(raw);
  if (m) return { key: raw, kind: "paperclip", name: m[1] };
  if (OTHER_THREAD_RE.test(raw)) return { key: `thread:${raw}`, kind: "other", name: raw };
  return null;
}

/** Strict parser for a key coming from a client. Null = malformed. */
export function parseTopicKey(raw: unknown): KeyInfo | null {
  if (typeof raw !== "string" || !raw || raw.length > MAX_KEY_CHARS) return null;
  if (raw === "web") return { key: "web", kind: "web" };
  if (raw.startsWith("agent:")) {
    const name = raw.slice(6);
    return AGENT_NAME_RE.test(name) ? { key: raw, kind: "agent", name } : null;
  }
  if (raw.startsWith("session:")) {
    const id = raw.slice(8);
    return SESSION_ID_RE.test(id) ? { key: `session:${id.toLowerCase()}`, kind: "other", orphanId: id.toLowerCase() } : null;
  }
  if (raw.startsWith("thread:")) {
    const name = raw.slice(7);
    return OTHER_THREAD_RE.test(name) ? { key: raw, kind: "other", name } : null;
  }
  const info = classifyThreadKey(raw);
  // A bare key must be one of the known transports; everything else has to carry its prefix.
  return info && info.kind !== "other" ? info : null;
}

// ---------------------------------------------------------------------------
// Session files
// ---------------------------------------------------------------------------

let rootOverride: string | null = null;

/** Tests: read session files (and derive the project dir) from this directory instead of the cwd. */
export function _setTopicsRootForTests(dir: string | null): void {
  rootOverride = dir;
}

function rootDir(): string {
  return rootOverride ?? process.cwd();
}

interface Entry extends KeyInfo {
  sessionId?: string;
  createdAt?: number;
  lastUsedAt?: number;
  turnCount: number;
  /** Orphans: the transcript found in the project dir. */
  orphanPath?: string;
  /** Entries that exist only because something is running there: when that started / ended. */
  activityAt?: number;
}

const MAX_SESSION_FILE_BYTES = 16 * 1024 * 1024;

async function readJson(path: string): Promise<Record<string, unknown> | null> {
  try {
    const text = await readFile(path, "utf8");
    if (text.length > MAX_SESSION_FILE_BYTES) return null;
    const parsed = JSON.parse(text);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function toMs(value: unknown): number | undefined {
  if (typeof value !== "string") return undefined;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : undefined;
}

function sessionFields(raw: unknown): Pick<Entry, "sessionId" | "createdAt" | "lastUsedAt" | "turnCount"> {
  const o = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const out: Pick<Entry, "sessionId" | "createdAt" | "lastUsedAt" | "turnCount"> = {
    turnCount: typeof o.turnCount === "number" && Number.isFinite(o.turnCount) && o.turnCount > 0 ? Math.floor(o.turnCount) : 0,
  };
  if (isSessionId(o.sessionId)) out.sessionId = o.sessionId.toLowerCase();
  const created = toMs(o.createdAt);
  if (created !== undefined) out.createdAt = created;
  const used = toMs(o.lastUsedAt);
  if (used !== undefined) out.lastUsedAt = used;
  return out;
}

/** Every session the daemon tracks under `root`, by topic key. Missing or corrupt files contribute nothing. */
async function loadTrackedEntries(root: string): Promise<Map<string, Entry>> {
  const entries = new Map<string, Entry>();
  const stateDir = join(root, ".claude", "claudeclaw");

  const threads = (await readJson(join(stateDir, "sessions.json")))?.threads;
  if (threads && typeof threads === "object" && !Array.isArray(threads)) {
    for (const [rawKey, raw] of Object.entries(threads as Record<string, unknown>)) {
      const info = classifyThreadKey(rawKey);
      if (!info) continue;
      const fields = sessionFields(raw);
      // A Telegram chat stays findable even when its row is broken; other rows need a session.
      if (!fields.sessionId && !info.kind.startsWith("telegram")) continue;
      entries.set(info.key, { ...info, ...fields });
    }
  }

  const global = sessionFields(await readJson(join(stateDir, "session.json")));
  if (global.sessionId) entries.set("web", { key: "web", kind: "web", ...global });

  try {
    const agentsDir = join(root, "agents");
    for (const dirent of await readdir(agentsDir, { withFileTypes: true })) {
      if (!dirent.isDirectory() || !AGENT_NAME_RE.test(dirent.name)) continue;
      const fields = sessionFields(await readJson(join(agentsDir, dirent.name, "session.json")));
      if (!fields.sessionId) continue;
      const key = `agent:${dirent.name}`;
      entries.set(key, { key, kind: "agent", name: dirent.name, ...fields });
    }
  } catch {
    // no agents dir
  }
  return entries;
}

/** This project's transcript directories (Claude Code's slug, and the daemon's older variant of it). */
async function projectDirs(root: string): Promise<string[]> {
  let base: string;
  try {
    base = await realpath(projectsRoot());
  } catch {
    return [];
  }
  const out: string[] = [];
  for (const slug of new Set([projectSlug(root), sanitizeProjectSlug(root)])) {
    try {
      // Resolved, and still inside the projects root: a symlinked project dir cannot lead elsewhere.
      const real = await realpath(join(base, slug));
      if (real.startsWith(base + sep) && !out.includes(real)) out.push(real);
    } catch {}
  }
  return out;
}

/** A transcript of this project by session id, straight from its directory (no cross-project search). */
async function findProjectTranscript(root: string, sessionId: string): Promise<{ path: string; mtimeMs: number } | null> {
  if (!isSessionId(sessionId)) return null;
  for (const dir of await projectDirs(root)) {
    const path = join(dir, `${sessionId}.jsonl`);
    try {
      const st = await lstat(path);
      if (st.isFile()) return { path, mtimeMs: st.mtimeMs };
    } catch {}
  }
  return null;
}

/** Transcripts in the project dir that no session file references: the most recent `ORPHAN_MAX` by mtime. */
async function listOrphans(root: string, known: ReadonlySet<string>): Promise<Entry[]> {
  const found: Array<{ id: string; path: string; mtimeMs: number }> = [];
  const seen = new Set<string>();
  for (const dir of await projectDirs(root)) {
    let names: string[];
    try {
      names = await readdir(dir);
    } catch {
      continue;
    }
    const candidates = names
      .filter((n) => n.endsWith(".jsonl"))
      .map((n) => n.slice(0, -".jsonl".length))
      .filter((id) => SESSION_ID_RE.test(id) && !known.has(id.toLowerCase()) && !seen.has(id.toLowerCase()));
    await Promise.all(
      candidates.map(async (id) => {
        const path = join(dir, `${id}.jsonl`);
        try {
          const st = await lstat(path); // a symlink is not listed
          if (st.isFile()) found.push({ id, path, mtimeMs: st.mtimeMs });
        } catch {}
      }),
    );
    for (const id of candidates) seen.add(id.toLowerCase());
  }
  found.sort((a, b) => b.mtimeMs - a.mtimeMs || (a.id < b.id ? -1 : 1));
  return found.slice(0, ORPHAN_MAX).map((f) => ({
    key: `session:${f.id.toLowerCase()}`,
    kind: "other" as const,
    orphanId: f.id.toLowerCase(),
    sessionId: f.id.toLowerCase(),
    orphanPath: f.path,
    turnCount: 0,
  }));
}

// ---------------------------------------------------------------------------
// Titles
// ---------------------------------------------------------------------------

function describeEntry(
  entry: KeyInfo,
  names: TopicNamesData,
  discordNames: Record<string, string> | undefined,
): { title: string; subtitle: string; named: boolean } {
  switch (entry.kind) {
    case "telegram-topic": {
      const name = lookupTopicName(names, entry.chatId!, entry.threadId!);
      return { title: name || `Topic ${entry.threadId}`, subtitle: `Telegram · topic ${entry.threadId}`, named: !!name };
    }
    case "telegram-chat": {
      const title = lookupChatTitle(names, entry.chatId!);
      return { title: title || "General chat", subtitle: "Telegram · group chat", named: !!title };
    }
    case "telegram-dm":
      return { title: `Private chat ${entry.chatId}`, subtitle: "Telegram · private chat", named: false };
    case "discord": {
      const configured = discordNames && Object.hasOwn(discordNames, entry.key) ? discordNames[entry.key] : undefined;
      const name = typeof configured === "string" && configured.trim() ? configured.trim().slice(0, 200) : "";
      return { title: name || `Discord thread …${entry.key.slice(-4)}`, subtitle: "Discord", named: !!name };
    }
    case "paperclip":
      return { title: `Paperclip · ${entry.name}`, subtitle: "Paperclip", named: false };
    case "web":
      return { title: "Web chat", subtitle: "Global session", named: false };
    case "agent":
      return { title: `Agent · ${entry.name}`, subtitle: "Agent", named: false };
    default:
      if (entry.orphanId) return { title: `Session ${entry.orphanId.slice(0, 8)}`, subtitle: "Untracked transcript", named: false };
      if (entry.name?.startsWith("slk:")) {
        return { title: `Slack thread …${entry.name.slice(-4)}`, subtitle: "Slack", named: false };
      }
      return { title: entry.name ?? entry.key, subtitle: "Thread session", named: false };
  }
}

// ---------------------------------------------------------------------------
// Activity (runs, longjobs)
// ---------------------------------------------------------------------------

interface Activity {
  runs: TopicRunRef[];
  longjobs: { running: LongjobEntry[]; finished: LongjobEntry[] };
}

const NO_ACTIVITY: Activity = { runs: [], longjobs: { running: [], finished: [] } };

/** Topic key a live run belongs to. Mirrors how the runner picks a session: thread, else agent, else global. */
function runTopicKey(run: LiveRun): string | null {
  if (run.threadId) return classifyThreadKey(run.threadId)?.key ?? null;
  if (run.agentName) return AGENT_NAME_RE.test(run.agentName) ? `agent:${run.agentName}` : null;
  return "web";
}

async function collectActivity(now: number, names: TopicNamesData): Promise<Map<string, Activity>> {
  const byKey = new Map<string, Activity>();
  const at = (key: string): Activity => {
    let a = byKey.get(key);
    if (!a) byKey.set(key, (a = { runs: [], longjobs: { running: [], finished: [] } }));
    return a;
  };
  for (const run of listLiveRuns(now)) {
    const key = runTopicKey(run);
    if (!key) continue;
    const entry = toLiveRunEntry(run, names);
    at(key).runs.push({ ref: entry.ref, title: entry.title, startedAt: run.startedAt });
  }
  try {
    const jobs = await listLongjobs({ now });
    for (const [bucket, list] of [["running", jobs.running], ["finished", jobs.finished]] as const) {
      for (const job of list) {
        const entry = toLongjobEntry(job, names);
        // A longjob without a (Telegram) thread belongs to no topic; it stays in the Live tab.
        if (entry.topicKey) at(entry.topicKey).longjobs[bucket].push(entry);
      }
    }
  } catch {
    // no longjobs on this host
  }
  return byKey;
}

/**
 * Telegram threads where something is (or recently was) running but that have no session
 * row yet — a longjob reporting to a topic the daemon never chatted in, a first turn still
 * in flight — get a bare entry, so the work is findable from the Chats view.
 */
function addActivityOnlyEntries(entries: Map<string, Entry>, activity: Map<string, Activity>): void {
  for (const [key, a] of activity) {
    if (entries.has(key)) continue;
    const info = classifyThreadKey(key);
    if (!info || !info.kind.startsWith("telegram")) continue;
    const times = [
      ...a.runs.map((r) => r.startedAt),
      ...a.longjobs.running.map((j) => j.startedAt ?? 0),
      ...a.longjobs.finished.map((j) => j.finishedAt ?? j.startedAt ?? 0),
    ];
    entries.set(key, { ...info, turnCount: 0, activityAt: Math.max(0, ...times) });
  }
}

// ---------------------------------------------------------------------------
// List
// ---------------------------------------------------------------------------

/** One list row plus the extras the legacy /api/sessions shape needs. */
export interface TopicRow {
  summary: TopicSummary;
  createdAt?: number;
  lastUsedAt?: number;
  transcriptPath: string | null;
  tail: ChatTail | null;
}

function transcriptPathOf(entry: Entry, root: string): string | null {
  if (entry.orphanPath) return entry.orphanPath;
  return entry.sessionId ? resolveTranscriptPath(entry.sessionId, root) : null;
}

async function buildRow(
  entry: Entry,
  root: string,
  names: TopicNamesData,
  activity: Map<string, Activity>,
  discordNames: Record<string, string> | undefined,
): Promise<TopicRow> {
  const path = transcriptPathOf(entry, root);
  const tail = path ? await readChatTail(path, { sessionKind: entry.kind }) : null;
  const a = activity.get(entry.key) ?? NO_ACTIVITY;
  const summary: TopicSummary = {
    key: entry.key,
    kind: entry.kind,
    ...describeEntry(entry, names, discordNames),
    ...(entry.chatId ? { chatId: entry.chatId } : {}),
    ...(entry.threadId ? { threadId: entry.threadId } : {}),
    ...(entry.sessionId ? { sessionId: entry.sessionId } : {}),
    hasTranscript: tail !== null,
    lastActiveAt: Math.floor(tail?.lastTs || entry.lastUsedAt || tail?.mtimeMs || entry.activityAt || entry.createdAt || 0),
    turnCount: entry.turnCount,
    preview: tail?.preview ?? null,
    runs: a.runs,
    longjobs: a.longjobs,
    busy: a.runs.length > 0 || a.longjobs.running.length > 0,
  };
  const row: TopicRow = { summary, transcriptPath: tail ? path : null, tail };
  if (entry.createdAt !== undefined) row.createdAt = entry.createdAt;
  if (entry.lastUsedAt !== undefined) row.lastUsedAt = entry.lastUsedAt;
  return row;
}

/** All rows, most recently active first. Never throws: whatever cannot be read is left out. */
export async function buildTopicRows(opts: TopicListOptions = {}): Promise<TopicRow[]> {
  const now = opts.now ?? Date.now();
  const root = rootDir();
  const names = await readTopicNames(rootOverride ? join(root, ".claude", "claudeclaw", "topic-names.json") : undefined);
  const [entries, activity] = await Promise.all([
    loadTrackedEntries(root).catch(() => new Map<string, Entry>()),
    collectActivity(now, names).catch(() => new Map<string, Activity>()),
  ]);
  addActivityOnlyEntries(entries, activity);
  const known = new Set<string>();
  for (const e of entries.values()) if (e.sessionId) known.add(e.sessionId);
  const orphans = await listOrphans(root, known).catch(() => [] as Entry[]);

  const rows = await Promise.all(
    [...entries.values(), ...orphans].map((entry) =>
      buildRow(entry, root, names, activity, opts.discordChannelNames).catch(() => null),
    ),
  );
  const out = rows.filter((r): r is TopicRow => r !== null);
  out.sort((a, b) => b.summary.lastActiveAt - a.summary.lastActiveAt || (a.summary.key < b.summary.key ? -1 : 1));
  return out;
}

export async function listTopics(opts: TopicListOptions = {}): Promise<TopicListResponse> {
  const now = opts.now ?? Date.now();
  const rows = await buildTopicRows({ ...opts, now });
  return { ok: true, now, topics: rows.map((r) => r.summary) };
}

/** First message a person wrote in a row's transcript ("" when none near the top). */
export function firstUserMessageOf(row: TopicRow): Promise<string> {
  if (!row.transcriptPath) return Promise.resolve("");
  return readChatFirstUser(row.transcriptPath, { sessionKind: row.summary.kind });
}

// ---------------------------------------------------------------------------
// History
// ---------------------------------------------------------------------------

export const DEFAULT_PAGE_LIMIT = 30;
export const MAX_PAGE_LIMIT = 100;

export interface TopicMessagesParams {
  /** Raw query values; null / "" = absent. */
  before?: string | null;
  session?: string | null;
  limit?: string | null;
}

export interface TopicMessagesOptions extends TopicListOptions {
  /** Scan budget of one page, in bytes. */
  budgetBytes?: number;
}

function bad(error: string): TopicMessagesResult {
  return { status: 400, body: { ok: false, error } };
}

/**
 * One page of a topic's history, newest page first. Parameters come straight from the query
 * string and are validated here; error bodies never carry paths or parser details.
 */
export async function readTopicMessages(
  rawKey: unknown,
  params: TopicMessagesParams = {},
  opts: TopicMessagesOptions = {},
): Promise<TopicMessagesResult> {
  const info = parseTopicKey(rawKey);
  if (!info) return bad("invalid key");

  let limit = DEFAULT_PAGE_LIMIT;
  if (params.limit !== null && params.limit !== undefined && params.limit !== "") {
    if (!/^\d{1,6}$/.test(params.limit)) return bad("invalid limit");
    limit = Math.max(1, Math.min(MAX_PAGE_LIMIT, Number(params.limit)));
  }
  let before: number | undefined;
  if (params.before !== null && params.before !== undefined && params.before !== "") {
    if (!/^\d{1,16}$/.test(params.before)) return bad("invalid cursor");
    before = Number(params.before);
    if (!Number.isSafeInteger(before)) return bad("invalid cursor");
  }
  const rawSession = params.session ?? "";
  if (rawSession !== "" && !isSessionId(rawSession)) return bad("invalid session");

  const now = opts.now ?? Date.now();
  const root = rootDir();
  const names = await readTopicNames(rootOverride ? join(root, ".claude", "claudeclaw", "topic-names.json") : undefined);
  const activity = await collectActivity(now, names).catch(() => new Map<string, Activity>());

  // The key has to lead to something the daemon knows: a session row, a transcript of this
  // project (for `session:`), or a Telegram thread with a job / run attached.
  let entry: Entry | undefined;
  if (info.orphanId) {
    const found = await findProjectTranscript(root, info.orphanId);
    if (found) entry = { ...info, sessionId: info.orphanId, orphanPath: found.path, turnCount: 0 };
  } else {
    const entries = await loadTrackedEntries(root).catch(() => new Map<string, Entry>());
    addActivityOnlyEntries(entries, activity);
    entry = entries.get(info.key);
  }
  if (!entry) return { status: 404, body: { ok: false, error: "not found" } };

  const a = activity.get(entry.key) ?? NO_ACTIVITY;
  const session = entry.sessionId ?? null;
  const cursorMatches = before !== undefined && session !== null && rawSession.toLowerCase() === session;
  const reset = before !== undefined && !cursorMatches;

  let messages: TopicMessage[] = [];
  let older: string | null = null;
  const path = transcriptPathOf(entry, root);
  if (path) {
    const page = await readChatPage(path, {
      before: cursorMatches ? before : undefined,
      limit,
      budgetBytes: opts.budgetBytes,
      sessionKind: entry.kind,
    });
    if (page.status === "bad-cursor") return bad("invalid cursor");
    if (page.status === "ok") {
      messages = page.messages;
      older = page.older === null ? null : String(page.older);
    }
  }

  return {
    status: 200,
    body: {
      ok: true,
      key: entry.key,
      ...(({ title, subtitle }) => ({ title, subtitle }))(describeEntry(entry, names, opts.discordChannelNames)),
      kind: entry.kind,
      session,
      messages,
      older,
      ...(reset ? { reset: true } : {}),
      runs: a.runs,
      longjobs: a.longjobs,
      busy: a.runs.length > 0 || a.longjobs.running.length > 0,
    },
  };
}
