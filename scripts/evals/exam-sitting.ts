export interface MeasuredTrial {
  readonly ms: number;
  readonly usd: number;
}

function median(values: readonly number[]): number {
  const sorted = [...values].sort((one, other) => one - other);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? (sorted[middle] as number)
    : ((sorted[middle - 1] as number) + (sorted[middle] as number)) / 2;
}

export interface ScoredTrials {
  readonly runs: readonly { readonly items: unknown; readonly [metric: string]: unknown }[];
  readonly questions: readonly {
    readonly id: string;
    readonly ok: boolean;
    readonly trials: number;
    readonly passes: number;
  }[];
  readonly passAll: number | null;
}

export function measuredQuestion(trials: readonly MeasuredTrial[]): MeasuredTrial {
  if (trials.length === 0) throw new Error("EVAL_QUESTION_NEVER_ASKED");
  return {
    ms: Math.round(median(trials.map(({ ms }) => ms))),
    usd: Number((trials.reduce((sum, { usd }) => sum + usd, 0) / trials.length).toFixed(6)),
  };
}

export function sittingOf(
  examinee: { readonly model: string; readonly thinkingLevel: string | null },
  questionsInSet: number,
  spentUsd: number,
) {
  return process.env["EVAL_EXAM"] === "1"
    ? {
        exam: {
          model: examinee.model,
          thinkingLevel: examinee.thinkingLevel,
          questionsInSet,
          spentUsd: Number(spentUsd.toFixed(6)),
        },
      }
    : {};
}
