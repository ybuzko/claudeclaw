import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ContextWindowTracker, formatContextReport, pickContextWindow } from "../src/contextWindow";

const OPUS = "claude-opus-5-6";
const HAIKU = "claude-haiku-4-5-20251001";
const assistant = (model: string, parent: string | null = null) => ({
  type: "assistant", parent_tool_use_id: parent, message: { model, content: [] },
});
const both = { [HAIKU]: { contextWindow: 200000 }, [OPUS]: { contextWindow: 1000000 } };

function track(...events: unknown[]): number | undefined {
  const tracker = new ContextWindowTracker();
  for (const event of events) tracker.observe(event as any);
  return tracker.contextWindow;
}

describe("picking the context window", () => {
  it("reads the only model", () => {
    expect(track(assistant(OPUS), { type: "result", modelUsage: { [OPUS]: { contextWindow: 1000000 } } })).toBe(1000000);
  });

  it("uses the main model when subagents used others, even if a subagent spoke last", () => {
    expect(track(assistant(OPUS), assistant(HAIKU, "toolu_1"), { type: "result", modelUsage: both })).toBe(1000000);
    expect(track(assistant(HAIKU), assistant(OPUS, "toolu_1"), { type: "result", modelUsage: both })).toBe(200000);
  });

  it("uses the latest main-chain model and ignores synthetic messages", () => {
    expect(track(assistant(OPUS), assistant(HAIKU), { type: "result", modelUsage: both })).toBe(200000);
    expect(track(assistant(OPUS), assistant("<synthetic>"), { type: "result", modelUsage: both })).toBe(1000000);
  });

  it("matches a usage key with a variant suffix, preferring an exact key", () => {
    expect(pickContextWindow({ "claude-opus-4-6[1m]": { contextWindow: 1000000 } }, "claude-opus-4-6")).toBe(1000000);
    expect(pickContextWindow({ "m[1m]": { contextWindow: 1000000 }, m: { contextWindow: 200000 } }, "m")).toBe(200000);
  });

  it("returns nothing when usage is missing, malformed, or only covers other models", () => {
    expect(track(assistant(OPUS), { type: "result" })).toBeUndefined();
    expect(track(assistant(OPUS), { type: "result", modelUsage: null })).toBeUndefined();
    expect(track(assistant(OPUS), { type: "result", modelUsage: { [OPUS]: {} } })).toBeUndefined();
    expect(track(assistant(OPUS), { type: "result", modelUsage: { [OPUS]: { contextWindow: 0 } } })).toBeUndefined();
    expect(track(assistant(OPUS), { type: "result", modelUsage: { [HAIKU]: { contextWindow: 200000 } } })).toBeUndefined();
    expect(track({ type: "result", modelUsage: both })).toBeUndefined();
  });
});

describe("/context output", () => {
  const usage = { input: 1000, cacheCreation: 49000, cacheRead: 200000, totalOutput: 1234, turnCount: 7 };

  it("shows total, percentage and bar with a saved window", () => {
    const text = formatContextReport({ ...usage, contextWindow: 1000000 });
    expect(text).toContain("█████░░░░░░░░░░░░░░░ 25.0%");
    expect(text).toContain(`Total: \`${(250000).toLocaleString()}\` / \`${(1000000).toLocaleString()}\` tokens`);
    expect(text).toContain("Turns: 7");
  });

  it("shows only the token count without one", () => {
    const text = formatContextReport(usage);
    expect(text).toContain(`Used: \`${(250000).toLocaleString()}\` tokens`);
    expect(text).toContain("Turns: 7");
    expect(text).not.toMatch(/[%█░]|Total|\/ /);
  });

  it("caps the bar when usage exceeds the window", () => {
    expect(formatContextReport({ ...usage, contextWindow: 200000 })).toContain(`${"█".repeat(20)} 125.0%`);
  });
});

// Runs the real runner against a stand-in `claude` in a throwaway project, so no daemon,
// settings, or session files of the user's are involved.
describe("saving the window with the session", () => {
  let dir: string;
  let out: any;

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "claudeclaw-window-"));
    const bin = join(dir, "bin");
    await mkdir(bin);
    // The prompt says which window to report ("window=N"), and none when it doesn't.
    await writeFile(join(bin, "claude"), `#!${process.execPath}
const a = process.argv;
const at = a.indexOf("--resume");
const session_id = at > 0 ? a[at + 1] : crypto.randomUUID();
const size = Number(a[a.indexOf("-p") + 1].match(/window=(\\d+)/)?.[1]);
const say = (e) => console.log(JSON.stringify({ session_id, ...e }));
say({ type: "system", subtype: "init" });
say({ type: "assistant", parent_tool_use_id: null, message: { id: "1", model: "main", content: [{ type: "text", text: "ok" }] } });
say({ type: "assistant", parent_tool_use_id: "t", message: { id: "2", model: "sub", content: [] } });
process.stdout.write(JSON.stringify({ type: "result", result: "ok", session_id,
  ...(size ? { modelUsage: { sub: { contextWindow: 5 }, main: { contextWindow: size } } } : {}) }));
`);
    await chmod(join(bin, "claude"), 0o755);
    const src = join(import.meta.dir, "..", "src");
    await writeFile(join(dir, "drive.ts"), `
import { initConfig, loadSettings } from ${JSON.stringify(join(src, "config.ts"))};
import { runUserMessage, streamUserMessage } from ${JSON.stringify(join(src, "runner.ts"))};
import { peekSession, resetSession, setContextWindow } from ${JSON.stringify(join(src, "sessions.ts"))};
import { peekThreadSession, setThreadContextWindow } from ${JSON.stringify(join(src, "sessionManager.ts"))};
await initConfig(); await loadSettings();
const out: any = {};
const thread = async () => (await peekThreadSession("t1"))?.contextWindow ?? null;
const global = async () => (await peekSession())?.contextWindow ?? null;
await runUserMessage("test", "hi", "t1"); out.threadNone = await thread();
await runUserMessage("test", "window=1000000", "t1"); out.threadResumed = await thread();
await runUserMessage("test", "window=200000", "t1"); out.threadChanged = await thread();
await runUserMessage("test", "hi", "t1"); out.threadKept = await thread();
await runUserMessage("test", "window=300000", "t2"); out.threadNew = (await peekThreadSession("t2"))?.contextWindow;
out.globalUntouched = await peekSession();
await runUserMessage("test", "window=1000000"); out.globalNew = await global();
await setContextWindow("other-session", 1); await setThreadContextWindow("t1", "other-session", 1);
out.staleIgnored = [await global(), await thread()];
await streamUserMessage("chat", "window=400000", () => {}, () => {}); out.streamResumed = await global();
await resetSession();
await streamUserMessage("chat", "window=500000", () => {}, () => {}); out.streamNew = await global();
await Bun.write("out.json", JSON.stringify(out));
process.exit(0);
`);
    const proc = Bun.spawn([process.execPath, "drive.ts"], {
      cwd: dir, stdout: "ignore", stderr: "pipe",
      env: { ...process.env, HOME: dir, CLAUDE_CONFIG_DIR: join(dir, ".claude"), PATH: `${bin}:${process.env.PATH}` },
    });
    const stderr = await new Response(proc.stderr).text();
    if ((await proc.exited) !== 0) throw new Error(stderr);
    out = JSON.parse(await readFile(join(dir, "out.json"), "utf8"));
    out.files = {
      global: JSON.parse(await readFile(join(dir, ".claude/claudeclaw/session.json"), "utf8")),
      threads: JSON.parse(await readFile(join(dir, ".claude/claudeclaw/sessions.json"), "utf8")).threads,
    };
  }, 30_000);
  afterAll(() => rm(dir, { recursive: true, force: true }));

  it("covers thread sessions: new, resumed, changed model, and a run without usage", () => {
    expect(out).toMatchObject({
      threadNone: null, threadResumed: 1000000, threadChanged: 200000, threadKept: 200000, threadNew: 300000,
    });
    expect(out.globalUntouched).toBeNull();
  });

  it("covers the global session, including the web chat path", () => {
    expect(out).toMatchObject({ globalNew: 1000000, streamResumed: 400000, streamNew: 500000 });
  });

  it("ignores a window from a session that has been replaced", () => {
    expect(out.staleIgnored).toEqual([1000000, 200000]);
  });

  it("writes the window to disk", () => {
    expect(out.files.global.contextWindow).toBe(500000);
    expect(out.files.threads.t1.contextWindow).toBe(200000);
  });
});
