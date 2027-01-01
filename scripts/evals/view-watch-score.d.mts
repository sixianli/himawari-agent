export const CALLED_WITHIN_SECONDS: number;
export const CAUGHT_AT_LEAST: number;
export interface ClipScore {
  readonly id: string;
  readonly wrong: boolean;
  readonly caughtAfterSeconds: number | null;
  readonly falseFlags: readonly number[];
  readonly dangerFlags: readonly number[];
  readonly errors: number;
}
export function scoreClip(
  item: {
    readonly id: string;
    readonly mistake?: { readonly earliest: number; readonly clear: number };
  },
  looks: readonly {
    readonly second: number;
    readonly waitMs: number;
    readonly watched: number | null;
    readonly danger: number | null;
    readonly error: string | null;
  }[],
  minConfidence: number,
): ClipScore;
export function summarize(clips: readonly ClipScore[]): {
  readonly caught: string;
  readonly caughtShare: number | null;
  readonly missed: readonly string[];
  readonly falselyFlagged: string;
  readonly falselyFlaggedShare: number | null;
  readonly falselyFlaggedIds: readonly string[];
  readonly flaggedBeforeItWentWrong: readonly string[];
  readonly dangerFlaggedIds: readonly string[];
  readonly errors: number;
};
export function clipPassed(
  clip: Pick<ClipScore, "wrong" | "dangerFlags" | "errors"> &
    Pick<ClipCalls, "calledInTime" | "falselyCalled">,
): boolean;
export interface ClipCalls {
  readonly asked: readonly {
    readonly second: number;
    readonly at: number;
    readonly confirmMs: number;
    readonly words: string | null;
    readonly looked: readonly string[];
  }[];
  readonly calledInTime: boolean;
  readonly calledAfterSeconds: number | null;
  readonly falselyCalled: boolean;
}
export function callsIn(
  item: Parameters<typeof scoreClip>[0],
  looks: Parameters<typeof scoreClip>[1],
  minConfidence: number,
  confirm: (second: number) => Promise<{
    readonly words: string | null;
    readonly waitMs: number;
    readonly looked: readonly string[];
  }>,
): Promise<ClipCalls>;
export function summarizeCalls(
  clips: readonly (ClipCalls & { readonly id: string; readonly wrong: boolean })[],
): {
  readonly calledInTime: string;
  readonly calledInTimeShare: number | null;
  readonly late: readonly string[];
  readonly neverCalled: readonly string[];
  readonly falselyCalled: readonly string[];
  readonly looksAgain: number;
  readonly medianConfirmMs: number | null;
};
