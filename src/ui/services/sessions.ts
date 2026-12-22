/**
 * Legacy session list / history for the web UI's session browser (`/api/sessions`).
 * Kept for compatibility; it is a thin projection of the Chats services, so it shares their
 * guarantees: bounded transcript reads for the list, cleaned previews, no client-named paths.
 */
import { readdir } from "node:fs/promises";
import { getAgentsDir } from "../../config";
import { readChatPage } from "./chatTranscript";
import { resolveTranscriptPath } from "./liveTranscript";
import { buildTopicRows, firstUserMessageOf, type TopicListOptions, type TopicRow } from "./topics";

export interface SessionInfo {
  id: string;
  /** "global", an agent name, or the chat's title for Telegram / paperclip / named Discord sessions. */
  agent: string;
  channel: "web" | "discord" | "agent" | "telegram" | "paperclip" | "thread" | "unknown";
  lastUsedAt: string;
  createdAt: string;
  turnCount: number;
  firstMessage: string;
  lastMessage: string;
  /** Topic key of the session in the Chats view (`/api/topics`). */
  key: string;
  title: string;
}

export interface ChatMessage {
  role: "user" | "assistant";
  text: string;
  timestamp: string;
  uuid?: string;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PREVIEW_CHARS = 100;

function labelsOf(row: TopicRow): Pick<SessionInfo, "agent" | "channel"> {
  const { kind, key, title, named } = row.summary;
  switch (kind) {
    case "web":
      return { agent: "global", channel: "web" };
    case "agent":
      return { agent: key.slice("agent:".length), channel: "agent" };
    case "discord":
      return { agent: named ? title : "global", channel: "discord" };
    case "telegram-topic":
    case "telegram-chat":
    case "telegram-dm":
      return { agent: title, channel: "telegram" };
    case "paperclip":
      return { agent: title, channel: "paperclip" };
    default:
      return key.startsWith("session:") ? { agent: "unknown", channel: "unknown" } : { agent: title, channel: "thread" };
  }
}

function iso(ms: number | undefined): string {
  return ms !== undefined && Number.isFinite(ms) && ms > 0 ? new Date(ms).toISOString() : "";
}

/** One row per distinct session id, most recently used first. */
export async function listSessions(opts: TopicListOptions = {}): Promise<SessionInfo[]> {
  const rows = await buildTopicRows(opts);
  // Same precedence as before: the global session, then agents, then threads, then untracked transcripts.
  const rank = (row: TopicRow): number =>
    row.summary.kind === "web" ? 0 : row.summary.kind === "agent" ? 1 : row.summary.key.startsWith("session:") ? 3 : 2;
  const ordered = [...rows].sort((a, b) => rank(a) - rank(b));
  const seen = new Set<string>();
  const picked: TopicRow[] = [];
  for (const row of ordered) {
    const id = row.summary.sessionId;
    if (!id || seen.has(id)) continue;
    seen.add(id);
    picked.push(row);
  }
  const sessions = await Promise.all(
    picked.map(async (row): Promise<SessionInfo> => {
      const orphan = row.summary.key.startsWith("session:");
      const lastUsed = orphan ? row.tail?.mtimeMs : (row.lastUsedAt ?? row.createdAt);
      const created = orphan ? row.tail?.birthtimeMs : row.createdAt;
      return {
        id: row.summary.sessionId!,
        ...labelsOf(row),
        lastUsedAt: iso(lastUsed),
        createdAt: iso(created),
        turnCount: row.summary.turnCount,
        firstMessage: (await firstUserMessageOf(row).catch(() => "")).slice(0, PREVIEW_CHARS),
        lastMessage: (row.tail?.lastUser ?? "").slice(0, PREVIEW_CHARS),
        key: row.summary.key,
        title: row.summary.title,
      };
    }),
  );
  sessions.sort((a, b) => (Date.parse(b.lastUsedAt) || 0) - (Date.parse(a.lastUsedAt) || 0));
  return sessions;
}

export interface MessagesResult {
  messages: ChatMessage[];
  total: number;
}

/**
 * Legacy offset paging (`offset` from the start, or -1 for the last `limit`), which needs
 * the total and therefore walks the whole transcript — in blocks, skipping noise lines
 * unparsed, never holding the file in memory. New clients page with /api/topics/messages.
 */
export async function readSessionMessages(
  sessionId: string,
  limit = 10,
  offset = 0,
): Promise<MessagesResult> {
  // Validate UUID shape before resolving a path (prevent path traversal).
  if (!UUID_RE.test(sessionId)) return { messages: [], total: 0 };
  const filePath = resolveTranscriptPath(sessionId, process.cwd());
  if (!filePath) return { messages: [], total: 0 };

  const page = await readChatPage(filePath, {
    limit: Number.MAX_SAFE_INTEGER,
    budgetBytes: Number.MAX_SAFE_INTEGER,
  });
  if (page.status !== "ok") return { messages: [], total: 0 };
  const all: ChatMessage[] = [];
  for (const msg of page.messages) {
    if (msg.role === "system") continue;
    const text = msg.text || (msg.attachments ?? []).map((a) => `[${a}]`).join(" ");
    if (!text) continue;
    all.push({
      role: msg.role === "bot" ? "assistant" : "user",
      text: msg.role === "injected" && msg.label ? `[${msg.label}] ${text}` : text,
      timestamp: msg.ts > 0 ? new Date(msg.ts).toISOString() : "",
      uuid: msg.id.slice(0, msg.id.lastIndexOf(":")),
    });
  }

  const total = all.length;
  const messages = offset === -1 ? all.slice(-limit) : all.slice(offset, offset + limit);
  return { messages, total };
}

export async function listAgents(): Promise<Array<{ id: string; name: string }>> {
  const agentsDir = getAgentsDir();
  const agents: Array<{ id: string; name: string }> = [{ id: "mike", name: "mike" }];
  const seen = new Set<string>(["mike"]);

  try {
    const entries = await readdir(agentsDir, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isDirectory() || seen.has(entry.name)) continue;
      seen.add(entry.name);
      agents.push({ id: entry.name, name: entry.name });
    }
  } catch {}

  return agents;
}
