import { describe, expect, test } from "bun:test";
import { enqueue, findTicket, openTicket, waitingTickets, type Ticket } from "../src/turnQueue";
import { RunControl } from "../src/runControl";

const person = (threadId: string, text = "x"): Ticket => openTicket({ threadId }, { person: true, text });
const waitingIn = (threadId: string) => waitingTickets().filter((t) => t.place.threadId === threadId).map((t) => t.origin.text);

/** A turn that runs until told to end. */
function turn(log: string[], name: string) {
  let end = () => {};
  const over = new Promise<void>((resolve) => { end = resolve; });
  return { end: () => end(), fn: async () => { log.push(name); await over; return name; } };
}

describe("turn queue", () => {
  test("a cancelled entry never runs, answers at once, and neither blocks nor reorders the others", async () => {
    const log: string[] = [];
    const a = turn(log, "a");
    const first = enqueue(person("t1", "a"), a.fn, () => "cancelled");
    const [b, c, d] = ["b", "c", "d"].map((t) => person("t1", t));
    const rest = [b, c, d].map((t) => enqueue(t, async () => { log.push(t.origin.text); return "ran"; }, () => "cancelled"));
    await Bun.sleep(1);
    expect(waitingIn("t1")).toEqual(["b", "c", "d"]);
    expect(c.cancel()).toBe(true);
    expect(await rest[1]).toBe("cancelled"); // "a" is still running
    expect(waitingIn("t1")).toEqual(["b", "d"]);
    a.end();
    expect(await Promise.all([first, ...rest])).toEqual(["a", "ran", "cancelled", "ran"]);
    expect(log).toEqual(["a", "b", "d"]);
    expect(waitingIn("t1")).toEqual([]);
  });

  test("cancel against start: whatever the timing, exactly one of them wins", async () => {
    const outcomes = new Set<string>();
    for (let ticks = 0; ticks < 12; ticks++) {
      const log: string[] = [];
      const a = turn(log, "a");
      const first = enqueue(person("race"), a.fn, () => "cancelled");
      const b = person("race");
      const second = enqueue(b, async () => { log.push("b"); return "ran"; }, () => "cancelled");
      await Bun.sleep(0);
      a.end();
      for (let i = 0; i < ticks; i++) await Promise.resolve();
      const won = b.cancel();
      expect(await second).toBe(won ? "cancelled" : "ran");
      await first;
      await Bun.sleep(0);
      expect(log.includes("b")).toBe(!won);
      outcomes.add(won ? "cancel" : "start");
    }
    expect([...outcomes].sort()).toEqual(["cancel", "start"]); // both sides of the race were covered
  });

  test("a message still being prepared is listed last, can be cancelled, and then is not queued at all", async () => {
    const log: string[] = [];
    const a = turn(log, "a");
    const first = enqueue(person("t2", "a"), a.fn, () => "");
    const photo = person("t2", "photo");
    const text = person("t2", "text");
    const queued = enqueue(text, async () => { log.push("text"); return "ran"; }, () => "cancelled");
    await Bun.sleep(0);
    expect(waitingIn("t2")).toEqual(["text", "photo"]);
    expect(photo.cancel()).toBe(true);
    expect(photo.cancel()).toBe(false);
    expect(await enqueue(photo, async () => { log.push("photo"); return "ran"; }, () => "cancelled")).toBe("cancelled");
    a.end();
    await Promise.all([first, queued]);
    expect(log).toEqual(["a", "text"]);
  });

  test("automatic entries cannot be cancelled; a failing turn does not stop the queue; threads are independent", async () => {
    const auto = openTicket({ threadId: "t3" }, { person: false, name: "inject", text: "wake" });
    expect(auto.cancel()).toBe(false);
    const failing = enqueue(auto, async () => { throw new Error("no"); }, () => "");
    const next = enqueue(person("t3"), async () => "ran", () => "");
    expect(await failing.catch((e) => e.message)).toBe("no");
    expect(await next).toBe("ran");
    const hang = turn([], "hang");
    const held = enqueue(person("t4"), hang.fn, () => "");
    expect(await enqueue(person("t5"), async () => "free", () => "")).toBe("free");
    hang.end();
    await held;
    expect(findTicket(auto.id)).toBeUndefined();
  });
});

describe("stopping a process", () => {
  /** A process that dies of one signal only. */
  function fakeProc(diesOf: string) {
    let exit = () => {};
    const p = {
      signals: [] as string[], exitCode: null as number | null,
      exited: new Promise<void>((resolve) => { exit = resolve; }),
      kill(signal: string) { p.signals.push(signal); if (signal === diesOf) { p.exitCode = 0; exit(); } },
    };
    return p;
  }

  test("SIGINT, and only for a process that ignores it SIGTERM after the grace period", async () => {
    const polite = fakeProc("SIGINT");
    const one = new RunControl(50);
    one.attach(polite);
    expect(one.stop()).toBe(true);
    expect(one.stop()).toBe(false); // a second press
    await one.gone;
    expect(polite.signals).toEqual(["SIGINT"]);

    const deaf = fakeProc("SIGTERM");
    const two = new RunControl(50);
    two.attach(deaf);
    two.stop();
    await Bun.sleep(10);
    expect(deaf.signals).toEqual(["SIGINT"]);
    await two.gone;
    expect(deaf.signals).toEqual(["SIGINT", "SIGTERM"]);
  });

  test("nothing to stop once the run has done its last work", () => {
    const over = new RunControl();
    over.over = true;
    expect(over.stop()).toBe(false);
    const done = new RunControl();
    const proc = fakeProc("SIGINT");
    done.attach(proc);
    done.finished(true);
    proc.exitCode = 0;
    expect(done.stop()).toBe(false);
    expect(proc.signals).toEqual([]);
  });
});
