import type { Visit } from "./walk.mjs";

export interface AskedSite {
  readonly url: string;
  readonly source: "used" | "popular";
}

export function walkRound(options: {
  readonly asked: readonly AskedSite[];
  readonly visit: (url: string) => Promise<Visit>;
  readonly draw: (already: readonly string[]) => Promise<readonly AskedSite[]>;
  readonly missesToBeSure: number;
  readonly timeIsUp: Promise<null>;
  readonly passedBefore: ReadonlySet<string>;
  readonly say: (visit: Visit, at: number) => void;
}): Promise<{ readonly sites: readonly AskedSite[]; readonly visits: readonly Visit[] }>;
