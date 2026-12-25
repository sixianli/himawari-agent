import type { RunThinkingLevel } from "./run-execution-source.js";

export interface ModelJobEventScope {
  readonly ownerId: string;
  readonly agentId: string;
}

export interface ModelJobEvent {
  readonly job: string;
  readonly event: "assigned" | "rejected";
  readonly modelRef: string;
  readonly thinkingLevel: RunThinkingLevel | null;
  readonly occurredAt: string;
}

export interface ModelJobEventStorePort {
  list(scope: ModelJobEventScope): Promise<readonly ModelJobEvent[]>;
  append(input: ModelJobEventScope & ModelJobEvent): Promise<ModelJobEvent>;
}
