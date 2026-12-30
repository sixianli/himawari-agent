import {
  type JudgmentPort,
  openingHasExpired,
  type RunExecutionSourcePort,
} from "@himawari-agent/application";
import type { PiAgentRuntimeAdapterDependencies } from "@himawari-agent/runtime-pi";
import { looksLikeCredential } from "./production-memory-classification.js";

export function productionOpeningExpired(options: {
  readonly judge: Pick<JudgmentPort, "judge" | "settings"> | undefined;
  readonly source: RunExecutionSourcePort;
  readonly onFailure: (error: unknown) => void;
}): NonNullable<PiAgentRuntimeAdapterDependencies["openingWords"]>["expired"] | undefined {
  const { judge, source, onFailure } = options;
  const settings = judge?.settings("openingWords");
  if (!judge || !settings) return undefined;
  return async ({ runId }, text) => {
    try {
      if (looksLikeCredential(text) || (await source.read(runId))?.viaCall) return false;
      return await openingHasExpired(judge, text, settings.minConfidence);
    } catch (error) {
      onFailure(error);
      return false;
    }
  };
}
