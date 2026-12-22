/**
 * Chats view services: the topic list (naming, ordering, activity badges, longjob mapping)
 * and paged history over synthetic transcripts. Everything lives in a temp dir: the session
 * files under a fake daemon cwd, transcripts under a fake CLAUDE_CONFIG_DIR, longjobs under
 * a fake state dir with a fake systemctl.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import {
  appendFileSync,
  chmodSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { _resetLiveRunsForTests, beginLiveRun, endLiveRun } from "../src/liveRuns";
import { wrapUntrusted } from "../src/prompt-safety";
import { _setTopicNamesFileForTests } from "../src/topicNames";
import { chatReadStats, MAX_MESSAGE_CHARS, readChatPage, resetChatCaches } from "../src/ui/services/chatTranscript";
import { buildLiveList, describeRun, toLongjobEntry } from "../src/ui/services/live";
import { resetLongjobCaches } from "../src/ui/services/longjobs";
import { listSessions, readSessionMessages } from "../src/ui/services/sessions";
import {
  _setTopicsRootForTests,
  listTopics,
  parseTopicKey,
  readTopicMessages,
  type TopicMessage,
  type TopicMessagesResponse,
  type TopicSummary,
} from "../src/ui/services/topics";

const CHAT = "-1003804905816";
const NOW = Date.parse("2026-12-21T20:00:00-08:00");
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

let root = "";
let cwd = "";
let configDir = "";
let projectDir = "";
let stateDir = "";
let uuidSeq = 0;
const ENV_KEYS = ["CLAUDE_CONFIG_DIR", "LONGJOB_STATE_DIR", "LONGJOB_SYSTEMCTL"] as const;
const saved: Record<string, string | undefined> = {};

beforeAll(() => {
  for (const k of ENV_KEYS) saved[k] = process.env[k];
});

afterAll(() => {
  for (const k of ENV_KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "topics-")));
  cwd = join(root, "daemon");
  configDir = join(root, "claude");
  stateDir = join(root, "longjob");
  projectDir = join(configDir, "projects", cwd.replace(/[^a-zA-Z0-9]/g, "-"));
  for (const d of [join(cwd, ".claude", "claudeclaw"), projectDir, stateDir]) mkdirSync(d, { recursive: true });
  process.env.CLAUDE_CONFIG_DIR = configDir;
  process.env.LONGJOB_STATE_DIR = stateDir;
  setActiveUnits([]);
  _setTopicsRootForTests(cwd);
  _setTopicNamesFileForTests(join(cwd, ".claude", "claudeclaw", "topic-names.json"));
  _resetLiveRunsForTests();
  resetChatCaches();
  uuidSeq = 0;
});

afterEach(() => {
  _setTopicsRootForTests(null);
  _setTopicNamesFileForTests(null);
  _resetLiveRunsForTests();
  resetLongjobCaches();
  resetChatCaches();
  rmSync(root, { recursive: true, force: true });
});

// --- fixtures -----------------------------------------------------------------------------

function sid(n: number): string {
  return `${n.toString(16).padStart(8, "0")}-aaaa-4aaa-8aaa-aaaaaaaaaaaa`;
}

function uuid(): string {
  return `${(++uuidSeq).toString(16).padStart(8, "0")}-bbbb-4bbb-8bbb-bbbbbbbbbbbb`;
}

function isoTs(ms: number): string {
  return new Date(ms).toISOString();
}

function setActiveUnits(names: string[]): void {
  const script = join(root, "fake-systemctl");
  const lines = names.map((n) => `longjob-${n}.service loaded active running longjob ${n}`);
  writeFileSync(script, `#!/bin/sh\ncat <<'EOF'\n${lines.join("\n")}\nEOF\nexit 0\n`);
  chmodSync(script, 0o755);
  process.env.LONGJOB_SYSTEMCTL = script;
  resetLongjobCaches();
}

interface SessionRow {
  sessionId?: unknown;
  turnCount?: number;
  lastUsedAt?: number;
  createdAt?: number;
}

function writeSessions(threads: Record<string, SessionRow>): void {
  const out: Record<string, unknown> = {};
  for (const [key, row] of Object.entries(threads)) {
    out[key] = {
      sessionId: row.sessionId,
      threadId: key,
      createdAt: isoTs(row.createdAt ?? NOW - 30 * DAY),
      lastUsedAt: isoTs(row.lastUsedAt ?? NOW - 10 * DAY),
      turnCount: row.turnCount ?? 0,
      compactWarned: false,
    };
  }
  writeFileSync(join(cwd, ".claude", "claudeclaw", "sessions.json"), JSON.stringify({ threads: out }, null, 2));
}

function writeNames(data: unknown): void {
  writeFileSync(join(cwd, ".claude", "claudeclaw", "topic-names.json"), JSON.stringify(data));
}

function tgPrompt(text: string, thread: number | null = 2038, from = "braindancer3"): string {
  return [
    "[2026-11-22 19:35:14 UTC-8]",
    `[Telegram from ${from}]`,
    ...(thread === null ? [] : [`[thread:${thread}]`]),
    `Message: ${wrapUntrusted("user-message", text)}`,
  ].join("\n");
}

function userLine(content: unknown, ts: number, extra: Record<string, unknown> = {}): string {
  return JSON.stringify({
    parentUuid: null,
    isSidechain: false,
    promptSource: "sdk",
    type: "user",
    message: { role: "user", content },
    uuid: uuid(),
    timestamp: isoTs(ts),
    ...extra,
  });
}

function botLine(blocks: unknown[], ts: number, apiId: string, extra: Record<string, unknown> = {}): string {
  return JSON.stringify({
    parentUuid: null,
    isSidechain: false,
    type: "assistant",
    message: { id: apiId, role: "assistant", model: "claude", content: blocks },
    uuid: uuid(),
    timestamp: isoTs(ts),
    ...extra,
  });
}

const text = (t: string) => ({ type: "text", text: t });
const thinking = () => ({ type: "thinking", thinking: "", signature: "sig" });
const toolUse = (cmd: string) => ({ type: "tool_use", id: `toolu_${cmd.length}`, name: "Bash", input: { command: cmd } });

function noise(bytes = 200): string {
  return JSON.stringify({ type: "api-request", blob: "n".repeat(bytes) });
}

function toolResult(bytes: number, ts: number): string {
  return userLine([{ type: "tool_result", tool_use_id: "toolu_1", content: "r".repeat(bytes) }], ts);
}

function writeTranscript(id: string, lines: string[], opts: { mtime?: number; trailing?: string; eol?: string } = {}): string {
  const path = join(projectDir, `${id}.jsonl`);
  const eol = opts.eol ?? "\n";
  writeFileSync(path, lines.map((l) => l + eol).join("") + (opts.trailing ?? ""));
  if (opts.mtime !== undefined) utimesSync(path, opts.mtime / 1000, opts.mtime / 1000);
  return path;
}

/** A small Telegram conversation: one question, one answer. */
function simpleChat(id: string, ts: number, question: string, answer: string, thread: number | null = 2038): string {
  return writeTranscript(id, [
    noise(),
    userLine(tgPrompt(question, thread), ts),
    botLine([thinking()], ts + 1000, `msg_${id.slice(0, 8)}`),
    botLine([text(answer)], ts + 2000, `msg_${id.slice(0, 8)}`),
    noise(),
  ]);
}

function iso(ms: number): string {
  return new Date(ms).toISOString().replace(/\.\d{3}Z$/, "+00:00");
}

function makeJob(
  name: string,
  spec: { startedAt: number; finishedAt?: number; exit?: number; meta?: Record<string, unknown>; scriptThread?: string | null },
): void {
  const d = join(stateDir, name);
  mkdirSync(d, { recursive: true });
  const script = ["#!/usr/bin/env bash", 'cd "/work/proj"', `"/bin/claude" -p "$(cat "${d}/prompt.md")" --model "opus" \\`, "rc=$?"];
  if (spec.scriptThread) {
    script.push(`  python3 - "/x/settings.json" "${name}" "$rc" "${d}" "tg:${spec.scriptThread}" <<'PY' >> "${d}/wake.log" 2>&1 || true`, "PY");
  }
  script.push("exit $rc", "");
  writeFileSync(join(d, "run.sh"), script.join("\n"));
  writeFileSync(join(d, "prompt.md"), `prompt for ${name}\n`);
  let status = `started ${iso(spec.startedAt)}\n`;
  if (spec.finishedAt !== undefined) status += `finished ${iso(spec.finishedAt)} exit=${spec.exit ?? 0}\n`;
  const p = join(d, "status");
  writeFileSync(p, status);
  const t = (spec.finishedAt ?? spec.startedAt) / 1000;
  utimesSync(p, t, t);
  if (spec.meta) writeFileSync(join(d, "meta.json"), JSON.stringify(spec.meta));
}

function byKey(topics: TopicSummary[]): Record<string, TopicSummary> {
  return Object.fromEntries(topics.map((t) => [t.key, t]));
}

async function page(key: string, params: Record<string, string> = {}, budgetBytes?: number): Promise<TopicMessagesResponse> {
  const res = await readTopicMessages(key, params, { now: NOW, budgetBytes });
  expect(res.status).toBe(200);
  return res.body as TopicMessagesResponse;
}

/** Walk a topic's whole history; returns pages newest first. */
async function walk(key: string, limit: number, budgetBytes?: number): Promise<TopicMessagesResponse[]> {
  const pages: TopicMessagesResponse[] = [];
  let params: Record<string, string> = { limit: String(limit) };
  for (let i = 0; i < 10_000; i++) {
    const body = await page(key, params, budgetBytes);
    pages.push(body);
    if (body.older === null) return pages;
    params = { limit: String(limit), before: body.older, session: body.session! };
  }
  throw new Error("history walk did not terminate");
}

function flattenPages(pages: TopicMessagesResponse[]): TopicMessage[] {
  return [...pages].reverse().flatMap((p) => p.messages);
}

/** Conversation messages only (activity items do not count towards a page). */
function said(messages: TopicMessage[]): TopicMessage[] {
  return messages.filter((m) => m.role !== "activity");
}

const WRAPPER_REMNANTS = /\[Telegram from|\[thread:\d|<\/?untrusted-|\[\d{4}-\d\d-\d\d \d\d:\d\d:\d\d UTC|<system-reminder>|\[react:/;

// --- 1. list -------------------------------------------------------------------------------

describe("listTopics", () => {
  test("a host with nothing", async () => {
    rmSync(cwd, { recursive: true, force: true });
    rmSync(configDir, { recursive: true, force: true });
    rmSync(stateDir, { recursive: true, force: true });
    process.env.LONGJOB_SYSTEMCTL = join(root, "no-such-systemctl");
    resetLongjobCaches();
    expect(await listTopics({ now: NOW })).toEqual({ ok: true, now: NOW, topics: [] });
    expect(await listSessions()).toEqual([]);
  });

  test("names, fallbacks and kinds for every key shape", async () => {
    const DISCORD_NAMED = "123456789012345678";
    const DISCORD_PLAIN = "987654321098765432";
    writeSessions({
      [`tg:${CHAT}:2038`]: { sessionId: sid(1), turnCount: 47 },
      [`tg:${CHAT}:255`]: { sessionId: sid(2), turnCount: 3 },
      [`tg:${CHAT}`]: { sessionId: sid(3) },
      "tg:-100777": { sessionId: sid(4) },
      "tg:dm:4242": { sessionId: sid(5), turnCount: 2 },
      [DISCORD_NAMED]: { sessionId: sid(6) },
      [DISCORD_PLAIN]: { sessionId: sid(7) },
      "paperclip:BOOK": { sessionId: sid(8), turnCount: 234 },
      "nightly-digest": { sessionId: sid(9) },
      "agent:scout": { sessionId: sid(10) },
      "../../etc/passwd": { sessionId: sid(11) },
      "not a session": { sessionId: "nope" },
    });
    writeFileSync(
      join(cwd, ".claude", "claudeclaw", "session.json"),
      JSON.stringify({ sessionId: sid(20), createdAt: isoTs(NOW - DAY), lastUsedAt: isoTs(NOW - HOUR), turnCount: 5 }),
    );
    mkdirSync(join(cwd, "agents", "scout"), { recursive: true });
    writeFileSync(
      join(cwd, "agents", "scout", "session.json"),
      JSON.stringify({ sessionId: sid(21), createdAt: isoTs(NOW - DAY), lastUsedAt: isoTs(NOW - 2 * HOUR), turnCount: 1 }),
    );
    mkdirSync(join(cwd, "agents", "bad name!"), { recursive: true });
    writeFileSync(join(cwd, "agents", "bad name!", "session.json"), JSON.stringify({ sessionId: sid(22) }));
    writeNames({
      version: 1,
      chats: { [CHAT]: { title: "Galileo HQ", topics: { "2038": { name: "ClaudeClaw Development", source: "created" } } } },
    });
    simpleChat(sid(1), NOW - 5 * MIN, "ship it?", "[react:🔥] Shipped.");
    writeTranscript(sid(30), [userLine("orphan question", NOW - 3 * DAY)], { mtime: NOW - 3 * DAY });

    const { topics } = await listTopics({ now: NOW, discordChannelNames: { [DISCORD_NAMED]: "ops-room" } });
    const t = byKey(topics);
    expect(Object.keys(t).sort()).toEqual(
      [
        `tg:${CHAT}:2038`,
        `tg:${CHAT}:255`,
        `tg:${CHAT}`,
        "tg:-100777",
        "tg:dm:4242",
        DISCORD_NAMED,
        DISCORD_PLAIN,
        "paperclip:BOOK",
        "thread:nightly-digest",
        "thread:agent:scout",
        "web",
        "agent:scout",
        `session:${sid(30)}`,
      ].sort(),
    );

    expect(t[`tg:${CHAT}:2038`]).toMatchObject({
      kind: "telegram-topic",
      title: "ClaudeClaw Development",
      subtitle: "Telegram · topic 2038",
      named: true,
      chatId: CHAT,
      threadId: "2038",
      sessionId: sid(1),
      hasTranscript: true,
      turnCount: 47,
      lastActiveAt: NOW - 5 * MIN + 2000,
      preview: { role: "bot", text: "Shipped." },
      runs: [],
      longjobs: { running: [], finished: [] },
      busy: false,
    });
    expect(t[`tg:${CHAT}:255`]).toMatchObject({ kind: "telegram-topic", title: "Topic 255", named: false, hasTranscript: false, preview: null });
    expect(t[`tg:${CHAT}`]).toMatchObject({ kind: "telegram-chat", title: "Galileo HQ", subtitle: "Telegram · group chat", named: true });
    expect(t[`tg:${CHAT}`].threadId).toBeUndefined();
    expect(t["tg:-100777"]).toMatchObject({ kind: "telegram-chat", title: "General chat", named: false, chatId: "-100777" });
    expect(t["tg:dm:4242"]).toMatchObject({ kind: "telegram-dm", title: "Private chat 4242", subtitle: "Telegram · private chat" });
    expect(t[DISCORD_NAMED]).toMatchObject({ kind: "discord", title: "ops-room", subtitle: "Discord", named: true });
    expect(t[DISCORD_PLAIN]).toMatchObject({ kind: "discord", title: "Discord thread …5432", named: false });
    expect(t["paperclip:BOOK"]).toMatchObject({ kind: "paperclip", title: "Paperclip · BOOK", turnCount: 234 });
    expect(t["thread:nightly-digest"]).toMatchObject({ kind: "other", title: "nightly-digest" });
    expect(t.web).toMatchObject({ kind: "web", title: "Web chat", sessionId: sid(20), turnCount: 5, lastActiveAt: NOW - HOUR });
    expect(t["agent:scout"]).toMatchObject({ kind: "agent", title: "Agent · scout", sessionId: sid(21) });
    expect(t[`session:${sid(30)}`]).toMatchObject({
      kind: "other",
      title: `Session ${sid(30).slice(0, 8)}`,
      hasTranscript: true,
      preview: { role: "user", text: "orphan question" },
      lastActiveAt: NOW - 3 * DAY,
    });
  });

  test("sorted by last activity: message time, then lastUsedAt, then transcript mtime", async () => {
    writeSessions({
      [`tg:${CHAT}:1`]: { sessionId: sid(1), lastUsedAt: NOW - 50 * DAY },
      [`tg:${CHAT}:2`]: { sessionId: sid(2), lastUsedAt: NOW - 2 * HOUR },
      [`tg:${CHAT}:3`]: { sessionId: sid(3), lastUsedAt: NOW - 40 * DAY },
      [`tg:${CHAT}:4`]: { sessionId: sid(4), lastUsedAt: NOW - 3 * HOUR },
    });
    simpleChat(sid(1), NOW - 10 * MIN, "q1", "a1"); // message time beats an old lastUsedAt
    simpleChat(sid(3), NOW - 5 * HOUR, "q3", "a3");
    writeTranscript(sid(4), [noise(), noise()], { mtime: NOW - MIN }); // no conversation: lastUsedAt, not mtime
    writeTranscript(sid(9), [noise()], { mtime: NOW - 4 * HOUR }); // orphan without conversation: mtime
    const { topics } = await listTopics({ now: NOW });
    expect(topics.map((t) => t.key)).toEqual([`tg:${CHAT}:1`, `tg:${CHAT}:2`, `tg:${CHAT}:4`, `session:${sid(9)}`, `tg:${CHAT}:3`]);
    expect(topics[2]).toMatchObject({ hasTranscript: true, preview: null, lastActiveAt: NOW - 3 * HOUR });
    for (let i = 1; i < topics.length; i++) expect(topics[i - 1].lastActiveAt).toBeGreaterThanOrEqual(topics[i].lastActiveAt);
  });

  test("tg rows with turnCount 0, a missing transcript, or a broken session id are still listed", async () => {
    writeSessions({
      [`tg:${CHAT}:1361`]: { sessionId: sid(1), turnCount: 0, lastUsedAt: NOW - DAY },
      [`tg:${CHAT}:20`]: { sessionId: "not-a-session-id", turnCount: 0, lastUsedAt: NOW - 2 * DAY },
      "paperclip:GONE": { sessionId: "also-bad" },
    });
    const { topics } = await listTopics({ now: NOW });
    expect(topics.map((t) => t.key)).toEqual([`tg:${CHAT}:1361`, `tg:${CHAT}:20`]);
    expect(topics[0]).toMatchObject({ sessionId: sid(1), hasTranscript: false, preview: null, turnCount: 0, lastActiveAt: NOW - DAY });
    expect(topics[1].sessionId).toBeUndefined();
    const res = await page(`tg:${CHAT}:20`);
    expect(res).toMatchObject({ session: null, messages: [], older: null });
  });

  test("previews are cleaned, single-line and bounded", async () => {
    writeSessions({
      [`tg:${CHAT}:1`]: { sessionId: sid(1) },
      [`tg:${CHAT}:2`]: { sessionId: sid(2) },
      [`tg:${CHAT}:3`]: { sessionId: sid(3) },
      [`tg:${CHAT}:4`]: { sessionId: sid(4) },
    });
    writeTranscript(sid(1), [userLine(tgPrompt(`line one\nline two ${"x".repeat(300)}`), NOW - MIN)]);
    writeTranscript(sid(2), [
      userLine(tgPrompt("hello"), NOW - 2 * MIN),
      botLine([text("answer")], NOW - MIN, "msg_a"),
      userLine("[2026-12-21 20:43:52 UTC-8]\nlongjob wake: job build finished, exit=0. State dir: /x.\n\n--- output tail ---\nok", NOW - 30_000),
      botLine([text("[react:👍]")], NOW - 20_000, "msg_b"), // nothing visible: not a preview
      toolResult(100, NOW - 10_000),
    ]);
    writeTranscript(sid(3), [userLine("This session is being continued from a previous conversation. SECRET", NOW - MIN, { isCompactSummary: true })]);
    writeTranscript(sid(4), [
      userLine(
        tgPrompt("").replace(/Message: [\s\S]*$/, "Image path: /home/x/inbox/telegram/1.jpg\nThe user attached an image. Inspect this image file directly before answering."),
        NOW - MIN,
      ),
    ]);
    const t = byKey((await listTopics({ now: NOW })).topics);
    const p1 = t[`tg:${CHAT}:1`].preview!;
    expect(p1.role).toBe("user");
    expect(p1.text.startsWith("line one line two xxx")).toBe(true);
    expect(p1.text.length).toBeLessThanOrEqual(140);
    expect(t[`tg:${CHAT}:2`].preview).toEqual({ role: "injected", text: "longjob wake: job build finished, exit=0. State dir: /x. --- output tail --- ok" });
    expect(t[`tg:${CHAT}:2`].lastActiveAt).toBe(NOW - 30_000);
    expect(t[`tg:${CHAT}:3`].preview).toEqual({ role: "system", text: "Context compacted" });
    expect(t[`tg:${CHAT}:4`].preview).toEqual({ role: "user", text: "image" });
    for (const topic of Object.values(t)) expect(topic.preview!.text).not.toMatch(WRAPPER_REMNANTS);
  });

  test("orphans: the 20 most recent by mtime, whatever the directory order; tracked sessions are not orphans", async () => {
    writeSessions({ [`tg:${CHAT}:1`]: { sessionId: sid(100) } });
    simpleChat(sid(100), NOW - MIN, "q", "a");
    // Names sort opposite to recency, so a slice of readdir order would pick the wrong ones.
    for (let i = 1; i <= 25; i++) writeTranscript(sid(i), [userLine(`orphan ${i}`, NOW - i * HOUR)], { mtime: NOW - (26 - i) * HOUR });
    symlinkSync(join(projectDir, `${sid(1)}.jsonl`), join(projectDir, `${sid(999)}.jsonl`));
    writeFileSync(join(projectDir, "notes.jsonl"), "{}\n");
    const { topics } = await listTopics({ now: NOW });
    const orphans = topics.filter((t) => t.key.startsWith("session:")).map((t) => t.key);
    expect(orphans.length).toBe(20);
    expect(new Set(orphans)).toEqual(new Set(Array.from({ length: 20 }, (_, i) => `session:${sid(25 - i)}`)));
    expect(orphans).not.toContain(`session:${sid(100)}`);
    expect(orphans).not.toContain(`session:${sid(999)}`);
  });

  test("a transcript that is a symlink out of the projects root is not read", async () => {
    writeSessions({ [`tg:${CHAT}:1`]: { sessionId: sid(1) } });
    const outside = join(root, "outside.jsonl");
    writeFileSync(outside, userLine(tgPrompt("SECRET-OUTSIDE"), NOW) + "\n");
    symlinkSync(outside, join(projectDir, `${sid(1)}.jsonl`));
    const { topics } = await listTopics({ now: NOW });
    expect(topics[0]).toMatchObject({ key: `tg:${CHAT}:1`, hasTranscript: false, preview: null });
    expect((await page(`tg:${CHAT}:1`)).messages).toEqual([]);
    expect((await readTopicMessages(`session:${sid(1)}`, {})).status).toBe(404);
  });

  test("preview cache follows the file: appended messages show up, unchanged files are not re-read", async () => {
    writeSessions({ [`tg:${CHAT}:1`]: { sessionId: sid(1) } });
    const path = simpleChat(sid(1), NOW - HOUR, "first", "one");
    expect((await listTopics({ now: NOW })).topics[0].preview).toEqual({ role: "bot", text: "one" });
    chatReadStats.bytesRead = 0;
    await listTopics({ now: NOW });
    expect(chatReadStats.bytesRead).toBe(0);
    appendFileSync(path, userLine(tgPrompt("second"), NOW - MIN) + "\n");
    const again = (await listTopics({ now: NOW })).topics[0];
    expect(again.preview).toEqual({ role: "user", text: "second" });
    expect(again.lastActiveAt).toBe(NOW - MIN);
  });
});

// --- 2. activity ---------------------------------------------------------------------------

describe("runs and longjobs", () => {
  test("running badge from the live-run registry", async () => {
    writeSessions({ [`tg:${CHAT}:2038`]: { sessionId: sid(1) }, [`tg:${CHAT}:7`]: { sessionId: sid(2) } });
    writeFileSync(join(cwd, ".claude", "claudeclaw", "session.json"), JSON.stringify({ sessionId: sid(3), turnCount: 1 }));
    writeNames({ version: 1, chats: { [CHAT]: { topics: { "2038": { name: "ClaudeClaw Development", source: "edited" } } } } });
    const id = beginLiveRun({ kind: "telegram", name: "telegram", threadId: `tg:${CHAT}:2038`, model: "opus", cwd, startedAt: NOW - MIN });
    const injected = beginLiveRun({ kind: "inject", name: "inject", threadId: `tg:${CHAT}:2038`, model: "", cwd, startedAt: NOW - 30_000 });
    const heartbeat = beginLiveRun({ kind: "heartbeat", name: "heartbeat", model: "", cwd, startedAt: NOW - 10_000 });
    const fresh = beginLiveRun({ kind: "telegram", name: "telegram", threadId: `tg:${CHAT}:9000`, model: "", cwd, startedAt: NOW - 5_000 });
    beginLiveRun({ kind: "job", name: "digest", threadId: "digest", model: "", cwd, startedAt: NOW });

    let t = byKey((await listTopics({ now: NOW })).topics);
    expect(t[`tg:${CHAT}:2038`].runs).toEqual([
      { ref: `run:${id}`, title: "Telegram · ClaudeClaw Development", startedAt: NOW - MIN },
      { ref: `run:${injected}`, title: "Injected wake · ClaudeClaw Development", startedAt: NOW - 30_000 },
    ]);
    expect(t[`tg:${CHAT}:2038`].busy).toBe(true);
    expect(t[`tg:${CHAT}:7`]).toMatchObject({ runs: [], busy: false });
    expect(t.web.runs).toEqual([{ ref: `run:${heartbeat}`, title: "Heartbeat", startedAt: NOW - 10_000 }]);
    // A first turn in a brand-new topic: no session row yet, but the topic is listed.
    expect(t[`tg:${CHAT}:9000`]).toMatchObject({
      kind: "telegram-topic",
      title: "Topic 9000",
      hasTranscript: false,
      busy: true,
      lastActiveAt: NOW - 5_000,
      runs: [{ ref: `run:${fresh}`, title: "Telegram · topic 9000", startedAt: NOW - 5_000 }],
    });
    // A job's own thread key creates nothing.
    expect(t["thread:digest"]).toBeUndefined();
    const body = await page(`tg:${CHAT}:2038`);
    expect(body.busy).toBe(true);
    expect(body.runs.map((r) => r.ref)).toEqual([`run:${id}`, `run:${injected}`]);
    expect((await page(`tg:${CHAT}:9000`)).busy).toBe(true);

    endLiveRun(id);
    endLiveRun(injected);
    endLiveRun(fresh);
    t = byKey((await listTopics({ now: NOW })).topics);
    expect(t[`tg:${CHAT}:2038`]).toMatchObject({ runs: [], busy: false });
    expect(t[`tg:${CHAT}:9000`]).toBeUndefined();
    expect((await readTopicMessages(`tg:${CHAT}:9000`, {}, { now: NOW })).status).toBe(404);
  });

  test("longjobs map to topics through meta.json and through run.sh", async () => {
    writeSessions({ [`tg:${CHAT}:2038`]: { sessionId: sid(1), lastUsedAt: NOW - DAY }, [`tg:${CHAT}:255`]: { sessionId: sid(2) } });
    writeNames({ version: 1, chats: { [CHAT]: { topics: { "255": { name: "Family Timeline", source: "created" } } } } });
    makeJob("from-meta", {
      startedAt: NOW - 10 * MIN,
      meta: { name: "from-meta", thread: `${CHAT}:2038`, cwd: "/work/proj", model: "opus", startedAt: iso(NOW - 10 * MIN), version: 1 },
    });
    makeJob("from-script", { startedAt: NOW - 2 * HOUR, finishedAt: NOW - HOUR, exit: 0, scriptThread: `${CHAT}:255` });
    makeJob("orphan-thread", { startedAt: NOW - 3 * HOUR, finishedAt: NOW - 30 * MIN, exit: 1, scriptThread: `${CHAT}:4444` });
    makeJob("no-thread", { startedAt: NOW - 20 * MIN });
    makeJob("odd-thread", { startedAt: NOW - 20 * MIN, meta: { name: "odd-thread", thread: "../../etc:passwd", startedAt: iso(NOW - 20 * MIN) } });
    setActiveUnits(["from-meta", "no-thread", "odd-thread"]);

    const { topics } = await listTopics({ now: NOW });
    const t = byKey(topics);
    expect(t[`tg:${CHAT}:2038`].longjobs.running.map((j) => j.ref)).toEqual(["lj:from-meta"]);
    expect(t[`tg:${CHAT}:2038`].longjobs.running[0]).toMatchObject({
      name: "from-meta",
      state: "running",
      thread: `${CHAT}:2038`,
      topicKey: `tg:${CHAT}:2038`,
      threadTitle: "topic 2038",
    });
    expect(t[`tg:${CHAT}:2038`].busy).toBe(true);
    expect(t[`tg:${CHAT}:255`].longjobs.finished.map((j) => j.ref)).toEqual(["lj:from-script"]);
    expect(t[`tg:${CHAT}:255`].longjobs.finished[0]).toMatchObject({ threadTitle: "Family Timeline", exitCode: 0 });
    expect(t[`tg:${CHAT}:255`].busy).toBe(false);
    // A job reporting to a topic the daemon holds no session for still produces a row.
    expect(t[`tg:${CHAT}:4444`]).toMatchObject({
      kind: "telegram-topic",
      title: "Topic 4444",
      hasTranscript: false,
      preview: null,
      busy: false,
      lastActiveAt: NOW - 30 * MIN,
    });
    expect(t[`tg:${CHAT}:4444`].longjobs.finished.map((j) => j.name)).toEqual(["orphan-thread"]);
    // Jobs without a usable thread are attached nowhere.
    const attached = topics.flatMap((x) => [...x.longjobs.running, ...x.longjobs.finished]).map((j) => j.name);
    expect(attached.sort()).toEqual(["from-meta", "from-script", "orphan-thread"]);
    expect(topics.length).toBe(3);

    const body = await page(`tg:${CHAT}:4444`);
    expect(body).toMatchObject({ title: "Topic 4444", session: null, messages: [], older: null, busy: false });
    expect(body.longjobs.finished.map((j) => j.ref)).toEqual(["lj:orphan-thread"]);
  });

  test("Live: run titles and longjob cards carry topic names", async () => {
    const names = {
      version: 1 as const,
      chats: { [CHAT]: { title: "Galileo HQ", topics: { "2038": { name: "ClaudeClaw Development", source: "created" as const } } } },
    };
    const run = { id: "x", model: "", startedAt: 0, cwd: "/w" };
    expect(describeRun({ ...run, kind: "telegram", name: "telegram", threadId: `tg:${CHAT}:2038` }, names)).toBe("Telegram · ClaudeClaw Development");
    expect(describeRun({ ...run, kind: "inject", name: "inject", threadId: `tg:${CHAT}:2038` }, names)).toBe("Injected wake · ClaudeClaw Development");
    expect(describeRun({ ...run, kind: "telegram", name: "telegram", threadId: `tg:${CHAT}:77` }, names)).toBe("Telegram · topic 77");
    expect(describeRun({ ...run, kind: "telegram", name: "telegram", threadId: `tg:${CHAT}` }, names)).toBe("Telegram · Galileo HQ");
    expect(describeRun({ ...run, kind: "telegram", name: "telegram", threadId: "tg:-1001" }, names)).toBe("Telegram · chat -1001");
    expect(describeRun({ ...run, kind: "telegram", name: "telegram", threadId: `tg:${CHAT}:2038` })).toBe("Telegram · topic 2038");
    expect(toLongjobEntry({ name: "j", state: "running", thread: `${CHAT}:2038` }, names)).toEqual({
      name: "j",
      state: "running",
      thread: `${CHAT}:2038`,
      ref: "lj:j",
      topicKey: `tg:${CHAT}:2038`,
      threadTitle: "ClaudeClaw Development",
    });
    expect(toLongjobEntry({ name: "j", state: "running", thread: "weird" }, names)).toEqual({ name: "j", state: "running", thread: "weird", ref: "lj:j" });
    expect(toLongjobEntry({ name: "j", state: "running" })).toEqual({ name: "j", state: "running", ref: "lj:j" });

    writeNames(names);
    makeJob("named", { startedAt: NOW - MIN, scriptThread: `${CHAT}:2038` });
    makeJob("plain", { startedAt: NOW - MIN, scriptThread: `${CHAT}:5` });
    setActiveUnits(["named", "plain"]);
    beginLiveRun({ kind: "telegram", name: "telegram", threadId: `tg:${CHAT}:2038`, model: "", cwd });
    const live = await buildLiveList(NOW);
    expect(live.runs.map((r) => r.title)).toEqual(["Telegram · ClaudeClaw Development"]);
    const jobs = Object.fromEntries(live.longjobs.running.map((j) => [j.name, j]));
    expect(jobs.named).toMatchObject({ threadTitle: "ClaudeClaw Development", topicKey: `tg:${CHAT}:2038` });
    expect(jobs.plain).toMatchObject({ threadTitle: "topic 5", topicKey: `tg:${CHAT}:5` });
  });
});

// --- 3. history ----------------------------------------------------------------------------

interface Built {
  lines: string[];
  /** Expected messages, oldest first. */
  expected: Array<{ role: string; text: string }>;
}

/**
 * A long synthetic conversation: every turn has a user message, tool chatter, an assistant
 * message split over several lines, and now and then a wake, a sidechain line, a meta line,
 * a compaction, or a multi-MB line.
 */
function buildConversation(turns: number, bigEvery = 0): Built {
  const lines: string[] = [];
  const expected: Built["expected"] = [];
  for (let i = 0; i < turns; i++) {
    const ts = NOW - (turns - i) * MIN;
    lines.push(noise(300));
    lines.push(userLine(tgPrompt(`question ${i}\n[thread:5] stays`), ts));
    expected.push({ role: "user", text: `question ${i}\n[thread:5] stays` });
    lines.push(botLine([thinking()], ts + 1000, `msg_${i}_a`));
    lines.push(botLine([text(`working on ${i}`)], ts + 2000, `msg_${i}_a`));
    lines.push(botLine([toolUse(`echo ${i}`)], ts + 3000, `msg_${i}_a`));
    // The remark and the tool call are what happened on the way to the reply.
    expected.push({ role: "activity", text: "" });
    lines.push(toolResult(bigEvery && i % bigEvery === 0 ? 3 * 1024 * 1024 : 500, ts + 4000));
    lines.push(userLine("sidechain prompt", ts + 4500, { isSidechain: true }));
    lines.push(botLine([text("sidechain answer")], ts + 4600, `msg_${i}_side`, { isSidechain: true }));
    if (bigEvery && i % bigEvery === 1) lines.push(noise(2 * 1024 * 1024 + i));
    // One API message whose text arrives as two lines around a thinking line.
    lines.push(botLine([text(`[react:👍] answer ${i} part one`)], ts + 5000, `msg_${i}_b`));
    lines.push(botLine([thinking()], ts + 5500, `msg_${i}_b`));
    lines.push(botLine([text(`part two of ${i}`)], ts + 6000, `msg_${i}_b`));
    expected.push({ role: "bot", text: `answer ${i} part one\n\npart two of ${i}` });
    lines.push(userLine("[Image: original 10x10, displayed at 5x5.]", ts + 6500, { isMeta: true }));
    if (i % 7 === 3) {
      lines.push(userLine(`[2026-12-21 20:43:52 UTC-8]\nlongjob wake: job j${i} finished, exit=0.`, ts + 7000));
      expected.push({ role: "injected", text: `longjob wake: job j${i} finished, exit=0.` });
      lines.push(botLine([text(`noted ${i}`)], ts + 8000, `msg_${i}_c`));
      expected.push({ role: "bot", text: `noted ${i}` });
    }
    if (i % 11 === 5) {
      lines.push(JSON.stringify({ type: "system", subtype: "compact_boundary", uuid: uuid(), timestamp: isoTs(ts + 9000) }));
      lines.push(userLine("This session is being continued from a previous conversation. SUMMARY", ts + 9100, { isCompactSummary: true }));
      expected.push({ role: "system", text: "Context compacted" });
    }
    lines.push("{ this is not json");
    lines.push("");
  }
  return { lines, expected };
}

function shape(messages: TopicMessage[]): Array<{ role: string; text: string }> {
  return messages.map((m) => ({ role: m.role, text: m.text }));
}

describe("readTopicMessages", () => {
  const KEY = `tg:${CHAT}:2038`;

  test("pages are contiguous, chronological, without duplicates or gaps", async () => {
    writeSessions({ [KEY]: { sessionId: sid(1) } });
    const built = buildConversation(40, 9);
    const path = writeTranscript(sid(1), built.lines);
    expect(statSync(path).size).toBeGreaterThan(20 * 1024 * 1024);

    for (const limit of [7, 30, 100]) {
      const pages = await walk(KEY, limit);
      const all = flattenPages(pages);
      expect(shape(all)).toEqual(built.expected);
      expect(new Set(all.map((m) => m.id)).size).toBe(all.length);
      for (let i = 1; i < all.length; i++) expect(all[i].ts).toBeGreaterThanOrEqual(all[i - 1].ts);
      for (const p of pages) {
        expect(said(p.messages).length).toBeLessThanOrEqual(limit);
        expect(p.session).toBe(sid(1));
        expect(p.reset).toBeUndefined();
      }
      // Small pages fit the scan budget, so every page but the oldest is full. (A 100-message page
      // spans more than the budget of this 3-MB-tool-result-laden file, and comes back short.)
      if (limit < 100) for (const p of pages.slice(0, -1)) expect(said(p.messages).length).toBe(limit);
      expect(pages[pages.length - 1].older).toBeNull();
      if (limit === 7) expect(pages.length).toBe(Math.ceil(built.expected.filter((e) => e.role !== "activity").length / 7));
    }

    // Ids do not depend on the page size that delivered them.
    const ids7 = flattenPages(await walk(KEY, 7)).map((m) => m.id);
    const ids30 = flattenPages(await walk(KEY, 30)).map((m) => m.id);
    expect(ids7).toEqual(ids30);

    const first = await page(KEY);
    expect(first).toMatchObject({ ok: true, key: KEY, kind: "telegram-topic", title: "Topic 2038", subtitle: "Telegram · topic 2038", busy: false });
    expect(said(first.messages).length).toBe(30); // default limit
    const user = first.messages.find((m) => m.role === "user")!;
    expect(user.sender).toBe("braindancer3");
    const merged = first.messages.find((m) => m.text.includes("part two"))!;
    expect(merged.reaction).toBe("👍");
    const wake = flattenPages(await walk(KEY, 100)).find((m) => m.role === "injected")!;
    expect(wake.label).toBe("Longjob wake");
    for (const m of flattenPages(await walk(KEY, 100))) {
      expect(m.text).not.toMatch(/\[Telegram from|<\/?untrusted-|\[\d{4}-\d\d-\d\d \d\d:\d\d:\d\d UTC|\[react:|sidechain|SUMMARY/);
    }
  });

  test("limit is clamped to 1..100", async () => {
    writeSessions({ [KEY]: { sessionId: sid(1) } });
    const built = buildConversation(60);
    writeTranscript(sid(1), built.lines);
    expect(said((await page(KEY, { limit: "0" })).messages).length).toBe(1);
    expect(said((await page(KEY, { limit: "1" })).messages).length).toBe(1);
    expect(said((await page(KEY, { limit: "5000" })).messages).length).toBe(100);
    expect(shape((await page(KEY, { limit: "1" })).messages)).toEqual(built.expected.slice(-1));
  });

  test("a cursor that is not on a line boundary is realigned, never yielding half a line", async () => {
    writeSessions({ [KEY]: { sessionId: sid(1) } });
    const built = buildConversation(12);
    const path = writeTranscript(sid(1), built.lines);
    const first = await page(KEY, { limit: "5" });
    const older = Number(first.older);
    const exact = await page(KEY, { limit: "5", before: first.older!, session: first.session! });
    // Anywhere inside the line that starts at the cursor: that line is cut, so the page is the same.
    for (const delta of [1, 17, 150]) {
      const shifted = await page(KEY, { limit: "5", before: String(older + delta), session: first.session! });
      expect(shifted.messages).toEqual(exact.messages);
      expect(shifted.older).toBe(exact.older);
    }
    // Inside the previous line: that line is dropped, nothing is garbled, the rest still lines up.
    const inside = await page(KEY, { limit: "100", before: String(older - 3), session: first.session! });
    for (const m of inside.messages) expect(built.expected.some((e) => e.text === m.text)).toBe(true);
    // Every byte offset is a safe cursor.
    const size = statSync(path).size;
    for (const before of [0, 1, 2, size - 1, size]) {
      const res = await readTopicMessages(KEY, { before: String(before), session: sid(1), limit: "3" }, { now: NOW });
      expect(res.status).toBe(200);
    }
    expect((await page(KEY, { before: "0", session: sid(1) })).messages).toEqual([]);
    expect((await page(KEY, { before: "0", session: sid(1) })).older).toBeNull();
  });

  test("bad cursor, limit or session → 400; cursor beyond the file → 400", async () => {
    writeSessions({ [KEY]: { sessionId: sid(1) } });
    const path = writeTranscript(sid(1), buildConversation(3).lines);
    const size = statSync(path).size;
    const cases: Array<Record<string, string>> = [
      { before: "-1", session: sid(1) },
      { before: "1.5", session: sid(1) },
      { before: "1e3", session: sid(1) },
      { before: "0x10", session: sid(1) },
      { before: " 12", session: sid(1) },
      { before: "abc", session: sid(1) },
      { before: "99999999999999999999", session: sid(1) },
      { before: "9007199254740993", session: sid(1) },
      { before: String(size + 1), session: sid(1) },
      { before: '{"m":0}', session: sid(1) },
      { limit: "abc" },
      { limit: "-5" },
      { limit: "1.5" },
      { limit: "10; drop" },
      { session: "not-a-uuid" },
      { session: "../../etc/passwd" },
      { before: "10", session: `${sid(1)}x` },
    ];
    for (const params of cases) {
      const res = await readTopicMessages(KEY, params, { now: NOW });
      expect({ params, status: res.status }).toEqual({ params, status: 400 });
      expect(JSON.stringify(res.body)).not.toContain(root);
    }
  });

  test("a cursor from another session (the topic was reset) restarts at the newest page", async () => {
    writeSessions({ [KEY]: { sessionId: sid(1) } });
    writeTranscript(sid(1), buildConversation(10).lines);
    const first = await page(KEY, { limit: "5" });
    // /reset: the key now points at a new session with a short transcript.
    writeSessions({ [KEY]: { sessionId: sid(2) } });
    simpleChat(sid(2), NOW, "fresh start", "hello again");
    const next = await page(KEY, { limit: "5", before: first.older!, session: first.session! });
    expect(next.reset).toBe(true);
    expect(next.session).toBe(sid(2));
    expect(shape(next.messages)).toEqual([
      { role: "user", text: "fresh start" },
      { role: "bot", text: "hello again" },
    ]);
    expect(next.older).toBeNull();
    // A cursor without its session is not trusted either.
    expect((await page(KEY, { before: "10" })).reset).toBe(true);
    // The old cursor may lie beyond the new file: still a reset, not an error.
    expect((await page(KEY, { before: "99999999", session: sid(1) })).reset).toBe(true);
    // A matching session is not a reset; case does not matter.
    expect((await page(KEY, { before: "0", session: sid(2).toUpperCase() })).reset).toBeUndefined();
  });

  test("scan budget exhausted: an empty page with a cursor, and the walk still finds everything", async () => {
    writeSessions({ [KEY]: { sessionId: sid(1) } });
    const built = buildConversation(6);
    // 4 MB of noise after the conversation, in 100 KB lines.
    const tailNoise = Array.from({ length: 40 }, (_, i) => noise(100 * 1024 + i));
    writeTranscript(sid(1), [...built.lines, ...tailNoise]);
    const budget = 512 * 1024;
    const first = await page(KEY, { limit: "10" }, budget);
    expect(first.messages).toEqual([]);
    expect(first.older).not.toBeNull();
    const pages = await walk(KEY, 10, budget);
    expect(pages.filter((p) => p.messages.length === 0).length).toBeGreaterThanOrEqual(4);
    expect(shape(flattenPages(pages))).toEqual(built.expected);
    // Cursors strictly decrease: every call makes progress.
    const cursors = pages.map((p) => (p.older === null ? 0 : parseInt(p.older, 10)));
    for (let i = 1; i < cursors.length; i++) expect(cursors[i]).toBeLessThan(cursors[i - 1]);
  });

  test("a single line larger than the budget is stepped over in one call", async () => {
    writeSessions({ [KEY]: { sessionId: sid(1) } });
    writeTranscript(sid(1), [userLine(tgPrompt("before the blob"), NOW - MIN), noise(3 * 1024 * 1024), toolResult(2 * 1024 * 1024, NOW)]);
    const pages = await walk(KEY, 10, 64 * 1024);
    expect(pages.length).toBeLessThanOrEqual(4);
    expect(shape(flattenPages(pages))).toEqual([{ role: "user", text: "before the blob" }]);
  });

  test("only a bounded part of a large transcript is read", async () => {
    writeSessions({ [KEY]: { sessionId: sid(1) } });
    const built = buildConversation(30);
    const filler = Array.from({ length: 60 }, (_, i) => noise(512 * 1024 + i)); // ~30 MB of old noise
    const path = writeTranscript(sid(1), [userLine(tgPrompt("the very first message"), NOW - DAY), ...filler, ...built.lines]);
    const size = statSync(path).size;
    expect(size).toBeGreaterThan(30 * 1024 * 1024);

    chatReadStats.bytesRead = 0;
    const { topics } = await listTopics({ now: NOW });
    expect(topics[0].preview).toEqual({ role: "bot", text: `answer 29 part one part two of 29` });
    expect(chatReadStats.bytesRead).toBeLessThan(1024 * 1024);

    chatReadStats.bytesRead = 0;
    const first = await page(KEY, { limit: "30" });
    expect(said(first.messages).length).toBe(30);
    expect(chatReadStats.bytesRead).toBeLessThan(2 * 1024 * 1024);

    // The legacy list is bounded too (tail + head scans), and finds both ends.
    chatReadStats.bytesRead = 0;
    resetChatCaches();
    const sessions = await listSessions();
    expect(sessions.length).toBe(1);
    expect(sessions[0]).toMatchObject({ firstMessage: "the very first message", lastMessage: "question 29 [thread:5] stays" });
    expect(chatReadStats.bytesRead).toBeLessThan(5 * 1024 * 1024);
    expect(chatReadStats.bytesRead).toBeLessThan(size / 6);
  });

  test("partial trailing line, CRLF, oversized and capped messages", async () => {
    writeSessions({ [KEY]: { sessionId: sid(1) } });
    const half = userLine(tgPrompt("still being written"), NOW);
    const path = writeTranscript(
      sid(1),
      [userLine(tgPrompt("crlf question"), NOW - 2 * MIN), botLine([text("x".repeat(MAX_MESSAGE_CHARS + 500))], NOW - MIN, "msg_big")],
      { eol: "\r\n", trailing: half.slice(0, Math.floor(half.length / 2)) },
    );
    let body = await page(KEY);
    expect(body.messages.map((m) => m.role)).toEqual(["user", "bot"]);
    expect(body.messages[0].text).toBe("crlf question");
    expect(body.messages[1].truncated).toBe(true);
    expect(body.messages[1].text.length).toBe(MAX_MESSAGE_CHARS);
    expect(body.messages[0].truncated).toBeUndefined();
    // The writer finishes the line: now it is there.
    appendFileSync(path, half.slice(Math.floor(half.length / 2)) + "\n");
    body = await page(KEY);
    expect(body.messages.map((m) => m.text.slice(0, 20))).toEqual(["crlf question", "x".repeat(20), "still being written"]);

    // A conversation line over the per-line cap is skipped, its neighbours are not.
    const direct = await readChatPage(path, { limit: 10, maxLineBytes: 1000 });
    expect(direct.status).toBe("ok");
    if (direct.status === "ok") expect(direct.messages.map((m) => m.text)).toEqual(["crlf question", "still being written"]);
    expect((await readChatPage(join(projectDir, "missing.jsonl"), { limit: 10 })).status).toBe("missing");
    expect((await readChatPage(path, { limit: 10, before: statSync(path).size + 1 })).status).toBe("bad-cursor");
  });

  test("array content, attachments, replies and injected turns keep their metadata", async () => {
    writeSessions({ [KEY]: { sessionId: sid(1) }, "paperclip:BOOK": { sessionId: sid(2) } });
    const reply = [
      "[2026-11-22 19:35:14 UTC-8]",
      "[Telegram from alice]",
      "[thread:2038]",
      `In reply to your own earlier message: ${wrapUntrusted("replied-message", "the plan", 2000)}`,
      `Message: ${wrapUntrusted("user-message", "go")}`,
      "Document path: /home/x/.claude/claudeclaw/inbox/telegram/1-a.pdf",
      `Original filename: ${wrapUntrusted("attachment-filename", "a.pdf")}`,
      "The user attached a document. Read and process this file directly.",
    ].join("\n");
    writeTranscript(sid(1), [
      userLine([{ type: "text", text: reply }], NOW - 5 * MIN),
      botLine([text("Sent.\n[send-file:/home/x/out/result.csv]")], NOW - 4 * MIN, "msg_1"),
      userLine('<task-notification>\n<status>completed</status>\n<summary>Agent "Dig" finished</summary>\n<result>SECRET</result>\n</task-notification>', NOW - 3 * MIN, {
        promptSource: "system",
        turnOrigin: "task_notification",
      }),
      userLine("[2026-11-22 19:35:14 UTC-8]\nFleet dispatch: do FT-1", NOW - 2 * MIN),
      botLine([text("one")], NOW - MIN, "msg_2"),
      botLine([text("two")], NOW - MIN + 1, "msg_3"), // the turn's last text is its reply
    ]);
    const body = await page(KEY);
    expect(body.messages.map(({ id, ts, ...rest }) => rest)).toEqual([
      { role: "user", text: "go", sender: "alice", replyTo: { who: "bot", text: "the plan" }, attachments: ["document: a.pdf"] },
      { role: "bot", text: "Sent.", attachments: ["file: result.csv"] },
      { role: "injected", text: 'Agent "Dig" finished', label: "Background task" },
      { role: "injected", text: "Fleet dispatch: do FT-1", label: "Injected" },
      { role: "activity", text: "", activity: expect.objectContaining({ steps: 0, thought: false, notes: 1 }) },
      { role: "bot", text: "two" },
    ]);
    expect(JSON.stringify(body)).not.toMatch(/SECRET|\/home\/x/);
    for (const m of said(body.messages)) expect(m.id).toMatch(/^[0-9a-f-]{36}:\d+$/);

    writeTranscript(sid(2), [
      userLine("[2026-11-22 19:35:14 UTC-8]\nProject: BOOK · thread paperclip:BOOK · workspace /w\n\nPaperclip wake event.", NOW - MIN),
      botLine([text("done")], NOW, "msg_p"),
    ]);
    const pc = await page("paperclip:BOOK");
    expect(pc).toMatchObject({ kind: "paperclip", title: "Paperclip · BOOK" });
    expect(pc.messages.map((m) => [m.role, m.label])).toEqual([
      ["injected", "Paperclip"],
      ["bot", undefined],
    ]);
  });

  test("web, agent, other-thread and orphan keys resolve through their own session files", async () => {
    writeSessions({ "nightly-digest": { sessionId: sid(3) } });
    writeFileSync(join(cwd, ".claude", "claudeclaw", "session.json"), JSON.stringify({ sessionId: sid(1), turnCount: 1 }));
    mkdirSync(join(cwd, "agents", "scout"), { recursive: true });
    writeFileSync(join(cwd, "agents", "scout", "session.json"), JSON.stringify({ sessionId: sid(2), turnCount: 1 }));
    writeTranscript(sid(1), [userLine("[2026-11-22 19:35:14 UTC-8]\nweb hello", NOW), botLine([text("web answer")], NOW, "m1")]);
    writeTranscript(sid(2), [userLine("agent task", NOW), botLine([text("agent answer")], NOW, "m2")]);
    writeTranscript(sid(3), [userLine("digest prompt", NOW), botLine([text("digest answer")], NOW, "m3")]);
    writeTranscript(sid(4), [userLine("orphan q", NOW), botLine([text("orphan a")], NOW, "m4")]);
    expect(shape((await page("web")).messages)).toEqual([
      { role: "user", text: "web hello" },
      { role: "bot", text: "web answer" },
    ]);
    expect((await page("web")).session).toBe(sid(1));
    expect((await page("agent:scout")).messages[1].text).toBe("agent answer");
    expect((await page("thread:nightly-digest")).messages[1].text).toBe("digest answer");
    const orphan = await page(`session:${sid(4).toUpperCase()}`);
    expect(orphan).toMatchObject({ key: `session:${sid(4)}`, session: sid(4), title: `Session ${sid(4).slice(0, 8)}` });
    expect(orphan.messages[1].text).toBe("orphan a");
    // Known shapes that are not in any session file.
    for (const key of ["agent:nobody", "thread:nope", `session:${sid(77)}`, `tg:${CHAT}:1`, "tg:dm:5", "paperclip:NOPE", "123456789012345678"]) {
      expect((await readTopicMessages(key, {}, { now: NOW })).status).toBe(404);
    }
    // A bare sessions.json key that is not a known transport needs its prefix.
    expect((await readTopicMessages("nightly-digest", {}, { now: NOW })).status).toBe(400);
  });

  test("a session living in another project's directory is not reachable as an orphan", async () => {
    const other = join(configDir, "projects", "-some-other-project");
    mkdirSync(other, { recursive: true });
    writeFileSync(join(other, `${sid(5)}.jsonl`), userLine("SECRET-ELSEWHERE", NOW) + "\n");
    const res = await readTopicMessages(`session:${sid(5)}`, {}, { now: NOW });
    expect(res.status).toBe(404);
    expect((await listTopics({ now: NOW })).topics).toEqual([]);
  });
});

describe("parseTopicKey", () => {
  test("accepts exactly the documented shapes", () => {
    for (const key of [
      "web",
      "agent:scout",
      `session:${sid(1)}`,
      "thread:nightly-digest",
      "thread:agent:scout",
      `tg:${CHAT}:2038`,
      `tg:${CHAT}`,
      "tg:dm:4242",
      "123456789012345678",
      "paperclip:BOOK",
    ]) {
      expect(parseTopicKey(key)?.key).toBe(key);
    }
    for (const key of [
      "",
      "WEB",
      "web ",
      "agent:",
      "agent:../x",
      "agent:a/b",
      "session:nope",
      `session:${sid(1)}/..`,
      "session:../../etc/passwd",
      "thread:",
      "thread:../x",
      "thread:a/b",
      "tg:",
      "tg:abc",
      "tg:1/../../x",
      "tg:1:2:3",
      "tg:dm:",
      "tg:dm:-5",
      "tg:1:2\n",
      "tg:1:2\u0000",
      "12345",
      "paperclip:",
      "paperclip:a b",
      "paperclip:../x",
      "../..",
      "/etc/passwd",
      "nightly-digest",
      "x".repeat(300),
      `tg:${"1".repeat(30)}`,
    ]) {
      expect({ key, parsed: parseTopicKey(key) }).toEqual({ key, parsed: null });
    }
    for (const value of [null, undefined, 5, {}, ["web"]]) expect(parseTopicKey(value)).toBeNull();
  });
});

// --- 4. legacy /api/sessions services ------------------------------------------------------

describe("legacy session list", () => {
  test("Telegram and paperclip sessions are listed with labels and cleaned previews", async () => {
    const DISCORD = "123456789012345678";
    writeSessions({
      [`tg:${CHAT}:2038`]: { sessionId: sid(1), turnCount: 4, lastUsedAt: NOW - HOUR, createdAt: NOW - DAY },
      "paperclip:BOOK": { sessionId: sid(2), lastUsedAt: NOW - 2 * HOUR },
      [DISCORD]: { sessionId: sid(3), lastUsedAt: NOW - 3 * HOUR },
      [`tg:${CHAT}:9`]: { sessionId: sid(1), lastUsedAt: NOW - 4 * HOUR }, // same session under a second key
      [`tg:${CHAT}:10`]: { sessionId: "broken" },
    });
    writeFileSync(
      join(cwd, ".claude", "claudeclaw", "session.json"),
      JSON.stringify({ sessionId: sid(4), createdAt: isoTs(NOW - DAY), lastUsedAt: isoTs(NOW - 5 * HOUR), turnCount: 2 }),
    );
    writeNames({ version: 1, chats: { [CHAT]: { topics: { "2038": { name: "ClaudeClaw Development", source: "created" } } } } });
    writeTranscript(sid(1), [
      userLine(tgPrompt("first question"), NOW - 3 * HOUR),
      botLine([text("first answer")], NOW - 3 * HOUR, "m1"),
      userLine(tgPrompt("last question"), NOW - 2 * HOUR),
      botLine([text("[react:👍] last answer")], NOW - 2 * HOUR, "m2"),
    ]);
    writeTranscript(sid(5), [userLine("orphan", NOW - 6 * HOUR)], { mtime: NOW - 6 * HOUR });

    const sessions = await listSessions({ discordChannelNames: { [DISCORD]: "ops-room" } });
    expect(sessions.map((s) => s.id)).toEqual([sid(1), sid(2), sid(3), sid(4), sid(5)]);
    expect(sessions[0]).toEqual({
      id: sid(1),
      agent: "ClaudeClaw Development",
      channel: "telegram",
      lastUsedAt: isoTs(NOW - HOUR),
      createdAt: isoTs(NOW - DAY),
      turnCount: 4,
      firstMessage: "first question",
      lastMessage: "last question",
      key: `tg:${CHAT}:2038`,
      title: "ClaudeClaw Development",
    });
    expect(sessions[1]).toMatchObject({ agent: "Paperclip · BOOK", channel: "paperclip", firstMessage: "", lastMessage: "" });
    expect(sessions[2]).toMatchObject({ agent: "ops-room", channel: "discord" });
    expect(sessions[3]).toMatchObject({ agent: "global", channel: "web", turnCount: 2 });
    expect(sessions[4]).toMatchObject({ agent: "unknown", channel: "unknown", firstMessage: "orphan", lastUsedAt: isoTs(NOW - 6 * HOUR) });
    for (const s of sessions) expect(s.firstMessage + s.lastMessage).not.toMatch(WRAPPER_REMNANTS);
  });

  test("readSessionMessages keeps offset paging and totals, with cleaned text", async () => {
    const saved = process.cwd;
    process.cwd = () => cwd;
    try {
      const built = buildConversation(5);
      writeTranscript(sid(1), built.lines);
      // The legacy endpoint knows no activity items: a remark is a message there.
      let turn = 0;
      const visible = built.expected
        .filter((e) => e.role !== "system")
        .map((e) => (e.role === "activity" ? { role: "bot", text: `working on ${turn++}` } : e));
      const last = await readSessionMessages(sid(1), 4, -1);
      expect(last.total).toBe(visible.length);
      expect(last.messages.map((m) => m.text)).toEqual(visible.slice(-4).map((e) => (e.role === "injected" ? `[Longjob wake] ${e.text}` : e.text)));
      expect(last.messages.every((m) => m.role === "user" || m.role === "assistant")).toBe(true);
      const head = await readSessionMessages(sid(1), 2, 0);
      expect(head.messages).toMatchObject([
        { role: "user", text: "question 0\n[thread:5] stays" },
        { role: "assistant", text: "working on 0" },
      ]);
      expect(head.messages[0].uuid).toMatch(/^[0-9a-f-]{36}$/);
      expect(await readSessionMessages("../../etc/passwd", 10, 0)).toEqual({ messages: [], total: 0 });
      expect(await readSessionMessages(sid(99), 10, 0)).toEqual({ messages: [], total: 0 });
    } finally {
      process.cwd = saved;
    }
  });
});
