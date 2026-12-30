import type { DataClassification, OwnerTimeZoneReader } from "@himawari-agent/application";
import { dateTimeFormat } from "@himawari-agent/application";

export const DAILY_LIMIT_REACHED = "BACKGROUND_MODEL_DAILY_LIMIT";

export interface PlainTextModel {
  estimateMicros(prompt: string, maxOutputTokens: number): number;
  generate(input: {
    readonly invocationId: string;
    readonly prompt: string;
    readonly maxOutputTokens: number;
    readonly dataClassification: DataClassification;
  }): Promise<{ readonly output: string; readonly costMicros: number }>;
}

export interface BudgetedModelOptions {
  readonly model: PlainTextModel;
  readonly dailyLimitMicros: number;
  readonly timeZone: OwnerTimeZoneReader;
  readonly now: () => string;
}

export class BudgetedModel {
  readonly #options: BudgetedModelOptions;
  #day = "";
  #spentMicros = 0;

  constructor(options: BudgetedModelOptions) {
    this.#options = options;
  }

  async ask(prompt: string, maxOutputTokens: number, invocationId: string): Promise<string> {
    const estimate = this.#options.model.estimateMicros(prompt, maxOutputTokens);
    if (!this.#reserve(estimate)) throw new Error(DAILY_LIMIT_REACHED);
    let cost = estimate;
    try {
      const result = await this.#options.model.generate({
        invocationId,
        prompt,
        maxOutputTokens,
        dataClassification: "private",
      });
      cost = result.costMicros;
      return result.output;
    } finally {
      this.#settle(estimate, cost);
    }
  }

  #today(): string {
    return dateTimeFormat("en-CA", {
      timeZone: this.#options.timeZone.current(),
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(new Date(this.#options.now()));
  }

  #reserve(estimateMicros: number): boolean {
    const today = this.#today();
    if (today !== this.#day) {
      this.#day = today;
      this.#spentMicros = 0;
    }
    if (this.#spentMicros + estimateMicros > this.#options.dailyLimitMicros) return false;
    this.#spentMicros += estimateMicros;
    return true;
  }

  #settle(estimateMicros: number, costMicros: number) {
    if (this.#day === this.#today())
      this.#spentMicros = Math.max(0, this.#spentMicros - estimateMicros + costMicros);
  }
}
