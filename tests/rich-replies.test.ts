/** Rich messages through the whole handler: fake Telegram, fake claude (tests/helpers/webChat.ts). */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { CHAT_ID, OWNER_ID, postsOf, startWebChat, until, type WebChat } from "./helpers/webChat";

let chat: WebChat;
beforeAll(async () => {
  chat = await startWebChat({ topics: [{ thread: 7 }, { thread: 8 }, { thread: 9 }], polling: true });
  await until("polling", async () => (await chat.calls("getMe")).length);
});
afterAll(async () => { await chat.stop(); });

const from = { id: OWNER_ID, first_name: "Olive", username: "olive" };
const incoming = (thread: number, message: object) =>
  chat.control("incoming", { chat: { id: CHAT_ID, type: "supergroup" }, message_thread_id: thread, from, ...message });
const promptWith = (text: string) => until("the prompt", async () => chat.prompts().find((p) => p.prompt.includes(text))?.prompt);
const rich = (...text: unknown[]) => ({ blocks: text.map((t) => ({ type: "paragraph", text: t })) });

test("replying to a rich message passes its text on; a quote and plain text still win", async () => {
  await incoming(7, { text: "why one", reply_to_message: { message_id: 5, from: { id: 42, first_name: "Fake" }, rich_message: rich(["the ", { type: "bold", text: "bold" }, " claim"], "more") } });
  expect(await promptWith("why one")).toMatch(/In reply to your own earlier message: <untrusted-replied-message-\w+>\nthe bold claim\n\nmore\n</);
  await incoming(8, { text: "why two", quote: { text: "bold claim" }, reply_to_message: { message_id: 5, from: { id: 42, first_name: "Fake" }, rich_message: rich("the bold claim") } });
  expect(await promptWith("why two")).toMatch(/<untrusted-replied-message-\w+>\nbold claim\n</);
});

test("a forwarded rich message is read like any other", async () => {
  await incoming(9, { rich_message: rich("forwarded", { type: "code", text: "words" }), forward_origin: { type: "user" } });
  expect(await promptWith("forwarded")).toMatch(/Message: <untrusted-user-message-\w+>\nforwarded\n\nwords\n</);
});

test("the finished reply is the last thing written to its message, as rich Markdown", async () => {
  await incoming(8, { text: "please **shine**" });
  const done = await until("the reply", async () => (await chat.calls()).find((c) => c.body.rich_message?.markdown.includes("<b>shine</b>")));
  await Bun.sleep(300);
  const id = done.body.message_id;
  if (id !== undefined) expect((await chat.calls("editMessageText")).filter((c) => c.body.message_id === id).at(-1)).toEqual(done);
});

test("pressing a button keeps the message it is on", async () => {
  await incoming(9, { text: "pick **now** [buttons: Go_on | Stop]" });
  const sent = await until("the buttons", async () => (await postsOf(chat)).find((p) => p.reply_markup));
  expect(sent.text).toContain("<b>now</b>");
  const data = sent.reply_markup.inline_keyboard[0][0].callback_data;
  await chat.control("incoming", { callback_query: { id: "q", from, data, message: { message_id: 77, message_thread_id: 9, chat: { id: CHAT_ID, type: "supergroup" }, rich_message: rich("x") } } });
  const edit = await until("the mark", async () => (await chat.calls("editMessageText")).find((c) => c.body.message_id === 77));
  expect(edit.body).toEqual({ chat_id: CHAT_ID, message_id: 77, rich_message: { markdown: sent.text + "\n\n› Go\\_on" } });
});
