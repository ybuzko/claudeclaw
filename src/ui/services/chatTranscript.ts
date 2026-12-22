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
import { isNoiseBuffer, openForRead, parseLineBuffer, readAt } from "./liveTranscript";
import type { LiveEvent } from "./liveTypes";

export type ChatRole = "user" | "bot" | "injected" | "system" | "activity";

/** What the agent did between two messages, folded. `from`..`to` is what loads the detail. */
export interface TurnActivity {
  /** Byte range of the transcript lines, both on line starts. */
  from: number;
  to: number;
  /** Tool calls of the main session. */
  steps: number;
  /** Some thinking text was recorded. */
  thought: boolean;
  /** Texts written along the way, before the final reply. */
  notes: number;
  /** Epoch ms: the prompt (or the first step, when the prompt is not known) and the reply (or last step). */
  startedAt: number;
  endedAt: number;
}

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
  /** Sent from the web page: the id the page gave it. */
  webId?: string;
  /** role "activity" only. */
  activity?: TurnActivity;
}

/** One item of a topic follow: a live event, or (kind "message") a conversation message. */
export interface TopicEvent extends LiveEvent {
  message?: TopicMessage;
  /** Assistant messages: the API message the text belongs to (its parts arrive as separate lines). */
  group?: string;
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
  webId?: string;
  /** Offset of the oldest line that contributed. */
  start: number;
}

/** What a line says about the agent's work (as opposed to the conversation). */
interface Work {
  steps: number;
  thought: boolean;
  ts: number;
  uuid: string;
}

/**
 * The conversation content of one transcript line, or null (noise, tools, thinking, sidechains,
 * garbage). Tool calls, tool results and recorded thinking are reported through `onWork`.
 */
function parseChatLine(
  buf: Buffer | null,
  start: number,
  sessionKind: string | undefined,
  onWork?: (work: Work) => void,
): Piece | null {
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
    if (toolResult) {
      onWork?.({ steps: 0, thought: false, ts, uuid });
      return null;
    }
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
    if (cleaned.webId) piece.webId = cleaned.webId;
    const all = [...(cleaned.attachments ?? []), ...(cleaned.role === "user" ? attachments : [])];
    if (all.length) piece.attachments = all;
    return piece;
  }

  const texts: string[] = [];
  let steps = 0;
  let thought = false;
  let first = 0;
  if (typeof content === "string") {
    if (content.trim()) texts.push(content);
  } else if (Array.isArray(content)) {
    content.forEach((block, i) => {
      if (!block || typeof block !== "object") return;
      const b = block as Record<string, unknown>;
      if (b.type === "tool_use" || b.type === "server_tool_use") steps++;
      else if (b.type === "thinking" && typeof b.thinking === "string" && b.thinking.trim()) thought = true;
      if (b.type !== "text" || typeof b.text !== "string" || !b.text.trim()) return;
      if (texts.length === 0) first = i;
      texts.push(b.text);
    });
  }
  if (steps || thought) onWork?.({ steps, thought, ts, uuid });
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
    if (piece.webId) msg.webId = piece.webId;
  }
  const capped = cap(text);
  msg.text = capped.text;
  if (capped.truncated) msg.truncated = true;
  return msg;
}

/**
 * Line parser for following a topic: conversation lines become `message` events, tool calls,
 * results, recorded thinking and API errors stay live events. Empty thinking says nothing here,
 * and a compaction is already announced by its summary line.
 */
export function topicLineParser(sessionKind: string | undefined): (line: Buffer, start: number) => TopicEvent[] {
  return (line, start) => {
    const out: TopicEvent[] = [];
    const piece = parseChatLine(line, start, sessionKind);
    const message = piece ? finishPiece(piece) : null;
    let placed = false;
    const place = () => {
      if (!piece || !message || placed) return;
      placed = true;
      const ev: TopicEvent = { id: `main:${message.id}`, ts: message.ts, kind: "message", agent: null, text: "", message };
      if (piece.group) ev.group = piece.group;
      out.push(ev);
    };
    for (const ev of parseLineBuffer(line, null)) {
      if (ev.agent) out.push(ev);
      else if (ev.kind === "prompt" || ev.kind === "text") place();
      else if (ev.kind === "thinking" ? ev.text.trim() : ev.kind !== "system" || ev.text.startsWith("API error")) out.push(ev);
    }
    place(); // e.g. a compaction summary, or a prompt that is only an attachment
    return out;
  };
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
  /**
   * Report what the agent did between messages as folded "activity" items. A text is the turn's
   * reply only when nothing follows it in that turn; other texts count as notes of the activity.
   */
  activity?: boolean;
  /** With `activity`: the reply of the turn `before` points into was already delivered. */
  midTurn?: boolean;
}

export type ChatPageResult =
  | {
      status: "ok";
      /** Oldest first. */
      messages: TopicMessage[];
      /** Offset to pass as `before` for the next older page; null at the start of the transcript. */
      older: number | null;
      /** `older` is inside a turn whose reply is on this page: pass `midTurn` along with it. */
      midTurn: boolean;
      /** Where the page's scan began: the end of the last complete line, when `before` was absent. */
      end: number;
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
    if (from < 0) return { status: "ok", messages: [], older: null, midTurn: false, end: 0 };
    const page = await collectMessages(fh, from, opts);
    return { status: "ok", messages: page.messages, older: page.older > 0 ? page.older : null, midTurn: page.midTurn, end: from };
  } finally {
    await fh.close().catch(() => {});
  }
}

interface CollectOptions {
  limit: number;
  budgetBytes?: number;
  maxLineBytes?: number;
  sessionKind?: string;
  activity?: boolean;
  midTurn?: boolean;
  /** Messages it rejects are passed over (they still count as scanned). */
  accept?: (msg: TopicMessage) => boolean;
}

/** The scan behind a page: messages ending before `from` (a line start), and where the scan got to. */
async function collectMessages(
  fh: FileHandle,
  from: number,
  opts: CollectOptions,
): Promise<{ messages: TopicMessage[]; older: number; midTurn: boolean }> {
  const limit = Math.max(1, opts.limit);
  const budget = Math.max(1, opts.budgetBytes ?? PAGE_SCAN_BYTES);
  const newestFirst: TopicMessage[] = [];
  let count = 0; // messages; activity items do not use up the page
  let pending: Piece | null = null;
  let act: (TurnActivity & { uuid: string }) | null = null;
  /** Something newer of the turn being walked (backwards) was seen: older texts of it are notes. */
  let replied = opts.midTurn === true;
  let newerTs = 0; // of the message after the activity being collected
  let lineEnd = from; // end of the line being looked at
  /** Start of the oldest line the page accounts for: the next page ends there. */
  let consumed = from;
  let full = false;

  const flush = (): void => {
    if (!pending) return;
    const msg = finishPiece(pending);
    consumed = pending.start;
    if (pending.ts > 0) newerTs = pending.ts;
    pending = null;
    if (msg && (!opts.accept || opts.accept(msg))) {
      newestFirst.push(msg);
      count++;
    }
  };
  const work = (w: Work, start: number, notes: number): void => {
    if (!act) {
      act = {
        from: start, to: lineEnd, steps: 0, thought: false, notes: 0,
        startedAt: w.ts, endedAt: replied && newerTs ? newerTs : w.ts, uuid: w.uuid,
      };
    }
    replied = true;
    act.from = start;
    act.steps += w.steps;
    act.thought ||= w.thought;
    act.notes += notes;
    if (w.ts > 0) act.startedAt = w.ts;
    act.uuid = w.uuid;
  };
  const flushWork = (promptTs: number): void => {
    if (!act) return;
    const { uuid, ...activity } = act;
    consumed = act.from;
    act = null;
    if (!activity.steps && !activity.thought && !activity.notes) return;
    if (promptTs > 0) activity.startedAt = promptTs;
    newestFirst.push({ id: `act:${uuid}`, role: "activity", text: "", ts: activity.startedAt, activity });
  };

  const scan = await scanBackward(
    fh,
    from,
    (line) => {
      let did: Work | null = null;
      const piece = parseChatLine(line.buf, line.start, opts.sessionKind, opts.activity ? (w) => { did = w; } : undefined);
      if (piece) {
        const sameReply = pending !== null && pending.role === "bot" && piece.role === "bot" && !!piece.group && piece.group === pending.group;
        if (pending && sameReply) {
          // An older line of the same assistant message: prepend.
          pending.texts = [...piece.texts, ...pending.texts];
          pending.id = piece.id;
          pending.start = piece.start;
          if (piece.ts > 0) pending.ts = piece.ts;
        } else if (opts.activity && piece.role === "bot" && replied) {
          flush();
          work(did ?? { steps: 0, thought: false, ts: piece.ts, uuid: piece.id.split(":")[0] }, line.start, 1);
          did = null;
        } else {
          flush();
          flushWork(piece.role === "bot" ? 0 : piece.ts);
          if (count >= limit) {
            full = true;
            return true; // `piece` is left for the next page
          }
          pending = piece;
          replied = piece.role === "bot";
        }
      }
      if (did) {
        // Work on a line of its own ends the reply; on the reply's own line it led up to it.
        if (!piece) flush();
        work(did, line.start, 0);
      } else if (!pending && !act) {
        consumed = line.start;
      }
      lineEnd = line.start;
      if (from - line.start >= budget) {
        flush();
        flushWork(0);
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
    flushWork(0);
    consumed = 0;
  }
  return { messages: newestFirst.reverse(), older: consumed, midTurn: opts.activity === true && replied && consumed > 0 && !full };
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
  /** Timestamps of the newest messages (people's and the bot's replies), oldest first; what an unread count is made of. */
  recent: number[];
  /** More messages may exist before `recent[0]`. */
  recentMore: boolean;
}

/** How many recent messages an unread count can tell apart. */
export const RECENT_MAX = 20;
/** Extra bytes a full tail scan spends on finding them, and only in transcripts touched lately. */
const RECENT_SCAN_BYTES = 1024 * 1024;
const RECENT_FILE_MS = 48 * 60 * 60_000;

interface TailItem {
  role: ChatRole;
  ts: number;
  text: string;
}

interface TailEntry extends CacheEntry<ChatTail> {
  /** Offset the scan started from (a line start): an appended file is only read from here on. */
  end: number;
  ino: number;
  items: TailItem[];
  itemsMore: boolean;
}

interface CacheEntry<T> {
  size: number;
  mtimeMs: number;
  variant: string;
  value: T;
}

const MAX_CACHE_ENTRIES = 2000;
const tailCache = new Map<string, TailEntry>();
const headCache = new Map<string, CacheEntry<string>>();

function cachePut<E>(cache: Map<string, E>, path: string, entry: E): void {
  cache.delete(path);
  cache.set(path, entry);
  // Map keeps insertion order: drop the least recently written entries.
  while (cache.size > MAX_CACHE_ENTRIES) cache.delete(cache.keys().next().value as string);
}

export function resetChatCaches(): void {
  tailCache.clear();
  headCache.clear();
}

async function fileStamp(path: string): Promise<{ size: number; mtimeMs: number; birthtimeMs: number; ino: number } | null> {
  try {
    // lstat: a symlink is not a transcript.
    const st = await lstat(path);
    return st.isFile() ? { size: st.size, mtimeMs: st.mtimeMs, birthtimeMs: st.birthtimeMs, ino: st.ino } : null;
  } catch {
    return null;
  }
}

/**
 * Last conversation message of a transcript (and the times of the last few), from a bounded
 * backwards scan. Cached per (path, size, mtime): an unchanged transcript costs one lstat, and
 * one that grew is only read from where the previous scan began. Null when the file is missing
 * or not a regular file.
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
  const usable = hit && hit.variant === variant && hit.ino === stamp.ino ? hit : undefined;
  if (usable && usable.size === stamp.size && usable.mtimeMs === stamp.mtimeMs) return usable.value;

  const show = (msg: TopicMessage): string => previewLine(msg.text || (msg.attachments ?? []).join(", "));
  const itemsOf = (msgs: TopicMessage[]): TailItem[] =>
    msgs.filter((m) => m.role !== "activity").map((m) => ({ role: m.role, ts: m.ts, text: show(m) }));
  const scanOpts = { sessionKind: opts.sessionKind, activity: true, accept: (msg: TopicMessage) => show(msg) !== "" };

  let items: TailItem[] = [];
  let itemsMore = false;
  let end = 0;
  let lastUser = "";
  const opened = await openForRead(path);
  if (!opened) return null;
  try {
    end = await alignToLineStart(opened.fh, opened.size);
    if (usable && usable.end > 0 && end >= usable.end && end - usable.end <= budget && (await alignToLineStart(opened.fh, usable.end)) === usable.end) {
      // Appended since the last scan: read just that.
      items = usable.items;
      itemsMore = usable.itemsMore;
      lastUser = usable.value.lastUser;
      if (end > usable.end) {
        const page = await collectMessages(opened.fh, end, { ...scanOpts, limit: RECENT_MAX, budgetBytes: end - usable.end });
        const added = itemsOf(page.messages);
        if (page.older > usable.end) {
          items = [];
          itemsMore = true;
        } else if (page.midTurn && items[items.length - 1]?.role === "bot") {
          // The turn went on: what looked like its reply was a remark along the way.
          items = items.slice(0, -1);
        }
        items = [...items, ...added];
      }
    } else if (end > 0) {
      // The newest message with something to show…
      const last = await collectMessages(opened.fh, end, { ...scanOpts, limit: 1, budgetBytes: budget });
      items = itemsOf(last.messages);
      itemsMore = last.older > 0;
      let left = budget - (end - last.older);
      if (items.length && last.older > 0 && Date.now() - stamp.mtimeMs < RECENT_FILE_MS) {
        // …the ones before it, where somebody may still have unread messages…
        const before = await collectMessages(opened.fh, last.older, {
          ...scanOpts, midTurn: last.midTurn, limit: RECENT_MAX - 1, budgetBytes: Math.min(RECENT_SCAN_BYTES, budget),
        });
        items = [...itemsOf(before.messages), ...items];
        itemsMore = before.older > 0;
        left = budget - (end - before.older);
      } else if (items.length && items[0].role !== "user" && last.older > 0 && left > 0) {
        // …or, with what is left of the budget, at least the newest one a person wrote.
        const user = await collectMessages(opened.fh, last.older, {
          limit: 1,
          budgetBytes: left,
          sessionKind: opts.sessionKind,
          accept: (m) => m.role === "user" && show(m) !== "",
        });
        if (user.messages[0]) lastUser = show(user.messages[0]);
      }
    }
  } catch {
    // unreadable mid-scan: keep whatever was found
  } finally {
    await opened.fh.close().catch(() => {});
  }
  if (items.length > RECENT_MAX) {
    items = items.slice(-RECENT_MAX);
    itemsMore = true;
  }
  const newest = items[items.length - 1];
  const user = items.findLast((i) => i.role === "user");
  const tail: ChatTail = {
    size: stamp.size,
    mtimeMs: stamp.mtimeMs,
    birthtimeMs: stamp.birthtimeMs,
    lastTs: newest?.ts ?? 0,
    preview: newest ? { role: newest.role, text: newest.text } : null,
    lastUser: user?.text ?? lastUser,
    recent: items.filter((i) => i.ts > 0 && (i.role === "user" || i.role === "bot")).map((i) => i.ts),
    recentMore: itemsMore,
  };
  cachePut(tailCache, path, { size: stamp.size, mtimeMs: stamp.mtimeMs, variant, value: tail, end, ino: stamp.ino, items, itemsMore });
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
