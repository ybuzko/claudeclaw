import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { _resetTopicSendsForTests, listTopicSends, MAX_SEND_CHARS, sendToTopic, type DeliverMessage, type SendDeps } from "../src/ui/services/topicSend";
import { cleanUserPrompt } from "../src/ui/services/chatClean";
import { arrive, CHAT_ID, line, OWNER_ID, startWebChat, topicKey, postsOf, until, WEB_TOKEN, type WebChat } from "./helpers/webChat";

/** Messages from the web page into a Telegram topic. */

const KEY = topicKey(7);
const uuid = () => crypto.randomUUID();

describe("sendToTopic", () => {
  beforeEach(_resetTopicSendsForTests);
  const deps = (deliver?: DeliverMessage, over: Partial<SendDeps> = {}): SendDeps => ({
    enabled: true, findTarget: async (k) => (k === KEY ? { key: KEY, chatId: CHAT_ID, threadId: 7 } : null), deliver, ...over,
  });

  test("refuses bad input before anything is delivered", async () => {
    let delivered = 0;
    const d = deps(async () => void delivered++);
    const status = async (body: unknown, over?: Partial<SendDeps>) => (await sendToTopic(body, { ...d, ...over })).status;
    expect(await status(null)).toBe(400);
    expect(await status({ key: KEY, id: "x", text: "hi" })).toBe(400);
    expect(await status({ key: KEY, id: uuid(), text: "  \n" })).toBe(400);
    expect(await status({ key: KEY, id: uuid(), text: 5 })).toBe(400);
    expect(await status({ key: KEY, id: uuid(), text: "x".repeat(MAX_SEND_CHARS + 1) })).toBe(400);
    expect(await status({ key: "tg:1:2", id: uuid(), text: "hi" })).toBe(404);
    expect(await status({ key: KEY, id: uuid(), text: "hi" }, { enabled: false })).toBe(503);
    expect(await status({ key: KEY, id: uuid(), text: "hi" }, { deliver: undefined })).toBe(503);
    expect(delivered).toBe(0);
  });

  test("one id is delivered once, however often and however quickly it is sent", async () => {
    let delivered = 0;
    let finish = () => {};
    const d = deps(async (_t, _x, _i, hooks) => { delivered++; hooks.onState("working"); await new Promise<void>((r) => { finish = r; }); });
    const id = uuid();
    const both = await Promise.all([sendToTopic({ key: KEY, id, text: "hi" }, d), sendToTopic({ key: KEY, id, text: "hi" }, d)]);
    expect(both.map((r) => r.status)).toEqual([202, 202]);
    expect(both.map((r) => (r.body as any).duplicate)).toEqual([undefined, true]);
    finish();
    await Bun.sleep(0);
    const later = await sendToTopic({ key: KEY, id, text: "hi" }, d);
    expect(later.status).toBe(200);
    expect(delivered).toBe(1);
    expect((await sendToTopic({ key: KEY, id, text: "something else" }, d)).status).toBe(409);
  });

  test("busy, failed and crashed deliveries say so and stay listed; slow ones answer 'sending'", async () => {
    const run = (deliver: DeliverMessage, settle?: number) => sendToTopic({ key: KEY, id: uuid(), text: "hi" }, deps(deliver), settle);
    const busy = await run(async (_t, _x, _i, h) => h.onState("busy", "later"));
    expect([busy.status, busy.body.error]).toEqual([409, "later"]);
    const failed = await run(async (_t, _x, _i, h) => h.onState("failed", "no"));
    expect([failed.status, failed.body.error]).toEqual([502, "no"]);
    const crashed = await run(async () => { throw new Error("secret detail"); });
    expect(crashed.status).toBe(502);
    expect(JSON.stringify(crashed.body)).not.toContain("secret detail");
    const slow = await run(() => new Promise(() => {}), 5);
    expect((slow.body as any).send.state).toBe("sending");
    expect(listTopicSends(KEY).map((s) => s.state)).toEqual(["busy", "failed", "failed", "sending"]);
    expect(listTopicSends("tg:other")).toEqual([]);
    // Finished ones stop being listed after a while, an open one does not.
    expect(listTopicSends(KEY, Date.now() + 11 * 60_000).map((s) => s.state)).toEqual(["sending"]);
  });
});

test("the web id is taken out of the shown text; typed by a user it is just text", () => {
  const id = uuid();
  const own = cleanUserPrompt(`[Telegram from olive]\n[web:${id}]\nMessage: hi`);
  expect(own).toMatchObject({ webId: id, text: "hi" });
  const typed = cleanUserPrompt(`[Telegram from olive]\nMessage: [web:${id}] hi`);
  expect(typed.webId).toBeUndefined();
  expect(typed.text).toBe(`[web:${id}] hi`);
});

describe("web server + Telegram handler (fake Telegram, fake claude)", () => {
  let chat: WebChat;
  beforeEach(async () => {
    chat = await startWebChat({ topics: [{ thread: 7 }, { thread: 8 }], polling: true });
    await until("polling", async () => (await chat.calls("getMe")).length);
  });
  afterEach(async () => { await chat.stop(); });

  const messages = async (thread = 7) => (await chat.get(`/api/topics/messages?key=${encodeURIComponent(topicKey(thread))}`)).body;
  const state = async (id: string) => (await messages()).sends.find((s: any) => s.id === id);
  const reached = (id: string, want: string) => until(want, async () => { const s = await state(id); return s?.state === want && s; });
  const posts = async () => postsOf(chat);
  const incoming = (text: string, over: object = {}) =>
    chat.control("incoming", { text, chat: { id: CHAT_ID, type: "supergroup" }, message_thread_id: 7, from: { id: OWNER_ID, first_name: "Olive", username: "olive" }, ...over });

  test("a full round: posted in the topic as from the web, same session, reply in both places, nothing twice", async () => {
    expect((await messages()).canSend).toBe(true);
    const id = uuid();
    const sent = await chat.send({ key: KEY, id, text: "what is <b>new</b> *here*?" });
    expect(sent.status).toBe(202);
    expect(sent.body.send.state).toBe("working");
    await reached(id, "done");
    const [mirror, ...rest] = await posts();
    expect(mirror).toEqual({ chat_id: CHAT_ID, message_thread_id: 7, text: "🖥 olive · from the web\nwhat is <b>new</b> *here*?" });
    expect(rest.filter((p) => p.text.includes("echo: ")).length).toBeLessThanOrEqual(1);
    const everything = (await chat.calls()).filter((c) => /sendMessage|sendRichMessage|editMessageText/.test(c.method)).map((c) => ({ ...c.body, text: c.body.text ?? c.body.rich_message.markdown }));
    expect(everything.some((p) => p.text.includes("echo: ") && p.chat_id === CHAT_ID)).toBe(true);
    // Same session as before, and one run only: the bot's own post did not come back as a message.
    expect(chat.prompts().length).toBe(1);
    expect(chat.transcript(7)).toContain(chat.prompts()[0].session);

    const page = await messages();
    const shown = page.messages.map((m: any) => [m.role, m.text]);
    expect(shown[0]).toEqual(["user", "hello"]);
    expect(shown[2]).toEqual(["user", "what is <b>new</b> *here*?"]);
    expect(page.messages[2]).toMatchObject({ webId: id, sender: "olive" });
    expect(page.messages[3]).toMatchObject({ role: "activity", activity: { steps: 2, thought: true, notes: 1 } });
    expect(page.messages[4].role).toBe("bot");
    expect(page.messages.length).toBe(5);
    expect(JSON.stringify(page.messages)).not.toContain("from the web");

    const detail = (await chat.get(`/api/topics/activity?key=${encodeURIComponent(KEY)}&session=${page.session}&from=${page.messages[3].activity.from}&to=${page.messages[3].activity.to}`)).body;
    expect(detail.events.map((e: any) => e.kind).slice(0, 4)).toEqual(["thinking", "message", "tool_use", "tool_result"]);
    expect(existsBlocked(chat)).toBe(false);
  });

  test("busy without queueing: refused, nothing posted; with /queueon it waits its turn", async () => {
    const first = uuid();
    await chat.send({ key: KEY, id: first, text: "please wait" });
    const before = (await posts()).length;
    const refused = await chat.send({ key: KEY, id: uuid(), text: "me too" });
    expect([refused.status, refused.body.send.state]).toEqual([409, "busy"]);
    expect((await posts()).length).toBe(before);

    // Another topic is not affected.
    const other = await chat.send({ key: topicKey(8), id: uuid(), text: "elsewhere" });
    expect(other.body.send.state).toBe("working");

    const on = uuid();
    await chat.send({ key: KEY, id: on, text: "/queueon" });
    const done = await reached(on, "done");
    expect(done.notices.length).toBe(1);
    const second = uuid();
    const third = uuid();
    // One after the other: concurrent requests have no defined order, and the order is asserted below.
    const queued = [await chat.send({ key: KEY, id: second, text: "second" }), await chat.send({ key: KEY, id: third, text: "third" })];
    expect(queued.map((q) => q.body.send.state)).toEqual(["queued", "queued"]);
    chat.release();
    await reached(third, "done");
    // "elsewhere" runs at the same time as "please wait", so either may be logged first.
    const session = chat.prompts().find((p) => p.prompt.includes("please wait"))!.session;
    const mine = chat.prompts().filter((p) => p.session === session).map((p) => /wait|second|third/.exec(p.prompt.split("Message:")[1])?.[0]);
    expect(mine).toEqual(["wait", "second", "third"]);
    expect((await posts()).map((p) => p.text).filter((t) => /second|third$/.test(t) && t.startsWith("🖥")).map((t) => t.split("\n")[1])).toEqual(["second", "third"]);
  }, 20_000);

  test("settings made in Telegram hold on the web and the other way round", async () => {
    await incoming("/modelopus");
    await until("model notice", async () => (await posts()).length);
    const id = uuid();
    await chat.send({ key: KEY, id, text: "hi" });
    await reached(id, "done");
    expect(chat.prompts()[0].model).toBe("opus");
    // A message in Telegram while a web message is worked on is refused as busy, as always.
    chat.hold();
    await chat.send({ key: KEY, id: uuid(), text: "wait please" });
    await incoming("and me?");
    await until("busy notice", async () => (await posts()).some((p) => p.text.includes("busy in this topic")));
  });

  test("commands answer on the page and in Telegram and do not start the agent", async () => {
    const id = uuid();
    const res = await chat.send({ key: KEY, id, text: "/status" });
    expect(res.status).toBeLessThan(300);
    const done = await reached(id, "done");
    expect(done.notices.join()).toContain("Session Status");
    expect(chat.prompts()).toEqual([]);
    expect((await posts()).map((p) => p.text.split("\n")[0])).toEqual(["🖥 olive · from the web", expect.stringContaining("Session Status")]);
    // After /reset the topic is still there and can be written to.
    const reset = uuid();
    await chat.send({ key: KEY, id: reset, text: "/reset" });
    await reached(reset, "done");
    const next = uuid();
    expect((await chat.send({ key: KEY, id: next, text: "fresh" })).status).toBe(202);
    await reached(next, "done");
    expect((await messages()).messages.map((m: any) => m.role)).toEqual(["user", "activity", "bot"]);
  });

  test("Telegram refuses the copy: failed, and the agent is not started", async () => {
    await chat.control("refuse", "sendMessage");
    const res = await chat.send({ key: KEY, id: uuid(), text: "hi" });
    expect([res.status, res.body.send.state]).toEqual([502, "failed"]);
    expect(res.body.send.accepted).toBeUndefined();
    expect(chat.prompts()).toEqual([]);
    await chat.control("refuse", "");
    expect((await chat.send({ key: KEY, id: uuid(), text: "hi" })).status).toBe(202); // the topic is not left claimed
  });

  test("a run that fails is reported on the page and in Telegram", async () => {
    const id = uuid();
    await chat.send({ key: KEY, id, text: "boom" });
    const failed = await reached(id, "failed");
    expect(failed.error).toContain("fake failure");
    expect(failed.accepted).toBe(true); // it is in the Telegram topic, unlike a refused message
    await until("error in Telegram", async () => (await posts()).some((p) => p.text.includes("fake failure")));
  });

  test("a long message is posted in parts and reaches the agent whole", async () => {
    const text = Array.from({ length: 700 }, (_, i) => "row " + i).join("\n");
    const id = uuid();
    await chat.send({ key: KEY, id, text });
    await reached(id, "done");
    const parts = (await posts()).map((p) => p.text).filter((t) => t.startsWith("🖥"));
    expect(parts.length).toBe(2);
    expect(parts[1]).toStartWith("🖥 olive · from the web (2/2)\n");
    for (const p of parts) expect(p.length).toBeLessThanOrEqual(4096);
    expect(parts.map((p) => p.slice(p.indexOf("\n") + 1)).join("\n")).toBe(text);
    expect(chat.prompts().length).toBe(1);
    expect(chat.prompts()[0].prompt).toContain("row 699");
  });

  test("a double click: two requests with one id post and run once", async () => {
    const id = uuid();
    await chat.control("delay", "150");
    const both = await Promise.all([chat.send({ key: KEY, id, text: "once" }), chat.send({ key: KEY, id, text: "once" })]);
    expect(both.map((r) => r.status)).toEqual([202, 202]);
    await reached(id, "done");
    expect((await posts()).filter((p) => p.text.startsWith("🖥")).length).toBe(1);
    expect(chat.prompts().length).toBe(1);
  });

  test("who may send: header token only, no cross-site page, JSON only, known Telegram topics only", async () => {
    const body = () => ({ key: KEY, id: uuid(), text: "hi" });
    const json = { "Content-Type": "application/json" };
    const auth = { ...json, Authorization: "Bearer " + WEB_TOKEN };
    expect((await chat.send(body(), json)).status).toBe(401);
    expect((await chat.send(body(), { ...json, Authorization: "Bearer nope" })).status).toBe(401);
    const viaUrl = await fetch(`${chat.base}/api/topics/send?token=${WEB_TOKEN}`, { method: "POST", headers: json, body: JSON.stringify(body()) });
    expect(viaUrl.status).toBe(401);
    expect((await chat.send(body(), { ...auth, "Sec-Fetch-Site": "cross-site" })).status).toBe(403);
    expect((await chat.send(body(), { ...auth, "Sec-Fetch-Site": "same-site" })).status).toBe(403);
    expect((await chat.send(body(), { ...auth, Origin: "https://evil.example" })).status).toBe(403);
    expect((await chat.send(body(), { ...auth, "Content-Type": "text/plain" })).status).toBe(415);
    expect((await chat.send("{", auth)).status).toBe(400);
    expect((await chat.send("x".repeat(200_000), auth)).status).toBe(413);
    const get = await fetch(`${chat.base}/api/topics/send`, { headers: { Authorization: "Bearer " + WEB_TOKEN } });
    expect(get.status).toBeGreaterThanOrEqual(400);
    for (const key of [topicKey(999), "tg:-100999:7", "web", "discord:1", "__proto__", "../x", "", null, { a: 1 }]) {
      expect([key, (await chat.send({ ...body(), key })).status]).toEqual([key, 404]);
    }
    expect(await posts()).toEqual([]);
    expect(chat.prompts()).toEqual([]);
  });

  test("following a topic only returns what was appended; the list counts what is new", async () => {
    const page = await messages();
    const follow = async (cursor: unknown) =>
      (await chat.get(`/api/topics/messages?key=${encodeURIComponent(KEY)}&session=${page.session}&after=${encodeURIComponent(JSON.stringify(cursor))}`)).body;
    const none = await follow(page.cursor);
    expect(none.events).toEqual([]);
    const now = Date.now();
    const half = line("assistant", [{ type: "text", text: "arrived" }], now + 1);
    arrive(chat, 7, line("user", "[Telegram from olive]\nMessage: new one", now) + half.slice(0, 40));
    const one = await follow(none.cursor);
    expect(one.events.map((e: any) => e.message?.text)).toEqual(["new one"]); // a half-written line waits
    arrive(chat, 7, half.slice(40));
    const two = await follow(one.cursor);
    expect(two.events.map((e: any) => e.message?.text)).toEqual(["arrived"]);
    expect((await follow(two.cursor)).events).toEqual([]);
    const row = (await chat.get("/api/topics")).body.topics.find((t: any) => t.key === KEY);
    expect(row.recent.slice(-2)).toEqual([now, now + 1]);
    expect(row.preview.text).toBe("arrived");
    // A cursor of another session, or nonsense, never reads from the wrong place.
    const other = (await chat.get(`/api/topics/messages?key=${encodeURIComponent(topicKey(8))}&session=${page.session}&after=${encodeURIComponent(JSON.stringify(two.cursor))}`)).body;
    expect(other.reset).toBe(true);
    for (const after of ["{", "[]", '{"m":-1}', '{"m":"x"}', '{"m":1e99}']) {
      const res = await chat.get(`/api/topics/messages?key=${encodeURIComponent(KEY)}&session=${page.session}&after=${encodeURIComponent(after)}`);
      expect([after, res.status]).toEqual([after, 400]);
    }
  });
});

test("without Telegram the page still works, read-only", async () => {
  const chat = await startWebChat({ topics: [{ thread: 7 }], settings: { telegram: {} } });
  try {
    const page = await chat.get(`/api/topics/messages?key=${encodeURIComponent(KEY)}`);
    expect(page.status).toBe(200);
    expect(page.body.canSend).toBe(false);
    expect((await chat.send({ key: KEY, id: uuid(), text: "hi" })).status).toBe(503);
  } finally {
    await chat.stop();
  }
});

function existsBlocked(chat: WebChat): boolean {
  return chat.log().includes("blocked by the test");
}
