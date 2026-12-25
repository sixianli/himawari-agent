export interface FirstWordsQuestion {
  readonly id: string;
  readonly kind: "lookup" | "chat" | "hard" | "make";
  readonly said: string;
  readonly tools?: readonly string[];
  readonly includes?: readonly string[];
}

export interface FirstReply {
  readonly firstByteMs: number | null;
  readonly firstTextMs: number | null;
  readonly firstToolMs: number | null;
  readonly totalMs: number;
  readonly thoughtCharacters: number;
  readonly text: string;
  readonly spokeBeforeTool: boolean;
  readonly toolNames: readonly string[];
  readonly content: readonly Record<string, unknown>[];
  readonly stopReason: string | null;
  readonly usage: {
    readonly input: number;
    readonly output: number;
    readonly cacheRead: number;
    readonly cacheWrite: number;
  };
}

export interface FirstWordsScore {
  readonly ok: boolean;
  readonly reasons: readonly string[];
}

export interface FirstWordsRow extends FirstReply, FirstWordsScore {
  readonly id: string;
  readonly kind: FirstWordsQuestion["kind"];
  readonly arm: string;
}

export function firstReplyFrom(
  stream: AsyncIterable<Uint8Array>,
  elapsedMs: () => number,
): Promise<FirstReply>;
export function scoreFirstWords(question: FirstWordsQuestion, reply: FirstReply): FirstWordsScore;
export function summarizeFirstWords(rows: readonly FirstWordsRow[]): readonly {
  readonly arm: string;
  readonly kind: string;
  readonly answers: number;
  readonly right: number;
  readonly spokeFirst: number | null;
  readonly firstTextMedianMs: number | null;
  readonly firstTextSlowestMs: number | null;
  readonly thoughtMedianCharacters: number | null;
}[];
