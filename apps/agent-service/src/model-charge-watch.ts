import type {
  ModelInvocationAdmissionPort,
  ModelInvocationPermit,
} from "@himawari-agent/application";

export interface ModelChargeWatch {
  readonly gate: ModelInvocationAdmissionPort;
  charged(): boolean;
}

export function watchModelCharge(
  gate: ModelInvocationAdmissionPort,
  onStarted: () => void = () => {},
): ModelChargeWatch {
  let started = 0;
  let refused = 0;
  return Object.freeze({
    gate: Object.freeze({
      context: gate.context,
      begin: async (input: Parameters<ModelInvocationAdmissionPort["begin"]>[0]) => {
        const result = await gate.begin(input);
        if (result.disposition !== "fresh") return result;
        const { permit } = result;
        const watched: ModelInvocationPermit = {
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
            onStarted();
          },
        };
        return { ...result, permit: watched };
      },
    }),
    charged: () => started > refused,
  });
}
