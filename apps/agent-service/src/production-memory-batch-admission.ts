import { createHash } from "node:crypto";
import {
  ApplicationPortError,
  type ModelBudgetActiveParent,
  type ModelBudgetAllocation,
  type ModelBudgetPort,
  type ModelInvocationAdmissionInput,
  type ModelInvocationExecutionContext,
  type ModelInvocationPermit,
  modelInvocationCostMicros,
  PORT_ERROR_CODES,
} from "@himawari-agent/application";
import type { TrustedModelAdmissionGate } from "@himawari-agent/platform-node";

const MAXIMUM_PAID_TRIES_PER_CALL = 32;

function operationKeyOf(input: ModelInvocationAdmissionInput): string {
  const chargedAs = createHash("sha256")
    .update(JSON.stringify([input.modelRef, input.dataClassification, input.estimatedCostMicros]))
    .digest("hex")
    .slice(0, 16);
  return `${input.logicalSlot}:${input.ordinal}:${chargedAs}`;
}

function refusedFreeOfCharge(allocation: ModelBudgetAllocation): boolean {
  return allocation.status === "settled" && allocation.actualCostMicros === 0;
}

export interface MemoryBatchClaim {
  readonly batchId: string;
  readonly claimedBy: string;
}

export interface MemoryBatchAdmissionOptions {
  readonly ownerId: ModelInvocationExecutionContext["ownerId"];
  readonly agentId: ModelInvocationExecutionContext["agentId"];
  readonly budget: ModelBudgetPort;
  readonly assertActive: () => Promise<void>;
  readonly now: () => string;
}

export function memoryBatchAdmission(
  options: MemoryBatchAdmissionOptions,
  claim: MemoryBatchClaim,
): TrustedModelAdmissionGate {
  return backgroundModelAdmission(
    options,
    { kind: "memory-batch", batchId: claim.batchId, claimedBy: claim.claimedBy },
    `memory-batch:${claim.batchId}`,
    "MEMORY_BATCH_MODEL_CALLS_EXHAUSTED",
  );
}

export function backgroundModelAdmission(
  options: MemoryBatchAdmissionOptions,
  parent: Extract<ModelBudgetActiveParent, { kind: "memory-batch" | "round-titles" }>,
  contextRunId: string,
  exhaustedSite: string,
): TrustedModelAdmissionGate {
  return Object.freeze({
    context: Object.freeze({
      ownerId: options.ownerId,
      agentId: options.agentId,
      runId: contextRunId as ModelInvocationExecutionContext["runId"],
    }),
    async begin(input: ModelInvocationAdmissionInput) {
      await options.assertActive();
      const base = operationKeyOf(input);
      let identity = { parent, operationKey: base };
      const reserve = () =>
        options.budget.reserve({
          ...identity,
          modelRef: input.modelRef,
          dataClassification: input.dataClassification,
          estimatedCostMicros: input.estimatedCostMicros,
          reservedAt: options.now(),
        });
      let admitted = await reserve();
      let paidTries = 0;
      for (let key = 2; admitted.replayed; key++) {
        if (!refusedFreeOfCharge(admitted.allocation)) paidTries += 1;
        if (paidTries >= MAXIMUM_PAID_TRIES_PER_CALL) break;
        identity = { parent, operationKey: `${base}:${key}` };
        admitted = await reserve();
      }
      if (admitted.replayed || admitted.allocation.status !== "reserved")
        throw new ApplicationPortError(PORT_ERROR_CODES.CONFLICT, exhaustedSite);
      const permit: ModelInvocationPermit = {
        assertActive: options.assertActive,
        markStarted: async () => {
          await options.budget.markStarted({ ...identity, startedAt: options.now() });
        },
        releaseReserved: async () => {
          await options.budget.releaseReserved({ ...identity, releasedAt: options.now() });
        },
        settle: async (usage) => {
          await options.budget.settle({
            ...identity,
            actualCostMicros: modelInvocationCostMicros(usage, input.pricing),
            settledAt: options.now(),
          });
        },
        settleRejected: async () => {
          await options.budget.settle({
            ...identity,
            actualCostMicros: 0,
            settledAt: options.now(),
          });
        },
        markUnknown: async (reasonCode) => {
          await options.budget.markUnknown({ ...identity, reasonCode, observedAt: options.now() });
        },
      };
      return { disposition: "fresh" as const, permit };
    },
  });
}
