// The context window of a session's main model: read from a run's stream-json, shown by /context.

type StreamEvent = Record<string, any>;

const stripVariant = (model: string) => model.replace(/\[[^\]]*\]$/, "");

/** Window of `mainModel` in a result event's `modelUsage`; undefined when it isn't listed. */
export function pickContextWindow(modelUsage: unknown, mainModel: string | undefined): number | undefined {
  if (!mainModel || typeof modelUsage !== "object" || modelUsage === null) return undefined;
  const entries = Object.entries(modelUsage as Record<string, any>);
  // Usage keys can carry a variant suffix ("[1m]") that the message's model ID lacks.
  const entry =
    entries.find(([name]) => name === mainModel) ??
    entries.find(([name]) => stripVariant(name) === stripVariant(mainModel));
  const size = entry?.[1]?.contextWindow;
  return typeof size === "number" && Number.isFinite(size) && size > 0 ? size : undefined;
}

/** Feed every stream-json event of one run to `observe`; `contextWindow` is set once a result arrives. */
export class ContextWindowTracker {
  contextWindow: number | undefined;
  private mainModel: string | undefined;

  observe(event: StreamEvent): void {
    if (event?.type === "assistant") {
      const model = event.message?.model;
      // Subagent messages carry the ID of the tool call that spawned them. "<synthetic>" marks
      // messages Claude Code wrote itself, such as API errors.
      if (!event.parent_tool_use_id && typeof model === "string" && model && model !== "<synthetic>") {
        this.mainModel = model;
      }
    } else if (event?.type === "result") {
      this.contextWindow = pickContextWindow(event.modelUsage, this.mainModel) ?? this.contextWindow;
    }
  }
}

export interface ContextReport {
  input: number;
  cacheCreation: number;
  cacheRead: number;
  totalOutput: number;
  turnCount: number;
  /** Saved window size; without it the report has no total, percentage or bar. */
  contextWindow?: number;
}

/** The /context reply, shared by Telegram and Discord. */
export function formatContextReport(r: ContextReport): string {
  const used = r.input + r.cacheCreation + r.cacheRead;
  const lines = ["📐 **Context Window**"];
  if (r.contextWindow) {
    const ratio = used / r.contextWindow;
    const filled = Math.round(Math.min(ratio, 1) * 20);
    lines.push(
      `${"█".repeat(filled)}${"░".repeat(20 - filled)} ${(ratio * 100).toFixed(1)}%`,
      "",
      `Total: \`${used.toLocaleString()}\` / \`${r.contextWindow.toLocaleString()}\` tokens`,
    );
  } else {
    lines.push("", `Used: \`${used.toLocaleString()}\` tokens`);
  }
  lines.push(
    `├ Input: \`${r.input.toLocaleString()}\``,
    `├ Cache creation: \`${r.cacheCreation.toLocaleString()}\``,
    `├ Cache read: \`${r.cacheRead.toLocaleString()}\``,
    `└ Output (cumulative): \`${r.totalOutput.toLocaleString()}\``,
    "",
    `Turns: ${r.turnCount}`,
  );
  return lines.join("\n");
}
