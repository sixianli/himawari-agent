export type Plans = Readonly<Record<string, string>>;

export interface PlanRelay {
  readonly url: string;
  readonly used: {
    readonly requests: number;
    readonly refused: readonly string[];
    readonly stopped: string | null;
  };
  close(): Promise<void>;
}

export function planOf(
  model: unknown,
  plans: Plans,
): { readonly upstream: string; readonly model: string } | null;

export function planRelay(options: {
  readonly plans: Plans;
  readonly key: string;
  readonly catalog: readonly { readonly id: string }[];
  readonly maximumRequests: number;
  readonly accepts: (header: string | undefined) => boolean;
}): Promise<PlanRelay>;
