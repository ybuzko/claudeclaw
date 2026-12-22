/**
 * Route/glue tests for the read-only Live view: GET /api/live and GET /api/live/transcript.
 * Real HTTP against an ephemeral server; every file the routes can see lives in a temp dir.
 * (Parsing, tailing and longjob discovery have their own unit tests; this covers the HTTP layer.)
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import {
  appendFileSync,
  chmodSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startWebUi } from "../src/ui/server";
import type { WebServerHandle } from "../src/ui/types";
import { _resetLiveRunsForTests, beginLiveRun, endLiveRun, LIVE_RUN_GRACE_MS, updateLiveRun } from "../src/liveRuns";
import { resetLongjobCaches } from "../src/ui/services/longjobs";
import { describeRun, parseLiveRef } from "../src/ui/services/live";

const WEB_TOKEN = "web-token-0123456789abcdefghijklmnopqrstuv";
const API_TOKEN = "legacy-api-token-0123456789";
const SID_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const SID_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const SID_C = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const UNKNOWN_UUID = "12345678-1234-4234-8234-123456789abc";
const SECRET = "TOP-SECRET-CANARY-7f3a9";
const MIN = 60_000;
const HOUR = 60 * MIN;

let server: WebServerHandle;
let base = "";
let root = "";
let configDir = "";
let stateDir = "";
let workDir = "";
let outside = "";
let seq = 0;
const ENV_KEYS = ["CLAUDE_CONFIG_DIR", "LONGJOB_STATE_DIR", "LONGJOB_SYSTEMCTL"] as const;
const saved: Record<string, string | undefined> = {};

beforeAll(() => {
  for (const k of ENV_KEYS) saved[k] = process.env[k];
  // The Host allowlist is built from the configured port (not the bound one), so `port: 0`
  // would make every request a 421. Reserve an ephemeral port first, then bind to it.
  let lastError: unknown;
  for (let attempt = 0; attempt < 5 && !server; attempt++) {
    const probe = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("") });
    const port = probe.port as number;
    probe.stop(true);
    try {
      server = startWebUi({
        host: "127.0.0.1",
        port,
        token: WEB_TOKEN,
        getSnapshot: () => ({
          pid: process.pid,
          startedAt: Date.now(),
          heartbeatNextAt: 0,
          settings: { apiToken: API_TOKEN, heartbeat: {}, telegram: {}, security: {}, web: {} } as any,
          jobs: [],
        }),
      });
    } catch (err) {
      lastError = err;
    }
  }
  if (!server) throw lastError;
  base = `http://127.0.0.1:${server.port}`;
});

afterAll(() => {
  server?.stop();
  for (const k of ENV_KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "live-routes-")));
  configDir = join(root, "claude");
  stateDir = join(root, "longjob");
  workDir = join(root, "work", "proj");
  outside = join(root, "outside");
  for (const d of [join(configDir, "projects"), stateDir, workDir, outside]) mkdirSync(d, { recursive: true });
  process.env.CLAUDE_CONFIG_DIR = configDir;
  process.env.LONGJOB_STATE_DIR = stateDir;
  setActiveUnits([]);
  _resetLiveRunsForTests();
  resetLongjobCaches();
  seq = 0;
});

afterEach(() => {
  _resetLiveRunsForTests();
  resetLongjobCaches();
  rmSync(root, { recursive: true, force: true });
});

// --- helpers ------------------------------------------------------------------------------

/** Fake `systemctl`: prints one unit line per active job. `null` = systemd unavailable. */
function setActiveUnits(names: string[] | null): void {
  if (names === null) {
    process.env.LONGJOB_SYSTEMCTL = join(root, "no-such-systemctl");
    resetLongjobCaches();
    return;
  }
  const script = join(root, "fake-systemctl");
  const lines = names.map((n) => `longjob-${n}.service loaded active running longjob ${n}`);
  writeFileSync(script, `#!/bin/sh\ncat <<'EOF'\n${lines.join("\n")}\nEOF\nexit 0\n`);
  chmodSync(script, 0o755);
  process.env.LONGJOB_SYSTEMCTL = script;
  resetLongjobCaches();
}

interface Res {
  status: number;
  text: string;
  body: any;
}

async function call(path: string, init: RequestInit & { token?: string | null } = {}): Promise<Res> {
  const { token, ...rest } = init;
  const headers = new Headers(rest.headers);
  if (token !== null && !headers.has("authorization")) headers.set("authorization", `Bearer ${token ?? WEB_TOKEN}`);
  const res = await fetch(base + path, { ...rest, headers });
  const text = await res.text();
  let body: any = null;
  try {
    body = JSON.parse(text);
  } catch {}
  return { status: res.status, text, body };
}

function transcriptUrl(ref: string, opts: { cursor?: unknown; session?: string } = {}): string {
  const q = new URLSearchParams({ ref });
  if (opts.cursor !== undefined) {
    q.set("cursor", typeof opts.cursor === "string" ? opts.cursor : JSON.stringify(opts.cursor));
  }
  if (opts.session !== undefined) q.set("session", opts.session);
  return `/api/live/transcript?${q}`;
}

function slug(cwd: string): string {
  return cwd.replace(/[^a-zA-Z0-9]/g, "-");
}
function projectDir(cwd: string = workDir): string {
  const p = join(configDir, "projects", slug(cwd));
  mkdirSync(p, { recursive: true });
  return p;
}
function uuid(): string {
  seq += 1;
  return `00000000-0000-4000-8000-${String(seq).padStart(12, "0")}`;
}
function textLine(text: string, ts: number = Date.now()): string {
  return JSON.stringify({
    parentUuid: uuid(),
    isSidechain: false,
    message: { model: "claude-x", id: "msg_1", type: "message", role: "assistant", content: [{ type: "text", text }] },
    type: "assistant",
    uuid: uuid(),
    timestamp: new Date(ts).toISOString(),
  });
}
function promptLine(text: string, ts: number = Date.now()): string {
  return JSON.stringify({
    parentUuid: null,
    isSidechain: false,
    promptId: "p1",
    type: "user",
    message: { role: "user", content: text },
    uuid: uuid(),
    timestamp: new Date(ts).toISOString(),
  });
}
function writeTranscript(sid: string, lines: string[], cwd: string = workDir): string {
  const path = join(projectDir(cwd), `${sid}.jsonl`);
  writeFileSync(path, lines.map((l) => l + "\n").join(""));
  return path;
}
function startRun(sessionId?: string, extra: Record<string, unknown> = {}): string {
  return beginLiveRun({
    kind: "telegram",
    name: "telegram",
    threadId: "tg:-100123:2038",
    model: "fable",
    cwd: workDir,
    ...(sessionId ? { sessionId } : {}),
    ...extra,
  } as any);
}
const texts = (r: Res): string[] => (r.body?.events ?? []).map((e: any) => e.text);

function iso(ms: number): string {
  return new Date(ms).toISOString().replace(/\.\d{3}Z$/, "+00:00");
}

/** Same shape as a real bin/longjob run.sh (cd line, claude -p line, tg thread in the wake call). */
function runScript(name: string, cwd: string, model = "fable"): string {
  const d = join(stateDir, name);
  return [
    "#!/usr/bin/env bash",
    `cd "${cwd}"`,
    `echo "started $(date -Is)" > "${d}/status"`,
    `"/home/u/.local/bin/claude" -p "$(cat "${d}/prompt.md")" --model "${model}"  --dangerously-skip-permissions   --output-format text > "${d}/output.log" 2> "${d}/stderr.log"`,
    "rc=$?",
    `echo "finished $(date -Is) exit=$rc" >> "${d}/status"`,
    'if [[ "1" == 1 ]]; then',
    `  python3 - "/x/settings.json" "${name}" "$rc" "${d}" "tg:-1003804905816:2038" <<'PY' >> "${d}/wake.log" 2>&1 || true`,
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
  prompt?: string;
  meta?: Record<string, unknown>;
}
function makeJob(name: string, spec: JobSpec = {}): string {
  const d = join(stateDir, name);
  mkdirSync(d, { recursive: true });
  writeFileSync(join(d, "run.sh"), runScript(name, spec.cwd ?? workDir));
  writeFileSync(join(d, "prompt.md"), spec.prompt ?? `prompt for ${name}\n`);
  if (spec.startedAt !== undefined) {
    let status = `started ${iso(spec.startedAt)}\n`;
    if (spec.finishedAt !== undefined) status += `finished ${iso(spec.finishedAt)} exit=${spec.exit ?? 0}\n`;
    const p = join(d, "status");
    writeFileSync(p, status);
    const t = (spec.finishedAt ?? spec.startedAt) / 1000;
    utimesSync(p, t, t);
  }
  if (spec.meta !== undefined) writeFileSync(join(d, "meta.json"), JSON.stringify(spec.meta));
  return d;
}

/** No response to a bad request may carry file contents or absolute filesystem paths. */
function expectNoLeak(r: Res): void {
  expect(r.text).not.toContain(root);
  expect(r.text).not.toContain(tmpdir());
  expect(r.text).not.toContain(SECRET);
  expect(r.text).not.toContain("root:");
  expect(r.text).not.toMatch(/\/(home|etc|tmp|var|usr|root|proc)\//);
  expect(r.text).not.toContain(".jsonl");
}

// --- 1. auth ------------------------------------------------------------------------------

describe("auth", () => {
  let paths: string[] = [];
  beforeEach(() => {
    const id = startRun(SID_A);
    writeTranscript(SID_A, [textLine(`${SECRET} transcript text`)]);
    paths = ["/api/live", `/api/live/transcript?ref=run:${id}`];
  });

  const sep = (p: string) => (p.includes("?") ? "&" : "?");

  test("no token → 401 without data", async () => {
    for (const p of paths) {
      const r = await call(p, { token: null });
      expect(r.status).toBe(401);
      expect(r.body).toEqual({ ok: false, error: "unauthorized" });
    }
  });

  test("wrong, wrong-length, empty and non-ASCII tokens → 401 (header and ?token=)", async () => {
    const bad = [
      WEB_TOKEN.slice(0, -1) + "X", // same length, different
      WEB_TOKEN.slice(0, -1), // shorter
      WEB_TOKEN + "x", // longer
      "x",
      WEB_TOKEN.toUpperCase(),
      "ж".repeat(WEB_TOKEN.length), // same JS length, different byte length
    ];
    for (const p of paths) {
      for (const t of bad) {
        const viaHeader = await call(p, { headers: { authorization: `Bearer ${encodeURIComponent(t)}` } });
        expect(viaHeader.status).toBe(401);
        expect(viaHeader.text).not.toContain(SECRET);
        const viaQuery = await call(`${p}${sep(p)}token=${encodeURIComponent(t)}`, { token: null });
        expect(viaQuery.status).toBe(401);
        expect(viaQuery.text).not.toContain(SECRET);
      }
      expect((await call(`${p}${sep(p)}token=`, { token: null })).status).toBe(401);
      expect((await call(p, { headers: { authorization: "Bearer " } })).status).toBe(401);
      expect((await call(p, { headers: { authorization: `Basic ${WEB_TOKEN}` } })).status).toBe(401);
    }
  });

  test("the legacy settings.apiToken does not open the live routes", async () => {
    for (const p of paths) {
      const viaHeader = await call(p, { token: API_TOKEN });
      expect(viaHeader.status).toBe(401);
      expect(viaHeader.text).not.toContain(SECRET);
      const viaQuery = await call(`${p}${sep(p)}token=${API_TOKEN}`, { token: null });
      expect(viaQuery.status).toBe(401);
      expect(viaQuery.text).not.toContain(SECRET);
    }
    // Control: the same token is still accepted where it is meant to be (/api/inject).
    const inject = await call("/api/inject", {
      method: "POST",
      token: API_TOKEN,
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    expect(inject.status).toBe(400);
    expect(inject.body.error).toBe("message is required");
  });

  test("web token works as Bearer and as ?token=", async () => {
    for (const p of paths) {
      const viaHeader = await call(p);
      expect(viaHeader.status).toBe(200);
      expect(viaHeader.body.ok).toBe(true);
      const viaQuery = await call(`${p}${sep(p)}token=${WEB_TOKEN}`, { token: null });
      expect(viaQuery.status).toBe(200);
      expect(viaQuery.body.ok).toBe(true);
    }
    const t = await call(paths[1]);
    expect(texts(t)).toEqual([`${SECRET} transcript text`]);
  });

  test("non-GET methods: 401 without a token, 404 (no data) with one", async () => {
    for (const p of paths) {
      for (const method of ["POST", "PUT", "PATCH", "DELETE", "OPTIONS", "HEAD"]) {
        const anon = await call(p, { method, token: null });
        expect(anon.status).toBe(401);
        expect(anon.text).not.toContain(SECRET);
        const legacy = await call(p, { method, token: API_TOKEN });
        expect(legacy.status).toBe(401);
        // Recorded behaviour: authenticated non-GET falls through to the generic 404.
        const authed = await call(p, { method });
        expect(authed.status).toBe(404);
        expect(authed.body).toBeNull();
        expect(authed.text).not.toContain(SECRET);
        expect(authed.text).not.toContain("runs");
      }
    }
  });

  test("path variants never serve data without a token", async () => {
    const id = paths[1].split("run:")[1];
    const variants = [
      "/api/live/",
      "/api/live/transcript/",
      `/api/live/transcript/?ref=run:${id}`,
      `/api/live/transcript/run:${id}`,
      "/api//live",
      "//api/live",
      "/API/live",
      "/api/live%2ftranscript",
      "/api/health/../live",
      "/api/inject/../live",
    ];
    for (const v of variants) {
      const r = await call(v, { token: null });
      expect([401, 404]).toContain(r.status);
      expect(r.text).not.toContain(SECRET);
      expect(r.text).not.toContain('"runs"');
    }
  });
});

// --- 2. Host header -----------------------------------------------------------------------

describe("host header", () => {
  test("a foreign Host is rejected with 421 before anything else, token or not", async () => {
    const id = startRun(SID_A);
    writeTranscript(SID_A, [textLine(SECRET)]);
    for (const p of ["/api/live", `/api/live/transcript?ref=run:${id}`]) {
      for (const host of ["evil.example", `evil.example:${server.port}`, "127.0.0.1:1", `127.0.0.1.evil.example:${server.port}`]) {
        const r = await call(p, { headers: { host } });
        expect(r.status).toBe(421);
        expect(r.text).toBe("Bad Host");
      }
      const ok = await call(p, { headers: { host: `localhost:${server.port}` } });
      expect(ok.status).toBe(200);
    }
  });
});

// --- 3. /api/live shape -------------------------------------------------------------------

describe("GET /api/live", () => {
  test("lists in-flight runs and longjobs (running / finished in window), not old or ended ones", async () => {
    const now = Date.now();
    const first = startRun(SID_A, { startedAt: now - 5 * MIN });
    const second = beginLiveRun({ kind: "job", name: "nightly-digest", threadId: "nightly-digest", model: "sonnet", cwd: workDir, startedAt: now - MIN });
    const ended = startRun(SID_B, { startedAt: now - 9 * MIN });
    endLiveRun(ended);

    makeJob("job-running", { startedAt: now - 10 * MIN });
    makeJob("job-done", { startedAt: now - 2 * HOUR, finishedAt: now - HOUR, exit: 3 });
    makeJob("job-old", { startedAt: now - 80 * HOUR, finishedAt: now - 72 * HOUR, exit: 0 });
    makeJob("job-stopped", { startedAt: now - 30 * MIN });
    setActiveUnits(["job-running"]);

    const r = await call("/api/live");
    expect(r.status).toBe(200);
    expect(r.body.ok).toBe(true);
    expect(Math.abs(r.body.now - now)).toBeLessThan(MIN);

    expect(r.body.runs.map((x: any) => x.id)).toEqual([first, second]);
    expect(r.body.runs[0]).toMatchObject({
      ref: `run:${first}`,
      kind: "telegram",
      name: "telegram",
      title: "Telegram · topic 2038",
      threadId: "tg:-100123:2038",
      model: "fable",
      sessionId: SID_A,
      startedAt: now - 5 * MIN,
    });
    expect(r.body.runs[0].endedAt).toBeUndefined();
    expect(r.body.runs[1]).toMatchObject({ ref: `run:${second}`, kind: "job", title: "Job · nightly-digest" });
    expect(r.text).not.toContain(ended);

    expect(r.body.longjobs.available).toBe(true);
    expect(r.body.longjobs.running).toHaveLength(1);
    expect(r.body.longjobs.running[0]).toMatchObject({
      ref: "lj:job-running",
      name: "job-running",
      state: "running",
      model: "fable",
      thread: "-1003804905816:2038",
    });
    expect(r.body.longjobs.running[0].startedAt).toBe(Math.floor((now - 10 * MIN) / 1000) * 1000);
    expect(r.body.longjobs.finished.map((j: any) => j.ref)).toEqual(["lj:job-stopped", "lj:job-done"]);
    const done = r.body.longjobs.finished.find((j: any) => j.name === "job-done");
    expect(done).toMatchObject({ state: "finished", exitCode: 3 });
    expect(r.body.longjobs.finished.find((j: any) => j.name === "job-stopped").state).toBe("stopped");
    expect(r.text).not.toContain("job-old");
  });

  test("nonexistent longjob state dir → available:false, empty arrays, still 200 with runs", async () => {
    process.env.LONGJOB_STATE_DIR = join(root, "does-not-exist");
    resetLongjobCaches();
    const id = startRun(SID_A);
    const r = await call("/api/live");
    expect(r.status).toBe(200);
    expect(r.body.longjobs).toEqual({ available: false, running: [], finished: [] });
    expect(r.body.runs.map((x: any) => x.ref)).toEqual([`run:${id}`]);
  });

  test("state dir that is a file, and systemd unavailable, do not break the route", async () => {
    setActiveUnits(null);
    makeJob("job-nosystemd", { startedAt: Date.now() - 10 * MIN });
    const a = await call("/api/live");
    expect(a.status).toBe(200);
    // Without systemd the status file is trusted within the unit's max runtime.
    expect(a.body.longjobs.running.map((j: any) => j.ref)).toEqual(["lj:job-nosystemd"]);

    const file = join(root, "a-file");
    writeFileSync(file, "x");
    process.env.LONGJOB_STATE_DIR = file;
    resetLongjobCaches();
    const b = await call("/api/live");
    expect(b.status).toBe(200);
    expect(b.body.longjobs).toEqual({ available: false, running: [], finished: [] });
    expect(b.body.runs).toEqual([]);
  });

  test("describeRun labels", () => {
    const run = { id: "x", model: "", startedAt: 0, cwd: "/w" };
    expect(describeRun({ ...run, kind: "telegram", name: "telegram", threadId: "tg:-1001" })).toBe("Telegram · chat -1001");
    expect(describeRun({ ...run, kind: "heartbeat", name: "heartbeat" })).toBe("Heartbeat");
    expect(describeRun({ ...run, kind: "job", name: "digest", threadId: "agent:scout", agentName: "scout" })).toBe(
      "Job · digest · agent scout",
    );
    expect(describeRun({ ...run, kind: "other", name: "custom", threadId: "weird" })).toBe("custom · weird");
    expect(describeRun({ ...run, kind: "other", name: "" })).toBe("Run");
  });
});

// --- 4. ref validation --------------------------------------------------------------------

/** Raw query strings (already encoded as they go on the wire) that must be rejected with 400. */
const BAD_REF_QUERIES: Array<[string, string]> = [
  ["missing ref", ""],
  ["empty ref", "ref="],
  ["run: + nothing", "ref=run:"],
  ["run: + non-uuid", "ref=run:not-a-uuid"],
  ["run: + uuid + suffix", `ref=run:${UNKNOWN_UUID}x`],
  ["run: + uuid + path", `ref=run:${UNKNOWN_UUID}/../x`],
  ["run: + uuid + newline", `ref=run:${UNKNOWN_UUID}%0a`],
  ["run: + uuid + NUL", `ref=run:${UNKNOWN_UUID}%00`],
  ["NUL inside longjob name", "ref=lj:a%00b"],
  ["leading space", `ref=%20run:${UNKNOWN_UUID}`],
  ["uppercase prefix", `ref=RUN:${UNKNOWN_UUID}`],
  ["lj: + nothing", "ref=lj:"],
  ["lj:../x", "ref=lj:../x"],
  ["lj:a/b", "ref=lj:a/b"],
  ["lj:..", "ref=lj:.."],
  ["lj:.", "ref=lj:."],
  ["lj: encoded traversal", "ref=lj:%2e%2e%2fetc"],
  ["lj: double-encoded traversal", "ref=lj:%252e%252e%252fetc"],
  ["lj: backslash traversal", "ref=lj:..%5c..%5cetc"],
  ["lj: absolute path", "ref=lj:/etc/passwd"],
  ["lj: leading dash", "ref=lj:-rf"],
  ["lj: uppercase name", "ref=lj:MyJob"],
  ["lj: name with dot", "ref=lj:a.b"],
  ["lj: name with newline", "ref=lj:abc%0a"],
  ["absolute path", "ref=/etc/passwd"],
  ["encoded absolute path", "ref=%2Fetc%2Fpasswd"],
  ["raw session uuid", `ref=${SID_A}`],
  ["raw file path", `ref=${SID_A}.jsonl`],
  ["relative file path", `ref=../../${SID_A}.jsonl`],
  ["file: url", "ref=file:///etc/passwd"],
  ["unknown prefix", `ref=session:${SID_A}`],
  ["overlong lj name", `ref=lj:${"a".repeat(101)}`],
  ["overlong string", `ref=lj:${"a".repeat(5000)}`],
  ["overlong run", `ref=run:${UNKNOWN_UUID}${"0".repeat(200)}`],
  ["array-style ref[]", `ref[]=run:${UNKNOWN_UUID}`],
  ["array-style encoded", `ref%5B%5D=run:${UNKNOWN_UUID}`],
  ["indexed ref[0]", `ref[0]=lj:abc`],
  ["bad first, good second", `ref=lj:../x&ref=run:${UNKNOWN_UUID}`],
];

describe("ref validation", () => {
  test("parseLiveRef accepts only run:<uuid> and lj:<name>", () => {
    expect(parseLiveRef(`run:${UNKNOWN_UUID}`)).toEqual({ type: "run", id: UNKNOWN_UUID });
    expect(parseLiveRef(`run:${UNKNOWN_UUID.toUpperCase()}`)).toEqual({ type: "run", id: UNKNOWN_UUID });
    expect(parseLiveRef("lj:claudeclaw-live-view")).toEqual({ type: "longjob", name: "claudeclaw-live-view" });
    expect(parseLiveRef(`lj:${"a".repeat(100)}`)).toEqual({ type: "longjob", name: "a".repeat(100) });

    const bad: unknown[] = [
      undefined,
      null,
      "",
      42,
      {},
      [`run:${UNKNOWN_UUID}`],
      { toString: () => `run:${UNKNOWN_UUID}` },
      "run:",
      "lj:",
      "run:not-a-uuid",
      `run:${UNKNOWN_UUID}\n`,
      `run:${UNKNOWN_UUID}\0`,
      ` run:${UNKNOWN_UUID}`,
      `Run:${UNKNOWN_UUID}`,
      "lj:../x",
      "lj:a/b",
      "lj:..",
      "lj:%2e%2e%2fetc",
      "lj:%252e%252e%252fetc",
      "lj:/etc/passwd",
      "lj:a\0b",
      "lj:abc\n",
      "lj:ABC",
      "lj:-abc",
      "lj:a b",
      `lj:${"a".repeat(101)}`,
      "/etc/passwd",
      SID_A,
      `${SID_A}.jsonl`,
      `/home/u/.claude/projects/-x/${SID_A}.jsonl`,
      `lj:${"a".repeat(10_000)}`,
      "__proto__",
      "lj:__proto__",
    ];
    for (const value of bad) expect(parseLiveRef(value)).toBeNull();
  });

  test.each(BAD_REF_QUERIES)("HTTP 400 for %s", async (_label, query) => {
    // Something real exists, so a validation hole would have data to return.
    startRun(SID_A);
    writeTranscript(SID_A, [textLine(SECRET)]);
    makeJob("etc", { startedAt: Date.now() - MIN });
    const r = await call(`/api/live/transcript${query ? `?${query}` : ""}`);
    expect(r.status).toBe(400);
    expect(r.body).toEqual({ ok: false, error: "invalid ref" });
    expectNoLeak(r);
  });

  test("well-formed but unknown refs → 404, no leak", async () => {
    startRun(SID_A);
    writeTranscript(SID_A, [textLine(SECRET)]);
    // A session id is not a registry id: an existing transcript cannot be addressed as run:<sessionId>.
    for (const ref of [`run:${UNKNOWN_UUID}`, `run:${SID_A}`, "lj:no-such-job", "lj:passwd"]) {
      const r = await call(transcriptUrl(ref));
      expect(r.status).toBe(404);
      expect(r.body).toEqual({ ok: false, error: "not found" });
      expectNoLeak(r);
    }
  });

  test("a longjob ref never reaches outside the state dir", async () => {
    // Sibling of the state dir with a perfectly valid job layout, and a symlinked job dir.
    const sibling = join(root, "sibling");
    mkdirSync(sibling);
    writeFileSync(join(sibling, "status"), `started ${iso(Date.now() - MIN)}\n`);
    symlinkSync(sibling, join(stateDir, "linked"));
    writeFileSync(join(stateDir, "plainfile"), "x");
    for (const ref of ["lj:sibling", "lj:linked", "lj:plainfile"]) {
      const r = await call(transcriptUrl(ref));
      expect(r.status).toBe(404);
      expectNoLeak(r);
    }
    const list = await call("/api/live");
    expect(list.text).not.toContain("linked");
    expect(list.text).not.toContain("sibling");
  });

  test("an uppercase run uuid resolves to the same run", async () => {
    const id = startRun(SID_A);
    writeTranscript(SID_A, [textLine("hello")]);
    const r = await call(transcriptUrl(`run:${id.toUpperCase()}`));
    expect(r.status).toBe(200);
    expect(texts(r)).toEqual(["hello"]);
  });
});

// --- 5. the client cannot choose the session ----------------------------------------------

describe("session parameter", () => {
  test("session=<other> never selects another transcript", async () => {
    const id = startRun(SID_A);
    writeTranscript(SID_A, [textLine("A-one"), textLine("A-two")]);
    writeTranscript(SID_B, [textLine("B-one"), textLine("B-two"), textLine("B-three")]);
    const ref = `run:${id}`;

    const plain = await call(transcriptUrl(ref));
    expect(plain.status).toBe(200);
    expect(plain.body.session).toBe(SID_A);
    expect(texts(plain)).toEqual(["A-one", "A-two"]);
    expect(plain.body.reset).toBeUndefined();

    // No cursor: the session parameter is simply ignored.
    const noCursor = await call(transcriptUrl(ref, { session: SID_B }));
    expect(noCursor.status).toBe(200);
    expect(noCursor.body.session).toBe(SID_A);
    expect(texts(noCursor)).toEqual(["A-one", "A-two"]);
    expect(noCursor.body.reset).toBeUndefined();
    expect(noCursor.text).not.toContain("B-");

    // With a cursor (A's own, a zero one, or one sized for B): discarded, view restarts on A.
    for (const cursor of [plain.body.cursor, { m: 0, s: {}, since: 0 }, { m: 1, s: {}, since: 0 }]) {
      const r = await call(transcriptUrl(ref, { session: SID_B, cursor }));
      expect(r.status).toBe(200);
      expect(r.body.session).toBe(SID_A);
      expect(r.body.reset).toBe(true);
      expect(texts(r)).toEqual(["A-one", "A-two"]);
      expect(r.text).not.toContain("B-");
    }

    // A cursor without any session is also a mismatch.
    const bare = await call(transcriptUrl(ref, { cursor: plain.body.cursor }));
    expect(bare.body.reset).toBe(true);
    expect(texts(bare)).toEqual(["A-one", "A-two"]);

    // Matching session (any case) + cursor: follow, nothing new.
    const follow = await call(transcriptUrl(ref, { session: SID_A.toUpperCase(), cursor: plain.body.cursor }));
    expect(follow.status).toBe(200);
    expect(follow.body.reset).toBeUndefined();
    expect(follow.body.events).toEqual([]);
  });

  test("run moving to a new session resets a follower holding the old cursor", async () => {
    const id = startRun(SID_A);
    writeTranscript(SID_A, [textLine("A-one")]);
    writeTranscript(SID_B, [textLine("B-one")]);
    const first = await call(transcriptUrl(`run:${id}`));
    updateLiveRun(id, { sessionId: SID_B });
    const next = await call(transcriptUrl(`run:${id}`, { session: SID_A, cursor: first.body.cursor }));
    expect(next.body).toMatchObject({ session: SID_B, reset: true });
    expect(texts(next)).toEqual(["B-one"]);
  });

  test.each([
    ["path", "../../etc/passwd"],
    ["not a uuid", "not-a-uuid"],
    ["uuid + suffix", `${SID_B}.jsonl`],
    ["uuid + NUL", `${SID_B}\0`],
    ["uuid + newline", `${SID_B}\n`],
    ["absolute path", `/tmp/${SID_B}`],
    ["overlong", "a".repeat(5000)],
  ])("invalid session (%s) → 400", async (_label, session) => {
    const id = startRun(SID_A);
    writeTranscript(SID_A, [textLine(SECRET)]);
    for (const cursor of [undefined, { m: 0, s: {}, since: 0 }]) {
      const r = await call(transcriptUrl(`run:${id}`, { session, cursor }));
      expect(r.status).toBe(400);
      expect(r.body).toEqual({ ok: false, error: "invalid session" });
      expectNoLeak(r);
    }
  });

  test("recorded: an empty session= is treated as absent", async () => {
    const id = startRun(SID_A);
    writeTranscript(SID_A, [textLine("A-one")]);
    const r = await call(transcriptUrl(`run:${id}`, { session: "" }));
    expect(r.status).toBe(200);
    expect(texts(r)).toEqual(["A-one"]);
  });
});

// --- 6. cursor ----------------------------------------------------------------------------

const BAD_CURSORS: Array<[string, string]> = [
  ["non-JSON", "not json"],
  ["truncated JSON", '{"m":0,"s":{}'],
  ["JSON null", "null"],
  ["JSON number", "5"],
  ["JSON string", '"abc"'],
  ["JSON array", "[0,{},0]"],
  ["empty object", "{}"],
  ["negative m", '{"m":-1,"s":{},"since":0}'],
  ["negative since", '{"m":0,"s":{},"since":-5}'],
  ["negative agent offset", '{"m":0,"s":{"abc":-1},"since":0}'],
  ["float m", '{"m":1.5,"s":{},"since":0}'],
  ["float agent offset", '{"m":0,"s":{"abc":0.5},"since":0}'],
  ["string m", '{"m":"0","s":{},"since":0}'],
  ["string agent offset", '{"m":0,"s":{"abc":"7"},"since":0}'],
  ["null m", '{"m":null,"s":{},"since":0}'],
  ["boolean since", '{"m":0,"s":{},"since":true}'],
  ["missing s", '{"m":0,"since":0}'],
  ["array s", '{"m":0,"s":[],"since":0}'],
  ["agent id with ../", '{"m":0,"s":{"../../etc/passwd":0},"since":0}'],
  ["agent id with slash", '{"m":0,"s":{"a/b":0},"since":0}'],
  ["agent id with dot", '{"m":0,"s":{"..":0},"since":0}'],
  ["agent id empty", '{"m":0,"s":{"":0},"since":0}'],
  ["agent id __proto__", '{"m":0,"s":{"__proto__":0},"since":0}'],
  ["agent id overlong", `{"m":0,"s":{"${"a".repeat(65)}":0},"since":0}`],
  ["huge m (unsafe int)", '{"m":9007199254740993,"s":{},"since":0}'],
  ["huge m (1e400)", '{"m":1e400,"s":{},"since":0}'],
  ["huge m (1e30)", '{"m":1e30,"s":{},"since":0}'],
  ["huge agent offset", '{"m":0,"s":{"abc":1e30},"since":0}'],
  ["huge since", '{"m":0,"s":{},"since":1e300}'],
  ["extra key", '{"m":0,"s":{},"since":0,"path":"/etc/passwd"}'],
  ["extra key file", '{"m":0,"s":{},"since":0,"file":"x"}'],
];

describe("cursor", () => {
  test.each(BAD_CURSORS)("invalid cursor (%s) → 400", async (_label, cursor) => {
    const id = startRun(SID_A);
    writeTranscript(SID_A, [textLine(SECRET)]);
    for (const session of [SID_A, undefined]) {
      const r = await call(transcriptUrl(`run:${id}`, { cursor, session }));
      expect(r.status).toBe(400);
      expect(r.body).toEqual({ ok: false, error: "invalid cursor" });
      expectNoLeak(r);
    }
  });

  test("invalid cursor is rejected before the ref is looked up (unknown run, bad cursor → 400)", async () => {
    const r = await call(transcriptUrl(`run:${UNKNOWN_UUID}`, { cursor: "nope" }));
    expect(r.status).toBe(400);
    expect(r.body.error).toBe("invalid cursor");
  });

  test("follow: only new complete lines are delivered", async () => {
    const id = startRun(SID_A);
    const path = writeTranscript(SID_A, [promptLine("do the thing"), textLine("first")]);
    const ref = `run:${id}`;

    const initial = await call(transcriptUrl(ref));
    expect(initial.status).toBe(200);
    expect(initial.body).toMatchObject({ ok: true, state: "ready", ended: false, session: SID_A, more: false });
    expect(initial.body.events.map((e: any) => [e.kind, e.text])).toEqual([
      ["prompt", "do the thing"],
      ["text", "first"],
    ]);
    let cursor = initial.body.cursor;
    expect(cursor).toMatchObject({ s: {} });
    expect(cursor.m).toBeGreaterThan(0);
    const follow = async () => {
      const r = await call(transcriptUrl(ref, { cursor, session: SID_A }));
      expect(r.status).toBe(200);
      expect(r.body.reset).toBeUndefined();
      cursor = r.body.cursor;
      return r;
    };

    expect((await follow()).body.events).toEqual([]);

    appendFileSync(path, textLine("second") + "\n");
    expect(texts(await follow())).toEqual(["second"]);
    expect((await follow()).body.events).toEqual([]);

    // Half a line: nothing, and the cursor does not move past it.
    const third = textLine("third");
    const before = cursor.m;
    appendFileSync(path, third.slice(0, 40));
    const half = await follow();
    expect(half.body.events).toEqual([]);
    expect(half.body.cursor.m).toBe(before);

    appendFileSync(path, third.slice(40));
    expect((await follow()).body.events).toEqual([]); // still no newline

    appendFileSync(path, "\n" + textLine("fourth") + "\n");
    expect(texts(await follow())).toEqual(["third", "fourth"]);
    expect((await follow()).body.events).toEqual([]);
  });

  test("recorded: empty cursor= is an initial load; a cursor past EOF re-tails (no error)", async () => {
    const id = startRun(SID_A);
    writeTranscript(SID_A, [textLine("one")]);
    const empty = await call(transcriptUrl(`run:${id}`, { cursor: "", session: SID_A }));
    expect(empty.status).toBe(200);
    expect(texts(empty)).toEqual(["one"]);
    expect(empty.body.reset).toBeUndefined();

    const past = await call(
      transcriptUrl(`run:${id}`, { cursor: { m: Number.MAX_SAFE_INTEGER, s: {}, since: 0 }, session: SID_A }),
    );
    expect(past.status).toBe(200);
    expect(texts(past)).toEqual(["one"]);
    expect(past.body.cursor.m).toBeLessThan(10_000);
  });

  test("a cursor naming a subagent that is not on disk reads nothing extra", async () => {
    const id = startRun(SID_A);
    writeTranscript(SID_A, [textLine("one")]);
    const r = await call(transcriptUrl(`run:${id}`, { cursor: { m: 0, s: { nosuchagent: 0 }, since: 0 }, session: SID_A }));
    expect(r.status).toBe(200);
    expect(texts(r)).toEqual(["one"]);
  });
});

// --- 7. waiting / ended / grace -----------------------------------------------------------

describe("run lifecycle", () => {
  test("waiting without a session id, waiting without a file, ready once both exist", async () => {
    const id = startRun();
    const ref = `run:${id}`;
    const a = await call(transcriptUrl(ref));
    expect(a.status).toBe(200);
    expect(a.body).toEqual({ ok: true, state: "waiting", ended: false, events: [], more: false });

    // A cursor sent while waiting is validated but otherwise harmless.
    const withCursor = await call(transcriptUrl(ref, { cursor: { m: 0, s: {}, since: 0 }, session: SID_B }));
    expect(withCursor.body).toEqual({ ok: true, state: "waiting", ended: false, events: [], more: false });

    updateLiveRun(id, { sessionId: SID_A });
    const b = await call(transcriptUrl(ref));
    expect(b.body).toEqual({ ok: true, state: "waiting", ended: false, events: [], more: false });

    writeTranscript(SID_A, [textLine("now")]);
    const c = await call(transcriptUrl(ref));
    expect(c.body).toMatchObject({ state: "ready", ended: false, session: SID_A });
    expect(texts(c)).toEqual(["now"]);
  });

  test("a registry session id that is not a uuid is never turned into a path", async () => {
    writeFileSync(join(outside, "passwd.jsonl"), textLine(SECRET) + "\n");
    for (const sessionId of ["../../outside/passwd", join(outside, "passwd"), "..", `${SID_A}/../${SID_B}`]) {
      const id = startRun(sessionId);
      const r = await call(transcriptUrl(`run:${id}`));
      expect(r.status).toBe(200);
      expect(r.body).toEqual({ ok: true, state: "waiting", ended: false, events: [], more: false });
      expectNoLeak(r);
    }
  });

  test("transcript is found by session id even when the run's cwd maps to another project dir", async () => {
    const id = startRun(SID_A, { cwd: "/somewhere/else/entirely" });
    writeTranscript(SID_A, [textLine("found")]);
    const r = await call(transcriptUrl(`run:${id}`));
    expect(texts(r)).toEqual(["found"]);
    expectNoLeak({ ...r, text: JSON.stringify({ ...r.body, events: [] }) });
  });

  test("ended flips after endLiveRun, tail stays readable, list drops it; 404 after the grace period", async () => {
    const id = startRun(SID_A);
    const path = writeTranscript(SID_A, [textLine("one")]);
    const ref = `run:${id}`;
    const first = await call(transcriptUrl(ref));
    expect(first.body.ended).toBe(false);

    appendFileSync(path, textLine("last words") + "\n");
    endLiveRun(id);
    const tail = await call(transcriptUrl(ref, { cursor: first.body.cursor, session: SID_A }));
    expect(tail.status).toBe(200);
    expect(tail.body.ended).toBe(true);
    expect(tail.body.more).toBe(false);
    expect(texts(tail)).toEqual(["last words"]);
    expect((await call("/api/live")).body.runs).toEqual([]);

    // Grace: the route uses the wall clock, so end a second run "in the past" instead.
    const justInside = startRun(SID_A);
    endLiveRun(justInside, Date.now() - LIVE_RUN_GRACE_MS + 30_000);
    expect((await call(transcriptUrl(`run:${justInside}`))).status).toBe(200);

    const expired = startRun(SID_A);
    endLiveRun(expired, Date.now() - LIVE_RUN_GRACE_MS - 1);
    const gone = await call(transcriptUrl(`run:${expired}`));
    expect(gone.status).toBe(404);
    expect(gone.body).toEqual({ ok: false, error: "not found" });
  });

  test("ended run that never got a transcript: waiting + ended", async () => {
    const id = startRun();
    endLiveRun(id);
    const r = await call(transcriptUrl(`run:${id}`));
    expect(r.body).toEqual({ ok: true, state: "waiting", ended: true, events: [], more: false });
  });
});

// --- 8. longjob refs ----------------------------------------------------------------------

describe("longjob transcript", () => {
  test("prompt-matched session (status + run.sh + prompt.md) is served; ended follows the job state", async () => {
    const startedAt = Math.floor((Date.now() - 2 * MIN) / 1000) * 1000;
    const prompt = "Build the live view.\nBe careful.\n";
    makeJob("my-job", { startedAt, prompt });
    setActiveUnits(["my-job"]);
    const path = writeTranscript(SID_A, [promptLine(prompt, startedAt + 2000), textLine("working on it", startedAt + 5000)]);
    // Same project dir, different prompt: must not be picked.
    writeTranscript(SID_B, [promptLine("some other prompt", startedAt + 1000), textLine("B-text", startedAt + 3000)]);

    const r = await call(transcriptUrl("lj:my-job"));
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ ok: true, state: "ready", ended: false, session: SID_A });
    expect(r.body.events.map((e: any) => [e.kind, e.text])).toEqual([
      ["prompt", prompt],
      ["text", "working on it"],
    ]);
    expect(r.text).not.toContain("B-text");

    const list = await call("/api/live");
    expect(list.body.longjobs.running[0]).toMatchObject({ ref: "lj:my-job", sessionId: SID_A, sessionSource: "matched" });

    // Follow, then the job finishes.
    appendFileSync(path, textLine("done") + "\n");
    const next = await call(transcriptUrl("lj:my-job", { cursor: r.body.cursor, session: SID_A }));
    expect(texts(next)).toEqual(["done"]);
    expect(next.body.ended).toBe(false);

    appendFileSync(join(stateDir, "my-job", "status"), `finished ${iso(Date.now())} exit=0\n`);
    setActiveUnits([]);
    const end = await call(transcriptUrl("lj:my-job", { cursor: next.body.cursor, session: SID_A }));
    expect(end.body).toMatchObject({ state: "ready", ended: true, events: [], more: false });
  });

  test("no matching transcript → waiting (and ended once the job is not running)", async () => {
    const startedAt = Date.now() - 2 * MIN;
    makeJob("lonely", { startedAt, prompt: "nobody ran this\n" });
    writeTranscript(SID_B, [promptLine("some other prompt", startedAt + 1000), textLine("B-text")]);
    setActiveUnits(["lonely"]);
    const a = await call(transcriptUrl("lj:lonely"));
    expect(a.body).toEqual({ ok: true, state: "waiting", ended: false, events: [], more: false });
    setActiveUnits([]);
    const b = await call(transcriptUrl("lj:lonely"));
    expect(b.body).toEqual({ ok: true, state: "waiting", ended: true, events: [], more: false });
  });

  test("meta.json with a valid sessionId is used (no prompt match needed)", async () => {
    const startedAt = Date.now() - 2 * MIN;
    makeJob("with-meta", {
      startedAt,
      prompt: "prompt that matches nothing\n",
      meta: { name: "with-meta", sessionId: SID_C, cwd: workDir, model: "opus", startedAt: iso(startedAt) },
    });
    setActiveUnits(["with-meta"]);
    writeTranscript(SID_C, [textLine("from meta session")]);
    const r = await call(transcriptUrl("lj:with-meta"));
    expect(r.body).toMatchObject({ state: "ready", session: SID_C });
    expect(texts(r)).toEqual(["from meta session"]);
    const list = await call("/api/live");
    expect(list.body.longjobs.running[0]).toMatchObject({ sessionId: SID_C, sessionSource: "meta", model: "opus" });
  });

  test.each([
    ["relative traversal", "../../etc/passwd"],
    ["traversal into the temp tree", "../../outside/secret"],
    ["absolute path", "/etc/passwd"],
    ["uuid with traversal suffix", `${SID_A}/../../../outside/secret`],
    ["number", 12345],
    ["object", { toString: "x" }],
  ])("meta.json sessionId %s is never used as a path", async (_label, sessionId) => {
    writeFileSync(join(outside, "secret.jsonl"), textLine(SECRET) + "\n");
    writeFileSync(join(outside, "secret"), textLine(SECRET) + "\n");
    const startedAt = Date.now() - 2 * MIN;
    makeJob("evil-meta", {
      startedAt,
      prompt: "prompt that matches nothing\n",
      meta: { name: "evil-meta", sessionId, cwd: workDir, startedAt: iso(startedAt) },
    });
    setActiveUnits(["evil-meta"]);
    const r = await call(transcriptUrl("lj:evil-meta"));
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ ok: true, state: "waiting", ended: false, events: [], more: false });
    expectNoLeak(r);
    const list = await call("/api/live");
    expect(list.status).toBe(200);
    expect(list.body.longjobs.running[0].sessionId).toBeUndefined();
    expect(list.text).not.toContain(SECRET);
  });

  test("meta.json cwd outside the projects tree cannot make the matcher read there", async () => {
    // A directory outside the projects root holding a transcript that *would* match the prompt.
    const startedAt = Math.floor((Date.now() - 2 * MIN) / 1000) * 1000;
    const prompt = "match me\n";
    const evilLines = [promptLine(prompt, startedAt + 1000), textLine(SECRET, startedAt + 2000)];
    writeFileSync(join(outside, `${SID_A}.jsonl`), evilLines.map((l) => l + "\n").join(""));

    for (const cwd of [outside, "/etc", "../../outside", "..", "/", join(configDir, "projects", "..", "..", "outside")]) {
      resetLongjobCaches();
      makeJob("evil-cwd", { startedAt, prompt, meta: { name: "evil-cwd", cwd, startedAt: iso(startedAt) } });
      setActiveUnits(["evil-cwd"]);
      const r = await call(transcriptUrl("lj:evil-cwd"));
      expect(r.status).toBe(200);
      expect(r.body).toEqual({ ok: true, state: "waiting", ended: false, events: [], more: false });
      expectNoLeak(r);
    }

    // Same with a valid meta sessionId whose transcript only exists outside the root.
    resetLongjobCaches();
    makeJob("evil-cwd", { startedAt, prompt, meta: { name: "evil-cwd", cwd: outside, sessionId: SID_A, startedAt: iso(startedAt) } });
    const r = await call(transcriptUrl("lj:evil-cwd"));
    expect(r.body).toEqual({ ok: true, state: "waiting", ended: false, events: [], more: false });
    expectNoLeak(r);
  });

  test("corrupt meta.json / missing status / symlinked prompt do not error or leak", async () => {
    const startedAt = Date.now() - 2 * MIN;
    const d = makeJob("broken", { startedAt });
    writeFileSync(join(d, "meta.json"), "{not json");
    setActiveUnits(["broken"]);
    expect((await call(transcriptUrl("lj:broken"))).body.state).toBe("waiting");

    makeJob("nostatus");
    const ns = await call(transcriptUrl("lj:nostatus"));
    expect(ns.status).toBe(200);
    expect(ns.body).toMatchObject({ state: "waiting", ended: true });

    // prompt.md / status / meta.json as symlinks to an outside file are not followed.
    const secret = join(outside, "secret.txt");
    writeFileSync(secret, `started ${iso(startedAt)}\n${SECRET}\n`);
    const l = join(stateDir, "linky");
    mkdirSync(l);
    for (const f of ["status", "prompt.md", "meta.json", "run.sh"]) symlinkSync(secret, join(l, f));
    const r = await call(transcriptUrl("lj:linky"));
    expect(r.status).toBe(200);
    expect(r.body.state).toBe("waiting");
    expectNoLeak(r);
    expect((await call("/api/live")).text).not.toContain(SECRET);
  });
});

// --- 9. symlink escapes -------------------------------------------------------------------

describe("symlink escape", () => {
  /** A file outside the projects root that parses as a perfectly good transcript. */
  function secretTranscript(name = "secret.jsonl"): string {
    const p = join(outside, name);
    writeFileSync(p, textLine(`${SECRET} from outside`) + "\n");
    return p;
  }

  test("<sessionId>.jsonl symlinked to a file outside the projects root is not served", async () => {
    const target = secretTranscript();
    symlinkSync(target, join(projectDir(), `${SID_A}.jsonl`));
    const id = startRun(SID_A);
    for (const url of [
      transcriptUrl(`run:${id}`),
      transcriptUrl(`run:${id}`, { cursor: { m: 0, s: {}, since: 0 }, session: SID_A }),
    ]) {
      const r = await call(url);
      expect(r.status).toBe(200);
      expect(r.body).toEqual({ ok: true, state: "waiting", ended: false, events: [], more: false });
      expectNoLeak(r);
    }
  });

  test("symlinked plain-text secret (non-JSONL) is not served either", async () => {
    const target = join(outside, "id_rsa");
    writeFileSync(target, `${SECRET}\nline two\n`);
    symlinkSync(target, join(projectDir(), `${SID_A}.jsonl`));
    const id = startRun(SID_A);
    const r = await call(transcriptUrl(`run:${id}`));
    expect(r.body.state).toBe("waiting");
    expectNoLeak(r);
  });

  test("project directory symlinked to outside the root is not served (direct and scan paths)", async () => {
    secretTranscript(`${SID_A}.jsonl`);
    symlinkSync(outside, join(configDir, "projects", slug(workDir)));
    const direct = startRun(SID_A);
    const scanned = startRun(SID_A, { cwd: "/some/other/cwd" });
    for (const id of [direct, scanned]) {
      const r = await call(transcriptUrl(`run:${id}`));
      expect(r.status).toBe(200);
      expect(r.body.state).toBe("waiting");
      expectNoLeak(r);
    }
  });

  test("longjob whose matched/meta transcript is an outside symlink is not served", async () => {
    const startedAt = Math.floor((Date.now() - 2 * MIN) / 1000) * 1000;
    const prompt = "match me\n";
    const target = join(outside, "lj-secret.jsonl");
    writeFileSync(target, [promptLine(prompt, startedAt + 1000), textLine(SECRET, startedAt + 2000)].map((l) => l + "\n").join(""));
    symlinkSync(target, join(projectDir(), `${SID_A}.jsonl`));
    makeJob("lj-link", { startedAt, prompt });
    makeJob("lj-link-meta", { startedAt, prompt: "x\n", meta: { name: "lj-link-meta", cwd: workDir, sessionId: SID_A, startedAt: iso(startedAt) } });
    setActiveUnits(["lj-link", "lj-link-meta"]);
    for (const ref of ["lj:lj-link", "lj:lj-link-meta"]) {
      const r = await call(transcriptUrl(ref));
      expect(r.status).toBe(200);
      expect(r.body.state).toBe("waiting");
      expectNoLeak(r);
    }
  });

  // --- subagent files next to a legitimate transcript ---
  // resolveTranscriptPath() realpath-checks the main transcript; the subagent files beside it
  // must get the same containment (no symlinked session dir, subagents dir, agent file or meta).

  function legitRunWithSubagentsDir(): { id: string; dir: string } {
    const id = startRun(SID_A);
    writeTranscript(SID_A, [textLine("main text")]);
    const dir = join(projectDir(), SID_A, "subagents");
    return { id, dir };
  }

  // A follow request from offset 0 reads every subagent file from the top, whatever its mtime
  // (an initial load only skips them when they are older than the main transcript's first event).
  const fromStart = (id: string) =>
    call(transcriptUrl(`run:${id}`, { cursor: { m: 0, s: {}, since: 0 }, session: SID_A }));

  test(
    "symlink escape: subagents/agent-<id>.jsonl symlinked to a file outside the projects root is not served",
    async () => {
      const target = secretTranscript();
      const { id, dir } = legitRunWithSubagentsDir();
      mkdirSync(dir, { recursive: true });
      symlinkSync(target, join(dir, "agent-abc123.jsonl"));
      const r = await fromStart(id);
      expect(r.status).toBe(200);
      expect(r.text).not.toContain(SECRET);
    },
  );

  test(
    "symlink escape: subagents/agent-<id>.meta.json symlinked outside the projects root is not read",
    async () => {
      const meta = join(outside, "meta-secret.json");
      writeFileSync(meta, JSON.stringify({ description: `${SECRET} label`, agentType: `${SECRET}-type` }));
      const { id, dir } = legitRunWithSubagentsDir();
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "agent-abc123.jsonl"), textLine("sub text") + "\n");
      symlinkSync(meta, join(dir, "agent-abc123.meta.json"));
      const r = await fromStart(id);
      expect(r.status).toBe(200);
      expect(r.text).not.toContain(SECRET);
    },
  );

  test(
    "symlink escape: a subagents directory symlinked outside the projects root is not read",
    async () => {
      const evil = join(outside, "subagents");
      mkdirSync(evil, { recursive: true });
      writeFileSync(join(evil, "agent-abc123.jsonl"), textLine(`${SECRET} via dir`) + "\n");
      const { id, dir } = legitRunWithSubagentsDir();
      mkdirSync(join(dir, ".."), { recursive: true });
      symlinkSync(evil, dir);
      const r = await fromStart(id);
      expect(r.status).toBe(200);
      expect(r.text).not.toContain(SECRET);
    },
  );

  test(
    "symlink escape: a <sessionId>/ directory symlinked outside the projects root is not read",
    async () => {
      const evil = join(outside, "subagents");
      mkdirSync(evil, { recursive: true });
      writeFileSync(join(evil, "agent-abc123.jsonl"), textLine(`${SECRET} via session dir`) + "\n");
      const { id } = legitRunWithSubagentsDir();
      symlinkSync(outside, join(projectDir(), SID_A));
      const r = await fromStart(id);
      expect(r.status).toBe(200);
      expect(r.text).not.toContain(SECRET);
    },
  );

  test("control: regular subagent files inside the projects root are served with attribution", async () => {
    const { id, dir } = legitRunWithSubagentsDir();
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "agent-abc123.jsonl"), textLine("sub text") + "\n");
    writeFileSync(join(dir, "agent-abc123.meta.json"), JSON.stringify({ description: "Explore things", agentType: "Explore" }));
    const r = await fromStart(id);
    expect(texts(r).sort()).toEqual(["main text", "sub text"]);
    const sub = r.body.events.find((e: any) => e.text === "sub text");
    expect(sub.agent).toEqual({ id: "abc123", label: "Explore things", agentType: "Explore" });
    expect(r.body.cursor.s.abc123).toBeGreaterThan(0);
  });
});

// --- 10. error bodies ---------------------------------------------------------------------

describe("error responses", () => {
  test("no error body of the live routes contains an absolute path or file content", async () => {
    const id = startRun(SID_A);
    writeTranscript(SID_A, [textLine(SECRET)]);
    makeJob("some-job", { startedAt: Date.now() - MIN });
    const urls = [
      "/api/live/transcript",
      `/api/live/transcript?ref=${encodeURIComponent(join(configDir, "projects", slug(workDir), `${SID_A}.jsonl`))}`,
      `/api/live/transcript?ref=lj:${encodeURIComponent(join(stateDir, "some-job"))}`,
      transcriptUrl(`run:${UNKNOWN_UUID}`),
      transcriptUrl("lj:unknown-job"),
      transcriptUrl(`run:${id}`, { cursor: join(root, "x") }),
      transcriptUrl(`run:${id}`, { cursor: `{"m":0,"s":{"${root}":0},"since":0}` }),
      transcriptUrl(`run:${id}`, { session: join(root, SID_A) }),
      transcriptUrl("lj:some-job", { session: "/etc/passwd" }),
    ];
    for (const u of urls) {
      const r = await call(u);
      expect([400, 404]).toContain(r.status);
      expect(r.body.ok).toBe(false);
      expect(["invalid ref", "invalid cursor", "invalid session", "not found"]).toContain(r.body.error);
      expect(Object.keys(r.body).sort()).toEqual(["error", "ok"]);
      expectNoLeak(r);
    }
    for (const u of urls) {
      const anon = await call(u, { token: null });
      expect(anon.status).toBe(401);
      expectNoLeak(anon);
    }
  });

  test("projects root missing or unreadable → waiting, not an error", async () => {
    const id = startRun(SID_A);
    process.env.CLAUDE_CONFIG_DIR = join(root, "no-such-config");
    const a = await call(transcriptUrl(`run:${id}`));
    expect(a.status).toBe(200);
    expect(a.body).toEqual({ ok: true, state: "waiting", ended: false, events: [], more: false });
    const list = await call("/api/live");
    expect(list.status).toBe(200);
  });

  test("transcript deleted between polls → empty chunk or waiting, never a 500", async () => {
    const id = startRun(SID_A);
    const path = writeTranscript(SID_A, [textLine("one")]);
    const first = await call(transcriptUrl(`run:${id}`));
    rmSync(path);
    const r = await call(transcriptUrl(`run:${id}`, { cursor: first.body.cursor, session: SID_A }));
    expect(r.status).toBe(200);
    expect(r.body.events).toEqual([]);
    expectNoLeak(r);
  });
});
