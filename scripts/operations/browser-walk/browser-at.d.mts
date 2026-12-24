export interface WalkedBrowser {
  exec(request: Record<string, unknown>): Promise<Record<string, unknown>>;
  watch(): unknown;
}
export function browserAt(options: {
  readonly socketPath: string;
  readonly ownerId: string;
  readonly browser: Readonly<Record<string, number>>;
  readonly session: string;
  readonly argv?: readonly string[];
}): WalkedBrowser;
