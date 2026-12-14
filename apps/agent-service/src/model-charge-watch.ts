import type { ModelInvocationPermit } from "@himawari-agent/application";
import type { TrustedModelAdmissionGate } from "@himawari-agent/platform-node";

export interface ModelChargeWatch<Gate extends TrustedModelAdmissionGate> {
  readonly gate: Gate;
  charged(): boolean;
}

export function watchModelCharge<Gate extends TrustedModelAdmissionGate>(
  gate: Gate,
): ModelChargeWatch<Gate> {
  let started = 0;
  let refused = 0;
  const watched = Object.freeze({
    context: gate.context,
    begin: async (input: Parameters<Gate["begin"]>[0]) => {
      const result = await gate.begin(input);
      if (result.disposition !== "fresh") return result;
      const { permit } = result;
      const counted: ModelInvocationPermit = {
        assertActive: () => permit.assertActive(),
        releaseReserved: () => permit.releaseReserved(),
        settle: (usage) => permit.settle(usage),
        settleRejected: async (rejection) => {
          await permit.settleRejected(rejection);
          refused += 1;
        },
        markUnknown: (reason) => permit.markUnknown(reason),
        markStarted: async () => {
          started += 1;
          await permit.markStarted();
        },
      };
      return { ...result, permit: counted };
    },
  }) as unknown as Gate;
  return Object.freeze({
    gate: watched,
    charged: () => started > refused,
  });
}
