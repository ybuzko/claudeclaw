/**
 * Manual check of the Chat tab in a real browser (not part of `bun test`): fake Telegram, fake
 * claude, scratch transcripts. Needs playwright-core and a Chromium from somewhere:
 *   PLAYWRIGHT_CORE=/path/to/node_modules/playwright-core bun tests/integration/chat-browser.ts 1440 [shot.png]
 * CHROME overrides the browser found in ~/.cache/ms-playwright.
 */
import { existsSync, readdirSync } from "node:fs";
import { arrive, exchange, line, startWebChat, telegramPrompt, WEB_TOKEN } from "../helpers/webChat";
const { chromium } = require(process.env.PLAYWRIGHT_CORE ?? "playwright-core");
const pw = process.env.HOME + "/.cache/ms-playwright";
const exe = process.env.CHROME ?? readdirSync(pw).filter((d) => d.startsWith("chromium")).flatMap((d) => ["chrome-linux/chrome", "chrome-linux64/chrome", "chrome-headless-shell-linux64/chrome-headless-shell", "chrome-linux/headless_shell"].map((p) => `${pw}/${d}/${p}`)).find((p) => existsSync(p));
const width = Number(process.argv[2]), shot = process.argv[3];
const wide = width >= 900;
const out: string[] = [];
let bad = 0;
const ok = (name: string, cond: unknown, extra: unknown = "") => { if (!cond) bad++; out.push(`${cond ? "ok  " : "FAIL"} ${name} ${cond ? "" : JSON.stringify(extra)}`); };
const now = Date.now();
const names = ["ClaudeClaw development", "Home lab", "Photo pipeline", "Family site", "Backups", "Garden sensors", "Reading list", "Recipes", "Network", "Printer", "Travel", "Misc"];
let long = "";
for (let i = 0; i < 25; i++) long += exchange(`Question ${i}: how is the deploy going?`, `Answer ${i}. The deploy finished without errors.\n\nAll **checks** are green.`, now - (30 - i) * 600_000);
const T = now - 400_000;
const act = (at: number) => line("user", telegramPrompt("Can you check why the nightly backup is slow?"), at)
  + line("assistant", [{ type: "thinking", thinking: "The log should show which step takes longest.", signature: "x" }], at + 2000)
  + line("assistant", [{ type: "tool_use", id: "t1", name: "Bash", input: { command: "tail -n 50 backup.log" } }], at + 5000)
  + line("user", [{ type: "tool_result", tool_use_id: "t1", content: "step 1 ok\nstep 2 ok 312s" }], at + 9000)
  + line("assistant", [{ type: "text", text: "Step 2 takes five minutes: it copies the photo folder in full every night." }], at + 100_000);
const chat = await startWebChat({ env: { FAKE_STEP_MS: "1000" }, topics: names.map((title, i) => ({ thread: 7 + i, title, lines: i === 0 ? long + act(T) : exchange(`About ${title.toLowerCase()}`, `Notes on ${title.toLowerCase()} are up to date.`, now - (i + 1) * 3_000_000) })) });
const browser = await chromium.launch({ executablePath: exe });
try {
  const ctx = await browser.newContext({ viewport: { width, height: wide ? 900 : 844 }, ...(wide ? {} : { hasTouch: true, isMobile: true }) });
  await ctx.route(/fonts\.g/, (r: any) => r.abort());
  const page = await ctx.newPage();
  const errors: string[] = [];
  page.on("pageerror", (e: any) => errors.push(String(e)));
  await page.goto(`${chat.base}/?token=${WEB_TOKEN}#chat`);
  await page.waitForSelector(".tc-row");
  ok("token gone from URL", !page.url().includes(WEB_TOKEN), page.url());
  const row = (t: string) => page.locator(".tc-row", { hasText: t }).first();
  ok("nothing unread on first visit", (await page.locator(".tc-row .tc-unread:visible").count()) === 0);
  if (wide) await page.evaluate(() => { document.querySelector("#chat-list-view")!.scrollTop = 20; });
  const listTop = () => page.evaluate(() => document.querySelector("#chat-list-view")!.scrollTop);
  const st0 = await listTop();
  await row("ClaudeClaw development").click();
  await page.waitForSelector("#chat-topic-messages .tc-msg");
  await page.waitForTimeout(300);
  ok("list visibility", (await page.locator("#chat-list-view").isVisible()) === wide);
  if (wide) ok("list keeps its scroll", Math.abs((await listTop()) - st0) <= 1, [st0, await listTop()]);
  const m = () => page.evaluate(() => { const s = document.querySelector("#chat-topic-scroll") as HTMLElement; const p = document.querySelector("#chat-panel")!.getBoundingClientRect(); return { fromBottom: s.scrollHeight - s.scrollTop - s.clientHeight, top: s.scrollTop, sh: s.scrollHeight, ch: s.clientHeight, docW: document.documentElement.scrollWidth, docH: document.documentElement.scrollHeight, w: innerWidth, h: innerHeight, pw: p.width, pb: p.bottom, formB: document.querySelector("#chat-topic-form")!.getBoundingClientRect().bottom, sw: s.scrollWidth, cw: s.clientWidth }; });
  let g = await m();
  ok("opens at the bottom", g.fromBottom < 3, g);
  ok("uses full window, no page scroll", g.docW <= g.w && g.docH <= g.h && g.pw > g.w - 40 && g.pb > g.h - 40 && g.formB <= g.h && g.sw <= g.cw, g);
  ok("finished turn is one line", (await page.locator(".tc-act-label").last().textContent()) === "thought, 1 step, 1m 40s", await page.locator(".tc-act-label").last().textContent());
  await page.locator(".tc-act-sum").last().click();
  await page.waitForSelector(".tc-act-body .live-ev-thinking");
  ok("detail loaded on demand", (await page.locator(".tc-act-body").last().innerText()).includes("The log should show"));
  await page.locator(".tc-act-sum").last().click();
  // arrives in the open topic, and in another
  await page.evaluate(() => { const s = document.querySelector("#chat-topic-scroll")!; s.scrollTop = s.scrollHeight; });
  arrive(chat, 7, exchange("Is it done?", "Yes, done.", Date.now()));
  arrive(chat, 9, exchange("New photos", "Sorted 214 photos.", Date.now()));
  await page.waitForFunction(() => document.querySelector("#chat-topic-messages")!.textContent!.includes("Yes, done."), null, { timeout: 8000 });
  ok("follows the bottom", (await m()).fromBottom < 3, await m());
  const badge = wide ? page.locator(".tc-row", { hasText: "Photo pipeline" }).locator(".tc-unread:visible") : page.locator("#chat-topic-back-unread:visible");
  await badge.waitFor({ timeout: wide ? 9000 : 18000 });
  ok("unread mark on the other topic", (await badge.textContent()) === (wide ? "2" : "1"), await badge.textContent());
  if (wide) ok("other topic moved to the top", (await page.locator(".tc-row-title").nth(0).textContent()) === "Photo pipeline" || (await page.locator(".tc-row-title").nth(1).textContent()) === "Photo pipeline");
  // scrolled up
  await page.evaluate(() => { document.querySelector("#chat-topic-scroll")!.scrollTop = 200; });
  await page.waitForTimeout(100);
  arrive(chat, 7, exchange("One more", "Fine.", Date.now()));
  await page.locator("#chat-topic-new").waitFor({ timeout: 8000 });
  ok("reader is not moved", Math.abs((await m()).top - 200) < 3, await m());
  await page.locator("#chat-topic-new").click();
  ok("button goes down", (await m()).fromBottom < 3);
  // resizing keeps a reader at the bottom there
  const size = page.viewportSize();
  for (const w of [500, 1200, 700, width]) { await page.setViewportSize({ width: w, height: 700 }); await page.waitForTimeout(120); ok(`at the bottom after resizing to ${w}`, (await m()).fromBottom < 3, await m()); }
  await page.setViewportSize(size); await page.waitForTimeout(120);
  // typing several lines keeps the bottom; what the reader unfolds at the end stays in view
  const box = page.locator("#chat-topic-input");
  await box.focus();
  for (let i = 1; i <= 7; i++) { await page.keyboard.type("line " + i); await page.keyboard.press("Shift+Enter"); }
  await page.keyboard.type("last");
  await page.waitForTimeout(150);
  ok("at the bottom after typing eight lines", (await m()).fromBottom < 3, await m());
  await box.fill("");
  let bigTurn = line("user", telegramPrompt("Run them all"), Date.now());
  for (let i = 0; i < 20; i++) bigTurn += line("assistant", [{ type: "tool_use", id: "big" + i, name: "Bash", input: { command: "echo " + i } }], Date.now());
  arrive(chat, 7, bigTurn + line("assistant", [{ type: "text", text: "All ran." }], Date.now()));
  await page.waitForFunction(() => document.querySelector("#chat-topic-messages")!.textContent!.includes("All ran."), null, { timeout: 8000 });
  await page.reload(); // folded, so that opening it has to load the detail
  await page.waitForSelector("#chat-topic-messages .tc-act-sum");
  await page.waitForTimeout(300);
  const lastFold = page.locator(".tc-act-sum").last();
  await lastFold.click();
  await page.waitForFunction(() => { const all = document.querySelectorAll(".tc-act-body"); return all[all.length - 1].querySelectorAll(".live-ev").length >= 20; });
  const foldTop = async () => (await m()).top; // a new width re-wraps the text above, the scroll position must not change
  const was = await foldTop();
  await page.setViewportSize({ width: width - 10, height: size.height - 20 });
  await box.focus();
  await page.keyboard.type("a"); await page.keyboard.press("Shift+Enter"); await page.keyboard.type("b");
  await page.waitForTimeout(200);
  ok("an unfolded turn stays put on resize and typing", (await foldTop()) === was, [was, await foldTop()]);
  await page.setViewportSize(size);
  await box.fill("");
  await lastFold.click();
  await page.locator("#chat-topic-scroll").evaluate((s: any) => { s.scrollTop = s.scrollHeight; });
  // drafts across topics and reload
  const input = page.locator("#chat-topic-input");
  await input.fill("half written");
  if (wide) { await row("Photo pipeline").click(); await page.waitForFunction(() => document.querySelector("#chat-topic-title")!.textContent === "Photo pipeline"); ok("draft not in the other topic", (await input.inputValue()) === "");
    ok("unread cleared by opening", (await page.locator(".tc-row", { hasText: "Photo pipeline" }).locator(".tc-unread:visible").count()) === 0);
    ok("one highlighted row", (await page.locator(".tc-row-open").count()) === 1 && (await page.locator(".tc-row-open").innerText()).includes("Photo pipeline")); await page.goBack(); }
  await page.reload();
  await page.waitForSelector("#chat-topic-messages .tc-msg");
  ok("reload keeps topic and draft", (await page.locator("#chat-topic-title").textContent()) === names[0] && (await input.inputValue()) === "half written", await input.inputValue());
  // full cycle
  await input.fill("What is in this folder?");
  if (wide) { await input.press("Shift+Enter"); ok("Shift+Enter adds a line", (await input.inputValue()).includes("\n")); await input.fill("What is in this folder?"); await input.press("Enter"); }
  else await page.locator("#chat-topic-send").click();
  arrive(chat, 10, exchange("Any news?", "The site is live.", Date.now()));
  ok("shown at once", (await page.locator("#chat-topic-outbox .tc-msg").count()) === 1 && (await input.inputValue()) === "");
  await page.locator(".tc-act-live .live-ev-thinking").waitFor({ timeout: 9000 });
  ok("running turn is open", await page.locator(".tc-act-live .tc-act-body").isVisible());
  await page.locator(".tc-act-live", { hasText: "ls -la" }).waitFor({ timeout: 9000 });
  if (wide) await page.locator(".tc-row", { hasText: "Family site" }).locator(".tc-unread:visible").waitFor({ timeout: 9000 }).catch(() => ok("unread during run", false));
  if (shot) await page.screenshot({ path: shot });
  await page.waitForFunction(() => document.querySelector("#chat-topic-messages")!.textContent!.includes("echo: What is in this folder?"), null, { timeout: 12000 });
  await page.waitForFunction(() => !document.querySelector(".tc-act-live") && !document.querySelector("#chat-topic-outbox .tc-msg"), null, { timeout: 9000 }).catch(() => ok("turn folds", false));
  const text = await page.locator("#chat-topic-messages").innerText();
  ok("message once, no marker", text.split("What is in this folder?").length === 3 && !text.includes("from the web"), text.slice(-300));
  ok("mirrored once", (await chat.calls("sendMessage")).filter((c) => c.body.text.startsWith("🖥")).length === 1);
  ok("still at the bottom", (await m()).fromBottom < 3, await m());
  if (!wide) { await page.locator("#chat-topic-back").tap(); await page.waitForSelector("#chat-list-view:visible"); ok("back shows the list", !(await page.locator("#chat-topic-view").isVisible())); ok("unread in list", (await page.locator(".tc-row .tc-unread:visible").count()) === 2, await page.locator(".tc-row .tc-unread:visible").count()); if (shot) await page.screenshot({ path: shot.replace(".png", "-list.png") }); }
  for (const tab of ["live", "usage", "dashboard"]) { await page.locator("#tab-" + tab).click(); ok(tab + " tab", await page.locator(`#${tab}-panel`).isVisible()); if (shot) await page.screenshot({ path: shot.replace(".png", `-${tab}.png`) }); }
  await page.locator("#tab-chat").click();
  ok("hash has no token", !page.url().includes(WEB_TOKEN));
  ok("no page errors", errors.length === 0, errors);
} catch (e) { ok("script", false, String(e).slice(0, 600)); } finally { await browser.close(); await chat.stop(); }
console.log(`== ${width}: ${bad ? bad + " FAILED" : "all ok"}\n` + out.join("\n"));
process.exit(bad ? 1 : 0);
