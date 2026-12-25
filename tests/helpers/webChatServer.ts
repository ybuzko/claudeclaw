/**
 * Child process of webChat.ts. Runs the web server and the Telegram handler, wired together as in
 * src/commands/start.ts, against a fake Telegram API. Started with a scratch directory as its cwd,
 * because the daemon's modules fix their file locations from the cwd when they are loaded.
 */
import { appendFileSync, existsSync } from "node:fs";
import { join } from "node:path";

const WEB_PORT = Number(process.env.TEST_WEB_PORT);
const TOKEN = process.env.TEST_WEB_TOKEN!;
if (!process.cwd().startsWith(process.env.TEST_SCRATCH!)) throw new Error("not in the scratch directory");

const updates: { update_id: number; message?: unknown; callback_query?: unknown; my_chat_member?: unknown }[] = [];
const api: { method: string; body: any; at: number }[] = [];
let nextId = 1000;
let refuse = "";
let delayMs = 0;

const telegram = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  idleTimeout: 60,
  async fetch(req) {
    const path = new URL(req.url).pathname;
    // Controls for the test.
    if (path === "/calls") return Response.json(api);
    if (path === "/refuse") { refuse = await req.text(); return new Response("ok"); }
    if (path === "/delay") { delayMs = Number(await req.text()); return new Response("ok"); }
    if (path === "/incoming") {
      const sent = (await req.json()) as { callback_query?: unknown; my_chat_member?: unknown };
      if (sent.callback_query) updates.push({ update_id: updates.length + 1, callback_query: sent.callback_query });
      else if (sent.my_chat_member) updates.push({ update_id: updates.length + 1, my_chat_member: sent.my_chat_member });
      else updates.push({ update_id: updates.length + 1, message: { message_id: nextId++, date: Math.floor(Date.now() / 1000), ...sent } });
      return new Response("ok");
    }
    if (path === "/reload") { await reloadSettings(); return new Response("ok"); }
    // The secretary service; only message 555 is one of its alerts.
    if (path.startsWith("/secretary/")) {
      api.push({ method: "secretary", body: { path: path.slice("/secretary".length) }, at: Date.now() });
      if (path.includes("/pending/") && !path.endsWith("/555")) return Response.json(null, { status: 404 });
      return Response.json({ ok: true, id: "abcdef01" });
    }
    // The Bot API.
    const method = path.split("/").pop()!;
    const body: any = await req.json().catch(() => ({}));
    if (method === "getUpdates") {
      for (let i = 0; i < 40; i++) {
        const fresh = updates.filter((u) => u.update_id >= (body.offset ?? 0));
        if (fresh.length) return Response.json({ ok: true, result: fresh });
        await Bun.sleep(25);
      }
      return Response.json({ ok: true, result: [] });
    }
    if (method === "sendMessage" && delayMs) await Bun.sleep(delayMs);
    api.push({ method, body, at: Date.now() });
    if (refuse && refuse === method) return Response.json({ ok: false, error_code: 403, description: "refused by the test" }, { status: 403 });
    if (method === "getMe") return Response.json({ ok: true, result: { id: 42, is_bot: true, username: "fake_bot", first_name: "Fake" } });
    // Also answers the download of that path: the catch-all reply stands in for the audio bytes.
    if (method === "getFile") return Response.json({ ok: true, result: { file_path: "voice.oga" } });
    if (method === "getChatMember") return Response.json({ ok: true, result: { status: "creator", user: { id: body.user_id, first_name: "Olive", username: "olive" } } });
    if (method === "sendMessage") return Response.json({ ok: true, result: { message_id: nextId++, chat: { id: body.chat_id }, text: body.text } });
    if (method === "sendRichMessage") return Response.json({ ok: true, result: { message_id: nextId++, chat: { id: body.chat_id }, rich_message: { blocks: [] } } });
    return Response.json({ ok: true, result: true });
  },
});

// Nothing in this process may reach the real Telegram, or anything else outside this machine.
const realFetch = globalThis.fetch;
globalThis.fetch = ((input: any, init?: any) => {
  const url = new URL(typeof input === "string" ? input : (input.url ?? String(input)));
  if (url.hostname === "api.telegram.org") return realFetch(`http://127.0.0.1:${telegram.port}${url.pathname}`, init);
  // The secretary's fixed port: a real one may be running on this machine.
  if (url.hostname === "127.0.0.1" && url.port === "9999") return realFetch(`http://127.0.0.1:${telegram.port}/secretary${url.pathname}`, init);
  if (url.hostname === "127.0.0.1") return realFetch(input, init);
  appendFileSync(join(process.cwd(), "blocked.log"), url.host + "\n");
  return Promise.reject(new Error("blocked by the test: " + url.host));
}) as typeof fetch;

const { loadSettings, reloadSettings, getSettings } = await import("../../src/config");
await loadSettings();
const { startPolling, deliverWebMessage } = await import("../../src/commands/telegram");
const { streamUserMessage } = await import("../../src/runner");
const { startWebUi } = await import("../../src/ui/server");
if (process.env.TEST_POLLING === "1") startPolling();
const startedAt = Date.now();
startWebUi({
  host: "127.0.0.1",
  port: WEB_PORT,
  token: TOKEN,
  getSnapshot: () => ({ pid: process.pid, startedAt, heartbeatNextAt: 0, settings: getSettings(), jobs: [] }) as any,
  onTopicMessage: deliverWebMessage,
  onChat: (message, onChunk, onUnblock, onAgentEvent, typed) => streamUserMessage("chat", message, onChunk, onUnblock, onAgentEvent, typed),
});
if (!existsSync(join(process.cwd(), ".claude", "claudeclaw"))) throw new Error("scratch project is missing");
console.log("ready " + telegram.port);
// A test run that was killed must not leave this server behind.
const parent = process.ppid;
setInterval(() => { if (process.ppid !== parent) process.exit(0); }, 1000);
