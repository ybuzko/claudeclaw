import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { INTERRUPTED_LINE } from "../src/interrupted";
import { CHAT_ID, OWNER_ID, postsOf, startWebChat, topicKey, until, WEB_TOKEN, type WebChat } from "./helpers/webChat";

/** Stop and cancel from the web page: real server, queue and Telegram handler; fake Telegram and claude. */

const KEY = topicKey(7);
const OTHER = topicKey(8);
const GUEST = { id: 888, first_name: "Gus", username: "gus" };
const OWNER = { id: OWNER_ID, first_name: "Olive", username: "olive" };
const uuid = () => crypto.randomUUID();

let chat: WebChat;
const boot = (settings: object = {}) => startWebChat({
  topics: [{ thread: 7 }, { thread: 8 }], polling: true,
  settings: { telegram: { token: "1:fake", allowedUserIds: [OWNER_ID], listenChats: [CHAT_ID], chatAllowedUserIds: { [CHAT_ID]: [GUEST.id] } }, ...settings },
});
const view = async (key = KEY) => (await chat.get(`/api/topics/messages?key=${encodeURIComponent(key)}`)).body;
const incoming = (body: object, from = OWNER, thread = 7) =>
  chat.control("incoming", { chat: { id: CHAT_ID, type: "supergroup" }, from, message_thread_id: thread, ...body });
const stop = async (run: string, key = KEY, id = uuid()) => (await chat.post("/api/topics/stop", { key, id, run })).body;
const cancel = async (entry: string, key = KEY, id = uuid()) => (await chat.post("/api/topics/cancel", { key, id, entry })).body;
const sendWeb = async (text: string, key = KEY) => { const id = uuid(); await chat.send({ key, id, text }); return id; };
const stateOf = async (id: string, key = KEY) => (await view(key)).sends.find((s: any) => s.id === id)?.state;
const waitingFor = (n: number, key = KEY) => until(`${n} waiting`, async () => { const w = (await view(key)).waiting; return w.length === n && w; });
/** Starts a turn that hangs in its first tool call, and resolves with its run ref. */
async function busyTurn(text = "please wait", key = KEY): Promise<string> {
  const before = chat.prompts().length;
  await sendWeb(text, key);
  await until("the turn to start", async () => chat.prompts().length > before);
  await until("the tool call", async () => readFileSync(chat.transcript(key === KEY ? 7 : 8), "utf8").includes("tool_use"));
  return (await until("the run", async () => (await view(key)).runs[0])).ref;
}
const ended = (ref: string, key = KEY) => until("the run to end", async () => !(await view(key)).runs.some((r: any) => r.ref === ref));
const bodies = () => chat.prompts().map((p) => p.prompt);
const activeRuns = () => readFileSync(join(chat.dir, "project", ".claude", "claudeclaw", "active-runs"), "utf8");
const queueOn = async (key = KEY) => { const id = await sendWeb("/queueon", key); await until("queue on", async () => (await stateOf(id, key)) === "done"); };

describe("stop and cancel", () => {
  beforeEach(async () => { chat = await boot(); });
  afterEach(async () => { await chat.stop(); });

  test("Stop with a mixed queue: people's messages are cancelled, automatic ones run, another topic goes on", async () => {
    await queueOn();
    await queueOn(OTHER);
    const run = await busyTurn();
    const otherRun = await busyTurn("wait over there", OTHER);
    const otherQueued = await sendWeb("other queued", OTHER);

    const web = await sendWeb("from the web\nsecond line");
    await waitingFor(1);
    await incoming({ message_id: 501, text: "from the phone" });
    await waitingFor(2);
    void chat.post("/api/inject", { message: "longjob wake: job x finished", thread: KEY, forward: false });
    await waitingFor(3);
    for (const id of [510, 511]) await incoming({ message_id: id, media_group_id: "g", photo: [{ file_id: "f" + id, width: 9, height: 9 }], ...(id === 510 ? { caption: "two pictures" } : {}) });
    await waitingFor(4);
    await incoming({ message_id: 520, text: "from gus" }, GUEST);
    await until("the album is accepted", async () => (await chat.calls("setMessageReaction")).some((c) => c.body.message_id === 511));
    await until("the queue", async () => (await view()).waiting.map((w: any) => w.text).join("|") === "from the web\nsecond line|from the phone|longjob wake: job x finished|from gus|two pictures");

    const shown = (await view()).waiting;
    expect(shown.map((w: any) => [w.automatic, w.sender ?? w.label, w.attachments])).toEqual([
      [false, "olive", []], [false, "olive", []], [true, "Longjob wake", []], [false, "gus", []], [false, "olive", ["2 images"]],
    ]);
    expect(shown[0].webId).toBe(web);
    expect((await view()).runs[0].canStop).toBe(true);

    const requestId = uuid();
    const answer = await stop(run, KEY, requestId);
    expect(answer).toEqual({ ok: true, result: "stopping", cancelled: 4, texts: ["from the web\nsecond line", "from the phone", "two pictures"] });
    // The same request again (its answer got lost) returns the texts again; a second press does nothing.
    expect(await stop(run, KEY, requestId)).toEqual(answer);
    expect(await stop(run)).toEqual({ ok: true, result: "already", cancelled: 0, texts: [] });
    expect((await view()).waiting.map((w: any) => w.label)).toEqual(["Longjob wake"]);
    await ended(run);

    // The wake runs next, told about the interruption. Nothing else of the queue reached the agent.
    await until("the wake", async () => bodies().some((p) => p.includes("job x finished")));
    const wake = bodies().find((p) => p.includes("job x finished"))!;
    expect(wake.startsWith(INTERRUPTED_LINE + "\n")).toBe(true);
    for (const text of ["from the web", "from the phone", "two pictures", "from gus"]) expect(bodies().some((p) => p.includes(text))).toBe(false);
    expect(await stateOf(web)).toBe("cancelled");

    // Telegram: the web message's copy is edited, the others get a reply; silent for the owner only.
    await until("all replies", async () => (await chat.calls("sendMessage")).filter((c) => c.body.reply_parameters).length === 3);
    const replies = (await chat.calls("sendMessage")).filter((c) => c.body.reply_parameters).map((c) => c.body);
    expect(replies.map((b) => [b.reply_parameters.message_id, b.text, b.disable_notification === true, b.message_thread_id]).sort()).toEqual([
      [501, "Cancelled, not processed.", true, 7], [510, "Cancelled, not processed.", true, 7], [520, "Cancelled, not processed.", false, 7],
    ]);
    const edited = await until("the edited copy", async () => (await chat.calls("editMessageText")).find((c) => c.body.text?.includes("Cancelled")));
    expect(edited.body.text).toBe("🖥 olive · from the web\nfrom the web\nsecond line\n\nCancelled, not processed.");
    const reactions = async (id: number) => (await chat.calls("setMessageReaction")).filter((c) => c.body.message_id === id).map((c) => c.body.reaction.map((r: any) => r.emoji).join());
    for (const id of [501, 510, 511, 520, edited.body.message_id]) {
      await until(`no 👀 on ${id}`, async () => (await reactions(id)).at(-1) === "");
      expect((await reactions(id))[0]).toBe("👀");
    }

    // The other topic never noticed.
    expect((await view(OTHER)).runs.map((r: any) => r.ref)).toEqual([otherRun]);
    expect((await view(OTHER)).waiting.map((w: any) => w.text)).toEqual(["other queued"]);
    chat.release();
    await until("the other topic's queue", async () => (await stateOf(otherQueued, OTHER)) === "done");
    expect(bodies().filter((p) => p.includes(INTERRUPTED_LINE)).length).toBe(1);
    await until("no active runs", async () => activeRuns() === "0");
  }, 30_000);

  test("a stopped turn keeps its text and the session; the next prompt is told once, after a restart too", async () => {
    const id = uuid();
    await chat.send({ key: KEY, id, text: "please wait" });
    await until("the preview", async () => (await chat.calls("editMessageText")).some((c) => c.body.text?.startsWith("Let me check.")));
    const run = (await view()).runs[0].ref;
    expect((await stop(run)).result).toBe("stopping");
    await ended(run);
    expect(await stateOf(id)).toBe("stopped");
    const final = (await chat.calls("editMessageText")).at(-1)!;
    expect(final.body.rich_message.markdown).toBe("Let me check.\n\nStopped");
    expect((await postsOf(chat)).some((p) => /empty response|Error|timed out/.test(p.text))).toBe(false);
    expect((await chat.calls("setMessageReaction")).at(-1)!.body.reaction).toEqual([]);
    expect((await view()).messages.at(-1)).toMatchObject({ role: "system", text: "Stopped" });

    await chat.restart();
    chat.release();
    const [next, after] = [await sendWeb("go on"), uuid()];
    await until("the next turn", async () => (await stateOf(next)) === "done");
    await chat.send({ key: KEY, id: after, text: "and then" });
    await until("the one after", async () => (await stateOf(after)) === "done");
    const [stopped, told, normal] = chat.prompts();
    expect([told.session, normal.session]).toEqual([stopped.session, stopped.session]);
    expect(told.prompt.startsWith(INTERRUPTED_LINE + "\n[")).toBe(true);
    expect(normal.prompt).not.toContain("interrupted");
    const shown = (await view()).messages.filter((m: any) => m.role === "user").map((m: any) => m.text);
    expect(shown.slice(-3)).toEqual(["please wait", "go on", "and then"]);
  }, 30_000);

  test("Stop for a run that has ended stops nothing and cancels nothing", async () => {
    await queueOn();
    chat.release();
    const first = await sendWeb("quick");
    await until("done", async () => (await stateOf(first)) === "done");
    chat.hold();
    const old = "run:" + uuid();
    const run = await busyTurn();
    await sendWeb("queued");
    await waitingFor(1);
    for (const [ref, key] of [[old, KEY], [run, OTHER]] as const) {
      expect(await stop(ref, key)).toEqual({ ok: true, result: "ended", cancelled: 0, texts: [] });
    }
    expect((await view()).waiting.length).toBe(1);
    chat.release();
    await until("both ran", async () => bodies().filter((p) => /queued|please wait/.test(p)).length === 2);
    await ended(run);
    expect((await stop(run)).result).toBe("ended");
    expect(bodies().some((p) => p.includes(INTERRUPTED_LINE))).toBe(false);
  }, 20_000);

  test("cancelling one message: its text comes back, the rest keeps its order; too late means it has started", async () => {
    await queueOn();
    await busyTurn();
    await sendWeb("one");
    await waitingFor(1);
    await incoming({ message_id: 601, text: "two" }, GUEST);
    await waitingFor(2);
    await sendWeb("three");
    const [one, two, three] = await waitingFor(3);
    expect(await cancel(one.id)).toEqual({ ok: true, result: "cancelled", texts: ["one"] });
    expect(await cancel(one.id)).toEqual({ ok: true, result: "gone", texts: [] });
    expect((await cancel(three.id, OTHER)).result).toBe("gone"); // not in that topic
    expect(await cancel(two.id)).toEqual({ ok: true, result: "cancelled", texts: [] }); // not the owner's words
    chat.release();
    await until("three ran", async () => bodies().some((p) => p.includes("three")));
    expect(bodies().some((p) => /\b(one|two)\b/.test(p.split("Message:")[1]))).toBe(false);

    chat.hold();
    await until("idle", async () => !(await view()).runs.length);
    await busyTurn("wait again");
    await sendWeb("wait here");
    const [late] = await waitingFor(1);
    chat.release();
    await until("it starts", async () => !(await view()).waiting.length);
    const answer = await cancel(late.id);
    expect(["started", "gone"]).toContain(answer.result);
    if (answer.result === "started") expect(answer.run).toMatch(/^run:/);
    expect(answer.texts).toEqual([]);
  }, 30_000);

  test("a message that is not queued yet can be cancelled: being posted, an album being collected, a voice message", async () => {
    await chat.control("delay", "700");
    const web = uuid();
    const sending = chat.send({ key: KEY, id: web, text: "slow post" });
    const [entry] = await waitingFor(1);
    expect((await cancel(entry.id)).texts).toEqual(["slow post"]);
    expect((await sending).body.send.state).toBe("cancelled");
    await chat.control("delay", "0");
    await until("the copy is marked", async () => (await chat.calls("editMessageText")).some((c) => c.body.text.endsWith("slow post\n\nCancelled, not processed.")));

    await incoming({ message_id: 701, media_group_id: "h", photo: [{ file_id: "p", width: 9, height: 9 }], caption: "look" });
    const [album] = await waitingFor(1);
    expect(await cancel(album.id)).toMatchObject({ result: "cancelled", texts: ["look"] });
    await until("the reply", async () => (await chat.calls("sendMessage")).some((c) => c.body.reply_parameters?.message_id === 701));

    // The caption may sit on a later photo of the album.
    for (const id of [705, 706]) await incoming({ message_id: id, media_group_id: "late", photo: [{ file_id: "p" + id, width: 9, height: 9 }], ...(id === 706 ? { caption: "late caption" } : {}) });
    const late = await until("the caption", async () => (await view()).waiting.find((w: any) => w.text === "late caption"));
    expect(await cancel(late.id)).toMatchObject({ result: "cancelled", texts: ["late caption"] });

    await queueOn();
    await busyTurn();
    await incoming({ message_id: 702, voice: { file_id: "v" } });
    const [voice] = await waitingFor(1);
    expect([voice.text, voice.attachments]).toEqual(["", ["voice message"]]);
    expect(await cancel(voice.id)).toEqual({ ok: true, result: "cancelled", texts: [] });
    expect(bodies().length).toBe(1);
  }, 30_000);

  test("without any text the preview says Stopped; an automatic turn reports it too", async () => {
    const reply = chat.post("/api/inject", { message: "hush and wait", thread: KEY });
    const run = (await until("the run", async () => (await view()).runs[0])).ref;
    await until("the tool call", async () => readFileSync(chat.transcript(7), "utf8").includes("tool_use"));
    await stop(run);
    expect((await reply).body).toMatchObject({ exitCode: 130, result: "", stopped: true });

    const quiet = await busyTurn("hush, wait");
    await stop(quiet);
    await ended(quiet);
    expect((await postsOf(chat)).at(-1)!.text).toBe("Stopped.");
  }, 20_000);

  test("the global session: a web chat turn is stopped, a waiting chat message and a button press are cancelled", async () => {
    await incoming({ message_id: 801, text: "say:" + encodeURIComponent("Pick [buttons:Yes]") });
    const data = await until("the button", async () => (await chat.calls()).find((c) => c.body?.reply_markup?.inline_keyboard)?.body.reply_markup.inline_keyboard[0][0].callback_data);
    const say = async (message: string) => (await fetch(`${chat.base}/api/chat`, {
      method: "POST", headers: { "Content-Type": "application/json", Authorization: "Bearer " + WEB_TOKEN }, body: JSON.stringify({ message }),
    })).text();
    const first = say("please wait");
    await until("the turn", async () => bodies().some((p) => p.includes("please wait")));
    const second = say("typed in the web chat");
    const run = (await until("the run", async () => (await view("web")).runs?.[0])).ref;
    await waitingFor(1, "web");
    await chat.control("incoming", { callback_query: { id: "q1", from: OWNER, data, message: { message_id: 802, message_thread_id: 7, chat: { id: CHAT_ID, type: "supergroup" }, text: "Pick" } } });
    expect((await waitingFor(2, "web")).map((w: any) => w.text)).toEqual(["typed in the web chat", "Button: Yes"]);

    // The button's label is nobody's typing, so only the chat message comes back.
    expect(await stop(run, "web")).toEqual({ ok: true, result: "stopping", cancelled: 2, texts: ["typed in the web chat"] });
    expect(await first).toContain("Stopped");
    expect(await second).toContain("Cancelled, not processed.");
    await until("the reply", async () => (await chat.calls("sendMessage")).some((c) => c.body.reply_parameters?.message_id === 802));
    expect(bodies().some((p) => /typed in the web chat|Button pressed/.test(p))).toBe(false);
  }, 20_000);

  test("only the page's own request may stop or cancel", async () => {
    for (const path of ["/api/topics/stop", "/api/topics/cancel"]) {
      const body = JSON.stringify({ key: KEY, id: uuid(), run: "run:" + uuid(), entry: uuid() });
      const json = { "Content-Type": "application/json" };
      const auth = { ...json, Authorization: "Bearer " + WEB_TOKEN };
      const status = async (headers: Record<string, string>, query = "", b = body) =>
        (await fetch(chat.base + path + query, { method: "POST", headers, body: b })).status;
      expect(await status(json)).toBe(401);
      expect(await status(json, "?token=" + WEB_TOKEN)).toBe(401);
      expect(await status({ ...auth, "Sec-Fetch-Site": "cross-site" })).toBe(403);
      expect(await status({ ...auth, "Content-Type": "text/plain" })).toBe(415);
      expect(await status(auth, "", "{")).toBe(400);
      expect(await status(auth, "", JSON.stringify({ key: "../x", id: uuid() }))).toBe(400);
      expect(await status(auth)).toBe(200);
    }
  });
});

test("a stopped turn is not retried: not with the fallback model, not with a fresh session", async () => {
  chat = await boot({ fallback: { model: "haiku", api: "" } });
  try {
    // The limit last: afterwards the bot refuses messages.
    for (const how of ["stale", "limit"]) {
      const before = chat.prompts().length;
      const run = await busyTurn(`wait int:${how}`);
      await stop(run);
      await ended(run);
      expect(chat.prompts().length).toBe(before + 1);
    }
    expect((await postsOf(chat)).some((p) => /hit your limit|No conversation/.test(p.text))).toBe(false);
  } finally {
    await chat.stop();
  }
}, 20_000);
