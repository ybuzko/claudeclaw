import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  getLongjob,
  listLongjobs,
  longjobStateDir,
  matchLongjobSession,
  parseRunScript,
  parseStatus,
  resetLongjobCaches,
  type SystemdProbe,
} from "../src/ui/services/longjobs";

const SID_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const SID_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const SID_C = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";

const NOW = Date.parse("2026-12-21T20:00:00-08:00");
const MIN = 60_000;
const HOUR = 60 * MIN;

let root = "";
let stateDir = "";
let configDir = "";
const saved: Record<string, string | undefined> = {};

const probeOf =
  (...names: string[]): SystemdProbe =>
  async () =>
    new Set(names);
const noSystemd: SystemdProbe = async () => null;

function iso(ms: number): string {
  return new Date(ms).toISOString().replace(/\.\d{3}Z$/, "+00:00");
}

function runScript(name: string, cwd: string, model = "opus", chat = "-1003804905816", thread = "2038"): string {
  const d = join(stateDir, name);
  return [
    "#!/usr/bin/env bash",
    `cd "${cwd}"`,
    `echo "started $(date -Is)" > "${d}/status"`,
    `"/home/u/.local/bin/claude" -p "$(cat "${d}/prompt.md")" --model "${model}"  --dangerously-skip-permissions \\`,
    `  --output-format text > "${d}/output.log" 2> "${d}/stderr.log"`,
    "rc=$?",
    `echo "finished $(date -Is) exit=$rc" >> "${d}/status"`,
    `TG=$(python3 -c "import json;print(json.load(open('/x/settings.json'))['telegram']['token'])" 2>/dev/null || true)`,
    'if [[ -n "$TG" ]]; then',
    `  python3 - "/x/settings.json" "${chat}" "${thread}" "$head" "${d}/output.log" <<'PY' 2>/dev/null || true`,
    "import json,sys",
    "PY",
    "fi",
    'if [[ "1" == 1 ]]; then',
    `  python3 - "/x/settings.json" "${name}" "$rc" "${d}" "tg:${chat}:${thread}" <<'PY' >> "${d}/wake.log" 2>&1 || true`,
    "import json,sys,urllib.request",
    "PY",
    "fi",
    "exit $rc",
    "",
  ].join("\n");
}

interface JobSpec {
  startedAt?: number;
  finishedAt?: number;
  exit?: number;
  cwd?: string;
  model?: string;
  prompt?: string;
  meta?: string | Record<string, unknown>;
  rawStatus?: string;
}

function makeJob(name: string, spec: JobSpec = {}): string {
  const d = join(stateDir, name);
  mkdirSync(d, { recursive: true });
  const cwd = spec.cwd ?? "/work/proj";
  writeFileSync(join(d, "run.sh"), runScript(name, cwd, spec.model));
  writeFileSync(join(d, "prompt.md"), spec.prompt ?? `prompt for ${name}\n`);
  let status = spec.rawStatus;
  if (status === undefined && spec.startedAt !== undefined) {
    status = `started ${iso(spec.startedAt)}\n`;
    if (spec.finishedAt !== undefined) status += `finished ${iso(spec.finishedAt)} exit=${spec.exit ?? 0}\n`;
  }
  if (status !== undefined) {
    const p = join(d, "status");
    writeFileSync(p, status);
    const t = (spec.finishedAt ?? spec.startedAt ?? NOW) / 1000;
    utimesSync(p, t, t);
  }
  if (spec.meta !== undefined) {
    writeFileSync(join(d, "meta.json"), typeof spec.meta === "string" ? spec.meta : JSON.stringify(spec.meta));
  }
  return d;
}

function projectDir(cwd: string): string {
  const p = join(configDir, "projects", cwd.replace(/[^a-zA-Z0-9]/g, "-"));
  mkdirSync(p, { recursive: true });
  return p;
}

function transcript(
  cwd: string,
  sid: string,
  opts: { prompt: string; ts: number; mtime?: number; lead?: string[]; queue?: boolean; user?: boolean },
): string {
  const lines: string[] = [JSON.stringify({ type: "api-request-route", route: "x" }), ...(opts.lead ?? [])];
  if (opts.queue !== false) {
    lines.push(
      JSON.stringify({
        type: "queue-operation",
        operation: "enqueue",
        timestamp: new Date(opts.ts).toISOString(),
        sessionId: sid,
        content: opts.prompt,
      }),
      JSON.stringify({ type: "queue-operation", operation: "dequeue", timestamp: new Date(opts.ts).toISOString() }),
    );
  }
  if (opts.user !== false) {
    lines.push(
      JSON.stringify({
        type: "user",
        message: { role: "user", content: opts.prompt },
        timestamp: new Date(opts.ts + 2000).toISOString(),
      }),
    );
  }
  lines.push(JSON.stringify({ type: "assistant", message: { role: "assistant", content: [{ type: "text", text: "ok" }] } }));
  const path = join(projectDir(cwd), `${sid}.jsonl`);
  writeFileSync(path, lines.join("\n") + "\n");
  const m = (opts.mtime ?? opts.ts + 60_000) / 1000;
  utimesSync(path, m, m);
  return path;
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "longjobs-test-"));
  stateDir = join(root, "state");
  configDir = join(root, "claude");
  mkdirSync(stateDir, { recursive: true });
  mkdirSync(join(configDir, "projects"), { recursive: true });
  for (const k of ["LONGJOB_STATE_DIR", "CLAUDE_CONFIG_DIR"]) saved[k] = process.env[k];
  process.env.LONGJOB_STATE_DIR = stateDir;
  process.env.CLAUDE_CONFIG_DIR = configDir;
  resetLongjobCaches();
});

afterEach(() => {
  for (const k of Object.keys(saved)) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
  rmSync(root, { recursive: true, force: true });
  resetLongjobCaches();
});

describe("longjobStateDir / availability", () => {
  test("honours LONGJOB_STATE_DIR", () => {
    expect(longjobStateDir()).toBe(stateDir);
    delete process.env.LONGJOB_STATE_DIR;
    expect(longjobStateDir().endsWith(join(".local", "state", "longjob"))).toBe(true);
  });

  test("no state dir → available:false, never probes systemd, getLongjob null", async () => {
    process.env.LONGJOB_STATE_DIR = join(root, "does-not-exist");
    let probed = 0;
    const probe: SystemdProbe = async () => {
      probed++;
      throw new Error("no systemd here");
    };
    expect(await listLongjobs({ probe })).toEqual({ available: false, running: [], finished: [] });
    expect(await getLongjob("anything", { probe })).toBeNull();
    expect(probed).toBe(0);
  });

  test("empty state dir → available:true with empty lists", async () => {
    expect(await listLongjobs({ probe: noSystemd })).toEqual({ available: true, running: [], finished: [] });
  });

  test("default probe never throws when systemctl is missing or fails", async () => {
    makeJob("lonely", { startedAt: NOW - MIN });
    const prev = process.env.LONGJOB_SYSTEMCTL;
    try {
      for (const bin of [join(root, "no-such-systemctl"), "/bin/false"]) {
        process.env.LONGJOB_SYSTEMCTL = bin;
        resetLongjobCaches();
        const res = await listLongjobs({ now: NOW });
        expect(res.available).toBe(true);
        expect(res.running.map((j) => j.name)).toEqual(["lonely"]); // fallback: started < 12h ago
      }
    } finally {
      if (prev === undefined) delete process.env.LONGJOB_SYSTEMCTL;
      else process.env.LONGJOB_SYSTEMCTL = prev;
    }
  });
});

describe("parseStatus", () => {
  test("started only", () => {
    expect(parseStatus("started 2026-12-21T19:47:40-08:00\n")).toEqual({
      startedAt: Date.parse("2026-12-21T19:47:40-08:00"),
    });
  });
  test("finished exit=0", () => {
    expect(parseStatus("started 2026-12-21T00:15:04-08:00\nfinished 2026-12-21T00:22:48-08:00 exit=0\n")).toEqual({
      startedAt: Date.parse("2026-12-21T00:15:04-08:00"),
      finishedAt: Date.parse("2026-12-21T00:22:48-08:00"),
      exitCode: 0,
    });
  });
  test("finished exit=137", () => {
    const s = parseStatus("started 2026-12-21T00:15:04+00:00\nfinished 2026-12-21T00:22:48+00:00 exit=137");
    expect(s.exitCode).toBe(137);
    expect(s.finishedAt).toBe(Date.parse("2026-12-21T00:22:48Z"));
  });
  test("garbage and empty", () => {
    expect(parseStatus("")).toEqual({});
    expect(parseStatus("\n\n")).toEqual({});
    expect(parseStatus("hello\nstarted not-a-date\nfinished nope exit=x\n\u0000\u0001")).toEqual({});
    expect(parseStatus(undefined as unknown as string)).toEqual({});
  });
});

describe("parseRunScript", () => {
  test("realistic generated script", () => {
    const text = runScript("my-job", "/home/u/work spaces/-100-2038/proj", "fable");
    expect(parseRunScript(text)).toEqual({
      cwd: "/home/u/work spaces/-100-2038/proj",
      model: "fable",
      thread: "-1003804905816:2038",
    });
  });
  test("falls back to the telegram post args when the wake line is missing", () => {
    const text = runScript("my-job", "/w", "opus", "-42", "7")
      .split("\n")
      .filter((l) => !l.includes('"tg:'))
      .join("\n");
    expect(parseRunScript(text).thread).toBe("-42:7");
  });
  test("tolerant of garbage", () => {
    expect(parseRunScript("")).toEqual({});
    expect(parseRunScript("#!/bin/sh\necho hi\n")).toEqual({});
    expect(parseRunScript(null as unknown as string)).toEqual({});
  });
});

describe("classification", () => {
  test("running vs stopped vs finished with systemd", async () => {
    makeJob("run-b", { startedAt: NOW - 10 * MIN });
    makeJob("run-a", { startedAt: NOW - 30 * MIN });
    makeJob("stopped-1", { startedAt: NOW - 90 * MIN });
    makeJob("done-ok", { startedAt: NOW - 3 * HOUR, finishedAt: NOW - 2 * HOUR, exit: 0 });
    makeJob("done-bad", { startedAt: NOW - 3 * HOUR, finishedAt: NOW - HOUR, exit: 137 });
    // finished wins even while the unit is still active (post/wake phase)
    makeJob("done-waking", { startedAt: NOW - HOUR, finishedAt: NOW - MIN, exit: 0 });

    const res = await listLongjobs({ now: NOW, probe: probeOf("run-a", "run-b", "done-waking") });
    expect(res.available).toBe(true);
    expect(res.running.map((j) => j.name)).toEqual(["run-a", "run-b"]);
    expect(res.running.every((j) => j.state === "running")).toBe(true);
    expect(res.finished.map((j) => [j.name, j.state, j.exitCode])).toEqual([
      ["done-waking", "finished", 0],
      ["done-bad", "finished", 137],
      ["stopped-1", "stopped", undefined],
      ["done-ok", "finished", 0],
    ]);
    const a = res.running[0];
    expect(a.cwd).toBe("/work/proj");
    expect(a.model).toBe("opus");
    expect(a.thread).toBe("-1003804905816:2038");
    expect(a.startedAt).toBe(NOW - 30 * MIN);
    expect(a.sessionId).toBeUndefined();
  });

  test("systemd unavailable: started <12h → running, older → stopped", async () => {
    makeJob("young", { startedAt: NOW - 11 * HOUR });
    makeJob("old", { startedAt: NOW - 13 * HOUR });
    makeJob("done", { startedAt: NOW - 2 * HOUR, finishedAt: NOW - HOUR });
    const res = await listLongjobs({ now: NOW, probe: noSystemd });
    expect(res.running.map((j) => j.name)).toEqual(["young"]);
    expect(res.finished.map((j) => [j.name, j.state])).toEqual([
      ["done", "finished"],
      ["old", "stopped"],
    ]);
    // a throwing probe behaves like an unavailable one
    resetLongjobCaches();
    const res2 = await listLongjobs({
      now: NOW,
      probe: async () => {
        throw new Error("boom");
      },
    });
    expect(res2.running.map((j) => j.name)).toEqual(["young"]);
  });

  test("probe is skipped when every job has finished", async () => {
    makeJob("done", { startedAt: NOW - 2 * HOUR, finishedAt: NOW - HOUR });
    let probed = 0;
    await listLongjobs({
      now: NOW,
      probe: async () => {
        probed++;
        return new Set();
      },
    });
    expect(probed).toBe(0);
  });

  test("garbage / missing status and junk entries do not break the listing", async () => {
    makeJob("garbage", { rawStatus: "\u0000\u0000 nonsense" });
    makeJob("nostatus");
    makeJob("ok", { startedAt: NOW - MIN });
    mkdirSync(join(stateDir, "Bad_Name"));
    writeFileSync(join(stateDir, "a-file"), "x");
    const res = await listLongjobs({ now: NOW, probe: probeOf("ok", "nostatus") });
    expect(res.running.map((j) => j.name)).toEqual(["nostatus", "ok"]);
    expect(res.finished.map((j) => j.name)).toEqual(["garbage"]); // stopped, dated by status mtime
    expect(res.finished[0].state).toBe("stopped");
  });

  test("recent window", async () => {
    makeJob("fin-recent", { startedAt: NOW - 30 * HOUR, finishedAt: NOW - 23 * HOUR });
    makeJob("fin-old", { startedAt: NOW - 30 * HOUR, finishedAt: NOW - 25 * HOUR });
    makeJob("stop-recent", { startedAt: NOW - 20 * HOUR });
    makeJob("stop-old", { startedAt: NOW - 40 * HOUR });
    const res = await listLongjobs({ now: NOW, probe: probeOf() });
    expect(res.running).toEqual([]);
    expect(res.finished.map((j) => j.name)).toEqual(["stop-recent", "fin-recent"]);
    const narrow = await listLongjobs({ now: NOW, probe: probeOf(), recentMs: 21 * HOUR });
    expect(narrow.finished.map((j) => j.name)).toEqual(["stop-recent"]);
    // outside the window is still reachable by name
    const old = await getLongjob("fin-old", { now: NOW, probe: probeOf() });
    expect(old?.state).toBe("finished");
    expect(old?.cwd).toBe("/work/proj");
  });

  test("status change is picked up despite caching", async () => {
    const d = makeJob("flip", { startedAt: NOW - 10 * MIN });
    const probe = probeOf("flip");
    expect((await listLongjobs({ now: NOW, probe })).running.map((j) => j.name)).toEqual(["flip"]);
    writeFileSync(join(d, "status"), `started ${iso(NOW - 10 * MIN)}\nfinished ${iso(NOW - MIN)} exit=3\n`);
    const res = await listLongjobs({ now: NOW, probe });
    expect(res.running).toEqual([]);
    expect(res.finished.map((j) => [j.name, j.exitCode])).toEqual([["flip", 3]]);
  });
});

describe("meta.json", () => {
  test("meta is used for session, model, cwd, thread", async () => {
    const start = NOW - 5 * MIN;
    makeJob("with-meta", {
      startedAt: start,
      meta: {
        name: "with-meta",
        sessionId: SID_A,
        model: "sonnet",
        effort: "high",
        cwd: '/odd "dir"/x',
        thread: "-5:9",
        startedAt: iso(start - 1000),
        version: 1,
      },
    });
    const job = await getLongjob("with-meta", { now: NOW, probe: probeOf("with-meta") });
    expect(job).toEqual({
      name: "with-meta",
      state: "running",
      startedAt: start,
      model: "sonnet",
      cwd: '/odd "dir"/x',
      thread: "-5:9",
      sessionId: SID_A,
      sessionSource: "meta",
    });
  });

  test("corrupt meta falls back to run.sh + matching", async () => {
    const start = NOW - 5 * MIN;
    makeJob("bad-meta", { startedAt: start, meta: "{ not json", prompt: "do the thing\n" });
    transcript("/work/proj", SID_B, { prompt: "do the thing", ts: start + 800 });
    const job = await getLongjob("bad-meta", { now: NOW, probe: probeOf("bad-meta") });
    expect(job?.cwd).toBe("/work/proj");
    expect(job?.model).toBe("opus");
    expect(job?.sessionId).toBe(SID_B);
    expect(job?.sessionSource).toBe("matched");
  });

  test("invalid sessionId in meta is rejected", async () => {
    const start = NOW - 5 * MIN;
    makeJob("evil-meta", {
      startedAt: start,
      meta: { name: "evil-meta", sessionId: "../../etc/passwd", model: "opus", cwd: "/work/meta", thread: "1:2", version: 1 },
    });
    const job = await getLongjob("evil-meta", { now: NOW, probe: probeOf("evil-meta") });
    expect(job?.cwd).toBe("/work/meta");
    expect(job?.sessionId).toBeUndefined();
    expect(job?.sessionSource).toBeUndefined();
  });

  test("meta left over from an earlier run is ignored", async () => {
    const start = NOW - 5 * MIN;
    makeJob("stale-meta", {
      startedAt: start,
      meta: { name: "stale-meta", sessionId: SID_A, cwd: "/elsewhere", startedAt: iso(start - 3 * HOUR), version: 1 },
    });
    const job = await getLongjob("stale-meta", { now: NOW, probe: probeOf("stale-meta") });
    expect(job?.cwd).toBe("/work/proj");
    expect(job?.sessionId).toBeUndefined();
  });
});

describe("matchLongjobSession", () => {
  const cwd = "/work/match.dir_x";
  const start = NOW - 20 * MIN;

  test("match", async () => {
    transcript(cwd, SID_A, { prompt: "hello world", ts: start + 700 });
    expect(await matchLongjobSession({ cwd, startedAt: start, prompt: "hello world" })).toBe(SID_A);
  });

  test("user line alone is enough", async () => {
    transcript(cwd, SID_A, { prompt: "hello world", ts: start + 700, queue: false });
    expect(await matchLongjobSession({ cwd, startedAt: start, prompt: "hello world" })).toBe(SID_A);
  });

  test("prompt mismatch → null", async () => {
    transcript(cwd, SID_A, { prompt: "something else", ts: start + 700 });
    expect(await matchLongjobSession({ cwd, startedAt: start, prompt: "hello world" })).toBeNull();
  });

  test("old file ignored even when the prompt matches", async () => {
    transcript(cwd, SID_A, { prompt: "hello world", ts: start + 700, mtime: start - HOUR });
    expect(await matchLongjobSession({ cwd, startedAt: start, prompt: "hello world" })).toBeNull();
  });

  test("timestamp outside the window → null", async () => {
    transcript(cwd, SID_A, { prompt: "hello world", ts: start + 11 * MIN });
    transcript(cwd, SID_B, { prompt: "hello world", ts: start - 30_000, mtime: start + MIN });
    expect(await matchLongjobSession({ cwd, startedAt: start, prompt: "hello world" })).toBeNull();
  });

  test("two candidates → closest to start", async () => {
    transcript(cwd, SID_A, { prompt: "hello world", ts: start + 4 * MIN });
    transcript(cwd, SID_B, { prompt: "hello world", ts: start + 900 });
    transcript(cwd, SID_C, { prompt: "other", ts: start + 100 });
    expect(await matchLongjobSession({ cwd, startedAt: start, prompt: "hello world" })).toBe(SID_B);
  });

  test("identical job started seconds later does not pick up the earlier job's transcript", async () => {
    // Job A started at `start`, its transcript began 0.7 s later. Job B (same cwd and prompt)
    // started 2 s after A; only A's transcript exists so far.
    transcript(cwd, SID_A, { prompt: "hello world", ts: start + 700 });
    expect(await matchLongjobSession({ cwd, startedAt: start + 2000, prompt: "hello world" })).toBeNull();
    transcript(cwd, SID_B, { prompt: "hello world", ts: start + 3300 });
    expect(await matchLongjobSession({ cwd, startedAt: start + 2000, prompt: "hello world" })).toBe(SID_B);
    expect(await matchLongjobSession({ cwd, startedAt: start, prompt: "hello world" })).toBe(SID_A);
  });

  test("sessions attributed to another job are excluded", async () => {
    transcript(cwd, SID_A, { prompt: "hello world", ts: start + 2500 });
    transcript(cwd, SID_B, { prompt: "hello world", ts: start + 4000 });
    const exclude = new Set([SID_A]);
    expect(await matchLongjobSession({ cwd, startedAt: start + 2000, prompt: "hello world", exclude })).toBe(SID_B);
  });

  test("prompt with trailing newline", async () => {
    transcript(cwd, SID_A, { prompt: "line one\nline two", ts: start + 700 });
    expect(await matchLongjobSession({ cwd, startedAt: start, prompt: "line one\nline two\n\n" })).toBe(SID_A);
  });

  test("large first lines", async () => {
    const big = JSON.stringify({ type: "attachment", blob: "x".repeat(300 * 1024) });
    transcript(cwd, SID_A, { prompt: "p".repeat(100 * 1024), ts: start + 700, lead: [big, big] });
    expect(await matchLongjobSession({ cwd, startedAt: start, prompt: "p".repeat(100 * 1024) + "\n" })).toBe(SID_A);
  });

  test("prompt beyond the bounded head → null, no throw", async () => {
    const big = JSON.stringify({ type: "attachment", blob: "x".repeat(1100 * 1024) });
    transcript(cwd, SID_A, { prompt: "hello world", ts: start + 700, lead: [big] });
    expect(await matchLongjobSession({ cwd, startedAt: start, prompt: "hello world" })).toBeNull();
  });

  test("non-session files, symlinks and missing project dir are ignored", async () => {
    expect(await matchLongjobSession({ cwd: "/nowhere", startedAt: start, prompt: "hello world" })).toBeNull();
    const real = transcript("/other/place", SID_A, { prompt: "hello world", ts: start + 700 });
    const dir = projectDir(cwd);
    symlinkSync(real, join(dir, `${SID_B}.jsonl`));
    writeFileSync(join(dir, "notes.jsonl"), "{}\n");
    writeFileSync(join(dir, `${SID_C}.jsonl`), "not json at all\n\n{broken\n");
    expect(await matchLongjobSession({ cwd, startedAt: start, prompt: "hello world" })).toBeNull();
    expect(await matchLongjobSession({ cwd, startedAt: start, prompt: "   \n" })).toBeNull();
  });

  test("listing: matched for a running job, cached, and retried after a miss", async () => {
    const d = makeJob("matcher", { startedAt: start, cwd, prompt: "find me\n" });
    const probe = probeOf("matcher");
    let res = await listLongjobs({ now: NOW, probe });
    expect(res.running[0].sessionId).toBeUndefined();
    // transcript appears; within the retry interval the miss is still cached
    const path = transcript(cwd, SID_A, { prompt: "find me", ts: start + 500 });
    res = await listLongjobs({ now: NOW + 1000, probe });
    expect(res.running[0].sessionId).toBeUndefined();
    res = await listLongjobs({ now: NOW + 6000, probe });
    expect(res.running[0].sessionId).toBe(SID_A);
    expect(res.running[0].sessionSource).toBe("matched");
    // a successful match is permanent for this (name, startedAt): survives the transcript vanishing
    rmSync(path);
    writeFileSync(join(d, "status"), `started ${iso(start)}\nfinished ${iso(NOW)} exit=0\n`);
    res = await listLongjobs({ now: NOW + 7000, probe });
    expect(res.finished[0].sessionId).toBe(SID_A);
  });
});

describe("getLongjob name safety", () => {
  test("rejects unsafe names", async () => {
    makeJob("good", { startedAt: NOW - MIN });
    mkdirSync(join(root, "x"));
    mkdirSync(join(stateDir, "a", "b"), { recursive: true });
    mkdirSync(join(stateDir, "Upper"));
    const probe = probeOf("good");
    for (const bad of ["../x", "a/b", "Upper", "GOOD", "", "/etc", join(stateDir, "good"), "good/", ".", "..", "good\n"]) {
      expect(await getLongjob(bad, { now: NOW, probe })).toBeNull();
    }
    for (const bad of [undefined, null, 5, {}, ["good"]]) {
      expect(await getLongjob(bad as unknown as string, { now: NOW, probe })).toBeNull();
    }
    expect(await getLongjob("missing", { now: NOW, probe })).toBeNull();
    expect((await getLongjob("good", { now: NOW, probe }))?.state).toBe("running");
  });

  test("symlinked dirs are skipped by getLongjob and the listing", async () => {
    const outside = join(root, "outside");
    mkdirSync(outside);
    writeFileSync(join(outside, "status"), `started ${iso(NOW - MIN)}\n`);
    symlinkSync(outside, join(stateDir, "linked"));
    makeJob("real", { startedAt: NOW - MIN });
    const probe = probeOf("linked", "real");
    expect(await getLongjob("linked", { now: NOW, probe })).toBeNull();
    const res = await listLongjobs({ now: NOW, probe });
    expect(res.running.map((j) => j.name)).toEqual(["real"]);
  });

  test("symlinked files inside a job dir are not followed", async () => {
    const secret = join(root, "secret-status");
    writeFileSync(secret, `started ${iso(NOW - MIN)}\nfinished ${iso(NOW)} exit=42\n`);
    const d = makeJob("sly");
    symlinkSync(secret, join(d, "status"));
    const secretMeta = join(root, "secret-meta");
    writeFileSync(secretMeta, JSON.stringify({ sessionId: SID_A, cwd: "/secret" }));
    symlinkSync(secretMeta, join(d, "meta.json"));
    const job = await getLongjob("sly", { now: NOW, probe: probeOf() });
    expect(job).not.toBeNull();
    expect(job?.exitCode).toBeUndefined();
    expect(job?.state).toBe("stopped");
    expect(job?.sessionId).toBeUndefined();
    expect(job?.cwd).toBe("/work/proj");
  });
});

describe("identical jobs without meta.json (same cwd and prompt, started seconds apart)", () => {
  const CWD = "/work/twins";
  const START = NOW - 10 * MIN;
  const sessions = (r: Awaited<ReturnType<typeof listLongjobs>>) =>
    Object.fromEntries(r.running.map((j) => [j.name, j.sessionId]));

  test("each gets its own transcript even when the older one's begins just before the younger starts", async () => {
    makeJob("twin-a", { startedAt: START, cwd: CWD, prompt: "same prompt\n" });
    makeJob("twin-b", { startedAt: START + 2000, cwd: CWD, prompt: "same prompt\n" });
    transcript(CWD, SID_A, { prompt: "same prompt", ts: START + 1500 });
    transcript(CWD, SID_B, { prompt: "same prompt", ts: START + 3500 });
    for (let i = 0; i < 20; i++) {
      resetLongjobCaches();
      const res = await listLongjobs({ now: NOW, probe: probeOf("twin-a", "twin-b") });
      expect(sessions(res)).toEqual({ "twin-a": SID_A, "twin-b": SID_B });
    }
  });

  test("the younger job asked first still leaves the older transcript to the older job", async () => {
    makeJob("twin-a", { startedAt: START, cwd: CWD, prompt: "same prompt\n" });
    makeJob("twin-b", { startedAt: START + 2000, cwd: CWD, prompt: "same prompt\n" });
    transcript(CWD, SID_A, { prompt: "same prompt", ts: START + 1500 });
    const probe = probeOf("twin-a", "twin-b");
    expect((await getLongjob("twin-b", { now: NOW, probe }))?.sessionId).toBeUndefined();
    expect((await getLongjob("twin-a", { now: NOW, probe }))?.sessionId).toBe(SID_A);
    transcript(CWD, SID_B, { prompt: "same prompt", ts: START + 3500 });
    expect((await getLongjob("twin-b", { now: NOW + 6000, probe }))?.sessionId).toBe(SID_B);
  });

  test("a different prompt or cwd is not a rival", async () => {
    makeJob("twin-a", { startedAt: START, cwd: CWD, prompt: "other prompt\n" });
    makeJob("twin-b", { startedAt: START + 2000, cwd: CWD, prompt: "same prompt\n" });
    transcript(CWD, SID_B, { prompt: "same prompt", ts: START + 3500 });
    const res = await listLongjobs({ now: NOW, probe: probeOf("twin-a", "twin-b") });
    expect(sessions(res)).toEqual({ "twin-a": undefined, "twin-b": SID_B });
  });
});
