/**
 * Stopping a topic's turn and cancelling messages that wait in it.
 *
 * Both are synchronous from the check to the last change, so no turn can start in between.
 * Every request carries an id made up by the page; repeating one (because its answer got lost)
 * returns the first answer and does nothing, so returned texts cannot get lost on the way.
 */
import { getLiveRun } from "../../liveRuns";
import { findTicket, waitingTickets, type Ticket } from "../../turnQueue";
import { parseLiveRef } from "./live";
import { SESSION_ID_RE } from "./liveTypes";
import { parseTopicKey, runTopicKey, stopControlOf } from "./topics";

export interface StopAnswer {
  ok: true;
  /** "ended": the run was over already; nothing was stopped and nothing cancelled. "already": it is being stopped. */
  result: "stopping" | "already" | "ended";
  /** Messages cancelled along with it. */
  cancelled: number;
  /** The owner's texts among them, in queue order, for the message box. */
  texts: string[];
}

export interface CancelAnswer {
  ok: true;
  /** "started": too late, `run` is working on it. "gone": it is not waiting any more. */
  result: "cancelled" | "started" | "gone";
  texts: string[];
  run?: string;
}

export type ControlResult<T> = { status: 200; body: T } | { status: 400; body: { ok: false; error: string } };

/** Answers are kept as long as a page may still ask for them again. */
const KEEP_MS = 60 * 60_000;
const answers = new Map<string, { at: number; body: StopAnswer | CancelAnswer }>();

function once<T extends StopAnswer | CancelAnswer>(id: string, act: () => T): ControlResult<T> {
  const now = Date.now();
  for (const [known, a] of answers) if (now - a.at > KEEP_MS) answers.delete(known);
  const body = (answers.get(id)?.body as T | undefined) ?? act();
  if (!answers.has(id)) answers.set(id, { at: now, body });
  return { status: 200, body };
}

const bad = (error: string) => ({ status: 400 as const, body: { ok: false as const, error } });

/** What goes back into the owner's message box. */
function returnedTexts(tickets: Ticket[]): string[] {
  return tickets
    .filter((t) => t.origin.mine && t.origin.typed !== false && t.origin.text.trim())
    .map((t) => t.origin.text);
}

function parse(body: unknown): { key: string; id: string; rest: Record<string, unknown> } | null {
  const b = body && typeof body === "object" ? (body as Record<string, unknown>) : {};
  const key = parseTopicKey(b.key)?.key;
  if (!key || typeof b.id !== "string" || !SESSION_ID_RE.test(b.id)) return null;
  return { key, id: b.id, rest: b };
}

/** POST /api/topics/stop: `{ key, id, run }`, with the run's ref as the page showed it. */
export function stopTopic(body: unknown): ControlResult<StopAnswer> {
  const req = parse(body);
  const ref = parseLiveRef(req?.rest.run);
  if (!req || ref?.type !== "run") return bad("invalid request");
  return once(`stop:${req.id}`, () => {
    const run = getLiveRun(ref.id);
    const control = run && run.endedAt === undefined && runTopicKey(run) === req.key ? stopControlOf(run) : undefined;
    if (control?.stopping) return { ok: true, result: "already", cancelled: 0, texts: [] };
    if (!control?.stop()) return { ok: true, result: "ended", cancelled: 0, texts: [] };
    const cancelled = waitingTickets().filter((t) => runTopicKey(t.place) === req.key && t.cancel());
    return { ok: true, result: "stopping", cancelled: cancelled.length, texts: returnedTexts(cancelled) };
  });
}

/** POST /api/topics/cancel: `{ key, id, entry }`, with the id of a waiting entry. */
export function cancelInTopic(body: unknown): ControlResult<CancelAnswer> {
  const req = parse(body);
  if (!req || typeof req.rest.entry !== "string") return bad("invalid request");
  const entry = req.rest.entry;
  if (findTicket(entry)?.origin.person === false) return bad("only a person's message can be cancelled");
  return once(`cancel:${req.id}`, () => {
    const ticket = findTicket(entry);
    if (!ticket || runTopicKey(ticket.place) !== req.key) return { ok: true, result: "gone", texts: [] };
    if (ticket.cancel()) return { ok: true, result: "cancelled", texts: returnedTexts([ticket]) };
    if (ticket.state === "started" && ticket.runId) return { ok: true, result: "started", texts: [], run: `run:${ticket.runId}` };
    return { ok: true, result: "gone", texts: [] };
  });
}
