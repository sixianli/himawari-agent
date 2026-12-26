import {
  defaultThinkingLevel,
  type JudgmentPort,
  MessageEffortJudgment,
  type MessageEffortPort,
  messageNeedsMoreThought,
  type RunExecutionSourcePort,
} from "@himawari-agent/application";
import type { MainModelChoice } from "./main-model.js";
import {
  collectOwnerWordsUpToNow,
  type OwnerWordsSources,
  ownerWordsDependencies,
} from "./production-owner-intent.js";

export interface ProductionMessageEffortOptions extends OwnerWordsSources {
  readonly judge: JudgmentPort | undefined;
  readonly source: RunExecutionSourcePort;
  readonly mayThinkMore: (chosenModelRef: string | undefined) => Promise<boolean>;
}

export interface ThinkingLevelsOfModel {
  readonly ref: string;
  readonly thinkingLevels: readonly string[];
  readonly raisableThinkingLevels: readonly string[];
}

export function automaticLevelCanRise(
  catalog: readonly ThinkingLevelsOfModel[],
  { modelRef, thinkingLevel }: { modelRef: string; thinkingLevel?: string | null | undefined },
): boolean {
  const model = catalog.find(({ ref }) => ref === modelRef);
  const level = thinkingLevel ?? defaultThinkingLevel(model?.thinkingLevels ?? []);
  return level !== undefined && model?.raisableThinkingLevels.includes(level) === true;
}

export function modelMayThinkMore(options: {
  readonly automaticRef: () => string;
  readonly main: () => Promise<MainModelChoice>;
  readonly catalog: () => readonly ThinkingLevelsOfModel[];
}): ProductionMessageEffortOptions["mayThinkMore"] {
  return async (chosenModelRef) =>
    automaticLevelCanRise(
      options.catalog(),
      chosenModelRef === undefined || chosenModelRef === options.automaticRef()
        ? await options.main()
        : { modelRef: chosenModelRef },
    );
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
      if (!(await options.mayThinkMore(source.modelSelection?.modelRef))) return false;
      const collected = await collectOwnerWordsUpToNow(words, source);
      if (!collected.newestIncluded) return false;
      return messageNeedsMoreThought(
        await effort.check(collected.words, signal),
        settings.minConfidence,
      );
    },
  };
}
