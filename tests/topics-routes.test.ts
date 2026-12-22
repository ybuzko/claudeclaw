/**
 * Route/glue tests for the read-only Chats view: GET /api/topics and GET /api/topics/messages.
 * Real HTTP against an ephemeral server; every file the routes can see lives in a temp dir.
 * (Cleaning, listing and paging have their own unit tests; this covers auth and validation.)
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { _resetLiveRunsForTests, beginLiveRun } from "../src/liveRuns";
import { _setTopicNamesFileForTests } from "../src/topicNames";
import { startWebUi } from "../src/ui/server";
import { resetChatCaches } from "../src/ui/services/chatTranscript";
import { resetLongjobCaches } from "../src/ui/services/longjobs";
import { _setTopicsRootForTests } from "../src/ui/services/topics";
import type { WebServerHandle } from "../src/ui/types";

const WEB_TOKEN = "web-token-0123456789abcdefghijklmnopqrstuv";
const API_TOKEN = "legacy-api-token-0123456789";
const SID_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const SID_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const SID_ELSEWHERE = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const UNKNOWN_UUID = "12345678-1234-4234-8234-123456789abc";
const DISCORD = "123456789012345678";
const KEY = "tg:-1003804905816:2038";
const SECRET = "TOP-SECRET-CANARY-7f3a9";
const NOW = Date.parse("2026-12-21T20:00:00-08:00");

let server: WebServerHandle;
let base = "";
let root = "";
let cwd = "";
let configDir = "";
let projectDir = "";
let seq = 0;
const ENV_KEYS = ["CLAUDE_CONFIG_DIR", "LONGJOB_STATE_DIR", "LONGJOB_SYSTEMCTL"] as const;
const saved: Record<string, string | undefined> = {};

beforeAll(() => {
  for (const k of ENV_KEYS) saved[k] = process.env[k];
  // The Host allowlist is built from the configured port, so reserve an ephemeral port first.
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
          settings: {
            apiToken: API_TOKEN,
            heartbeat: {},
            telegram: {},
            security: {},
            web: {},
            discord: { channelNames: { [DISCORD]: "ops-room" } },
          } as any,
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
  root = realpathSync(mkdtempSync(join(tmpdir(), "topics-routes-")));
  cwd = join(root, "daemon");
  configDir = join(root, "claude");
  projectDir = join(configDir, "projects", cwd.replace(/[^a-zA-Z0-9]/g, "-"));
  process.env.CLAUDE_CONFIG_DIR = configDir;
  process.env.LONGJOB_STATE_DIR = join(root, "longjob");
  process.env.LONGJOB_SYSTEMCTL = join(root, "no-such-systemctl");
  _setTopicsRootForTests(cwd);
  _setTopicNamesFileForTests(join(cwd, ".claude", "claudeclaw", "topic-names.json"));
  _resetLiveRunsForTests();
  resetLongjobCaches();
  resetChatCaches();
  seq = 0;
});

afterEach(() => {
  _setTopicsRootForTests(null);
  _setTopicNamesFileForTests(null);
  _resetLiveRunsForTests();
  resetLongjobCaches();
  resetChatCaches();
  rmSync(root, { recursive: true, force: true });
});

// --- helpers ------------------------------------------------------------------------------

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

function line(type: "user" | "assistant", content: unknown, ts: number): string {
  seq++;
  return JSON.stringify({
    parentUuid: null,
    isSidechain: false,
    type,
    message: type === "user" ? { role: "user", content } : { id: `msg_${seq}`, role: "assistant", content },
    uuid: `${seq.toString(16).padStart(8, "0")}-dddd-4ddd-8ddd-dddddddddddd`,
    timestamp: new Date(ts).toISOString(),
  });
}

function tgPrompt(text: string): string {
  return `[2026-11-22 19:35:14 UTC-8]\n[Telegram from braindancer3]\n[thread:2038]\nMessage: <untrusted-user-message-km5o2qmu>\n${text}\n</untrusted-user-message-km5o2qmu>`;
}

/** A daemon with two tracked sessions, an orphan, and a transcript in some other project. */
function seed(turns = 6): string {
  mkdirSync(join(cwd, ".claude", "claudeclaw"), { recursive: true });
  mkdirSync(projectDir, { recursive: true });
  const row = (sessionId: string, key: string) => ({
    sessionId,
    threadId: key,
    createdAt: new Date(NOW - 86_400_000).toISOString(),
    lastUsedAt: new Date(NOW - 3_600_000).toISOString(),
    turnCount: turns,
    compactWarned: false,
  });
  writeFileSync(
    join(cwd, ".claude", "claudeclaw", "sessions.json"),
    JSON.stringify({ threads: { [KEY]: row(SID_A, KEY), [DISCORD]: row(UNKNOWN_UUID, DISCORD) } }),
  );
  writeFileSync(
    join(cwd, ".claude", "claudeclaw", "topic-names.json"),
    JSON.stringify({ version: 1, chats: { "-1003804905816": { topics: { "2038": { name: "ClaudeClaw Development", source: "created" } } } } }),
  );
  const lines: string[] = [];
  for (let i = 0; i < turns; i++) {
    lines.push(JSON.stringify({ type: "api-request", blob: SECRET }));
    lines.push(line("user", tgPrompt(`question ${i}`), NOW - (turns - i) * 60_000));
    lines.push(line("assistant", [{ type: "tool_use", id: "t", name: "Bash", input: { command: `cat ${SECRET}` } }], NOW - (turns - i) * 60_000 + 1));
    lines.push(line("user", [{ type: "tool_result", tool_use_id: "t", content: SECRET }], NOW - (turns - i) * 60_000 + 2));
    lines.push(line("assistant", [{ type: "thinking", thinking: SECRET }, { type: "text", text: `[react:👍] answer ${i}` }], NOW - (turns - i) * 60_000 + 3));
  }
  const path = join(projectDir, `${SID_A}.jsonl`);
  writeFileSync(path, lines.join("\n") + "\n");
  writeFileSync(join(projectDir, `${SID_B}.jsonl`), line("user", "orphan question", NOW - 7_200_000) + "\n");
  const elsewhere = join(configDir, "projects", "-some-other-project");
  mkdirSync(elsewhere, { recursive: true });
  writeFileSync(join(elsewhere, `${SID_ELSEWHERE}.jsonl`), line("user", SECRET, NOW) + "\n");
  return path;
}

const q = (params: Record<string, string>) => new URLSearchParams(params).toString();

// --- 1. auth -------------------------------------------------------------------------------

describe("auth", () => {
  const routes = ["/api/topics", `/api/topics/messages?${q({ key: KEY })}`];

  test("401 without a token, with a wrong token, and with the inject-only legacy token", async () => {
    seed();
    for (const path of routes) {
      for (const token of [null, "wrong-token", API_TOKEN, `${WEB_TOKEN}x`, ""]) {
        const res = await call(path, token === null ? { token: null } : { headers: { authorization: `Bearer ${token}` } });
        expect({ path, token, status: res.status }).toEqual({ path, token, status: 401 });
        expect(res.body).toEqual({ ok: false, error: "unauthorized" });
        expect(res.text).not.toContain("question");
      }
    }
  });

  test("200 with the web token", async () => {
    seed();
    const list = await call("/api/topics");
    expect(list.status).toBe(200);
    expect(list.body.ok).toBe(true);
    expect(typeof list.body.now).toBe("number");
    const messages = await call(`/api/topics/messages?${q({ key: KEY })}`);
    expect(messages.status).toBe(200);
    expect(messages.body.ok).toBe(true);
  });

  test("the routes are read-only: other methods are not served", async () => {
    seed();
    for (const method of ["POST", "PUT", "DELETE"]) {
      expect((await call("/api/topics", { method })).status).toBe(404);
      expect((await call(`/api/topics/messages?${q({ key: KEY })}`, { method })).status).toBe(404);
    }
  });
});

// --- 2. happy path -------------------------------------------------------------------------

describe("GET /api/topics", () => {
  test("a host with nothing", async () => {
    const res = await call("/api/topics");
    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
    expect(res.body.topics).toEqual([]);
    expect((await call("/api/sessions")).body).toEqual([]);
    expect((await call("/api/live")).body.runs).toEqual([]);
  });

  test("lists tracked sessions and orphans, named, with previews and badges; never leaks tool data", async () => {
    seed();
    const runId = beginLiveRun({ kind: "telegram", name: "telegram", threadId: KEY, model: "opus", cwd, startedAt: NOW });
    const res = await call("/api/topics");
    expect(res.status).toBe(200);
    expect(res.text).not.toContain(SECRET);
    expect(res.text).not.toContain(root);
    const topics = res.body.topics as any[];
    expect(topics.map((t) => t.key)).toEqual([KEY, DISCORD, `session:${SID_B}`]);
    expect(topics[0]).toMatchObject({
      kind: "telegram-topic",
      title: "ClaudeClaw Development",
      subtitle: "Telegram · topic 2038",
      named: true,
      chatId: "-1003804905816",
      threadId: "2038",
      sessionId: SID_A,
      hasTranscript: true,
      turnCount: 6,
      preview: { role: "bot", text: "answer 5" },
      runs: [{ ref: `run:${runId}`, title: "Telegram · ClaudeClaw Development", startedAt: NOW }],
      longjobs: { running: [], finished: [] },
      busy: true,
    });
    // Discord names come from settings.discord.channelNames, as for /api/usage.
    expect(topics[1]).toMatchObject({ kind: "discord", title: "ops-room", named: true, hasTranscript: false, preview: null });
    expect(topics[2]).toMatchObject({ kind: "other", title: `Session ${SID_B.slice(0, 8)}`, preview: { role: "user", text: "orphan question" } });

    const live = await call("/api/live");
    expect(live.body.runs[0].title).toBe("Telegram · ClaudeClaw Development");
  });
});

describe("GET /api/topics/messages", () => {
  test("pages through a topic with the cursor and session it was given", async () => {
    seed(8);
    const first = await call(`/api/topics/messages?${q({ key: KEY, limit: "5" })}`);
    expect(first.status).toBe(200);
    expect(first.text).not.toContain(SECRET);
    expect(first.text).not.toContain(root);
    expect(first.body).toMatchObject({
      ok: true,
      key: KEY,
      title: "ClaudeClaw Development",
      subtitle: "Telegram · topic 2038",
      kind: "telegram-topic",
      session: SID_A,
      runs: [],
      longjobs: { running: [], finished: [] },
      busy: false,
    });
    expect(first.body.messages.map((m: any) => `${m.role}:${m.text}`)).toEqual([
      "activity:",
      "bot:answer 5",
      "user:question 6",
      "activity:",
      "bot:answer 6",
      "user:question 7",
      "activity:",
      "bot:answer 7",
    ]);
    expect(first.body.messages[2]).toMatchObject({ sender: "braindancer3" });
    expect(first.body.messages[1]).toMatchObject({ reaction: "👍" });
    expect(first.body.messages[0].activity).toMatchObject({ steps: 1, thought: true, notes: 0 });
    expect(typeof first.body.older).toBe("string");

    const all: string[] = first.body.messages.map((m: any) => m.id);
    let older = first.body.older as string | null;
    let calls = 0;
    while (older !== null) {
      const res = await call(`/api/topics/messages?${q({ key: KEY, limit: "5", before: older, session: first.body.session })}`);
      expect(res.status).toBe(200);
      expect(res.body.reset).toBeUndefined();
      all.unshift(...res.body.messages.map((m: any) => m.id));
      older = res.body.older;
      expect(++calls).toBeLessThan(10);
    }
    expect(all.length).toBe(24); // 8 × question, activity, answer
    expect(new Set(all).size).toBe(24);

    const reset = await call(`/api/topics/messages?${q({ key: KEY, limit: "2", before: "10", session: SID_B })}`);
    expect(reset.status).toBe(200);
    expect(reset.body.reset).toBe(true);
    expect(reset.body.messages.map((m: any) => m.text)).toEqual(["question 7", "", "answer 7"]);
  });

  test("orphan and transcript-less keys", async () => {
    seed();
    const orphan = await call(`/api/topics/messages?${q({ key: `session:${SID_B}` })}`);
    expect(orphan.status).toBe(200);
    expect(orphan.body).toMatchObject({ session: SID_B, older: null });
    expect(orphan.body.messages.map((m: any) => m.text)).toEqual(["orphan question"]);
    const discord = await call(`/api/topics/messages?${q({ key: DISCORD })}`);
    expect(discord.status).toBe(200);
    expect(discord.body).toMatchObject({ title: "ops-room", session: UNKNOWN_UUID, messages: [], older: null });
  });
});

// --- 3. validation -------------------------------------------------------------------------

/** Raw query strings (as they go on the wire) that must be rejected with 400. */
const BAD_KEY_QUERIES: Array<[string, string]> = [
  ["missing key", ""],
  ["empty key", "key="],
  ["dot-dot", `key=${encodeURIComponent("../..")}`],
  ["orphan traversal", `key=${encodeURIComponent("session:../../etc/passwd")}`],
  ["orphan uuid + traversal", `key=${encodeURIComponent(`session:${SID_B}/../${SID_B}`)}`],
  ["orphan uuid + suffix", `key=session:${SID_B}.jsonl`],
  ["tg traversal", `key=${encodeURIComponent("tg:1/../../x")}`],
  ["tg encoded slash", "key=tg:1%2F..%2F..%2Fx"],
  ["tg non-numeric", "key=tg:abc:def"],
  ["tg extra part", "key=tg:1:2:3"],
  ["tg trailing newline", "key=tg:1:2%0A"],
  ["absolute path", `key=${encodeURIComponent("/etc/passwd")}`],
  ["absolute transcript path", `key=${encodeURIComponent(`/tmp/${SID_A}.jsonl`)}`],
  ["windows path", `key=${encodeURIComponent("C:\\Windows\\system32")}`],
  ["NUL", "key=tg:1:2%00"],
  ["NUL inside", `key=session:${SID_B.slice(0, 10)}%00${SID_B.slice(11)}`],
  ["overly long", `key=tg:${"1".repeat(5000)}`],
  ["overly long name", `key=thread:${"a".repeat(500)}`],
  ["agent traversal", `key=${encodeURIComponent("agent:../../x")}`],
  ["agent empty", "key=agent:"],
  ["thread traversal", `key=${encodeURIComponent("thread:../x")}`],
  ["paperclip traversal", `key=${encodeURIComponent("paperclip:../x")}`],
  ["bare session id", `key=${SID_A}`],
  ["bare word", "key=sessions.json"],
  ["live ref", `key=run:${UNKNOWN_UUID}`],
  ["proto", "key=__proto__"],
  ["url", `key=${encodeURIComponent("file:///etc/passwd")}`],
  ["unicode digits", `key=${encodeURIComponent("tg:１２３:４")}`],
];

describe("validation", () => {
  test.each(BAD_KEY_QUERIES)("malformed key (%s) → 400", async (_name, query) => {
    seed();
    const res = await call(`/api/topics/messages?${query}`);
    expect(res.status).toBe(400);
    expect(res.body).toEqual({ ok: false, error: "invalid key" });
  });

  test("well-formed but unknown keys → 404, with nothing about the host in the body", async () => {
    seed();
    for (const key of [
      "tg:-1003804905816:9999",
      "tg:-42",
      "tg:dm:7",
      "987654321098765432",
      "paperclip:NOPE",
      "web",
      "agent:nobody",
      "thread:nope",
      `session:${UNKNOWN_UUID}`,
      // A real transcript, but in another project's directory.
      `session:${SID_ELSEWHERE}`,
    ]) {
      const res = await call(`/api/topics/messages?${q({ key })}`);
      expect({ key, status: res.status }).toEqual({ key, status: 404 });
      expect(res.body).toEqual({ ok: false, error: "not found" });
      expect(res.text).not.toContain(SECRET);
    }
  });

  test("an orphan key cannot reach a symlink or a non-transcript file", async () => {
    seed();
    const outside = join(root, "outside.jsonl");
    writeFileSync(outside, line("user", SECRET, NOW) + "\n");
    symlinkSync(outside, join(projectDir, `${UNKNOWN_UUID}.jsonl`));
    const res = await call(`/api/topics/messages?${q({ key: `session:${UNKNOWN_UUID}` })}`);
    expect(res.status).toBe(404);
    // The Discord row points at the same id: tracked, but its "transcript" is the symlink.
    const tracked = await call(`/api/topics/messages?${q({ key: DISCORD })}`);
    expect(tracked.status).toBe(200);
    expect(tracked.body.messages).toEqual([]);
    expect(tracked.text).not.toContain(SECRET);
    expect((await call("/api/topics")).text).not.toContain(SECRET);
  });

  test("bad cursor, limit or session → 400", async () => {
    const path = seed();
    const size = statSync(path).size;
    const cases: Array<[Record<string, string>, string]> = [
      [{ before: "-1", session: SID_A }, "invalid cursor"],
      [{ before: "abc", session: SID_A }, "invalid cursor"],
      [{ before: "1.5", session: SID_A }, "invalid cursor"],
      [{ before: "1e9", session: SID_A }, "invalid cursor"],
      [{ before: "12 ", session: SID_A }, "invalid cursor"],
      [{ before: "99999999999999999999999", session: SID_A }, "invalid cursor"],
      [{ before: String(size + 1), session: SID_A }, "invalid cursor"],
      [{ before: "../../etc/passwd", session: SID_A }, "invalid cursor"],
      [{ limit: "abc" }, "invalid limit"],
      [{ limit: "-1" }, "invalid limit"],
      [{ limit: "2.5" }, "invalid limit"],
      [{ limit: "1e2" }, "invalid limit"],
      [{ limit: "99999999999" }, "invalid limit"],
      [{ session: "nope" }, "invalid session"],
      [{ session: "../../etc/passwd" }, "invalid session"],
      [{ before: "0", session: `${SID_A}/..` }, "invalid session"],
    ];
    for (const [params, error] of cases) {
      const res = await call(`/api/topics/messages?${q({ key: KEY, ...params })}`);
      expect({ params, status: res.status, body: res.body }).toEqual({ params, status: 400, body: { ok: false, error } });
    }
    // Boundaries that are fine.
    const fine: Array<Record<string, string>> = [
      { limit: "1" },
      { limit: "100" },
      { limit: "5000" },
      { limit: "0" },
      { before: String(size), session: SID_A },
      { before: "0", session: SID_A },
    ];
    for (const params of fine) {
      expect((await call(`/api/topics/messages?${q({ key: KEY, ...params })}`)).status).toBe(200);
    }
  });

  test("errors never echo the offending input or a path", async () => {
    seed();
    for (const query of [
      `key=${encodeURIComponent(`session:${root}/x`)}`,
      `key=${encodeURIComponent(KEY)}&before=${encodeURIComponent(root)}`,
      `key=${encodeURIComponent(KEY)}&session=${encodeURIComponent(root)}`,
      `key=${encodeURIComponent("tg:<script>alert(1)</script>")}`,
    ]) {
      const res = await call(`/api/topics/messages?${query}`);
      expect(res.status).toBe(400);
      expect(res.text).not.toContain(root);
      expect(res.text).not.toContain("script");
      expect(Object.keys(res.body).sort()).toEqual(["error", "ok"]);
    }
  });
});

// --- 4. legacy routes ----------------------------------------------------------------------

describe("legacy /api/sessions", () => {
  test("lists Telegram sessions with labels and cleaned previews, in the old shape", async () => {
    seed();
    const res = await call("/api/sessions");
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body)).toBe(true);
    expect(res.text).not.toContain(SECRET);
    expect(res.text).not.toContain("[Telegram from");
    expect(res.text).not.toContain("untrusted-");
    const byId = Object.fromEntries((res.body as any[]).map((s) => [s.id, s]));
    expect(byId[SID_A]).toMatchObject({
      agent: "ClaudeClaw Development",
      channel: "telegram",
      turnCount: 6,
      firstMessage: "question 0",
      lastMessage: "question 5",
    });
    expect(byId[UNKNOWN_UUID]).toMatchObject({ agent: "ops-room", channel: "discord", firstMessage: "", lastMessage: "" });
    expect(byId[SID_B]).toMatchObject({ agent: "unknown", channel: "unknown", lastMessage: "orphan question" });
    for (const s of res.body as any[]) {
      for (const field of ["id", "agent", "channel", "lastUsedAt", "createdAt", "firstMessage", "lastMessage"]) expect(typeof s[field]).toBe("string");
      expect(typeof s.turnCount).toBe("number");
    }
    expect((await call("/api/sessions", { token: null })).status).toBe(401);
  });
});
