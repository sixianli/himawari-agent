import type { RunId } from "@himawari-agent/domain";
import type { DataClassification, PayloadRef } from "./common.js";
import type { ConversationHead } from "./run-payload-artifacts.js";

export interface LegacyRuntimeHistoryReference {
  readonly runId: RunId;
  readonly operationKey: string;
  readonly payloadRef: PayloadRef;
  readonly dataClassification: DataClassification;
}

export type RuntimeHistoryReference = ConversationHead | LegacyRuntimeHistoryReference;

export interface RuntimeHistoryState {
  readonly messages: readonly unknown[];
  readonly coveredRunIds: readonly RunId[];
  readonly reference?: RuntimeHistoryReference;
}

export interface RuntimeHistoryPort {
  save(input: {
    readonly runId: RunId;
    readonly dataClassification: DataClassification;
    readonly messages: readonly unknown[];
    readonly coveredRunIds?: readonly RunId[];
    readonly base?: RuntimeHistoryReference;
  }): Promise<RuntimeHistoryReference>;
  load(
    reference: RuntimeHistoryReference,
    classification: DataClassification,
  ): Promise<RuntimeHistoryState>;
}
