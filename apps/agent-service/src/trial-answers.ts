import { createHash } from "node:crypto";
import type {
  ClockPort,
  OwnerRuleScope,
  PayloadProtectorPort,
  PayloadStorePort,
} from "@himawari-agent/application";
import { putPayloadOnce } from "./payload-once.js";
import type { ProductionTrials } from "./production-trials.js";

const REMEMBERED_RUNS = 200;

export interface TrialAnswersOptions {
  readonly ownerId: OwnerRuleScope["ownerId"];
  readonly agentId: OwnerRuleScope["agentId"];
  readonly trials: Pick<ProductionTrials, "of" | "read">;
  readonly payloads: Pick<PayloadStorePort, "get" | "put">;
  readonly protector: PayloadProtectorPort;
  readonly clock: ClockPort;
}

export interface AnsweringTrial {
  readonly trial: string;
  readonly version: string;
}

export const trialAnswerRef = (trial: string) =>
  `trial-answer:${createHash("sha256").update(trial).digest("hex").slice(0, 32)}`;

export class TrialAnswers {
  readonly #options: TrialAnswersOptions;
  readonly #kind: string;
  readonly #answering = new Map<string, AnsweringTrial>();

  constructor(kind: string, options: TrialAnswersOptions) {
    this.#kind = kind;
    this.#options = options;
  }

  async answering(runId: string): Promise<AnsweringTrial | undefined> {
    const known = this.#answering.get(runId);
    if (known) return known;
    const run = await this.#options.trials.of(runId);
    const report = run ? await this.#options.trials.read(run.threadId) : undefined;
    if (report?.kind !== this.#kind) return undefined;
    const found = { trial: report.trial, version: report.subject.version };
    this.#answering.set(runId, found);
    if (this.#answering.size > REMEMBERED_RUNS)
      this.#answering.delete(this.#answering.keys().next().value as string);
    return found;
  }

  async said<Value>(trial: string): Promise<Value | undefined> {
    const payload = await this.#options.payloads.get(trialAnswerRef(trial) as never);
    if (!payload) return undefined;
    const { ownerId, agentId } = this.#options;
    const bytes = await this.#options.protector.unprotect({ ownerId, agentId, payload });
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)) as Value;
  }

  say(trial: string, value: unknown): Promise<void> {
    const { ownerId, agentId, payloads, protector, clock } = this.#options;
    const ref = trialAnswerRef(trial);
    return putPayloadOnce(payloads, ref, () =>
      protector.protect({
        ownerId,
        agentId,
        ref,
        contentType: "application/json",
        dataClassification: "private",
        plaintext: new TextEncoder().encode(JSON.stringify(value)),
        createdAt: clock.now(),
      }),
    );
  }
}
