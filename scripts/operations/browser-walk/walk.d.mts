import type { WalkedBrowser } from "./browser-at.mjs";

export interface Visit {
  readonly url: string;
  readonly ok: boolean;
  readonly phase?: string;
  readonly heardMs?: number;
  readonly settledMs?: number;
  readonly pictureMs?: number;
  readonly touch?: string;
  readonly why?: string;
  readonly siteDown?: boolean;
  readonly empty?: boolean;
  readonly passedBefore?: boolean;
}
export function walker(options: {
  readonly browser: WalkedBrowser;
  readonly limits: Readonly<Record<string, number>>;
  readonly control: (url: string) => Promise<boolean>;
}): { visit(url: string): Promise<Visit>; leave(): void };
export function verdict(visits: readonly (Visit | undefined)[]): {
  readonly sites: number;
  readonly failed: number;
  readonly regressed: number;
  readonly broken: boolean;
  readonly goBack: boolean;
};
