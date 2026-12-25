import type { Settings } from "../config";
import type { Job } from "../jobs";
export type { AgentStreamEvent } from "../runner";

export interface WebSnapshot {
  pid: number;
  startedAt: number;
  heartbeatNextAt: number;
  settings: Settings;
  jobs: Job[];
}

export interface WebServerHandle {
  stop: () => void;
  host: string;
  port: number;
}

export interface StartWebUiOptions {
  host: string;
  port: number;
  token: string;
  getSnapshot: () => WebSnapshot;
  onHeartbeatEnabledChanged?: (enabled: boolean) => void | Promise<void>;
  onHeartbeatSettingsChanged?: (patch: {
    enabled?: boolean;
    interval?: number;
    prompt?: string;
    excludeWindows?: Array<{ days?: number[]; start: string; end: string }>;
  }) => void | Promise<void>;
  onJobsChanged?: () => void | Promise<void>;
  onChat?: (
    message: string,
    onChunk: (text: string) => void,
    onUnblock: () => void,
    onAgentEvent: (ev: import("../runner").AgentStreamEvent) => void,
    /** What was typed and attached, without the file contents that `message` carries. */
    typed: { text: string; attachments: string[] }
  ) => Promise<void>;
  /** Delivers a message written on the page to a Telegram topic. Absent: topics are read-only. */
  onTopicMessage?: import("./services/topicSend").DeliverMessage;
}
