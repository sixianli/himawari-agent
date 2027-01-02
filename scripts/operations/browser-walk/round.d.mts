import type { Visit } from "./walk.mjs";

export interface AskedSite {
  readonly url: string;
  readonly source: "used" | "popular" | "doubted" | "control";
}

export function walkRound(options: {
  readonly asked: readonly AskedSite[];
  readonly visit: (url: string) => Promise<Visit>;
  readonly draw: (already: readonly string[]) => Promise<readonly AskedSite[]>;
  readonly missesToBeSure: number;
  readonly timeIsUp: Promise<null>;
  readonly passedBefore: ReadonlySet<string>;
  readonly say: (visit: Visit, at: number) => void;
}): Promise<{ readonly sites: readonly AskedSite[]; readonly visits: readonly Visit[] }>;

export interface LastWalk {
  readonly sites: readonly AskedSite[];
  readonly passed: readonly string[];
  readonly broken?: boolean;
  readonly worse?: readonly string[];
  readonly opened?: readonly string[];
  readonly openedBefore?: readonly string[];
}
export type BesideAnswer = "opens" | "sameTrouble" | "opensNothing" | "notComparable";
export const BESIDE: Readonly<Record<BesideAnswer, number>>;
export function doubted(
  visits: readonly Visit[],
  result: { readonly broken: boolean },
): Required<Pick<LastWalk, "broken" | "worse" | "opened">>;
export function besideQuestions(
  whose: "before" | "now",
  last: LastWalk,
): { readonly doubts: readonly string[]; readonly control: string | null };
export function besideVerdict(options: {
  readonly whose: "before" | "now";
  readonly last: LastWalk;
  readonly doubts: readonly string[];
  readonly control: string | null;
  readonly visits: readonly Visit[];
}): { readonly answer: BesideAnswer; readonly last: LastWalk };
