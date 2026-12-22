import type {
  MemoryEvidenceQuestion,
  ProductConfiguration,
  StandingRequestConfirmation,
  StandingRequestQuestion,
} from "@himawari-agent/application";
import {
  type HostProviderSecretSource,
  MemoryEvidenceDecision,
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

interface YesNoDecision<Question> {
  yesPermille(question: Question, signal: AbortSignal): Promise<number>;
}

export function yesNoConfirmer<Question>(options: {
  readonly decision: YesNoDecision<Question>;
  readonly minConfidence: number;
  readonly timeoutMs: number;
}): (question: Question) => Promise<StandingRequestConfirmation> {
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

interface OwnerIntentCheckOptions {
  readonly configuration: ProductConfiguration;
  readonly secretSource: HostProviderSecretSource;
  readonly fetch?: typeof globalThis.fetch;
  readonly baseUrl?: string;
}

type DecisionOptions = ConstructorParameters<typeof StandingRequestDecision>[0];

function productionCheck<Question>(
  options: OwnerIntentCheckOptions,
  decision: (gateway: DecisionOptions) => YesNoDecision<Question>,
): ((question: Question) => Promise<StandingRequestConfirmation>) | undefined {
  const { configuration, secretSource } = options;
  const settings = configuration.runPolicy?.ownerIntentCheck;
  if (!settings?.enabled) return undefined;
  const secret = resolveConfiguredSecretRequirement(configuration, settings.secretRef);
  if (!secret) throw new Error("OWNER_INTENT_SECRET_REQUIRED");
  if (!secretSource.productionSuitable) throw new TypeError("OWNER_INTENT_UNSAFE_SECRET_SOURCE");
  return yesNoConfirmer({
    minConfidence: settings.minConfidence,
    timeoutMs: settings.timeoutMs,
    decision: decision({
      model: settings.model,
      apiKey: () => secretSource.resolve(secret.secretRef, secret.secretVersion),
      ...(options.fetch ? { fetch: options.fetch } : {}),
      ...(options.baseUrl ? { baseUrl: options.baseUrl } : {}),
    }),
  });
}

export function productionStandingRequestCheck(options: OwnerIntentCheckOptions) {
  return productionCheck<StandingRequestQuestion>(
    options,
    (gateway) => new StandingRequestDecision(gateway),
  );
}

export function productionMemoryEvidenceCheck(options: OwnerIntentCheckOptions) {
  return productionCheck<MemoryEvidenceQuestion>(
    options,
    (gateway) => new MemoryEvidenceDecision(gateway),
  );
}
