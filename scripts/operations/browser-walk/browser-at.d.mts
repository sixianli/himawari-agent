export const TEST_OWNER: string;
export interface WalkedBrowser {
  exec(request: Record<string, unknown>): Promise<Record<string, unknown>>;
  step(request: Record<string, unknown>): Promise<Record<string, unknown>>;
  watch(): unknown;
}
export function browserAt(options: {
  readonly socketPath: string;
  readonly ownerId: string;
  readonly browser: Readonly<Record<string, number>>;
  readonly session: string;
}): WalkedBrowser;
export function pause(ms: number): Promise<void>;
