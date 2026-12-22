/**
 * Conversation reader for the "Chats" view: the human-visible messages of one session
 * transcript, newest first, in pages.
 *
 * Transcripts reach hundreds of MB and are mostly not conversation (tool calls, API request
 * blobs, attachments). Nothing here reads a whole file: every read walks backwards from the
 * end (or from a cursor) in fixed blocks, drops noise lines by their first bytes without
 * decoding them, and stops at a message count or a byte budget. Files are opened O_NOFOLLOW
 * and callers pass only paths obtained from `resolveTranscriptPath` / the project dir listing.
 */
import { lstat } from "node:fs/promises";
import type { FileHandle } from "node:fs/promises";
import { cleanAssistantText, cleanUserPrompt, previewLine, userContentToRaw } from "./chatClean";
import { isNoiseBuffer, openForRead, readAt } from "./liveTranscript";

export type ChatRole = "user" | "bot" | "injected" | "system";

export interface TopicMessage {
  /** Stable across pages: `<line uuid>:<block index>` of the message's first line. */
  id: string;
  role: ChatRole;
  text: string;
  /** Epoch ms from the transcript line; 0 if absent. */
  ts: number;
  sender?: string;
  label?: string;
  replyTo?: { who: string; text: string };
  attachments?: string[];
  /** Bot messages: the `[react:…]` emoji the reply carried. */
  reaction?: string;
  truncated?: boolean;
}

/** A single message's text is cut beyond this many characters. */
export const MAX_MESSAGE_CHARS = 20_000;
/** Default byte budget of one history page. */
export const PAGE_SCAN_BYTES = 12 * 1024 * 1024;
/** Default byte budget of the list's "last message" scan per transcript. */
export const TAIL_SCAN_BYTES = 3 * 1024 * 1024;
/** Default byte budget of the "first message" scan (legacy session list). */
export const HEAD_SCAN_BYTES = 512 * 1024;
/** A conversation line longer than this is skipped, not parsed. */
export const MAX_CHAT_LINE_BYTES = 32 * 1024 * 1024;

const BLOCK_BYTES = 256 * 1024;
const NL = 0x0a;
const CR = 0x0d;

/** Bytes pulled from disk by this module since the last reset. Tests use it to prove reads are bounded. */
export const chatReadStats = { bytesRead: 0 };

async function readBlock(fh: FileHandle, position: number, length: number): Promise<Buffer> {
  const buf = await readAt(fh, position, length);
  chatReadStats.bytesRead += buf.length;
  return buf;
}

// ---------------------------------------------------------------------------
// Backward line scanner
// ---------------------------------------------------------------------------

interface BackLine {
  /** Line bytes without the newline; null when the line was noise or over the size cap. */
  buf: Buffer | null;
  /** Byte offset of the line's first byte. */
  start: number;
}

/**
 * Largest line start that is <= `offset`: `offset` itself when it follows a newline (or is 0),
 * otherwise the start of the line `offset` points into. So a cursor that is not on a line
 * boundary, and a file whose last line is still being written, both lose the cut line rather
 * than yield half of it. Returns -1 if the file changed underneath us.
 */
async function alignToLineStart(fh: FileHandle, offset: number): Promise<number> {
  let pos = offset;
  while (pos > 0) {
    const n = Math.min(BLOCK_BYTES, pos);
    const block = await readBlock(fh, pos - n, n);
    if (block.length < n) return -1;
    const nl = block.lastIndexOf(NL);
    if (nl >= 0) return pos - n + nl + 1;
    pos -= n;
  }
  return 0;
}

/**
 * Deliver complete lines that end before `from` (a line start), last line first.
 * `onLine` returns true to stop. A line is always scanned back to its start, however long,
 * so the caller can only stop on a line boundary; lines that are noise or exceed
 * `maxLineBytes` are delivered with `buf: null` and are never assembled in memory.
 */
async function scanBackward(
  fh: FileHandle,
  from: number,
  onLine: (line: BackLine) => boolean,
  maxLineBytes: number,
): Promise<{ reachedStart: boolean; changed: boolean }> {
  if (from <= 0) return { reachedStart: true, changed: false };
  let pos = from - 1; // the newline that terminates the last line
  let carry: Buffer[] = []; // later parts of the line whose start is not found yet
  let carryBytes = 0;
  let dropped = false;

  const deliver = (head: Buffer, start: number): boolean => {
    let buf: Buffer | null = null;
    // The noise test needs the line's first bytes; a head cut short by a block edge borrows from the next part.
    const probe = head.length < 64 && carry.length ? Buffer.concat([head, carry[0].subarray(0, 64)]) : head;
    if (!dropped && head.length + carryBytes <= maxLineBytes && !isNoiseBuffer(probe)) buf = carry.length ? Buffer.concat([head, ...carry]) : head;
    carry = [];
    carryBytes = 0;
    dropped = false;
    return onLine({ buf, start });
  };

  while (pos > 0) {
    const n = Math.min(BLOCK_BYTES, pos);
    const block = await readBlock(fh, pos - n, n);
    if (block.length < n) return { reachedStart: false, changed: true };
    pos -= n;
    let end = n; // exclusive end, within the block, of the line being assembled
    while (end > 0) {
      const nl = block.lastIndexOf(NL, end - 1);
      if (nl < 0) break;
      if (deliver(block.subarray(nl + 1, end), pos + nl + 1)) return { reachedStart: false, changed: false };
      end = nl;
    }
    if (end > 0) {
      carryBytes += end;
      if (dropped || carryBytes > maxLineBytes) {
        carry = [];
        dropped = true;
      } else {
        carry.unshift(block.subarray(0, end));
      }
    }
  }
  // What is left is the file's first line.
  const head = carry.length ? carry.shift()! : Buffer.alloc(0);
  deliver(head, 0);
  return { reachedStart: true, changed: false };
}

// ---------------------------------------------------------------------------
// Line → message
// ---------------------------------------------------------------------------

interface Piece {
  role: ChatRole;
  /** Assistant lines: the API message id, shared by all lines of one assistant message. */
  group?: string;
  id: string;
  ts: number;
  /** Assistant: raw text blocks, oldest first. Others: the cleaned text. */
  texts: string[];
  sender?: string;
  label?: string;
  replyTo?: { who: string; text: string };
  attachments?: string[];
  /** Offset of the oldest line that contributed. */
  start: number;
}

/** The conversation content of one transcript line, or null (noise, tools, thinking, sidechains, garbage). */
function parseChatLine(buf: Buffer | null, start: number, sessionKind: string | undefined): Piece | null {
  if (!buf) return null;
  let line = buf;
  if (line.length > 0 && line[line.length - 1] === CR) line = line.subarray(0, line.length - 1);
  if (line.length < 2 || isNoiseBuffer(line)) return null;
  let o: Record<string, unknown>;
  try {
    const parsed = JSON.parse(line.toString("utf8"));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    o = parsed as Record<string, unknown>;
  } catch {
    return null;
  }
  if ((o.type !== "user" && o.type !== "assistant") || o.isSidechain === true) return null;
  const message = o.message;
  if (!message || typeof message !== "object") return null;
  const content = (message as Record<string, unknown>).content;
  const uuid = typeof o.uuid === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(o.uuid) ? o.uuid : `at${start}`;
  const parsedTs = typeof o.timestamp === "string" ? Date.parse(o.timestamp) : NaN;
  const ts = Number.isFinite(parsedTs) ? parsedTs : 0;

  if (o.type === "user") {
    const { raw, attachments, toolResult } = userContentToRaw(content);
    if (toolResult) return null;
    const cleaned = cleanUserPrompt(raw, {
      sessionKind,
      isCompactSummary: o.isCompactSummary === true,
      isMeta: o.isMeta === true,
    });
    if (cleaned.role === "hidden") return null;
    const piece: Piece = { role: cleaned.role, id: `${uuid}:0`, ts, texts: [cleaned.text], start };
    if (cleaned.sender) piece.sender = cleaned.sender;
    if (cleaned.label) piece.label = cleaned.label;
    if (cleaned.replyTo) piece.replyTo = cleaned.replyTo;
    const all = [...(cleaned.attachments ?? []), ...(cleaned.role === "user" ? attachments : [])];
    if (all.length) piece.attachments = all;
    return piece;
  }

  const texts: string[] = [];
  let first = 0;
  if (typeof content === "string") {
    if (content.trim()) texts.push(content);
  } else if (Array.isArray(content)) {
    content.forEach((block, i) => {
      if (!block || typeof block !== "object") return;
      const b = block as Record<string, unknown>;
      if (b.type !== "text" || typeof b.text !== "string" || !b.text.trim()) return;
      if (texts.length === 0) first = i;
      texts.push(b.text);
    });
  }
  if (texts.length === 0) return null;
  const apiId = (message as Record<string, unknown>).id;
  const piece: Piece = { role: "bot", id: `${uuid}:${first}`, ts, texts, start };
  if (typeof apiId === "string" && apiId) piece.group = apiId;
  return piece;
}

function cap(text: string): { text: string; truncated: boolean } {
  return text.length > MAX_MESSAGE_CHARS
    ? { text: text.slice(0, MAX_MESSAGE_CHARS), truncated: true }
    : { text, truncated: false };
}

/** Final shape of a piece; null when a bot message was nothing but directives. */
function finishPiece(piece: Piece): TopicMessage | null {
  const msg: TopicMessage = { id: piece.id, role: piece.role, text: "", ts: piece.ts };
  let text: string;
  if (piece.role === "bot") {
    const cleaned = cleanAssistantText(piece.texts.join("\n\n"));
    if (!cleaned.text && !cleaned.attachments?.length) return null;
    text = cleaned.text;
    if (cleaned.attachments) msg.attachments = cleaned.attachments;
    if (cleaned.reaction) msg.reaction = cleaned.reaction;
  } else {
    text = piece.texts[0] ?? "";
    if (piece.sender) msg.sender = piece.sender;
    if (piece.label) msg.label = piece.label;
    if (piece.replyTo) {
      const quoted = cap(piece.replyTo.text);
      msg.replyTo = { who: piece.replyTo.who, text: quoted.text };
    }
    if (piece.attachments) msg.attachments = piece.attachments;
  }
  const capped = cap(text);
  msg.text = capped.text;
  if (capped.truncated) msg.truncated = true;
  return msg;
}

// ---------------------------------------------------------------------------
// Pages
// ---------------------------------------------------------------------------

export interface ChatPageOptions {
  /** Byte offset: return messages whose lines end before it. Absent = from the end of the file. */
  before?: number;
  limit: number;
  /** Stop after scanning about this many bytes (always at a line boundary). */
  budgetBytes?: number;
  maxLineBytes?: number;
  sessionKind?: string;
}

export type ChatPageResult =
  | {
      status: "ok";
      /** Oldest first. */
      messages: TopicMessage[];
      /** Offset to pass as `before` for the next older page; null at the start of the transcript. */
      older: number | null;
    }
  | { status: "missing" }
  | { status: "bad-cursor" };

/**
 * One page of conversation, walking backwards from `before` (or the end).
 *
 * Text lines of one assistant API message are merged into one message; a page never ends
 * inside such a group while the scan budget allows, so message ids are the same whichever
 * page delivers them. When the budget runs out the page returns what it has (possibly
 * nothing) with `older` set to how far it got: each call consumes at least one line.
 */
export async function readChatPage(path: string, opts: ChatPageOptions): Promise<ChatPageResult> {
  const opened = await openForRead(path);
  if (!opened) return { status: "missing" };
  const { fh, size } = opened;
  try {
    const before = opts.before ?? size;
    if (!Number.isSafeInteger(before) || before < 0 || before > size) return { status: "bad-cursor" };
    const from = await alignToLineStart(fh, before);
    if (from < 0) return { status: "ok", messages: [], older: null };
    const page = await collectMessages(fh, from, opts);
    return { status: "ok", messages: page.messages, older: page.older > 0 ? page.older : null };
  } finally {
    await fh.close().catch(() => {});
  }
}

interface CollectOptions {
  limit: number;
  budgetBytes?: number;
  maxLineBytes?: number;
  sessionKind?: string;
  /** Messages it rejects are passed over (they still count as scanned). */
  accept?: (msg: TopicMessage) => boolean;
}

/** The scan behind a page: messages ending before `from` (a line start), and where the scan got to. */
async function collectMessages(
  fh: FileHandle,
  from: number,
  opts: CollectOptions,
): Promise<{ messages: TopicMessage[]; older: number }> {
  const limit = Math.max(1, opts.limit);
  const budget = Math.max(1, opts.budgetBytes ?? PAGE_SCAN_BYTES);
  const newestFirst: TopicMessage[] = [];
  let pending: Piece | null = null;
  /** Start of the oldest line the page accounts for: the next page ends there. */
  let consumed = from;
  let full = false;

  const flush = (): void => {
    if (!pending) return;
    const msg = finishPiece(pending);
    consumed = pending.start;
    pending = null;
    if (msg && (!opts.accept || opts.accept(msg))) newestFirst.push(msg);
  };

  const scan = await scanBackward(
    fh,
    from,
    (line) => {
      const piece = parseChatLine(line.buf, line.start, opts.sessionKind);
      if (piece) {
        if (pending && pending.role === "bot" && piece.role === "bot" && piece.group && piece.group === pending.group) {
          // An older line of the same assistant message: prepend.
          pending.texts = [...piece.texts, ...pending.texts];
          pending.id = piece.id;
          pending.start = piece.start;
          if (piece.ts > 0) pending.ts = piece.ts;
        } else {
          flush();
          if (newestFirst.length >= limit) {
            full = true;
            return true; // `piece` is left for the next page
          }
          pending = piece;
        }
      } else if (!pending) {
        consumed = line.start;
      }
      if (from - line.start >= budget) {
        flush();
        consumed = line.start;
        return true;
      }
      return false;
    },
    opts.maxLineBytes ?? MAX_CHAT_LINE_BYTES,
  );
  if ((scan.reachedStart && !full) || scan.changed) {
    // The start of the file — or a file truncated / rewritten while reading: what was
    // collected is still valid, and nothing older is.
    flush();
    consumed = 0;
  }
  return { messages: newestFirst.reverse(), older: consumed };
}

// ---------------------------------------------------------------------------
// Summaries (list previews)
// ---------------------------------------------------------------------------

export interface ChatPreview {
  role: ChatRole;
  text: string;
}

export interface ChatTail {
  size: number;
  mtimeMs: number;
  birthtimeMs: number;
  /** Timestamp of the last conversation message found within the scan bound; 0 if none. */
  lastTs: number;
  /** Last conversation message, single line; null if none within the bound. */
  preview: ChatPreview | null;
  /** Last message written by a person, single line; "" if none within the bound. */
  lastUser: string;
}

interface CacheEntry<T> {
  size: number;
  mtimeMs: number;
  variant: string;
  value: T;
}

const MAX_CACHE_ENTRIES = 2000;
const tailCache = new Map<string, CacheEntry<ChatTail>>();
const headCache = new Map<string, CacheEntry<string>>();

function cachePut<T>(cache: Map<string, CacheEntry<T>>, path: string, entry: CacheEntry<T>): void {
  cache.delete(path);
  cache.set(path, entry);
  // Map keeps insertion order: drop the least recently written entries.
  while (cache.size > MAX_CACHE_ENTRIES) cache.delete(cache.keys().next().value as string);
}

export function resetChatCaches(): void {
  tailCache.clear();
  headCache.clear();
}

async function fileStamp(path: string): Promise<{ size: number; mtimeMs: number; birthtimeMs: number } | null> {
  try {
    // lstat: a symlink is not a transcript.
    const st = await lstat(path);
    return st.isFile() ? { size: st.size, mtimeMs: st.mtimeMs, birthtimeMs: st.birthtimeMs } : null;
  } catch {
    return null;
  }
}

/**
 * Last conversation message of a transcript, from a bounded backwards scan. Cached per
 * (path, size, mtime): an unchanged transcript costs one lstat. Null when the file is
 * missing or not a regular file.
 */
export async function readChatTail(
  path: string,
  opts: { sessionKind?: string; scanBytes?: number } = {},
): Promise<ChatTail | null> {
  const stamp = await fileStamp(path);
  if (!stamp) return null;
  const budget = Math.max(1, opts.scanBytes ?? TAIL_SCAN_BYTES);
  const variant = `${opts.sessionKind ?? ""}|${budget}`;
  const hit = tailCache.get(path);
  if (hit && hit.size === stamp.size && hit.mtimeMs === stamp.mtimeMs && hit.variant === variant) return hit.value;

  const tail: ChatTail = { ...stamp, lastTs: 0, preview: null, lastUser: "" };
  const opened = await openForRead(path);
  if (!opened) return null;
  try {
    const from = await alignToLineStart(opened.fh, opened.size);
    const show = (msg: TopicMessage): string => previewLine(msg.text || (msg.attachments ?? []).join(", "));
    if (from > 0) {
      // The newest message with something to show…
      const last = await collectMessages(opened.fh, from, {
        limit: 1,
        budgetBytes: budget,
        sessionKind: opts.sessionKind,
        accept: (msg) => show(msg) !== "",
      });
      const msg = last.messages[0];
      if (msg) {
        tail.preview = { role: msg.role, text: show(msg) };
        tail.lastTs = msg.ts;
        if (msg.role === "user") tail.lastUser = tail.preview.text;
      }
      // …and, with what is left of the budget, the newest one a person wrote.
      const left = budget - (from - last.older);
      if (msg && msg.role !== "user" && last.older > 0 && left > 0) {
        const user = await collectMessages(opened.fh, last.older, {
          limit: 1,
          budgetBytes: left,
          sessionKind: opts.sessionKind,
          accept: (m) => m.role === "user" && show(m) !== "",
        });
        if (user.messages[0]) tail.lastUser = show(user.messages[0]);
      }
    }
  } catch {
    // unreadable mid-scan: keep whatever was found
  } finally {
    await opened.fh.close().catch(() => {});
  }
  cachePut(tailCache, path, { size: stamp.size, mtimeMs: stamp.mtimeMs, variant, value: tail });
  return tail;
}

/** First message written by a person, single line, from the first `scanBytes` of the file. Cached like the tail. */
export async function readChatFirstUser(
  path: string,
  opts: { sessionKind?: string; scanBytes?: number } = {},
): Promise<string> {
  const stamp = await fileStamp(path);
  if (!stamp) return "";
  const budget = Math.max(1, opts.scanBytes ?? HEAD_SCAN_BYTES);
  const variant = `${opts.sessionKind ?? ""}|${budget}`;
  const hit = headCache.get(path);
  // The head of an append-only file does not change: a found message stays valid while the file only grows.
  if (hit && hit.variant === variant && ((hit.value && stamp.size >= hit.size) || (hit.size === stamp.size && hit.mtimeMs === stamp.mtimeMs))) {
    return hit.value;
  }
  let found = "";
  const opened = await openForRead(path);
  if (!opened) return "";
  try {
    const block = await readBlock(opened.fh, 0, Math.min(budget, opened.size));
    let start = 0;
    while (start < block.length && !found) {
      const nl = block.indexOf(NL, start);
      if (nl < 0) break; // cut-off or unfinished line
      const piece = parseChatLine(block.subarray(start, nl), start, opts.sessionKind);
      if (piece && piece.role === "user") {
        const msg = finishPiece(piece);
        if (msg) found = previewLine(msg.text || (msg.attachments ?? []).join(", "));
      }
      start = nl + 1;
    }
  } catch {
    // keep ""
  } finally {
    await opened.fh.close().catch(() => {});
  }
  cachePut(headCache, path, { size: stamp.size, mtimeMs: stamp.mtimeMs, variant, value: found });
  return found;
}
