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
  const judge = {
    check: {
      check: async (request: OutboundContentCheckRequest) =>
        options.answer?.(request) ?? { verdict: "clean" as const, confidence: 1000 },
    },
    minConfidence: 900,
  };
  return new OutboundContentGate({
    judge,
    briefJudge: judge,
    context: async () => options.context ?? { ownerWords: [], task: null },
    readLocale: async () => "zh-CN",
  });
}
