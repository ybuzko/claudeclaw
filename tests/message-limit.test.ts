import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { MAX_USER_TEXT_CHARS } from "../src/prompt-safety";
import { CHAT_ID, OWNER_ID, startWebChat, topicKey, until, type WebChat } from "./helpers/webChat";

/** A person's message: up to 20,000 characters arrive whole, anything longer is refused. */

const KEY = topicKey(7);
const LIMIT = 20_000;
const uuid = () => crypto.randomUUID();

/** Exactly `length` UTF-16 units, the given pattern repeated, without splitting a surrogate pair. */
function message(length: number, pattern = "abcdefghi "): string {
  let out = "";
  for (const ch of pattern.repeat(Math.ceil(length / pattern.length))) {
    if (out.length + ch.length > length) break;
    out += ch;
  }
  return "<" + out.slice(0, length - 2) + ">";
}

/** The body of the user-message wrapper in a prompt. */
const wrapped = (prompt: string) => /<(untrusted-user-message-\w+)>\n([\s\S]*)\n<\/\1>/.exec(prompt)?.[2];

test("the limit is 20,000 characters", () => {
  expect(MAX_USER_TEXT_CHARS).toBe(LIMIT);
});

describe("message length limit (fake Telegram, fake claude)", () => {
  let chat: WebChat;
  beforeEach(async () => {
    chat = await startWebChat({ topics: [{ thread: 7 }], polling: true });
    await until("polling", async () => (await chat.calls("getMe")).length);
  });
  afterEach(async () => { await chat.stop(); });

  const messages = async () => (await chat.get(`/api/topics/messages?key=${encodeURIComponent(KEY)}`)).body;
  const posts = async () => (await chat.calls("sendMessage")).map((c) => c.body);
  const incoming = (text: string) =>
    chat.control("incoming", { text, chat: { id: CHAT_ID, type: "supergroup" }, message_thread_id: 7, from: { id: OWNER_ID, first_name: "Olive", username: "olive" } });

  /** A long paste as a Telegram client delivers it: five messages, joined with "\n" by the bot. */
  function parts(length: number): string[] {
    const head = [0, 1, 2, 3].map((i) => message(4000, `part${i} `));
    return [...head, message(length - 4 * 4001, "tail ")];
  }

  test("Telegram: exactly 20,000 characters in split parts arrive whole", async () => {
    const sent = parts(LIMIT);
    const text = sent.join("\n");
    expect(text.length).toBe(LIMIT);
    for (const p of sent) await incoming(p);
    await until("run", async () => chat.prompts().length, 15_000);
    expect(wrapped(chat.prompts()[0].prompt)).toBe(text);
    expect(chat.prompts()[0].prompt).not.toContain("[truncated]");
    await until("reply", async () => (await messages()).messages.some((m: any) => m.role === "bot" && m.text.startsWith("echo: <tail")));
    const shown = (await messages()).messages.find((m: any) => m.role === "user" && m.text.startsWith("<part0"));
    expect(shown.text).toBe(text);
    expect(shown.truncated).toBeUndefined();
  }, 30_000);

  test("Telegram: 20,001 characters are refused with a notice, unacked, and nothing runs", async () => {
    for (const p of parts(LIMIT + 1)) await incoming(p);
    const notice = await until("notice", async () => (await posts()).find((p) => p.text.includes("limit")), 15_000);
    expect(notice).toMatchObject({ chat_id: CHAT_ID, message_thread_id: 7 });
    expect(notice.text).toBe("Your message is 20,001 characters; the limit is 20,000. It was not processed. Please send the text as a file instead.");
    await Bun.sleep(300);
    expect(chat.prompts()).toEqual([]);
    expect(await chat.calls("setMessageReaction")).toEqual([]);
    expect((await posts()).length).toBe(1);
    // The topic was not claimed: the next message runs.
    await incoming("short");
    await until("run", async () => chat.prompts().length);
    expect(wrapped(chat.prompts()[0].prompt)).toBe("short");
  }, 30_000);

  test("web: a non-ASCII message at the limit arrives whole, in the prompt, the copy, the topic and Live", async () => {
    const text = message(LIMIT, "wait Привет, 世界 🎉\n");
    expect(text.length).toBe(LIMIT);
    const id = uuid();
    // Every character escaped: the largest a JSON body for this text can be.
    const escaped = Array.from({ length: text.length }, (_, i) => "\\u" + text.charCodeAt(i).toString(16).padStart(4, "0")).join("");
    const res = await chat.send(`{"key":${JSON.stringify(KEY)},"id":"${id}","text":"${escaped}"}`);
    expect(res.status).toBe(202);
    await until("run", async () => chat.prompts().length);
    expect(wrapped(chat.prompts()[0].prompt)).toBe(text);

    const copy = (await posts()).filter((p) => p.text.startsWith("🖥"));
    expect(copy.length).toBeGreaterThan(1);
    for (const [i, p] of copy.entries()) {
      expect(p.text.length).toBeLessThanOrEqual(4096);
      expect(p.text.split("\n")[0]).toBe(`🖥 olive · from the web (${i + 1}/${copy.length})`);
      expect(p.text.isWellFormed()).toBe(true);
    }
    // A cut at a line break drops that break; nothing else is lost.
    const bare = (s: string) => s.replaceAll("\n", "");
    expect(bare(copy.map((p) => p.text.slice(p.text.indexOf("\n") + 1)).join(""))).toBe(bare(text));

    // Live view, while the turn is held by the "wait" in the message.
    const live = await until("Live view", async () => {
      for (const run of (await chat.get("/api/live")).body.runs ?? []) {
        const events = (await chat.get(`/api/live/transcript?ref=${encodeURIComponent("run:" + run.id)}`)).body.events ?? [];
        const prompt = events.find((e: any) => e.kind === "prompt" && e.text.includes("untrusted-user-message"));
        if (prompt) return prompt;
      }
    });
    expect(wrapped(live.text)).toBe(text);
    expect(live.truncated).toBeFalsy();

    chat.release();
    await until("done", async () => (await messages()).sends.find((s: any) => s.id === id)?.state === "done");
    const shown = (await messages()).messages.find((m: any) => m.webId === id);
    expect(shown.text).toBe(text);
    expect(shown.truncated).toBeUndefined();
  }, 30_000);

  test("web: 20,001 characters are refused, nothing posted and nothing run", async () => {
    const res = await chat.send({ key: KEY, id: uuid(), text: message(LIMIT + 1) });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe("message is too long (20001 characters, at most 20000). Send the text as a file in Telegram instead.");
    expect(await posts()).toEqual([]);
    expect(chat.prompts()).toEqual([]);
  });
});

test("Telegram: a voice transcript longer than 2000 characters reaches the prompt whole", async () => {
  const transcript = message(5000, "spoken words ");
  const stt = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => Response.json({ text: transcript }) });
  const chat = await startWebChat({ topics: [{ thread: 7 }], polling: true, settings: { stt: { baseUrl: `http://127.0.0.1:${stt.port}` } } });
  try {
    await chat.control("incoming", { voice: { file_id: "v1" }, chat: { id: CHAT_ID, type: "supergroup" }, message_thread_id: 7, from: { id: OWNER_ID, first_name: "Olive", username: "olive" } });
    await until("run", async () => chat.prompts().length, 15_000);
    const body = /<(untrusted-voice-transcript-\w+)>\n([\s\S]*)\n<\/\1>/.exec(chat.prompts()[0].prompt)?.[2];
    expect(body).toBe(transcript);
  } finally {
    await chat.stop();
    stt.stop(true);
  }
}, 30_000);
