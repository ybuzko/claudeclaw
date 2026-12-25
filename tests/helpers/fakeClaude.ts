#!/usr/bin/env bun
/**
 * Stands in for the `claude` binary: appends a turn to the session's transcript and prints the
 * matching stream-json. The prompt picks the behaviour:
 *   "wait"  hold the turn (after its first tool call) until the file `release` exists in the cwd
 *   "boom"  exit with an error before anything is written
 *   "say:a~b/c"  no tool calls: message "ab" arrives in two parts, then message "c", which is the
 *           result. Parts are URI-encoded. "mute:c" gives the result without streaming it.
 *   "hush"  no text before the first tool call
 * On SIGINT it ends like the real one: a note in the transcript, an error result, exit code 0.
 *   "int:limit" / "int:stale"  ends with a rate limit / an unknown session instead, which start retries
 * FAKE_STEP_MS pauses between the steps, for watching a turn stream in a browser.
 */
import { appendFileSync, existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";

const cwd = process.cwd();
const args = process.argv.slice(2);
const after = (flag: string) => (args.includes(flag) ? args[args.indexOf(flag) + 1] : undefined);
const prompt = after("-p") ?? "";
const session = after("--resume") ?? crypto.randomUUID();
appendFileSync(join(process.cwd(), "claude-calls.jsonl"), JSON.stringify({ prompt, session, model: after("--model") ?? null }) + "\n");

const out = (o: unknown) => console.log(JSON.stringify(o));
if (/\bboom\b/.test(prompt)) {
  console.error("fake failure");
  process.exit(3);
}

const dir = join(process.env.CLAUDE_CONFIG_DIR!, "projects", process.cwd().replace(/[^a-zA-Z0-9]/g, "-"));
mkdirSync(dir, { recursive: true });
const file = join(dir, session + ".jsonl");
const write = (type: string, message: unknown) =>
  appendFileSync(file, JSON.stringify({ type, uuid: crypto.randomUUID(), sessionId: session, cwd: process.cwd(), isSidechain: false, timestamp: new Date().toISOString(), message }) + "\n");
const step = () => Bun.sleep(Number(process.env.FAKE_STEP_MS) || 0);
let n = 0;
const assistant = (block: unknown, id = "msg_" + session.slice(0, 6) + Date.now() + n++) => {
  const message = { id, role: "assistant", model: "fake", content: [block], usage: { input_tokens: 1, output_tokens: 1 } };
  write("assistant", message);
  out({ type: "assistant", message, session_id: session });
};
const tool = async (name: string, input: unknown, result: string) => {
  const id = "toolu_" + crypto.randomUUID().slice(0, 8);
  assistant({ type: "tool_use", id, name, input });
  await step();
  const message = { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: result }] };
  write("user", message);
  out({ type: "user", message, session_id: session });
};

out({ type: "system", subtype: "init", session_id: session });
write("user", { role: "user", content: prompt });
const scripted = /\b(say|mute):([^\s\]<]*)/.exec(prompt);
if (scripted) {
  let text = "";
  for (const [i, parts] of scripted[2].split("/").entries()) {
    text = "";
    for (const part of parts.split("~")) {
      text += decodeURIComponent(part);
      if (scripted[1] === "say") assistant({ type: "text", text }, `msg_${session}_${i}`);
      await Bun.sleep(60);
    }
  }
  out({ type: "result", subtype: "success", is_error: false, result: text, session_id: session, usage: { input_tokens: 1, output_tokens: 1 } });
  process.exit(0);
}
const onInterrupt = /\bint:(\w+)/.exec(prompt)?.[1];
process.on("SIGINT", () => {
  if (onInterrupt === "stale") {
    console.error("No conversation found with session ID: " + session);
    process.exit(1);
  }
  write("user", { role: "user", content: [{ type: "text", text: "[Request interrupted by user for tool use]" }] });
  out(onInterrupt === "limit"
    ? { type: "result", subtype: "success", is_error: true, result: "You've hit your limit", session_id: session }
    : { type: "result", subtype: "error_during_execution", is_error: true, terminal_reason: "aborted_tools", session_id: session });
  process.exit(onInterrupt === "limit" ? 1 : 0);
});
await step();
assistant({ type: "thinking", thinking: "The question is short, so a quick look at the files is enough.", signature: "x" });
await step();
if (!/\bhush\b/.test(prompt)) assistant({ type: "text", text: "Let me check." });
await step();
await tool("Bash", { command: "ls -la", description: "List files" }, "total 3\nREADME.md\nsrc");
while (/\bwait\b/.test(prompt) && !existsSync(join(cwd, "release"))) {
  if (!existsSync(cwd)) process.exit(1); // the test is over and its directory gone
  await Bun.sleep(20);
}
await step();
await tool("Read", { file_path: "/work/README.md" }, "# Title\ntext");
await step();
const last = prompt.replace(/<\/?untrusted[^>]*>/g, "").trim().split("\n").pop() ?? "";
const reply = "echo: " + last.replace(/^Message: /, "");
assistant({ type: "text", text: reply });
out({ type: "result", subtype: "success", is_error: false, result: reply, session_id: session, usage: { input_tokens: 1, output_tokens: 1 } });
