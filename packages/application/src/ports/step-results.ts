import type { AgentId, OwnerId } from "@himawari-agent/domain";

export const STEP_RESULTS_PER_QUERY = 200;

export interface StoredStepResult {
  readonly itemId: string;
  readonly resultRef: string;
}

export interface StepResultScope {
  readonly ownerId: OwnerId;
  readonly agentId: AgentId;
  readonly runId: string;
  readonly locale: string;
}

export interface StepResultStorePort {
  read(
    input: StepResultScope & { readonly itemIds: readonly string[] },
  ): Promise<readonly StoredStepResult[]>;
  record(
    input: StepResultScope & { readonly result: StoredStepResult; readonly now: string },
  ): Promise<void>;
}
