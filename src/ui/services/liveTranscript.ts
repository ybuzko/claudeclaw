/**
 * Read-only reader for Claude Code session transcripts (JSONL, appended live), used by the
 * "Live" view. Never reads a whole transcript: the initial load tails the file backwards
 * within a byte budget, following reads forward from byte offsets held in a cursor.
 */
import { createHash } from "node:crypto";
import { constants as fsConstants, existsSync, readdirSync, realpathSync, statSync } from "node:fs";
import { lstat, open, readdir, realpath, type FileHandle } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join, sep } from "node:path";
import {
  AGENT_ID_RE,
  isSessionId,
  type LiveAgentRef,
  type LiveCursor,
  type LiveEvent,
  type LiveEventKind,
  type LiveTranscriptChunk,
} from "./liveTypes";

/** Safety net: a single event's text is cut beyond this many characters. */
export const MAX_EVENT_TEXT_CHARS = 200_000;
/** Upper bound on subagent entries accepted in a cursor. */
export const MAX_CURSOR_AGENTS = 1024;

const MAX_CURSOR_RAW_CHARS = 256 * 1024;
const NL = 0x0a;

export interface ReadTranscriptOptions {
  /** Initial load: stop tailing the main file once this many events were collected. Default 80. */
  initialEvents?: number;
  /** Initial load: byte budget for tailing the main file. Default 16 MB. */
  initialBytes?: number;
  /** Tail of one subagent file (initial load, or a big file that shows up mid-follow): event target. Default 40. */
  subagentTailEvents?: number;
  /** Tail of one subagent file: byte budget. Default 2 MB. */
  subagentTailBytes?: number;
  /** Initial load: byte budget shared by all subagent tails. Default 16 MB. */
  subagentTotalBytes?: number;
  /** Follow: bytes consumed per file per call (a longer single line is still read to its end). Default 1.5 MB. */
  chunkBytes?: number;
  /** A single line longer than this is skipped instead of parsed. Default 64 MB. */
  maxLineBytes?: number;
  /** Parser for lines of the main transcript (the Chats view turns prompts and replies into messages). */
  parseMain?: LineParser;
  /**
   * Follow: forget subagent files that are fully read and idle for this long, and take only events
   * newer than the resulting `since` from files met later. Keeps a long follow's cursor small.
   */
  forgetIdleMs?: number;
}

/** Events of one line; `start` is the byte offset of its first byte in the file. */
export type LineParser = (line: Buffer, start: number) => LiveEvent[];

type Defaulted = Exclude<keyof ReadTranscriptOptions, "parseMain" | "forgetIdleMs">;
type ReaderOptions = Required<Pick<ReadTranscriptOptions, Defaulted>> & Pick<ReadTranscriptOptions, "parseMain" | "forgetIdleMs">;

const DEFAULTS: Required<Pick<ReadTranscriptOptions, Defaulted>> = {
  initialEvents: 80,
  initialBytes: 16 * 1024 * 1024,
  subagentTailEvents: 40,
  subagentTailBytes: 2 * 1024 * 1024,
  subagentTotalBytes: 16 * 1024 * 1024,
  chunkBytes: 1536 * 1024,
  maxLineBytes: 64 * 1024 * 1024,
};

const TAIL_BLOCK_BYTES = 256 * 1024;
const SCAN_BLOCK_BYTES = 1024 * 1024;

// ---------------------------------------------------------------------------
// Paths
// ---------------------------------------------------------------------------

/** Claude Code's project dir name for a cwd: every non-alphanumeric char becomes '-'. */
export function projectSlug(cwd: string): string {
  return cwd.replace(/[^a-zA-Z0-9]/g, "-");
}

/** Read-only, refusing to follow a symlink in the final path component. */
export const READ_NOFOLLOW = fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW;

export function projectsRoot(): string {
  const base = process.env.CLAUDE_CONFIG_DIR || join(process.env.HOME || homedir(), ".claude");
  return join(base, "projects");
}

function isFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

/**
 * Transcript path for a session, or null. Tries the cwd-derived project dir, then scans all
 * project dirs (newest match wins). The result is always a real file inside the projects root.
 */
export function resolveTranscriptPath(sessionId: string, cwd?: string): string | null {
  if (!isSessionId(sessionId)) return null;
  let root: string;
  try {
    root = realpathSync(projectsRoot());
  } catch {
    return null;
  }
  const fileName = `${sessionId}.jsonl`;
  const inside = (candidate: string): string | null => {
    try {
      if (!isFile(candidate)) return null;
      const real = realpathSync(candidate);
      return real.startsWith(root + sep) ? real : null;
    } catch {
      return null;
    }
  };

  if (typeof cwd === "string" && cwd) {
    const direct = inside(join(root, projectSlug(cwd), fileName));
    if (direct) return direct;
  }

  let best: { path: string; mtimeMs: number } | null = null;
  let dirs: string[];
  try {
    dirs = readdirSync(root, { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .map((e) => e.name);
  } catch {
    return null;
  }
  for (const dir of dirs) {
    const candidate = join(root, dir, fileName);
    if (!existsSync(candidate)) continue;
    const real = inside(candidate);
    if (!real) continue;
    let mtimeMs = 0;
    try {
      mtimeMs = statSync(real).mtimeMs;
    } catch {}
    if (!best || mtimeMs > best.mtimeMs) best = { path: real, mtimeMs };
  }
  return best?.path ?? null;
}

// ---------------------------------------------------------------------------
// Cursor
// ---------------------------------------------------------------------------

function isOffset(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

/** Strictly validate a serialized cursor. Anything unexpected yields null. */
export function parseCursor(raw: string | null | undefined): LiveCursor | null {
  if (typeof raw !== "string" || !raw || raw.length > MAX_CURSOR_RAW_CHARS) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  const obj = parsed as Record<string, unknown>;
  for (const key of Object.keys(obj)) {
    if (key !== "m" && key !== "s" && key !== "since") return null;
  }
  if (!isOffset(obj.m) || !isOffset(obj.since)) return null;
  const rawS = obj.s;
  if (!rawS || typeof rawS !== "object" || Array.isArray(rawS)) return null;
  const entries = Object.entries(rawS as Record<string, unknown>);
  if (entries.length > MAX_CURSOR_AGENTS) return null;
  const s: Record<string, number> = {};
  for (const [id, offset] of entries) {
    if (!AGENT_ID_RE.test(id) || id === "__proto__" || !isOffset(offset)) return null;
    s[id] = offset;
  }
  return { m: obj.m, s, since: obj.since };
}

// ---------------------------------------------------------------------------
// Tool input formatting
// ---------------------------------------------------------------------------

const SUMMARY_MAX = 200;

function oneLine(value: string): string {
  const first = value.split("\n").find((l) => l.trim()) ?? "";
  const trimmed = first.trim();
  return trimmed.length > SUMMARY_MAX ? `${trimmed.slice(0, SUMMARY_MAX - 1)}…` : trimmed;
}

const SUMMARY_KEYS: Record<string, string[]> = {
  Bash: ["command"],
  Read: ["file_path"],
  Edit: ["file_path"],
  Write: ["file_path"],
  MultiEdit: ["file_path"],
  NotebookEdit: ["notebook_path", "file_path"],
  Agent: ["description", "prompt"],
  Task: ["description", "prompt"],
  Grep: ["pattern"],
  Glob: ["pattern"],
};

function safeJson(value: unknown, indent?: number): string {
  try {
    return JSON.stringify(value, null, indent) ?? String(value);
  } catch {
    return String(value);
  }
}

function indentBlock(text: string): string {
  return text
    .split("\n")
    .map((l) => `  ${l}`)
    .join("\n");
}

/** One-line summary plus a human-readable rendering of a tool call's input. */
export function formatToolInput(name: string, input: unknown): { summary: string; text: string } {
  if (input === null || input === undefined) return { summary: "", text: "" };
  if (typeof input === "string") return { summary: oneLine(input), text: input };
  if (typeof input !== "object" || Array.isArray(input)) {
    const text = safeJson(input, 2);
    return { summary: oneLine(text), text };
  }
  const obj = input as Record<string, unknown>;
  const keys = Object.keys(obj);

  let summary = "";
  for (const key of SUMMARY_KEYS[name] ?? []) {
    const value = obj[key];
    if (typeof value === "string" && value.trim()) {
      summary = oneLine(value);
      break;
    }
  }
  if (!summary) {
    for (const key of keys) {
      const value = obj[key];
      if (typeof value === "string" && value.trim()) {
        summary = oneLine(value);
        break;
      }
    }
  }

  let text: string;
  if (keys.length === 1 && typeof obj[keys[0]] === "string") {
    text = obj[keys[0]] as string;
  } else {
    const parts: string[] = [];
    for (const key of keys) {
      const value = obj[key];
      if (typeof value === "string") {
        parts.push(value.includes("\n") ? `${key}:\n${indentBlock(value)}` : `${key}: ${value}`);
      } else if (value !== null && typeof value === "object") {
        parts.push(`${key}:\n${indentBlock(safeJson(value, 2))}`);
      } else {
        parts.push(`${key}: ${String(value)}`);
      }
    }
    text = parts.join("\n");
  }
  return { summary, text };
}

// ---------------------------------------------------------------------------
// Line parsing
// ---------------------------------------------------------------------------

const REAL_TYPES = new Set(["user", "assistant", "system"]);
const TYPE_PREFIX = '{"type":"';
const TYPE_PREFIX_BYTES = Buffer.from(TYPE_PREFIX);
const COMPACT_SUMMARY_PREFIX = "[compact summary]\n";
const SIDECHAIN_FALLBACK: LiveAgentRef = { id: "sidechain", label: "subagent" };

/**
 * Cheap noise test on the first bytes of a line: most noise lines (api-request-blob etc.)
 * start with `{"type":"<kind>"`, so they can be dropped without decoding or parsing.
 */
function isNoisePrefix(head: string): boolean {
  if (!head.startsWith(TYPE_PREFIX)) return false;
  const end = head.indexOf('"', TYPE_PREFIX.length);
  if (end < 0) return head.length >= 64; // no closing quote within a long prefix: not a known kind
  return !REAL_TYPES.has(head.slice(TYPE_PREFIX.length, end));
}

export function isNoiseBuffer(buf: Buffer): boolean {
  if (buf.length < TYPE_PREFIX_BYTES.length) return false;
  if (buf.compare(TYPE_PREFIX_BYTES, 0, TYPE_PREFIX_BYTES.length, 0, TYPE_PREFIX_BYTES.length) !== 0) return false;
  return isNoisePrefix(buf.toString("latin1", 0, Math.min(buf.length, 64)));
}

function shortId(id: string): string {
  return id.length > 8 ? id.slice(0, 8) : id;
}

/** Text of a tool_result's (or user message's) content; images and other binary blocks become placeholders. */
function contentToText(content: unknown): string {
  if (typeof content === "string") return content;
  if (content === null || content === undefined) return "";
  if (!Array.isArray(content)) return safeJson(content, 2);
  const parts: string[] = [];
  for (const block of content) {
    if (typeof block === "string") {
      parts.push(block);
      continue;
    }
    if (!block || typeof block !== "object") continue;
    const b = block as Record<string, unknown>;
    if (b.type === "text" && typeof b.text === "string") parts.push(b.text);
    else if (b.type === "tool_reference" && typeof b.tool_name === "string") parts.push(`[tool: ${b.tool_name}]`);
    else parts.push(`[${typeof b.type === "string" && b.type.length <= 40 ? b.type : "block"}]`);
  }
  return parts.join("\n");
}

function compactNote(o: Record<string, unknown>): string {
  let note = typeof o.content === "string" && o.content ? o.content : "Conversation compacted";
  const meta = o.compactMetadata;
  if (meta && typeof meta === "object") {
    const m = meta as Record<string, unknown>;
    const bits: string[] = [];
    if (typeof m.trigger === "string") bits.push(m.trigger);
    if (typeof m.preTokens === "number" && typeof m.postTokens === "number") {
      bits.push(`${m.preTokens} → ${m.postTokens} tokens`);
    } else if (typeof m.preTokens === "number") {
      bits.push(`${m.preTokens} tokens before`);
    }
    if (bits.length) note += ` (${bits.join(", ")})`;
  }
  return note;
}

/**
 * Events carried by one transcript line. Pure; returns [] for noise and garbage.
 * `agent` is the subagent the file belongs to (null for the main transcript); sidechain
 * lines met in a main transcript are attributed to a generic subagent ref.
 */
export function parseTranscriptLine(line: string, agent: LiveAgentRef | null): LiveEvent[] {
  try {
    return parseLineUnsafe(line, agent);
  } catch {
    return [];
  }
}

function parseLineUnsafe(line: string, agent: LiveAgentRef | null): LiveEvent[] {
  if (typeof line !== "string" || line.length < 2) return [];
  if (isNoisePrefix(line.length > 64 ? line.slice(0, 64) : line)) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    return [];
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return [];
  const o = parsed as Record<string, unknown>;
  const type = o.type;
  if (typeof type !== "string" || !REAL_TYPES.has(type)) return [];

  let ref = agent;
  if (!ref && o.isSidechain === true) {
    ref =
      typeof o.agentId === "string" && AGENT_ID_RE.test(o.agentId)
        ? { id: o.agentId, label: `subagent ${shortId(o.agentId)}` }
        : SIDECHAIN_FALLBACK;
  }
  const uuid =
    typeof o.uuid === "string" && o.uuid
      ? o.uuid
      : `nouuid-${createHash("sha1").update(line).digest("hex").slice(0, 16)}`;
  const parsedTs = typeof o.timestamp === "string" ? Date.parse(o.timestamp) : NaN;
  const ts = Number.isFinite(parsedTs) ? parsedTs : 0;
  const idPrefix = `${ref ? ref.id : "main"}:${uuid}:`;

  const events: LiveEvent[] = [];
  const push = (index: number, kind: LiveEventKind, text: string, extra?: Partial<LiveEvent>) => {
    const ev: LiveEvent = { id: idPrefix + index, ts, kind, agent: ref, text, ...extra };
    if (ev.text.length > MAX_EVENT_TEXT_CHARS) {
      ev.fullLength = ev.text.length;
      ev.text = ev.text.slice(0, MAX_EVENT_TEXT_CHARS);
      ev.truncated = true;
    }
    events.push(ev);
  };

  if (type === "system") {
    if (o.subtype === "compact_boundary") push(0, "system", compactNote(o));
    else if (o.subtype === "api_error") {
      push(0, "system", typeof o.content === "string" && o.content ? `API error: ${o.content}` : "API error");
    }
    return events;
  }

  const message = o.message;
  if (!message || typeof message !== "object") return events;
  const content = (message as Record<string, unknown>).content;

  if (type === "user") {
    if (o.isMeta === true) return events; // harness-injected notes (image size hints, caveats)
    const prefix = o.isCompactSummary === true ? COMPACT_SUMMARY_PREFIX : "";
    if (typeof content === "string") {
      if (content) push(0, "prompt", prefix + content);
      return events;
    }
    if (!Array.isArray(content)) return events;
    content.forEach((block, i) => {
      if (!block || typeof block !== "object") return;
      const b = block as Record<string, unknown>;
      if (b.type === "tool_result") {
        const extra: Partial<LiveEvent> = { isError: b.is_error === true };
        if (typeof b.tool_use_id === "string") extra.toolUseId = b.tool_use_id;
        push(i, "tool_result", contentToText(b.content), extra);
      } else if (b.type === "text") {
        if (typeof b.text === "string" && b.text) push(i, "prompt", prefix + b.text);
      } else if (typeof b.type === "string") {
        push(i, "prompt", `[${b.type.slice(0, 40)}]`);
      }
    });
    return events;
  }

  // assistant
  if (typeof content === "string") {
    if (content) push(0, "text", content);
    return events;
  }
  if (!Array.isArray(content)) return events;
  content.forEach((block, i) => {
    if (!block || typeof block !== "object") return;
    const b = block as Record<string, unknown>;
    if (b.type === "text") {
      if (typeof b.text === "string" && b.text) push(i, "text", b.text);
    } else if (b.type === "thinking" || b.type === "redacted_thinking") {
      push(i, "thinking", typeof b.thinking === "string" ? b.thinking : "");
    } else if (b.type === "tool_use" || b.type === "server_tool_use") {
      const name = typeof b.name === "string" ? b.name : "tool";
      const { summary, text } = formatToolInput(name, b.input);
      const extra: Partial<LiveEvent> = { toolName: name, summary };
      if (typeof b.id === "string") extra.toolUseId = b.id;
      push(i, "tool_use", text, extra);
    }
  });
  return events;
}

export function parseLineBuffer(buf: Buffer, agent: LiveAgentRef | null): LiveEvent[] {
  if (buf.length < 2 || isNoiseBuffer(buf)) return [];
  return parseTranscriptLine(buf.toString("utf8"), agent);
}

// ---------------------------------------------------------------------------
// File reading
// ---------------------------------------------------------------------------

export async function readAt(fh: FileHandle, position: number, length: number): Promise<Buffer> {
  const buf = Buffer.allocUnsafe(length);
  let got = 0;
  while (got < length) {
    const { bytesRead } = await fh.read(buf, got, length - got, position + got);
    if (bytesRead <= 0) break;
    got += bytesRead;
  }
  return got === length ? buf : buf.subarray(0, got);
}

function oversizeEvent(agent: LiveAgentRef | null, offset: number, bytes: number): LiveEvent {
  return {
    id: `${agent ? agent.id : "main"}:oversize-${offset}:0`,
    ts: 0,
    kind: "system",
    agent,
    text: `Skipped an oversized transcript line (more than ${bytes} bytes).`,
  };
}

interface ForwardResult {
  events: LiveEvent[];
  offset: number;
  more: boolean;
}

/**
 * Consume complete lines from `offset`, about `budget` bytes of them. A trailing partial
 * line is left alone. When not even one line fits the budget, that line alone is read to
 * its newline (noise is only scanned, lines over `maxLine` are skipped).
 */
async function readForward(
  fh: FileHandle,
  size: number,
  offset: number,
  agent: LiveAgentRef | null,
  budget: number,
  maxLine: number,
  parse: LineParser = (line) => parseLineBuffer(line, agent),
): Promise<ForwardResult> {
  const events: LiveEvent[] = [];
  if (offset >= size) return { events, offset, more: false };
  const first = await readAt(fh, offset, Math.min(Math.max(budget, 1), size - offset));
  if (first.length === 0) return { events, offset, more: false };
  const lastNl = first.lastIndexOf(NL);

  if (lastNl >= 0) {
    let start = 0;
    while (start <= lastNl) {
      const end = first.indexOf(NL, start);
      for (const ev of parse(first.subarray(start, end), offset + start)) events.push(ev);
      start = end + 1;
    }
    return { events, offset: offset + lastNl + 1, more: offset + first.length < size };
  }

  // No newline within the budget: one long line. If the file ends inside it, it may still be being written.
  let pos = offset + first.length;
  if (pos >= size) return { events, offset, more: false };
  const noise = isNoiseBuffer(first);
  let chunks: Buffer[] | null = noise ? null : [first];
  let lineBytes = first.length;
  while (pos < size) {
    const block = await readAt(fh, pos, Math.min(SCAN_BLOCK_BYTES, size - pos));
    if (block.length === 0) break;
    const nl = block.indexOf(NL);
    if (nl < 0) {
      pos += block.length;
      lineBytes += block.length;
      if (chunks) {
        if (lineBytes > maxLine) chunks = null;
        else chunks.push(block);
      }
      continue;
    }
    lineBytes += nl;
    const next = pos + nl + 1;
    if (chunks && lineBytes <= maxLine) {
      chunks.push(block.subarray(0, nl));
      for (const ev of parse(Buffer.concat(chunks), offset)) events.push(ev);
    } else if (!noise) {
      events.push(oversizeEvent(agent, offset, maxLine));
    }
    return { events, offset: next, more: next < size };
  }
  return { events, offset, more: false };
}

interface TailResult {
  /** Chronological (file order). */
  events: LiveEvent[];
  /** Byte offset just past the last complete line: where following starts. */
  endOffset: number;
  reachedStart: boolean;
  bytesRead: number;
}

/**
 * Collect the most recent events by reading backwards in blocks, whole lines only.
 * Stops at `maxEvents` events, `maxBytes` read, an event older than `minTs`, or the file start.
 */
async function readTail(
  fh: FileHandle,
  size: number,
  agent: LiveAgentRef | null,
  maxEvents: number,
  maxBytes: number,
  minTs: number,
  maxLine: number,
  parse: LineParser = (line) => parseLineBuffer(line, agent),
): Promise<TailResult> {
  const groups: LiveEvent[][] = []; // newest line first
  let count = 0;
  let pos = size;
  let endOffset = 0;
  let endFound = false;
  let carry: Buffer[] = []; // start of the line that continues into already-visited blocks
  let carryBytes = 0;
  let carryDropped = false;
  let bytesRead = 0;
  let stop = false;

  const take = (lineBuf: Buffer | null, lineOffset: number): void => {
    if (stop) return;
    const evs = lineBuf ? parse(lineBuf, lineOffset) : [oversizeEvent(agent, lineOffset, maxLine)];
    if (evs.length === 0) return;
    if (minTs > 0 && evs[0].ts > 0 && evs[0].ts < minTs) {
      stop = true;
      return;
    }
    groups.push(evs);
    count += evs.length;
    if (count >= maxEvents) stop = true;
  };
  const flushCarry = (head: Buffer, lineOffset: number): void => {
    // `head` + carry is one complete line (or, before the file's last newline is known, the unfinished tail).
    if (endFound) {
      if (carryDropped) {
        if (!isNoiseBuffer(head)) take(null, lineOffset);
      } else {
        take(carry.length ? Buffer.concat([head, ...carry]) : head, lineOffset);
      }
    }
    carry = [];
    carryBytes = 0;
    carryDropped = false;
  };

  while (pos > 0 && !stop) {
    if (bytesRead >= maxBytes) break;
    const n = Math.min(TAIL_BLOCK_BYTES, pos);
    const block = await readAt(fh, pos - n, n);
    if (block.length < n) break; // file changed underneath us
    pos -= n;
    bytesRead += n;

    const firstNl = block.indexOf(NL);
    if (firstNl < 0) {
      carryBytes += n;
      if (carryDropped || carryBytes > maxLine) {
        carry = [];
        carryDropped = true;
      } else {
        carry.unshift(block);
      }
      continue;
    }
    const lastNl = block.lastIndexOf(NL);
    flushCarry(block.subarray(lastNl + 1), pos + lastNl + 1);
    if (!endFound) {
      endFound = true;
      endOffset = pos + lastNl + 1;
    }
    let end = lastNl;
    while (end > firstNl && !stop) {
      const prev = block.lastIndexOf(NL, end - 1);
      take(block.subarray(prev + 1, end), pos + prev + 1);
      end = prev;
    }
    if (stop) return { events: flatten(groups), endOffset, reachedStart: false, bytesRead };
    carry = [block.subarray(0, firstNl)];
    carryBytes = firstNl;
  }

  // Budget ran out inside an unfinished last line longer than the budget. The follow must
  // start at the beginning of that line, or the line would be lost once its newline lands:
  // keep scanning back for the previous newline (no buffering, no parsing). Only a line
  // beyond the hard per-line cap is given up on, by following from the end.
  if (!endFound && pos > 0) {
    endOffset = size;
    let scan = pos;
    let lineStart = -1;
    while (size - scan <= maxLine) {
      if (scan === 0) {
        lineStart = 0;
        break;
      }
      const n = Math.min(TAIL_BLOCK_BYTES, scan);
      const block = await readAt(fh, scan - n, n);
      if (block.length < n) break; // file changed underneath us
      scan -= n;
      const nl = block.lastIndexOf(NL);
      if (nl >= 0) {
        lineStart = scan + nl + 1;
        break;
      }
    }
    if (lineStart >= 0 && size - lineStart <= maxLine) endOffset = lineStart;
  }
  let reachedStart = false;
  if (pos === 0 && !stop) {
    // What is left in carry is the file's first line.
    if (endFound && carryBytes > 0) {
      const head = carry.length ? carry.shift()! : Buffer.alloc(0);
      flushCarry(head, 0);
    }
    reachedStart = true;
  }
  return { events: flatten(groups), endOffset, reachedStart, bytesRead };
}

function flatten(groupsNewestFirst: LiveEvent[][]): LiveEvent[] {
  const out: LiveEvent[] = [];
  for (let i = groupsNewestFirst.length - 1; i >= 0; i--) {
    for (const ev of groupsNewestFirst[i]) out.push(ev);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Subagents
// ---------------------------------------------------------------------------

interface SubagentFile {
  id: string;
  path: string;
  metaPath: string;
  size: number;
  mtimeMs: number;
}

/**
 * `<projectDir>/<sessionId>/subagents/agent-<id>.jsonl` next to the main transcript.
 * Nested subagents (spawnDepth 2+) are stored flat in the same directory.
 * Returns null when the directory cannot be listed.
 */
async function listSubagents(transcriptPath: string): Promise<SubagentFile[] | null> {
  if (!transcriptPath.endsWith(".jsonl")) return null;
  const dir = join(transcriptPath.slice(0, -".jsonl".length), "subagents");
  let names: string[];
  try {
    // The session dir and its subagents dir must be real directories beside the transcript:
    // a symlink in either position could point the reader outside the projects root.
    const realParent = await realpath(dirname(transcriptPath));
    const expected = join(realParent, basename(transcriptPath, ".jsonl"), "subagents");
    if ((await realpath(dir)) !== expected) return null;
    names = await readdir(dir);
  } catch {
    return null;
  }
  const out: SubagentFile[] = [];
  for (const name of names) {
    if (!name.startsWith("agent-") || !name.endsWith(".jsonl")) continue;
    const id = name.slice("agent-".length, -".jsonl".length);
    if (!AGENT_ID_RE.test(id) || id === "__proto__") continue;
    const path = join(dir, name);
    try {
      // lstat: a symlinked agent file is skipped, never followed.
      const st = await lstat(path);
      if (!st.isFile()) continue;
      out.push({ id, path, metaPath: join(dir, `agent-${id}.meta.json`), size: st.size, mtimeMs: st.mtimeMs });
    } catch {}
  }
  out.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return out;
}

async function loadAgentRef(file: SubagentFile): Promise<LiveAgentRef> {
  const ref: LiveAgentRef = { id: file.id, label: `subagent ${shortId(file.id)}` };
  try {
    const fh = await open(file.metaPath, READ_NOFOLLOW);
    try {
      const st = await fh.stat();
      if (st.isFile() && st.size > 0 && st.size <= 256 * 1024) {
        const meta = JSON.parse((await readAt(fh, 0, st.size)).toString("utf8"));
        if (meta && typeof meta === "object") {
          if (typeof meta.description === "string" && meta.description.trim()) {
            ref.label = meta.description.trim().slice(0, 200);
          }
          if (typeof meta.agentType === "string" && meta.agentType) ref.agentType = meta.agentType.slice(0, 100);
        }
      }
    } finally {
      await fh.close();
    }
  } catch {}
  return ref;
}

// ---------------------------------------------------------------------------
// Chunk reader
// ---------------------------------------------------------------------------

/** Order by timestamp, stable. Lines without one inherit their neighbour's position within their file. */
function mergeByTime(streams: LiveEvent[][]): LiveEvent[] {
  const keyed: { ev: LiveEvent; key: number }[] = [];
  for (const stream of streams) {
    const start = keyed.length;
    let last = 0;
    for (const ev of stream) {
      if (ev.ts > 0) last = ev.ts;
      keyed.push({ ev, key: last });
    }
    let next = 0;
    for (let i = keyed.length - 1; i >= start; i--) {
      if (keyed[i].key > 0) next = keyed[i].key;
      else keyed[i].key = next;
    }
  }
  keyed.sort((a, b) => a.key - b.key);
  return keyed.map((k) => k.ev);
}

export async function openForRead(path: string): Promise<{ fh: FileHandle; size: number; mtimeMs: number } | null> {
  let fh: FileHandle;
  try {
    fh = await open(path, READ_NOFOLLOW);
  } catch {
    return null;
  }
  try {
    const st = await fh.stat();
    if (!st.isFile()) {
      await fh.close();
      return null;
    }
    return { fh, size: st.size, mtimeMs: st.mtimeMs };
  } catch {
    await fh.close().catch(() => {});
    return null;
  }
}

/**
 * Read the next slice of a session transcript and of its subagent transcripts.
 * `cursor === null` returns recent history (bounded); otherwise only what was appended
 * since the cursor. Never throws for missing or unreadable files.
 */
export async function readTranscriptChunk(
  transcriptPath: string,
  cursor: LiveCursor | null,
  opts?: ReadTranscriptOptions,
): Promise<LiveTranscriptChunk> {
  const o = { ...DEFAULTS, ...(opts ?? {}) };
  const unchanged: LiveCursor = cursor
    ? { m: cursor.m, s: { ...cursor.s }, since: cursor.since }
    : { m: 0, s: {}, since: 0 };
  try {
    return await readChunk(transcriptPath, cursor, o, unchanged);
  } catch {
    return { events: [], cursor: unchanged, more: false };
  }
}

async function readChunk(
  transcriptPath: string,
  cursor: LiveCursor | null,
  o: ReaderOptions,
  unchanged: LiveCursor,
): Promise<LiveTranscriptChunk> {
  const main = await openForRead(transcriptPath);
  if (!main) return { events: [], cursor: unchanged, more: false };

  const streams: LiveEvent[][] = [];
  let more = false;
  let historyTruncated: boolean | undefined;
  let m: number;
  let since: number;

  try {
    if (!cursor || cursor.m > main.size) {
      // Initial load, or the file shrank below our position (rotated / truncated): take the recent tail.
      const tail = await readTail(main.fh, main.size, null, o.initialEvents, o.initialBytes, 0, o.maxLineBytes, o.parseMain);
      streams.push(tail.events);
      m = tail.endOffset;
      if (cursor) {
        since = cursor.since;
      } else {
        historyTruncated = !tail.reachedStart;
        const oldest = tail.events.find((ev) => ev.ts > 0);
        since = oldest ? oldest.ts : tail.reachedStart ? 0 : Math.floor(main.mtimeMs);
      }
    } else {
      const fwd = await readForward(main.fh, main.size, cursor.m, null, o.chunkBytes, o.maxLineBytes, o.parseMain);
      streams.push(fwd.events);
      m = fwd.offset;
      more = fwd.more;
      since = cursor.since;
    }
  } finally {
    await main.fh.close().catch(() => {});
  }

  const s: Record<string, number> = {};
  const files = await listSubagents(transcriptPath);
  if (!files) {
    // Directory missing or unreadable: keep whatever positions we had.
    if (cursor) Object.assign(s, cursor.s);
  } else {
    const known = cursor?.s ?? {};
    if (o.forgetIdleMs !== undefined) since = Math.max(since, Date.now() - o.forgetIdleMs);
    // Newest first, so a shared tail budget goes to the most recently active agents.
    const byRecency = [...files].sort((a, b) => b.mtimeMs - a.mtimeMs);
    const perAgent = new Map<string, LiveEvent[]>();
    let tailBudget = o.subagentTotalBytes;

    for (const file of byRecency) {
      const prev = Object.hasOwn(known, file.id) ? known[file.id] : undefined;
      if (prev === undefined && file.mtimeMs < since) continue; // stale: not part of this window
      if (prev !== undefined && prev === file.size) {
        if (o.forgetIdleMs === undefined || file.mtimeMs >= since) s[file.id] = prev;
        continue;
      }
      const opened = await openForRead(file.path);
      if (!opened) {
        if (prev !== undefined) s[file.id] = prev;
        continue;
      }
      try {
        const ref = await loadAgentRef(file);
        const fresh = prev === undefined || prev > opened.size;
        if (!fresh) {
          const fwd = await readForward(opened.fh, opened.size, prev, ref, o.chunkBytes, o.maxLineBytes);
          perAgent.set(file.id, fwd.events);
          s[file.id] = fwd.offset;
          more = more || fwd.more;
        } else if (cursor && opened.size <= o.chunkBytes) {
          // Small file that appeared (or was rewritten) while following: take it from the top.
          const fwd = await readForward(opened.fh, opened.size, 0, ref, o.chunkBytes, o.maxLineBytes);
          const floor = o.forgetIdleMs === undefined ? 0 : since;
          perAgent.set(file.id, floor ? fwd.events.filter((ev) => ev.ts === 0 || ev.ts >= floor) : fwd.events);
          s[file.id] = fwd.offset;
          more = more || fwd.more;
        } else if (tailBudget <= 0) {
          // Budget for history spent: follow this one from its current end.
          // (A cut-off first line is dropped by the parser.)
          s[file.id] = opened.size;
        } else {
          const tail = await readTail(
            opened.fh,
            opened.size,
            ref,
            o.subagentTailEvents,
            Math.min(o.subagentTailBytes, tailBudget),
            prev === undefined ? since : 0,
            o.maxLineBytes,
          );
          tailBudget -= tail.bytesRead;
          perAgent.set(file.id, tail.events);
          s[file.id] = tail.endOffset;
        }
      } catch {
        if (prev !== undefined) s[file.id] = prev;
      } finally {
        await opened.fh.close().catch(() => {});
      }
    }
    for (const file of files) {
      const evs = perAgent.get(file.id);
      if (evs && evs.length) streams.push(evs);
    }
  }

  const chunk: LiveTranscriptChunk = { events: mergeByTime(streams), cursor: { m, s, since }, more };
  if (historyTruncated !== undefined) chunk.historyTruncated = historyTruncated;
  return chunk;
}

/** Byte offset just past the last complete line, looking back at most `maxBytes`; `size` when none is found. */
async function lastLineEnd(fh: FileHandle, size: number, maxBytes: number): Promise<number> {
  let pos = size;
  while (pos > 0 && size - pos < maxBytes) {
    const n = Math.min(TAIL_BLOCK_BYTES, pos);
    const block = await readAt(fh, pos - n, n);
    if (block.length < n) break;
    const nl = block.lastIndexOf(NL);
    if (nl >= 0) return pos - n + nl + 1;
    pos -= n;
  }
  return pos === 0 ? 0 : size;
}

/**
 * Cursor to follow a transcript from `mainOffset`: subagent files touched within `recentMs` are
 * followed from their current end, older ones only if they change later (see `forgetIdleMs`).
 */
export async function followCursorFrom(transcriptPath: string, mainOffset: number, recentMs: number): Promise<LiveCursor> {
  const since = Date.now() - recentMs;
  const s: Record<string, number> = {};
  for (const file of (await listSubagents(transcriptPath)) ?? []) {
    if (file.mtimeMs < since || Object.keys(s).length >= MAX_CURSOR_AGENTS) continue;
    const opened = await openForRead(file.path);
    if (!opened) continue;
    try {
      s[file.id] = await lastLineEnd(opened.fh, opened.size, DEFAULTS.maxLineBytes);
    } catch {
      s[file.id] = opened.size;
    } finally {
      await opened.fh.close().catch(() => {});
    }
  }
  return { m: mainOffset, s, since };
}

/**
 * Events of the main transcript's lines in [from, to), merged with subagent events of the same
 * period. Reads at most `maxBytes` of the main file (its newest part) and `maxAgentBytes` of
 * subagent files; `cut` says something was left out. `from` / `to` must be line starts.
 */
export async function readTranscriptRange(
  transcriptPath: string,
  from: number,
  to: number,
  opts: { maxBytes: number; maxAgentBytes: number; parseMain?: LineParser },
): Promise<{ events: LiveEvent[]; cut: boolean } | null> {
  const main = await openForRead(transcriptPath);
  if (!main) return null;
  const streams: LiveEvent[][] = [];
  let cut = false;
  let atEnd = false;
  try {
    if (from < 0 || to <= from || to > main.size) return null;
    let start = from;
    if (to - from > opts.maxBytes) {
      cut = true;
      start = to - opts.maxBytes;
    }
    const buf = await readAt(main.fh, start, to - start);
    // Lines appended after the range was issued belong to the follow, not to this read.
    atEnd = (await lastLineEnd(main.fh, main.size, DEFAULTS.maxLineBytes)) <= to;
    let pos = 0;
    // A cut range starts inside a line: skip to the next one.
    if (cut) pos = buf.indexOf(NL) + 1 || buf.length;
    const events: LiveEvent[] = [];
    const parse: LineParser = opts.parseMain ?? ((line) => parseLineBuffer(line, null));
    while (pos < buf.length) {
      const nl = buf.indexOf(NL, pos);
      if (nl < 0) break;
      for (const ev of parse(buf.subarray(pos, nl), start + pos)) events.push(ev);
      pos = nl + 1;
    }
    streams.push(events);
  } finally {
    await main.fh.close().catch(() => {});
  }

  const stamps = streams[0].filter((ev) => ev.ts > 0).map((ev) => ev.ts);
  if (stamps.length) {
    const first = Math.min(stamps[0], stamps[stamps.length - 1]);
    const last = atEnd ? Number.POSITIVE_INFINITY : Math.max(stamps[0], stamps[stamps.length - 1]);
    let budget = opts.maxAgentBytes;
    for (const file of (await listSubagents(transcriptPath)) ?? []) {
      if (file.mtimeMs < first) continue;
      const opened = await openForRead(file.path);
      if (!opened) continue;
      try {
        const ref = await loadAgentRef(file);
        // Started after this turn: one small read settles it.
        const head = await readForward(opened.fh, opened.size, 0, ref, Math.min(64 * 1024, opened.size), DEFAULTS.maxLineBytes);
        const begun = head.events.find((ev) => ev.ts > 0);
        if (begun && begun.ts > last) continue;
        if (budget <= 0) {
          cut = true;
          continue;
        }
        const allowed = budget;
        const tail = await readTail(opened.fh, opened.size, ref, Number.POSITIVE_INFINITY, allowed, first, DEFAULTS.maxLineBytes);
        budget -= tail.bytesRead;
        const inWindow = tail.events.filter((ev) => ev.ts >= first && ev.ts <= last);
        if (inWindow.length) streams.push(inWindow);
        if (!tail.reachedStart && tail.bytesRead >= allowed) cut = true;
      } catch {
        cut = true;
      } finally {
        await opened.fh.close().catch(() => {});
      }
    }
  }
  return { events: mergeByTime(streams), cut };
}
