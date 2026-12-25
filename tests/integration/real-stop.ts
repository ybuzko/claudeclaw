/**
 * Manual check with the real `claude` (not part of `bun test`): stops a turn during a long `sleep`,
 * confirms the child process is gone, resumes the session and asks the agent about it.
 * Run it from an empty directory:  cd "$(mktemp -d)" && bun <repo>/tests/integration/real-stop.ts
 */
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
if (readdirSync(".").length) throw new Error("run this in an empty directory");
mkdirSync(".claude/claudeclaw", { recursive: true });
writeFileSync(".claude/claudeclaw/settings.json", JSON.stringify({ model: "haiku", security: { level: "unrestricted" } }));
// The modules fix their file locations from the cwd when they are loaded.
const { loadSettings } = await import("../../src/config");
await loadSettings();
const { runUserMessage } = await import("../../src/runner");
const { listLiveRuns } = await import("../../src/liveRuns");
const { stopTopic } = await import("../../src/ui/services/topicControl");

const KEY = "tg:-100999:5";
const secs = `${7000 + Math.floor(Math.random() * 900)}.${Date.now() % 1000}`; // recognisable in the process list
const child = () => Bun.spawnSync(["pgrep", "-fx", `sleep ${secs}`]).stdout.toString().trim();
const note = () => readFileSync(".claude/claudeclaw/interrupted.json", "utf8").replace(/\s+/g, " ");

const turn = runUserMessage("telegram", `Run exactly this one Bash command in the foreground with a timeout of 600000 ms, nothing else: echo started > marker.txt; sleep ${secs}; echo finished >> marker.txt`, KEY);
for (let i = 0; i < 240 && !child(); i++) await Bun.sleep(250);
console.log("child pid:", child() || "NONE");
await Bun.sleep(1000);
const run = listLiveRuns()[0];
const at = Date.now();
console.log("stop:", JSON.stringify(stopTopic({ key: KEY, id: crypto.randomUUID(), run: `run:${run.id}` }).body));
const result = await turn;
console.log(`ended after ${Date.now() - at} ms:`, JSON.stringify({ stopped: result.stopped, exitCode: result.exitCode }));
await Bun.sleep(300);
console.log("child after stop:", child() || "gone", "| marker:", readFileSync("marker.txt", "utf8").trim(), "| note:", note());
const next = await runUserMessage("telegram", "Without using any tools: was the command from the previous turn interrupted, and may it have partly run? Answer in two sentences.", KEY);
console.log("next turn, exit", next.exitCode, "| note left:", note(), "\nAGENT:", next.stdout);
process.exit(0);
