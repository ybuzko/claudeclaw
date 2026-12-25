import { afterAll, beforeAll, expect, test } from "bun:test";
import { CHAT_ID, OWNER_ID, startWebChat, until, type WebChat } from "./helpers/webChat";

/** Replies that are only a reaction: real message and button handlers, fake Telegram, fake claude. */

const owner = { id: OWNER_ID, first_name: "Olive", username: "olive" };
const group = { id: CHAT_ID, type: "supergroup" };
const EMPTY = "(empty response)";

let chat: WebChat;
let messageId = 50_000;
beforeAll(async () => {
  chat = await startWebChat({ topics: [], polling: true });
  await until("polling", async () => (await chat.calls("getMe")).length);
});
afterAll(async () => { await chat.stop(); });

const say = (...messages: string[][]) => "say:" + messages.map((parts) => parts.map(encodeURIComponent).join("~")).join("/");
const mute = (text: string) => "mute:" + encodeURIComponent(text);

const incoming = (text: string, id = ++messageId) =>
  chat.control("incoming", { from: owner, chat: group, text, message_id: id, message_thread_id: id }).then(() => id);
const reactionsOn = async (id: number) =>
  (await chat.calls("setMessageReaction")).filter((c) => c.body.message_id === id).map((c) => c.body.reaction[0].emoji);

/** Sends a message in a topic of its own and returns what the bot did there once the turn is over. */
async function turn(text: string) {
  const id = await incoming(text);
  await until("final reaction", async () => (await reactionsOn(id)).length === 2);
  await Bun.sleep(150); // whatever follows the reaction
  const calls = await chat.calls();
  const posts = calls.filter((c) => /^send(Rich)?Message$/.test(c.method) && c.body.message_thread_id === id);
  return {
    reaction: (await reactionsOn(id))[1],
    posts: posts.map((c) => c.body.text ?? c.body.rich_message.markdown),
    /** Edits and deletions after this turn's first post; turns run one at a time here. */
    changes: posts.length === 0 ? [] : calls.slice(calls.indexOf(posts[0]))
      .filter((c) => c.method === "editMessageText" || c.method === "deleteMessage")
      .map((c) => (c.method === "deleteMessage" ? "deleted" : (c.body.text ?? c.body.rich_message.markdown))),
  };
}

test("only a reaction: set, and nothing is posted", async () => {
  const silent = { reaction: "👌", posts: [], changes: [] };
  expect(await turn(mute("[react:👌]"))).toEqual(silent);
  expect(await turn(say(["[react:👌]"]))).toEqual(silent);
  expect(await turn(say(["\n", "[rea", "ct:", "👌", "]", "\n"]))).toEqual(silent);
}, 15_000);

test("only a reaction after text that was already previewed: the preview is deleted", async () => {
  expect(await turn(say(["Let me check."], ["[react:👌]"]))).toEqual({ reaction: "👌", posts: ["⏳"], changes: ["Let me check.", "deleted"] });
}, 15_000);

test("a reaction and text: previewed and posted as before", async () => {
  expect(await turn(say(["[react:🔥]", " hello"]))).toEqual({ reaction: "🔥", posts: ["⏳"], changes: ["[react:🔥] hello", "hello"] });
  expect(await turn(mute("[react:🔥] hello"))).toEqual({ reaction: "🔥", posts: ["hello"], changes: [] });
}, 15_000);

test("a completely empty reply is still reported", async () => {
  expect(await turn(mute(""))).toEqual({ reaction: "👍", posts: [EMPTY], changes: [] });
  expect(await turn(say(["\n"]))).toEqual({ reaction: "👍", posts: [EMPTY], changes: [] });
  expect(await turn(say(["Let me check."], [""]))).toEqual({ reaction: "👍", posts: ["⏳"], changes: ["Let me check.", EMPTY] });
}, 15_000);

test("only a reaction after a button press: set on the button's message, nothing is posted", async () => {
  const label = mute("[react:👌]");
  await incoming(mute(`Pick [buttons: ${label}]`));
  const markup = await until("button", async () => (await chat.calls("sendRichMessage")).find((c) => c.body.reply_markup)?.body.reply_markup);
  const id = ++messageId;
  await chat.control("incoming", { callback_query: {
    id: "q1", from: owner, data: markup.inline_keyboard[0][0].callback_data,
    message: { message_id: id, message_thread_id: id, chat: group, text: "Pick" },
  } });
  await until("reaction", async () => (await reactionsOn(id)).length);
  await Bun.sleep(150);
  expect(await reactionsOn(id)).toEqual(["👌"]);
  expect((await chat.calls()).filter((c) => c.method.startsWith("send") && c.method !== "sendChatAction" && c.body.message_thread_id === id)).toEqual([]);
}, 15_000);
