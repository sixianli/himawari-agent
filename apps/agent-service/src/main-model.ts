import {
  bestAffordableMainModel,
  type ExamResult,
  fullResults,
  type MonthEndSpend,
  RUN_THINKING_LEVELS,
  type RunThinkingLevel,
} from "@himawari-agent/application";
import type { EvalRound } from "./developer-screens/eval-rounds.js";
import type { ModelJobLog } from "./model-job-log.js";
import { examSittings, type ModelJobCatalogEntry } from "./model-jobs.js";

export const MAIN_MODEL_SUITE = "hard-task";
const MAIN_CONVERSATION = "main-conversation";

export interface MainModelChoice {
  readonly modelRef: string;
  readonly thinkingLevel?: RunThinkingLevel;
}

export interface MainModelState {
  readonly modelRef: string;
  readonly thinkingLevel: RunThinkingLevel | null;
  readonly answeredBy: string | null;
  readonly since: string | null;
  readonly examined: boolean;
}

export interface MainModelOptions {
  readonly automaticRef: () => string;
  readonly log: ModelJobLog;
  readonly rounds: () => Promise<readonly EvalRound[]>;
  readonly catalog: () => readonly ModelJobCatalogEntry[];
  readonly spend: () => Promise<MonthEndSpend | null>;
  readonly historyStillCached: () => Promise<boolean>;
  readonly onFailure: (error: unknown) => void;
}

function runThinkingLevel(level: string | null): RunThinkingLevel | undefined {
  return RUN_THINKING_LEVELS.find((known) => known === level);
}

export class MainModel {
  readonly #options: MainModelOptions;
  #preferred: MainModelChoice | undefined;
  readonly #answeredBy = new Map<string, string>();

  constructor(options: MainModelOptions) {
    this.#options = options;
  }

  async consider(): Promise<void> {
    try {
      this.#preferred = await this.#examinedPreference();
    } catch (error) {
      this.#options.onFailure(error);
    }
  }

  answered(modelRef: string, model: string | null): void {
    if (model !== null) this.#answeredBy.set(modelRef, model);
  }

  async forRun(): Promise<MainModelChoice> {
    try {
      if (!(await this.#options.historyStillCached())) await this.#settle();
    } catch (error) {
      this.#options.onFailure(error);
    }
    return this.current();
  }

  async afterCompaction(compactedOn: string): Promise<boolean> {
    if ((await this.current()).modelRef !== compactedOn) return false;
    await this.#settle();
    return (await this.current()).modelRef !== compactedOn;
  }

  async current(): Promise<MainModelChoice> {
    const automatic = { modelRef: this.#options.automaticRef() };
    try {
      const assigned = await this.#options.log.lastAssignment(MAIN_CONVERSATION);
      if (!assigned || !this.#usable(assigned.modelRef)) return automatic;
      return assigned.thinkingLevel === null
        ? { modelRef: assigned.modelRef }
        : { modelRef: assigned.modelRef, thinkingLevel: assigned.thinkingLevel };
    } catch (error) {
      this.#options.onFailure(error);
      return automatic;
    }
  }

  async state(): Promise<MainModelState> {
    const { modelRef, thinkingLevel } = await this.current();
    const assigned = await this.#options.log.lastAssignment(MAIN_CONVERSATION);
    const sat = examSittings(
      MAIN_MODEL_SUITE,
      await this.#options.rounds(),
      this.#options.catalog(),
    );
    return Object.freeze({
      modelRef,
      thinkingLevel: thinkingLevel ?? null,
      answeredBy: this.#answeredBy.get(modelRef) ?? null,
      since: assigned?.modelRef === modelRef ? assigned.occurredAt : null,
      examined: sat !== null && fullResults(sat.exam, sat.results).length > 0,
    });
  }

  #usable(modelRef: string): boolean {
    return this.#options.catalog().some(({ ref, usable }) => ref === modelRef && usable);
  }

  async #examinedPreference(): Promise<MainModelChoice | undefined> {
    const catalog = this.#options.catalog();
    const sat = examSittings(MAIN_MODEL_SUITE, await this.#options.rounds(), catalog);
    if (!sat || fullResults(sat.exam, sat.results).length === 0) return undefined;
    const spend = await this.#options.spend();
    if (!spend) return undefined;
    const best = bestAffordableMainModel(sat.exam, catalog, sat.results, spend);
    return best ? this.#choice(best) : { modelRef: this.#options.automaticRef() };
  }

  #choice({ modelRef, thinkingLevel }: ExamResult): MainModelChoice {
    const level = runThinkingLevel(thinkingLevel);
    return level === undefined ? { modelRef } : { modelRef, thinkingLevel: level };
  }

  async #settle(): Promise<void> {
    const preferred = this.#preferred;
    if (!preferred) return;
    const current = await this.current();
    if (
      preferred.modelRef === current.modelRef &&
      preferred.thinkingLevel === current.thinkingLevel
    )
      return;
    await this.#options.log.append({
      job: MAIN_CONVERSATION,
      event: "assigned",
      modelRef: preferred.modelRef,
      thinkingLevel: preferred.thinkingLevel ?? null,
    });
  }
}
