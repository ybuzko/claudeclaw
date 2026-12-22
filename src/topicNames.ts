/**
 * Telegram forum topic names, learned from incoming messages.
 *
 * Bots cannot list a forum's topics, so the daemon records every name it sees
 * (topic created / edited service messages, and the `forum_topic_created`
 * snapshot Telegram attaches to ordinary topic messages) in a small JSON file
 * the web UI reads. The file is also meant to be pre-filled and corrected by
 * hand, so reading is tolerant and writing always re-reads the file from disk
 * first and patches the raw JSON in place (unknown fields survive).
 *
 * This module is inert unless called and has no runtime dependencies beyond
 * node:fs / node:path. It must not import the runner or telegram.ts.
 */
import { mkdir, readFile, rename, stat, unlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

export type TopicNameSource = "created" | "edited" | "reply" | "manual";

export interface TopicNameEntry {
  name: string;
  source: TopicNameSource;
  updatedAt?: string;
}

export interface TopicNamesChat {
  title?: string;
  topics: Record<string, TopicNameEntry>;
}

export interface TopicNamesData {
  version: 1;
  chats: Record<string, TopicNamesChat>;
}

/** One name to learn, as extracted from a Telegram message. */
export interface TopicNameEvent {
  chatId: string;
  topicId: string;
  name: string;
  source: TopicNameSource;
}

export interface TopicNameExtraction {
  events: TopicNameEvent[];
  /** Group / supergroup title, when the message carries one. */
  chatId?: string;
  chatTitle?: string;
}

export const TOPIC_NAME_MAX_LENGTH = 256;

const SOURCES: readonly TopicNameSource[] = ["created", "edited", "reply", "manual"];
const ID_RE = /^-?\d+$/;

// --- Path ---

let fileOverride: string | null = null;

/** Tests: redirect the store to a temp file. Pass null to restore the default. */
export function _setTopicNamesFileForTests(path: string | null): void {
  fileOverride = path;
  cache = null;
}

/** Resolved on every call so a test (or a chdir) can redirect it. */
export function topicNamesFilePath(override?: string): string {
  if (override) return override;
  if (fileOverride) return fileOverride;
  return join(process.cwd(), ".claude", "claudeclaw", "topic-names.json");
}

// --- Normalizing ---

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Trimmed, non-empty, capped at 256 chars; anything else is undefined. */
export function normalizeTopicName(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  return trimmed.length > TOPIC_NAME_MAX_LENGTH ? trimmed.slice(0, TOPIC_NAME_MAX_LENGTH).trimEnd() : trimmed;
}

function normalizeId(value: unknown): string | undefined {
  if (typeof value === "number") return Number.isSafeInteger(value) ? String(value) : undefined;
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return ID_RE.test(trimmed) ? trimmed : undefined;
}

function normalizeEntry(value: unknown): TopicNameEntry | undefined {
  if (typeof value === "string") {
    const name = normalizeTopicName(value);
    return name ? { name, source: "manual" } : undefined;
  }
  if (!isRecord(value)) return undefined;
  const name = normalizeTopicName(value.name);
  if (!name) return undefined;
  const source = SOURCES.includes(value.source as TopicNameSource) ? (value.source as TopicNameSource) : "manual";
  const entry: TopicNameEntry = { name, source };
  if (typeof value.updatedAt === "string" && value.updatedAt.trim()) entry.updatedAt = value.updatedAt;
  return entry;
}

export function emptyTopicNames(): TopicNamesData {
  return { version: 1, chats: {} };
}

/**
 * Tolerant normalizer for the parsed JSON (or anything else). Never throws.
 * Unusable chats / topics / names are dropped from the returned view; they are
 * still preserved in the file on rewrite (see `mutateStore`).
 */
export function parseTopicNames(raw: unknown): TopicNamesData {
  const data = emptyTopicNames();
  try {
    if (!isRecord(raw) || !isRecord(raw.chats)) return data;
    for (const [rawChatId, rawChat] of Object.entries(raw.chats)) {
      const chatId = normalizeId(rawChatId);
      if (!chatId || !isRecord(rawChat)) continue;
      const chat: TopicNamesChat = { topics: {} };
      const title = normalizeTopicName(rawChat.title);
      if (title) chat.title = title;
      if (isRecord(rawChat.topics)) {
        for (const [rawTopicId, rawEntry] of Object.entries(rawChat.topics)) {
          const topicId = normalizeId(rawTopicId);
          const entry = normalizeEntry(rawEntry);
          if (topicId && entry) chat.topics[topicId] = entry;
        }
      }
      data.chats[chatId] = chat;
    }
  } catch {
    return emptyTopicNames();
  }
  return data;
}

// --- Reading ---

let cache: { path: string; mtimeMs: number; size: number; data: TopicNamesData } | null = null;

/**
 * Read-only view of the store. Re-stats the file on every call and re-parses
 * only when mtime or size changed. Never throws, never creates the file or its
 * directory; a missing / empty / corrupt file is an empty store.
 * The returned object may be shared with later callers: treat it as read-only.
 */
export async function readTopicNames(override?: string): Promise<TopicNamesData> {
  const path = topicNamesFilePath(override);
  try {
    const info = await stat(path);
    if (cache && cache.path === path && cache.mtimeMs === info.mtimeMs && cache.size === info.size) {
      return cache.data;
    }
    const text = await readFile(path, "utf8");
    let data: TopicNamesData;
    try {
      data = parseTopicNames(text.trim() ? JSON.parse(text) : null);
    } catch {
      data = emptyTopicNames();
    }
    cache = { path, mtimeMs: info.mtimeMs, size: info.size, data };
    return data;
  } catch {
    return emptyTopicNames();
  }
}

export function lookupTopicName(
  data: TopicNamesData,
  chatId: string | number,
  topicId: string | number,
): string | undefined {
  return data?.chats?.[String(chatId)]?.topics?.[String(topicId)]?.name;
}

export function lookupChatTitle(data: TopicNamesData, chatId: string | number): string | undefined {
  return data?.chats?.[String(chatId)]?.title;
}

// --- Precedence (pure) ---

/**
 * Whether a name arriving from `incoming` may replace an entry whose name came
 * from `existing` (undefined = no name known yet).
 *
 *   edited  — the topic's current name: always wins.
 *   manual  — a human wrote it: wins like an edit when applied explicitly.
 *   created — the name at creation: yields to edited / manual.
 *   reply   — the ORIGINAL name echoed on later messages, possibly stale:
 *             only fills a gap or refreshes another reply-sourced name.
 */
export function topicNameSourceWins(incoming: TopicNameSource, existing: TopicNameSource | undefined): boolean {
  if (existing === undefined) return true;
  switch (incoming) {
    case "edited":
    case "manual":
      return true;
    case "created":
      return existing !== "edited" && existing !== "manual";
    case "reply":
      return existing === "reply";
    default:
      return false;
  }
}

/**
 * Apply one learned name to `data` following the precedence rules. Mutates
 * `data`; returns true only if the stored name changed. A name that is already
 * stored is a no-op (the source and `updatedAt` are left alone).
 */
export function applyTopicName(
  data: TopicNamesData,
  chatId: string | number,
  topicId: string | number,
  name: string,
  source: TopicNameSource,
  now: Date = new Date(),
): boolean {
  const chatKey = normalizeId(chatId);
  const topicKey = normalizeId(topicId);
  const clean = normalizeTopicName(name);
  if (!chatKey || !topicKey || !clean || !SOURCES.includes(source)) return false;

  const existing = data.chats[chatKey]?.topics[topicKey];
  if (existing) {
    if (existing.name === clean) return false;
    if (!topicNameSourceWins(source, existing.source)) return false;
  }
  const chat = (data.chats[chatKey] ??= { topics: {} });
  chat.topics[topicKey] = { name: clean, source, updatedAt: now.toISOString() };
  return true;
}

/** Apply a chat title. Mutates `data`; returns true only if the title changed. */
export function applyChatTitle(data: TopicNamesData, chatId: string | number, title: string): boolean {
  const chatKey = normalizeId(chatId);
  const clean = normalizeTopicName(title);
  if (!chatKey || !clean) return false;
  if (data.chats[chatKey]?.title === clean) return false;
  (data.chats[chatKey] ??= { topics: {} }).title = clean;
  return true;
}

// --- Writing ---

type RawPatch =
  | { kind: "topic"; chatId: string; topicId: string; entry: TopicNameEntry }
  | { kind: "title"; chatId: string; title: string };

/** Find the raw key that normalizes to `id` (a hand edit may have padded it). */
function rawKeyFor(container: Record<string, unknown>, id: string): string {
  if (id in container) return id;
  for (const key of Object.keys(container)) if (key.trim() === id) return key;
  return id;
}

/** Patch the raw parsed JSON in place so fields we don't know about survive. */
function patchRaw(raw: Record<string, unknown>, patches: RawPatch[]): void {
  raw.version = 1;
  if (!isRecord(raw.chats)) raw.chats = {};
  const chats = raw.chats as Record<string, unknown>;
  for (const patch of patches) {
    const chatKey = rawKeyFor(chats, patch.chatId);
    if (!isRecord(chats[chatKey])) chats[chatKey] = {};
    const chat = chats[chatKey] as Record<string, unknown>;
    if (patch.kind === "title") {
      chat.title = patch.title;
      continue;
    }
    if (!isRecord(chat.topics)) chat.topics = {};
    const topics = chat.topics as Record<string, unknown>;
    const topicKey = rawKeyFor(topics, patch.topicId);
    const previous = topics[topicKey];
    topics[topicKey] = { ...(isRecord(previous) ? previous : {}), ...patch.entry };
  }
}

let writeChain: Promise<unknown> = Promise.resolve();
let tmpCounter = 0;

/**
 * Serialized read-modify-write. Reads the file fresh from disk (never the
 * cache), lets `apply` mutate the normalized view and report the raw patches
 * it made, and writes atomically (tmp file in the same dir + rename) only when
 * something changed. Never rejects: failures are logged and reported as false.
 */
function mutateStore(apply: (data: TopicNamesData) => RawPatch[], override?: string): Promise<boolean> {
  const path = topicNamesFilePath(override);
  const task = writeChain.then(async () => {
    let raw: Record<string, unknown> = {};
    let text: string | null = null;
    try {
      text = await readFile(path, "utf8");
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code !== "ENOENT") throw err;
    }
    if (text !== null && text.trim()) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(text);
      } catch {
        // Most likely a hand edit with a typo. Overwriting would destroy the
        // human's entries, so leave the file alone until it parses again.
        throw new Error(`${path} is not valid JSON; not overwriting it (fix or delete the file)`);
      }
      if (isRecord(parsed)) raw = parsed;
    }

    const patches = apply(parseTopicNames(raw));
    if (patches.length === 0) return false;
    patchRaw(raw, patches);

    const dir = dirname(path);
    await mkdir(dir, { recursive: true });
    const tmp = join(dir, `.topic-names.${process.pid}.${Date.now()}.${tmpCounter++}.tmp`);
    try {
      await writeFile(tmp, JSON.stringify(raw, null, 2) + "\n", "utf8");
      await rename(tmp, path);
    } catch (err) {
      await unlink(tmp).catch(() => {});
      throw err;
    }
    return true;
  });
  const safe = task.catch((err) => {
    logWriteFailure(err);
    return false;
  });
  writeChain = safe;
  return safe;
}

let lastLoggedFailure = "";
function logWriteFailure(err: unknown): void {
  const message = err instanceof Error ? err.message : String(err);
  // Every group message retries the write; don't repeat the same line forever.
  if (message === lastLoggedFailure) return;
  lastLoggedFailure = message;
  console.error(`[topic-names] could not save: ${message}`);
}

function applyExtraction(data: TopicNamesData, extraction: TopicNameExtraction, now: Date): RawPatch[] {
  const patches: RawPatch[] = [];
  if (extraction.chatId !== undefined && extraction.chatTitle !== undefined) {
    const chatId = normalizeId(extraction.chatId);
    if (chatId && applyChatTitle(data, chatId, extraction.chatTitle)) {
      patches.push({ kind: "title", chatId, title: data.chats[chatId]!.title! });
    }
  }
  for (const event of extraction.events ?? []) {
    const chatId = normalizeId(event.chatId);
    const topicId = normalizeId(event.topicId);
    if (!chatId || !topicId) continue;
    if (applyTopicName(data, chatId, topicId, event.name, event.source, now)) {
      patches.push({ kind: "topic", chatId, topicId, entry: data.chats[chatId]!.topics[topicId]! });
    }
  }
  return patches;
}

/**
 * Learn everything one message taught us in a single read-modify-write.
 * Cheap on the hot path: a stat-cached read decides whether anything would
 * change before the write queue is touched. Never throws / rejects.
 */
export async function learnTopicNameEvents(extraction: TopicNameExtraction, override?: string): Promise<boolean> {
  try {
    if (!extraction || (extraction.events.length === 0 && extraction.chatTitle === undefined)) return false;
    const now = new Date();
    const current = await readTopicNames(override);
    if (applyExtraction(structuredClone(current), extraction, now).length === 0) return false;
    return await mutateStore((data) => applyExtraction(data, extraction, now), override);
  } catch (err) {
    logWriteFailure(err);
    return false;
  }
}

/** Read fresh from disk → apply precedence → atomic write, only if changed. */
export async function learnTopicName(
  chatId: string | number,
  topicId: string | number,
  name: string,
  source: TopicNameSource,
  override?: string,
): Promise<boolean> {
  return learnTopicNameEvents(
    { events: [{ chatId: String(chatId), topicId: String(topicId), name, source }] },
    override,
  );
}

export async function learnChatTitle(chatId: string | number, title: string, override?: string): Promise<boolean> {
  return learnTopicNameEvents({ events: [], chatId: String(chatId), chatTitle: title }, override);
}

// --- Telegram message → what to learn (pure, structurally typed) ---

export interface TopicNameMessageLike {
  chat?: { id?: number | string; type?: string; title?: string };
  message_thread_id?: number;
  is_topic_message?: boolean;
  forum_topic_created?: { name?: string } | null;
  forum_topic_edited?: { name?: string } | null;
  forum_topic_closed?: unknown;
  forum_topic_reopened?: unknown;
  general_forum_topic_hidden?: unknown;
  general_forum_topic_unhidden?: unknown;
  reply_to_message?: { forum_topic_created?: { name?: string } | null } | null;
}

const FORUM_SERVICE_FIELDS = [
  "forum_topic_created",
  "forum_topic_edited",
  "forum_topic_closed",
  "forum_topic_reopened",
  "general_forum_topic_hidden",
  "general_forum_topic_unhidden",
] as const;

/**
 * True for Telegram's forum bookkeeping messages ("topic created", "topic
 * renamed", "topic closed", …). They carry no user content and must never
 * start a run. Only the message's OWN fields count: every ordinary message
 * inside a topic has `reply_to_message.forum_topic_created`, and that is not a
 * service message.
 */
export function isForumServiceMessage(message: TopicNameMessageLike | null | undefined): boolean {
  if (!message || typeof message !== "object") return false;
  const record = message as Record<string, unknown>;
  return FORUM_SERVICE_FIELDS.some((field) => record[field] !== undefined && record[field] !== null);
}

/** What a single incoming message teaches us about topic names. Pure. */
export function extractTopicNameEvents(message: TopicNameMessageLike | null | undefined): TopicNameExtraction {
  const result: TopicNameExtraction = { events: [] };
  if (!message || typeof message !== "object") return result;
  const chat = message.chat;
  const chatId = normalizeId(chat?.id);
  if (!chatId || (chat?.type !== "group" && chat?.type !== "supergroup")) return result;

  const title = normalizeTopicName(chat?.title);
  if (title) {
    result.chatId = chatId;
    result.chatTitle = title;
  }

  const topicId = normalizeId(message.message_thread_id);
  if (!topicId) return result;

  const push = (rawName: unknown, source: TopicNameSource) => {
    const name = normalizeTopicName(rawName);
    if (name) result.events.push({ chatId, topicId, name, source });
  };

  if (isRecord(message.forum_topic_edited)) {
    // An icon-only edit has no name: nothing to learn.
    push(message.forum_topic_edited.name, "edited");
  } else if (isRecord(message.forum_topic_created)) {
    push(message.forum_topic_created.name, "created");
  } else if (!isForumServiceMessage(message) && isRecord(message.reply_to_message?.forum_topic_created)) {
    // Present only on messages inside a forum topic; in a non-forum group
    // `message_thread_id` is a reply thread and this field is absent. An
    // explicit is_topic_message=false is still treated as "not a topic".
    if (message.is_topic_message !== false) {
      push(message.reply_to_message!.forum_topic_created!.name, "reply");
    }
  }
  return result;
}
