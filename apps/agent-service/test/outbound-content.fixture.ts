import type {
  OutboundContentAnswer,
  OutboundContentCheckRequest,
} from "@himawari-agent/application";
import { OutboundContentGate, type OutboundContext } from "../src/outbound-content-gate.js";

export function outboundContentGate(
  options: {
    readonly answer?: (request: OutboundContentCheckRequest) => OutboundContentAnswer;
    readonly context?: OutboundContext;
  } = {},
): OutboundContentGate {
  return new OutboundContentGate({
    judge: {
      check: {
        check: async (request) =>
          options.answer?.(request) ?? { verdict: "clean", confidence: 1000 },
      },
      minConfidence: 900,
      timeoutMs: 1_000,
    },
    context: async () => options.context ?? { ownerWords: [], task: null },
    readLocale: async () => "zh-CN",
  });
}
