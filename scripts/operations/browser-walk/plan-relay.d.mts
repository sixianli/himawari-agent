export interface PlanRelay {
  readonly url: string;
  readonly used: {
    readonly requests: number;
    readonly refused: readonly string[];
    readonly stopped: string | null;
  };
  close(): Promise<void>;
}

export function paidByPlan(model: unknown, planProviders: readonly string[]): boolean;

export function planRelay(options: {
  readonly upstream: string;
  readonly key: string;
  readonly planProviders: readonly string[];
  readonly maximumRequests: number;
  readonly accepts: (header: string | undefined) => boolean;
}): Promise<PlanRelay>;
