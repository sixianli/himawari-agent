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

export interface EarlierCandidates {
  readonly firstListed: FirstListed;
  readonly answering: string | null;
}

export interface OwnerModelPick {
  readonly modelRef: string | null;
  readonly thinkingLevel: string | null;
}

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

function mainNow(
  main: Pick<MainModelState, "modelRef" | "answeredBy" | "thinkingLevel">,
  { modelRef, thinkingLevel }: OwnerModelPick,
  automaticRef: string,
  models: readonly ExamCandidateModel[],
): { readonly answering: string | null; readonly thinkingLevel: string | null } {
  const chosenRef = modelRef === null || modelRef === automaticRef ? main.modelRef : modelRef;
  const chosen = models.find(({ ref }) => ref === chosenRef);
  const level = thinkingLevel ?? (chosenRef === main.modelRef ? main.thinkingLevel : null);
  const named = chosen && chosenRef !== automaticRef ? chosen.model : null;
  const answered = named ?? (chosenRef === main.modelRef ? main.answeredBy : null);
  return { answering: answered === null ? null : nameAlone(answered), thinkingLevel: level };
}

export function examCandidates(input: {
  readonly now: string;
  readonly main: Pick<MainModelState, "modelRef" | "answeredBy" | "thinkingLevel">;
  readonly picked: OwnerModelPick;
  readonly automaticRef: string;
  readonly earlier: EarlierCandidates;
  readonly models: readonly ExamCandidateModel[];
  readonly spend: MonthEndSpend | null;
}): ExamCandidates {
  const { earlier, spend } = input;
  const byName = new Map<string, ExamCandidateModel>();
  for (const model of input.models) {
    const name = nameAlone(model.model);
    if (model.usable && !byName.has(name)) byName.set(name, model);
  }
  const main = mainNow(input.main, input.picked, input.automaticRef, input.models);
  const stillListed =
    earlier.answering !== null && byName.has(earlier.answering) ? earlier.answering : null;
  return Object.freeze({
    schema: EXAM_CANDIDATES_SCHEMA,
    writtenAt: input.now,
    answering: main.answering ?? stillListed,
    mainSuite: MAIN_MODEL_SUITE,
    suites: Object.values(MODEL_JOB_NEEDS).map(({ suite }) => suite),
    firstListed: {
      ...Object.fromEntries([...byName.keys()].map((name) => [name, input.now])),
      ...earlier.firstListed,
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

export async function readEarlierCandidates(directory: string): Promise<EarlierCandidates> {
  const text = await readFile(path.join(directory, EXAM_CANDIDATES_FILE), "utf8").catch(
    (error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return "{}";
      throw error;
    },
  );
  const { firstListed = {}, answering = null } = JSON.parse(text) as Partial<ExamCandidates>;
  return { firstListed, answering };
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
