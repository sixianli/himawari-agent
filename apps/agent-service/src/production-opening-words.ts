import {
  answerCoversOpening,
  type JudgmentPort,
  openingHasExpired,
  type RunExecutionSourcePort,
} from "@himawari-agent/application";
import type { RuntimeRequest } from "@himawari-agent/application/runtime-port";
import type { PiAgentRuntimeAdapterDependencies } from "@himawari-agent/runtime-pi";
import { looksLikeCredential } from "./production-memory-classification.js";

export type OpeningWordsVerdicts = Pick<
  NonNullable<PiAgentRuntimeAdapterDependencies["openingWords"]>,
  "expired" | "covered"
>;

export function productionOpeningWords(options: {
  readonly judge: Pick<JudgmentPort, "judge" | "settings"> | undefined;
  readonly source: RunExecutionSourcePort;
  readonly onFailure: (error: unknown) => void;
}): OpeningWordsVerdicts | undefined {
  const { judge, source, onFailure } = options;
  const settings = judge?.settings("openingWords");
  if (!judge || !settings) return undefined;
  const mayGo = async (
    runId: RuntimeRequest["runId"],
    words: readonly string[],
    verdict: () => Promise<boolean>,
  ): Promise<boolean> => {
    try {
      if (words.some(looksLikeCredential) || (await source.read(runId))?.viaCall) return false;
      return await verdict();
    } catch (error) {
      onFailure(error);
      return false;
    }
  };
  return {
    expired: ({ runId }, text) =>
      mayGo(runId, [text], () => openingHasExpired(judge, text, settings.minConfidence)),
    covered: ({ runId }, text, answer) =>
      mayGo(runId, [text, answer], () =>
        answerCoversOpening(judge, text, answer, settings.minConfidence),
      ),
  };
}
