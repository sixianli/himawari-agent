import {
  type JudgmentPort,
  MessageEffortJudgment,
  type MessageEffortPort,
  messageNeedsMoreThought,
  type RunExecutionSourcePort,
} from "@himawari-agent/application";
import {
  collectOwnerWordsUpToNow,
  type OwnerWordsSources,
  ownerWordsDependencies,
} from "./production-owner-intent.js";

export interface ProductionMessageEffortOptions extends OwnerWordsSources {
  readonly judge: JudgmentPort | undefined;
  readonly source: RunExecutionSourcePort;
}

export function productionMessageEffort(
  options: ProductionMessageEffortOptions,
): MessageEffortPort | undefined {
  const { judge } = options;
  const settings = judge?.settings("messageEffort");
  if (!judge || !settings) return undefined;
  const words = ownerWordsDependencies(options);
  const effort = new MessageEffortJudgment(judge);
  return {
    needsMoreThought: async ({ runId, signal }) => {
      const source = await options.source.read(runId);
      if (!source || source.modelSelection?.thinkingLevel) return false;
      const collected = await collectOwnerWordsUpToNow(words, source);
      if (!collected.newestIncluded) return false;
      return messageNeedsMoreThought(
        await effort.check(collected.words, signal),
        settings.minConfidence,
      );
    },
  };
}
