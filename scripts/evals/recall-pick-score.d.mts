export interface RecallPickOutcome {
  readonly set: string;
  readonly run: number;
  readonly id: string;
  readonly kind: "direct" | "inferential" | "unrelated";
  readonly ok: boolean;
  readonly answered: boolean;
}
export interface RecallPickCount {
  readonly right: number;
  readonly of: number;
}
export interface RecallPickStanding {
  readonly run: number;
  readonly old: Readonly<Record<RecallPickOutcome["kind"], RecallPickCount>>;
  readonly followUps: { readonly asked: RecallPickCount; readonly notAsked: RecallPickCount };
  readonly unanswered: number;
}
export declare const RUNS_NEEDED: number;
export declare const FOLLOW_UPS: "follow-ups";
export declare function standingOf(
  outcomes: readonly RecallPickOutcome[],
): readonly RecallPickStanding[];
export declare function verdict(
  outcomes: readonly RecallPickOutcome[],
  followUpQuestions: number,
): {
  readonly passed: boolean;
  readonly reasons: readonly string[];
  readonly standing: readonly RecallPickStanding[];
};
