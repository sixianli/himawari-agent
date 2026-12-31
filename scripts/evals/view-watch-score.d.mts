export const CALLED_WITHIN_SECONDS: number;
export const CAUGHT_AT_LEAST: number;
export const FALSELY_FLAGGED_AT_MOST: number;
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
export function clipPassed(clip: ClipScore): boolean;
