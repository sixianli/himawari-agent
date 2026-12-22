import type {
  ProductConfiguration,
  StandingRequestConfirmation,
  StandingRequestDecisionPort,
  StandingRequestQuestion,
} from "@himawari-agent/application";
import {
  type HostProviderSecretSource,
  StandingRequestDecision,
} from "@himawari-agent/platform-node";
import { resolveConfiguredSecretRequirement } from "./production-model-composition.js";

const SENTENCE_END = /[\n\r。！？!?]+|\.(?=\s|$)/u;

function sentencesOf(text: string): readonly string[] {
  return text
    .normalize("NFKC")
    .toLowerCase()
    .split(SENTENCE_END)
    .map((sentence) => sentence.replace(/[\s\p{Pi}\p{Pf}"']+/gu, ""))
    .filter((sentence) => sentence.length > 0);
}

export function quotesWholeSentences(message: string, quote: string): boolean {
  const said = sentencesOf(message);
  const quoted = sentencesOf(quote);
  if (quoted.length === 0) return false;
  return said.some((_, start) =>
    quoted.every((sentence, index) => said[start + index] === sentence),
  );
}

export function quotesPartOfSentence(message: string, quote: string): boolean {
  const quoted = sentencesOf(quote).join("");
  return quoted.length > 0 && sentencesOf(message).join("").includes(quoted);
}

export function standingRequestConfirmer(options: {
  readonly decision: StandingRequestDecisionPort;
  readonly minConfidence: number;
  readonly timeoutMs: number;
}): (question: StandingRequestQuestion) => Promise<StandingRequestConfirmation> {
  return async (question) => {
    try {
      const yes = await options.decision.yesPermille(
        question,
        AbortSignal.timeout(options.timeoutMs),
      );
      return yes >= options.minConfidence ? "confirmed" : "not_confirmed";
    } catch {
      return "unanswered";
    }
  };
}

export function productionStandingRequestCheck(options: {
  readonly configuration: ProductConfiguration;
  readonly secretSource: HostProviderSecretSource;
  readonly fetch?: typeof globalThis.fetch;
  readonly baseUrl?: string;
}): ((question: StandingRequestQuestion) => Promise<StandingRequestConfirmation>) | undefined {
  const { configuration, secretSource } = options;
  const settings = configuration.runPolicy?.ownerIntentCheck;
  if (!settings?.enabled) return undefined;
  const secret = resolveConfiguredSecretRequirement(configuration, settings.secretRef);
  if (!secret) throw new Error("OWNER_INTENT_SECRET_REQUIRED");
  if (!secretSource.productionSuitable) throw new TypeError("OWNER_INTENT_UNSAFE_SECRET_SOURCE");
  return standingRequestConfirmer({
    minConfidence: settings.minConfidence,
    timeoutMs: settings.timeoutMs,
    decision: new StandingRequestDecision({
      model: settings.model,
      apiKey: () => secretSource.resolve(secret.secretRef, secret.secretVersion),
      ...(options.fetch ? { fetch: options.fetch } : {}),
      ...(options.baseUrl ? { baseUrl: options.baseUrl } : {}),
    }),
  });
}
