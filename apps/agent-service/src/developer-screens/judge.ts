import type { DeveloperJudgementConfiguration } from "@himawari-agent/application";

export interface Tally {
  readonly hits: number;
  readonly total: number;
}

export type Judgement = "good" | "bad" | "unsure";
export type Comparison = "better" | "worse" | "same" | "unsure";

export interface DayTally extends Tally {
  readonly key: string;
}

export interface ChangeDay {
  readonly key: string;
  readonly direction: "better" | "worse";
  readonly before: Tally;
  readonly after: Tally;
}

type Rules = Pick<DeveloperJudgementConfiguration, "minimumRounds" | "confidencePermille">;

const NORMAL_LIMIT = 10;
const NORMAL_STEPS = 60;
const TIE = 1 + 1e-9;

function normalBelow(z: number): number {
  const t = 1 / (1 + 0.2316419 * Math.abs(z));
  const tail =
    (Math.exp((-z * z) / 2) / Math.sqrt(2 * Math.PI)) *
    t *
    (0.31938153 + t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))));
  return z >= 0 ? 1 - tail : tail;
}

function deviationsFor(confidence: number): number {
  const wanted = (1 + confidence) / 2;
  let low = 0;
  let high = NORMAL_LIMIT;
  for (let step = 0; step < NORMAL_STEPS; step += 1) {
    const middle = (low + high) / 2;
    if (normalBelow(middle) < wanted) low = middle;
    else high = middle;
  }
  return high;
}

export function shareRange(
  hits: number,
  total: number,
  rules: Rules,
): { readonly low: number; readonly high: number } {
  if (total === 0) return { low: 0, high: 1 };
  const z = deviationsFor(rules.confidencePermille / 1000);
  const share = hits / total;
  const scale = 1 + (z * z) / total;
  const centre = (share + (z * z) / (2 * total)) / scale;
  const reach =
    (z * Math.sqrt((share * (1 - share)) / total + (z * z) / (4 * total * total))) / scale;
  return {
    low: hits === 0 ? 0 : Math.max(0, centre - reach),
    high: hits === total ? 1 : Math.min(1, centre + reach),
  };
}

export function judgeShare(tally: Tally, target: number, rules: Rules): Judgement {
  if (tally.total < rules.minimumRounds) return "unsure";
  const range = shareRange(tally.hits, tally.total, rules);
  if (range.high < target) return "bad";
  return range.low >= target ? "good" : "unsure";
}

function logFactorials(size: number): number[] {
  const logs = [0];
  for (let value = 1; value <= size; value += 1)
    logs.push((logs[value - 1] ?? 0) + Math.log(value));
  return logs;
}

export function chanceOfDifference(left: Tally, right: Tally): number {
  const logs = logFactorials(left.total + right.total);
  const choose = (from: number, picked: number) =>
    (logs[from] ?? 0) - (logs[picked] ?? 0) - (logs[from - picked] ?? 0);
  const hits = left.hits + right.hits;
  const chance = (inLeft: number) =>
    Math.exp(
      choose(left.total, inLeft) +
        choose(right.total, hits - inLeft) -
        choose(left.total + right.total, hits),
    );
  const seen = chance(left.hits) * TIE;
  let sum = 0;
  for (
    let inLeft = Math.max(0, hits - right.total);
    inLeft <= Math.min(left.total, hits);
    inLeft += 1
  ) {
    const own = chance(inLeft);
    if (own <= seen) sum += own;
  }
  return Math.min(1, sum);
}

function share(tally: Tally): number {
  return tally.total ? tally.hits / tally.total : 0;
}

export function compareShares(before: Tally, after: Tally, rules: Rules): Comparison {
  if (Math.min(before.total, after.total) < rules.minimumRounds) return "unsure";
  if (chanceOfDifference(before, after) >= 1 - rules.confidencePermille / 1000) return "same";
  return share(after) < share(before) ? "worse" : "better";
}

function sum(days: readonly DayTally[]): Tally {
  return {
    hits: days.reduce((total, day) => total + day.hits, 0),
    total: days.reduce((total, day) => total + day.total, 0),
  };
}

export function changeDay(days: readonly DayTally[], rules: Rules): ChangeDay | null {
  const tried = days.slice(1).map((day, index) => {
    const before = sum(days.slice(0, index + 1));
    const after = sum(days.slice(index + 1));
    return { key: day.key, before, after, chance: chanceOfDifference(before, after) };
  });
  const limit = (1 - rules.confidencePermille / 1000) / Math.max(1, tried.length);
  const found = tried
    .filter(
      (split) =>
        Math.min(split.before.total, split.after.total) >= rules.minimumRounds &&
        split.chance < limit,
    )
    .sort((left, right) => left.chance - right.chance)[0];
  if (!found) return null;
  const { key, before, after } = found;
  return { key, direction: share(after) < share(before) ? "worse" : "better", before, after };
}
