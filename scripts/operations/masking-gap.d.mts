import type { ModelEgress } from "@himawari-agent/application";
import type * as SensitiveCapture from "@himawari-agent/sensitive-capture";

export interface GapRow {
  readonly day: string;
  readonly time?: string;
  readonly where?: string;
  readonly kind?: string;
  readonly how?: string;
  readonly shape?: string;
  readonly spots: number;
  readonly distinct: number;
}

export interface RequestItem {
  readonly at: string;
  readonly message: { readonly role: string; readonly content: string };
}

export interface SpokenItem {
  readonly at: string;
  readonly role: "user" | "assistant";
  readonly text: string;
}

export interface Conversations {
  readonly threads: readonly (readonly RequestItem[])[];
  readonly spoken: readonly (readonly SpokenItem[])[];
  readonly memories: readonly RequestItem[];
}

export interface Scope {
  readonly ownerId: string;
  readonly agentId: string;
}

export interface MaskingGap {
  readonly gaps: readonly GapRow[];
  readonly elsewhere: readonly GapRow[];
  readonly covered: readonly GapRow[];
  readonly suspects: readonly GapRow[];
  readonly totals: Readonly<Record<string, number>>;
}

export function rulesFromSources(
  sources: string,
  built: string,
  promptCatalogUrl: string,
): Promise<typeof ModelEgress>;
export function findMaskingGap(
  input: Conversations & {
    readonly before: typeof ModelEgress;
    readonly now: typeof ModelEgress;
    readonly answers: typeof SensitiveCapture;
    readonly scope: Scope;
  },
): Promise<MaskingGap>;
export function readConversations(input: {
  readonly database: unknown;
  readonly scope: Scope;
  readonly protector: unknown;
  readonly payloadOf: unknown;
}): Promise<Conversations & { readonly counts: Readonly<Record<string, number>> }>;
export function report(
  result: MaskingGap,
  counts: Readonly<Record<string, number>>,
  write: (line: string) => void,
): void;
