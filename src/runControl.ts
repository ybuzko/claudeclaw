/**
 * Stopping a turn that is executing. The runner opens a control per run, under the run's id in
 * src/liveRuns.ts, and attaches each process the run starts; the web UI stops the run by that id.
 */
import { clearInterrupted, markInterrupted } from "./interrupted";

/** How long Claude gets to end by itself after SIGINT. It takes one to two seconds. */
export const STOP_GRACE_MS = 5000;
/** After a stopped process is gone: time for the rest of its output to be read. */
const STOP_SETTLE_MS = 500;

type Signal = "SIGINT" | "SIGTERM" | "SIGKILL";

export interface StoppableProc {
  kill: (signal: Signal) => unknown;
  exited: Promise<unknown>;
  readonly exitCode: number | null;
}

/** Give a timed-out child a bounded chance to flush its transcript before reading usage. */
export async function terminateAndWaitForExit(
  proc: { kill: (signal: "SIGTERM" | "SIGKILL") => unknown; exited: Promise<unknown> },
  graceMs = 5000,
  settleMs = 500,
): Promise<boolean> {
  try { proc.kill("SIGTERM"); } catch {}
  let graceTimer: ReturnType<typeof setTimeout> | undefined;
  const exited = proc.exited.then(() => true, () => true);
  const endedDuringGrace = await Promise.race([
    exited,
    new Promise<false>((resolve) => {
      graceTimer = setTimeout(() => {
        try { proc.kill("SIGKILL"); } catch {}
        resolve(false);
      }, graceMs);
    }),
  ]);
  if (graceTimer) clearTimeout(graceTimer);
  if (endedDuringGrace) return true;
  return exitsWithin(proc, settleMs);
}

async function exitsWithin(proc: { exited: Promise<unknown> }, ms: number): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const ended = await Promise.race([
    proc.exited.then(() => true, () => true),
    new Promise<false>((resolve) => { timer = setTimeout(() => resolve(false), ms); }),
  ]);
  clearTimeout(timer);
  return ended;
}

export class RunControl {
  /** Set once and for good: from then on the run starts no process and reports "stopped". */
  stopping = false;
  /** The run's last process has ended and nothing will be retried: too late to stop it. */
  over = false;
  /** Resolves when the process of a stopped run is gone, even if something keeps its output open. */
  readonly gone: Promise<void>;
  private resolveGone = () => {};
  private proc: StoppableProc | null = null;
  private sessionId: string | undefined;
  private reported: string | undefined;
  private succeeded = false;

  constructor(private readonly graceMs = STOP_GRACE_MS) {
    this.gone = new Promise((resolve) => { this.resolveGone = resolve; });
  }

  /** The run started a process, which resumes `sessionId` if given. */
  attach(proc: StoppableProc, sessionId?: string): void {
    this.proc = proc;
    this.sessionId = sessionId;
    this.reported = undefined;
    this.succeeded = false;
  }

  /** The process reported its session: the prompt has arrived there. */
  started(sessionId: string): void {
    if (this.reported === sessionId) return;
    this.reported = this.sessionId = sessionId;
    if (this.stopping) markInterrupted(sessionId);
    else clearInterrupted(sessionId);
  }

  /** The process reported a final result. It may still be waiting for background work. */
  finished(ok: boolean): void {
    this.succeeded = ok;
  }

  /** Returns false when there is nothing left to stop. */
  stop(): boolean {
    if (this.over || this.stopping) return false;
    if (this.proc && this.proc.exitCode === 0 && this.succeeded) return false;
    this.stopping = true;
    if (this.proc && this.sessionId) markInterrupted(this.sessionId);
    void this.end();
    return true;
  }

  private async end(): Promise<void> {
    const { proc } = this;
    if (proc) {
      try { proc.kill("SIGINT"); } catch {}
      if (!(await exitsWithin(proc, this.graceMs))) await terminateAndWaitForExit(proc);
      await Bun.sleep(STOP_SETTLE_MS);
    }
    this.resolveGone();
  }
}

const controls = new Map<string, RunControl>();

export function openRunControl(runId: string): RunControl {
  const control = new RunControl();
  controls.set(runId, control);
  return control;
}

export function closeRunControl(runId: string): void {
  controls.delete(runId);
}

/** Undefined when the run has ended, or is of a kind that cannot be stopped. */
export function getRunControl(runId: string): RunControl | undefined {
  return controls.get(runId);
}

