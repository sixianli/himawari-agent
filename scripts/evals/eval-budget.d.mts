export interface EvalPrice {
  readonly input: number;
  readonly output: number;
  readonly cacheRead: number;
  readonly cacheWrite: number;
}

export interface EvalUsage {
  readonly input?: number;
  readonly output?: number;
  readonly cacheRead?: number;
  readonly cacheWrite?: number;
}

export interface EvalRequest {
  readonly requestBytes: number;
  readonly maxOutputTokens: number;
  readonly price?: EvalPrice;
  readonly extraUsd?: number;
}

export interface EvalAdmission {
  readonly estimateUsd: number;
  settle(usage?: EvalUsage): number;
}

export interface EvalBudget {
  readonly capUsd: number;
  readonly spentUsd: number;
  estimateUsd(request: EvalRequest): number;
  admit(request: EvalRequest): EvalAdmission;
  finishedRuns(done: number, total: number): void;
  spendFixed(usd: number): void;
}

export declare class EvalBudgetExceeded extends Error {
  readonly spentUsd: number;
  readonly estimateUsd: number;
  readonly capUsd: number;
}

export declare class EvalCapTooTight extends Error {
  readonly projectedUsd: number;
  readonly capUsd: number;
}

export declare function createEvalBudget(input: {
  readonly capUsd: number;
  readonly price: EvalPrice;
}): EvalBudget;

export declare function usageFromResponseText(text: string): Required<EvalUsage> | undefined;

export declare function budgetedFetch(
  budget: EvalBudget,
  url: string,
  init: RequestInit & { readonly body: string },
  options?: {
    readonly price?: EvalPrice;
    readonly maxOutputTokens?: number;
    readonly fetch?: (url: string, init: RequestInit) => Promise<Response>;
  },
): Promise<Response>;

export declare function perMillion(perToken: {
  readonly input: number;
  readonly output: number;
  readonly cacheRead: number;
  readonly cacheWrite?: number;
}): EvalPrice;

export declare function unlessOverBudget<T extends Error>(error: T): T;
