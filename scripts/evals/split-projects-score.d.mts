import type { CommandCheck } from "./eval-projects.ts";
import type { SplitProject, SplitTrial, Way } from "./split-projects.ts";

export interface ScoredCheck {
  readonly id: string;
  readonly ok: boolean;
  readonly printed: string;
  readonly complained: string;
}

export interface WayTotal {
  readonly trials: number;
  readonly saidDone: number;
  readonly passed: number;
  readonly checks: number;
  readonly minutes: number;
  readonly spentUsd: number;
}

export const WAYS: readonly Way[];
export function wholeGoal(project: SplitProject): string;
export function orderOf(project: SplitProject, way: Way): Readonly<Record<string, unknown>>;
export function datasetProblems(dataset: unknown): string[];
export function scoreChecks(
  checks: readonly (CommandCheck & { readonly id: string })[],
  ran: readonly { readonly printed: string; readonly complained: string }[],
): ScoredCheck[];
export function compareWays(
  trials: readonly (Pick<SplitTrial, "saidDone" | "checks" | "minutes"> & {
    readonly way: Way;
    readonly spentUsd: number;
  })[],
): Readonly<Record<Way, WayTotal>>;
