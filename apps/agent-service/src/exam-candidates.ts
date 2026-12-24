import { mkdir, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  type ModelCostDescriptor,
  type MonthEndSpend,
  projectedMonthEndUsd,
} from "@himawari-agent/application";
import { MAIN_MODEL_SUITE, type MainModelState } from "./main-model.js";
import { MODEL_JOB_NEEDS } from "./model-jobs.js";
import { defaultThinkingLevel } from "./production-device-chat-models.js";

export const EXAM_CANDIDATES_SCHEMA = "himawari-exam-candidates.v1";
export const EXAM_CANDIDATES_FILE = "candidates.json";

export interface ExamCandidateModel {
  readonly ref: string;
  readonly model: string;
  readonly usable: boolean;
  readonly cost: ModelCostDescriptor;
  readonly thinkingLevels: readonly string[];
}

export interface ExamCandidates {
  readonly schema: typeof EXAM_CANDIDATES_SCHEMA;
  readonly writtenAt: string;
  readonly answering: string | null;
  readonly mainSuite: string;
  readonly suites: readonly string[];
  readonly models: readonly {
    readonly model: string;
    readonly cost: ModelCostDescriptor;
    readonly mainThinkingLevel: string | null;
    readonly fitsMonthlyCap: boolean;
  }[];
}

function nameAlone(model: string): string {
  return model.slice(model.lastIndexOf("/") + 1);
}

function price({ input, output, cacheRead, cacheWrite }: ModelCostDescriptor): ModelCostDescriptor {
  return { input, output, cacheRead, cacheWrite };
}

export function examCandidates(input: {
  readonly now: string;
  readonly main: Pick<MainModelState, "answeredBy" | "thinkingLevel">;
  readonly models: readonly ExamCandidateModel[];
  readonly spend: MonthEndSpend | null;
}): ExamCandidates {
  const { main, spend } = input;
  const byName = new Map<string, ExamCandidateModel>();
  for (const model of input.models) {
    const name = nameAlone(model.model);
    if (model.usable && !byName.has(name)) byName.set(name, model);
  }
  return Object.freeze({
    schema: EXAM_CANDIDATES_SCHEMA,
    writtenAt: input.now,
    answering: main.answeredBy === null ? null : nameAlone(main.answeredBy),
    mainSuite: MAIN_MODEL_SUITE,
    suites: Object.values(MODEL_JOB_NEEDS).map(({ suite }) => suite),
    models: [...byName].map(([model, { ref, cost, thinkingLevels }]) => {
      const monthEnd = spend && projectedMonthEndUsd(spend, ref);
      return {
        model,
        cost: price(cost),
        mainThinkingLevel:
          main.thinkingLevel && thinkingLevels.includes(main.thinkingLevel)
            ? main.thinkingLevel
            : (defaultThinkingLevel(thinkingLevels) ?? null),
        fitsMonthlyCap: spend !== null && monthEnd !== null && monthEnd <= spend.capUsd,
      };
    }),
  });
}

export async function writeExamCandidates(
  directory: string,
  candidates: ExamCandidates,
): Promise<void> {
  await mkdir(directory, { mode: 0o700 }).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "EEXIST") throw error;
  });
  const file = path.join(directory, EXAM_CANDIDATES_FILE);
  const opening = `${file}.new`;
  await writeFile(opening, `${JSON.stringify(candidates)}\n`, { mode: 0o600 });
  await rename(opening, file);
}
