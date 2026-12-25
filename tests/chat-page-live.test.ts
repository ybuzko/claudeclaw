import { describe, expect, test } from "bun:test";
import { htmlPage } from "../src/ui/page/template";
import { loadPage, type FakeRoute, type PageOptions } from "./helpers/fakeDom";

/** The Chat tab's moving parts: two panes, unread marks, live turns and the message box. */

const html = htmlPage();
const NOW = Date.now();
const SESSION = "11111111-1111-4111-8111-111111111111";
const A = "tg:-100123:7";
const B = "tg:-100123:8";
const at = (key: string) => "#chat/" + encodeURIComponent(key);
const WIDE: PageOptions = { media: ["min-width: 900px", "pointer: fine"] };

const topic = (key: string, over: Record<string, unknown> = {}) => ({
  key, kind: "telegram-topic", title: "Topic " + key.split(":")[2], subtitle: "s", named: false, hasTranscript: true, lastActiveAt: NOW - 1000,
  turnCount: 1, preview: null, runs: [], longjobs: { running: [], finished: [] }, busy: false, recent: [], recentMore: false, ...over,
});
const msg = (id: string, role: string, text: string, over: Record<string, unknown> = {}) => ({ id, role, text, ts: NOW - 1000, ...over });
const said = (id: string, role: string, text: string, over: Record<string, unknown> = {}) => ({ id: "main:" + id, kind: "message", ts: NOW, message: msg(id, role, text, { ts: NOW, ...over }) });
const tool = (id: string) => ({ id: "main:" + id, kind: "tool_use", ts: NOW, agent: null, name: "Bash", text: "ls " + id, input: "{}" });
const thought = (id: string, text: string) => ({ id: "main:" + id, kind: "thinking", ts: NOW, agent: null, text });
const activity = (id: string, over: Record<string, unknown> = {}) => ({
  id, role: "activity", text: "", ts: NOW,
  activity: { from: 100, to: 200, steps: 12, thought: true, notes: 0, startedAt: NOW - 200_000, endedAt: NOW - 100_000, ...over },
});
const RUN = [{ ref: "run:" + SESSION, title: "t", startedAt: NOW - 2000 }];

/** A small scripted server: tests change its fields between polls. */
function server() {
  const s = {
    topics: [topic(A), topic(B)] as any[],
    messages: [msg("u1", "user", "hi")] as any[],
    events: [] as any[],
    runs: [] as any[],
    sends: [] as any[],
    waiting: [] as any[],
    onControl: (_path: string, _body: any): any => ({ status: 200, body: { ok: true, result: "gone", texts: [] } }),
    controls: [] as { path: string; body: any }[],
    older: null as string | null,
    olderPage: [] as any[],
    detail: [] as any[],
    session: SESSION as string | null,
    canSend: true,
    reset: false,
    onSend: (body: any): any => ({ status: 202, body: { ok: true, send: { id: body.id, state: "queued", text: body.text, createdAt: NOW, notices: [] } } }),
    posted: [] as any[],
    now: NOW as number,
  };
  const route: FakeRoute = (url, call) => {
    if (url.pathname === "/api/topics") return { body: { ok: true, now: s.now, topics: s.topics } };
    if (url.pathname === "/api/topics/send") {
      const body = JSON.parse(call.init.body);
      s.posted.push(body);
      return s.onSend(body);
    }
    if (url.pathname === "/api/topics/stop" || url.pathname === "/api/topics/cancel") {
      const path = url.pathname.split("/").pop()!;
      const body = JSON.parse(call.init.body);
      s.controls.push({ path, body });
      return s.onControl(path, body);
    }
    if (url.pathname === "/api/topics/activity") return { body: { ok: true, session: s.session, events: s.detail, cut: false } };
    if (url.pathname === "/api/topics/messages") {
      const base = { ok: true, now: s.now, key: url.searchParams.get("key"), title: "T", subtitle: "s", kind: "telegram-topic", session: s.session, runs: s.runs, longjobs: { running: [], finished: [] }, busy: s.runs.length > 0, canSend: s.canSend, sends: s.sends, waiting: s.waiting, cursor: s.session ? { m: 1 } : null };
      if (url.searchParams.get("before")) return { body: { ...base, messages: s.olderPage, older: null } };
      if (url.searchParams.get("after") && !s.reset) {
        const events = s.events;
        s.events = [];
        return { body: { ...base, events } };
      }
      return { body: { ...base, messages: s.messages, older: s.older, ...(s.reset && url.searchParams.get("session") ? { reset: true } : {}) } };
    }
    if (url.pathname === "/api/live") return { body: { ok: true, now: NOW, runs: [], longjobs: { available: true, running: [], finished: [] } } };
    return { body: {} };
  };
  return Object.assign(s, { route });
}

type H = Awaited<ReturnType<typeof loadPage>>;
const rows = (h: H) => h.$("chat-list").querySelectorAll(".tc-row");
const rowOf = (h: H, key: string) => rows(h).find((r) => r.href === at(key))!;
const badge = (h: H, key: string) => {
  const el = rowOf(h, key).querySelector(".tc-unread")!;
  return el.hidden ? null : el.textContent;
};
const bubbles = (h: H) => h.$("chat-topic-messages").querySelectorAll(".tc-msg").map((m) => m.querySelector(".tc-text")?.textContent ?? m.textContent);
const acts = (h: H) => h.$("chat-topic-messages").querySelectorAll(".tc-act");
const label = (h: H, i = 0) => acts(h)[i].querySelector(".tc-act-label")!.textContent;
const outbox = (h: H) => h.$("chat-topic-outbox").querySelectorAll(".tc-msg");
const type = (h: H, text: string) => {
  h.$("chat-topic-input").value = text;
  h.$("chat-topic-input").dispatch("input");
};
const enter = (h: H, extra: Record<string, unknown> = {}) => h.$("chat-topic-input").dispatch("keydown", { key: "Enter", shiftKey: false, ...extra });
const press = (h: H, text: string) => outbox(h)[0].querySelectorAll("button").find((b) => b.textContent === text)!.click();

describe("two panes", () => {
  test("wide: list and chat side by side; switching keeps the rows and the list's scroll", async () => {
    const s = server();
    const h = await loadPage(html, s.route, "#chat", WIDE);
    expect(h.$("chat-list-view").hidden).toBe(false);
    expect(h.$("chat-none-view").hidden).toBe(false);
    await h.go(at(A));
    expect(h.$("chat-list-view").hidden).toBe(false);
    expect(h.$("chat-topic-view").hidden).toBe(false);
    expect(h.$("chat-none-view").hidden).toBe(true);
    const row = rowOf(h, A);
    h.$("chat-list-view").scrollTop = 123;
    expect(row.getAttribute("aria-current")).toBe("true");
    await h.go(at(B));
    expect(rowOf(h, A)).toBe(row);
    expect(row.getAttribute("aria-current")).toBeNull();
    expect(rowOf(h, B).classList.contains("tc-row-open")).toBe(true);
    expect(h.$("chat-list-view").scrollTop).toBe(123);
    await h.back();
    expect(row.classList.contains("tc-row-open")).toBe(true);
  });

  test("narrow: list first, then the chat alone; the list is still refreshed for the unread count", async () => {
    const s = server();
    const h = await loadPage(html, s.route, "#chat");
    expect(h.$("chat-none-view").hidden).toBe(true);
    await h.go(at(A));
    expect(h.$("chat-list-view").hidden).toBe(true);
    s.topics = [topic(A), topic(B, { recent: [NOW + 5] })];
    await h.runTimers();
    expect(h.$("chat-topic-back-unread").hidden).toBe(false);
    expect(h.$("chat-topic-back-unread").textContent).toBe("1");
    await h.back();
    expect(h.$("chat-list-view").hidden).toBe(false);
    expect(h.$("chat-topic-view").hidden).toBe(true);
    expect(badge(h, B)).toBe("1");
  });

  test("a deep link opens the topic after a reload, and the token is never put in the hash", async () => {
    const s = server();
    const h = await loadPage(html, s.route, at(A), WIDE);
    expect(bubbles(h)).toEqual(["hi"]);
    expect(rowOf(h, A).getAttribute("aria-current")).toBe("true");
    type(h, "x");
    enter(h);
    await h.flush();
    for (const key of [B, A]) {
      rowOf(h, key).click();
      await h.go(rowOf(h, key).href);
      expect(h.location.hash).toBe(at(key));
    }
    expect(h.location.href).not.toContain("test-token");
    for (const a of h.doc.querySelectorAll("a")) expect(a.href).not.toContain("test-token");
    for (const c of h.calls) expect(c.url).not.toContain("test-token");
    for (const v of h.local.values()) expect(v).not.toContain("test-token");
    // It travels in the header instead.
    expect(h.calls.find((c) => c.url === "/api/topics/send")!.init.headers.Authorization).toBe("Bearer test-token");
  });
});

describe("unread marks", () => {
  test("first visit: all read; later messages are counted; opening clears; a reload remembers", async () => {
    const s = server();
    s.topics = [topic(A, { recent: [NOW - 50, NOW - 10] }), topic(B, { recent: [NOW - 5] })];
    const h = await loadPage(html, s.route, "#chat", WIDE);
    expect([badge(h, A), badge(h, B)]).toEqual([null, null]);
    s.topics = [topic(B, { recent: [NOW - 5, NOW + 10, NOW + 20] }), topic(A, { recent: [NOW - 50, NOW - 10] })];
    await h.runTimers();
    expect([badge(h, A), badge(h, B)]).toEqual([null, "2"]);
    expect(rowOf(h, B).classList.contains("tc-row-unread")).toBe(true);

    const again = await loadPage(html, s.route, "#chat", { ...WIDE, local: h.local });
    expect(badge(again, B)).toBe("2");
    await again.go(at(B));
    expect(badge(again, B)).toBeNull();
    const third = await loadPage(html, s.route, "#chat", { ...WIDE, local: h.local });
    expect(badge(third, B)).toBeNull();
    // Read in one tab, cleared in the other.
    expect(badge(h, B)).toBe("2");
    h.fire("storage", { key: "claudeclaw.chat.read" });
    expect(badge(h, B)).toBeNull();
  });

  test("the open topic does not become unread, unless the page is in the background", async () => {
    const s = server();
    const h = await loadPage(html, s.route, at(A), WIDE);
    s.topics = [topic(A, { recent: [NOW + 10] }), topic(B)];
    await h.runTimers();
    expect(badge(h, A)).toBeNull();
    const calls = h.calls.length;
    h.doc.visibilityState = "hidden";
    s.topics = [topic(A, { recent: [NOW + 10, NOW + 30] }), topic(B)];
    await h.runTimers();
    await h.runTimers();
    expect(h.calls.length).toBe(calls); // no polling in a hidden tab
    expect(JSON.parse(h.local.get("claudeclaw.chat.read")!).keys[A]).toBe(NOW + 10);
  });

  test("more unread than the server lists: a dot, or 20+", async () => {
    const s = server();
    const h = await loadPage(html, s.route, "#chat", WIDE);
    s.topics = [topic(A, { recent: Array.from({ length: 20 }, (_, i) => NOW + 1 + i), recentMore: true }), topic(B, { recent: [NOW + 1], recentMore: true })];
    await h.runTimers();
    expect([badge(h, A), badge(h, B)]).toEqual(["20+", "•"]);
  });
});

describe("activity inside the chat", () => {
  test("a finished turn is one line and loads its detail when opened, once", async () => {
    const s = server();
    s.messages = [msg("u1", "user", "do it"), activity("act1"), msg("b1", "bot", "done", { ts: NOW - 100_000 })];
    s.detail = [thought("t0", ""), thought("t1", "let me see"), tool("x1"), said("n1", "bot", "a remark"), said("b1", "bot", "done")];
    const h = await loadPage(html, s.route, at(A), WIDE);
    expect(label(h)).toBe("thought, 12 steps, 1m 40s");
    const act = acts(h)[0];
    expect(act.querySelector(".tc-act-body")!.hidden).toBe(true);
    const detailCalls = () => h.calls.filter((c) => c.url.startsWith("/api/topics/activity"));
    expect(detailCalls()).toEqual([]);
    act.querySelector(".tc-act-sum")!.click();
    await h.flush();
    expect(detailCalls().map((c) => c.url)).toEqual(["/api/topics/activity?key=" + encodeURIComponent(A) + "&session=" + SESSION + "&from=100&to=200"]);
    const text = act.querySelector(".tc-act-body")!.textContent;
    expect(text).toContain("let me see");
    expect(text).toContain("ls x1");
    expect(text).toContain("a remark");
    expect(text).not.toContain("done"); // the reply has its own bubble
    expect(act.querySelectorAll(".live-ev-thinking").length).toBe(1); // the empty block shows nothing
    act.querySelector(".tc-act-sum")!.click();
    act.querySelector(".tc-act-sum")!.click();
    await h.flush();
    expect(detailCalls().length).toBe(1);
  });

  test("a running turn is open and streams; interim texts move inside; it folds when the run ends", async () => {
    const s = server();
    s.messages = [];
    const h = await loadPage(html, s.route, at(A), WIDE);
    s.runs = RUN;
    s.events = [said("u2", "user", "go"), thought("e0", " "), thought("e1", "hmm")];
    await h.runTimers();
    expect(bubbles(h)).toEqual(["go"]);
    const act = acts(h)[0];
    expect(act.querySelector(".tc-act-body")!.hidden).toBe(false);
    expect(act.textContent).toContain("hmm");
    expect(label(h)).toStartWith("working…");
    s.events = [said("b1", "bot", "I will look")];
    await h.runTimers();
    expect(bubbles(h)).toEqual(["go", "I will look"]);
    s.events = [tool("x1"), tool("x2")];
    await h.runTimers();
    expect(bubbles(h)).toEqual(["go"]);
    expect(act.textContent).toContain("I will look");
    s.events = [said("b2", "bot", "part one", {}), said("b3", "bot", "the answer")];
    s.runs = [];
    await h.runTimers();
    expect(acts(h).length).toBe(1);
    expect(acts(h)[0]).toBe(act);
    expect(bubbles(h)).toEqual(["go", "the answer"]);
    expect(act.querySelector(".tc-act-body")!.hidden).toBe(true);
    expect(label(h)).toStartWith("thought, 2 steps");
  });

  test("parts of one API message stay one bubble; an event seen twice shows once", async () => {
    const s = server();
    const h = await loadPage(html, s.route, at(A), WIDE);
    const part = (id: string, text: string) => ({ ...said(id, "bot", text), group: "g1" });
    s.events = [part("b1", "one"), part("b2", "two"), part("b1", "one"), said("u1", "user", "hi")];
    await h.runTimers();
    expect(bubbles(h)).toEqual(["hi", "one\n\ntwo"]);
  });

  test("a turn cut by a page boundary becomes one line again", async () => {
    const s = server();
    s.messages = [activity("act2", { from: 150, to: 200, steps: 2, thought: false, startedAt: NOW - 10_000, endedAt: NOW }), msg("b1", "bot", "done", { ts: NOW })];
    s.older = "150r";
    s.olderPage = [msg("u0", "user", "start", { ts: NOW - 60_000 }), activity("act1", { from: 100, to: 150, steps: 3, thought: true, startedAt: NOW - 60_000, endedAt: NOW - 10_000 })];
    const h = await loadPage(html, s.route, at(A), WIDE);
    expect(label(h)).toBe("2 steps, 10s");
    h.$("chat-topic-older").querySelector(".tc-older-btn")!.click();
    await h.flush();
    expect(acts(h).length).toBe(1);
    expect(label(h)).toStartWith("thought, 5 steps, 1m");
    acts(h)[0].querySelector(".tc-act-sum")!.click();
    await h.flush();
    expect(h.calls.pop()!.url).toContain("&from=100&to=200");
  });

  test("scrolled up: new messages do not move the reader, a button announces them", async () => {
    const s = server();
    const h = await loadPage(html, s.route, at(A), WIDE);
    const box = h.$("chat-topic-scroll");
    Object.assign(box, { scrollHeight: 2000, clientHeight: 500, scrollTop: 1500 });
    box.dispatch("scroll");
    s.events = [said("b1", "bot", "one")];
    await h.runTimers();
    expect(box.scrollTop).toBe(2000); // followed
    box.scrollTop = 300;
    box.dispatch("scroll");
    s.events = [said("u2", "user", "two")];
    await h.runTimers();
    expect(box.scrollTop).toBe(300);
    expect(h.$("chat-topic-new").hidden).toBe(false);
    h.$("chat-topic-new").click();
    expect(box.scrollTop).toBe(2000);
    expect(h.$("chat-topic-new").hidden).toBe(true);
  });
});

describe("message box", () => {
  test("Enter sends once and shows the message with its state until the transcript has it", async () => {
    const s = server();
    const h = await loadPage(html, s.route, at(A), WIDE);
    expect(h.$("chat-topic-form").hidden).toBe(false);
    type(h, "line one");
    expect(enter(h, { shiftKey: true }).defaultPrevented).toBe(false);
    expect(enter(h, { isComposing: true }).defaultPrevented).toBe(false);
    expect(s.posted).toEqual([]);
    expect(enter(h).defaultPrevented).toBe(true);
    enter(h); // a second Enter in the same moment
    h.$("chat-topic-form").dispatch("submit");
    expect(outbox(h)[0].querySelector(".tc-out-text")!.textContent).toBe("sending…");
    await h.flush();
    expect(s.posted.length).toBe(1);
    expect(s.posted[0]).toMatchObject({ key: A, text: "line one" });
    const id = s.posted[0].id;
    expect(id).toMatch(/^[0-9a-f-]{36}$/);
    expect(outbox(h)[0].querySelector(".tc-out-text")!.textContent).toBe("queued");
    s.sends = [{ id, state: "working", text: "line one", createdAt: NOW, notices: [] }];
    await h.runTimers();
    expect(outbox(h)[0].querySelector(".tc-out-text")!.textContent).toBe("working…");
    s.events = [said("u9", "user", "line one", { webId: id })];
    await h.runTimers();
    expect(outbox(h).length).toBe(0);
    expect(bubbles(h)).toEqual(["hi", "line one"]);
    expect(h.local.get("claudeclaw.chat.outbox")).toBe('{"items":[]}');
  });

  test("on a touch screen Enter is a new line; without permission to send there is no box", async () => {
    const s = server();
    const h = await loadPage(html, s.route, at(A), { media: ["pointer: coarse"] });
    type(h, "x");
    expect(enter(h).defaultPrevented).toBe(false);
    expect(s.posted).toEqual([]);
    s.canSend = false;
    await h.runTimers();
    expect(h.$("chat-topic-form").hidden).toBe(true);
  });

  test("a draft survives a topic switch and a reload, and belongs to its topic", async () => {
    const s = server();
    const h = await loadPage(html, s.route, at(A), WIDE);
    type(h, "half a thought");
    await h.go(at(B));
    expect(h.$("chat-topic-input").value).toBe("");
    type(h, "for B");
    await h.go(at(A));
    expect(h.$("chat-topic-input").value).toBe("half a thought");
    const again = await loadPage(html, s.route, at(B), { ...WIDE, local: h.local });
    expect(again.$("chat-topic-input").value).toBe("for B");
  });

  test("no answer: the text stays, and trying again reuses the id", async () => {
    const s = server();
    s.onSend = () => ({ networkError: true });
    const h = await loadPage(html, s.route, at(A), WIDE);
    type(h, "precious");
    enter(h);
    await h.flush();
    expect(outbox(h)[0].textContent).toContain("precious");
    expect(outbox(h)[0].textContent).toContain("No answer from the server");
    // Still there after a reload.
    const again = await loadPage(html, s.route, at(A), { ...WIDE, local: h.local });
    expect(outbox(again)[0].textContent).toContain("precious");
    s.onSend = (b) => ({ status: 202, body: { ok: true, send: { id: b.id, state: "working", text: b.text, createdAt: NOW, notices: [] } } });
    press(again, "Try again");
    await again.flush();
    expect(s.posted.length).toBe(2);
    expect(s.posted[1].id).toBe(s.posted[0].id);
    expect(outbox(again)[0].textContent).toContain("working…");
  });

  test("busy and failed: definite refusals retry as a new message, or go back to the box", async () => {
    const s = server();
    s.onSend = (b) => ({ status: 409, body: { ok: false, error: "busy", send: { id: b.id, state: "busy", error: "Still working.", text: b.text, createdAt: NOW, notices: [] } } });
    const h = await loadPage(html, s.route, at(A), WIDE);
    type(h, "now");
    enter(h);
    await h.flush();
    expect(outbox(h)[0].textContent).toContain("Not sent. Still working.");
    press(h, "Try again");
    await h.flush();
    expect(s.posted[1].id).not.toBe(s.posted[0].id);
    type(h, "typed since");
    press(h, "Edit");
    expect(outbox(h).length).toBe(0);
    expect(h.$("chat-topic-input").value).toBe("typed since\nnow");
  });

  test("a turn that failed later is not called unsent", async () => {
    const s = server();
    const h = await loadPage(html, s.route, at(A), WIDE);
    type(h, "go");
    enter(h);
    await h.flush();
    s.sends = [{ id: s.posted[0].id, state: "failed", accepted: true, error: "Error (exit 3)", text: "go", createdAt: NOW, notices: [] }];
    await h.runTimers();
    expect(outbox(h)[0].querySelector(".tc-out-text")!.textContent).toBe("Error (exit 3)");
  });

  test("a command's answer is shown in the chat, once", async () => {
    const s = server();
    const h = await loadPage(html, s.route, at(A), WIDE);
    type(h, "/status");
    enter(h);
    await h.flush();
    s.sends = [{ id: s.posted[0].id, state: "done", text: "/status", createdAt: NOW, notices: ["All good"] }];
    await h.runTimers();
    await h.runTimers();
    expect(bubbles(h)).toEqual(["hi", "/status", "All good"]);
    expect(outbox(h).length).toBe(0);
  });

  test("after /reset the old session's messages do not come back", async () => {
    const s = server();
    const h = await loadPage(html, s.route, at(A), WIDE);
    const old = { id: crypto.randomUUID(), state: "done", text: "alpha", createdAt: NOW - 50_000, notices: [], reply: "echo alpha" };
    const reset = { id: crypto.randomUUID(), state: "done", text: "/reset", createdAt: NOW - 40_000, notices: ["Session reset."] };
    s.events = [said("u5", "user", "alpha", { webId: old.id, ts: NOW - 50_000 }), said("b5", "bot", "echo alpha", { ts: NOW - 49_000 })];
    s.sends = [old];
    await h.runTimers();
    expect(bubbles(h)).toEqual(["hi", "alpha", "echo alpha"]);
    Object.assign(s, { reset: true, session: null, messages: [], sends: [old, reset] });
    for (let i = 0; i < 5; i++) await h.runTimers();
    expect(bubbles(h)).toEqual(["/reset", "Session reset."]);
    Object.assign(s, { session: "22222222-2222-4222-8222-222222222222", messages: [msg("u6", "user", "beta"), msg("b6", "bot", "echo beta")] });
    await h.runTimers();
    s.reset = false;
    for (let i = 0; i < 5; i++) await h.runTimers();
    expect(bubbles(h)).toEqual(["beta", "echo beta"]);
    // The same after a reload.
    const again = await loadPage(html, s.route, at(A), { ...WIDE, local: h.local });
    for (let i = 0; i < 5; i++) await again.runTimers();
    expect(bubbles(again)).toEqual(["beta", "echo beta"]);
  });

  test("a finished message that never reaches the transcript is shown with its reply", async () => {
    const s = server();
    const h = await loadPage(html, s.route, at(A), WIDE);
    s.sends = [{ id: crypto.randomUUID(), state: "done", text: "lost?", createdAt: NOW + 10, notices: [], reply: "no" }];
    for (let i = 0; i < 4; i++) await h.runTimers();
    expect(bubbles(h)).toEqual(["hi", "lost?", "no"]);
  });

  test("too long a message is refused in place", async () => {
    const s = server();
    const h = await loadPage(html, s.route, at(A), WIDE);
    type(h, "x".repeat(20_001));
    enter(h);
    expect(s.posted).toEqual([]);
    expect(h.$("chat-topic-form-error").textContent).toBe(
      "Too long: 20001 characters, at most 20000 fit in one message. Send it as a file in Telegram instead.");
    expect(h.$("chat-topic-input").value.length).toBe(20_001);
  });

  test("a message exactly at the limit is sent whole", async () => {
    const s = server();
    const h = await loadPage(html, s.route, at(A), WIDE);
    const text = "я".repeat(20_000);
    type(h, text);
    enter(h);
    expect(s.posted.length).toBe(1);
    expect(JSON.stringify(s.posted)).toContain(text);
  });
});

describe("Stop and cancel", () => {
  const REF = RUN[0].ref;
  const LIVE = [{ ...RUN[0], canStop: true }];
  const wait = (id: string, text: string, over: Record<string, unknown> = {}) => ({ id, automatic: false, sender: "olive", text, attachments: [], at: NOW, ...over });
  const cross = (h: H, i: number) => outbox(h)[i].querySelector(".tc-out-cancel");
  const says = (h: H) => h.$("chat-topic-turn-text").textContent;
  const stopButton = (h: H) => h.$("chat-topic-stop") as any;
  const input = (h: H) => h.$("chat-topic-input");

  test("no button without a turn that can be stopped; waiting messages are listed in order, automatic ones without ✕", async () => {
    const s = server();
    const h = await loadPage(html, s.route, at(A), WIDE);
    expect(h.$("chat-topic-turnbar").hidden).toBe(true);
    s.runs = RUN; // e.g. a compaction
    await h.runTimers();
    expect(stopButton(h).hidden).toBe(true);
    s.runs = LIVE;
    s.waiting = [
      wait("w1", "mine"), wait("w2", "longjob wake: x", { automatic: true, label: "Longjob wake", sender: undefined }),
      wait("w3", "", { sender: "gus", attachments: ["2 images"] }),
    ];
    await h.runTimers();
    expect([h.$("chat-topic-turnbar").hidden, stopButton(h).hidden, stopButton(h).disabled, says(h)]).toEqual([false, false, false, "Working…"]);
    expect(outbox(h).map((r) => r.querySelector(".tc-out-text")!.textContent)).toEqual(["queued", "queued, automatic", "queued"]);
    expect(outbox(h).map((_, i) => cross(h, i) !== null)).toEqual([true, false, true]);
    expect(outbox(h)[1].textContent).toContain("Longjob wake");
    expect(outbox(h)[2].textContent).toContain("gus");
    expect(outbox(h)[2].textContent).toContain("2 images");
  });

  test("Stop: one request for that run, texts above the draft, 'Stopped.' once the run is gone", async () => {
    const s = server();
    s.runs = LIVE;
    s.waiting = [wait("w1", "one"), wait("w2", "wake", { automatic: true, label: "Longjob wake" }), wait("w3", "two")];
    s.onControl = () => ({ status: 200, body: { ok: true, result: "stopping", cancelled: 2, texts: ["one", "two\nlines"] } });
    const h = await loadPage(html, s.route, at(A), WIDE);
    type(h, "my draft\n");
    stopButton(h).click();
    stopButton(h).click();
    expect([says(h), stopButton(h).disabled]).toEqual(["Stopping…", true]);
    await h.flush();
    expect(s.controls.map((c) => [c.path, c.body.key, c.body.run])).toEqual([["stop", A, REF]]);
    expect(input(h).value).toBe("one\n\ntwo\nlines\n\nmy draft\n");
    expect(JSON.parse(h.local.get("claudeclaw.chat.drafts")!)[A]).toBe(input(h).value);
    expect(outbox(h).length).toBe(1); // the automatic one
    await h.runTimers(); // still ending; an answer from before the Stop does not bring messages back
    expect(outbox(h).length).toBe(1);
    expect([says(h), stopButton(h).disabled]).toEqual(["Stopping…", true]);
    s.runs = [];
    s.waiting = [];
    s.events = [{ id: "main:st", kind: "message", ts: NOW, message: { id: "st", role: "system", text: "Stopped", ts: NOW } }];
    await h.runTimers();
    expect([says(h), stopButton(h).hidden]).toEqual(["Stopped. 2 waiting messages cancelled.", true]);
    expect(h.$("chat-topic-messages").textContent).toContain("Stopped");
    expect(input(h).value).toBe("one\n\ntwo\nlines\n\nmy draft\n");
  });

  test("Stop for a turn that has just ended says that nothing happened", async () => {
    const s = server();
    s.runs = LIVE;
    s.waiting = [wait("w1", "one")];
    s.onControl = () => ({ status: 200, body: { ok: true, result: "ended", cancelled: 0, texts: [] } });
    const h = await loadPage(html, s.route, at(A), WIDE);
    stopButton(h).click();
    await h.flush();
    expect(says(h)).toBe("That turn had already ended. Nothing was stopped or cancelled.");
    expect(outbox(h).length).toBe(1);
    expect(input(h).value).toBe("");
  });

  test("a lost answer is asked for again with the same id, and the texts arrive once, also with another chat open", async () => {
    const s = server();
    s.runs = LIVE;
    s.onControl = () => ({ networkError: true });
    const h = await loadPage(html, s.route, at(A), WIDE);
    type(h, "draft A");
    stopButton(h).click();
    await h.flush();
    expect(says(h)).toBe("No answer from the server. Trying again…");
    await h.go(at(B));
    type(h, "draft B");
    s.onControl = () => ({ status: 200, body: { ok: true, result: "stopping", cancelled: 1, texts: ["mine"] } });
    await h.runTimers();
    expect(s.controls.length).toBe(2);
    expect(s.controls[1].body.id).toBe(s.controls[0].body.id);
    expect(input(h).value).toBe("draft B");
    await h.go(at(A));
    expect(input(h).value).toBe("mine\n\ndraft A");
  });

  test("✕ cancels one message; one from this page also leaves the outbox and does not come back", async () => {
    const s = server();
    s.runs = LIVE;
    const h = await loadPage(html, s.route, at(A), WIDE);
    type(h, "typed here");
    enter(h);
    await h.flush();
    const id = s.posted[0].id;
    s.sends = [{ id, state: "queued", text: "typed here", createdAt: NOW, notices: [] }];
    s.waiting = [wait("w0", "from the phone"), wait("w1", "typed here", { webId: id })];
    await h.runTimers();
    expect(outbox(h).length).toBe(2); // in its place in the queue, once
    s.onControl = () => ({ status: 200, body: { ok: true, result: "cancelled", texts: ["typed here"] } });
    cross(h, 1)!.click();
    expect(outbox(h)[1].textContent).toContain("cancelling…");
    await h.flush();
    expect(s.controls[0]).toMatchObject({ path: "cancel", body: { key: A, entry: "w1" } });
    expect(input(h).value).toBe("typed here");
    s.sends = [{ id, state: "cancelled", text: "typed here", createdAt: NOW, notices: [] }];
    s.waiting = [wait("w0", "from the phone")];
    await h.runTimers();
    expect(outbox(h).map((r) => r.querySelector(".tc-text")!.textContent)).toEqual(["from the phone"]);
    expect(bubbles(h)).toEqual(["hi"]);
    expect(h.local.get("claudeclaw.chat.outbox")).toBe('{"items":[]}');
  });

  test("✕ on a message that has just started says so and offers Stop for that run", async () => {
    const s = server();
    s.waiting = [wait("w1", "one")];
    const h = await loadPage(html, s.route, at(A), WIDE);
    s.onControl = () => ({ status: 200, body: { ok: true, result: "started", texts: [], run: REF } });
    s.runs = LIVE;
    s.waiting = [];
    cross(h, 0)!.click();
    await h.flush();
    expect(says(h)).toBe("Too late to cancel: this message has just started. You can stop it.");
    expect([stopButton(h).hidden, stopButton(h).disabled]).toEqual([false, false]);
    stopButton(h).click();
    await h.flush();
    expect(s.controls[1]).toMatchObject({ path: "stop", body: { run: REF } });
  });

  test("a turn stopped before its message reached the transcript is shown as stopped", async () => {
    const s = server();
    const h = await loadPage(html, s.route, at(A), WIDE);
    s.sends = [{ id: "33333333-3333-4333-8333-333333333333", state: "stopped", text: "early", createdAt: NOW, notices: [] }];
    for (let i = 0; i < 4; i++) await h.runTimers();
    expect(bubbles(h)).toEqual(["hi", "early", "Stopped."]);
  });
});
