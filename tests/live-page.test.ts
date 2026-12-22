import { describe, expect, test } from "bun:test";
import { htmlPage } from "../src/ui/page/template";

const html = htmlPage();

function livePanelHtml(): string {
  const start = html.indexOf('<div id="live-panel"');
  const end = html.indexOf('<div id="chat-panel"');
  expect(start).toBeGreaterThan(-1);
  expect(end).toBeGreaterThan(start);
  return html.slice(start, end);
}

function inlineScript(): string {
  const start = html.lastIndexOf("<script>");
  const end = html.lastIndexOf("</script>");
  expect(start).toBeGreaterThan(-1);
  expect(end).toBeGreaterThan(start);
  return html.slice(start + "<script>".length, end);
}

describe("Live view page", () => {
  test("has a Live tab wired to the live panel, next to the existing tabs", () => {
    expect(html).toContain('id="tab-live"');
    expect(html).toMatch(/<button[^>]*id="tab-live"[^>]*aria-controls="live-panel"[^>]*>Live<\/button>/);
    for (const id of ["tab-dashboard", "tab-chat", "tab-usage", "dashboard-panel", "chat-panel", "usage-panel"]) {
      expect(html).toContain(`id="${id}"`);
    }
  });

  test("live panel has the list and detail containers the script looks up", () => {
    const panel = livePanelHtml();
    for (const id of [
      "live-list-view",
      "live-running",
      "live-finished-section",
      "live-finished",
      "live-detail-view",
      "live-back",
      "live-detail-title",
      "live-detail-meta",
      "live-history-note",
      "live-events",
      "live-detail-status",
      "live-new-activity",
    ]) {
      expect(panel).toContain(`id="${id}"`);
    }
  });

  test("live panel is read-only: no forms, inputs, or kill/send/edit controls", () => {
    const panel = livePanelHtml();
    expect(panel).not.toMatch(/<(form|input|textarea|select)\b/i);
    expect(panel).not.toMatch(/\b(kill|stop|cancel|send|edit|delete|abort)\b/i);
    expect(panel).not.toMatch(/\son[a-z]+\s*=/i);
    expect(panel).not.toMatch(/javascript:/i);
    // The only buttons are the back link target and the scroll-to-bottom helper.
    const buttons = panel.match(/<button\b[^>]*>/g) ?? [];
    expect(buttons.length).toBe(1);
    expect(buttons[0]).toContain('id="live-new-activity"');
  });

  test("the built inline script parses", () => {
    const script = inlineScript();
    expect(script.length).toBeGreaterThan(1000);
    expect(() => new Function(script)).not.toThrow();
  });

  test("live script only talks to the read-only GET endpoints and never builds HTML from data", () => {
    const script = inlineScript();
    const start = script.indexOf("// ── Live (read-only view of running work) ──");
    expect(start).toBeGreaterThan(-1);
    const live = script.slice(start);
    expect(live).toContain('fetch("/api/live")');
    expect(live).toContain('"/api/live/transcript?ref=" + encodeURIComponent(');
    expect(live).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML|document\.write/);
    expect(live).not.toMatch(/method\s*:/);
    const endpoints = live.match(/"\/api\/[^"?]*/g) ?? [];
    expect(new Set(endpoints)).toEqual(new Set(['"/api/live', '"/api/live/transcript']));
  });
});
