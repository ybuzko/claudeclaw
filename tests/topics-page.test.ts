import { describe, expect, test } from "bun:test";
import { htmlPage } from "../src/ui/page/template";
import { FakeElement, loadPage, type FakeRoute, type PageHarness } from "./helpers/fakeDom";

const html = htmlPage();

function between(startMarker: string, endMarker: string): string {
  const start = html.indexOf(startMarker);
  const end = html.indexOf(endMarker, start + 1);
  expect(start).toBeGreaterThan(-1);
  expect(end).toBeGreaterThan(start);
  return html.slice(start, end);
}

function inlineScript(): string {
  return html.slice(html.lastIndexOf("<script>") + "<script>".length, html.lastIndexOf("</script>"));
}

function chatsScript(): string {
  const script = inlineScript();
  const start = script.indexOf("// ── Chats (topic list + open topic) ──");
  const end = script.indexOf("// ── Live (read-only view of running work) ──");
  expect(start).toBeGreaterThan(-1);
  expect(end).toBeGreaterThan(start);
  return script.slice(start, end);
}

// ---------------------------------------------------------------------------
// Markup and script text
// ---------------------------------------------------------------------------

describe("Chats page markup", () => {
  test("Live is the tab that is active when the page is served", () => {
    expect(html).toMatch(/<button class="tab-btn tab-btn-active" id="tab-live"[^>]*aria-selected="true"/);
    for (const id of ["tab-dashboard", "tab-chat", "tab-usage"]) {
      const tag = new RegExp(`<button[^>]*id="${id}"[^>]*>`).exec(html)?.[0] ?? "";
      expect(tag).toContain('aria-selected="false"');
      expect(tag).not.toContain("tab-btn-active");
    }
    expect(html).toMatch(/<div id="live-panel" class="live-panel">/);
    expect(html).toMatch(/<div id="dashboard-panel" hidden>/);
    expect(html).toMatch(/<div id="usage-panel" hidden>/);
    expect(html).toMatch(/<div id="chat-panel" class="chat-panel" hidden>/);
  });

  test("chat panel has the list, topic and web chat containers the script looks up", () => {
    const panel = html.slice(html.indexOf('<div id="chat-panel"'), html.indexOf("</main>"));
    for (const id of [
      "chat-list-view",
      "chat-list",
      "chat-list-error",
      "chat-topic-view",
      "chat-topic-back",
      "chat-topic-title",
      "chat-topic-subtitle",
      "chat-topic-run",
      "chat-topic-jobs",
      "chat-topic-jobs-sum",
      "chat-topic-jobs-list",
      "chat-topic-older",
      "chat-topic-messages",
      "chat-topic-status",
      "chat-topic-new",
      "chat-web-view",
      "chat-web-back",
      "chat-messages",
      "chat-form",
      "chat-input",
      "chat-send",
    ]) {
      expect(panel).toContain(`id="${id}"`);
    }
  });

  test("the topic view has one message box, hidden until the topic allows sending, and no inline handlers", () => {
    const view = between('<div id="chat-topic-view"', '<div id="chat-web-view"');
    expect(view).toMatch(/<form[^>]*id="chat-topic-form"[^>]*\bhidden>/);
    expect(view.match(/<(form|input|textarea|select)\b/gi)).toEqual(["<form", "<textarea"]);
    expect(view).not.toMatch(/\son[a-z]+\s*=/i);
    expect(view).not.toMatch(/javascript:/i);
    const buttons = view.match(/<button\b[^>]*>/g) ?? [];
    expect(buttons.map((b) => /id="([^"]*)"/.exec(b)?.[1])).toEqual(["chat-topic-new", "chat-topic-stop", "chat-topic-send"]);
    // Same for the list.
    const list = between('<div id="chat-list-view"', '<div id="chat-topic-view"');
    expect(list).not.toMatch(/<(form|input|textarea|select|button)\b/i);
  });

  test("the web chat keeps its composer, outside the topic view", () => {
    const web = html.slice(html.indexOf('<div id="chat-web-view"'), html.indexOf("</main>"));
    expect(web).toContain('id="chat-form"');
    expect(web).toContain('id="chat-input"');
    expect(web).toContain('id="chat-send"');
  });

  test("the old session sidebar is gone from the markup and the script", () => {
    for (const id of ["chat-sidebar", "session-list", "new-session-btn", "load-more-btn", "chat-history-banner"]) {
      expect(html).not.toContain(`id="${id}"`);
    }
    const script = inlineScript();
    expect(script).not.toContain("/api/sessions");
    expect(script).not.toMatch(/\b(loadSessions|browseSession|loadBrowseMessages)\b/);
  });

  test("chats script only uses the topic endpoints, writes only through send, stop and cancel, and never builds HTML from data", () => {
    const chats = chatsScript();
    expect(chats).toContain('fetch("/api/topics")');
    expect(chats).toContain('"/api/topics/messages?key=" + encodeURIComponent(');
    expect(chats).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML|document\.write/);
    expect(chats.match(/method\s*:\s*"\w+"/g)).toEqual(['method: "POST"', 'method: "POST"']);
    expect(chats).toMatch(/fetch\("\/api\/topics\/send", \{\s*method: "POST"/);
    const endpoints = chats.match(/"\/api\/[^"?]*/g) ?? [];
    expect(new Set(endpoints)).toEqual(new Set(['"/api/topics', '"/api/topics/messages', '"/api/topics/activity', '"/api/topics/send', '"/api/topics/stop', '"/api/topics/cancel']));
  });

  test("nothing client-side rebuilds a 'topic <id>' title", () => {
    const script = inlineScript();
    expect(script).not.toMatch(/["']topic ["']\s*\+/i);
    expect(script).not.toMatch(/threadId/);
  });
});

// ---------------------------------------------------------------------------
// The script, executed against a fake DOM
// ---------------------------------------------------------------------------

const HOSTILE = `<img src=x onerror="globalThis.__xss=1"></script><script>globalThis.__xss=2</script>"'>`;
const NOW = Date.now();
const SESSION = "11111111-1111-4111-8111-111111111111";
const KEY = "tg:-100123:7";

function topic(over: Record<string, unknown>): Record<string, unknown> {
  return {
    key: KEY,
    kind: "telegram-topic",
    title: "Topic 7",
    subtitle: "Telegram · topic 7",
    named: false,
    hasTranscript: true,
    lastActiveAt: NOW - 60_000,
    turnCount: 3,
    preview: { role: "user", text: "hello" },
    runs: [],
    longjobs: { running: [], finished: [] },
    busy: false,
    ...over,
  };
}

function job(name: string, over: Record<string, unknown> = {}): Record<string, unknown> {
  return { ref: "lj:" + name, name, state: "running", startedAt: NOW - 5000, model: "m", cwd: "/w", ...over };
}

function msg(id: string, role: string, text: string, over: Record<string, unknown> = {}): Record<string, unknown> {
  return { id, role, text, ts: NOW - 1000, ...over };
}

function page(messages: unknown[], over: Record<string, unknown> = {}) {
  return {
    body: {
      ok: true,
      key: KEY,
      title: "Topic 7",
      subtitle: "Telegram · topic 7",
      kind: "telegram-topic",
      session: SESSION,
      messages,
      older: null,
      runs: [],
      longjobs: { running: [], finished: [] },
      busy: false,
      ...over,
    },
  };
}

const LIVE_EMPTY = { body: { ok: true, now: NOW, runs: [], longjobs: { available: true, running: [], finished: [] } } };

function routes(extra: FakeRoute): FakeRoute {
  return (url, call) => {
    const hit = extra(url, call);
    if (hit) return hit;
    if (url.pathname === "/api/live") return LIVE_EMPTY;
    if (url.pathname === "/api/topics") return { body: { ok: true, now: NOW, topics: [] } };
    if (url.pathname === "/api/usage") return { body: [] };
    return { body: {} };
  };
}

function texts(el: FakeElement, selector: string): string[] {
  return el.querySelectorAll(selector).map((n) => n.textContent);
}

function expectNoHtmlSink(h: PageHarness) {
  // The fake DOM records every innerHTML assignment instead of parsing it.
  for (const written of h.doc.innerHtmlWrites) {
    expect(written).not.toContain("onerror");
    expect(written).not.toContain("__xss");
  }
  for (const tag of h.doc.createdTags) expect(["img", "script", "iframe", "svg", "object"]).not.toContain(tag);
  expect((globalThis as any).__xss).toBeUndefined();
}

describe("Chats page script (fake DOM)", () => {
  test("opens on Live and starts its polling; a deep link still wins", async () => {
    const h = await loadPage(html, routes(() => undefined));
    expect(h.$("tab-live").classList.contains("tab-btn-active")).toBe(true);
    expect(h.$("tab-live").getAttribute("aria-selected")).toBe("true");
    expect(h.$("live-panel").hidden).toBe(false);
    expect(h.$("dashboard-panel").hidden).toBe(true);
    expect(h.$("chat-panel").hidden).toBe(true);
    expect(h.doc.body.classList.contains("live-active")).toBe(true);
    expect(h.calls.some((c) => c.url === "/api/live")).toBe(true);
    expect(h.calls.some((c) => c.url.startsWith("/api/topics"))).toBe(false);

    const deep = await loadPage(html, routes(() => undefined), "#chat");
    expect(deep.$("tab-chat").getAttribute("aria-selected")).toBe("true");
    expect(deep.$("tab-live").getAttribute("aria-selected")).toBe("false");
    expect(deep.$("chat-panel").hidden).toBe(false);
    expect(deep.$("live-panel").hidden).toBe(true);
    expect(deep.calls.some((c) => c.url === "/api/topics")).toBe(true);

    const dash = await loadPage(html, routes(() => undefined), "#dashboard");
    expect(dash.$("tab-dashboard").getAttribute("aria-selected")).toBe("true");
    expect(dash.$("dashboard-panel").hidden).toBe(false);
    expect(dash.doc.body.classList.contains("live-active")).toBe(false);
  });

  test("tab buttons route through the hash and back returns to the previous tab", async () => {
    const h = await loadPage(html, routes(() => undefined));
    h.$("tab-chat").click();
    await h.flush();
    expect(h.location.hash).toBe("#chat");
    expect(h.$("chat-panel").hidden).toBe(false);
    expect(h.$("live-panel").hidden).toBe(true);
    h.$("tab-usage").click();
    await h.flush();
    expect(h.location.hash).toBe("#usage");
    expect(h.$("usage-panel").hidden).toBe(false);
    await h.back();
    expect(h.location.hash).toBe("#chat");
    expect(h.$("tab-chat").getAttribute("aria-selected")).toBe("true");
    h.$("tab-live").click();
    await h.flush();
    expect(h.location.hash).toBe("#live");
    expect(h.$("live-panel").hidden).toBe(false);
  });

  test("topic list: groups, busy badges, orphans behind a toggle, web chat always present", async () => {
    const topics = [
      topic({ key: "tg:-100123:7", title: "Named Topic", named: true, busy: true, runs: [{ ref: "run:" + SESSION, title: "x", startedAt: NOW }] }),
      topic({ key: "session:" + SESSION, kind: "other", title: "Session 11111111", subtitle: "Untracked transcript" }),
      topic({ key: "tg:-100123:8", title: "Topic 8", busy: true, longjobs: { running: [job("a")], finished: [] }, preview: { role: "injected", text: "wake text" } }),
      topic({ key: "paperclip:BOOK", kind: "paperclip", title: "Paperclip · BOOK", subtitle: "Paperclip" }),
      topic({ key: "tg:-100123", kind: "telegram-chat", title: "General chat", preview: null }),
    ];
    const h = await loadPage(html, routes((url) => (url.pathname === "/api/topics" ? { body: { ok: true, now: NOW, topics } } : undefined)), "#chat");
    const list = h.$("chat-list");
    expect(h.$("chat-list-view").hidden).toBe(false);
    expect(h.$("chat-topic-view").hidden).toBe(true);
    expect(h.$("chat-web-view").hidden).toBe(true);
    expect(texts(list, ".tc-group-title")).toEqual(["Telegram", "Other sessions"]);
    // Telegram first in server order, then web + the rest; the orphan stays hidden.
    expect(list.querySelectorAll(".tc-row").map((r) => r.href)).toEqual([
      "#chat/" + encodeURIComponent("tg:-100123:7"),
      "#chat/" + encodeURIComponent("tg:-100123:8"),
      "#chat/" + encodeURIComponent("tg:-100123"),
      "#chat/web",
      "#chat/" + encodeURIComponent("paperclip:BOOK"),
    ]);
    const rows = list.querySelectorAll(".tc-row");
    expect(texts(rows[0], ".tc-row-title")).toEqual(["Named Topic"]);
    expect(texts(rows[0], ".tc-busy")).toEqual(["running"]);
    expect(texts(rows[1], ".tc-busy")).toEqual(["longjob"]);
    expect(rows[1].querySelector(".tc-row-preview")!.textContent).toBe("⚙ wake: wake text");
    expect(rows[0].querySelector(".tc-row-preview")!.textContent).toBe("You: hello");
    expect(rows[2].querySelector(".tc-busy")).toBeNull();
    expect(rows[2].querySelector(".tc-row-preview")!.textContent).toBe("No messages yet");
    expect(rows[3].querySelector(".tc-row-title")!.textContent).toBe("Web chat");

    const toggle = list.querySelector(".tc-toggle")!;
    expect(toggle.textContent).toBe("Show 1 older session");
    const firstRow = rows[0];
    toggle.click();
    expect(list.querySelectorAll(".tc-row").length).toBe(6);
    expect(list.querySelector(".tc-toggle")!.textContent).toBe("Hide older sessions");
    // Unchanged rows keep their element across re-renders and polls (no flicker, focus kept).
    expect(list.querySelectorAll(".tc-row")[0]).toBe(firstRow);
    await h.runTimers();
    expect(h.calls.filter((c) => c.url === "/api/topics").length).toBe(2);
    expect(list.querySelectorAll(".tc-row")[0]).toBe(firstRow);
    expect(list.querySelectorAll(".tc-row").length).toBe(6);
  });

  test("topic list: empty and failing states", async () => {
    const empty = await loadPage(html, routes(() => undefined), "#chat");
    const list = empty.$("chat-list");
    expect(list.querySelectorAll(".tc-row").map((r) => r.href)).toEqual(["#chat/web"]);
    expect(texts(list, ".tc-group-title")).toEqual(["Sessions"]);
    expect(texts(list, ".live-empty")[0]).toContain("No conversations yet");

    const failing = await loadPage(html, routes((url) => (url.pathname === "/api/topics" ? { status: 500, body: { ok: false, error: "topic list failed" } } : undefined)), "#chat");
    expect(failing.$("chat-list-error").hidden).toBe(false);
    expect(failing.$("chat-list-error").textContent).toContain("Could not refresh");
  });

  test("hostile strings from the API are rendered as text everywhere", async () => {
    delete (globalThis as any).__xss;
    const hostileJob = job("a", { name: HOSTILE, model: HOSTILE, threadTitle: HOSTILE, topicKey: KEY });
    const hostileTopic = topic({
      title: HOSTILE,
      subtitle: HOSTILE,
      preview: { role: "user", text: HOSTILE },
      busy: true,
      runs: [{ ref: 'run:"><img src=x onerror=1>', title: HOSTILE, startedAt: NOW }],
      longjobs: { running: [hostileJob], finished: [job("b", { name: HOSTILE, state: "exited", exitCode: 1, finishedAt: NOW })] },
    });
    const fence = String.fromCharCode(96, 96, 96);
    const messages = ["user", "bot", "injected", "system", HOSTILE].map((role, i) =>
      msg("m" + i, role, HOSTILE + "\n" + fence + "\n" + HOSTILE + "\n" + fence, {
        sender: HOSTILE,
        label: HOSTILE,
        replyTo: { who: HOSTILE, text: HOSTILE },
        attachments: [HOSTILE, "javascript:alert(1)"],
        reaction: HOSTILE,
        truncated: true,
      }),
    );
    const h = await loadPage(
      html,
      routes((url) => {
        if (url.pathname === "/api/topics") return { body: { ok: true, now: NOW, topics: [hostileTopic] } };
        if (url.pathname === "/api/topics/messages") return page(messages, { title: HOSTILE, subtitle: HOSTILE, runs: hostileTopic.runs, longjobs: hostileTopic.longjobs });
        if (url.pathname === "/api/live") return { body: { ok: true, now: NOW, runs: [], longjobs: { available: true, running: [hostileJob], finished: [] } } };
        return undefined;
      }),
    );
    // Live: the topic chip of a longjob card.
    expect(texts(h.$("live-running"), ".live-entry-topic")).toEqual(["→ " + HOSTILE]);
    await h.go("#chat");
    const row = h.$("chat-list").querySelector(".tc-row")!;
    expect(row.querySelector(".tc-row-title")!.textContent).toBe(HOSTILE);
    expect(row.querySelector(".tc-row-preview")!.textContent).toContain(HOSTILE);

    await h.go("#chat/" + encodeURIComponent(KEY));
    expect(h.$("chat-topic-title").textContent).toBe(HOSTILE);
    expect(h.$("chat-topic-subtitle").textContent).toBe(HOSTILE);
    const rendered = h.$("chat-topic-messages").querySelectorAll(".tc-msg");
    expect(rendered.length).toBe(5);
    for (const m of rendered) expect(m.textContent).toContain(HOSTILE);
    expect(rendered[0].querySelector(".tc-sender")!.textContent).toBe(HOSTILE);
    expect(rendered[0].querySelector(".tc-quote-who")!.textContent).toBe(HOSTILE);
    expect(texts(rendered[0], ".tc-chip")).toEqual(["📎 " + HOSTILE, "📎 javascript:alert(1)"]);
    expect(rendered[1].querySelector(".tc-code")!.textContent).toBe(HOSTILE);
    expect(rendered[2].querySelector(".tc-inj-label")!.textContent).toBe("⚙ " + HOSTILE);
    expect(texts(h.$("chat-topic-jobs-list"), ".live-entry-title")).toEqual([HOSTILE, HOSTILE]);
    // Data only reaches a URL percent-encoded, behind "#".
    const hrefs = h.$("chat-panel").querySelectorAll("a").map((a) => a.href);
    expect(hrefs.length).toBeGreaterThan(4);
    for (const href of hrefs) expect(href).toMatch(/^#(live|chat)(\/[A-Za-z0-9%_.!~*'()-]*)*$/);
    expect(h.$("chat-topic-run").href).toBe("#live/" + encodeURIComponent('run:"><img src=x onerror=1>'));
    expectNoHtmlSink(h);
  });

  test("topic view: roles, extras, collapsed wakes, header activity; requests are GET with an encoded key", async () => {
    const longWake = Array.from({ length: 30 }, (_, i) => "wake line " + i).join("\n");
    const messages = [
      msg("a", "user", "question", { sender: "alice", replyTo: { who: "Bot", text: "earlier" }, attachments: ["photo.jpg"], ts: NOW - 86_400_000 * 3 }),
      msg("b", "bot", "answer", { reaction: "👀", truncated: true, ts: NOW - 86_400_000 * 3 + 1000 }),
      msg("c", "injected", longWake, { label: "Longjob wake" }),
      msg("d", "system", "Context compacted"),
    ];
    const activity = {
      runs: [{ ref: "run:" + SESSION, title: "t", startedAt: NOW - 3000 }],
      longjobs: { running: [job("build")], finished: [job("old", { state: "exited", exitCode: 2, finishedAt: NOW - 1000 })] },
      busy: true,
    };
    const h = await loadPage(html, routes((url) => (url.pathname === "/api/topics/messages" ? page(messages, { older: "cur1", ...activity }) : undefined)), "#chat/" + encodeURIComponent(KEY));
    expect(h.$("chat-topic-view").hidden).toBe(false);
    expect(h.$("chat-list-view").hidden).toBe(true);
    expect(h.$("chat-web-view").hidden).toBe(true);
    const first = h.calls.find((c) => c.url.startsWith("/api/topics/messages"))!;
    expect(first.url).toBe("/api/topics/messages?key=" + encodeURIComponent(KEY) + "&limit=30");
    for (const c of h.calls) expect(c.init?.method).toBeUndefined();

    const box = h.$("chat-topic-messages");
    const rows = box.querySelectorAll(".tc-msg");
    expect(rows.map((r) => r.className)).toEqual(["tc-msg tc-msg-user", "tc-msg tc-msg-bot", "tc-msg tc-msg-injected", "tc-msg tc-msg-system"]);
    expect(box.querySelectorAll(".tc-day").length).toBe(2);
    expect(rows[0].querySelector(".tc-sender")!.textContent).toBe("alice");
    expect(rows[0].querySelector(".tc-quote")!.textContent).toBe("Botearlier");
    expect(texts(rows[0], ".tc-chip")).toEqual(["📎 photo.jpg"]);
    expect(rows[1].querySelector(".tc-reaction")!.textContent).toBe("reacted 👀");
    expect(rows[1].querySelector(".tc-trunc")!.textContent).toBe("(truncated)");
    expect(rows[3].textContent).toBe("Context compacted");
    // The long wake is collapsed until asked for.
    const wake = rows[2];
    expect(wake.querySelector(".tc-inj-label")!.textContent).toBe("⚙ Longjob wake");
    expect(wake.querySelector(".tc-text")!.textContent).not.toContain("wake line 10");
    const more = wake.querySelector(".tc-more")!;
    expect(more.textContent).toBe("show more (30 lines)");
    expect(more.getAttribute("aria-expanded")).toBe("false");
    more.click();
    expect(wake.querySelector(".tc-text")!.textContent).toBe(longWake);
    expect(more.getAttribute("aria-expanded")).toBe("true");

    // Header: run banner and longjobs, both pointing at the existing Live detail routes.
    const run = h.$("chat-topic-run");
    expect(run.hidden).toBe(false);
    expect(run.textContent).toContain("Run in progress");
    expect(run.textContent).toContain("Open in Live");
    expect(run.href).toBe("#live/" + encodeURIComponent("run:" + SESSION));
    expect(h.$("chat-topic-jobs").hidden).toBe(false);
    expect(h.$("chat-topic-jobs-sum").textContent).toContain("1 running · 1 finished");
    const jobs = h.$("chat-topic-jobs-list").querySelectorAll("a");
    expect(jobs.map((a) => a.href)).toEqual(["#live/" + encodeURIComponent("lj:build"), "#live/" + encodeURIComponent("lj:old")]);
    expect(jobs[1].querySelector(".live-exit")!.textContent).toBe("exit 2");
    expect(jobs[1].querySelector(".live-exit")!.classList.contains("live-exit-bad")).toBe(true);
    expect(h.$("chat-topic-older").querySelector(".tc-older-btn")!.textContent).toBe("Load older messages");

    // A longjob opens its Live detail; back returns to the same, still loaded topic.
    const fetchesBefore = h.calls.filter((c) => c.url.startsWith("/api/topics/messages")).length;
    jobs[0].click();
    await h.go(jobs[0].href);
    expect(h.$("tab-live").getAttribute("aria-selected")).toBe("true");
    expect(h.$("live-detail-view").hidden).toBe(false);
    expect(h.calls.some((c) => c.url.startsWith("/api/live/transcript?ref=" + encodeURIComponent("lj:build")))).toBe(true);
    await h.back();
    expect(h.location.hash).toBe("#chat/" + encodeURIComponent(KEY));
    expect(h.$("tab-chat").getAttribute("aria-selected")).toBe("true");
    expect(h.$("chat-topic-view").hidden).toBe(false);
    expect(box.querySelectorAll(".tc-msg")[2]).toBe(wake);
    expect(h.calls.filter((c) => c.url.startsWith("/api/topics/messages")).length).toBe(fetchesBefore + 1);
  });

  test("older history: cursor + session are sent, pages are prepended in order, the start is marked", async () => {
    const seen: string[] = [];
    const h = await loadPage(
      html,
      routes((url) => {
        if (url.pathname !== "/api/topics/messages") return undefined;
        seen.push(url.search);
        const before = url.searchParams.get("before");
        if (!before) return page([msg("n1", "user", "new 1"), msg("n2", "bot", "new 2")], { older: "c1" });
        if (before === "c1") return page([msg("o1", "user", "old 1"), msg("o2", "bot", "old 2"), msg("n1", "user", "new 1")], { older: "c2" });
        return page([msg("s1", "user", "first ever")], { older: null });
      }),
      "#chat/" + encodeURIComponent(KEY),
    );
    const box = h.$("chat-topic-messages");
    const older = h.$("chat-topic-older");
    const ids = () => box.querySelectorAll(".tc-msg").map((m) => m.querySelector(".tc-text")!.textContent);
    expect(ids()).toEqual(["new 1", "new 2"]);
    older.querySelector(".tc-older-btn")!.click();
    await h.flush();
    expect(seen[1]).toBe("?key=" + encodeURIComponent(KEY) + "&limit=30&before=c1&session=" + SESSION);
    expect(ids()).toEqual(["old 1", "old 2", "new 1", "new 2"]);
    expect(older.querySelector(".tc-older-start")).toBeNull();
    older.querySelector(".tc-older-btn")!.click();
    await h.flush();
    expect(ids()).toEqual(["first ever", "old 1", "old 2", "new 1", "new 2"]);
    expect(older.querySelector(".tc-older-btn")).toBeNull();
    expect(older.querySelector(".tc-older-start")!.textContent).toBe("Start of history");
  });

  test("older history: empty pages are followed automatically, but only a bounded number of times", async () => {
    let olderCalls = 0;
    const h = await loadPage(
      html,
      routes((url) => {
        if (url.pathname !== "/api/topics/messages") return undefined;
        if (!url.searchParams.get("before")) return page([msg("n1", "user", "new 1")], { older: "c0" });
        olderCalls += 1;
        return page([], { older: "c" + olderCalls });
      }),
      "#chat/" + encodeURIComponent(KEY),
    );
    const older = h.$("chat-topic-older");
    older.querySelector(".tc-older-btn")!.click();
    await h.flush();
    expect(olderCalls).toBe(6);
    // It stops in a visible state the reader can continue from.
    expect(older.querySelector(".tc-older-note")!.textContent).toContain("Nothing to show");
    expect(older.querySelector(".tc-older-btn")!.textContent).toBe("Keep looking further back");
    older.querySelector(".tc-older-btn")!.click();
    await h.flush();
    expect(olderCalls).toBe(12);
    expect(h.calls[h.calls.length - 1].url).toContain("before=c11");
  });

  test("a reset answer to an older cursor replaces the view with the new session", async () => {
    const NEW_SESSION = "22222222-2222-4222-8222-222222222222";
    const h = await loadPage(
      html,
      routes((url) => {
        if (url.pathname !== "/api/topics/messages") return undefined;
        if (!url.searchParams.get("before")) return page([msg("n1", "user", "before reset")], { older: "c1" });
        return page([msg("r1", "user", "after reset")], { reset: true, session: NEW_SESSION, older: null });
      }),
      "#chat/" + encodeURIComponent(KEY),
    );
    h.$("chat-topic-older").querySelector(".tc-older-btn")!.click();
    await h.flush();
    expect(texts(h.$("chat-topic-messages"), ".tc-text")).toEqual(["after reset"]);
    expect(h.$("chat-topic-older").querySelector(".tc-older-start")!.textContent).toBe("Start of history");
  });

  test("polling appends only unseen messages and stops when the view is left", async () => {
    let events: unknown[] = [];
    const h = await loadPage(
      html,
      routes((url) => {
        if (url.pathname !== "/api/topics/messages") return undefined;
        if (!url.searchParams.get("after")) return page([msg("a", "user", "one")], { cursor: { m: 10 } });
        return page([], { messages: undefined, events, cursor: { m: 20 } });
      }),
      "#chat/" + encodeURIComponent(KEY),
    );
    const box = h.$("chat-topic-messages");
    const polls = () => h.calls.filter((c) => c.url.startsWith("/api/topics/messages")).length;
    expect(texts(box, ".tc-text")).toEqual(["one"]);
    const firstNode = box.querySelector(".tc-msg");
    events = [{ id: "main:b", kind: "message", ts: NOW, message: msg("b", "bot", "two") }];
    await h.runTimers();
    expect(polls()).toBe(2);
    // Only what is new is asked for.
    const follow = new URL(h.calls.filter((c) => c.url.startsWith("/api/topics/messages")).pop()!.url, "http://x").searchParams;
    expect(JSON.parse(follow.get("after")!)).toEqual({ m: 10 });
    expect(follow.get("session")).toBe(SESSION);
    expect(texts(box, ".tc-text")).toEqual(["one", "two"]);
    expect(box.querySelector(".tc-msg")).toBe(firstNode);
    await h.runTimers();
    expect(texts(box, ".tc-text")).toEqual(["one", "two"]);
    const before = polls();
    await h.go("#chat");
    await h.runTimers();
    await h.runTimers();
    expect(polls()).toBe(before);
    await h.go("#live");
    await h.runTimers();
    expect(polls()).toBe(before);
    expect(h.calls.filter((c) => c.url === "/api/topics").length).toBeGreaterThan(0);
  });

  test("states: no messages yet, unknown chat, malformed link, load failure", async () => {
    const empty = await loadPage(html, routes((url) => (url.pathname === "/api/topics/messages" ? page([], { session: null }) : undefined)), "#chat/" + encodeURIComponent(KEY));
    expect(empty.$("chat-topic-status").textContent).toBe("No messages yet");
    expect(empty.$("chat-topic-status").hidden).toBe(false);
    expect(empty.$("chat-topic-older").hidden).toBe(true);

    const gone = await loadPage(html, routes((url) => (url.pathname === "/api/topics/messages" ? { status: 404, body: { ok: false, error: "not found" } } : undefined)), "#chat/" + encodeURIComponent(KEY));
    expect(gone.$("chat-topic-status").textContent).toContain("This chat no longer exists");
    expect(gone.$("chat-topic-status").querySelector("a")!.href).toBe("#chat");
    const calls = gone.calls.length;
    await gone.runTimers();
    expect(gone.calls.filter((c) => c.url.startsWith("/api/topics/messages")).length).toBe(1);
    expect(gone.calls.length).toBeGreaterThanOrEqual(calls);

    const bad = await loadPage(html, routes((url) => (url.pathname === "/api/topics/messages" ? { status: 400, body: { ok: false, error: "invalid key" } } : undefined)), "#chat/nope%2F..");
    expect(bad.$("chat-topic-status").textContent).toContain("does not point to a chat");

    const failing = await loadPage(html, routes((url) => (url.pathname === "/api/topics/messages" ? { status: 500, body: { ok: false, error: "topic read failed" } } : undefined)), "#chat/" + encodeURIComponent(KEY));
    expect(failing.$("chat-topic-status").textContent).toContain("Could not load this chat");
    expect(failing.$("chat-topic-status").textContent).toContain("Retrying");
  });

  test("the web chat row opens the interactive chat; its history link is the read-only view", async () => {
    const h = await loadPage(html, routes((url) => (url.pathname === "/api/topics/messages" ? page([msg("a", "user", "hi")], { key: "web", title: "Web chat" }) : undefined)), "#chat/web");
    expect(h.$("chat-web-view").hidden).toBe(false);
    expect(h.$("chat-topic-view").hidden).toBe(true);
    expect(h.calls.some((c) => c.url.startsWith("/api/topics/messages"))).toBe(false);
    expect(h.$("chat-web-view").querySelector("#chat-input")).not.toBeNull();
    await h.go("#chat/web/history");
    expect(h.$("chat-web-view").hidden).toBe(true);
    expect(h.$("chat-topic-view").hidden).toBe(false);
    expect(h.calls.some((c) => c.url === "/api/topics/messages?key=web&limit=30")).toBe(true);
    expect(h.$("chat-topic-form").hidden).toBe(true);
  });

  test("Live: longjob cards and the detail header carry the topic name", async () => {
    const lj = job("build", { threadTitle: "ClaudeClaw Development", topicKey: "tg:-100123:7" });
    const h = await loadPage(
      html,
      routes((url) => {
        if (url.pathname === "/api/live") return { body: { ok: true, now: NOW, runs: [{ ref: "run:" + SESSION, title: "Telegram · ClaudeClaw Development", kind: "telegram", startedAt: NOW }], longjobs: { available: true, running: [lj], finished: [] } } };
        if (url.pathname === "/api/live/transcript") return { body: { ok: true, state: "following", ended: false, events: [], more: false } };
        return undefined;
      }),
    );
    const cards = h.$("live-running").querySelectorAll(".live-entry");
    expect(cards.length).toBe(2);
    expect(cards[0].querySelector(".live-entry-title")!.textContent).toBe("Telegram · ClaudeClaw Development");
    expect(cards[0].querySelector(".live-entry-topic")).toBeNull();
    const chip = cards[1].querySelector(".live-entry-topic")!;
    expect(chip.textContent).toBe("→ ClaudeClaw Development");
    await h.go("#live/" + encodeURIComponent("lj:build"));
    expect(h.$("live-detail-meta").querySelector(".live-topic")!.textContent).toBe("→ ClaudeClaw Development");
    await h.back();
    // The chip leads to that topic's chat.
    const ev = h.$("live-running").querySelector(".live-entry-topic")!.click();
    await h.flush();
    expect(ev.defaultPrevented).toBe(true);
    expect(h.location.hash).toBe("#chat/" + encodeURIComponent("tg:-100123:7"));
    expect(h.$("chat-topic-view").hidden).toBe(false);
  });
});
