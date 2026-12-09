import type {
  SandboxExecutionFacts,
  SandboxExecutionPlan,
  SandboxExecutionPlanV2,
  SandboxJobIdentity,
  SandboxJobReceipt,
  SandboxResourceObservation,
  SandboxResourceOutputPage,
  SandboxResourceOutputQuery,
} from "@himawari-agent/execution-contracts";
import type {
  CapabilityInvocationAuthority,
  ConsumeCapabilityInvocationInput,
  FrozenCapabilityInvocationReceipt,
} from "./capability-invocations.js";

export interface SandboxJobRecord {
  readonly plan: SandboxExecutionPlan;
  readonly observation: SandboxJobReceipt;
}

export interface SandboxJobAdmissionResult {
  readonly record: SandboxJobRecord;
  readonly applied: boolean;
  readonly receipt: FrozenCapabilityInvocationReceipt;
}

export interface SandboxJobJournalPort {
  admit(input: {
    readonly invocation: ConsumeCapabilityInvocationInput;
    readonly plan: Omit<SandboxExecutionPlan, "semanticFingerprint">;
    readonly observation: SandboxJobReceipt;
  }): Promise<SandboxJobAdmissionResult>;
  append(input: {
    readonly observation: SandboxJobReceipt;
    readonly authority: CapabilityInvocationAuthority;
    readonly now: string;
  }): Promise<{ readonly record: SandboxJobRecord; readonly applied: boolean }>;
  readByInvocation(input: {
    readonly runId: string;
    readonly invocationId: string;
  }): Promise<SandboxJobRecord | undefined>;
  read(identity: SandboxJobIdentity): Promise<SandboxJobRecord | undefined>;
  listPending(input: {
    readonly afterJobId: string | null;
    readonly limit: number;
  }): Promise<readonly SandboxJobRecord[]>;
}

export type {
  SandboxExecutionFacts,
  SandboxExecutionPlan,
  SandboxExecutionPlanV2,
  SandboxJobIdentity,
  SandboxJobReceipt,
  SandboxResourceObservation,
  SandboxResourceOutputPage,
  SandboxResourceOutputQuery,
} from "@himawari-agent/execution-contracts";

export interface SandboxExecutionPort {
  prepare(plan: SandboxExecutionPlan): Promise<SandboxJobReceipt>;
  start(identity: SandboxJobIdentity): Promise<SandboxJobReceipt>;
  observe(identity: SandboxJobIdentity): Promise<SandboxJobReceipt>;
  cancel(
    identity: SandboxJobIdentity,
    reason: "owner_cancelled" | "deadline_exceeded",
  ): Promise<SandboxJobReceipt>;
  reconcile(identity: SandboxJobIdentity): Promise<SandboxJobReceipt>;
}

export type SandboxHostObservation = Pick<
  SandboxJobReceipt,
  "outcome" | "cleanup" | "effect" | "outputRef" | "outputDigest" | "reasonCode" | "resources"
>;
export interface SandboxHostSession {
  readonly policyDigest: string;
  readonly ready: Promise<void>;
  readonly result: Promise<SandboxHostObservation>;
  start(): void;
  cancel(): void;
}

export interface SandboxExecutionPortV2 {
  readonly schemaVersion: "sandbox-execution.v2";
  prepare(plan: SandboxExecutionPlanV2): Promise<SandboxExecutionFacts>;
  start(identity: SandboxJobIdentity): Promise<SandboxExecutionFacts>;
  observe(identity: SandboxJobIdentity): Promise<SandboxExecutionFacts>;
  cancel(
    identity: SandboxJobIdentity,
    reason: "owner_cancelled" | "deadline_exceeded",
  ): Promise<SandboxExecutionFacts>;
  reconcile(identity: SandboxJobIdentity): Promise<SandboxExecutionFacts>;
  inspectResource(input: SandboxResourceControlRequest): Promise<SandboxResourceObservation>;
  readResourceOutput(
    input: SandboxResourceControlRequest & SandboxResourceOutputQuery,
  ): Promise<SandboxResourceOutputPage>;
  stopResource(
    input: SandboxResourceControlRequest & {
      readonly reason: "owner_cancelled" | "deadline_exceeded" | "supervision_lost";
    },
  ): Promise<SandboxResourceObservation>;
  invokeService(input: {
    readonly resourceRef: string;
    readonly plan: SandboxExecutionPlanV2;
  }): Promise<SandboxExecutionFacts>;
}
export interface SandboxResourceControlRequest {
  readonly resourceRef: string;
  readonly identity: SandboxJobIdentity;
  readonly authority: CapabilityInvocationAuthority;
  readonly now: string;
  readonly expectedSequence: number;
}

export interface SandboxExecutionVerification {
  readonly facts: SandboxExecutionFacts;
  readonly identity: SandboxJobIdentity;
  readonly environmentId: string;
  readonly policyDigest: string;
  readonly resourceSequence: number;
  readonly checkedAt: string;
  readonly validUntil: string;
  readonly evidence: readonly { readonly ref: string; readonly digest: string }[];
  readonly outputs: readonly {
    readonly ref: string;
    readonly digest: string;
    readonly byteLength: number;
  }[];
}
export interface SandboxExecutionEvidencePort {
  verify(input: {
    readonly plan: SandboxExecutionPlanV2;
    readonly facts: SandboxExecutionFacts;
    readonly now: string;
  }): Promise<SandboxExecutionVerification>;
}
