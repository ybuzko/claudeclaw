/**
 * Messages sent to a Telegram topic from the web page: validation, duplicate protection and the
 * state the page shows (sending, queued, working, done, busy, failed, stopped, cancelled).
 *
 * Nothing here talks to Telegram or runs an agent. `deliver` does both: the daemon passes
 * `deliverWebMessage` from src/commands/telegram.ts, i.e. the Telegram message handler itself.
 */

import { MAX_USER_TEXT_CHARS } from "../../prompt-safety";

export type SendState = "sending" | "queued" | "working" | "done" | "busy" | "failed" | "stopped" | "cancelled";

export interface TopicSend {
  /** Made up by the page (a UUID). Also written into the prompt, so the transcript shows the message landed. */
  id: string;
  state: SendState;
  text: string;
  createdAt: number;
  /** busy / failed: why, for the person who typed it. */
  error?: string;
  /** The message was accepted, so it is in the Telegram topic even if the turn failed or was stopped later. */
  accepted?: boolean;
  /** What the bot said outside the agent's session: answers to commands. */
  notices: string[];
  /** The agent's reply; the page only needs it when the turn is not in the topic's transcript. */
  reply?: string;
}

export interface SendTarget {
  key: string;
  chatId: number;
  threadId?: number;
}

export interface SendHooks {
  onState: (state: Exclude<SendState, "sending" | "done">, error?: string) => void;
  onNotice: (text: string) => void;
  onReply: (text: string) => void;
}

/** Resolves when the message has been dealt with completely (the turn is over). */
export type DeliverMessage = (target: SendTarget, text: string, id: string, hooks: SendHooks) => Promise<void>;

export interface SendDeps {
  /** settings.telegram is usable: a token and somebody allowed to talk to the bot. */
  enabled: boolean;
  findTarget: (key: unknown) => Promise<SendTarget | null>;
  deliver?: DeliverMessage;
}

export type SendResult =
  | { status: 200 | 202 | 409 | 502; body: { ok: boolean; duplicate?: boolean; error?: string; send: TopicSend } }
  | { status: 400 | 404 | 409 | 503; body: { ok: false; error: string } };

/** The Telegram handler refuses a longer message. */
export const MAX_SEND_CHARS = MAX_USER_TEXT_CHARS;
const ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/** How long a request waits for the message to be taken or refused before it answers "sending". */
const SETTLE_MS = 15_000;
/** Finished messages are remembered this long; that is also how long a repeated id is recognised. */
const KEEP_MS = 60 * 60_000;
const MAX_RECORDS = 1000;
/** The part of them that travels with every poll of a topic. */
const SHOW_MS = 10 * 60_000;
const SHOW_MAX = 20;
const MAX_NOTICE_CHARS = 20_000;

interface SendRecord {
  key: string;
  send: TopicSend;
  updatedAt: number;
  /** Resolves once the state is no longer "sending". */
  settled: Promise<void>;
}

const records = new Map<string, SendRecord>();

function isFinal(state: SendState): boolean {
  return state !== "sending" && state !== "queued" && state !== "working";
}

function prune(now: number): void {
  for (const [id, r] of records) {
    if (isFinal(r.send.state) && (now - r.updatedAt > KEEP_MS || records.size > MAX_RECORDS)) records.delete(id);
  }
}

export function _resetTopicSendsForTests(): void {
  records.clear();
}

/** Messages sent to a topic from the page that the page may still have to show, oldest first. */
export function listTopicSends(key: string, now: number = Date.now()): TopicSend[] {
  prune(now);
  const out: TopicSend[] = [];
  for (const r of records.values()) {
    if (r.key !== key || (isFinal(r.send.state) && now - r.updatedAt > SHOW_MS)) continue;
    out.push({ ...r.send, notices: [...r.send.notices] });
  }
  return out.slice(-SHOW_MAX);
}

function answer(record: SendRecord, duplicate: boolean): SendResult {
  const send = { ...record.send, notices: [...record.send.notices] };
  const extra = duplicate ? { duplicate: true } : {};
  if (send.state === "busy") return { status: 409, body: { ok: false, ...extra, error: send.error, send } };
  if (send.state === "failed") return { status: 502, body: { ok: false, ...extra, error: send.error, send } };
  return { status: isFinal(send.state) ? 200 : 202, body: { ok: true, ...extra, send } };
}

/** POST /api/topics/send. `body` is the parsed request: `{ key, id, text }`. */
export async function sendToTopic(body: unknown, deps: SendDeps, settleMs = SETTLE_MS): Promise<SendResult> {
  const b = body && typeof body === "object" ? (body as Record<string, unknown>) : {};
  const { id } = b;
  if (typeof id !== "string" || !ID_RE.test(id)) return { status: 400, body: { ok: false, error: "invalid id" } };
  if (typeof b.text !== "string" || !b.text.trim()) return { status: 400, body: { ok: false, error: "message is empty" } };
  const text = b.text.replace(/\r\n?/g, "\n").trim();
  if (text.length > MAX_SEND_CHARS) {
    return { status: 400, body: { ok: false, error: `message is too long (${text.length} characters, at most ${MAX_SEND_CHARS}). Send the text as a file in Telegram instead.` } };
  }
  if (!deps.enabled || !deps.deliver) return { status: 503, body: { ok: false, error: "Telegram is not configured" } };
  const target = await deps.findTarget(b.key);
  if (!target) return { status: 404, body: { ok: false, error: "unknown topic" } };

  // No await between this check and records.set: two requests with one id cannot both get past it.
  const waitFor = async (r: SendRecord) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([r.settled, new Promise<void>((resolve) => { timer = setTimeout(resolve, settleMs); })]);
    clearTimeout(timer);
  };
  const known = records.get(id);
  if (known) {
    if (known.key !== target.key || known.send.text !== text) {
      return { status: 409, body: { ok: false, error: "this id was used for another message" } };
    }
    await waitFor(known);
    return answer(known, true);
  }
  prune(Date.now());

  let settle = () => {};
  const record: SendRecord = {
    key: target.key,
    send: { id, state: "sending", text, createdAt: Date.now(), notices: [] },
    updatedAt: Date.now(),
    settled: new Promise<void>((resolve) => { settle = resolve; }),
  };
  records.set(id, record);
  const setState = (state: SendState, error?: string) => {
    if (isFinal(record.send.state)) return;
    record.send.state = state;
    if (state !== "busy" && state !== "failed") record.send.accepted = true;
    if (error) record.send.error = error.slice(0, MAX_NOTICE_CHARS);
    record.updatedAt = Date.now();
    settle();
  };
  void deps
    .deliver(target, text, id, {
      onState: setState,
      onNotice: (t) => { if (t.trim() && record.send.notices.length < 50) record.send.notices.push(t.slice(0, MAX_NOTICE_CHARS)); },
      onReply: (t) => { record.send.reply = t.slice(0, MAX_NOTICE_CHARS); },
    })
    .then(
      () => setState("done"),
      (err) => {
        console.error(`[Web] sending to a topic failed: ${err instanceof Error ? err.message : err}`);
        setState("failed", "Something went wrong while handling the message.");
      },
    );
  await waitFor(record);
  return answer(record, false);
}
