/** How finished replies and the streaming preview reach Telegram. The Bot API is a stub in this process. */
import { afterAll, beforeAll, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { makeStreamCallback, postReply, sendMessage, sendMessageWithButtons } from "../src/commands/telegram";

const CHAT = -100500;
type Answer = { status?: number; description?: string; retry_after?: number } | "network" | undefined;
const calls: { method: string; body: any }[] = [];
let answer: (method: string, body: any, n: number) => Answer | Promise<Answer> = () => undefined;

const realFetch = globalThis.fetch;
const warn = spyOn(console, "warn");
beforeAll(() => {
  globalThis.fetch = (async (input: any, init: any) => {
    const url = new URL(String(input));
    if (url.hostname !== "api.telegram.org") throw new Error("blocked by the test");
    const method = url.pathname.split("/").pop()!;
    const body = JSON.parse(init.body);
    calls.push({ method, body });
    const n = calls.length;
    const a = await answer(method, body, n);
    if (a === "network") throw new Error("socket closed");
    if (a) {
      const status = a.status ?? 400;
      return Response.json({ ok: false, error_code: status, description: a.description, parameters: { retry_after: a.retry_after } }, { status });
    }
    return Response.json({ ok: true, result: { message_id: 900 + n } });
  }) as unknown as typeof fetch;
});
afterAll(() => { globalThis.fetch = realFetch; warn.mockRestore(); });
beforeEach(() => { calls.length = 0; answer = () => undefined; warn.mockReset(); warn.mockImplementation(() => {}); });

const methods = () => calls.map((c) => c.method);
const REFUSED = { description: "Bad Request: RICH_MESSAGE_PHOTO_URL_INVALID" };
const refuseRich = (_m: string, body: any): Answer => (body.rich_message ? REFUSED : undefined);
const target = (more = {}) => ({ token: "T", chatId: CHAT, threadId: 7, ...more });

describe("finished replies", () => {
  test("go out as rich Markdown in the topic", async () => {
    await sendMessage("T", CHAT, "[react:👍]**hi** `x`\n| a |\n|---|\n| 1 |", 7);
    expect(calls).toEqual([{ method: "sendRichMessage", body: {
      chat_id: CHAT, message_thread_id: 7, rich_message: { markdown: "<b>hi</b> `x`\n\n| a |\n| --- |\n| 1 |" },
    } }]);
  });

  test("dashes arrive as written, also in code", async () => {
    await sendMessage("T", CHAT, "a — b `c–d`");
    expect(calls[0].body.rich_message.markdown).toBe("a — b `c–d`");
  });

  test("nothing to say, nothing sent", async () => {
    await sendMessage("T", CHAT, " [react:👍] \n");
    expect(calls).toEqual([]);
  });

  test("replace the preview in place; what does not fit follows as new messages", async () => {
    await postReply(target({ editMessageId: 5 }), "**done**");
    expect(calls).toEqual([{ method: "editMessageText", body: { chat_id: CHAT, message_id: 5, rich_message: { markdown: "<b>done</b>" } } }]);
    calls.length = 0;
    await postReply(target({ editMessageId: 5 }), "a".repeat(40_000));
    expect(methods()).toEqual(["editMessageText", "sendRichMessage"]);
    expect(calls.map((c) => c.body.rich_message.markdown).join("")).toBe("a".repeat(40_000));
  });

  test("an unchanged preview is done; a deleted one is replaced by a new message", async () => {
    answer = () => ({ description: "Bad Request: message is not modified: ..." });
    await postReply(target({ editMessageId: 5 }), "x");
    expect(methods()).toEqual(["editMessageText"]);
    calls.length = 0;
    answer = (m) => (m === "editMessageText" ? { description: "Bad Request: message to edit not found" } : undefined);
    await postReply(target({ editMessageId: 5 }), "x");
    expect(methods()).toEqual(["editMessageText", "sendRichMessage"]);
  });

  test("buttons are on the last message only", async () => {
    await sendMessageWithButtons("T", CHAT, "a".repeat(40_000), [["Yes", "No"]], 7);
    expect(calls.map((c) => c.body.reply_markup?.inline_keyboard?.[0].map((b: any) => b.text))).toEqual([undefined, ["Yes", "No"]]);
    calls.length = 0;
    answer = refuseRich;
    await sendMessageWithButtons("T", CHAT, "x".repeat(6000), [["Yes"]], 7);
    expect(methods()).toEqual(["sendRichMessage", "sendMessage", "sendMessage"]);
    expect(calls.map((c) => c.body.reply_markup !== undefined)).toEqual([true, false, true]);
  });
});

describe("when Telegram refuses the format", () => {
  test("the reply goes out as HTML and the refusal is logged without the text", async () => {
    answer = refuseRich;
    await sendMessage("T", CHAT, "**secret** `a<b $& $1`", 7);
    expect(methods()).toEqual(["sendRichMessage", "sendMessage"]);
    expect(calls[1].body).toEqual({ chat_id: CHAT, message_thread_id: 7, parse_mode: "HTML", text: "<b>secret</b> <code>a&lt;b $&amp; $1</code>" });
    expect(warn.mock.calls.length).toBe(1);
    const line = String(warn.mock.calls[0][0]);
    for (const part of ["sendRichMessage", `${CHAT}/7`, "RICH_MESSAGE_PHOTO_URL_INVALID"]) expect(line).toContain(part);
    expect(line).not.toContain("secret");
  });

  test("the preview is still edited in place", async () => {
    answer = refuseRich;
    await postReply(target({ editMessageId: 5 }), "**x**");
    expect(methods()).toEqual(["editMessageText", "editMessageText"]);
    expect(calls[1].body).toEqual({ chat_id: CHAT, message_id: 5, text: "<b>x</b>", parse_mode: "HTML" });
  });

  test("long HTML is split without cutting tags", async () => {
    answer = refuseRich;
    await sendMessage("T", CHAT, "**" + "bold words ".repeat(900).trim() + "**");
    const html = calls.slice(1).map((c) => c.body.text);
    expect(html.length).toBeGreaterThan(2);
    for (const h of html) {
      expect(h).toMatch(/^<b>[^<]+<\/b>$/);
      expect(h.length).toBeLessThanOrEqual(4096);
    }
    expect(html.join("").replace(/<\/?b>/g, "")).toBe("bold words ".repeat(900).trim());
  });

  test("HTML refused too: plain text, logged as well", async () => {
    answer = (_m, b) => (b.rich_message ? REFUSED : b.parse_mode ? { description: "Bad Request: can't parse entities" } : undefined);
    await sendMessage("T", CHAT, "**x** & y");
    expect(calls[2].body).toEqual({ chat_id: CHAT, text: "x & y" });
    expect(warn.mock.calls.map((c) => /as (HTML|plain text)$/.exec(String(c[0]))?.[1])).toEqual(["HTML", "plain text"]);
  });
});

describe("when Telegram is not taking messages", () => {
  test("flood control: the same call once more after the wait, no other format", async () => {
    answer = (_m, _b, n) => (n === 1 ? { status: 429, description: "Too Many Requests", retry_after: 0.05 } : undefined);
    const start = Date.now();
    await sendMessage("T", CHAT - 1, "**x**");
    expect(methods()).toEqual(["sendRichMessage", "sendRichMessage"]);
    expect(calls[1]).toEqual(calls[0]);
    expect(Date.now() - start).toBeGreaterThanOrEqual(45);
    calls.length = 0;
    answer = () => ({ status: 429, description: "Too Many Requests", retry_after: 0 });
    await expect(sendMessage("T", CHAT - 1, "a".repeat(70_000))).rejects.toThrow("429");
    expect(calls.length).toBe(2);
  });

  test("a send that got lost is not repeated, an edit is", async () => {
    answer = () => "network";
    await expect(sendMessage("T", CHAT, "a".repeat(70_000))).rejects.toThrow("socket closed");
    expect(calls.length).toBe(1);
    calls.length = 0;
    answer = (_m, _b, n) => (n === 1 ? "network" : undefined);
    await postReply(target({ editMessageId: 5 }), "x");
    expect(methods()).toEqual(["editMessageText", "editMessageText"]);
  });

  test("no rights to post is not a format problem", async () => {
    answer = () => ({ description: "Bad Request: not enough rights to send text messages to the chat" });
    await expect(sendMessage("T", CHAT, "x")).rejects.toThrow("not enough rights");
    expect(calls.length).toBe(1);
  });
});

describe("streaming preview", () => {
  test("waitForStreamMsg waits for every edit on its way, and none follows", async () => {
    const release: (() => void)[] = [];
    answer = (m) => (m === "editMessageText" ? new Promise<Answer>((done) => release.push(() => done(undefined))) : undefined);
    const stream = makeStreamCallback("T", CHAT - 2, 7, { intervalMs: 5 });
    stream.onChunk("one ");
    await Bun.sleep(15);
    stream.onChunk("two ");
    await Bun.sleep(15);
    expect(release.length).toBe(2);
    stream.onChunk("three "); // its edit is due in 5 ms
    let settled: number | null | undefined;
    const waiting = stream.waitForStreamMsg().then((id) => { settled = id; });
    release[0]();
    await Bun.sleep(20);
    expect(settled).toBeUndefined();
    release[1]();
    await waiting;
    expect(settled).toBe(901);
    stream.onChunk("late");
    stream.onToolEvent("late");
    await Bun.sleep(20);
    expect(methods().filter((m) => m !== "sendChatAction")).toEqual(["sendMessage", "editMessageText", "editMessageText"]);
  });

  test("finished while the placeholder is being posted: its id is returned, no edit follows", async () => {
    let post = () => {};
    answer = (m) => (m === "sendMessage" ? new Promise<Answer>((done) => { post = () => done(undefined); }) : undefined);
    const stream = makeStreamCallback("T", CHAT - 2, 7, { intervalMs: 5 });
    stream.onChunk("one");
    const waiting = stream.waitForStreamMsg();
    await Bun.sleep(5);
    post();
    expect(await waiting).toBe(901);
    await Bun.sleep(15);
    expect(methods()).not.toContain("editMessageText");
  });

  test("does not start for whitespace and reactions, whole or still arriving", async () => {
    const stream = makeStreamCallback("T", CHAT - 2, 7, { intervalMs: 1 });
    for (const c of ["\n ", "[", "rea", "ct", ":", "👌", "]", "\n", "[REACT:🔥]", " [r"]) {
      stream.onChunk(c);
      await Bun.sleep(5);
    }
    stream.onToolEvent("not shown outside verbose mode");
    await Bun.sleep(5);
    expect(calls).toEqual([]);
    expect(await stream.waitForStreamMsg()).toBeNull();
  });

  test("starts as soon as there is anything else, with the text as it came", async () => {
    for (const parts of [["[react:👌]", " ok"], ["[re", "ad me]"], ["[", "buttons: A]"], ["[react:", "]"], ["[react:a", "\nb"]]) {
      calls.length = 0;
      const stream = makeStreamCallback("T", CHAT - 2, 7, { intervalMs: 1 });
      stream.onChunk(parts[0]);
      await Bun.sleep(5);
      expect(calls).toEqual([]);
      stream.onChunk(parts[1]);
      await Bun.sleep(10);
      expect(await stream.waitForStreamMsg()).toBe(901);
      expect(calls.filter((c) => c.method !== "sendChatAction").map((c) => c.body.text)).toEqual(["⏳", parts.join("")]);
    }
  });

  test("tool lines in verbose mode start it whatever the text is", async () => {
    const stream = makeStreamCallback("T", CHAT - 2, 7, { intervalMs: 1, verbose: true });
    stream.onChunk("[react:👌]");
    await Bun.sleep(5);
    expect(calls).toEqual([]);
    stream.onToolEvent("● Bash");
    await Bun.sleep(10);
    expect(await stream.waitForStreamMsg()).toBe(901);
    expect(calls.at(-1)?.body.text).toBe("● Bash\n\n[react:👌]");
  });

  test("no output, no preview", async () => {
    expect(await makeStreamCallback("T", CHAT - 2, 7).waitForStreamMsg()).toBeNull();
    expect(calls).toEqual([]);
  });
});
