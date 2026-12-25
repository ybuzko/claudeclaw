/**
 * A throwaway bot for tests and for trying the page in a browser: scratch project and transcripts,
 * the real web server and Telegram handler, a fake Telegram API and (by default) a fake `claude`.
 */
import { appendFileSync, chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const WEB_TOKEN = "web-token-0123456789abcdefghijklmnopqrstuv";
export const CHAT_ID = -1001234567890;
export const OWNER_ID = 777;
export const topicKey = (thread: number) => `tg:${CHAT_ID}:${thread}`;

export interface SeedTopic {
  thread: number;
  title?: string;
  /** Transcript text; built with `transcript()` below, or copied from elsewhere. */
  lines?: string;
}

export function line(type: "user" | "assistant", content: unknown, at: number): string {
  return JSON.stringify({
    type, uuid: crypto.randomUUID(), isSidechain: false, timestamp: new Date(at).toISOString(),
    message: type === "user" ? { role: "user", content } : { id: "msg_" + crypto.randomUUID(), role: "assistant", model: "m", content, usage: {} },
  }) + "\n";
}

/** A user message the way the Telegram handler words it. */
export function telegramPrompt(text: string, who = "olive"): string {
  return `[Telegram from ${who}]\nMessage: ${text}`;
}

export function exchange(question: string, answer: string, at: number): string {
  return line("user", telegramPrompt(question), at) + line("assistant", [{ type: "text", text: answer }], at + 1000);
}

export interface WebChat {
  base: string;
  dir: string;
  transcript(thread: number): string;
  /** GET/POST with the token in the Authorization header. */
  get(path: string): Promise<{ status: number; body: any }>;
  send(body: unknown, headers?: Record<string, string>): Promise<{ status: number; body: any }>;
  /** POST of a JSON body to any path, with the token. */
  post(path: string, body: unknown): Promise<{ status: number; body: any }>;
  /** Kills the server and starts it again on the same files. The fake Telegram starts empty. */
  restart(): Promise<void>;
  /** Everything the bot asked of Telegram, optionally one method. */
  calls(method?: string): Promise<{ method: string; body: any; at: number }[]>;
  control(name: "refuse" | "delay" | "incoming" | "reload", body: string | object): Promise<void>;
  /** Prompts the (fake) claude was started with. */
  prompts(): { prompt: string; session: string; model: string | null }[];
  release(): void;
  hold(): void;
  log(): string;
  stop(): Promise<void>;
}

export async function startWebChat(opts: { topics: SeedTopic[]; port?: number; env?: Record<string, string>; polling?: boolean; claude?: string; configDir?: string; settings?: object }): Promise<WebChat> {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "webchat-")));
  const project = join(dir, "project");
  const state = join(project, ".claude", "claudeclaw");
  const configDir = opts.configDir ?? join(dir, "config");
  const transcripts = join(configDir, "projects", project.replace(/[^a-zA-Z0-9]/g, "-"));
  const bin = join(dir, "bin");
  for (const d of [state, transcripts, bin, join(dir, "longjobs")]) mkdirSync(d, { recursive: true });
  const fake = join(import.meta.dir, "fakeClaude.ts");
  chmodSync(fake, 0o755);
  symlinkSync(opts.claude ?? fake, join(bin, "claude"));
  writeFileSync(join(state, "settings.json"), JSON.stringify({
    model: "sonnet", telegram: { token: "1:fake", allowedUserIds: [OWNER_ID], listenChats: [CHAT_ID] }, security: { level: "locked" }, ...opts.settings,
  }));
  const threads: Record<string, unknown> = {};
  const ids = new Map<number, string>();
  const names: Record<string, unknown> = {};
  for (const t of opts.topics) {
    const id = crypto.randomUUID();
    ids.set(t.thread, id);
    const now = new Date().toISOString();
    threads[topicKey(t.thread)] = { sessionId: id, threadId: topicKey(t.thread), createdAt: now, lastUsedAt: now, turnCount: 1, compactWarned: false };
    if (t.title) names[String(t.thread)] = { name: t.title, source: "manual" };
    writeFileSync(join(transcripts, id + ".jsonl"), t.lines ?? exchange("hello", "hi there", Date.now() - 60_000));
  }
  writeFileSync(join(state, "sessions.json"), JSON.stringify({ threads }));
  writeFileSync(join(state, "topic-names.json"), JSON.stringify({ version: 1, chats: { [CHAT_ID]: { topics: names } } }));

  let port = opts.port ?? 0;
  if (!port) {
    const probe = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("") });
    port = probe.port as number;
    probe.stop(true);
  }
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && k !== "CLAUDECODE") env[k] = v;
  const logFile = join(dir, "server.log");
  const spawn = () => Bun.spawn([process.execPath, join(import.meta.dir, "webChatServer.ts")], {
    cwd: project,
    env: {
      ...env, PATH: bin + ":" + env.PATH, CLAUDE_CONFIG_DIR: configDir, LONGJOB_STATE_DIR: join(dir, "longjobs"), LONGJOB_SYSTEMCTL: "/bin/false",
      TEST_WEB_PORT: String(port), TEST_WEB_TOKEN: WEB_TOKEN, TEST_SCRATCH: dir, TEST_POLLING: opts.polling ? "1" : "", ...opts.env,
    },
    stdout: Bun.file(logFile), stderr: Bun.file(join(dir, "server.err")),
  });
  const log = () => [logFile, join(dir, "server.err")].map((f) => (existsSync(f) ? readFileSync(f, "utf8") : "")).join("");
  let fakePort = 0;
  let proc: ReturnType<typeof spawn>;
  const boot = async () => {
    rmSync(logFile, { force: true });
    fakePort = 0;
    proc = spawn();
    for (let i = 0; i < 400 && !fakePort; i++) {
      await Bun.sleep(25);
      fakePort = Number(/^ready (\d+)$/m.exec(log())?.[1] ?? 0);
      if (proc.exitCode !== null) break;
    }
    if (!fakePort) { proc.kill(); throw new Error("test server did not start:\n" + log()); }
  };
  await boot();

  const base = `http://127.0.0.1:${port}`;
  const auth = { Authorization: "Bearer " + WEB_TOKEN };
  const answer = async (res: Response) => ({ status: res.status, body: (await res.json().catch(() => null)) as any });
  return {
    base, dir,
    transcript: (thread) => join(transcripts, ids.get(thread) + ".jsonl"),
    get: async (path) => answer(await fetch(base + path, { headers: auth })),
    send: async (body, headers) => answer(await fetch(base + "/api/topics/send", { method: "POST", headers: headers ?? { ...auth, "Content-Type": "application/json" }, body: typeof body === "string" ? body : JSON.stringify(body) })),
    post: async (path, body) => answer(await fetch(base + path, { method: "POST", headers: { ...auth, "Content-Type": "application/json" }, body: JSON.stringify(body) })),
    async restart() {
      proc.kill("SIGKILL");
      await proc.exited;
      await boot();
    },
    calls: async (method) => ((await (await fetch(`http://127.0.0.1:${fakePort}/calls`)).json()) as any[]).filter((c) => !method || c.method === method),
    control: async (name, body) => void (await fetch(`http://127.0.0.1:${fakePort}/${name}`, { method: "POST", body: typeof body === "string" ? body : JSON.stringify(body) })),
    prompts: () => {
      const f = join(project, "claude-calls.jsonl");
      return existsSync(f) ? readFileSync(f, "utf8").trim().split("\n").map((l) => JSON.parse(l)) : [];
    },
    release: () => writeFileSync(join(project, "release"), ""),
    hold: () => rmSync(join(project, "release"), { force: true }),
    log,
    async stop() {
      writeFileSync(join(project, "release"), "");
      proc.kill("SIGKILL"); // telegram.ts catches SIGTERM without exiting
      await proc.exited;
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

/** What the bot posted as new messages, plain or rich, with the wording under `text` either way. */
export async function postsOf(chat: WebChat): Promise<any[]> {
  return (await chat.calls())
    .filter((c) => c.method === "sendMessage" || c.method === "sendRichMessage")
    .map((c) => ({ ...c.body, text: c.body.text ?? c.body.rich_message.markdown }));
}

/** Appends lines to a transcript, as a message arriving in a topic would. */
export function arrive(chat: WebChat, thread: number, text: string): void {
  appendFileSync(chat.transcript(thread), text);
}

export async function until<T>(what: string, check: () => Promise<T | undefined | false | null>, ms = 10_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const got = await check();
    if (got) return got;
    if (Date.now() > end) throw new Error("timed out waiting for: " + what);
    await Bun.sleep(30);
  }
}
