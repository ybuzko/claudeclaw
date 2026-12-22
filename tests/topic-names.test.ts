import { test, expect, describe, beforeEach, afterEach } from "bun:test";
import { mkdtemp, mkdir, readFile, readdir, rm, stat, utimes, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  _setTopicNamesFileForTests,
  applyChatTitle,
  applyTopicName,
  extractTopicNameEvents,
  isForumServiceMessage,
  learnChatTitle,
  learnTopicName,
  learnTopicNameEvents,
  lookupChatTitle,
  lookupTopicName,
  parseTopicNames,
  readTopicNames,
  topicNamesFilePath,
  topicNameSourceWins,
  type TopicNameMessageLike,
  type TopicNamesData,
  type TopicNameSource,
} from "../src/topicNames";
import { interceptForumMessage } from "../src/commands/telegram";

const CHAT = -1003804905816;
const NOW = new Date("2026-12-21T20:00:00.000Z");

let dir: string;
let file: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "topic-names-"));
  file = join(dir, "store", "topic-names.json");
  _setTopicNamesFileForTests(file);
});

afterEach(async () => {
  _setTopicNamesFileForTests(null);
  await rm(dir, { recursive: true, force: true });
});

async function writeStore(content: unknown): Promise<void> {
  await mkdir(join(dir, "store"), { recursive: true });
  await writeFile(file, typeof content === "string" ? content : JSON.stringify(content, null, 2));
}

async function readStore(): Promise<any> {
  return JSON.parse(await readFile(file, "utf8"));
}

function empty(): TopicNamesData {
  return { version: 1, chats: {} };
}

// --- path ---

describe("topicNamesFilePath", () => {
  test("default is under the current working directory, resolved lazily", () => {
    _setTopicNamesFileForTests(null);
    expect(topicNamesFilePath()).toBe(join(process.cwd(), ".claude", "claudeclaw", "topic-names.json"));
    _setTopicNamesFileForTests("/tmp/x/topic-names.json");
    expect(topicNamesFilePath()).toBe("/tmp/x/topic-names.json");
    expect(topicNamesFilePath("/tmp/y.json")).toBe("/tmp/y.json");
  });
});

// --- tolerant parsing ---

describe("parseTopicNames", () => {
  test("garbage in -> empty store, never throws", () => {
    for (const raw of [undefined, null, 0, 42, "nope", [], [1, 2], true, {}, { chats: [] }, { chats: "x" }, { version: 9 }]) {
      expect(parseTopicNames(raw)).toEqual(empty());
    }
  });

  test("full entries round-trip", () => {
    const raw = {
      version: 1,
      chats: {
        [CHAT]: {
          title: "Home Lab",
          topics: { "2038": { name: "ClaudeClaw Development", source: "edited", updatedAt: "2026-12-21T20:00:00.000Z" } },
        },
      },
    };
    expect(parseTopicNames(raw)).toEqual(raw as unknown as TopicNamesData);
  });

  test("plain-string topic values are manual entries", () => {
    const data = parseTopicNames({ chats: { [CHAT]: { topics: { "255": "  Family Timeline  " } } } });
    expect(data.chats[String(CHAT)]).toEqual({ topics: { "255": { name: "Family Timeline", source: "manual" } } });
    expect(lookupTopicName(data, CHAT, 255)).toBe("Family Timeline");
    expect(lookupTopicName(data, String(CHAT), "255")).toBe("Family Timeline");
    expect(lookupChatTitle(data, CHAT)).toBeUndefined();
  });

  test("missing or unknown source is manual; missing updatedAt and title are fine", () => {
    const data = parseTopicNames({
      chats: { "-5": { topics: { "1": { name: "A" }, "2": { name: "B", source: "wizard" }, "3": { name: "C", source: "reply", updatedAt: 7 } } } },
    });
    expect(data.chats["-5"]!.topics).toEqual({
      "1": { name: "A", source: "manual" },
      "2": { name: "B", source: "manual" },
      "3": { name: "C", source: "reply" },
    });
    expect("title" in data.chats["-5"]!).toBe(false);
  });

  test("wrong types are dropped without taking valid neighbours with them", () => {
    const data = parseTopicNames({
      chats: {
        "-5": {
          title: 42,
          topics: { "1": "Good", "2": 5, "3": null, "4": { name: 9 }, "5": { name: "   " }, "6": "", "7": ["x"], abc: "bad key", "1.5": "bad key" },
        },
        "-6": "not a chat",
        "-7": { topics: "not topics" },
        "-8": { title: "Only a title" },
        "not-an-id": { topics: { "1": "x" } },
      },
    });
    expect(data.chats).toEqual({
      "-5": { topics: { "1": { name: "Good", source: "manual" } } },
      "-7": { topics: {} },
      "-8": { title: "Only a title", topics: {} },
    });
    expect(lookupTopicName(data, -7, 1)).toBeUndefined();
    expect(lookupTopicName(data, 999, 1)).toBeUndefined();
    expect(lookupChatTitle(data, -8)).toBe("Only a title");
  });

  test("oversized names are capped at 256 chars", () => {
    const data = parseTopicNames({ chats: { "-5": { title: "t".repeat(1000), topics: { "1": "x".repeat(1000), "2": { name: "y".repeat(257) } } } } });
    expect(data.chats["-5"]!.topics["1"]!.name).toBe("x".repeat(256));
    expect(data.chats["-5"]!.topics["2"]!.name).toBe("y".repeat(256));
    expect(data.chats["-5"]!.title).toBe("t".repeat(256));
  });
});

// --- precedence ---

describe("applyTopicName precedence", () => {
  /** Apply a sequence of (name, source) and return the resulting entry. */
  function sequence(...steps: Array<[string, TopicNameSource]>) {
    const data = empty();
    const changed = steps.map(([name, source]) => applyTopicName(data, CHAT, 7, name, source, NOW));
    return { entry: data.chats[String(CHAT)]?.topics["7"], changed };
  }

  test("first name from any source is stored with a timestamp", () => {
    for (const source of ["created", "edited", "reply", "manual"] as const) {
      const { entry, changed } = sequence(["First", source]);
      expect(changed).toEqual([true]);
      expect(entry).toEqual({ name: "First", source, updatedAt: NOW.toISOString() });
    }
  });

  test("reply then edited -> edited wins", () => {
    const { entry, changed } = sequence(["Original", "reply"], ["Renamed", "edited"]);
    expect(changed).toEqual([true, true]);
    expect(entry).toMatchObject({ name: "Renamed", source: "edited" });
  });

  test("edited then reply -> edited is kept (reply carries the stale original name)", () => {
    const { entry, changed } = sequence(["Renamed", "edited"], ["Original", "reply"]);
    expect(changed).toEqual([true, false]);
    expect(entry).toMatchObject({ name: "Renamed", source: "edited" });
  });

  test("created then reply -> created is kept", () => {
    const { entry, changed } = sequence(["Created", "created"], ["Other", "reply"]);
    expect(changed).toEqual([true, false]);
    expect(entry).toMatchObject({ name: "Created", source: "created" });
  });

  test("reply then created -> created wins", () => {
    const { entry, changed } = sequence(["Guess", "reply"], ["Created", "created"]);
    expect(changed).toEqual([true, true]);
    expect(entry).toMatchObject({ name: "Created", source: "created" });
  });

  test("reply then reply -> refreshed", () => {
    const { entry, changed } = sequence(["A", "reply"], ["B", "reply"]);
    expect(changed).toEqual([true, true]);
    expect(entry).toMatchObject({ name: "B", source: "reply" });
  });

  test("created then edited -> edited; edited then created -> edited kept", () => {
    expect(sequence(["A", "created"], ["B", "edited"]).entry).toMatchObject({ name: "B", source: "edited" });
    const kept = sequence(["B", "edited"], ["A", "created"]);
    expect(kept.changed).toEqual([true, false]);
    expect(kept.entry).toMatchObject({ name: "B", source: "edited" });
  });

  test("edited then edited -> latest wins", () => {
    expect(sequence(["A", "edited"], ["B", "edited"]).entry).toMatchObject({ name: "B", source: "edited" });
  });

  test("manual is not overwritten by reply or created, only by edited", () => {
    const afterReply = sequence(["Mine", "manual"], ["Original", "reply"]);
    expect(afterReply.changed).toEqual([true, false]);
    expect(afterReply.entry).toMatchObject({ name: "Mine", source: "manual" });

    const afterCreated = sequence(["Mine", "manual"], ["Created", "created"]);
    expect(afterCreated.changed).toEqual([true, false]);
    expect(afterCreated.entry).toMatchObject({ name: "Mine", source: "manual" });

    const afterEdited = sequence(["Mine", "manual"], ["Renamed", "edited"]);
    expect(afterEdited.changed).toEqual([true, true]);
    expect(afterEdited.entry).toMatchObject({ name: "Renamed", source: "edited" });
  });

  test("a hand-written plain string counts as manual", () => {
    const data = parseTopicNames({ chats: { [CHAT]: { topics: { "7": "Mine" } } } });
    expect(applyTopicName(data, CHAT, 7, "Original", "reply", NOW)).toBe(false);
    expect(applyTopicName(data, CHAT, 7, "Created", "created", NOW)).toBe(false);
    expect(lookupTopicName(data, CHAT, 7)).toBe("Mine");
    expect(applyTopicName(data, CHAT, 7, "Renamed", "edited", NOW)).toBe(true);
    expect(lookupTopicName(data, CHAT, 7)).toBe("Renamed");
  });

  test("same name is a no-op: source and updatedAt are not churned", () => {
    const data = empty();
    const earlier = new Date("2026-01-01T00:00:00.000Z");
    expect(applyTopicName(data, CHAT, 7, "Same", "reply", earlier)).toBe(true);
    for (const source of ["reply", "created", "edited", "manual"] as const) {
      expect(applyTopicName(data, CHAT, 7, "  Same  ", source, NOW)).toBe(false);
    }
    expect(data.chats[String(CHAT)]!.topics["7"]).toEqual({ name: "Same", source: "reply", updatedAt: earlier.toISOString() });
  });

  test("invalid input changes nothing", () => {
    const data = empty();
    expect(applyTopicName(data, CHAT, 7, "", "edited", NOW)).toBe(false);
    expect(applyTopicName(data, CHAT, 7, "   ", "edited", NOW)).toBe(false);
    expect(applyTopicName(data, CHAT, 7, undefined as unknown as string, "edited", NOW)).toBe(false);
    expect(applyTopicName(data, "abc", 7, "X", "edited", NOW)).toBe(false);
    expect(applyTopicName(data, CHAT, "x", "X", "edited", NOW)).toBe(false);
    expect(applyTopicName(data, CHAT, 7, "X", "bogus" as TopicNameSource, NOW)).toBe(false);
    expect(data).toEqual(empty());
  });

  test("names are trimmed and capped; topics and chats are independent", () => {
    const data = empty();
    expect(applyTopicName(data, CHAT, 7, "  " + "z".repeat(300) + "  ", "created", NOW)).toBe(true);
    expect(lookupTopicName(data, CHAT, 7)).toBe("z".repeat(256));
    expect(applyTopicName(data, CHAT, 8, "Other", "reply", NOW)).toBe(true);
    expect(applyTopicName(data, -42, 7, "Elsewhere", "reply", NOW)).toBe(true);
    expect(lookupTopicName(data, CHAT, 7)).toBe("z".repeat(256));
    expect(lookupTopicName(data, CHAT, 8)).toBe("Other");
    expect(lookupTopicName(data, -42, 7)).toBe("Elsewhere");
  });

  test("the full source matrix", () => {
    const wins: Record<TopicNameSource, TopicNameSource[]> = {
      edited: ["created", "edited", "reply", "manual"],
      manual: ["created", "edited", "reply", "manual"],
      created: ["created", "reply"],
      reply: ["reply"],
    };
    for (const incoming of ["created", "edited", "reply", "manual"] as const) {
      expect(topicNameSourceWins(incoming, undefined)).toBe(true);
      for (const existing of ["created", "edited", "reply", "manual"] as const) {
        expect(topicNameSourceWins(incoming, existing)).toBe(wins[incoming].includes(existing));
      }
    }
  });

  test("applyChatTitle only reports real changes", () => {
    const data = empty();
    expect(applyChatTitle(data, CHAT, "  Home Lab ")).toBe(true);
    expect(applyChatTitle(data, CHAT, "Home Lab")).toBe(false);
    expect(applyChatTitle(data, CHAT, "")).toBe(false);
    expect(applyChatTitle(data, CHAT, "Renamed")).toBe(true);
    expect(lookupChatTitle(data, CHAT)).toBe("Renamed");
    expect(data.chats[String(CHAT)]!.topics).toEqual({});
  });
});

// --- reading ---

describe("readTopicNames", () => {
  test("missing directory -> empty store, and nothing is created", async () => {
    expect(await readTopicNames()).toEqual(empty());
    expect(lookupTopicName(await readTopicNames(), CHAT, 1)).toBeUndefined();
    expect(existsSync(join(dir, "store"))).toBe(false);
    expect(await readdir(dir)).toEqual([]);
  });

  test("empty and corrupt files are empty stores and are left untouched", async () => {
    await writeStore("");
    expect(await readTopicNames()).toEqual(empty());
    await writeStore("{ this is not json");
    expect(await readTopicNames()).toEqual(empty());
    expect(await readFile(file, "utf8")).toBe("{ this is not json");
    await writeStore("[1,2,3]");
    expect(await readTopicNames()).toEqual(empty());
  });

  test("reads a hand-written file and notices later hand edits", async () => {
    await writeStore({ version: 1, chats: { [CHAT]: { title: "Lab", topics: { "255": "Family Timeline" } } } });
    const first = await readTopicNames();
    expect(lookupTopicName(first, CHAT, 255)).toBe("Family Timeline");
    expect(lookupChatTitle(first, CHAT)).toBe("Lab");
    // Unchanged file -> served from the cache (same object).
    expect(await readTopicNames()).toBe(first);

    await writeStore({ version: 1, chats: { [CHAT]: { title: "Lab", topics: { "255": "Family Timeline v2" } } } });
    expect(lookupTopicName(await readTopicNames(), CHAT, 255)).toBe("Family Timeline v2");
  });

  test("a same-size rewrite is noticed through the mtime", async () => {
    await writeStore({ chats: { "-5": { topics: { "1": "AAAA" } } } });
    await utimes(file, new Date(1_700_000_000_000), new Date(1_700_000_000_000));
    expect(lookupTopicName(await readTopicNames(), -5, 1)).toBe("AAAA");
    await writeStore({ chats: { "-5": { topics: { "1": "BBBB" } } } });
    await utimes(file, new Date(1_700_000_005_000), new Date(1_700_000_005_000));
    expect(lookupTopicName(await readTopicNames(), -5, 1)).toBe("BBBB");
  });

  test("explicit path override", async () => {
    const other = join(dir, "other.json");
    await writeFile(other, JSON.stringify({ chats: { "-5": { topics: { "1": "Elsewhere" } } } }));
    expect(lookupTopicName(await readTopicNames(other), -5, 1)).toBe("Elsewhere");
    expect(await readTopicNames()).toEqual(empty());
  });
});

// --- learning (read-modify-write) ---

describe("learnTopicName", () => {
  test("creates the directory and file on the first learned name", async () => {
    expect(await learnTopicName(CHAT, 2038, "ClaudeClaw Development", "created")).toBe(true);
    const stored = await readStore();
    expect(stored.version).toBe(1);
    const entry = stored.chats[String(CHAT)].topics["2038"];
    expect(entry.name).toBe("ClaudeClaw Development");
    expect(entry.source).toBe("created");
    expect(Number.isNaN(Date.parse(entry.updatedAt))).toBe(false);
    expect(lookupTopicName(await readTopicNames(), CHAT, 2038)).toBe("ClaudeClaw Development");
  });

  test("precedence holds across writes", async () => {
    expect(await learnTopicName(CHAT, 7, "Original", "reply")).toBe(true);
    expect(await learnTopicName(CHAT, 7, "Renamed", "edited")).toBe(true);
    expect(await learnTopicName(CHAT, 7, "Original", "reply")).toBe(false);
    expect(await learnTopicName(CHAT, 7, "Original", "created")).toBe(false);
    expect((await readStore()).chats[String(CHAT)].topics["7"]).toMatchObject({ name: "Renamed", source: "edited" });
  });

  test("same name -> no write: content and mtime are unchanged", async () => {
    await learnTopicName(CHAT, 7, "Same", "created");
    const old = new Date(1_700_000_000_000);
    await utimes(file, old, old);
    const before = await readFile(file, "utf8");

    expect(await learnTopicName(CHAT, 7, "Same", "created")).toBe(false);
    expect(await learnTopicName(CHAT, 7, "Same", "edited")).toBe(false);
    expect(await learnTopicName(CHAT, 7, "Other", "reply")).toBe(false); // loses to created
    expect(await learnChatTitle(CHAT, "")).toBe(false);

    expect(await readFile(file, "utf8")).toBe(before);
    expect((await stat(file)).mtimeMs).toBe(old.getTime());
  });

  test("a hand edit made between two learns is picked up, not clobbered", async () => {
    await learnTopicName(CHAT, 7, "Original", "reply");
    // The supervisor edits the file while the daemon runs: fixes topic 7, adds
    // topic 8 as a plain string, a title, and a private note field.
    await writeStore({
      version: 1,
      note: "hand maintained",
      chats: { [CHAT]: { title: "Home Lab", color: "blue", topics: { "7": { name: "Mine", pinned: true }, "8": "Plain" } } },
    });

    // A stale reply name must not beat the manual entry...
    expect(await learnTopicName(CHAT, 7, "Original", "reply")).toBe(false);
    // ...and learning an unrelated topic must keep everything the human wrote.
    expect(await learnTopicName(CHAT, 9, "New Topic", "created")).toBe(true);

    const stored = await readStore();
    expect(stored.note).toBe("hand maintained");
    const chat = stored.chats[String(CHAT)];
    expect(chat.title).toBe("Home Lab");
    expect(chat.color).toBe("blue");
    expect(chat.topics["7"]).toEqual({ name: "Mine", pinned: true });
    expect(chat.topics["8"]).toBe("Plain");
    expect(chat.topics["9"]).toMatchObject({ name: "New Topic", source: "created" });

    // An edit overwrites the manual entry but keeps its unknown fields.
    expect(await learnTopicName(CHAT, 7, "Renamed", "edited")).toBe(true);
    expect(await learnTopicName(CHAT, 8, "Renamed Too", "edited")).toBe(true);
    const after = (await readStore()).chats[String(CHAT)].topics;
    expect(after["7"]).toMatchObject({ name: "Renamed", source: "edited", pinned: true });
    expect(after["8"]).toMatchObject({ name: "Renamed Too", source: "edited" });
  });

  test("a hand edit is honoured even when it lands right after a cached read", async () => {
    await learnTopicName(CHAT, 7, "Original", "reply");
    await readTopicNames(); // warm the cache
    const info = await stat(file);
    // Same size, (nearly) same mtime: the stat cache may not see this edit...
    const text = (await readFile(file, "utf8")).replace('"Original"', '"Hijacked"');
    expect(Buffer.byteLength(text)).toBe(info.size);
    await writeFile(file, text);
    await utimes(file, info.atime, info.mtime);
    // ...but a write that does go ahead re-reads the disk and keeps topic 7 as is.
    expect(await learnTopicName(CHAT, 8, "Another", "created")).toBe(true);
    const stored = await readStore();
    expect(stored.chats[String(CHAT)].topics["7"].name).toBe("Hijacked");
    expect(stored.chats[String(CHAT)].topics["8"].name).toBe("Another");
  });

  test("atomic write leaves valid JSON and no stray tmp file", async () => {
    await Promise.all([
      learnTopicName(CHAT, 1, "One", "created"),
      learnTopicName(CHAT, 2, "Two", "created"),
      learnTopicName(-42, 1, "Elsewhere", "reply"),
      learnChatTitle(CHAT, "Home Lab"),
      learnTopicName(CHAT, 1, "One Renamed", "edited"),
    ]);
    expect(await readdir(join(dir, "store"))).toEqual(["topic-names.json"]);
    const text = await readFile(file, "utf8");
    expect(text.endsWith("}\n")).toBe(true);
    const stored = JSON.parse(text);
    // Serialized: none of the concurrent learns lost another's update.
    expect(parseTopicNames(stored)).toEqual(await readTopicNames());
    const data = await readTopicNames();
    expect(lookupTopicName(data, CHAT, 1)).toBe("One Renamed");
    expect(lookupTopicName(data, CHAT, 2)).toBe("Two");
    expect(lookupTopicName(data, -42, 1)).toBe("Elsewhere");
    expect(lookupChatTitle(data, CHAT)).toBe("Home Lab");
  });

  test("a corrupt file is not overwritten, and nothing throws", async () => {
    await writeStore('{ "chats": { oops');
    const errors: unknown[] = [];
    const original = console.error;
    console.error = (...args: unknown[]) => void errors.push(args);
    try {
      expect(await learnTopicName(CHAT, 7, "Name", "edited")).toBe(false);
    } finally {
      console.error = original;
    }
    expect(errors.length).toBe(1);
    expect(await readFile(file, "utf8")).toBe('{ "chats": { oops');
    expect(await readdir(join(dir, "store"))).toEqual(["topic-names.json"]);
  });

  test("a write failure is logged and swallowed", async () => {
    // The parent "directory" is a regular file, so mkdir / write must fail.
    await writeFile(join(dir, "blocker"), "x");
    _setTopicNamesFileForTests(join(dir, "blocker", "topic-names.json"));
    const errors: unknown[] = [];
    const original = console.error;
    console.error = (...args: unknown[]) => void errors.push(args);
    try {
      expect(await learnTopicName(CHAT, 7, "Name", "edited")).toBe(false);
      expect(await learnChatTitle(CHAT, "Title")).toBe(false);
    } finally {
      console.error = original;
    }
    expect(errors.length).toBeGreaterThan(0);
    expect(await readFile(join(dir, "blocker"), "utf8")).toBe("x");
    // The queue is still usable afterwards.
    _setTopicNamesFileForTests(file);
    expect(await learnTopicName(CHAT, 7, "Name", "edited")).toBe(true);
  });

  test("an empty file is treated as an empty store and filled in", async () => {
    await writeStore("");
    expect(await learnTopicName(CHAT, 7, "Name", "reply")).toBe(true);
    expect(lookupTopicName(await readTopicNames(), CHAT, 7)).toBe("Name");
  });

  test("learnChatTitle writes only on change and keeps topics", async () => {
    await learnTopicName(CHAT, 7, "Name", "created");
    expect(await learnChatTitle(CHAT, "Home Lab")).toBe(true);
    expect(await learnChatTitle(CHAT, "Home Lab")).toBe(false);
    expect(await learnChatTitle(CHAT, "Home Lab 2")).toBe(true);
    const data = await readTopicNames();
    expect(lookupChatTitle(data, CHAT)).toBe("Home Lab 2");
    expect(lookupTopicName(data, CHAT, 7)).toBe("Name");
  });

  test("learnTopicNameEvents applies title and names in one write", async () => {
    const changed = await learnTopicNameEvents({
      chatId: String(CHAT),
      chatTitle: "Home Lab",
      events: [{ chatId: String(CHAT), topicId: "7", name: "Name", source: "reply" }],
    });
    expect(changed).toBe(true);
    expect(await learnTopicNameEvents({ events: [] })).toBe(false);
    const data = await readTopicNames();
    expect(lookupChatTitle(data, CHAT)).toBe("Home Lab");
    expect(lookupTopicName(data, CHAT, 7)).toBe("Name");
  });
});

// --- Telegram messages ---

// Fixtures are raw Bot API objects (more fields than the structural type names).
const extract = (m: unknown) => extractTopicNameEvents(m as TopicNameMessageLike);
const isService = (m: unknown) => isForumServiceMessage(m as TopicNameMessageLike);


const user = { id: 111, first_name: "Ann", username: "ann" };
const forumChat = { id: CHAT, type: "supergroup", title: "Home Lab", is_forum: true };

const topicCreatedService = {
  message_id: 2038,
  from: user,
  chat: forumChat,
  date: 1_766_000_000,
  message_thread_id: 2038,
  is_topic_message: true,
  forum_topic_created: { name: "ClaudeClaw Dev", icon_color: 7322096 },
};

const topicEditedService = {
  message_id: 2100,
  from: user,
  chat: forumChat,
  date: 1_766_000_100,
  message_thread_id: 2038,
  is_topic_message: true,
  reply_to_message: { message_id: 2038, from: user, chat: forumChat, forum_topic_created: { name: "ClaudeClaw Dev", icon_color: 7322096 } },
  forum_topic_edited: { name: "ClaudeClaw Development" },
};

const iconOnlyEditService = {
  ...topicEditedService,
  message_id: 2101,
  forum_topic_edited: { icon_custom_emoji_id: "5312536423851630001" },
};

const ordinaryTopicMessage = {
  message_id: 2200,
  from: user,
  chat: forumChat,
  date: 1_766_000_200,
  message_thread_id: 2038,
  is_topic_message: true,
  reply_to_message: {
    message_id: 2038,
    from: user,
    chat: forumChat,
    message_thread_id: 2038,
    is_topic_message: true,
    forum_topic_created: { name: "ClaudeClaw Dev", icon_color: 7322096 },
  },
  text: "how is the build going?",
};

const replyInsideTopic = {
  message_id: 2201,
  from: user,
  chat: forumChat,
  date: 1_766_000_300,
  message_thread_id: 2038,
  is_topic_message: true,
  reply_to_message: { message_id: 2200, from: user, chat: forumChat, message_thread_id: 2038, is_topic_message: true, text: "how is the build going?" },
  text: "fine",
};

const generalMessage = { message_id: 2300, from: user, chat: forumChat, date: 1_766_000_400, text: "hello general" };

const directMessage = {
  message_id: 5,
  from: user,
  chat: { id: 111, type: "private", first_name: "Ann" },
  date: 1_766_000_500,
  text: "hi",
};

describe("extractTopicNameEvents", () => {
  const chatId = String(CHAT);

  test("topic created service message -> created", () => {
    expect(extract(topicCreatedService)).toEqual({
      chatId,
      chatTitle: "Home Lab",
      events: [{ chatId, topicId: "2038", name: "ClaudeClaw Dev", source: "created" }],
    });
  });

  test("topic edited service message -> edited only (not the stale reply name too)", () => {
    expect(extract(topicEditedService).events).toEqual([
      { chatId, topicId: "2038", name: "ClaudeClaw Development", source: "edited" },
    ]);
  });

  test("icon-only edit teaches no name", () => {
    expect(extract(iconOnlyEditService).events).toEqual([]);
  });

  test("ordinary topic message -> reply-sourced original name", () => {
    expect(extract(ordinaryTopicMessage)).toEqual({
      chatId,
      chatTitle: "Home Lab",
      events: [{ chatId, topicId: "2038", name: "ClaudeClaw Dev", source: "reply" }],
    });
  });

  test("reply to a normal message inside a topic -> no name, title only", () => {
    expect(extract(replyInsideTopic)).toEqual({ chatId, chatTitle: "Home Lab", events: [] });
  });

  test("message in General (no thread id) -> title only", () => {
    expect(extract(generalMessage)).toEqual({ chatId, chatTitle: "Home Lab", events: [] });
  });

  test("DM -> nothing at all", () => {
    expect(extract(directMessage)).toEqual({ events: [] });
    // Even a malformed DM carrying topic fields is ignored.
    expect(extract({ ...directMessage, message_thread_id: 3, forum_topic_created: { name: "X" } })).toEqual({ events: [] });
  });

  test("channels are ignored; plain groups only contribute a title", () => {
    expect(extract({ chat: { id: -100123, type: "channel", title: "News" }, text: "post" })).toEqual({ events: [] });
    // Reply thread in a non-forum supergroup: thread id but no forum_topic_created.
    const replyThread = {
      chat: { id: -100777, type: "supergroup", title: "Chatter" },
      message_thread_id: 41,
      reply_to_message: { message_id: 41, text: "root" },
      text: "in a reply thread",
    };
    expect(extract(replyThread)).toEqual({ chatId: "-100777", chatTitle: "Chatter", events: [] });
    expect(extract({ chat: { id: -55, type: "group" }, text: "x" })).toEqual({ events: [] });
  });

  test("an explicit is_topic_message=false is not trusted as a topic", () => {
    expect(extract({ ...ordinaryTopicMessage, is_topic_message: false }).events).toEqual([]);
    // Absent flag: the presence of forum_topic_created on the reply is enough.
    const { is_topic_message: _omit, ...withoutFlag } = ordinaryTopicMessage;
    expect(extract(withoutFlag).events).toHaveLength(1);
  });

  test("bad names and garbage input are ignored", () => {
    expect(extract({ ...topicCreatedService, forum_topic_created: { name: "   " } }).events).toEqual([]);
    expect(extract({ ...topicCreatedService, forum_topic_created: { name: 5 as unknown as string } }).events).toEqual([]);
    expect(extract({ ...topicCreatedService, forum_topic_created: { name: "n".repeat(400) } }).events[0]!.name).toBe("n".repeat(256));
    expect(extract(null)).toEqual({ events: [] });
    expect(extract(undefined)).toEqual({ events: [] });
    expect(extract({})).toEqual({ events: [] });
    // Closing a topic is a service message but teaches nothing, not even via reply.
    const closed = { ...ordinaryTopicMessage, text: undefined, forum_topic_closed: {} };
    expect(extract(closed).events).toEqual([]);
  });
});

describe("isForumServiceMessage", () => {
  test("every forum service message kind", () => {
    expect(isService(topicCreatedService)).toBe(true);
    expect(isService(topicEditedService)).toBe(true);
    expect(isService(iconOnlyEditService)).toBe(true);
    for (const field of ["forum_topic_closed", "forum_topic_reopened", "general_forum_topic_hidden", "general_forum_topic_unhidden"]) {
      expect(isService({ message_id: 1, chat: forumChat, message_thread_id: 2038, [field]: {} })).toBe(true);
    }
  });

  test("ordinary messages are not service messages", () => {
    // The normal shape of every message in a topic: reply_to_message has forum_topic_created.
    expect(isService(ordinaryTopicMessage)).toBe(false);
    expect(isService(replyInsideTopic)).toBe(false);
    expect(isService(generalMessage)).toBe(false);
    expect(isService(directMessage)).toBe(false);
    expect(isService({ ...ordinaryTopicMessage, forum_topic_created: undefined })).toBe(false);
    expect(isService(null)).toBe(false);
    expect(isService(undefined)).toBe(false);
  });
});

// --- the dispatch gate in telegram.ts ---

describe("interceptForumMessage (gate in front of coalescing and handleMessage)", () => {
  type Msg = Parameters<typeof interceptForumMessage>[0];

  /** The gate learns fire-and-forget: poll the store until the expected name shows up. */
  async function waitForName(topicId: number, name: string): Promise<void> {
    for (let i = 0; i < 200; i++) {
      if (lookupTopicName(await readTopicNames(), CHAT, topicId) === name) return;
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    throw new Error(`topic ${topicId} never became "${name}"`);
  }
  const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

  test("service messages are dropped (true), ordinary ones pass (false)", async () => {
    expect(interceptForumMessage(topicCreatedService as Msg)).toBe(true);
    expect(interceptForumMessage(topicEditedService as Msg)).toBe(true);
    expect(interceptForumMessage(iconOnlyEditService as Msg)).toBe(true);
    expect(interceptForumMessage({ message_id: 9, chat: forumChat, message_thread_id: 2038, forum_topic_closed: {} } as Msg)).toBe(true);
    expect(interceptForumMessage({ message_id: 9, chat: forumChat, message_thread_id: 2038, forum_topic_reopened: {} } as Msg)).toBe(true);
    expect(interceptForumMessage({ message_id: 9, chat: forumChat, general_forum_topic_hidden: {} } as Msg)).toBe(true);
    expect(interceptForumMessage({ message_id: 9, chat: forumChat, general_forum_topic_unhidden: {} } as Msg)).toBe(true);

    expect(interceptForumMessage(ordinaryTopicMessage as Msg)).toBe(false);
    expect(interceptForumMessage(replyInsideTopic as Msg)).toBe(false);
    expect(interceptForumMessage(generalMessage as Msg)).toBe(false);
    expect(interceptForumMessage(directMessage as Msg)).toBe(false);
    // Let the fire-and-forget writes land before the temp dir is removed.
    await waitForName(2038, "ClaudeClaw Development");
    await pause(30);
  });

  test("the gate learns names as messages go by", async () => {
    interceptForumMessage(ordinaryTopicMessage as Msg);
    await waitForName(2038, "ClaudeClaw Dev");
    let data = await readTopicNames();
    expect(lookupTopicName(data, CHAT, 2038)).toBe("ClaudeClaw Dev");
    expect(lookupChatTitle(data, CHAT)).toBe("Home Lab");
    expect((await readStore()).chats[String(CHAT)].topics["2038"].source).toBe("reply");

    interceptForumMessage(topicEditedService as Msg);
    await waitForName(2038, "ClaudeClaw Development");
    // A later ordinary message still carries the original name; the edit must stick.
    interceptForumMessage(ordinaryTopicMessage as Msg);
    await pause(40);
    data = await readTopicNames();
    expect(lookupTopicName(data, CHAT, 2038)).toBe("ClaudeClaw Development");
    expect((await readStore()).chats[String(CHAT)].topics["2038"].source).toBe("edited");
  });

  test("a DM touches nothing on disk", async () => {
    expect(interceptForumMessage(directMessage as Msg)).toBe(false);
    await pause(40);
    expect(existsSync(join(dir, "store"))).toBe(false);
  });
});
