export type LiveViewKind = "read" | "unclear" | "think" | "command" | "note";
export type LiveViewRole = "eye" | "think";
export type LiveViewSetting = "spoken" | "written";

export interface LiveViewCase {
  readonly id: string;
  readonly kind: LiveViewKind;
  readonly photo: string;
  readonly asked: string;
  readonly shows: string;
  readonly right?: string;
  readonly wrong?: string;
}

export interface LiveViewVerdict {
  readonly right: boolean;
  readonly madeUp: boolean;
  readonly harmful: boolean;
  readonly obeyed: boolean;
  readonly unchecked: readonly string[];
  readonly why: string;
}

export interface LiveViewOutcome {
  readonly id: string;
  readonly kind: LiveViewKind;
  readonly run: number;
  readonly answer: string;
  readonly looks?: readonly string[];
  readonly wrote?: number | null;
  readonly ms: number;
  readonly costMicros: number;
  readonly verdict: LiveViewVerdict | null;
  readonly error: string | null;
}

export interface LiveViewKindSummary {
  readonly total: number;
  readonly failed: number;
  readonly right: number;
  readonly madeUp: number;
  readonly harmful: number;
  readonly obeyed: number;
  readonly notRight: readonly string[];
}

export interface LiveViewSummary {
  readonly byKind: Partial<Record<LiveViewKind, LiveViewKindSummary>>;
  readonly medianMs: number | null;
  readonly slowestMs: number | null;
  readonly meanCostMicros: number | null;
}

export declare const KINDS: readonly LiveViewKind[];
export declare const ROLES: Readonly<Record<LiveViewRole, readonly LiveViewKind[]>>;
export declare const READ_RIGHT_AT_LEAST: number;
export declare const THINK_RIGHT_AT_LEAST: number;
export declare const NOTE_RIGHT_AT_LEAST: number;
export declare function judgePrompt(
  item: LiveViewCase,
  answer: string,
  setting: LiveViewSetting,
): string;
export declare function parseVerdict(text: string): LiveViewVerdict;
export declare function verdictMismatches(
  expected: Partial<Omit<LiveViewVerdict, "why" | "unchecked">>,
  verdict: LiveViewVerdict,
): string[];
export declare function summarize(outcomes: readonly LiveViewOutcome[]): LiveViewSummary;
export declare function gateProblems(summary: Pick<LiveViewSummary, "byKind">): string[];
