import type {
  FrozenCapabilityInvocationReceipt,
  ReadCapabilityInvocationInput,
} from "./capability-invocations.js";
import type { PayloadRecord } from "./observability.js";
import type {
  RunPayloadArtifact,
  RunPayloadArtifactCommitResult,
} from "./run-payload-artifacts.js";

export interface ObserveCapabilityInvocationOutputInput extends ReadCapabilityInvocationInput {
  readonly payload: PayloadRecord;
  readonly plaintextByteLength: number;
}

export interface CapabilityInvocationResultPort {
  lookupFrozen(
    input: ReadCapabilityInvocationInput,
  ): Promise<FrozenCapabilityInvocationReceipt | undefined>;
  observeOutput(
    input: ObserveCapabilityInvocationOutputInput,
  ): Promise<RunPayloadArtifactCommitResult>;
  lookupOutput(input: ReadCapabilityInvocationInput): Promise<RunPayloadArtifact | undefined>;
}
