export interface RecallOpeningsRow {
  readonly set: "locomo" | "longmemeval" | "answer-in-second-half";
  readonly arm: "whole" | "openings";
  readonly right: boolean;
  readonly opened: boolean;
}
export declare const ALLOWED_FEWER_RIGHT: number;
export declare const OPENINGS_NEEDED: number;
export declare const PUBLIC_ASKED: number;
export declare const PUBLIC_NEEDED: number;
export declare function openedPassage(
  calls: readonly { readonly name: string; readonly args: Readonly<Record<string, unknown>> }[],
  sequence: number,
): boolean;
export declare function saysAll(answer: string, expectIn: readonly (readonly string[])[]): boolean;
export declare function verdict(rows: readonly RecallOpeningsRow[]): {
  readonly passed: boolean;
  readonly reasons: readonly string[];
  readonly asked: number;
  readonly right: { readonly whole: number; readonly openings: number };
  readonly openedAndRight: number;
};
