import { beforeEach, describe, expect, it } from "bun:test";
import { chmod, mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  LIVE_RUN_GRACE_MS,
  _resetLiveRunsForTests,
  beginLiveRun,
  classifyRunKind,
  endLiveRun,
  getLiveRun,
  listLiveRuns,
  updateLiveRun,
} from "../src/liveRuns";

const SID_A = "aaaaaaaa-1111-4222-8333-444444444444";
const SID_B = "bbbbbbbb-1111-4222-8333-444444444444";

describe("liveRuns registry", () => {
  beforeEach(() => _resetLiveRunsForTests());

  it("registers a run and lists it with the fields it was given", () => {
    const id = beginLiveRun({
      kind: "telegram", name: "telegram", threadId: "tg:1:2", agentName: "scout",
      model: "opus", sessionId: SID_A, cwd: "/work", startedAt: 1000,
    });
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    expect(listLiveRuns()).toEqual([{
      id, kind: "telegram", name: "telegram", threadId: "tg:1:2", agentName: "scout",
      model: "opus", sessionId: SID_A, cwd: "/work", startedAt: 1000,
    }]);
  });

  it("omits optional fields that are unknown and defaults startedAt to now", () => {
    const before = Date.now();
    const id = beginLiveRun({ kind: "heartbeat", name: "heartbeat", model: "", cwd: "/work" });
    const run = getLiveRun(id)!;
    expect(run.startedAt).toBeGreaterThanOrEqual(before);
    expect(run.startedAt).toBeLessThanOrEqual(Date.now());
    expect("sessionId" in run).toBe(false);
    expect("threadId" in run).toBe(false);
    expect("agentName" in run).toBe(false);
    expect("endedAt" in run).toBe(false);
  });

  it("patches model, sessionId and cwd, ignoring undefined values", () => {
    const id = beginLiveRun({ kind: "job", name: "nightly", model: "sonnet", cwd: "/work" });
    updateLiveRun(id, { sessionId: SID_A });
    expect(getLiveRun(id)).toMatchObject({ model: "sonnet", sessionId: SID_A, cwd: "/work" });
    updateLiveRun(id, { model: "haiku", sessionId: undefined, cwd: undefined });
    expect(getLiveRun(id)).toMatchObject({ model: "haiku", sessionId: SID_A, cwd: "/work" });
    updateLiveRun(id, { sessionId: SID_B, cwd: "/agents/x" });
    expect(getLiveRun(id)).toMatchObject({ model: "haiku", sessionId: SID_B, cwd: "/agents/x" });
    // A model may legitimately become "" (CLI default); an empty session id / cwd is not a value.
    updateLiveRun(id, { model: "", sessionId: "", cwd: "" });
    expect(getLiveRun(id)).toMatchObject({ model: "", sessionId: SID_B, cwd: "/agents/x" });
  });

  it("treats unknown and undefined ids as no-ops", () => {
    const id = beginLiveRun({ kind: "other", name: "trigger", model: "", cwd: "/work" });
    expect(() => updateLiveRun(undefined, { model: "x" })).not.toThrow();
    expect(() => updateLiveRun("nope", { model: "x" })).not.toThrow();
    expect(() => endLiveRun(undefined)).not.toThrow();
    expect(() => endLiveRun("nope")).not.toThrow();
    expect(getLiveRun("nope")).toBeNull();
    expect(listLiveRuns().map((r) => r.id)).toEqual([id]);
    expect(getLiveRun(id)!.model).toBe("");
  });

  it("lists in-flight runs only, oldest first, keeping registration order on ties", () => {
    const late = beginLiveRun({ kind: "job", name: "late", model: "", cwd: "/w", startedAt: 300 });
    const early = beginLiveRun({ kind: "job", name: "early", model: "", cwd: "/w", startedAt: 100 });
    const tieA = beginLiveRun({ kind: "job", name: "tie-a", model: "", cwd: "/w", startedAt: 200 });
    const tieB = beginLiveRun({ kind: "job", name: "tie-b", model: "", cwd: "/w", startedAt: 200 });
    expect(listLiveRuns().map((r) => r.id)).toEqual([early, tieA, tieB, late]);
    endLiveRun(tieA);
    expect(listLiveRuns().map((r) => r.id)).toEqual([early, tieB, late]);
  });

  it("returns copies, never references to registry state", () => {
    const id = beginLiveRun({ kind: "chat", name: "chat", model: "opus", cwd: "/w" });
    const listed = listLiveRuns()[0];
    listed.model = "tampered";
    listed.sessionId = SID_A;
    const got = getLiveRun(id)!;
    got.cwd = "/tampered";
    expect(getLiveRun(id)).toMatchObject({ model: "opus", cwd: "/w" });
    expect(getLiveRun(id)!.sessionId).toBeUndefined();
    expect(listLiveRuns()[0]).not.toBe(listLiveRuns()[0]);
  });

  it("keeps an ended run resolvable for the grace period, then prunes it", () => {
    const t0 = 1_000_000;
    const id = beginLiveRun({ kind: "telegram", name: "telegram", model: "", cwd: "/w", startedAt: t0 });
    endLiveRun(id, t0 + 50);

    expect(listLiveRuns(t0 + 51)).toEqual([]);
    expect(getLiveRun(id, t0 + 51)).toMatchObject({ id, endedAt: t0 + 50 });
    expect(getLiveRun(id, t0 + 50 + LIVE_RUN_GRACE_MS - 1)).not.toBeNull();

    expect(getLiveRun(id, t0 + 50 + LIVE_RUN_GRACE_MS)).toBeNull();
    // Pruned for good: an earlier clock reading does not bring it back.
    expect(getLiveRun(id, t0 + 51)).toBeNull();
  });

  it("uses a five minute grace period", () => {
    expect(LIVE_RUN_GRACE_MS).toBe(5 * 60_000);
  });

  it("keeps the first end time and still accepts late patches during the grace period", () => {
    const id = beginLiveRun({ kind: "fork", name: "fork", model: "haiku", cwd: "/w", startedAt: 10 });
    endLiveRun(id, 100);
    endLiveRun(id, 200);
    updateLiveRun(id, { sessionId: SID_A });
    expect(getLiveRun(id, 300)).toMatchObject({ endedAt: 100, sessionId: SID_A });
  });

  it("prunes expired entries from any access path without touching live ones", () => {
    const live = beginLiveRun({ kind: "job", name: "long", model: "", cwd: "/w", startedAt: 1 });
    const done = beginLiveRun({ kind: "job", name: "short", model: "", cwd: "/w", startedAt: 2 });
    endLiveRun(done, 10);
    // A run that never ends is never pruned, however old it is.
    expect(listLiveRuns(10 + LIVE_RUN_GRACE_MS * 100).map((r) => r.id)).toEqual([live]);
    expect(getLiveRun(done, 11)).toBeNull();
  });
});

describe("classifyRunKind", () => {
  const table: Array<[name: string, threadId: string | undefined, kind: string]> = [
    // Chat surfaces: the run name is the surface, with or without a thread key.
    ["telegram", "tg:-100123:45", "telegram"],
    ["telegram", "tg:-100123", "telegram"],
    ["telegram", undefined, "telegram"],
    ["discord", "1234567890", "discord"],
    ["discord", undefined, "discord"],
    ["slack", "slack:C1:1700000000.1", "slack"],
    ["slack", undefined, "slack"],
    // Daemon-internal runs on the global queue.
    ["heartbeat", undefined, "heartbeat"],
    ["chat", undefined, "chat"],
    ["fork", undefined, "fork"],
    ["compact", undefined, "compact"],
    // /api/inject: global session or any thread's queue.
    ["inject", undefined, "inject"],
    ["inject", "tg:-100123:45", "inject"],
    // Cron jobs: thread key is the job name, or agent:<agent>.
    ["nightly-report", "nightly-report", "job"],
    ["nightly-report", "agent:scout", "job"],
    ["telegram", "telegram", "job"],
    ["heartbeat", "agent:scout", "job"],
    // Everything else.
    ["trigger", undefined, "other"],
    ["prompt", undefined, "other"],
    ["send", undefined, "other"],
    ["bootstrap", undefined, "other"],
    ["nightly-report", undefined, "other"],
    ["", undefined, "other"],
    ["Telegram", "", "telegram"],
  ];

  for (const [name, threadId, kind] of table) {
    it(`${JSON.stringify(name)} / ${JSON.stringify(threadId)} → ${kind}`, () => {
      expect(classifyRunKind(name, threadId)).toBe(kind);
    });
  }
});

describe("runner integration (fake claude CLI)", () => {
  it("lists a run while it is in flight, fills its session id from the stream, and drops it after", async () => {
    // Runner and session-manager paths are fixed at import time, so run them in a
    // child process whose cwd, HOME, config directory, and CLI are all isolated.
    const root = await mkdtemp(path.join(tmpdir(), "claudeclaw-live-runs-"));
    const workspace = path.join(root, "project");
    const bin = path.join(root, "bin");
    const fakeClaude = path.join(bin, "claude");
    const harness = path.join(root, "harness.ts");
    const sessionId = "11111111-2222-4333-8444-555555555555";
    try {
      await mkdir(path.join(workspace, ".claude", "claudeclaw"), { recursive: true });
      await mkdir(bin);
      await writeFile(path.join(workspace, ".claude", "claudeclaw", "settings.json"), "{}\n");
      // Emits the init event, then waits for the harness to release it, so the
      // "in flight" observations cannot race the process exiting.
      await writeFile(fakeClaude, `#!/usr/bin/env bun
import { existsSync } from "node:fs";
import { join } from "node:path";
const sid = ${JSON.stringify(sessionId)};
const at = process.argv.indexOf("--model");
console.log(JSON.stringify({ type: "system", subtype: "init", session_id: sid }));
const release = join(process.cwd(), "release");
for (let i = 0; i < 400 && !existsSync(release); i++) await Bun.sleep(25);
console.log(JSON.stringify({ type: "result", session_id: sid, result: "done " + (at >= 0 ? process.argv[at + 1] : "") }));
`);
      await chmod(fakeClaude, 0o755);
      await writeFile(harness, `
import { runUserMessage, isThreadBusy } from ${JSON.stringify(new URL("../src/runner.ts", import.meta.url).href)};
import { listLiveRuns, getLiveRun } from ${JSON.stringify(new URL("../src/liveRuns.ts", import.meta.url).href)};
import { loadSettings } from ${JSON.stringify(new URL("../src/config.ts", import.meta.url).href)};

await loadSettings();
const thread = "tg:-100:7";
const before = listLiveRuns();
const first = runUserMessage("telegram", "first", thread, undefined, undefined, undefined, "test-model");
const second = runUserMessage("telegram", "second", thread);

const waitFor = async (pred: () => boolean) => {
  for (let i = 0; i < 400 && !pred(); i++) await Bun.sleep(25);
  if (!pred()) throw new Error("condition not reached");
};
await waitFor(() => listLiveRuns().length > 0);
const atStart = listLiveRuns();
await waitFor(() => Boolean(listLiveRuns()[0]?.sessionId));
const withSession = listLiveRuns();
const busy = isThreadBusy(thread);

await Bun.write("release", "go");
const results = await Promise.all([first, second]);
const after = listLiveRuns();
const ended = getLiveRun(withSession[0].id);
await Bun.write("out.json", JSON.stringify({
  before, atStart, withSession, busy, after, ended, cwd: process.cwd(),
  results: results.map((r) => ({ stdout: r.stdout, exitCode: r.exitCode })),
}));
`);

      const proc = Bun.spawn([process.execPath, harness], {
        cwd: workspace,
        env: {
          ...process.env,
          HOME: root,
          XDG_CONFIG_HOME: path.join(root, "xdg"),
          CLAUDE_CONFIG_DIR: path.join(root, "claude-config"),
          PATH: `${bin}${path.delimiter}${path.dirname(process.execPath)}${path.delimiter}${process.env.PATH ?? ""}`,
        },
        stdout: "pipe",
        stderr: "pipe",
      });
      const [stdout, stderr, exitCode] = await Promise.all([
        new Response(proc.stdout).text(),
        new Response(proc.stderr).text(),
        proc.exited,
      ]);
      expect(`${exitCode}\n${exitCode === 0 ? "" : stdout + stderr}`).toBe("0\n");

      const out = JSON.parse(await readFile(path.join(workspace, "out.json"), "utf8"));
      expect(out.before).toEqual([]);

      // Only the executing turn is listed; the second one is still queued behind it.
      expect(out.atStart).toHaveLength(1);
      expect(out.atStart[0]).toMatchObject({
        kind: "telegram", name: "telegram", threadId: "tg:-100:7", model: "test-model", cwd: out.cwd,
      });
      expect(out.atStart[0].endedAt).toBeUndefined();
      expect(typeof out.atStart[0].startedAt).toBe("number");

      expect(out.withSession).toHaveLength(1);
      expect(out.withSession[0].id).toBe(out.atStart[0].id);
      expect(out.withSession[0].sessionId).toBe(sessionId);
      expect(out.busy).toBe(true);

      // Run behaviour is unchanged: both turns complete, the override reaches the CLI.
      expect(out.results[0]).toEqual({ stdout: "done test-model", exitCode: 0 });
      expect(out.results[1].exitCode).toBe(0);

      expect(out.after).toEqual([]);
      expect(out.ended).toMatchObject({ id: out.atStart[0].id, sessionId });
      expect(typeof out.ended.endedAt).toBe("number");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }, 30_000);
});
