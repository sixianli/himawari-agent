import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  defaultThinkingLevel,
  type ModelCostDescriptor,
  type MonthEndSpend,
  projectedMonthEndUsd,
} from "@himawari-agent/application";
import { MAIN_MODEL_SUITE, type MainModelState } from "./main-model.js";
import { MODEL_JOB_NEEDS } from "./model-jobs.js";

export const EXAM_CANDIDATES_SCHEMA = "himawari-exam-candidates.v1";
export const EXAM_CANDIDATES_FILE = "candidates.json";

export interface ExamCandidateModel {
  readonly ref: string;
  readonly model: string;
  readonly usable: boolean;
  readonly cost: ModelCostDescriptor;
  readonly thinkingLevels: readonly string[];
  readonly contextWindow: number;
  readonly maxTokens: number;
  readonly messagesEndpoint: boolean;
}

export type FirstListed = Readonly<Record<string, string>>;

export interface ExamCandidates {
  readonly schema: typeof EXAM_CANDIDATES_SCHEMA;
  readonly writtenAt: string;
  readonly answering: string | null;
  readonly mainSuite: string;
  readonly suites: readonly string[];
  readonly firstListed: FirstListed;
  readonly models: readonly {
    readonly model: string;
    readonly provider: string | null;
    readonly messagesEndpoint: boolean;
    readonly contextWindow: number;
    readonly maxTokens: number;
    readonly thinkingLevels: readonly string[];
    readonly cost: ModelCostDescriptor;
    readonly mainThinkingLevel: string | null;
    readonly fitsMonthlyCap: boolean;
  }[];
}

function nameAlone(model: string): string {
  return model.slice(model.lastIndexOf("/") + 1);
}

function providerOf(model: string): string | null {
  const cut = model.lastIndexOf("/");
  return cut === -1 ? null : model.slice(0, cut);
}

function price({ input, output, cacheRead, cacheWrite }: ModelCostDescriptor): ModelCostDescriptor {
  return { input, output, cacheRead, cacheWrite };
}

export function examCandidates(input: {
  readonly now: string;
  readonly main: Pick<MainModelState, "answeredBy" | "thinkingLevel">;
  readonly models: readonly ExamCandidateModel[];
  readonly spend: MonthEndSpend | null;
  readonly firstListed: FirstListed;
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
    firstListed: {
      ...Object.fromEntries([...byName.keys()].map((name) => [name, input.now])),
      ...input.firstListed,
    },
    models: [...byName].map(([model, listed]) => {
      const { cost, thinkingLevels } = listed;
      const monthEnd = spend && projectedMonthEndUsd(spend, listed.ref);
      return {
        model,
        provider: providerOf(listed.model),
        messagesEndpoint: listed.messagesEndpoint,
        contextWindow: listed.contextWindow,
        maxTokens: listed.maxTokens,
        thinkingLevels: [...thinkingLevels],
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

export async function readFirstListed(directory: string): Promise<FirstListed> {
  const text = await readFile(path.join(directory, EXAM_CANDIDATES_FILE), "utf8").catch(
    (error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return "{}";
      throw error;
    },
  );
  return (JSON.parse(text) as Partial<ExamCandidates>).firstListed ?? {};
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
