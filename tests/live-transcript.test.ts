import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  MAX_CURSOR_AGENTS,
  MAX_EVENT_TEXT_CHARS,
  formatToolInput,
  parseCursor,
  parseTranscriptLine,
  projectSlug,
  readTranscriptChunk,
  resolveTranscriptPath,
} from "../src/ui/services/liveTranscript";
import type { LiveCursor, LiveEvent } from "../src/ui/services/liveTypes";

const SESSION = "11111111-2222-4333-8444-555555555555";
const CWD = "/home/someone/work.dir/my_project";
const T0 = Date.parse("2026-12-01T10:00:00.000Z");

let root = "";
let projectDir = "";
let transcript = "";
let prevConfigDir: string | undefined;
let seq = 0;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "live-transcript-"));
  prevConfigDir = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = root;
  projectDir = join(root, "projects", projectSlug(CWD));
  mkdirSync(projectDir, { recursive: true });
  transcript = join(projectDir, `${SESSION}.jsonl`);
  seq = 0;
});

afterEach(() => {
  if (prevConfigDir === undefined) delete process.env.CLAUDE_CONFIG_DIR;
  else process.env.CLAUDE_CONFIG_DIR = prevConfigDir;
  rmSync(root, { recursive: true, force: true });
});

// --- synthetic lines modelled on the real format (key order included) ---------------------

function iso(offsetSec: number): string {
  return new Date(T0 + offsetSec * 1000).toISOString();
}
function uuid(): string {
  seq += 1;
  return `00000000-0000-4000-8000-${String(seq).padStart(12, "0")}`;
}
interface LineOpts {
  at?: number;
  sidechain?: boolean;
  agentId?: string;
  extra?: Record<string, unknown>;
  uuid?: string;
}
function assistantLine(blocks: unknown[], o: LineOpts = {}): string {
  return JSON.stringify({
    parentUuid: uuid(),
    isSidechain: o.sidechain ?? false,
    message: { model: "claude-x", id: "msg_1", type: "message", role: "assistant", content: blocks },
    type: "assistant",
    uuid: o.uuid ?? uuid(),
    timestamp: iso(o.at ?? seq),
    ...(o.agentId ? { agentId: o.agentId } : {}),
    ...(o.extra ?? {}),
  });
}
function userLine(content: unknown, o: LineOpts = {}): string {
  return JSON.stringify({
    parentUuid: uuid(),
    isSidechain: o.sidechain ?? false,
    promptId: "p1",
    type: "user",
    message: { role: "user", content },
    uuid: o.uuid ?? uuid(),
    timestamp: iso(o.at ?? seq),
    ...(o.agentId ? { agentId: o.agentId } : {}),
    ...(o.extra ?? {}),
  });
}
const text = (t: string, o?: LineOpts) => assistantLine([{ type: "text", text: t }], o);
const toolUse = (id: string, name: string, input: unknown, o?: LineOpts) =>
  assistantLine([{ type: "tool_use", id, name, input }], o);
const toolResult = (id: string, content: unknown, o?: LineOpts & { isError?: boolean }) =>
  userLine([{ tool_use_id: id, type: "tool_result", content, ...(o?.isError ? { is_error: true } : {}) }], o);
function noise(type: string, extra: Record<string, unknown> = {}): string {
  return JSON.stringify({ type, sessionId: SESSION, ...extra });
}
const blobNoise = (t: string) =>
  noise("api-request-blob", { message: { role: "assistant", content: [{ type: "text", text: t }] }, uuid: uuid() });

function write(path: string, lines: string[]): void {
  writeFileSync(path, lines.map((l) => `${l}\n`).join(""));
}
function append(path: string, lines: string[]): void {
  appendFileSync(path, lines.map((l) => `${l}\n`).join(""));
}
function subagentPath(id: string): string {
  const dir = join(projectDir, SESSION, "subagents");
  mkdirSync(dir, { recursive: true });
  return join(dir, `agent-${id}.jsonl`);
}
function writeMeta(id: string, meta: Record<string, unknown>): void {
  subagentPath(id);
  writeFileSync(join(projectDir, SESSION, "subagents", `agent-${id}.meta.json`), JSON.stringify(meta));
}
function setMtime(path: string, ms: number): void {
  utimesSync(path, ms / 1000, ms / 1000);
}
const texts = (events: LiveEvent[]) => events.map((e) => e.text);
const one = (line: string, agent: Parameters<typeof parseTranscriptLine>[1] = null) => {
  const evs = parseTranscriptLine(line, agent);
  expect(evs).toHaveLength(1);
  return evs[0];
};

// ------------------------------------------------------------------------------------------

describe("projectSlug / resolveTranscriptPath", () => {
  test("slug replaces every non-alphanumeric character", () => {
    expect(projectSlug("/home/buzz/galileo/workspaces/-100_38/a.b c")).toBe("-home-buzz-galileo-workspaces--100-38-a-b-c");
  });

  test("resolves via the cwd-derived directory", () => {
    write(transcript, [text("hi")]);
    const got = resolveTranscriptPath(SESSION, CWD);
    expect(got).not.toBeNull();
    expect(got!.endsWith(join(projectSlug(CWD), `${SESSION}.jsonl`))).toBe(true);
  });

  test("falls back to scanning project dirs when cwd is unknown or wrong", () => {
    write(transcript, [text("hi")]);
    const expected = resolveTranscriptPath(SESSION, CWD)!;
    expect(resolveTranscriptPath(SESSION)).toBe(expected);
    expect(resolveTranscriptPath(SESSION, "/somewhere/else")).toBe(expected);
  });

  test("rejects non-UUIDs, traversal strings and missing files", () => {
    write(transcript, [text("hi")]);
    writeFileSync(join(root, "secret.jsonl"), "x\n");
    for (const bad of [
      "",
      "not-a-uuid",
      "../secret",
      `../${SESSION}`,
      `${SESSION}/../../secret`,
      `${SESSION}.jsonl`,
      `${SESSION}\0`,
      " " + SESSION,
    ]) {
      expect(resolveTranscriptPath(bad, CWD)).toBeNull();
    }
    expect(resolveTranscriptPath(null as unknown as string, CWD)).toBeNull();
    expect(resolveTranscriptPath("99999999-2222-4333-8444-555555555555", CWD)).toBeNull();
    // A traversal-looking cwd only ever turns into a slug inside the projects root.
    expect(resolveTranscriptPath("99999999-2222-4333-8444-555555555555", "../../..")).toBeNull();
  });

  test("null when the projects root does not exist", () => {
    process.env.CLAUDE_CONFIG_DIR = join(root, "nope");
    expect(resolveTranscriptPath(SESSION, CWD)).toBeNull();
  });
});

describe("parseCursor", () => {
  test("accepts a well-formed cursor", () => {
    const c: LiveCursor = { m: 123, s: { a1b2c3: 0, "x_y-z": 99 }, since: 1765000000000 };
    expect(parseCursor(JSON.stringify(c))).toEqual(c);
    expect(parseCursor('{"m":0,"s":{},"since":0}')).toEqual({ m: 0, s: {}, since: 0 });
  });

  test("rejects bad input", () => {
    const bad: (string | null | undefined)[] = [
      null,
      undefined,
      "",
      "not json",
      "[]",
      "[1,2,3]",
      "null",
      "42",
      '"str"',
      "{}",
      '{"m":1,"s":{}}',
      '{"m":-1,"s":{},"since":0}',
      '{"m":1.5,"s":{},"since":0}',
      '{"m":1e300,"s":{},"since":0}',
      '{"m":9007199254740993,"s":{},"since":0}',
      '{"m":"1","s":{},"since":0}',
      '{"m":1,"s":[],"since":0}',
      '{"m":1,"s":null,"since":0}',
      '{"m":1,"s":{},"since":-5}',
      '{"m":1,"s":{},"since":0.5}',
      '{"m":1,"s":{"../etc":1},"since":0}',
      '{"m":1,"s":{"a/b":1},"since":0}',
      '{"m":1,"s":{"":1},"since":0}',
      '{"m":1,"s":{"__proto__":1},"since":0}',
      '{"m":1,"s":{"ok":-1},"since":0}',
      '{"m":1,"s":{"ok":1.25},"since":0}',
      '{"m":1,"s":{"ok":"1"},"since":0}',
      '{"m":1,"s":{"ok":1e400},"since":0}',
      '{"m":1,"s":{},"since":0,"extra":true}',
      `{"m":1,"s":{"${"a".repeat(65)}":1},"since":0}`,
    ];
    for (const raw of bad) expect(parseCursor(raw)).toBeNull();
  });

  test("bounds the number of subagent entries", () => {
    const s: Record<string, number> = {};
    for (let i = 0; i < MAX_CURSOR_AGENTS; i++) s[`a${i}`] = i;
    expect(parseCursor(JSON.stringify({ m: 0, s, since: 0 }))).not.toBeNull();
    s.onemore = 1;
    expect(parseCursor(JSON.stringify({ m: 0, s, since: 0 }))).toBeNull();
  });
});

describe("formatToolInput", () => {
  test("Bash: summary is the first command line, lone command shown as-is", () => {
    const r = formatToolInput("Bash", { command: "cd /tmp &&\n  ls -la" });
    expect(r.summary).toBe("cd /tmp &&");
    expect(r.text).toBe("cd /tmp &&\n  ls -la");
  });

  test("key: value lines, multi-line strings and nested objects stay readable", () => {
    const r = formatToolInput("Bash", { command: "echo a\necho b", description: "Say things", timeout: 5000, opts: { a: [1, 2] } });
    expect(r.summary).toBe("echo a");
    expect(r.text).toBe(
      ["command:", "  echo a", "  echo b", "description: Say things", "timeout: 5000", "opts:", "  {", '    "a": [', "      1,", "      2", "    ]", "  }"].join("\n"),
    );
    expect(r.text).not.toContain("\\n");
  });

  test("per-tool summaries", () => {
    expect(formatToolInput("Read", { limit: 5, file_path: "/a/b.ts" }).summary).toBe("/a/b.ts");
    expect(formatToolInput("Edit", { file_path: "/a/c.ts", old_string: "x", new_string: "y" }).summary).toBe("/a/c.ts");
    expect(formatToolInput("Write", { content: "zzz", file_path: "/a/d.ts" }).summary).toBe("/a/d.ts");
    expect(formatToolInput("Agent", { prompt: "long prompt", description: "Do the thing", subagent_type: "x" }).summary).toBe("Do the thing");
    expect(formatToolInput("Task", { description: "Other thing", prompt: "p" }).summary).toBe("Other thing");
    expect(formatToolInput("Grep", { path: "/src", pattern: "foo.*bar" }).summary).toBe("foo.*bar");
    expect(formatToolInput("Glob", { pattern: "**/*.ts" }).summary).toBe("**/*.ts");
    expect(formatToolInput("WebFetch", { max: 3, url: "https://example.com", prompt: "read" }).summary).toBe("https://example.com");
  });

  test("odd inputs never throw and long summaries are cut", () => {
    expect(formatToolInput("X", null)).toEqual({ summary: "", text: "" });
    expect(formatToolInput("X", undefined)).toEqual({ summary: "", text: "" });
    expect(formatToolInput("X", "raw string").text).toBe("raw string");
    expect(formatToolInput("X", [1, 2]).text).toContain("1");
    expect(formatToolInput("X", {})).toEqual({ summary: "", text: "" });
    expect(formatToolInput("X", { n: 1, flag: true }).summary).toBe("");
    const long = formatToolInput("Bash", { command: "x".repeat(5000) });
    expect(long.summary.length).toBeLessThanOrEqual(200);
    expect(long.text.length).toBe(5000);
  });
});

describe("parseTranscriptLine", () => {
  test("noise lines are ignored, including api-request-blob duplicates", () => {
    for (const type of [
      "api-request",
      "api-request-shape",
      "api-request-route",
      "queue-operation",
      "data-flow-records",
      "atis-latch",
      "last-prompt",
      "tools-used",
      "call-started",
      "cost-state",
    ]) {
      expect(parseTranscriptLine(noise(type, { lastPrompt: "hello" }), null)).toEqual([]);
    }
    expect(parseTranscriptLine(blobNoise("duplicate of a real block"), null)).toEqual([]);
    // attachment lines start like real ones (parentUuid first) and carry no message of interest
    const attachment = JSON.stringify({ parentUuid: uuid(), isSidechain: false, attachment: { type: "x" }, type: "attachment", uuid: uuid(), timestamp: iso(1) });
    expect(parseTranscriptLine(attachment, null)).toEqual([]);
    // type declared late in the object still counts as noise
    const late = JSON.stringify({ uuid: uuid(), message: { role: "assistant", content: [{ type: "text", text: "dup" }] }, type: "api-request-blob" });
    expect(parseTranscriptLine(late, null)).toEqual([]);
  });

  test("garbage never throws", () => {
    for (const junk of ["", " ", "{", "null", "[]", "42", '"x"', "{\"type\":\"user\"}", '{"type":"assistant","message":null}', '{"type":"user","message":{"content":42}}', '{"type":"assistant","message":{"content":[null,1,"s",{}]}}', "\u0000\u0001", '{"type":"']) {
      expect(parseTranscriptLine(junk, null)).toEqual([]);
    }
    expect(parseTranscriptLine(undefined as unknown as string, null)).toEqual([]);
  });

  test("assistant text", () => {
    const ev = one(text("Hello there", { at: 5, uuid: "u-text" }));
    expect(ev).toEqual({ id: "main:u-text:0", ts: T0 + 5000, kind: "text", agent: null, text: "Hello there" });
  });

  test("empty (redacted) thinking yields a marker event", () => {
    const ev = one(assistantLine([{ type: "thinking", thinking: "", signature: "CAQS..." }], { uuid: "u-think" }));
    expect(ev.kind).toBe("thinking");
    expect(ev.text).toBe("");
    expect(ev.id).toBe("main:u-think:0");
    expect(one(assistantLine([{ type: "thinking", thinking: "pondering" }])).text).toBe("pondering");
  });

  test("tool_use carries name, id, summary and readable text", () => {
    const ev = one(toolUse("toolu_1", "Bash", { command: "git status\ngit diff", description: "Check repo" }, { uuid: "u-tool" }));
    expect(ev.kind).toBe("tool_use");
    expect(ev.toolName).toBe("Bash");
    expect(ev.toolUseId).toBe("toolu_1");
    expect(ev.summary).toBe("git status");
    expect(ev.text).toBe("command:\n  git status\n  git diff\ndescription: Check repo");
  });

  test("several blocks in one line get distinct, index-based ids", () => {
    const evs = parseTranscriptLine(
      assistantLine([{ type: "thinking", thinking: "" }, { type: "text", text: "a" }, { type: "tool_use", id: "t", name: "Read", input: { file_path: "/f" } }], { uuid: "u-multi" }),
      null,
    );
    expect(evs.map((e) => e.id)).toEqual(["main:u-multi:0", "main:u-multi:1", "main:u-multi:2"]);
    expect(evs.map((e) => e.kind)).toEqual(["thinking", "text", "tool_use"]);
  });

  test("tool_result: string content", () => {
    const ev = one(toolResult("toolu_1", "line1\nline2", { uuid: "u-res" }));
    expect(ev).toMatchObject({ id: "main:u-res:0", kind: "tool_result", toolUseId: "toolu_1", isError: false, text: "line1\nline2" });
  });

  test("tool_result: array content, error flag, images never shipped", () => {
    const base64 = "QUJD".repeat(5000);
    const ev = one(
      toolResult(
        "toolu_2",
        [
          { type: "text", text: "before" },
          { type: "image", source: { type: "base64", media_type: "image/png", data: base64 } },
          { type: "text", text: "after" },
          { type: "tool_reference", tool_name: "Monitor" },
        ],
        { isError: true },
      ),
    );
    expect(ev.isError).toBe(true);
    expect(ev.text).toBe("before\n[image]\nafter\n[tool: Monitor]");
    expect(JSON.stringify(ev)).not.toContain("QUJDQUJD");
    expect(one(toolResult("toolu_3", [{ type: "image", source: { type: "base64", data: base64 } }])).text).toBe("[image]");
    expect(one(toolResult("toolu_4", undefined)).text).toBe("");
  });

  test("user prompts: string, text blocks, meta skipped, compact summary flagged", () => {
    expect(one(userLine("do the thing", { uuid: "u-p" }))).toMatchObject({ id: "main:u-p:0", kind: "prompt", text: "do the thing" });
    const mixed = parseTranscriptLine(userLine([{ type: "tool_result", tool_use_id: "t9", content: [{ type: "text", text: "Fork started" }] }, { type: "text", text: "<fork>go</fork>" }, { type: "image", source: { data: "AAAA" } }]), null);
    expect(mixed.map((e) => [e.kind, e.text])).toEqual([
      ["tool_result", "Fork started"],
      ["prompt", "<fork>go</fork>"],
      ["prompt", "[image]"],
    ]);
    expect(parseTranscriptLine(userLine("[Image: original 1900x2240, displayed at 1764x2080.]", { extra: { isMeta: true } }), null)).toEqual([]);
    const summary = one(userLine("This session is being continued...", { extra: { isCompactSummary: true, isVisibleInTranscriptOnly: true } }));
    expect(summary.kind).toBe("prompt");
    expect(summary.text).toBe("[compact summary]\nThis session is being continued...");
  });

  test("system: compact boundary becomes a short note, other subtypes are dropped", () => {
    const boundary = JSON.stringify({
      parentUuid: null,
      isSidechain: false,
      type: "system",
      subtype: "compact_boundary",
      content: "Conversation compacted",
      compactMetadata: { trigger: "auto", preTokens: 370961, postTokens: 13371 },
      uuid: "u-compact",
      timestamp: iso(9),
    });
    expect(one(boundary)).toEqual({ id: "main:u-compact:0", ts: T0 + 9000, kind: "system", agent: null, text: "Conversation compacted (auto, 370961 → 13371 tokens)" });
    const hook = JSON.stringify({ parentUuid: null, isSidechain: false, type: "system", subtype: "stop_hook_summary", uuid: uuid(), timestamp: iso(9) });
    expect(parseTranscriptLine(hook, null)).toEqual([]);
  });

  test("agent attribution, and sidechain lines inside a main file", () => {
    const ref = { id: "abc123", label: "Find the bug", agentType: "Explore" };
    const ev = one(text("sub says", { sidechain: true, agentId: "abc123", uuid: "u-sub" }), ref);
    expect(ev.agent).toEqual(ref);
    expect(ev.id).toBe("abc123:u-sub:0");

    const inMain = one(text("old format", { sidechain: true, agentId: "def456789abc", uuid: "u-side" }));
    expect(inMain.agent).toEqual({ id: "def456789abc", label: "subagent def45678" });
    expect(inMain.id).toBe("def456789abc:u-side:0");
    const anonymous = one(text("older format", { sidechain: true, uuid: "u-side2" }));
    expect(anonymous.agent).not.toBeNull();
    expect(anonymous.id.startsWith("main:")).toBe(false);
  });

  test("missing uuid / timestamp: stable fallback id, ts 0", () => {
    const line = JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text: "x" }] } });
    const a = one(line);
    const b = one(line);
    expect(a.ts).toBe(0);
    expect(a.id).toBe(b.id);
    expect(a.id).toMatch(/^main:nouuid-[0-9a-f]+:0$/);
  });

  test("oversized text is cut and flagged", () => {
    const big = "é".repeat(MAX_EVENT_TEXT_CHARS + 123);
    const ev = one(toolResult("toolu_big", big));
    expect(ev.truncated).toBe(true);
    expect(ev.fullLength).toBe(MAX_EVENT_TEXT_CHARS + 123);
    expect(ev.text.length).toBe(MAX_EVENT_TEXT_CHARS);
    const ok = one(text("y".repeat(MAX_EVENT_TEXT_CHARS)));
    expect(ok.truncated).toBeUndefined();
    expect(ok.fullLength).toBeUndefined();
  });
});

describe("readTranscriptChunk: initial load", () => {
  test("missing file: empty chunk, never throws", async () => {
    const fresh = await readTranscriptChunk(join(projectDir, "missing.jsonl"), null);
    expect(fresh).toEqual({ events: [], cursor: { m: 0, s: {}, since: 0 }, more: false });
    const cur: LiveCursor = { m: 10, s: { a: 5 }, since: 7 };
    const again = await readTranscriptChunk(join(projectDir, "missing.jsonl"), cur);
    expect(again).toEqual({ events: [], cursor: cur, more: false });
    // a directory instead of a file
    expect((await readTranscriptChunk(projectDir, null)).events).toEqual([]);
  });

  test("small file: everything, in order, noise dropped", async () => {
    write(transcript, [
      noise("queue-operation"),
      userLine("start", { at: 1 }),
      blobNoise("thinking about it"),
      assistantLine([{ type: "thinking", thinking: "" }], { at: 2 }),
      blobNoise("first answer"),
      text("first answer", { at: 3 }),
      noise("api-request"),
      toolUse("t1", "Bash", { command: "ls" }, { at: 4 }),
      toolResult("t1", "a\nb", { at: 5 }),
      noise("last-prompt", { lastPrompt: "start" }),
    ]);
    const chunk = await readTranscriptChunk(transcript, null);
    expect(chunk.events.map((e) => e.kind)).toEqual(["prompt", "thinking", "text", "tool_use", "tool_result"]);
    expect(texts(chunk.events)).toEqual(["start", "", "first answer", "ls", "a\nb"]);
    expect(chunk.historyTruncated).toBe(false);
    expect(chunk.more).toBe(false);
    expect(chunk.cursor.m).toBe(statSync(transcript).size);
    expect(chunk.cursor.since).toBe(T0 + 1000);
    expect(chunk.cursor.s).toEqual({});
    expect(parseCursor(JSON.stringify(chunk.cursor))).toEqual(chunk.cursor);
  });

  test("large file: bounded tail of whole lines, newest events, history flagged", async () => {
    const lines: string[] = [];
    for (let i = 0; i < 3000; i++) {
      lines.push(text(`message ${i} ${"pad ".repeat(60)}`, { at: i }));
      if (i % 3 === 0) lines.push(blobNoise(`message ${i} ${"dup ".repeat(200)}`));
    }
    write(transcript, lines);
    const chunk = await readTranscriptChunk(transcript, null);
    expect(chunk.historyTruncated).toBe(true);
    expect(chunk.events.length).toBeGreaterThanOrEqual(80);
    expect(chunk.events.length).toBeLessThan(200);
    // contiguous run ending at the last message: started on a line boundary, nothing mangled or skipped
    const nums = chunk.events.map((e) => Number(/^message (\d+) /.exec(e.text)![1]));
    expect(nums[nums.length - 1]).toBe(2999);
    for (let i = 1; i < nums.length; i++) expect(nums[i]).toBe(nums[i - 1] + 1);
    expect(chunk.cursor.m).toBe(statSync(transcript).size);
    expect(chunk.cursor.since).toBe(chunk.events[0].ts);
  });

  test("byte budget stops the tail even when few events were found", async () => {
    const lines: string[] = [text("early", { at: 1 })];
    for (let i = 0; i < 400; i++) lines.push(blobNoise("n".repeat(4000)));
    lines.push(text("late", { at: 2 }));
    write(transcript, lines);
    const chunk = await readTranscriptChunk(transcript, null, { initialBytes: 300 * 1024 });
    expect(texts(chunk.events)).toEqual(["late"]);
    expect(chunk.historyTruncated).toBe(true);
    const all = await readTranscriptChunk(transcript, null);
    expect(texts(all.events)).toEqual(["early", "late"]);
    expect(all.historyTruncated).toBe(false);
  });

  test("lines spanning several read blocks survive the backwards scan", async () => {
    const huge = "Ж".repeat(450_000); // 900 KB in UTF-8, well over one block
    write(transcript, [text("first", { at: 1 }), toolResult("t1", huge, { at: 2 }), blobNoise("z".repeat(700_000)), text("last", { at: 3 })]);
    const chunk = await readTranscriptChunk(transcript, null);
    expect(chunk.events.map((e) => e.kind)).toEqual(["text", "tool_result", "text"]);
    expect(chunk.events[1].truncated).toBe(true);
    expect(chunk.events[1].fullLength).toBe(450_000);
    expect(chunk.events[1].text).toBe("Ж".repeat(MAX_EVENT_TEXT_CHARS));
    expect(chunk.historyTruncated).toBe(false);
  });

  test("an unfinished last line is left for the follow", async () => {
    const pending = text("pending", { at: 2 });
    writeFileSync(transcript, `${text("done", { at: 1 })}\n${pending.slice(0, 40)}`);
    const chunk = await readTranscriptChunk(transcript, null);
    expect(texts(chunk.events)).toEqual(["done"]);
    expect(chunk.cursor.m).toBe(statSync(transcript).size - 40);
    appendFileSync(transcript, `${pending.slice(40)}\n`);
    const next = await readTranscriptChunk(transcript, chunk.cursor);
    expect(texts(next.events)).toEqual(["pending"]);
  });

  test("file with no complete line yet", async () => {
    writeFileSync(transcript, text("partial").slice(0, 50));
    const chunk = await readTranscriptChunk(transcript, null);
    expect(chunk.events).toEqual([]);
    expect(chunk.cursor.m).toBe(0);
    writeFileSync(transcript, "");
    expect((await readTranscriptChunk(transcript, null)).cursor.m).toBe(0);
  });
});

describe("readTranscriptChunk: following", () => {
  test("returns only new events", async () => {
    write(transcript, [userLine("one", { at: 1 }), text("two", { at: 2 })]);
    const first = await readTranscriptChunk(transcript, null);
    expect(texts(first.events)).toEqual(["one", "two"]);

    const idle = await readTranscriptChunk(transcript, first.cursor);
    expect(idle.events).toEqual([]);
    expect(idle.cursor).toEqual(first.cursor);
    expect(idle.more).toBe(false);
    expect(idle.historyTruncated).toBeUndefined();

    append(transcript, [noise("api-request"), blobNoise("three"), text("three", { at: 3 }), toolUse("t", "Read", { file_path: "/x" }, { at: 4 })]);
    const next = await readTranscriptChunk(transcript, first.cursor);
    expect(texts(next.events)).toEqual(["three", "/x"]);
    expect(next.cursor.m).toBe(statSync(transcript).size);
    expect(next.cursor.since).toBe(first.cursor.since);
    expect((await readTranscriptChunk(transcript, next.cursor)).events).toEqual([]);
  });

  test("partial last line is withheld, then delivered once complete", async () => {
    write(transcript, [text("a", { at: 1 })]);
    const first = await readTranscriptChunk(transcript, null);
    const line = text("b is being written", { at: 2 });
    appendFileSync(transcript, line.slice(0, 30));
    const mid = await readTranscriptChunk(transcript, first.cursor);
    expect(mid.events).toEqual([]);
    expect(mid.cursor.m).toBe(first.cursor.m);
    expect(mid.more).toBe(false);
    appendFileSync(transcript, line.slice(30));
    expect((await readTranscriptChunk(transcript, mid.cursor)).events).toEqual([]);
    appendFileSync(transcript, "\n");
    const done = await readTranscriptChunk(transcript, mid.cursor);
    expect(texts(done.events)).toEqual(["b is being written"]);
    expect(done.cursor.m).toBe(statSync(transcript).size);
  });

  test("initial load inside an unfinished line bigger than the tail budget still delivers it", async () => {
    // Opening the view while a huge line is mid-write: the tail budget runs out before any
    // newline is seen. The cursor must sit at the start of that line, not after it.
    const big = text("x".repeat(400_000), { at: 2 });
    writeFileSync(transcript, text("a", { at: 1 }) + "\n" + big);
    const lineStart = statSync(transcript).size - Buffer.byteLength(big);
    const first = await readTranscriptChunk(transcript, null, { initialBytes: 1024 });
    expect(first.events).toEqual([]);
    expect(first.cursor.m).toBe(lineStart);
    const mid = await readTranscriptChunk(transcript, first.cursor);
    expect(mid.events).toEqual([]);
    expect(mid.cursor.m).toBe(lineStart);
    appendFileSync(transcript, "\n");
    const done = await readTranscriptChunk(transcript, mid.cursor);
    expect(done.events.length).toBe(1);
    expect(done.events[0].text.length).toBeGreaterThan(0);
    expect(done.cursor.m).toBe(statSync(transcript).size);
  });

  test("same, when the unfinished line is the whole file", async () => {
    const big = text("y".repeat(300_000), { at: 1 });
    writeFileSync(transcript, big);
    const first = await readTranscriptChunk(transcript, null, { initialBytes: 1024 });
    expect(first.events).toEqual([]);
    expect(first.cursor.m).toBe(0);
    appendFileSync(transcript, "\n");
    expect((await readTranscriptChunk(transcript, first.cursor)).events.length).toBe(1);
  });

  test("multi-byte UTF-8 split across writes and across read budgets", async () => {
    write(transcript, [text("start", { at: 1 })]);
    const first = await readTranscriptChunk(transcript, null);
    const phrase = "Привет, мир — 你好 🔭";
    const bytes = Buffer.from(`${text(phrase, { at: 2 })}\n`, "utf8");
    const cut = bytes.indexOf(Buffer.from("🔭")) + 2; // in the middle of a 4-byte sequence
    appendFileSync(transcript, bytes.subarray(0, cut));
    const mid = await readTranscriptChunk(transcript, first.cursor);
    expect(mid.events).toEqual([]);
    appendFileSync(transcript, bytes.subarray(cut));
    const done = await readTranscriptChunk(transcript, mid.cursor);
    expect(texts(done.events)).toEqual([phrase]);

    // tiny per-call budget: offsets land inside multi-byte text, lines must still come out intact
    const many = Array.from({ length: 30 }, (_, i) => text(`${i}: ${"ж🔭".repeat(40)}`, { at: 10 + i }));
    append(transcript, many);
    let cursor = done.cursor;
    const seen: string[] = [];
    let sawMore = false;
    for (let i = 0; i < 200; i++) {
      const c = await readTranscriptChunk(transcript, cursor, { chunkBytes: 777 });
      seen.push(...texts(c.events));
      cursor = c.cursor;
      sawMore = sawMore || c.more;
      if (!c.more) break;
    }
    expect(sawMore).toBe(true);
    expect(seen).toEqual(Array.from({ length: 30 }, (_, i) => `${i}: ${"ж🔭".repeat(40)}`));
    expect(cursor.m).toBe(statSync(transcript).size);
  });

  test("bounded per call, `more` set while data remains", async () => {
    write(transcript, [text("seed", { at: 1 })]);
    const first = await readTranscriptChunk(transcript, null);
    append(transcript, Array.from({ length: 100 }, (_, i) => text(`m${i} ${"x".repeat(1000)}`, { at: 2 + i })));
    const c1 = await readTranscriptChunk(transcript, first.cursor, { chunkBytes: 20_000 });
    expect(c1.more).toBe(true);
    expect(c1.events.length).toBeGreaterThan(0);
    expect(c1.events.length).toBeLessThan(30);
    expect(c1.cursor.m - first.cursor.m).toBeLessThanOrEqual(20_000);
    let cursor = c1.cursor;
    let total = c1.events.length;
    for (let i = 0; i < 100; i++) {
      const c = await readTranscriptChunk(transcript, cursor, { chunkBytes: 20_000 });
      total += c.events.length;
      cursor = c.cursor;
      if (!c.more) break;
    }
    expect(total).toBe(100);
  });

  test("a line bigger than the budget does not stall: real ones are read whole, noise is skipped", async () => {
    write(transcript, [text("seed", { at: 1 })]);
    const first = await readTranscriptChunk(transcript, null);
    const giant = "R".repeat(300_000);
    append(transcript, [toolResult("t1", giant, { at: 2 }), blobNoise("N".repeat(300_000)), text("after", { at: 3 })]);

    const c1 = await readTranscriptChunk(transcript, first.cursor, { chunkBytes: 10_000 });
    expect(c1.events).toHaveLength(1);
    expect(c1.events[0].kind).toBe("tool_result");
    expect(c1.events[0].fullLength).toBe(300_000);
    expect(c1.more).toBe(true);

    const c2 = await readTranscriptChunk(transcript, c1.cursor, { chunkBytes: 10_000 });
    expect(c2.events).toEqual([]); // the noise line, skipped without parsing
    expect(c2.cursor.m).toBeGreaterThan(c1.cursor.m + 300_000);
    expect(c2.more).toBe(true);

    const c3 = await readTranscriptChunk(transcript, c2.cursor, { chunkBytes: 10_000 });
    expect(texts(c3.events)).toEqual(["after"]);
    expect(c3.more).toBe(false);
    expect(c3.cursor.m).toBe(statSync(transcript).size);
  });

  test("a giant line still being written is withheld; one over the hard cap is skipped with a note", async () => {
    write(transcript, [text("seed", { at: 1 })]);
    const first = await readTranscriptChunk(transcript, null);
    const giant = toolResult("t1", "G".repeat(200_000), { at: 2 });
    appendFileSync(transcript, giant.slice(0, 150_000));
    const mid = await readTranscriptChunk(transcript, first.cursor, { chunkBytes: 10_000 });
    expect(mid.events).toEqual([]);
    expect(mid.cursor.m).toBe(first.cursor.m);
    expect(mid.more).toBe(false);
    appendFileSync(transcript, `${giant.slice(150_000)}\n${text("tail", { at: 3 })}\n`);

    const capped = await readTranscriptChunk(transcript, mid.cursor, { chunkBytes: 10_000, maxLineBytes: 50_000 });
    expect(capped.events).toHaveLength(1);
    expect(capped.events[0].kind).toBe("system");
    expect(capped.events[0].text).toContain("oversized");
    const rest = await readTranscriptChunk(transcript, capped.cursor, { chunkBytes: 10_000, maxLineBytes: 50_000 });
    expect(texts(rest.events)).toEqual(["tail"]);

    const whole = await readTranscriptChunk(transcript, mid.cursor, { chunkBytes: 10_000 });
    expect(whole.events[0].kind).toBe("tool_result");
  });

  test("truncated / rotated file restarts instead of throwing", async () => {
    write(transcript, [text("old 1", { at: 1 }), text("old 2", { at: 2 }), text("old 3", { at: 3 })]);
    const first = await readTranscriptChunk(transcript, null);
    write(transcript, [text("fresh", { at: 10 })]);
    expect(statSync(transcript).size).toBeLessThan(first.cursor.m);
    const next = await readTranscriptChunk(transcript, first.cursor);
    expect(texts(next.events)).toEqual(["fresh"]);
    expect(next.cursor.m).toBe(statSync(transcript).size);
    expect(next.cursor.since).toBe(first.cursor.since);
    append(transcript, [text("fresh 2", { at: 11 })]);
    expect(texts((await readTranscriptChunk(transcript, next.cursor)).events)).toEqual(["fresh 2"]);
  });

  test("file removed while following: empty chunk, cursor kept", async () => {
    write(transcript, [text("x", { at: 1 })]);
    const first = await readTranscriptChunk(transcript, null);
    rmSync(transcript);
    const next = await readTranscriptChunk(transcript, first.cursor);
    expect(next).toEqual({ events: [], cursor: first.cursor, more: false });
  });
});

describe("readTranscriptChunk: subagents", () => {
  test("active subagents are interleaved by time and attributed from meta.json", async () => {
    write(transcript, [
      userLine("go", { at: 1 }),
      toolUse("toolu_agent", "Agent", { description: "Find the bug", prompt: "look" }, { at: 2 }),
      text("waiting", { at: 6 }),
    ]);
    const sub = subagentPath("a1b2c3d4e5f6a7b8c");
    write(sub, [
      userLine("look", { at: 3, sidechain: true, agentId: "a1b2c3d4e5f6a7b8c" }),
      blobNoise("sub dup"),
      text("looking", { at: 4, sidechain: true, agentId: "a1b2c3d4e5f6a7b8c", uuid: "sub-u1" }),
      text("found", { at: 7, sidechain: true, agentId: "a1b2c3d4e5f6a7b8c" }),
    ]);
    writeMeta("a1b2c3d4e5f6a7b8c", { agentType: "Explore", description: "Find the bug", toolUseId: "toolu_agent", spawnDepth: 1 });
    // nested subagent (spawnDepth 2) lives in the same flat directory; no meta -> fallback label
    const nested = subagentPath("ffeeddccbbaa99887");
    write(nested, [text("nested work", { at: 5, sidechain: true, agentId: "ffeeddccbbaa99887" })]);
    // unrelated files in the directory are never opened
    writeFileSync(join(projectDir, SESSION, "subagents", "notes.jsonl"), `${text("nope")}\n`);
    writeFileSync(join(projectDir, SESSION, "subagents", "agent-bad id!.jsonl"), `${text("nope")}\n`);
    mkdirSync(join(projectDir, SESSION, "subagents", "model-calls"));

    const chunk = await readTranscriptChunk(transcript, null);
    expect(chunk.events.map((e) => `${e.agent?.id ?? "main"}|${e.text}`)).toEqual([
      "main|go",
      "main|description: Find the bug\nprompt: look",
      "a1b2c3d4e5f6a7b8c|look",
      "a1b2c3d4e5f6a7b8c|looking",
      "ffeeddccbbaa99887|nested work",
      "main|waiting",
      "a1b2c3d4e5f6a7b8c|found",
    ]);
    const looking = chunk.events.find((e) => e.text === "looking")!;
    expect(looking.agent).toEqual({ id: "a1b2c3d4e5f6a7b8c", label: "Find the bug", agentType: "Explore" });
    expect(looking.id).toBe("a1b2c3d4e5f6a7b8c:sub-u1:0");
    expect(chunk.events.find((e) => e.text === "nested work")!.agent).toEqual({ id: "ffeeddccbbaa99887", label: "subagent ffeeddcc" });
    expect(chunk.cursor.s).toEqual({ a1b2c3d4e5f6a7b8c: statSync(sub).size, ffeeddccbbaa99887: statSync(nested).size });
    expect(new Set(chunk.events.map((e) => e.id)).size).toBe(chunk.events.length);

    append(sub, [text("more from sub", { at: 8, sidechain: true })]);
    append(transcript, [text("main again", { at: 9 })]);
    const next = await readTranscriptChunk(transcript, chunk.cursor);
    expect(next.events.map((e) => `${e.agent?.label ?? "main"}|${e.text}`)).toEqual(["Find the bug|more from sub", "main|main again"]);
  });

  test("stale subagents are ignored; a new one appearing mid-follow is picked up from its start", async () => {
    const lines: string[] = [];
    for (let i = 0; i < 400; i++) lines.push(text(`m${i} ${"p".repeat(500)}`, { at: 1000 + i }));
    write(transcript, lines);

    const stale = subagentPath("stale0000000000001");
    write(stale, [text("ancient", { at: 5, sidechain: true })]);
    setMtime(stale, T0 + 6_000);
    const active = subagentPath("active000000000001");
    write(active, [text("before the window", { at: 900, sidechain: true }), text("in the window", { at: 1390, sidechain: true })]);
    setMtime(active, T0 + 1_390_000);

    const first = await readTranscriptChunk(transcript, null);
    expect(first.historyTruncated).toBe(true);
    expect(first.cursor.since).toBeGreaterThan(T0 + 1_000_000);
    const subTexts = first.events.filter((e) => e.agent).map((e) => e.text);
    expect(subTexts).toEqual(["in the window"]);
    expect(Object.keys(first.cursor.s)).toEqual(["active000000000001"]);

    // stale one stays ignored on follow as long as it is not touched
    const idle = await readTranscriptChunk(transcript, first.cursor);
    expect(idle.events).toEqual([]);
    expect(Object.keys(idle.cursor.s)).toEqual(["active000000000001"]);

    // a brand new subagent appears
    const fresh = subagentPath("fresh0000000000001");
    write(fresh, [userLine("task for you", { at: 1401, sidechain: true }), text("on it", { at: 1402, sidechain: true })]);
    writeMeta("fresh0000000000001", { agentType: "general-purpose", description: "Fresh helper", toolUseId: "toolu_x" });
    const next = await readTranscriptChunk(transcript, idle.cursor);
    expect(next.events.map((e) => `${e.agent?.label}|${e.kind}|${e.text}`)).toEqual(["Fresh helper|prompt|task for you", "Fresh helper|text|on it"]);
    expect(next.cursor.s.fresh0000000000001).toBe(statSync(fresh).size);
    expect((await readTranscriptChunk(transcript, next.cursor)).events).toEqual([]);

    // a stale one that wakes up is treated as newly active
    append(stale, [text("back from the dead", { at: 1500, sidechain: true })]);
    const woke = await readTranscriptChunk(transcript, next.cursor);
    expect(woke.events.map((e) => e.text)).toContain("back from the dead");
    expect(woke.cursor.s.stale0000000000001).toBe(statSync(stale).size);
  });

  test("a big subagent file appearing mid-follow is tailed, not read whole", async () => {
    write(transcript, [text("seed", { at: 1 })]);
    const first = await readTranscriptChunk(transcript, null);
    const big = subagentPath("big00000000000001");
    write(big, Array.from({ length: 500 }, (_, i) => text(`s${i} ${"q".repeat(400)}`, { at: 10 + i, sidechain: true })));
    const next = await readTranscriptChunk(transcript, first.cursor, { chunkBytes: 50_000 });
    expect(next.events.length).toBeGreaterThanOrEqual(40);
    expect(next.events.length).toBeLessThan(100);
    expect(next.events[next.events.length - 1].text.startsWith("s499 ")).toBe(true);
    expect(next.cursor.s.big00000000000001).toBe(statSync(big).size);
    expect(next.more).toBe(false);
  });

  test("cursor ids without a listed file are dropped; truncated subagent file restarts", async () => {
    write(transcript, [text("seed", { at: 1 })]);
    const sub = subagentPath("sub00000000000001");
    write(sub, [text("s1", { at: 2, sidechain: true }), text("s2", { at: 3, sidechain: true })]);
    const first = await readTranscriptChunk(transcript, null);
    expect(first.cursor.s).toEqual({ sub00000000000001: statSync(sub).size });

    const forged: LiveCursor = { m: first.cursor.m, s: { ...first.cursor.s, ghost: 12, passwd: 0 }, since: first.cursor.since };
    const next = await readTranscriptChunk(transcript, forged);
    expect(next.events).toEqual([]);
    expect(next.cursor.s).toEqual(first.cursor.s);

    write(sub, [text("rewritten", { at: 4, sidechain: true })]);
    const again = await readTranscriptChunk(transcript, next.cursor);
    expect(texts(again.events)).toEqual(["rewritten"]);
    expect(again.cursor.s.sub00000000000001).toBe(statSync(sub).size);
  });

  test("partial last line in a subagent file is withheld too", async () => {
    write(transcript, [text("seed", { at: 1 })]);
    const sub = subagentPath("sub00000000000002");
    const pending = text("sub pending", { at: 3, sidechain: true });
    writeFileSync(sub, `${text("sub done", { at: 2, sidechain: true })}\n${pending.slice(0, 25)}`);
    const first = await readTranscriptChunk(transcript, null);
    expect(first.events.filter((e) => e.agent).map((e) => e.text)).toEqual(["sub done"]);
    appendFileSync(sub, `${pending.slice(25)}\n`);
    const next = await readTranscriptChunk(transcript, first.cursor);
    expect(texts(next.events)).toEqual(["sub pending"]);
  });

  test("sidechain lines inside the main file are not shown as the main agent", async () => {
    write(transcript, [text("main talk", { at: 1 }), text("side talk", { at: 2, sidechain: true, agentId: "oldfmt01" })]);
    const chunk = await readTranscriptChunk(transcript, null);
    expect(chunk.events.map((e) => e.agent?.id ?? "main")).toEqual(["main", "oldfmt01"]);
  });

  test("events without a timestamp keep their place in file order", async () => {
    const noTs = JSON.stringify({ parentUuid: null, isSidechain: false, type: "assistant", message: { content: [{ type: "text", text: "undated" }] }, uuid: "u-nots" });
    write(transcript, [text("a", { at: 1 }), noTs, text("b", { at: 5 })]);
    const sub = subagentPath("sub00000000000003");
    write(sub, [text("s", { at: 3, sidechain: true })]);
    const chunk = await readTranscriptChunk(transcript, null);
    expect(texts(chunk.events)).toEqual(["a", "undated", "s", "b"]);
    expect(chunk.events[1].ts).toBe(0);
  });
});
