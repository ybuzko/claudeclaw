import { ensureProjectClaudeMd, run, runUserMessage, runFork, killActive, isThreadBusy, compactCurrentSession, compactCurrentThreadSession, isRateLimited, getRateLimitResetAt, getPermissionMode, setPermissionMode, type PermissionMode } from "../runner";
import { formatContextReport } from "../contextWindow";
import { MAX_USER_TEXT_CHARS, tooLongNotice, wrapUntrusted } from "../prompt-safety";
import { telegramRole } from "../allowlist";
import { extractErrorDetail } from "../messaging";
import { loadPendingResume } from "../pending-resume";
import { getSettings, loadSettings } from "../config";
import { transcribeAudioToText } from "../whisper";
import { resetSession, resetFallbackSession, peekSession } from "../sessions";
import { peekThreadSession, removeThreadSession } from "../sessionManager";
import { existsSync } from "node:fs";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { readFile } from "node:fs/promises";
import { findSessionJsonlPath } from "../sessionFiles";
import { resolveSkillPrompt, listSkills } from "../skills";
import { mkdir } from "node:fs/promises";
import { extname, join } from "node:path";
import { AsyncLocalStorage } from "node:async_hooks";
import { isWizardTrigger, hasActiveWizard, handleWizardInput } from "./plugin-wizard";
import { extractTopicNameEvents, isForumServiceMessage, learnTopicNameEvents } from "../topicNames";
import { cutText, escapeRichText, htmlToPlain, quoteText, richMessageText, splitTelegramHtml, tidyAroundDirectives, toRichChunks, type RichChunk } from "../telegramMarkdown";
import type { SendHooks, SendTarget } from "../ui/services/topicSend";
import { openTicket, type Ticket } from "../turnQueue";

// --- Markdown → Telegram HTML conversion (ported from nanobot) ---

function markdownToTelegramHtml(text: string): string {
  if (!text) return "";

  // 1. Extract and protect code blocks
  const codeBlocks: string[] = [];
  text = text.replace(/```[\w]*\n?([\s\S]*?)```/g, (_m, code) => {
    codeBlocks.push(code);
    return `\x00CB${codeBlocks.length - 1}\x00`;
  });

  // 2. Extract and protect inline code
  const inlineCodes: string[] = [];
  text = text.replace(/`([^`]+)`/g, (_m, code) => {
    inlineCodes.push(code);
    return `\x00IC${inlineCodes.length - 1}\x00`;
  });

  // 3. Strip markdown headers
  text = text.replace(/^#{1,6}\s+(.+)$/gm, "$1");

  // 4. Strip blockquotes
  text = text.replace(/^>\s*(.*)$/gm, "$1");

  // 5. Escape HTML special characters
  text = text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

  // 6. Links [text](url) — before bold/italic to handle nested cases
  text = text.replace(/\[([^\]]+)\]\(([^)]+)\)/g, '<a href="$2">$1</a>');

  // 7. Bold **text** or __text__
  text = text.replace(/\*\*(.+?)\*\*/g, "<b>$1</b>");
  text = text.replace(/__(.+?)__/g, "<b>$1</b>");

  // 8. Italic _text_ (avoid matching inside words like some_var_name)
  text = text.replace(/(?<![a-zA-Z0-9])_([^_]+)_(?![a-zA-Z0-9])/g, "<i>$1</i>");

  // 9. Strikethrough ~~text~~
  text = text.replace(/~~(.+?)~~/g, "<s>$1</s>");

  // 10. Bullet lists
  text = text.replace(/^[-*]\s+/gm, "• ");

  // 11. Restore inline code with HTML tags
  for (let i = 0; i < inlineCodes.length; i++) {
    const escaped = inlineCodes[i].replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
    text = text.replace(`\x00IC${i}\x00`, () => `<code>${escaped}</code>`);
  }

  // 12. Restore code blocks with HTML tags
  for (let i = 0; i < codeBlocks.length; i++) {
    const escaped = codeBlocks[i].replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
    text = text.replace(`\x00CB${i}\x00`, () => `<pre><code>${escaped}</code></pre>`);
  }

  return text;
}

// --- Telegram Bot API (raw fetch, zero deps) ---

const API_BASE = "https://api.telegram.org/bot";
const FILE_API_BASE = "https://api.telegram.org/file/bot";

interface TelegramUser {
  id: number;
  first_name: string;
  username?: string;
}

interface TelegramMessage {
  message_id: number;
  /** Set by the split-message coalescer: ids of the later parts merged into this one. */
  mergedMessageIds?: number[];
  /** Telegram album id: every item of a multi-photo send carries the same value. */
  media_group_id?: string;
  /** Set by the album coalescer: the album's other items, merged into this one. */
  albumMessages?: TelegramMessage[];
  /** Set by deliverWebMessage: written on the web page, not received from Telegram. */
  web?: { id: string; hooks: SendHooks; copies: { id: number; text: string }[] };
  /** The turn this message is waiting for, when it was accepted before the handler ran. */
  ticket?: Ticket;
  from?: TelegramUser;
  reply_to_message?: {
    message_id?: number;
    from?: TelegramUser;
    text?: string;
    caption?: string;
    rich_message?: TelegramRichMessage;
    /** Inside a forum topic, a message that replies to nothing still "replies" to the
     *  topic's creation service message; this carries the topic's ORIGINAL name. */
    forum_topic_created?: { name?: string; icon_color?: number; icon_custom_emoji_id?: string };
  };
  /** Quoting part of a rich message leaves `text` empty and fills `rich_texts` (Array of RichText). */
  quote?: { text?: string; rich_texts?: unknown[] };
  chat: { id: number; type: string; title?: string; is_forum?: boolean };
  message_thread_id?: number;
  /** True when the message was sent inside a forum topic. */
  is_topic_message?: boolean;
  // Forum service messages: bookkeeping, never user content (see interceptForumMessage).
  forum_topic_created?: { name: string; icon_color?: number; icon_custom_emoji_id?: string };
  forum_topic_edited?: { name?: string; icon_custom_emoji_id?: string };
  forum_topic_closed?: Record<string, never>;
  forum_topic_reopened?: Record<string, never>;
  general_forum_topic_hidden?: Record<string, never>;
  general_forum_topic_unhidden?: Record<string, never>;
  text?: string;
  caption?: string;
  /** Rich messages (the bot's own replies, when forwarded or replied to) carry this instead of text. */
  rich_message?: TelegramRichMessage;
  photo?: TelegramPhotoSize[];
  document?: TelegramDocument;
  voice?: TelegramVoice;
  audio?: TelegramAudio;
  video?: TelegramVideo;
  animation?: TelegramAnimation;
  sticker?: TelegramSticker;
  video_note?: TelegramVideoNote;
  entities?: Array<{
    type: "mention" | "bot_command" | string;
    offset: number;
    length: number;
  }>;
  caption_entities?: Array<{
    type: "mention" | "bot_command" | string;
    offset: number;
    length: number;
  }>;
}

interface TelegramRichMessage {
  blocks?: unknown[];
}

interface TelegramPhotoSize {
  file_id: string;
  width: number;
  height: number;
  file_size?: number;
}

interface TelegramDocument {
  file_id: string;
  file_name?: string;
  mime_type?: string;
  file_size?: number;
}

interface TelegramVideo {
  file_id: string;
  file_name?: string;
  mime_type?: string;
  duration?: number;
  width?: number;
  height?: number;
  file_size?: number;
}

// GIFs and silent looping videos. Telegram delivers these as mp4.
interface TelegramAnimation {
  file_id: string;
  file_name?: string;
  mime_type?: string;
  duration?: number;
  width?: number;
  height?: number;
  file_size?: number;
}

// Static stickers are .webp, animated are .tgs (lottie), video are .webm.
interface TelegramSticker {
  file_id: string;
  emoji?: string;
  is_animated?: boolean;
  is_video?: boolean;
  file_size?: number;
}

// Round video messages — always mp4, no filename/mime from Telegram.
interface TelegramVideoNote {
  file_id: string;
  duration?: number;
  length?: number;
  file_size?: number;
}

interface TelegramVoice {
  file_id: string;
  mime_type?: string;
  duration?: number;
  file_size?: number;
}

interface TelegramAudio {
  file_id: string;
  mime_type?: string;
  duration?: number;
  file_name?: string;
  file_size?: number;
}

interface TelegramChatMember {
  user: TelegramUser;
  status: "creator" | "administrator" | "member" | "restricted" | "left" | "kicked";
}

interface TelegramMyChatMemberUpdate {
  chat: { id: number; type: string; title?: string };
  from: TelegramUser;
  old_chat_member: TelegramChatMember;
  new_chat_member: TelegramChatMember;
}

interface TelegramCallbackQuery {
  id: string;
  from: TelegramUser;
  message?: TelegramMessage;
  data?: string;
}

interface TelegramUpdate {
  update_id: number;
  message?: TelegramMessage;
  edited_message?: TelegramMessage;
  channel_post?: TelegramMessage;
  edited_channel_post?: TelegramMessage;
  my_chat_member?: TelegramMyChatMemberUpdate;
  callback_query?: TelegramCallbackQuery;
}

interface TelegramMe {
  id: number;
  username?: string;
  can_read_all_group_messages?: boolean;
}

interface TelegramFile {
  file_path?: string;
}

let telegramDebug = false;

function debugLog(message: string): void {
  if (!telegramDebug) return;
  console.log(`[Telegram][debug] ${message}`);
}

function normalizeTelegramText(text: string): string {
  return text.replace(/[\u2010-\u2015\u2212]/g, "-");
}

function getMessageTextAndEntities(message: TelegramMessage): {
  text: string;
  entities: TelegramMessage["entities"];
} {
  if (message.text) {
    return {
      text: normalizeTelegramText(message.text),
      entities: message.entities,
    };
  }

  if (message.caption) {
    return {
      text: normalizeTelegramText(message.caption),
      entities: message.caption_entities,
    };
  }

  const rich = richMessageText(message.rich_message);
  if (rich) return { text: normalizeTelegramText(rich), entities: [] };

  return { text: "", entities: [] };
}

export function isImageDocument(document?: TelegramDocument): boolean {
  return Boolean(document?.mime_type?.startsWith("image/"));
}

export function isAudioDocument(document?: TelegramDocument): boolean {
  return Boolean(document?.mime_type?.startsWith("audio/"));
}

// Accept any file sent as a document. Images and audio are routed to their
// dedicated paths (image inspection / voice transcription); everything else —
// regardless of mime type, including a missing one — is handed to Claude as a
// file on disk to read and process.
export function isDocumentAttachment(document?: TelegramDocument): boolean {
  if (!document) return false;
  if (isImageDocument(document) || isAudioDocument(document)) return false;
  return true;
}

export type MediaKind = "video" | "animation" | "sticker" | "video_note";

export interface MediaAttachment {
  file_id: string;
  fileName: string;
  mimeType?: string;
  kind: MediaKind;
}

// Normalizes the first present gallery-media field (video/animation/sticker/
// video_note) into a common shape with a sensible fallback filename+extension.
// These arrive in dedicated Telegram fields, not `document`.
export function pickMediaAttachment(message: TelegramMessage): MediaAttachment | null {
  if (message.video) {
    const v = message.video;
    return {
      file_id: v.file_id,
      fileName: v.file_name ?? `video${extFromMime(v.mime_type, ".mp4")}`,
      mimeType: v.mime_type,
      kind: "video",
    };
  }
  if (message.animation) {
    const a = message.animation;
    return {
      file_id: a.file_id,
      fileName: a.file_name ?? `animation${extFromMime(a.mime_type, ".mp4")}`,
      mimeType: a.mime_type,
      kind: "animation",
    };
  }
  if (message.sticker) {
    const s = message.sticker;
    const ext = s.is_video ? ".webm" : s.is_animated ? ".tgs" : ".webp";
    return { file_id: s.file_id, fileName: `sticker${ext}`, kind: "sticker" };
  }
  if (message.video_note) {
    return { file_id: message.video_note.file_id, fileName: "video_note.mp4", kind: "video_note" };
  }
  return null;
}

function extFromMime(mimeType: string | undefined, fallback: string): string {
  switch (mimeType) {
    case "video/mp4":
      return ".mp4";
    case "video/webm":
      return ".webm";
    case "video/quicktime":
      return ".mov";
    default:
      return fallback;
  }
}

function pickLargestPhoto(photo: TelegramPhotoSize[]): TelegramPhotoSize {
  return [...photo].sort((a, b) => {
    const sizeA = a.file_size ?? a.width * a.height;
    const sizeB = b.file_size ?? b.width * b.height;
    return sizeB - sizeA;
  })[0];
}

function extensionFromMimeType(mimeType?: string): string {
  switch (mimeType) {
    case "image/jpeg":
      return ".jpg";
    case "image/png":
      return ".png";
    case "image/webp":
      return ".webp";
    case "image/gif":
      return ".gif";
    case "image/bmp":
      return ".bmp";
    default:
      return "";
  }
}

function extensionFromAudioMimeType(mimeType?: string): string {
  switch (mimeType) {
    case "audio/mpeg":
      return ".mp3";
    case "audio/mp4":
    case "audio/x-m4a":
      return ".m4a";
    case "audio/ogg":
      return ".ogg";
    case "audio/wav":
    case "audio/x-wav":
      return ".wav";
    case "audio/webm":
      return ".webm";
    default:
      return "";
  }
}

function extractTelegramCommand(text: string): string | null {
  const firstToken = text.trim().split(/\s+/, 1)[0];
  if (!firstToken.startsWith("/")) return null;
  return firstToken.split("@", 1)[0].toLowerCase();
}

// Reads the subscription usage quota from the same undocumented endpoint the
// Claude Code CLI itself uses, via the OAuth token already on disk. Read-only,
// against this account's own usage; no separate credential needed.
interface UsageQuota {
  fiveHourPercent: number | null;
  fiveHourResetsAt: string | null;
  weeklyPercent: number | null;
  weeklyResetsAt: string | null;
  weeklyModelPercent: number | null;
  weeklyModelLabel: string | null;
  weeklyModelResetsAt: string | null;
}

async function fetchUsageQuota(): Promise<UsageQuota | null> {
  try {
    const credsPath = join(homedir(), ".claude", ".credentials.json");
    const creds = JSON.parse(await readFile(credsPath, "utf-8"));
    const token = creds?.claudeAiOauth?.accessToken;
    if (!token) return null;
    const res = await fetch("https://api.anthropic.com/api/oauth/usage", {
      headers: {
        Authorization: `Bearer ${token}`,
        "anthropic-beta": "oauth-2025-04-20",
      },
    });
    if (!res.ok) return null;
    const data: any = await res.json();
    const limits: any[] = Array.isArray(data.limits) ? data.limits : [];
    const modelLimit = limits.find((l) => l.kind === "weekly_scoped");
    return {
      fiveHourPercent: data.five_hour?.utilization ?? null,
      fiveHourResetsAt: data.five_hour?.resets_at ?? null,
      weeklyPercent: data.seven_day?.utilization ?? null,
      weeklyResetsAt: data.seven_day?.resets_at ?? null,
      weeklyModelPercent: modelLimit?.percent ?? null,
      weeklyModelLabel: modelLimit?.scope?.model?.display_name ?? null,
      weeklyModelResetsAt: modelLimit?.resets_at ?? null,
    };
  } catch {
    return null;
  }
}

/** A Bot API call that failed. Status 0 means no answer arrived (network error or timeout). */
class TelegramApiError extends Error {
  constructor(
    readonly method: string,
    readonly status: number,
    readonly description: string,
    readonly retryAfter?: number,
    message = `Telegram API ${method}: ${status}${description ? ` — ${description}` : ""}`,
  ) {
    super(message);
  }

  /** Flood control, or Telegram unreachable: sending something else would not help. */
  get transient(): boolean {
    return this.status === 0 || this.status === 429 || this.status >= 500;
  }

  get notModified(): boolean {
    return /message is not modified/i.test(this.description);
  }

  /** The message to edit was deleted or can no longer be edited. */
  get editTargetGone(): boolean {
    return /message to edit not found|message can't be edited|MESSAGE_ID_INVALID/i.test(this.description);
  }

  /** Telegram refused the content; the same text may pass in a simpler format. */
  get contentRejected(): boolean {
    if (this.status === 404) return /method not found|^not found$/i.test(this.description);
    return this.status === 400 && !this.notModified && !this.editTargetGone &&
      !/chat not found|thread not found|TOPIC_|not enough rights|have no rights|CHAT_|PEER_ID|upgraded to a supergroup|BUTTON_|reply markup/i.test(this.description);
  }
}

async function callApi<T>(token: string, method: string, body?: Record<string, unknown>): Promise<T> {
  // Add 15s buffer on top of Telegram's own long-poll timeout (default 30s)
  const telegramTimeout = (body?.timeout as number | undefined) ?? 0;
  const httpTimeout = Math.max(30_000, (telegramTimeout + 15) * 1000);
  let res: Response;
  try {
    res = await fetch(`${API_BASE}${token}/${method}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(httpTimeout),
    });
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    throw new TelegramApiError(method, 0, reason, undefined, `Telegram API ${method}: ${reason}`);
  }
  if (!res.ok) {
    let description = "";
    let retryAfter: number | undefined;
    try {
      const err = (await res.json()) as { description?: string; parameters?: { retry_after?: number } };
      description = err.description ?? "";
      if (typeof err.parameters?.retry_after === "number") retryAfter = err.parameters.retry_after;
      if (res.status === 429 && retryAfter !== undefined && typeof body?.chat_id === "number") {
        noteChatCooldown(body.chat_id, retryAfter);
      }
    } catch {}
    throw new TelegramApiError(method, res.status, description, retryAfter,
      `Telegram API ${method}: ${res.status} ${res.statusText}${description ? ` — ${description}` : ""}`);
  }
  try {
    return (await res.json()) as T;
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    throw new TelegramApiError(method, 0, reason, undefined, `Telegram API ${method}: ${reason}`);
  }
}

// Per-chat flood-control cooldowns. Telegram answers 429 with retry_after when a chat's
// budget is spent (groups: ~20 outbound actions/min, shared by sends, edits and typing).
// Cosmetic calls (typing, stream-preview edits) skip a chat while it is cooling down so
// they stop burning the budget the final reply needs.
const chatCooldownUntil = new Map<number, number>();
function noteChatCooldown(chatId: number, retryAfterSec: number): void {
  const until = Date.now() + retryAfterSec * 1000;
  if (until > (chatCooldownUntil.get(chatId) ?? 0)) chatCooldownUntil.set(chatId, until);
  console.warn(`[Telegram] 429 flood control in chat ${chatId}: retry after ${retryAfterSec}s`);
}
function isChatCoolingDown(chatId: number): boolean {
  const until = chatCooldownUntil.get(chatId);
  if (!until) return false;
  if (Date.now() >= until) { chatCooldownUntil.delete(chatId); return false; }
  return true;
}

// Reaction set by the daemon the moment a message is accepted, before Claude starts.
// A [react:X] directive in the final reply replaces it (setMessageReaction overwrites).
const ACK_REACTION = "👀";
// Replaces the ack when a turn finishes without a [react:] directive / with an error.
const DONE_REACTION = "👍";
const ERROR_REACTION = "😢";

// Telegram's fixed set of emoji a bot may react with (ReactionTypeEmoji). Anything else
// returns 400 REACTION_INVALID. Compared with U+FE0F variation selectors stripped.
const ALLOWED_REACTIONS = new Set([
  "👍","👎","❤","🔥","🥰","👏","😁","🤔","🤯","😱","🤬","😢","🎉","🤩","🤮","💩","🙏","👌",
  "🕊","🤡","🥱","🥴","😍","🐳","❤‍🔥","🌚","🌭","💯","🤣","⚡","🍌","🏆","💔","🤨","😐","🍓",
  "🍾","💋","🖕","😈","😴","😭","🤓","👻","👨‍💻","👀","🎃","🙈","😇","😨","🤝","✍","🤗","🫡",
  "🎅","🎄","☃","💅","🤪","🗿","🆒","💘","🙉","🦄","😘","💊","🙊","😎","👾","🤷‍♂","🤷","🤷‍♀","😡",
]);
function normalizeReaction(emoji: string): string | null {
  const e = emoji.trim().replace(/\uFE0F/g, "");
  return ALLOWED_REACTIONS.has(e) ? e : null;
}

// Telegram's character limit for plain and HTML messages. Rich messages have their own (RICH_LIMITS).
const TELEGRAM_MAX_LEN = 4096;

// While a message sent from the web page is handled: what the bot says about it outside the
// agent's session (command answers, notices) also goes to the page. Null once the agent has the turn.
const webTurn = new AsyncLocalStorage<{ hooks: SendHooks | null }>();

async function sendMessage(token: string, chatId: number, text: string, threadId?: number): Promise<void> {
  webTurn.getStore()?.hooks?.onNotice(text);
  await postReply({ token, chatId, threadId }, text);
}

interface ReplyTarget {
  token: string;
  chatId: number;
  threadId?: number;
  /** Put the first message here instead of sending a new one (the streaming preview). */
  editMessageId?: number;
  /** Goes on the last message. */
  replyMarkup?: Record<string, unknown>;
}

/**
 * Posts agent text: rich Markdown, in as many messages as Telegram's limits need. A message whose
 * format Telegram refuses goes out as HTML instead. Returns the last message's rich Markdown, or
 * null when it did not go out that way. Throws when Telegram cannot be reached or refuses for any
 * other reason; what was not sent by then stays unsent.
 */
async function postReply(target: ReplyTarget, text: string): Promise<string | null> {
  const clean = text.replace(/\[react:[^\]\r\n]+\]/gi, "");
  if (!clean.trim()) return null;
  const { chatId, threadId, replyMarkup } = target;
  const where = `${chatId}${threadId ? `/${threadId}` : ""}`;
  let editMessageId = target.editMessageId;

  const post = async (content: Record<string, unknown>, isLast: boolean): Promise<void> => {
    const markup = isLast && replyMarkup ? { reply_markup: replyMarkup } : {};
    if (editMessageId !== undefined) {
      try {
        await callWhenAllowed(target.token, "editMessageText", { chat_id: chatId, message_id: editMessageId, ...content, ...markup });
        editMessageId = undefined;
        return;
      } catch (err) {
        if (err instanceof TelegramApiError && err.notModified) { editMessageId = undefined; return; }
        if (!(err instanceof TelegramApiError && err.editTargetGone)) throw err;
        editMessageId = undefined; // post it as a new message
      }
    }
    await callWhenAllowed(target.token, content.rich_message ? "sendRichMessage" : "sendMessage", {
      chat_id: chatId,
      ...content,
      ...markup,
      ...(threadId ? { message_thread_id: threadId } : {}),
    });
  };
  // Plain text is cut by code point; half the limit holds however Telegram counts characters like emoji.
  const PLAIN_MAX = TELEGRAM_MAX_LEN / 2;
  /** Rethrows everything but a refusal of the content, which it logs (never with the text). */
  const refused = (err: unknown, next: string): void => {
    if (!(err instanceof TelegramApiError && err.contentRejected)) throw err;
    console.warn(`[Telegram] ${err.method} refused in chat ${where}: ${err.description}; sending as ${next}`);
  };

  let chunks: RichChunk[] = [];
  try {
    chunks = toRichChunks(clean);
  } catch (err) {
    console.error(`[Telegram] could not convert a reply for chat ${where}: ${err instanceof Error ? err.message : err}; sending as HTML`);
  }
  if (chunks.length === 0) chunks = [{ markdown: "", source: clean }];

  let lastRich: string | null = null;
  for (const [i, chunk] of chunks.entries()) {
    const isLast = i === chunks.length - 1;
    if (chunk.markdown) {
      try {
        await post({ rich_message: { markdown: chunk.markdown } }, isLast);
        lastRich = chunk.markdown;
        continue;
      } catch (err) {
        refused(err, "HTML");
      }
    }
    lastRich = null;
    let pieces = splitTelegramHtml(markdownToTelegramHtml(normalizeTelegramText(chunk.source)), TELEGRAM_MAX_LEN);
    let html = true;
    if (pieces.length === 0) {
      // Nothing visible is left as HTML, e.g. an empty code block: show the source.
      html = false;
      pieces = cutText(chunk.source, PLAIN_MAX);
    }
    for (const [k, piece] of pieces.entries()) {
      const lastPiece = isLast && k === pieces.length - 1;
      if (html) {
        try {
          await post({ text: piece, parse_mode: "HTML" }, lastPiece);
          continue;
        } catch (err) {
          refused(err, "plain text");
        }
      }
      const plain = html ? cutText(htmlToPlain(piece), PLAIN_MAX) : [piece];
      for (const [n, part] of plain.entries()) await post({ text: part }, lastPiece && n === plain.length - 1);
    }
  }
  return lastRich;
}

/**
 * callApi for a finished reply. A call refused by flood control is repeated once, after the wait
 * Telegram asks for. So is an edit that got lost on the way; a lost send may have arrived, and
 * repeating it could post the reply twice.
 */
async function callWhenAllowed(token: string, method: string, body: Record<string, unknown>): Promise<void> {
  try {
    await callApi(token, method, body);
  } catch (err) {
    if (!(err instanceof TelegramApiError && err.transient)) throw err;
    const wait = err.status === 429 ? err.retryAfter : method === "editMessageText" ? 1 : undefined;
    if (wait === undefined) throw err;
    await Bun.sleep(wait * 1000);
    await callApi(token, method, body);
  }
}

/** Tells the chat about a failure, unless the failure is that Telegram is not taking messages. */
async function sendErrorNotice(token: string, chatId: number, err: unknown, text: string, threadId?: number): Promise<void> {
  if (err instanceof TelegramApiError && err.transient) {
    console.error(`[Telegram] not delivered in chat ${chatId}${threadId ? `/${threadId}` : ""}: ${err.message}`);
    return;
  }
  await sendMessage(token, chatId, text, threadId);
}

async function sendTyping(token: string, chatId: number, threadId?: number): Promise<void> {
  if (isChatCoolingDown(chatId)) return;
  await callApi(token, "sendChatAction", {
    chat_id: chatId,
    action: "typing",
    ...(threadId ? { message_thread_id: threadId } : {}),
  }).catch((err) => {
    console.warn(`[Telegram] typing failed in chat ${chatId}${threadId ? `/${threadId}` : ""}: ${err instanceof Error ? err.message : err}`);
  });
}

async function sendDocumentToChat(
  token: string,
  chatId: number,
  filePath: string,
  threadId?: number
): Promise<void> {
  const file = Bun.file(filePath);
  if (!(await file.exists())) {
    console.error(`[Telegram] sendDocument: file not found: ${filePath}`);
    return;
  }

  const fileName = filePath.split("/").pop() ?? "document";
  const formData = new FormData();
  formData.append("chat_id", String(chatId));
  formData.append("document", file, fileName);
  if (threadId) formData.append("message_thread_id", String(threadId));

  const res = await fetch(`${API_BASE}${token}/sendDocument`, {
    method: "POST",
    body: formData,
  });
  if (!res.ok) {
    const body = await res.text();
    throw new Error(`Telegram sendDocument failed: ${res.status} ${body}`);
  }
}

async function sendVideoToChat(
  token: string,
  chatId: number,
  filePath: string,
  threadId?: number
): Promise<void> {
  const file = Bun.file(filePath);
  if (!(await file.exists())) {
    console.error(`[Telegram] sendVideo: file not found: ${filePath}`);
    return;
  }

  const fileName = filePath.split("/").pop() ?? "video";
  const formData = new FormData();
  formData.append("chat_id", String(chatId));
  formData.append("video", file, fileName);
  if (threadId) formData.append("message_thread_id", String(threadId));

  const res = await fetch(`${API_BASE}${token}/sendVideo`, {
    method: "POST",
    body: formData,
  });
  if (!res.ok) {
    const body = await res.text();
    throw new Error(`Telegram sendVideo failed: ${res.status} ${body}`);
  }
}

// Chat IDs with verbose tool display enabled
const verboseChats = new Set<number>();

// Model overrides per chat ID
const chatModels = new Map<string, string>();
function modelKey(chatId: number, threadId?: number): string {
  return threadId ? `${chatId}:${threadId}` : String(chatId);
}

// Topics that queue incoming messages instead of rejecting them while a run is
// in flight. Opt-in: the default is to tell the user to wait, which keeps them
// from stacking up work they expected to land immediately.
const queueEnabledTopics = new Set<string>();

// The toggles above survive restarts, like /mode does in permission-mode.json:
// a topic pinned to a cheap model must not silently fall back to the default.
// Kept out of settings.json, which is hand-edited and fleet-managed.
const TELEGRAM_STATE_FILE = join(process.cwd(), ".claude", "claudeclaw", "telegram-state.json");

export interface TelegramState {
  verboseChats: number[];
  chatModels: Record<string, string>;
  queueEnabledTopics: string[];
}

/** Validate a parsed telegram-state.json, dropping anything malformed. */
export function parseTelegramState(raw: unknown): TelegramState {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const models = r.chatModels && typeof r.chatModels === "object" ? r.chatModels as Record<string, unknown> : {};
  return {
    verboseChats: Array.isArray(r.verboseChats) ? r.verboseChats.filter((v): v is number => Number.isSafeInteger(v)) : [],
    chatModels: Object.fromEntries(Object.entries(models).filter((e): e is [string, string] => typeof e[1] === "string" && e[1].length > 0)),
    queueEnabledTopics: Array.isArray(r.queueEnabledTopics) ? r.queueEnabledTopics.filter((v): v is string => typeof v === "string") : [],
  };
}

function loadTelegramState(): void {
  let state: TelegramState;
  try {
    state = parseTelegramState(JSON.parse(readFileSync(TELEGRAM_STATE_FILE, "utf8")));
  } catch {
    return; // first run, or unreadable: start from defaults
  }
  for (const id of state.verboseChats) verboseChats.add(id);
  for (const [key, model] of Object.entries(state.chatModels)) chatModels.set(key, model);
  for (const key of state.queueEnabledTopics) queueEnabledTopics.add(key);
}

function persistTelegramState(): void {
  const state: TelegramState = {
    verboseChats: [...verboseChats],
    chatModels: Object.fromEntries(chatModels),
    queueEnabledTopics: [...queueEnabledTopics],
  };
  try {
    mkdirSync(join(process.cwd(), ".claude", "claudeclaw"), { recursive: true });
    const tmp = `${TELEGRAM_STATE_FILE}.tmp`;
    writeFileSync(tmp, `${JSON.stringify(state, null, 2)}\n`);
    renameSync(tmp, TELEGRAM_STATE_FILE);
  } catch (err) {
    console.error("[Telegram] Failed to persist chat state:", err);
  }
}

loadTelegramState();
// Claude Code aliases: each resolves to the newest release of its family, so the
// /model* commands track new versions without a code change. Pinned IDs: /modelids.
const MODEL_HAIKU = "haiku";
const MODEL_SONNET = "sonnet";
const MODEL_OPUS = "opus";
const MODEL_PINNED_IDS = ["claude-opus-5-6", "claude-opus-5-5", "claude-sonnet-5-6", "claude-sonnet-5-5", "claude-haiku-5-5"];
const MODEL_FABLE = "fable";
const MODEL_FABLE_IDS = ["claude-fable-5-2", "claude-fable-5-1"];

// Streamed text that has nothing to show yet: whitespace, whole [react:X] directives, and at
// the end possibly the beginning of one.
const ONLY_REACTION_SO_FAR_RE = /^\s*(?:\[react:[^\]\r\n]+\]\s*)*(?:\[(?:r(?:e(?:a(?:c(?:t(?::[^\]\r\n]*)?)?)?)?)?)?)?$/i;

/**
 * Build a streaming callback using editMessageText.
 * On first chunk with something to show: send a placeholder message to get message_id.
 * On subsequent chunks (throttled): edit that message with accumulated plain text.
 * In verbose mode, tool call/result lines appear above the text response.
 */
export function makeStreamCallback(
  token: string,
  chatId: number,
  threadId: number | undefined,
  options: { intervalMs?: number; verbose?: boolean } = {}
): { onChunk: (text: string) => void; onToolEvent: (line: string) => void; waitForStreamMsg: () => Promise<number | null>; streamedText: () => string } {
  // Groups share a ~20 actions/min budget across sends, edits and typing; a 500ms edit
  // cadence blows through it and starves the typing indicator. DMs allow ~1/s.
  const { intervalMs = chatId < 0 ? 3000 : 1000, verbose = false } = options;
  let textAcc = "";
  const toolLines: string[] = [];
  let lastSentAt = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let streamMsgId: number | null = null;
  let initPromise: Promise<void> | null = null;
  let finalized = false;
  // Edits on their way to Telegram. One that lands after the final reply would overwrite it.
  const pendingEdits = new Set<Promise<unknown>>();

  const getDisplay = () => {
    const MAX_TOOL_LINES = 8;
    const MAX_TEXT_LINES = 15;
    let toolPart: string;
    if (toolLines.length > MAX_TOOL_LINES) {
      const shown = toolLines.slice(-MAX_TOOL_LINES);
      toolPart = `[...${toolLines.length - MAX_TOOL_LINES} earlier]\n` + shown.join("\n");
    } else {
      toolPart = toolLines.join("\n");
    }
    let textPart = textAcc;
    const textLines = textPart.split("\n");
    if (textLines.length > MAX_TEXT_LINES) {
      textPart = `[...]\n` + textLines.slice(-MAX_TEXT_LINES).join("\n");
    }
    return toolPart + (textPart ? (toolPart ? "\n\n" : "") + textPart : "");
  };

  const editStream = () => {
    if (!streamMsgId || finalized) return;
    let display: string;
    if (verbose) {
      display = getDisplay();
    } else {
      // Keep last N lines of text for streaming preview
      const lines = textAcc.split("\n");
      display = lines.length > 30 ? `[...]\n${lines.slice(-30).join("\n")}` : textAcc;
    }
    if (!display) return;
    if (isChatCoolingDown(chatId)) return;
    const edit: Promise<unknown> = callApi(token, "editMessageText", {
      chat_id: chatId,
      message_id: streamMsgId,
      text: display.slice(0, 4096),
    }).catch(() => {}).finally(() => pendingEdits.delete(edit));
    pendingEdits.add(edit);
  };

  const flush = async () => {
    if (finalized) return;
    const display = verbose ? getDisplay() : textAcc;
    if (!display) return;
    // The reply may turn out to be only a reaction, which must not post anything.
    if (!(verbose && toolLines.length) && ONLY_REACTION_SO_FAR_RE.test(textAcc)) return;
    lastSentAt = Date.now();

    if (!streamMsgId && !initPromise) {
      initPromise = (async () => {
        try {
          const res = await callApi<{ ok: boolean; result: { message_id: number } }>(
            token, "sendMessage", {
              chat_id: chatId,
              text: "⏳",
              ...(threadId ? { message_thread_id: threadId } : {}),
            }
          );
          if (res.ok) {
            streamMsgId = res.result.message_id;
            // Posting a message clears the typing indicator; restore it right away
            // instead of waiting up to 4s for the next keepalive tick.
            void sendTyping(token, chatId, threadId);
            editStream();
          }
        } catch {}
      })();
      await initPromise;
    } else {
      if (initPromise) await initPromise;
      editStream();
    }
  };

  const onChunk = (text: string) => {
    if (finalized) return;
    textAcc += text;
    const now = Date.now();
    if (now - lastSentAt >= intervalMs) {
      if (timer) { clearTimeout(timer); timer = null; }
      flush();
    } else if (!timer) {
      timer = setTimeout(() => { timer = null; flush(); }, intervalMs - (now - lastSentAt));
    }
  };

  const onToolEvent = (line: string) => {
    if (!verbose || finalized) return;
    toolLines.push(line);
    // Use same throttle logic as onChunk to avoid spamming the API
    const now = Date.now();
    if (now - lastSentAt >= intervalMs) {
      if (timer) { clearTimeout(timer); timer = null; }
      flush();
    } else if (!timer) {
      timer = setTimeout(() => { timer = null; flush(); }, intervalMs - (now - lastSentAt));
    }
  };

  /** Ends the preview: resolves with its message id once every edit already sent has settled. */
  const waitForStreamMsg = async (): Promise<number | null> => {
    finalized = true;
    if (timer) { clearTimeout(timer); timer = null; }
    if (initPromise) await initPromise;
    await Promise.all(pendingEdits);
    return streamMsgId;
  };

  return { onChunk, onToolEvent, waitForStreamMsg, streamedText: () => textAcc };
}

function extractReactionDirective(text: string): { cleanedText: string; reactionEmoji: string | null } {
  let reactionEmoji: string | null = null;
  const cleanedText = tidyAroundDirectives(text.replace(/\[react:([^\]\r\n]+)\]/gi, (_match, raw) => {
    const candidate = String(raw).trim();
    if (!reactionEmoji && candidate) reactionEmoji = candidate;
    return "";
  }));
  return { cleanedText, reactionEmoji };
}

function extractSendFileDirectives(text: string): {
  cleanedText: string;
  filePaths: string[];
} {
  const filePaths: string[] = [];
  const cleanedText = tidyAroundDirectives(text.replace(/\[send-file:([^\]\r\n]+)\]/gi, (_match, raw) => {
    const candidate = String(raw).trim();
    if (candidate) filePaths.push(candidate);
    return "";
  }));
  return { cleanedText, filePaths };
}

function extractSendVideoDirectives(text: string): {
  cleanedText: string;
  videoPaths: string[];
} {
  const videoPaths: string[] = [];
  const cleanedText = tidyAroundDirectives(text.replace(/\[send-video:([^\]\r\n]+)\]/gi, (_match, raw) => {
    const candidate = String(raw).trim();
    if (candidate) videoPaths.push(candidate);
    return "";
  }));
  return { cleanedText, videoPaths };
}

const VOICE_DIRECTIVE_RE = /\[voice:(\/[^\]\r\n]+)\]/gi;

function extractVoiceDirectives(text: string): { cleanedText: string; voicePaths: string[] } {
  const voicePaths: string[] = [];
  const cleanedText = tidyAroundDirectives(text.replace(VOICE_DIRECTIVE_RE, (_match, path) => {
    const p = String(path).trim();
    if (p && existsSync(p)) voicePaths.push(p);
    return "";
  }));
  return { cleanedText, voicePaths };
}

async function sendVoiceMessage(token: string, chatId: number, voicePath: string, threadId?: number): Promise<void> {
  const form = new FormData();
  form.append("chat_id", String(chatId));
  if (threadId) form.append("message_thread_id", String(threadId));

  const file = Bun.file(voicePath);
  form.append("voice", file, voicePath.split("/").pop() ?? "voice.ogg");

  const res = await fetch(`${API_BASE}${token}/sendVoice`, {
    method: "POST",
    body: form,
  });
  if (!res.ok) {
    const body = await res.text();
    throw new Error(`Telegram sendVoice: ${res.status} ${res.statusText} — ${body}`);
  }
}

async function sendReaction(token: string, chatId: number, messageId: number, emoji: string): Promise<void> {
  const valid = normalizeReaction(emoji);
  if (!valid) console.warn(`[Telegram] reaction ${emoji} not allowed by Telegram; using ${DONE_REACTION}`);
  emoji = valid ?? DONE_REACTION;
  await callApi(token, "setMessageReaction", {
    chat_id: chatId,
    message_id: messageId,
    reaction: [{ type: "emoji", emoji }],
  });
}

const STOPPED_NOTICE = "Stopped.";
const CANCELLED_NOTICE = "Cancelled, not processed.";

/** What a stopped turn leaves in the chat: the text streamed so far, without its directives, and "Stopped". */
function stoppedText(streamed: string): string {
  let text = extractReactionDirective(streamed).cleanedText;
  text = extractVoiceDirectives(text).cleanedText;
  text = extractSendFileDirectives(text).cleanedText;
  text = extractSendVideoDirectives(text).cleanedText;
  text = extractButtonsDirective(text).cleanedText.trim();
  if (!text) return STOPPED_NOTICE;
  // Cut off inside a code block: "Stopped" must not become part of the code.
  if ((text.match(/^\s*```/gm) ?? []).length % 2 === 1) text += "\n```";
  return `${text}\n\nStopped`;
}

async function clearReaction(token: string, chatId: number, messageId: number): Promise<void> {
  await callWhenAllowed(token, "setMessageReaction", { chat_id: chatId, message_id: messageId, reaction: [] });
}

/** Tells a message's writer that it was cancelled. */
async function replyCancelled(token: string, chatId: number, messageId: number, silent: boolean, threadId?: number): Promise<void> {
  await callWhenAllowed(token, "sendMessage", {
    chat_id: chatId,
    text: CANCELLED_NOTICE,
    reply_parameters: { message_id: messageId },
    ...(silent ? { disable_notification: true } : {}),
    ...(threadId ? { message_thread_id: threadId } : {}),
  });
}

// --- Inline buttons support ---

/**
 * Parse [buttons: Label A | Label B \n Label C | Label D] directives from Claude output.
 * Each line of the directive becomes a row; pipes split buttons within a row.
 * Returns button rows and the cleaned text with the directive removed.
 */
function extractButtonsDirective(text: string): { cleanedText: string; buttonRows: string[][] | null } {
  let buttonRows: string[][] | null = null;
  const cleanedText = tidyAroundDirectives(text.replace(/\[buttons:([^\]]+)\]/gi, (_match, raw) => {
    const rows = String(raw)
      .trim()
      .split(/\r?\n/)
      .map((row) => row.split("|").map((label) => label.trim()).filter(Boolean))
      .filter((row) => row.length > 0);
    if (rows.length > 0) buttonRows = rows;
    return "";
  }));
  return { cleanedText, buttonRows };
}

// Map short button IDs to labels for callback routing (in-memory, per-process).
// IDs are never recycled within a process lifetime — the counter is strictly monotonic.
// Entries carry a creation timestamp so we can evict stale ones; otherwise a long-running
// daemon would accumulate every button label ever generated and leak memory unbounded.
type ButtonEntry = {
  label: string;
  createdAt: number;
  /** Rich Markdown of the message the button is on. Telegram returns parsed blocks, not the source. */
  markdown?: string;
};
const buttonLabelMap = new Map<string, ButtonEntry>();
let _buttonCounter = 0;
const BUTTON_TTL_MS = 24 * 60 * 60 * 1000; // 24h is well past any reasonable user dwell
const BUTTON_MAX_ENTRIES = 5000; // hard cap as a safety net for flood scenarios

function pruneExpiredButtons(now: number = Date.now()): void {
  for (const [id, entry] of buttonLabelMap) {
    if (now - entry.createdAt > BUTTON_TTL_MS) {
      buttonLabelMap.delete(id);
    }
  }
  // Hard cap defense: if a flood fills the map within TTL, drop oldest insertions
  // (Map preserves insertion order) until back under the cap.
  if (buttonLabelMap.size > BUTTON_MAX_ENTRIES) {
    const overflow = buttonLabelMap.size - BUTTON_MAX_ENTRIES;
    let dropped = 0;
    for (const id of buttonLabelMap.keys()) {
      if (dropped >= overflow) break;
      buttonLabelMap.delete(id);
      dropped++;
    }
  }
}

function getButtonLabel(btnId: string): string | undefined {
  const entry = buttonLabelMap.get(btnId);
  if (!entry) return undefined;
  if (Date.now() - entry.createdAt > BUTTON_TTL_MS) {
    buttonLabelMap.delete(btnId);
    return undefined;
  }
  return entry.label;
}

function makeButtonId(label: string): string {
  // Per-button counter guarantees uniqueness within a process lifetime.
  const id = `b${_buttonCounter++}`;
  buttonLabelMap.set(id, { label, createdAt: Date.now() });
  // Opportunistic eviction every 100 buttons — cheap O(n) sweep without a separate timer.
  if (_buttonCounter % 100 === 0) pruneExpiredButtons();
  return `btn:${id}`;
}

async function sendMessageWithButtons(
  token: string,
  chatId: number,
  text: string,
  buttonRows: string[][],
  threadId?: number
): Promise<void> {
  const body = text.trim() || "\u200B"; // zero-width space when text is empty (buttons-only)
  const inline_keyboard = buttonRows.map((row) =>
    row.map((label) => ({ text: label, callback_data: makeButtonId(label) }))
  );
  const markdown = await postReply({ token, chatId, threadId, replyMarkup: { inline_keyboard } }, body);
  if (markdown === null) return;
  for (const { callback_data } of inline_keyboard.flat()) {
    const entry = buttonLabelMap.get(callback_data.slice("btn:".length));
    if (entry) entry.markdown = markdown;
  }
}

let botUsername: string | null = null;
let botId: number | null = null;

function groupTriggerReason(message: TelegramMessage): string | null {
  if (botId && message.reply_to_message?.from?.id === botId) return "reply_to_bot";

  // listenChats must be checked before the text guard so photo-only messages still trigger
  const { telegram } = getSettings();
  if (telegram.listenChats?.includes(message.chat.id)) return "listen_chat";

  const { text, entities } = getMessageTextAndEntities(message);
  if (!text) return null;
  const lowerText = text.toLowerCase();
  if (botUsername && lowerText.includes(`@${botUsername.toLowerCase()}`)) return "text_contains_mention";

  for (const entity of entities ?? []) {
    const value = text.slice(entity.offset, entity.offset + entity.length);
    if (entity.type === "mention" && botUsername && value.toLowerCase() === `@${botUsername.toLowerCase()}`) {
      return "mention_entity_matches_bot";
    }
    if (entity.type === "mention" && !botUsername) return "mention_entity_before_botname_loaded";
    if (entity.type === "bot_command") {
      if (!value.includes("@")) return "bare_bot_command";
      if (!botUsername) return "scoped_command_before_botname_loaded";
      if (botUsername && value.toLowerCase().endsWith(`@${botUsername.toLowerCase()}`)) return "scoped_command_matches_bot";
    }
  }

  return null;
}

async function downloadImageFromMessage(token: string, message: TelegramMessage): Promise<string | null> {
  const photo = message.photo && message.photo.length > 0 ? pickLargestPhoto(message.photo) : null;
  const imageDocument = isImageDocument(message.document) ? message.document : null;
  const fileId = photo?.file_id ?? imageDocument?.file_id;
  if (!fileId) return null;

  const fileMeta = await callApi<{ ok: boolean; result: TelegramFile }>(token, "getFile", { file_id: fileId });
  if (!fileMeta.ok || !fileMeta.result.file_path) return null;

  const remotePath = fileMeta.result.file_path;
  const downloadUrl = `${FILE_API_BASE}${token}/${remotePath}`;
  const response = await fetch(downloadUrl);
  if (!response.ok) throw new Error(`Telegram file download failed: ${response.status} ${response.statusText}`);

  const dir = join(process.cwd(), ".claude", "claudeclaw", "inbox", "telegram");
  await mkdir(dir, { recursive: true });

  const remoteExt = extname(remotePath);
  const docExt = extname(imageDocument?.file_name ?? "");
  const mimeExt = extensionFromMimeType(imageDocument?.mime_type);
  const ext = remoteExt || docExt || mimeExt || ".jpg";
  const filename = `${message.chat.id}-${message.message_id}-${Date.now()}${ext}`;
  const localPath = join(dir, filename);
  const bytes = new Uint8Array(await response.arrayBuffer());
  await Bun.write(localPath, bytes);
  return localPath;
}

async function downloadVoiceFromMessage(token: string, message: TelegramMessage): Promise<string | null> {
  const audioDocument = isAudioDocument(message.document) ? message.document : null;
  const audioLike = message.voice ?? message.audio ?? audioDocument;
  const fileId = audioLike?.file_id;
  if (!fileId) return null;

  const fileMeta = await callApi<{ ok: boolean; result: TelegramFile }>(token, "getFile", { file_id: fileId });
  if (!fileMeta.ok || !fileMeta.result.file_path) return null;

  const remotePath = fileMeta.result.file_path;
  const downloadUrl = `${FILE_API_BASE}${token}/${remotePath}`;
  debugLog(
    `Voice download: fileId=${fileId} remotePath=${remotePath} mime=${audioLike.mime_type ?? "unknown"} expectedSize=${audioLike.file_size ?? "unknown"}`
  );
  const response = await fetch(downloadUrl);
  if (!response.ok) throw new Error(`Telegram file download failed: ${response.status} ${response.statusText}`);

  const dir = join(process.cwd(), ".claude", "claudeclaw", "inbox", "telegram");
  await mkdir(dir, { recursive: true });

  const remoteExt = extname(remotePath);
  const docExt = extname(message.document?.file_name ?? "");
  const audioExt = extname(message.audio?.file_name ?? "");
  const mimeExt = extensionFromAudioMimeType(audioLike.mime_type);
  const ext = remoteExt || docExt || audioExt || mimeExt || ".ogg";
  const filename = `${message.chat.id}-${message.message_id}-${Date.now()}${ext}`;
  const localPath = join(dir, filename);
  const bytes = new Uint8Array(await response.arrayBuffer());
  await Bun.write(localPath, bytes);
  const header = Array.from(bytes.slice(0, 8))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join(" ");
  const oggMagic =
    bytes.length >= 4 &&
    bytes[0] === 0x4f &&
    bytes[1] === 0x67 &&
    bytes[2] === 0x67 &&
    bytes[3] === 0x53;
  debugLog(
    `Voice download: wrote ${bytes.length} bytes to ${localPath} ext=${ext} header=${header || "empty"} oggMagic=${oggMagic}`
  );
  return localPath;
}

async function downloadDocumentFromMessage(
  token: string,
  message: TelegramMessage
): Promise<{ localPath: string; originalName: string } | null> {
  const doc = message.document;
  if (!doc || !isDocumentAttachment(doc)) return null;

  const fileMeta = await callApi<{ ok: boolean; result: TelegramFile }>(
    token,
    "getFile",
    { file_id: doc.file_id }
  );
  if (!fileMeta.ok || !fileMeta.result.file_path) return null;

  const remotePath = fileMeta.result.file_path;
  const downloadUrl = `${FILE_API_BASE}${token}/${remotePath}`;
  const response = await fetch(downloadUrl);
  if (!response.ok) {
    throw new Error(`Telegram file download failed: ${response.status} ${response.statusText}`);
  }

  const dir = join(process.cwd(), ".claude", "claudeclaw", "inbox", "telegram");
  await mkdir(dir, { recursive: true });

  const originalName = doc.file_name ?? `document${extname(remotePath) || ""}`;
  const ext = extname(originalName) || extname(remotePath) || "";
  const filename = `${message.chat.id}-${message.message_id}-${Date.now()}${ext}`;
  const localPath = join(dir, filename);
  const bytes = new Uint8Array(await response.arrayBuffer());
  await Bun.write(localPath, bytes);
  return { localPath, originalName };
}

async function downloadMediaFromMessage(
  token: string,
  message: TelegramMessage
): Promise<{ localPath: string; originalName: string; kind: MediaKind } | null> {
  const media = pickMediaAttachment(message);
  if (!media) return null;

  const fileMeta = await callApi<{ ok: boolean; result: TelegramFile }>(
    token,
    "getFile",
    { file_id: media.file_id }
  );
  if (!fileMeta.ok || !fileMeta.result.file_path) return null;

  const remotePath = fileMeta.result.file_path;
  const downloadUrl = `${FILE_API_BASE}${token}/${remotePath}`;
  const response = await fetch(downloadUrl);
  if (!response.ok) {
    throw new Error(`Telegram file download failed: ${response.status} ${response.statusText}`);
  }

  const dir = join(process.cwd(), ".claude", "claudeclaw", "inbox", "telegram");
  await mkdir(dir, { recursive: true });

  const ext = extname(media.fileName) || extname(remotePath) || "";
  const filename = `${message.chat.id}-${message.message_id}-${Date.now()}${ext}`;
  const localPath = join(dir, filename);
  const bytes = new Uint8Array(await response.arrayBuffer());
  await Bun.write(localPath, bytes);
  return { localPath, originalName: media.fileName, kind: media.kind };
}

async function handleMyChatMember(update: TelegramMyChatMemberUpdate): Promise<void> {
  const config = getSettings().telegram;
  const chat = update.chat;
  if (!botUsername && update.new_chat_member.user.username) botUsername = update.new_chat_member.user.username;
  if (!botId) botId = update.new_chat_member.user.id;
  const oldStatus = update.old_chat_member.status;
  const newStatus = update.new_chat_member.status;
  const isGroup = chat.type === "group" || chat.type === "supergroup";
  const wasOut = oldStatus === "left" || oldStatus === "kicked";
  const isIn = newStatus === "member" || newStatus === "administrator";

  if (!isGroup || !wasOut || !isIn) return;

  const adderId = update.from.id;
  if (telegramRole(adderId, chat, config) !== "owner") {
    console.log(`[Telegram] Unauthorized add to ${chat.id} by ${adderId}; leaving.`);
    await callApi(config.token, "leaveChat", { chat_id: chat.id }).catch(() => {});
    return;
  }

  const chatName = chat.title ?? String(chat.id);
  console.log(`[Telegram] Added to ${chat.type}: ${chatName} (${chat.id}) by ${update.from.id}`);

  const addedBy = update.from.username ?? `${update.from.first_name} (${update.from.id})`;
  const eventPrompt =
    `[Telegram system event] I was added to a ${chat.type}.\n` +
    `Group title: ${wrapUntrusted("group-title", chatName)}\n` +
    `Group id: ${chat.id}\n` +
    `Added by: ${wrapUntrusted("adder-username", addedBy)}\n` +
    "Write a short first message for the group. It should confirm I was added and explain how to trigger me.";

  try {
    const result = await run("telegram", eventPrompt);
    if (result.exitCode !== 0) {
      await sendMessage(config.token, chat.id, "I was added to this group. Mention me with a command to start.");
      return;
    }
    await sendMessage(config.token, chat.id, result.stdout || "I was added to this group.");
  } catch (err) {
    console.error(`[Telegram] group-added event error: ${err instanceof Error ? err.message : err}`);
    await sendMessage(config.token, chat.id, "I was added to this group. Mention me with a command to start.");
  }
}

function getTelegramSessionKey(
  chatId: number,
  threadId: number | undefined,
  userId: number | undefined,
  isPrivate: boolean,
  dmIsolation: "shared" | "perUser",
): string | undefined {
  if (isPrivate) {
    if (dmIsolation === "perUser" && userId !== undefined) return `tg:dm:${userId}`;
    return undefined;
  }
  if (threadId !== undefined) return `tg:${chatId}:${threadId}`;
  return `tg:${chatId}`;
}

// --- Messages from the web page ---

/** First line of the bot's copy of a message the owner wrote on the web page. */
const WEB_MARKER = "🖥";
const WEB_MARKER_RE = /^🖥 (.{1,64}) · from the web(?: \(\d+\/\d+\))?\n/;
const BUSY_NOTICE = "Claude is busy in this topic — try again in a moment, or use /fork for a quick parallel task.";

/** Commands handleMessage answers by itself; everything else reaches the agent and minds the busy check. */
const CONTROL_COMMANDS = new Set([
  "/start", "/reset", "/compact", "/status", "/context", "/usage", "/kill", "/verbose", "/model", "/modelids",
  "/modelhaiku", "/modelsonnet", "/modelopus", "/modelfable", "/modelid", "/modeldefault",
  "/queue", "/queueon", "/queueoff", "/fork", "/mode",
]);

/** A control command, a wizard trigger or a skill, by its own name or by its name in the bot's menu. */
async function isKnownCommand(command: string): Promise<boolean> {
  if (CONTROL_COMMANDS.has(command) || isWizardTrigger(command)) return true;
  if (await resolveSkillPrompt(command)) return true;
  return (await listSkills()).some((s) => `/${skillMenuName(s.name)}` === command);
}

/**
 * A name as it may appear in a prompt line. Control characters, line separators, brackets and
 * colons go, so that no name can start a new line or look like the `(id:N)` of `senderLine`.
 */
function promptName(name: string): string {
  return name.replace(/(?!\u200d)[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Ps}\p{Pe}<>:：﹕︰∶ː]/gu, " ").replace(/\s+/g, " ").trim();
}

/** First line of a prompt. The id is Telegram's `from.id`; src/ui/services/chatClean.ts parses the line. */
function senderLine(from: TelegramUser | undefined): string {
  const id = from?.id ?? "unknown";
  return `[Telegram from ${promptName(from?.username ?? "") || id} (id:${id})]`;
}

// userId -> profile, for the name in prompts and in the marker. Learned from incoming messages, else asked once.
const knownUsers = new Map<number, TelegramUser>();

function displayName(user: TelegramUser | undefined): string | undefined {
  return user && (user.username ?? user.first_name);
}

async function lookUpUser(token: string, chatId: number, userId: number): Promise<TelegramUser> {
  const known = knownUsers.get(userId);
  if (known) return known;
  try {
    const res = await callApi<{ ok: boolean; result: { user?: TelegramUser } }>(token, "getChatMember", { chat_id: chatId, user_id: userId });
    if (res.ok && res.result.user?.id === userId) {
      knownUsers.set(userId, res.result.user);
      return res.result.user;
    }
  } catch (err) {
    debugLog(`getChatMember failed: ${err instanceof Error ? err.message : err}`);
  }
  return { id: userId, first_name: String(userId) };
}

/** Posts the owner's message in the topic, marked as theirs. Returns the posted parts. */
async function mirrorWebMessage(token: string, target: SendTarget, author: string, text: string): Promise<{ id: number; text: string }[]> {
  const room = TELEGRAM_MAX_LEN - 120; // for the marker line
  const parts: string[] = [];
  for (let rest = text; rest; ) {
    let cut = rest.length <= room ? rest.length : rest.lastIndexOf("\n", room);
    if (cut < room / 2 && rest.length > room) cut = room;
    // Never between the halves of a surrogate pair.
    if (cut < rest.length && /[\uD800-\uDBFF]/.test(rest[cut - 1])) cut--;
    parts.push(rest.slice(0, cut));
    rest = rest.slice(cut).replace(/^\n/, "");
  }
  const copies: { id: number; text: string }[] = [];
  for (const [i, part] of parts.entries()) {
    const count = parts.length > 1 ? ` (${i + 1}/${parts.length})` : "";
    // Plain text: whatever was typed shows up as typed.
    const copy = `${WEB_MARKER} ${author} · from the web${count}\n${part}`;
    const res = await callApi<{ ok: boolean; result: { message_id: number } }>(token, "sendMessage", {
      chat_id: target.chatId,
      text: copy,
      ...(target.threadId ? { message_thread_id: target.threadId } : {}),
    });
    copies.push({ id: res.result.message_id, text: copy });
  }
  return copies;
}

// sessionKey -> web messages being posted to Telegram; they claim the topic before the handler can.
const webClaims = new Map<string, number>();
// sessionKey -> the last posting, so messages reach Telegram and the agent in the order they were sent.
const webPosts = new Map<string, Promise<unknown>>();

/**
 * A message the owner wrote on the web page: post it in its topic, then handle it exactly like one
 * received there. The bot never receives its own posts, so the copy cannot start a second turn.
 * When Telegram refuses the copy, nothing runs: the topic would be missing half the conversation.
 */
export async function deliverWebMessage(target: SendTarget, text: string, id: string, hooks: SendHooks): Promise<void> {
  const config = getSettings().telegram;
  const ownerId = config.allowedUserIds[0];
  if (!config.token || ownerId === undefined) return hooks.onState("failed", "Telegram is not configured.");
  const { chatId, threadId } = target;
  const isPrivate = target.key.startsWith("tg:dm:");
  // A private chat's id is the user's id.
  const userId = isPrivate ? chatId : ownerId;
  if (telegramRole(userId, { id: chatId, type: isPrivate ? "private" : "supergroup" }, config) !== "owner") return hooks.onState("failed", "This person may not talk to the bot.");
  if (getTelegramSessionKey(chatId, threadId, userId, isPrivate, config.dmIsolation) !== target.key) {
    return hooks.onState("failed", "This chat no longer uses this session.");
  }

  const command = extractTelegramCommand(text);
  const wizard = (command && isWizardTrigger(command)) || hasActiveWizard({ iface: "telegram", scopeId: String(chatId) });
  const forAgent = !wizard && !(command && CONTROL_COMMANDS.has(command));
  let ticket: Ticket | undefined;
  if (forAgent) {
    // Same rule as in handleMessage, applied before anything is posted: a refused message leaves no trace.
    const busy = isTopicBusy(target.key) || (webClaims.get(target.key) ?? 0) > 0;
    if (busy && !queueEnabledTopics.has(modelKey(chatId, threadId))) return hooks.onState("busy", BUSY_NOTICE);
    webClaims.set(target.key, (webClaims.get(target.key) ?? 0) + 1);
    ticket = openTicket(
      { threadId: target.key },
      { person: true, source: "web", mine: true, sender: displayName(knownUsers.get(userId)), text, webId: id },
    );
    void ticket.whenCancelled.then(() => hooks.onState("cancelled"));
  }

  let message: TelegramMessage;
  const posting = (webPosts.get(target.key) ?? Promise.resolve()).then(async () => {
    const from = await lookUpUser(config.token, chatId, userId);
    if (ticket) ticket.origin.sender = displayName(from);
    const copies = await mirrorWebMessage(config.token, target, from.username ?? from.first_name, text);
    return { from, copies };
  });
  const settled = posting.then(() => {}, () => {});
  webPosts.set(target.key, settled);
  try {
    const { from, copies } = await posting;
    message = {
      message_id: copies[0].id,
      mergedMessageIds: copies.slice(1).map((c) => c.id),
      from,
      chat: { id: chatId, type: isPrivate ? "private" : "supergroup" },
      ...(threadId ? { message_thread_id: threadId } : {}),
      text,
      web: { id, hooks, copies },
      ticket,
    };
  } catch (err) {
    ticket?.close();
    console.error(`[Telegram] could not post a web message in ${target.key}: ${err instanceof Error ? err.message : err}`);
    return hooks.onState("failed", "Telegram did not accept the message, so it was not passed on.");
  } finally {
    if (webPosts.get(target.key) === settled) webPosts.delete(target.key);
    if (forAgent) {
      const n = (webClaims.get(target.key) ?? 1) - 1;
      if (n > 0) webClaims.set(target.key, n); else webClaims.delete(target.key);
    }
  }
  if (!forAgent) hooks.onState("working");
  // Runs synchronously up to the handler's own claim, so the topic is never seen as free in between.
  await webTurn.run({ hooks }, () => handleMessage(message));
}

// --- Waiting messages ---

/** What a person sees attached to a message, in the words of src/ui/services/chatClean.ts. */
function describeAttachments(message: TelegramMessage): string[] {
  const items = [message, ...(message.albumMessages ?? [])];
  const images = items.filter(isImageItem).length;
  const others = items.filter((m) => m !== message && !isImageItem(m)).length;
  const out: string[] = [];
  if (images) out.push(images === 1 ? "image" : `${images} images`);
  if (message.voice || message.audio || isAudioDocument(message.document)) out.push("voice message");
  if (isDocumentAttachment(message.document)) out.push(message.document!.file_name ? `document: ${message.document!.file_name}` : "document");
  const media = pickMediaAttachment(message);
  if (media) out.push(media.kind === "sticker" ? "sticker" : "video");
  if (others) out.push(`${others} other album item(s)`);
  return out;
}

/** A ticket for a message that is meant for the agent; undefined for commands, strangers and the like. */
function ticketFor(message: TelegramMessage): Ticket | undefined {
  const config = getSettings().telegram;
  const { chat, from } = message;
  const isPrivate = chat.type === "private";
  if (!isPrivate && !(chat.type === "group" || chat.type === "supergroup")) return undefined;
  if (!isPrivate && !groupTriggerReason(message)) return undefined;
  const role = telegramRole(from?.id, chat, config);
  if (!role) return undefined;
  const { text } = getMessageTextAndEntities(message);
  const attachments = describeAttachments(message);
  if (!text.trim() && attachments.length === 0) return undefined;
  const command = text ? extractTelegramCommand(text) : null;
  if (role === "owner") {
    if (command && (CONTROL_COMMANDS.has(command) || isWizardTrigger(command))) return undefined;
    if (hasActiveWizard({ iface: "telegram", scopeId: String(chat.id) })) return undefined;
  }
  return openTicket(
    { threadId: getTelegramSessionKey(chat.id, message.message_thread_id, from?.id, isPrivate, config.dmIsolation) },
    { person: true, source: "telegram", mine: isPageOwner(from?.id), sender: displayName(from), text: message.text ?? message.caption ?? text, typed: Boolean(message.text ?? message.caption), attachments },
  );
}

/** The web page writes as the first allowed user (see deliverWebMessage); only their words go back to it. */
function isPageOwner(userId: number | undefined): boolean {
  return userId !== undefined && userId === getSettings().telegram.allowedUserIds[0];
}

/** Shows in Telegram that a waiting message was cancelled. `acks`: the 👀 reactions already on their way. */
async function announceCancelled(message: TelegramMessage, acks: Promise<unknown>[]): Promise<void> {
  const { token } = getSettings().telegram;
  const chatId = message.chat.id;
  const attempt = async (what: string, call: Promise<void>): Promise<void> => {
    await call.catch((err) => console.error(`[Telegram] ${what} failed in chat ${chatId}: ${err instanceof Error ? err.message : err}`));
  };
  await Promise.all(acks);
  if (acks.length > 0) {
    for (const id of [message.message_id, ...(message.mergedMessageIds ?? [])]) {
      await attempt("removing the ack reaction", clearReaction(token, chatId, id));
    }
  }
  if (message.web) {
    for (const copy of message.web.copies) {
      await attempt("marking a cancelled web message", callWhenAllowed(token, "editMessageText", {
        chat_id: chatId, message_id: copy.id, text: `${copy.text}\n\n${CANCELLED_NOTICE}`,
      }));
    }
    return;
  }
  await attempt("reporting a cancelled message", replyCancelled(token, chatId, message.message_id, isPageOwner(message.from?.id), message.message_thread_id));
}

// --- Message handler ---

/** A run is in flight in this session, or a message was accepted for one. */
function isTopicBusy(sessionKey: string | undefined): boolean {
  return isThreadBusy(sessionKey) || (topicClaims.get(sessionKey as string) ?? 0) > 0;
}

// sessionKey -> messages accepted for a run that the runner hasn't counted yet.
const topicClaims = new Map<string, number>();

// --- Split-message coalescing ---
// Telegram clients split pastes over 4096 chars into consecutive messages that arrive
// within about a second. A long plain-text message waits briefly for continuation parts
// from the same sender in the same topic; the parts become one prompt. Short messages
// are dispatched immediately, so normal chat pays no latency.
const SPLIT_MIN_LEN = 3000;
const SPLIT_WAIT_MS = 2000;
interface PendingSplit { first: TelegramMessage; parts: string[]; ids: number[]; ticket?: Ticket; timer: ReturnType<typeof setTimeout> }
const pendingSplits = new Map<string, PendingSplit>();

function splitKey(m: TelegramMessage): string {
  return `${m.chat.id}:${m.message_thread_id ?? 0}:${m.from?.id ?? 0}`;
}

function isPlainText(m: TelegramMessage): boolean {
  if (!m.text || m.text.startsWith("/")) return false;
  return !(m.photo || m.document || m.voice || m.audio || m.video || m.animation || m.sticker || m.video_note);
}

function runHandler(m: TelegramMessage): void {
  handleMessage(m).catch((err) => {
    console.error(`[Telegram] Unhandled: ${err}`);
  });
}

function flushSplit(key: string): void {
  const p = pendingSplits.get(key);
  if (!p) return;
  pendingSplits.delete(key);
  clearTimeout(p.timer);
  if (p.ids.length > 0) {
    console.log(`[Telegram] merged ${p.ids.length + 1} split parts (${p.parts.join("").length} chars)`);
  }
  runHandler({ ...p.first, text: p.parts.join("\n"), mergedMessageIds: p.ids, ticket: p.ticket });
}

// --- Album coalescing ---
// An album (several photos sent together) arrives as one message per item sharing a
// media_group_id, within about a second. Buffer until the group goes quiet, then run
// a single turn with every image. The caption-bearing item is the base message, so
// its text and entities (mentions, commands) drive the turn.
const ALBUM_WAIT_MS = 1500;
const pendingAlbums = new Map<string, { items: TelegramMessage[]; ticket?: Ticket; timer: ReturnType<typeof setTimeout> }>();

function flushAlbum(key: string): void {
  const a = pendingAlbums.get(key);
  if (!a) return;
  pendingAlbums.delete(key);
  clearTimeout(a.timer);
  console.log(`[Telegram] merged album of ${a.items.length} items`);
  runHandler({ ...mergeAlbum(a.items), ticket: a.ticket });
}

function mergeAlbum(received: TelegramMessage[]): TelegramMessage {
  const items = [...received].sort((x, y) => x.message_id - y.message_id);
  const base = items.find((i) => (i.caption ?? i.text ?? "").trim()) ?? items[0];
  const rest = items.filter((i) => i !== base);
  return { ...base, albumMessages: rest, mergedMessageIds: rest.map((i) => i.message_id) };
}

/**
 * First stop for every incoming message, before coalescing and before
 * handleMessage: record any forum topic name / group title the message carries
 * (fire-and-forget; a failure there never affects message handling), and report
 * whether the message is a forum service message ("topic created", "topic
 * renamed", "topic closed", ...). Those carry no user content, so the caller
 * drops them: they must not start a run, flush a pending split, or join an album.
 * An ordinary topic message is NOT a service message even though its
 * reply_to_message contains forum_topic_created.
 */
export function interceptForumMessage(m: TelegramMessage): boolean {
  try {
    const learned = extractTopicNameEvents(m);
    if (learned.events.length > 0 || learned.chatTitle !== undefined) {
      void learnTopicNameEvents(learned).catch(() => {});
    }
  } catch (err) {
    console.error(`[Telegram] topic-name learning failed: ${err instanceof Error ? err.message : err}`);
  }
  return isForumServiceMessage(m);
}

function dispatchIncoming(m: TelegramMessage): void {
  if (interceptForumMessage(m)) {
    debugLog(`Skip forum service message chat=${m.chat.id} thread=${m.message_thread_id ?? "none"}`);
    return;
  }
  if (m.media_group_id) {
    const akey = `${splitKey(m)}:${m.media_group_id}`;
    const album = pendingAlbums.get(akey);
    if (album) {
      album.items.push(m);
      const merged = mergeAlbum(album.items);
      if (album.ticket) Object.assign(album.ticket.origin, { text: merged.caption ?? merged.text ?? "", typed: Boolean(merged.caption ?? merged.text), attachments: describeAttachments(merged) });
      else album.ticket = ticketFor(merged); // e.g. only the captioned item mentions the bot
      clearTimeout(album.timer);
      album.timer = setTimeout(() => flushAlbum(akey), ALBUM_WAIT_MS);
    } else {
      pendingAlbums.set(akey, { items: [m], ticket: ticketFor(m), timer: setTimeout(() => flushAlbum(akey), ALBUM_WAIT_MS) });
    }
    return;
  }
  const key = splitKey(m);
  const pending = pendingSplits.get(key);
  if (pending) {
    if (isPlainText(m)) {
      pending.parts.push(m.text!);
      pending.ids.push(m.message_id);
      if (pending.ticket) pending.ticket.origin.text = pending.parts.join("\n");
      clearTimeout(pending.timer);
      // Another near-limit part means more may follow; otherwise this was the tail.
      if (m.text!.length >= SPLIT_MIN_LEN) {
        pending.timer = setTimeout(() => flushSplit(key), SPLIT_WAIT_MS);
      } else {
        flushSplit(key);
      }
      return;
    }
    flushSplit(key);
  }
  if (isPlainText(m) && m.text!.length >= SPLIT_MIN_LEN) {
    pendingSplits.set(key, {
      first: m, parts: [m.text!], ids: [], ticket: ticketFor(m),
      timer: setTimeout(() => flushSplit(key), SPLIT_WAIT_MS),
    });
    return;
  }
  runHandler(m);
}

async function handleMessage(message: TelegramMessage): Promise<void> {
  const ticket = message.ticket ?? (message.web ? undefined : ticketFor(message));
  try {
    await processMessage(message, ticket);
  } finally {
    ticket?.close();
  }
}

const isImageItem = (m: TelegramMessage) => Boolean((m.photo && m.photo.length > 0) || isImageDocument(m.document));

async function processMessage(message: TelegramMessage, ticket: Ticket | undefined): Promise<void> {
  const config = getSettings().telegram;
  const userId = message.from?.id;
  const chatId = message.chat.id;
  const threadId = message.message_thread_id;
  const { text } = getMessageTextAndEntities(message);
  const chatType = message.chat.type;
  const isPrivate = chatType === "private";
  const isGroup = chatType === "group" || chatType === "supergroup";
  const albumItems = [message, ...(message.albumMessages ?? [])].sort((x, y) => x.message_id - y.message_id);
  const imageItems = albumItems.filter(isImageItem);
  // Album items that are neither images nor the base message (e.g. videos) aren't fetched.
  const skippedAlbumItems = albumItems.filter((m) => m !== message && !isImageItem(m)).length;
  const hasImage = imageItems.length > 0;
  const hasVoice = Boolean(message.voice || message.audio || isAudioDocument(message.document));
  const hasDocument = Boolean(message.document && isDocumentAttachment(message.document));
  const hasMedia = Boolean(message.video || message.animation || message.sticker || message.video_note);
  const sessionKey = getTelegramSessionKey(chatId, threadId, userId, isPrivate, config.dmIsolation);

  if (!isPrivate && !isGroup) return;

  const web = message.web;
  const triggerReason = web ? "web" : isGroup ? groupTriggerReason(message) : "private_chat";
  if (isGroup && !triggerReason) {
    debugLog(
      `Skip group message chat=${chatId} from=${userId ?? "unknown"} reason=no_trigger text="${(text ?? "").slice(0, 80)}"`
    );
    return;
  }
  debugLog(
    `Handle message chat=${chatId} type=${chatType} from=${userId ?? "unknown"} reason=${triggerReason} text="${(text ?? "").slice(0, 80)}"`
  );

  const role = telegramRole(userId, message.chat, config);
  const isOwner = role === "owner";
  if (!role) {
    if (isPrivate) {
      await sendMessage(config.token, chatId, "Unauthorized.");
    } else {
      console.log(`[Telegram] Ignored group message from unauthorized user ${userId ?? "unknown"} in chat ${chatId}`);
      debugLog(`Skip group message chat=${chatId} from=${userId ?? "unknown"} reason=unauthorized_user`);
    }
    return;
  }

  if (!text.trim() && !hasImage && !hasVoice && !hasDocument && !hasMedia) {
    debugLog(`Skip message chat=${chatId} from=${userId ?? "unknown"} reason=empty_text`);
    return;
  }

  if (message.from && !web) knownUsers.set(message.from.id, message.from);

  const command = text ? extractTelegramCommand(text) : null;
  if (command && !isOwner && (await isKnownCommand(command))) {
    await sendMessage(config.token, chatId, "Commands are limited to the bot's owner.", threadId);
    return;
  }
  if (command === "/start") {
    await sendMessage(
      config.token,
      chatId,
      "Hello! Send me a message and I'll respond using Claude.\nUse /reset to start a fresh session.",
      threadId
    );
    return;
  }

  if (command === "/reset") {
    if (sessionKey) {
      await removeThreadSession(sessionKey);
      await resetFallbackSession(undefined, sessionKey);
      await sendMessage(config.token, chatId, "Session reset. Next message starts fresh.", threadId);
    } else {
      await resetSession();
      await resetFallbackSession();
      await sendMessage(config.token, chatId, "Global session reset. Next message starts fresh.", threadId);
    }
    return;
  }

  if (command === "/compact") {
    await sendMessage(config.token, chatId, "⏳ Compacting session...", threadId);
    const result = sessionKey
      ? await compactCurrentThreadSession(sessionKey)
      : await compactCurrentSession();
    await sendMessage(config.token, chatId, result.message, threadId);
    return;
  }

  if (command === "/status") {
    const session = sessionKey ? await peekThreadSession(sessionKey) : await peekSession();
    const settings = getSettings();
    if (!session) {
      await sendMessage(config.token, chatId, "📊 No active session.", threadId);
      return;
    }
    const lines = [
      "📊 **Session Status**",
      `Session: \`${session.sessionId.slice(0, 8)}\``,
      `Turns: ${session.turnCount ?? 0}`,
      `Model: ${settings.model || "default"}`,
      `Security: ${settings.security.level}`,
      `Created: ${session.createdAt}`,
      `Last used: ${session.lastUsedAt}`,
      `Compact warned: ${(session as any).compactWarned ? "yes" : "no"}`,
    ];
    await sendMessage(config.token, chatId, lines.join("\n"), threadId);
    return;
  }

  if (command === "/context") {
    const session = sessionKey ? await peekThreadSession(sessionKey) : await peekSession();
    if (!session) {
      await sendMessage(config.token, chatId, "No active session.", threadId);
      return;
    }
    const jsonlPath = findSessionJsonlPath(session.sessionId);
    if (!jsonlPath) {
      await sendMessage(config.token, chatId, "Conversation file not found.", threadId);
      return;
    }
    try {
      const raw = await readFile(jsonlPath, "utf8");
      const fileLines = raw.trim().split("\n");
      let lastUsage: any = null;
      let totalOutput = 0;
      for (const line of fileLines) {
        try {
          const obj = JSON.parse(line);
          if (obj.message?.usage) lastUsage = obj.message.usage;
          if (obj.message?.usage?.output_tokens) totalOutput += obj.message.usage.output_tokens;
        } catch {}
      }
      if (!lastUsage) {
        await sendMessage(config.token, chatId, "No usage data found.", threadId);
        return;
      }
      const input = lastUsage.input_tokens ?? 0;
      const cacheCreation = lastUsage.cache_creation_input_tokens ?? 0;
      const cacheRead = lastUsage.cache_read_input_tokens ?? 0;
      const msg = formatContextReport({
        input, cacheCreation, cacheRead, totalOutput,
        turnCount: session.turnCount ?? 0,
        contextWindow: session.contextWindow,
      });
      await sendMessage(config.token, chatId, msg, threadId);
    } catch (err) {
      await sendMessage(config.token, chatId, `Failed to read context: ${err instanceof Error ? err.message : err}`, threadId);
    }
    return;
  }

  if (command === "/usage") {
    const usage = await fetchUsageQuota();
    if (!usage) {
      await sendMessage(config.token, chatId, "Couldn't fetch usage quota (endpoint unreachable, or no cached OAuth credentials).", threadId);
      return;
    }
    const fmtReset = (iso: string | null) => {
      if (!iso) return "unknown";
      return new Date(iso).toLocaleString("en-US", {
        timeZone: "America/Los_Angeles",
        weekday: "long", month: "short", day: "numeric", hour: "numeric", minute: "2-digit",
      }) + " PT";
    };
    const pct = (n: number | null) => (n == null ? "?" : `${n}% used`);
    const lines = [
      "📊 Usage quota:",
      `• 5h session: ${pct(usage.fiveHourPercent)} (resets ${fmtReset(usage.fiveHourResetsAt)})`,
      `• Weekly (all models): ${pct(usage.weeklyPercent)} (resets ${fmtReset(usage.weeklyResetsAt)})`,
    ];
    if (usage.weeklyModelPercent != null) {
      lines.push(`• Weekly (${usage.weeklyModelLabel ?? "scoped"}): ${pct(usage.weeklyModelPercent)} (resets ${fmtReset(usage.weeklyModelResetsAt)})`);
    }
    await sendMessage(config.token, chatId, lines.join("\n"), threadId);
    return;
  }

  if (command === "/kill") {
    // Scoped to this topic — with threads running in parallel, an unscoped kill
    // would take down work the user can't even see from here.
    const killed = killActive(sessionKey);
    await sendMessage(config.token, chatId, killed ? "Killed active agent in this topic." : "No active agent running in this topic.", threadId);
    return;
  }

  if (command === "/verbose") {
    if (verboseChats.has(chatId)) {
      verboseChats.delete(chatId);
      persistTelegramState();
      await sendMessage(config.token, chatId, "Verbose mode off.", threadId);
    } else {
      verboseChats.add(chatId);
      persistTelegramState();
      await sendMessage(config.token, chatId, "Verbose mode on — tool calls will be shown.", threadId);
    }
    return;
  }

  if (command === "/model") {
    const currentModel = chatModels.get(modelKey(chatId, threadId));
    const settings = getSettings();
    const defaultModel = settings.model || "default";
    const optionsList = "\n\nAvailable:\n• /modelhaiku - Fastest, least capable\n• /modelsonnet - Balanced\n• /modelopus - Most capable, slower\n• /modelfable - Fable (latest)\n• /modelid <id> - Any model ID (see /modelids)\n• /modeldefault - Use config default\n\nScope: this topic only.";
    if (!currentModel) {
      await sendMessage(config.token, chatId, `📊 Current model: **${defaultModel}** (default)${optionsList}`, threadId);
    } else {
      const modelName = currentModel === MODEL_HAIKU ? "Haiku (latest)" : currentModel === MODEL_SONNET ? "Sonnet (latest)" : currentModel === MODEL_OPUS ? "Opus (latest)" : currentModel === MODEL_FABLE ? "Fable (latest)" : currentModel;
      await sendMessage(config.token, chatId, `📊 Current model: **${modelName}**${optionsList}`, threadId);
    }
    return;
  }

  if (command === "/modelids") {
    const settings = getSettings();
    const lines = [
      "📋 Model IDs:",
      "Aliases (always the latest release):",
      `• Haiku: \`${MODEL_HAIKU}\``,
      `• Sonnet: \`${MODEL_SONNET}\``,
      `• Opus: \`${MODEL_OPUS}\``,
      `• Fable: \`${MODEL_FABLE}\``,
      "",
      "Pinned IDs:",
      ...[...MODEL_PINNED_IDS, ...MODEL_FABLE_IDS].map((id) => `• \`${id}\``),
      "",
      `Config default: \`${settings.model || "(unset)"}\``,
      "",
      "Use /modelid <id> to switch to any of these (or another valid model ID) for this topic.",
    ];
    await sendMessage(config.token, chatId, lines.join("\n"), threadId);
    return;
  }

  if (command === "/modelhaiku") {
    chatModels.set(modelKey(chatId, threadId), MODEL_HAIKU);
    persistTelegramState();
    await sendMessage(config.token, chatId, "⚡ Switched to Haiku - fastest responses, less capable. (this topic only)", threadId);
    return;
  }

  if (command === "/modelsonnet") {
    chatModels.set(modelKey(chatId, threadId), MODEL_SONNET);
    persistTelegramState();
    await sendMessage(config.token, chatId, "⚖️ Switched to Sonnet - balanced speed and capability. (this topic only)", threadId);
    return;
  }

  if (command === "/modelopus") {
    chatModels.set(modelKey(chatId, threadId), MODEL_OPUS);
    persistTelegramState();
    await sendMessage(config.token, chatId, "🧠 Switched to Opus - most capable, slower responses. (this topic only)", threadId);
    return;
  }

  if (command === "/modelfable") {
    chatModels.set(modelKey(chatId, threadId), MODEL_FABLE);
    persistTelegramState();
    await sendMessage(config.token, chatId, "📖 Switched to Fable (latest). (this topic only)", threadId);
    return;
  }

  if (command === "/modelid") {
    const modelId = text.replace(/^\/modelid(@\S+)?\s*/i, "").trim();
    if (!modelId) {
      await sendMessage(config.token, chatId, "Usage: /modelid <model-id>\n\nSee /modelids for known IDs.", threadId);
      return;
    }
    chatModels.set(modelKey(chatId, threadId), modelId);
    persistTelegramState();
    await sendMessage(config.token, chatId, `📊 Switched to \`${modelId}\`. (this topic only)`, threadId);
    return;
  }

  if (command === "/modeldefault") {
    chatModels.delete(modelKey(chatId, threadId));
    persistTelegramState();
    const settings = getSettings();
    const defaultModel = settings.model || "default";
    await sendMessage(config.token, chatId, `🔄 Reset to default model: ${defaultModel} (this topic only)`, threadId);
    return;
  }

  if (command === "/queue") {
    const enabled = queueEnabledTopics.has(modelKey(chatId, threadId));
    const state = enabled
      ? "📥 Queue is **on** — messages sent while a run is in flight are queued and handled in order."
      : "⏸ Queue is **off** — messages sent while a run is in flight are rejected with a busy notice.";
    await sendMessage(config.token, chatId, `${state}\n\n• /queueon - queue incoming messages\n• /queueoff - reject while busy (default)\n\nScope: this topic only.`, threadId);
    return;
  }

  if (command === "/queueon") {
    queueEnabledTopics.add(modelKey(chatId, threadId));
    persistTelegramState();
    await sendMessage(config.token, chatId, "📥 Queue on — messages sent while I'm working will be queued and handled in order. (this topic only)", threadId);
    return;
  }

  if (command === "/queueoff") {
    queueEnabledTopics.delete(modelKey(chatId, threadId));
    persistTelegramState();
    await sendMessage(config.token, chatId, "⏸ Queue off — messages sent while I'm working will get a busy notice. (this topic only)", threadId);
    return;
  }

  if (command === "/fork") {
    const forkPrompt = text.replace(/^\/fork\s*/i, "").trim();
    if (!forkPrompt) {
      await sendMessage(config.token, chatId, "Usage: /fork <prompt>", threadId);
      return;
    }
    const typingInterval = setInterval(() => sendTyping(config.token, chatId, threadId), 4000);
    try {
      await sendTyping(config.token, chatId, threadId);
      const result = await runFork(`${senderLine(message.from)}\nMessage: ${forkPrompt}`);
      if (result.exitCode !== 0) {
        await sendMessage(config.token, chatId, `Fork error (exit ${result.exitCode}): ${result.stderr || "Unknown error"}`, threadId);
      } else {
        await sendMessage(config.token, chatId, result.stdout || "(empty response)", threadId);
      }
    } catch (err) {
      await sendErrorNotice(config.token, chatId, err, `Fork error: ${err instanceof Error ? err.message : String(err)}`, threadId);
    } finally {
      clearInterval(typingInterval);
    }
    return;
  }

  if (command === "/mode") {
    const arg = text.trim().slice("/mode".length).trim().toLowerCase();
    const modeMap: Record<string, PermissionMode> = {
      plan: "plan",
      edit: "acceptEdits",
      unrestricted: "bypassPermissions",
    };
    const modeLabels: Record<PermissionMode, string> = {
      plan: "plan",
      acceptEdits: "edit",
      bypassPermissions: "unrestricted",
    };

    if (!arg) {
      const current = getPermissionMode();
      await sendMessage(
        config.token,
        chatId,
        [
          `Current mode: **${modeLabels[current]}**`,
          "",
          "Available modes:",
          "- /mode plan - read-only planning",
          "- /mode edit - auto-accept file edits",
          "- /mode unrestricted - full permissions, no prompts",
        ].join("\n"),
        threadId
      );
      return;
    }

    const mode = modeMap[arg];
    if (!mode) {
      const safeArg = arg.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
      await sendMessage(config.token, chatId, `Unknown mode: \`${safeArg}\`\n\nValid modes: plan, edit, unrestricted`, threadId);
      return;
    }

    setPermissionMode(mode);
    console.log(`[Telegram] Permission mode changed to ${modeLabels[mode]} by user ${userId ?? "unknown"}`);
    await sendMessage(config.token, chatId, `Mode set to **${modeLabels[mode]}**. Takes effect on the next message.`, threadId);
    return;
  }

  // Secretary: detect reply to a bot alert message → treat as custom reply (owner only, like its buttons)
  const replyToMsgId = message.reply_to_message?.message_id;
  if (isOwner && replyToMsgId && text && botId && message.reply_to_message?.from?.id === botId) {
    try {
      const lookupResp = await fetch(`http://127.0.0.1:9999/pending/by-bot-msg/${replyToMsgId}`);
      if (lookupResp.ok) {
        const item = await lookupResp.json() as { id?: string } | null;
        if (item?.id && !ticket?.cancelled) {
          ticket?.close();
          await fetch(`http://127.0.0.1:9999/confirm/${item.id}/custom`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ text }),
          });
          await sendMessage(config.token, chatId, `✅ Sent custom reply + pattern learned.`, threadId);
          return;
        }
      }
    } catch {
      // fall through to normal handling if secretary endpoint unreachable
    }
  }

  const label = message.from?.username ?? String(userId ?? "unknown");
  const mediaParts = [hasImage ? "image" : "", hasVoice ? "voice" : "", hasDocument ? "doc" : ""].filter(Boolean);
  const mediaSuffix = mediaParts.length > 0 ? ` [${mediaParts.join("+")}]` : "";
  console.log(
    `[${new Date().toLocaleTimeString()}] Telegram ${label}${mediaSuffix}: "${text.slice(0, 60)}${text.length > 60 ? "..." : ""}"`
  );

  // Plugin wizard: local control-plane logic — not subject to rate limiting. Owner only: what a
  // chat member writes while the owner has a wizard open here is an ordinary message.
  const wizardCtx = { iface: "telegram" as const, scopeId: String(chatId) };
  if (isOwner && ((command && isWizardTrigger(command)) || hasActiveWizard(wizardCtx))) {
    const reply = await handleWizardInput(wizardCtx, text.trim());
    await sendMessage(config.token, chatId, reply, threadId);
    return;
  }

  // Cancelled while it was being merged, looked up or posted.
  if (ticket?.cancelled) return announceCancelled(message, []);

  // If rate-limited, reply immediately without calling Claude
  if (isRateLimited()) {
    const resetAt = new Date(getRateLimitResetAt());
    const resetStr = resetAt.toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit", timeZone: "UTC" });
    const notice = `Usage limit reached. Resets at ${resetStr} UTC. I'll be back after that.`;
    web?.hooks.onState("failed", notice);
    await sendMessage(config.token, chatId, notice, threadId);
    return;
  }

  // Refused whole, before the topic is claimed or the message acked. Split parts are already merged.
  if (text.length > MAX_USER_TEXT_CHARS) {
    await sendMessage(config.token, chatId, tooLongNotice(text.length, "Please send the text as a file instead."), threadId);
    return;
  }

  // Decide busy-vs-run and claim the topic in one synchronous step. The runner only
  // counts a run once runUserMessage starts, which is after downloads/transcription;
  // without the claim, a second message landing in that window passes the busy check
  // (and gets acked) before being rejected.
  const busyAtArrival = isTopicBusy(sessionKey);
  const rejectAsBusy = busyAtArrival && !queueEnabledTopics.has(modelKey(chatId, threadId));
  const acks: Promise<unknown>[] = [];
  if (rejectAsBusy) {
    ticket?.close();
  } else {
    topicClaims.set(sessionKey, (topicClaims.get(sessionKey) ?? 0) + 1);
    // Ack immediately, before downloads/transcription/Claude — every part that
    // actually reaches the model, including split parts merged into this one.
    for (const id of [message.message_id, ...(message.mergedMessageIds ?? [])]) {
      acks.push(sendReaction(config.token, chatId, id, ACK_REACTION).catch((err) => {
        console.warn(`[Telegram] ack reaction failed for ${label}: ${err instanceof Error ? err.message : err}`);
      }));
    }
  }

  if (web) {
    // From here on the page follows the turn in the transcript; its own notices end.
    const turn = webTurn.getStore();
    if (turn) turn.hooks = null;
    if (rejectAsBusy) web.hooks.onState("busy", BUSY_NOTICE);
    else web.hooks.onState(busyAtArrival ? "queued" : "working");
  }

  // Swap the ack on every acked part for the turn's outcome. No-op when unchanged.
  const finalizeReactions = async (emoji: string): Promise<void> => {
    if (rejectAsBusy) return;
    const finalEmoji = normalizeReaction(emoji) ?? DONE_REACTION;
    if (finalEmoji === ACK_REACTION) return;
    await Promise.all([message.message_id, ...(message.mergedMessageIds ?? [])].map((id) =>
      sendReaction(config.token, chatId, id, finalEmoji).catch((err) => {
        console.error(`[Telegram] Failed to send reaction for ${label}: ${err instanceof Error ? err.message : err}`);
      })
    ));
  };

  // Keep typing indicator alive while queued/running
  const typingInterval = setInterval(() => sendTyping(config.token, chatId, threadId), 4000);

  try {
    /** Downloads and transcribes what is attached, and words the prompt. */
    const buildPrompt = async (): Promise<string> => {
      await sendTyping(config.token, chatId, threadId);
      const imagePaths: string[] = [];
      let voicePath: string | null = null;
      let voiceTranscript: string | null = null;
      if (hasImage) {
        try {
          const results = await Promise.allSettled(imageItems.map((m) => downloadImageFromMessage(config.token, m)));
          for (const r of results) {
            if (r.status === "fulfilled" && r.value) imagePaths.push(r.value);
            else if (r.status === "rejected") console.error(`[Telegram] Failed to download image for ${label}: ${r.reason instanceof Error ? r.reason.message : r.reason}`);
          }
        } catch (err) {
          console.error(`[Telegram] Failed to download image for ${label}: ${err instanceof Error ? err.message : err}`);
        }
      }
      if (hasVoice) {
        try {
          voicePath = await downloadVoiceFromMessage(config.token, message);
        } catch (err) {
          console.error(`[Telegram] Failed to download voice for ${label}: ${err instanceof Error ? err.message : err}`);
        }

        if (voicePath) {
          debugLog(`Voice file saved: path=${voicePath}`);
          const { delegateTool } = getSettings().stt;
          if (!delegateTool) {
            try {
              voiceTranscript = await transcribeAudioToText(voicePath);
            } catch (err) {
              console.error(`[Telegram] Failed to transcribe voice for ${label}: ${err instanceof Error ? err.message : err}`);
            }
          }
        }
      }

      // Skill routing: resolve slash commands to SKILL.md prompts
      let skillContext: string | null = null;
      if (isOwner && command && command !== "/start" && command !== "/reset" && command !== "/compact" && command !== "/status" && command !== "/context" && command !== "/kill" && command !== "/verbose" && command !== "/fork" && command !== "/mode") {
        try {
          skillContext = await resolveSkillPrompt(command);
          if (skillContext) {
            debugLog(`Skill resolved for ${command}: ${skillContext.length} chars`);
          }
        } catch (err) {
          debugLog(`Skill resolution failed for ${command}: ${err instanceof Error ? err.message : err}`);
        }
      }

      let documentInfo: { localPath: string; originalName: string } | null = null;
      if (hasDocument) {
        try {
          documentInfo = await downloadDocumentFromMessage(config.token, message);
        } catch (err) {
          console.error(
            `[Telegram] Failed to download document for ${label}: ${err instanceof Error ? err.message : err}`
          );
        }
      }

      let mediaInfo: { localPath: string; originalName: string; kind: MediaKind } | null = null;
      if (hasMedia) {
        try {
          mediaInfo = await downloadMediaFromMessage(config.token, message);
        } catch (err) {
          console.error(
            `[Telegram] Failed to download media for ${label}: ${err instanceof Error ? err.message : err}`
          );
        }
      }

      const promptParts = [senderLine(message.from)];
      if (threadId) promptParts.push(`[thread:${threadId}]`);
      // Lets the page recognise its own message in the transcript; src/ui/services/chatClean.ts removes it.
      if (web) promptParts.push(`[web:${web.id}]`);
      // Include the message being replied to / quoted so Claude has the context.
      // Telegram puts the full original in reply_to_message; quote holds the
      // specific highlighted excerpt when the user quotes only part of a message.
      const repliedText = message.reply_to_message?.text ?? message.reply_to_message?.caption
        ?? richMessageText(message.reply_to_message?.rich_message);
      const quotedExcerpt = quoteText(message.quote);
      if (quotedExcerpt || repliedText) {
        const fromBot = botId != null && message.reply_to_message?.from?.id === botId;
        // The bot's copy of a web message is the owner's words, not the agent's.
        const mirrored = fromBot ? WEB_MARKER_RE.exec(repliedText ?? "") : null;
        const who = mirrored
          ? `a message from ${promptName(mirrored[1])}`
          : fromBot
            ? "your own earlier message"
            : `a message from ${promptName(message.reply_to_message?.from?.first_name ?? "") || "someone"}`;
        const quoted = (quotedExcerpt ?? repliedText!).replace(WEB_MARKER_RE, "");
        promptParts.push(`In reply to ${who}: ${wrapUntrusted("replied-message", quoted, 2000)}`);
      }
      if (skillContext) {
        // Strip the slash command from the message text and pass remaining args
        const args = text.trim().slice(command!.length).trim();
        promptParts.push(`<command-name>${command}</command-name>`);
        promptParts.push(skillContext);
        if (args) promptParts.push(`User arguments: ${wrapUntrusted("skill-arguments", args, MAX_USER_TEXT_CHARS)}`);
      } else if (text.trim()) {
        promptParts.push(`Message: ${wrapUntrusted("user-message", text, MAX_USER_TEXT_CHARS)}`);
      }
      if (imagePaths.length === 1) {
        promptParts.push(`Image path: ${imagePaths[0]}`);
        promptParts.push("The user attached an image. Inspect this image file directly before answering.");
      } else if (imagePaths.length > 1) {
        promptParts.push(`Image paths (album of ${imageItems.length}, in send order):\n${imagePaths.map((p) => `- ${p}`).join("\n")}`);
        promptParts.push("The user sent these images together as one album. Inspect every image file directly before answering.");
        if (imagePaths.length < imageItems.length) {
          promptParts.push(`${imageItems.length - imagePaths.length} of the album's images failed to download; mention that.`);
        }
      }
      if (skippedAlbumItems > 0) {
        promptParts.push(`The album also contained ${skippedAlbumItems} non-image item(s) (e.g. video) that were not downloaded; tell the user to send those separately if they matter.`);
      }
      if (imagePaths.length === 0 && hasImage) {
        promptParts.push("The user attached an image, but downloading it failed. Respond and ask them to resend.");
      }
      if (voiceTranscript) {
        promptParts.push(`Voice transcript: ${wrapUntrusted("voice-transcript", voiceTranscript, MAX_USER_TEXT_CHARS)}`);
      } else if (voicePath) {
        const { delegateTool } = getSettings().stt;
        if (delegateTool) {
          promptParts.push(`Voice file path: ${voicePath}`);
          promptParts.push(`The user sent a voice message. Transcribe it by calling \`${delegateTool}\` with the file path above, then respond to the transcribed text as their spoken message.`);
        } else {
          promptParts.push(
            "The user attached voice audio, but it could not be transcribed. Respond and ask them to resend a clearer clip."
          );
        }
      } else if (hasVoice) {
        promptParts.push(
          "The user attached voice audio, but downloading it failed. Respond and ask them to resend."
        );
      }
      if (documentInfo) {
        promptParts.push(`Document path: ${documentInfo.localPath}`);
        promptParts.push(`Original filename: ${wrapUntrusted("attachment-filename", documentInfo.originalName)}`);
        promptParts.push(
          "The user attached a document. Read and process this file directly."
        );
      } else if (hasDocument) {
        promptParts.push(
          "The user attached a document, but downloading it failed. Respond and ask them to resend."
        );
      }
      if (mediaInfo) {
        promptParts.push(`Media path: ${mediaInfo.localPath}`);
        promptParts.push(`Original filename: ${wrapUntrusted("attachment-filename", mediaInfo.originalName)}`);
        const mediaInstruction =
          mediaInfo.kind === "sticker"
            ? "The user sent a sticker (saved at the path above — may be .webp, .tgs, or .webm). Use available tools to inspect it if relevant."
            : "The user sent a video. It's saved at the path above; use available tools (ffmpeg, frame extraction, etc.) to inspect, transcode, or pull frames as needed before responding.";
        promptParts.push(mediaInstruction);
      } else if (hasMedia) {
        promptParts.push(
          "The user attached video/sticker media, but downloading it failed (Telegram bots cannot fetch files over 20 MB). Respond and ask them to resend a smaller file or send it as a document."
        );
      }
      return promptParts.join("\n");
    };
    // Per-topic: threads run in parallel (runner enqueues per threadId), so only a
    // run in THIS thread should block. A busy topic must not gate a different one.
    const busy = rejectAsBusy;
    const verbose = verboseChats.has(chatId);
    const modelOverride = chatModels.get(modelKey(chatId, threadId));
    // A cancelled message lets go of the topic at once, whatever is still being downloaded for it.
    const prefixedPrompt = await Promise.race([buildPrompt(), ...(ticket ? [ticket.whenCancelled.then(() => null)] : [])]);
    let result;
    let streamMsgId: number | null = null;
    let streamed = "";
    if (prefixedPrompt === null) {
      void announceCancelled(message, acks);
      return;
    }
    if (busy && !queueEnabledTopics.has(modelKey(chatId, threadId))) {
      await sendMessage(config.token, chatId, BUSY_NOTICE, threadId);
      return;
    } else {
      const stream = makeStreamCallback(config.token, chatId, threadId, { verbose });
      result = await runUserMessage("telegram", prefixedPrompt, sessionKey, undefined, stream.onChunk, stream.onToolEvent, modelOverride, () => web?.hooks.onState("working"), ticket);
      if (result.cancelled) {
        void announceCancelled(message, acks);
        return;
      }
      streamMsgId = await stream.waitForStreamMsg();
      streamed = stream.streamedText();
    }

    if (result.stopped) {
      web?.hooks.onState("stopped");
      await postReply({ token: config.token, chatId, threadId, ...(streamMsgId ? { editMessageId: streamMsgId } : {}) }, stoppedText(streamed));
      // Neither done nor failed: the 👀 goes and nothing takes its place.
      await Promise.all(acks);
      await Promise.all([message.message_id, ...(message.mergedMessageIds ?? [])].map((id) =>
        clearReaction(config.token, chatId, id).catch((err) => {
          console.error(`[Telegram] Failed to remove the ack reaction for ${label}: ${err instanceof Error ? err.message : err}`);
        })
      ));
      return;
    }

    if (result.exitCode !== 0) {
      const isTimedOut = result.exitCode === 124;
      const errorMsg = isTimedOut
        ? `⏱ Request timed out — the subprocess took too long and was killed. Try again or split into smaller steps.`
        : `Error (exit ${result.exitCode}): ${extractErrorDetail(result) || "Unknown error"}`;
      web?.hooks.onState("failed", errorMsg);
      if (streamMsgId) {
        await postReply({ token: config.token, chatId, threadId, editMessageId: streamMsgId }, errorMsg);
      } else {
        await sendMessage(config.token, chatId, errorMsg, threadId);
      }
      await finalizeReactions(ERROR_REACTION);
    } else {
      const { cleanedText: afterReact, reactionEmoji } = extractReactionDirective(result.stdout || "");
      const hadVoiceDirective = /\[voice:\/[^\]\r\n]+\]/i.test(afterReact);
      const { cleanedText: afterVoice, voicePaths } = extractVoiceDirectives(afterReact);
      const { cleanedText: afterFile, filePaths } = extractSendFileDirectives(afterVoice);
      const { cleanedText: afterVideo, videoPaths } = extractSendVideoDirectives(afterFile);
      const { cleanedText, buttonRows } = extractButtonsDirective(afterVideo);
      web?.hooks.onReply(cleanedText);
      await finalizeReactions(reactionEmoji ?? DONE_REACTION);
      for (const vp of voicePaths) {
        try {
          await sendVoiceMessage(config.token, chatId, vp, threadId);
          debugLog(`Voice sent: ${vp}`);
        } catch (err) {
          console.error(`[Telegram] Failed to send voice ${vp} for ${label}: ${err instanceof Error ? err.message : err}`);
        }
      }
      // Whether the response is directive-only (the attachment or reaction is the output, text is empty)
      const isDirectiveOnly = !cleanedText && (reactionEmoji !== null || buttonRows || filePaths.length > 0 || videoPaths.length > 0 || voicePaths.length > 0 || hadVoiceDirective);

      if (buttonRows) {
        // Delete the stream preview before sending the button message — the
        // preview shows raw streaming text (or the raw [buttons:] directive)
        // which would otherwise sit above the button message as a duplicate.
        if (streamMsgId) {
          await callApi(config.token, "deleteMessage", {
            chat_id: chatId, message_id: streamMsgId,
          }).catch(() => {});
        }
        await sendMessageWithButtons(config.token, chatId, cleanedText, buttonRows, threadId);
      } else if (streamMsgId) {
        if (isDirectiveOnly) {
          // The attachment (file / voice) or the reaction IS the response — delete the stream
          // preview so the user doesn't see "(empty response)" as a stray message.
          await callApi(config.token, "deleteMessage", {
            chat_id: chatId, message_id: streamMsgId,
          }).catch(() => {});
        } else {
          // Normal text response: the preview becomes the finished reply.
          await postReply({ token: config.token, chatId, threadId, editMessageId: streamMsgId }, cleanedText || "(empty response)");
        }
      } else if (cleanedText) {
        await sendMessage(config.token, chatId, cleanedText, threadId);
      }
      for (const fp of filePaths) {
        try {
          await sendDocumentToChat(config.token, chatId, fp, threadId);
        } catch (err) {
          console.error(`[Telegram] Failed to send document for ${label}: ${err instanceof Error ? err.message : err}`);
          await sendMessage(config.token, chatId, `Failed to send file: ${fp.split("/").pop()}`, threadId);
        }
      }
      for (const vidPath of videoPaths) {
        try {
          await sendVideoToChat(config.token, chatId, vidPath, threadId);
        } catch (err) {
          console.error(`[Telegram] Failed to send video for ${label}: ${err instanceof Error ? err.message : err}`);
          await sendMessage(config.token, chatId, `Failed to send video: ${vidPath.split("/").pop()}`, threadId);
        }
      }
      if (!cleanedText && !isDirectiveOnly && !streamMsgId) {
        await sendMessage(config.token, chatId, "(empty response)", threadId);
      }
    }
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err);
    console.error(`[Telegram] Error for ${label}: ${errMsg}`);
    web?.hooks.onState("failed", `Error: ${errMsg}`);
    await sendErrorNotice(config.token, chatId, err, `Error: ${errMsg}`, threadId);
    await finalizeReactions(ERROR_REACTION);
  } finally {
    clearInterval(typingInterval);
    if (!rejectAsBusy) {
      const n = (topicClaims.get(sessionKey) ?? 1) - 1;
      if (n > 0) topicClaims.set(sessionKey, n); else topicClaims.delete(sessionKey);
    }
  }
}

// --- Callback query handler ---

async function handleCallbackQuery(query: TelegramCallbackQuery): Promise<void> {
  const config = getSettings().telegram;
  const data = query.data ?? "";

  // Enforce allowlist on callback queries (same policy as regular messages)
  const callbackUserId = query.from.id;
  const role = telegramRole(callbackUserId, query.message?.chat, config);
  const secMatch = data.match(/^sec_(yes|no)_([0-9a-f]{8})$/);
  if (!role || (secMatch && role !== "owner")) {
    await callApi(config.token, "answerCallbackQuery", {
      callback_query_id: query.id,
      text: "Unauthorized.",
    }).catch(() => {});
    return;
  }

  // Secretary pattern: "sec_yes_<8hex>" or "sec_no_<8hex>" (owner only, checked above)
  if (secMatch) {
    const action = secMatch[1];
    const pendingId = secMatch[2];
    let answerText = "⚠️ Server error";
    try {
      const resp = await fetch(`http://127.0.0.1:9999/confirm/${pendingId}/${action}`);
      const result = await resp.json() as { ok: boolean };
      answerText = action === "yes" && result.ok ? "✅ Đã gửi!" : result.ok ? "❌ Dismissed" : "⚠️ Not found";
      if (query.message) {
        const statusLine = action === "yes" ? "\n\n✅ Sent" : "\n\n❌ Dismissed";
        const newText = getMessageTextAndEntities(query.message).text.replace(/\n\nReply:.*$/s, statusLine);
        await callApi(config.token, "editMessageText", {
          chat_id: query.message.chat.id,
          message_id: query.message.message_id,
          text: newText,
        }).catch(() => {});
      }
    } catch {
      // server not running or error
    }
    await callApi(config.token, "answerCallbackQuery", {
      callback_query_id: query.id,
      text: answerText,
    }).catch(() => {});
    return;
  }

  // Generic inline button press (btn:<id> pattern from [buttons: ...] directive)
  if (data.startsWith("btn:")) {
    const btnId = data.slice(4);
    const label = getButtonLabel(btnId);

    // Reject unknown/expired IDs — don't fall back to treating the raw ID as a label.
    // IDs are process-local; after a daemon restart old buttons are always expired.
    if (!label) {
      await callApi(config.token, "answerCallbackQuery", {
        callback_query_id: query.id,
        text: "This button has expired. Please continue the conversation.",
        show_alert: true,
      }).catch(() => {});
      return;
    }

    // Ack immediately so Telegram stops showing the loading spinner
    await callApi(config.token, "answerCallbackQuery", {
      callback_query_id: query.id,
      text: label,
    }).catch(() => {});

    const markdown = buttonLabelMap.get(btnId)?.markdown;
    // Free the entry as soon as it's been consumed; buttons are one-shot.
    buttonLabelMap.delete(btnId);

    // Edit original message to mark the selected button visually
    if (query.message) {
      const pressed = { chat_id: query.message.chat.id, message_id: query.message.message_id };
      if (query.message.text !== undefined) {
        await callApi(config.token, "editMessageText", { ...pressed, text: `${query.message.text}\n\n› ${label}` }).catch(() => {});
      } else {
        const marked = markdown === undefined
          ? Promise.reject(new Error("source unknown"))
          : callApi(config.token, "editMessageText", { ...pressed, rich_message: { markdown: `${markdown}\n\n› ${escapeRichText(label)}` } });
        // No room for the label, say: only take the buttons away.
        await marked.catch((err) => {
          if (err instanceof TelegramApiError && err.transient) return;
          return callApi(config.token, "editMessageReplyMarkup", pressed).catch(() => {});
        });
      }
    }

    // Inject button press as a new user message to the running Claude session
    const chatId = query.message?.chat.id ?? query.from.id;
    const threadId = query.message?.message_thread_id;
    try {
      const prompt = `${senderLine(query.from)}\n[Button pressed: ${label}]`;
      // The owner's presses run in the global session, which is also their private chat. A chat
      // member's must not: they run in the session of the chat the button is in.
      const sessionKey = role === "owner" ? undefined : getTelegramSessionKey(chatId, threadId, callbackUserId, false, config.dmIsolation);
      const mine = isPageOwner(callbackUserId);
      const ticket = openTicket(
        { threadId: sessionKey },
        { person: true, source: "telegram", mine, sender: displayName(query.from), text: `Button: ${label}`, typed: false },
      );
      const result = await runUserMessage(
        "telegram", prompt, sessionKey, undefined, undefined, undefined,
        role === "owner" ? undefined : chatModels.get(modelKey(chatId, threadId)), undefined, ticket,
      );
      if (result.cancelled) {
        if (query.message) await replyCancelled(config.token, chatId, query.message.message_id, mine, threadId);
      } else if (result.stopped) {
        await sendMessage(config.token, chatId, STOPPED_NOTICE, threadId);
      } else if (result.exitCode === 0 && result.stdout) {
        const { cleanedText: afterReact, reactionEmoji } = extractReactionDirective(result.stdout);
        const { cleanedText: afterVoice, voicePaths } = extractVoiceDirectives(afterReact);
        const { cleanedText: afterFile, filePaths } = extractSendFileDirectives(afterVoice);
        const { cleanedText: afterVideo, videoPaths } = extractSendVideoDirectives(afterFile);
        const { cleanedText, buttonRows } = extractButtonsDirective(afterVideo);
        if (reactionEmoji && query.message) {
          await sendReaction(config.token, chatId, query.message.message_id, reactionEmoji).catch(() => {});
        }
        for (const vp of voicePaths) {
          await sendVoiceMessage(config.token, chatId, vp, threadId).catch(() => {});
        }
        if (buttonRows) {
          await sendMessageWithButtons(config.token, chatId, cleanedText, buttonRows, threadId);
        } else if (cleanedText) {
          await sendMessage(config.token, chatId, cleanedText, threadId);
        }
        for (const fp of filePaths) {
          await sendDocumentToChat(config.token, chatId, fp, threadId).catch(() => {});
        }
        for (const vidPath of videoPaths) {
          await sendVideoToChat(config.token, chatId, vidPath, threadId).catch(() => {});
        }
      } else if (result.exitCode !== 0) {
        await sendMessage(config.token, chatId, `Error (exit ${result.exitCode}): ${result.stderr || "Unknown error"}`, threadId);
      }
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      await sendErrorNotice(config.token, chatId, err, `Error: ${errMsg}`, threadId);
    }
    return;
  }

  // Default: ack with no text
  await callApi(config.token, "answerCallbackQuery", { callback_query_id: query.id }).catch(() => {});
}

// --- Bot command menu registration ---

function skillMenuName(name: string): string {
  return name.toLowerCase().replace(/[-.:]/g, "_").replace(/[^a-z0-9_]/g, "").slice(0, 32);
}

async function registerBotCommands(token: string): Promise<void> {
  try {
    const skills = await listSkills();
    const commands = [
      // Session management
      { command: "start", description: "👋 Welcome message" },
      { command: "status", description: "📊 Session info and stats" },
      { command: "context", description: "📐 Context window usage" },
      { command: "usage", description: "📊 Subscription quota (5h/weekly)" },
      { command: "reset", description: "🔄 Start fresh session" },
      { command: "compact", description: "🗜️ Reduce context size" },
      // Model selection
      { command: "model", description: "📊 Show current model and options" },
      { command: "modelhaiku", description: "⚡ Switch to Haiku (fastest)" },
      { command: "modelsonnet", description: "⚖️ Switch to Sonnet (balanced)" },
      { command: "modelopus", description: "🧠 Switch to Opus (most capable)" },
      { command: "modelfable", description: "📖 Switch to latest Fable" },
      { command: "modelid", description: "📊 Switch to any model ID" },
      { command: "modelids", description: "📋 List known model IDs" },
      { command: "modeldefault", description: "🔄 Reset to config default model" },
      // Mode toggles
      { command: "mode", description: "🔐 Get or set Claude permission mode" },
      { command: "verbose", description: "🔧 Toggle tool call display" },
      { command: "queue", description: "📥 Show message queueing for this topic" },
      { command: "queueon", description: "📥 Queue messages sent while busy" },
      { command: "queueoff", description: "⏸ Reject messages sent while busy" },
      // Control
      { command: "fork", description: "🍴 Run parallel task" },
      { command: "kill", description: "⛔ Stop current agent" },
    ];
    for (const skill of skills) {
      // Telegram commands: 1-32 chars, lowercase a-z, 0-9, underscores only
      const cmd = skillMenuName(skill.name);
      if (!cmd || cmd === "start" || cmd === "reset") continue;
      if (cmd.length > 30) continue;
      const desc = skill.description.length >= 3
        ? skill.description.slice(0, 256)
        : `Run ${skill.name} skill`;
      commands.push({ command: cmd, description: desc });
    }
    if (commands.length > 100) commands.length = 100;
    try {
      await callApi(token, "setMyCommands", { commands });
      console.log(`  Commands registered: ${commands.length} (${commands.map((c) => "/" + c.command).join(", ")})`);
    } catch (regErr) {
      // Skill-generated commands may violate Telegram constraints; retry with built-in commands only
      console.warn(`[Telegram] Full command registration failed, retrying with built-in commands only: ${regErr instanceof Error ? regErr.message : regErr}`);
      const builtinOnly = commands.filter((c) => ["start", "reset", "compact", "status", "context", "usage", "kill", "verbose", "fork", "mode", "model", "modelhaiku", "modelsonnet", "modelopus", "modelfable", "modelid", "modelids", "modeldefault", "queue", "queueon", "queueoff"].includes(c.command));
      await callApi(token, "setMyCommands", { commands: builtinOnly });
      console.log(`  Commands registered (built-in only): ${builtinOnly.length}`);
    }
  } catch (err) {
    console.error(`[Telegram] Failed to register commands: ${err instanceof Error ? err.message : err}`);
  }
}

// --- Polling loop ---

let running = true;
let isPolling = false;
// Monotonically increasing counter. Each startPolling() call captures the
// value at the time it starts. The poll loop checks it after every await so
// a stale loop exits cleanly when stopPolling() or a subsequent startPolling()
// increments the counter, even if a long-poll request is still in flight.
let pollingGeneration = 0;

async function poll(generation: number): Promise<void> {
  const config = getSettings().telegram;
  let offset = 0;
  try {
    const me = await callApi<{ ok: boolean; result: TelegramMe }>(config.token, "getMe");
    if (me.ok) {
      botUsername = me.result.username ?? null;
      botId = me.result.id;
      console.log(`  Bot: ${botUsername ? `@${botUsername}` : botId}`);
      console.log(`  Group privacy: ${me.result.can_read_all_group_messages ? "disabled (reads all messages)" : "enabled (commands & mentions only)"}`);
    }
  } catch (err) {
    console.error(`[Telegram] getMe failed: ${err instanceof Error ? err.message : err}`);
  }

  console.log("Telegram bot started (long polling)");
  console.log(`  Allowed users: ${config.allowedUserIds.length === 0 ? "none (deny all)" : config.allowedUserIds.join(", ")}`);
  if (telegramDebug) console.log("  Debug: enabled");

  // Register available skills as bot command menu (non-blocking)
  registerBotCommands(config.token).catch(() => {});

  while (running && pollingGeneration === generation) {
    try {
      const data = await callApi<{ ok: boolean; result: TelegramUpdate[] }>(
        config.token,
        "getUpdates",
        { offset, timeout: 30, allowed_updates: ["message", "my_chat_member", "callback_query"] }
      );

      // Check generation after the in-flight long-poll request returns.
      if (pollingGeneration !== generation) break;

      if (!data.ok || !data.result.length) continue;

      for (const update of data.result) {
        debugLog(
          `Update ${update.update_id} keys=${Object.keys(update).join(",")}`
        );
        offset = update.update_id + 1;
        const incomingMessages = [
          update.message,
          update.edited_message,
          update.channel_post,
          update.edited_channel_post,
        ].filter((m): m is TelegramMessage => Boolean(m));
        for (const incoming of incomingMessages) {
          dispatchIncoming(incoming);
        }
        if (update.my_chat_member) {
          handleMyChatMember(update.my_chat_member).catch((err) => {
            console.error(`[Telegram] my_chat_member unhandled: ${err}`);
          });
        }
        if (update.callback_query) {
          handleCallbackQuery(update.callback_query).catch((err) => {
            console.error(`[Telegram] callback_query unhandled: ${err}`);
          });
        }
      }
    } catch (err) {
      if (pollingGeneration !== generation) break;
      if (!running) break;
      console.error(`[Telegram] Poll error: ${err instanceof Error ? err.message : err}`);
      await Bun.sleep(5000);
    }
  }

  if (pollingGeneration === generation) isPolling = false;
}

// --- Exports ---

/** Send a message to a specific chat (used by heartbeat forwarding) */
export { sendMessage, sendMessageWithButtons, postReply };

/** Pure helper exported for testing */
export { extractSendVideoDirectives };

process.on("SIGTERM", () => { running = false; });
process.on("SIGINT", () => { running = false; });

async function runPendingResumeTelegram(): Promise<void> {
  const config = getSettings().telegram;
  const resume = await loadPendingResume("telegram");
  if (!resume) return;
  const chatId = parseInt(resume.channelId, 10);
  if (!Number.isFinite(chatId)) {
    console.warn(`[Telegram] Pending resume: invalid chatId "${resume.channelId}"`);
    return;
  }
  console.log(`[Telegram] Running pending resume for chat ${chatId}`);
  const result = await runUserMessage("telegram", resume.wakeUpPrompt, resume.sessionKey, resume.agentName);
  if (result.exitCode !== 0) {
    console.error(`[Telegram] Pending resume failed (exit ${result.exitCode}): ${result.stderr || result.stdout}`);
    return;
  }
  const output = result.stdout?.trim();
  if (output) {
    const threadId = resume.threadId ? parseInt(resume.threadId, 10) : undefined;
    await sendMessage(config.token, chatId, output, Number.isFinite(threadId) ? threadId : undefined);
  }
}

/** Start polling in-process (called by start.ts when token is configured) */
export function startPolling(debug = false): void {
  if (isPolling) return;
  running = true;
  isPolling = true;
  telegramDebug = debug;
  const gen = ++pollingGeneration;
  (async () => {
    await ensureProjectClaudeMd();
    await runPendingResumeTelegram().catch((err) =>
      console.error(`[Telegram] Pending resume failed: ${err instanceof Error ? err.message : err}`)
    );
    await poll(gen);
  })().catch((err) => {
    if (pollingGeneration === gen) {
      console.error(`[Telegram] Fatal: ${err}`);
      isPolling = false;
    }
  });
}

/** Stop polling in-process (called by start.ts when receiveEnabled is toggled off).
 *  Increments the generation token so the in-flight long-poll loop exits as soon
 *  as its current getUpdates call returns, even if running is briefly reset to true
 *  by a concurrent startPolling() call. */
export function stopPolling(): void {
  pollingGeneration++;
  running = false;
  isPolling = false;
}

/** Standalone entry point (bun run src/index.ts telegram) */
export async function telegram() {
  await loadSettings();
  await ensureProjectClaudeMd();
  await poll(++pollingGeneration);
}
