/**
 * The runner's queues, and everything that is waiting to become a turn.
 *
 * A thread's turns run one after another; threads run in parallel; whatever has no thread shares
 * one queue. A ticket stands for one future turn from the moment its message is accepted (it may
 * still be downloading a photo or transcribing) until the turn starts. Until then it can be
 * cancelled. Starting and cancelling are both a synchronous change of `state`, so only one wins.
 */

export interface TicketOrigin {
  /** Written by a person: can be cancelled. Everything else runs by itself: jobs, wakes, heartbeats. */
  person: boolean;
  /** People only: where it was written. */
  source?: "telegram" | "web";
  /** Written by the person the web page belongs to. */
  mine?: boolean;
  sender?: string;
  /** What was typed (the caption, for an attachment), or an automatic turn's whole prompt. */
  text: string;
  /** False: `text` only describes the entry, nobody typed it. */
  typed?: boolean;
  attachments?: string[];
  /** Sent from a topic on the web page: the id the page gave the message. */
  webId?: string;
  /** The run name, e.g. "heartbeat" or a job's name. */
  name?: string;
}

/** Where a turn runs; decides its queue and the topic it is shown in. */
export interface TicketPlace {
  threadId?: string;
  agentName?: string;
}

export class Ticket {
  readonly id = crypto.randomUUID();
  readonly createdAt = Date.now();
  state: "preparing" | "queued" | "started" | "cancelled" | "closed" = "preparing";
  /** Set when the turn starts: its id in src/liveRuns.ts. */
  runId?: string;
  readonly whenCancelled: Promise<void>;
  private resolveCancelled = () => {};

  constructor(readonly place: TicketPlace, readonly origin: TicketOrigin) {
    this.whenCancelled = new Promise((resolve) => { this.resolveCancelled = resolve; });
  }

  get waiting(): boolean {
    return this.state === "preparing" || this.state === "queued";
  }

  get cancelled(): boolean {
    return this.state === "cancelled";
  }

  /** True when this call cancelled it: the turn will not start. */
  cancel(): boolean {
    if (!this.waiting || !this.origin.person) return false;
    this.state = "cancelled";
    tickets.delete(this);
    this.resolveCancelled();
    return true;
  }

  /** The message has been dealt with, one way or another. */
  close(): void {
    if (!this.cancelled) this.state = "closed";
    tickets.delete(this);
  }
}

/** Waiting and running, in the order they were queued; what is not queued yet comes in at the end. */
const tickets = new Set<Ticket>();

export function openTicket(place: TicketPlace, origin: TicketOrigin): Ticket {
  const ticket = new Ticket(place, origin);
  tickets.add(ticket);
  return ticket;
}

/** What waits, in the order it will run. A message still being prepared can only queue up behind the rest. */
export function waitingTickets(): Ticket[] {
  const all = [...tickets];
  return [...all.filter((t) => t.state === "queued"), ...all.filter((t) => t.state === "preparing")];
}

export function findTicket(id: string): Ticket | undefined {
  for (const t of tickets) if (t.id === id) return t;
  return undefined;
}

/** Queue key → end of the queue. Settled promises only, so earlier results are not kept in memory. */
const tails = new Map<string, Promise<void>>();

/** Runs `fn` when it is the ticket's turn. Resolves with `cancelled()` as soon as the ticket is cancelled. */
export function enqueue<T>(ticket: Ticket, fn: () => Promise<T>, cancelled: () => T): Promise<T> {
  if (ticket.cancelled) return Promise.resolve(cancelled());
  ticket.state = "queued";
  // Behind everything queued before it, whenever its message arrived.
  tickets.delete(ticket);
  tickets.add(ticket);
  const start = async (): Promise<T> => {
    if (ticket.cancelled) return cancelled();
    ticket.state = "started";
    try {
      return await fn();
    } finally {
      ticket.close();
    }
  };
  const key = ticket.place.threadId ?? "";
  const task = (tails.get(key) ?? Promise.resolve()).then(start);
  tails.set(key, task.then(() => {}, () => {}));
  return Promise.race([task, ticket.whenCancelled.then(cancelled)]);
}
