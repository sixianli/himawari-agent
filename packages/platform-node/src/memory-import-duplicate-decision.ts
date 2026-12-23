import {
  IMPORT_DUPLICATE_NONE,
  type ImportDuplicateAnswer,
  ImportDuplicateDecisionFailure,
  type ImportDuplicateDecisionPort,
  importDuplicateCandidateName,
  parseImportDuplicateAnswers,
} from "@himawari-agent/application";
import { MEMORY_IMPORT_DUPLICATE_QUESTION, renderPrompt } from "@himawari-agent/prompt-catalog";
import { redactForExternalText, sequentialPlaceholderTag } from "@himawari-agent/sensitive-capture";
import { type DecisionGatewayOptions, requestDecision } from "./decision-gateway.js";

export function importDuplicateRequestBody(
  model: string,
  input: {
    readonly existing: readonly { readonly key: string; readonly text: string }[];
    readonly candidates: readonly { readonly text: string }[];
  },
): string {
  const options = { known: new Map<string, string>(), tag: sequentialPlaceholderTag() };
  const choices = [
    ...input.existing.map(({ key }) => ({ value: key })),
    { value: IMPORT_DUPLICATE_NONE },
  ];
  return JSON.stringify({
    model,
    questions: input.candidates.map((_, index) => ({
      type: "choice",
      name: importDuplicateCandidateName(index),
      instructions: renderPrompt(MEMORY_IMPORT_DUPLICATE_QUESTION, {
        candidateId: importDuplicateCandidateName(index),
      }),
      choices,
    })),
    input: [
      {
        role: "user",
        content: [
          {
            type: "input_json",
            data: {
              existing: input.existing.map(({ key, text }) => ({
                id: key,
                text: redactForExternalText(text, options).text,
              })),
              candidates: input.candidates.map(({ text }, index) => ({
                id: importDuplicateCandidateName(index),
                text: redactForExternalText(text, options).text,
              })),
            },
          },
        ],
      },
    ],
    providerOptions: { gateway: { zeroDataRetention: true } },
  });
}

export class MemoryImportDuplicateDecision implements ImportDuplicateDecisionPort {
  readonly #options: DecisionGatewayOptions;

  constructor(options: DecisionGatewayOptions) {
    this.#options = options;
  }

  async decide(input: {
    readonly existing: readonly { readonly key: string; readonly text: string }[];
    readonly candidates: readonly { readonly text: string }[];
    readonly signal: AbortSignal;
  }): Promise<readonly (ImportDuplicateAnswer | undefined)[]> {
    const body = await requestDecision(this.#options, {
      body: importDuplicateRequestBody(this.#options.model, input),
      signal: input.signal,
      failure: (code) => new ImportDuplicateDecisionFailure(`IMPORT_DUPLICATE_${code}`),
    });
    return parseImportDuplicateAnswers(
      body,
      this.#options.model,
      input.candidates.length,
      input.existing.map(({ key }) => key),
    );
  }
}
