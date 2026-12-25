/**
 * Sessions whose last turn the user stopped. Claude Code writes in the transcript that the
 * interrupted command was rejected, although it had been running, so the next prompt in that
 * session has to say otherwise. Kept in a file: the note must survive a daemon restart.
 */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

const FILE = join(process.cwd(), ".claude", "claudeclaw", "interrupted.json");

/** First line of the next prompt. src/ui/services/chatClean.ts takes it out again. */
export const INTERRUPTED_LINE =
  "[The user interrupted your previous turn. A tool call that was in progress had already started and may have partly run, even though its result says it was rejected: that result is wrong. Check what it did before relying on it.]";

function read(): Record<string, string> {
  try {
    const raw = JSON.parse(readFileSync(FILE, "utf8"));
    return raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  } catch {
    return {}; // nothing was ever stopped here
  }
}

function write(sessions: Record<string, string>): void {
  try {
    mkdirSync(dirname(FILE), { recursive: true });
    writeFileSync(`${FILE}.tmp`, `${JSON.stringify(sessions, null, 2)}\n`);
    renameSync(`${FILE}.tmp`, FILE);
  } catch (err) {
    console.error("[runner] Failed to persist interrupted sessions:", err);
  }
}

export function markInterrupted(sessionId: string): void {
  write({ ...read(), [sessionId]: new Date().toISOString() });
}

export function clearInterrupted(sessionId: string): void {
  const sessions = read();
  if (!Object.hasOwn(sessions, sessionId)) return;
  delete sessions[sessionId];
  write(sessions);
}

/** The prompt for a turn that resumes `sessionId`. The note stays pending until clearInterrupted. */
export function withInterruptedLine(prompt: string, sessionId: string): string {
  return Object.hasOwn(read(), sessionId) ? `${INTERRUPTED_LINE}\n${prompt}` : prompt;
}
