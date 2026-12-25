import { appendFile, mkdir, readFile } from "node:fs/promises";
import path from "node:path";
import type { EgressRefusalReason } from "./egress-review.ts";

const ENTRY_LIMIT = 1000;
const PATH_LIMIT = 300;

export type EgressBlockReason = EgressRefusalReason | "BODY_NOT_SHOWN" | "SITE_NOT_ALLOWED";

export interface EgressVisit {
  readonly host: string;
  readonly submitted: boolean;
}

export interface EgressBlock {
  readonly host: string;
  readonly method: string | null;
  readonly path: string | null;
  readonly reason: EgressBlockReason;
}

export interface EgressTraffic {
  readonly sites: readonly EgressVisit[];
  readonly blocked: readonly EgressBlock[];
  readonly more: boolean;
}

export interface EgressRecorder {
  visited(visit: EgressVisit): void;
  blocked(block: EgressBlock): void;
}

type Entry =
  | { readonly kind: "site"; readonly host: string; readonly submitted: boolean }
  | ({ readonly kind: "blocked" } & EgressBlock)
  | { readonly kind: "more" };

function entriesIn(text: string): readonly Entry[] {
  return text.split("\n").flatMap((line) => {
    try {
      return [JSON.parse(line) as Entry];
    } catch {
      return [];
    }
  });
}

export class EgressTrafficLog implements EgressRecorder {
  readonly #file: string;
  readonly #entries = new Map<string, Entry>();
  #saved: Promise<void>;
  #closed = false;

  private constructor(file: string, entries: readonly Entry[]) {
    this.#file = file;
    this.#saved = Promise.resolve();
    for (const entry of entries) this.#entries.set(JSON.stringify(entry), entry);
  }

  static async open(file: string): Promise<EgressTrafficLog> {
    return new EgressTrafficLog(file, entriesIn(await readFile(file, "utf8").catch(() => "")));
  }

  visited({ host, submitted }: EgressVisit): void {
    this.#add({ kind: "site", host, submitted });
  }

  blocked({ host, method, path: place, reason }: EgressBlock): void {
    this.#add({
      kind: "blocked",
      host,
      method,
      path: place === null ? null : place.slice(0, PATH_LIMIT),
      reason,
    });
  }

  async read(): Promise<EgressTraffic> {
    await this.#saved;
    const sites = new Map<string, boolean>();
    const blocked: EgressBlock[] = [];
    let more = false;
    for (const entry of this.#entries.values()) {
      if (entry.kind === "more") more = true;
      else if (entry.kind === "site")
        sites.set(entry.host, entry.submitted || sites.get(entry.host) === true);
      else {
        const { kind: _kind, ...block } = entry;
        blocked.push(block);
      }
    }
    return {
      sites: [...sites].map(([host, submitted]) => ({ host, submitted })),
      blocked,
      more,
    };
  }

  async close(): Promise<void> {
    this.#closed = true;
    await this.#saved;
  }

  #add(entry: Entry): void {
    if (this.#closed) return;
    const next = this.#entries.size >= ENTRY_LIMIT ? ({ kind: "more" } as const) : entry;
    const line = JSON.stringify(next);
    if (this.#entries.has(line) || this.#entries.has(JSON.stringify(entry))) return;
    this.#entries.set(line, next);
    this.#saved = this.#saved
      .then(async () => {
        await mkdir(path.dirname(this.#file), { recursive: true, mode: 0o700 });
        await appendFile(this.#file, `${line}\n`, { mode: 0o600 });
      })
      .catch(() => undefined);
  }
}
