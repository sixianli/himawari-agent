import type { typedSecret } from "@himawari-agent/sensitive-capture";
import type { SpokenItem } from "./masking-gap.mjs";

export interface TypedSecretShare {
  readonly said: number;
  readonly stopped: number;
  readonly whole: number;
  readonly inside: number;
  readonly wouldStopWithCard: number;
  readonly percent: number;
}

export interface TypedSecretRow {
  readonly day: string;
  readonly where: "whole" | "inside";
  readonly longest: number | "more";
  readonly digits: boolean;
  readonly symbols: boolean;
  readonly dots: boolean;
  readonly dashes: boolean;
  readonly count: number;
}

export interface TypedSecretCount {
  readonly all: TypedSecretShare;
  readonly recent: TypedSecretShare & { readonly days: number };
  readonly rows: readonly TypedSecretRow[];
}

export function typedRules(
  sources: string,
  built: string,
): Promise<{ readonly typedSecret: typeof typedSecret }>;
export function typedWords(stored: string): string;
export function countTypedSecrets(input: {
  readonly spoken: readonly (readonly SpokenItem[])[];
  readonly typedSecret: typeof typedSecret;
  readonly now: number;
}): TypedSecretCount;
export function report(
  result: TypedSecretCount,
  counts: Readonly<Record<string, number>>,
  write: (line: string) => void,
): void;
