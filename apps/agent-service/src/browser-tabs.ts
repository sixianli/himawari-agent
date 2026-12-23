import { createHash } from "node:crypto";

export interface BrowserTabRecord {
  readonly session: string;
  readonly run: string | null;
  readonly usedAt: number;
}

export type KeptBrowserProfile = "owner" | "himawari";

export interface OpenBrowserTabs {
  readonly tabs: readonly BrowserTabRecord[];
  readonly heldBy: Readonly<Record<KeptBrowserProfile, string | null>>;
}

export interface BrowserTabTurn {
  readonly session: string;
  readonly task: string;
  readonly run: string;
  readonly follows?: string;
}

interface Held {
  run: string | null;
  follows: string | null;
}

interface Tab extends Held {
  readonly session: string;
  usedAt: number;
}

export function browserSession(task: string): string {
  return createHash("sha256").update(task).digest("hex").slice(0, 32);
}

function turnFields(run: string, held: Held): { readonly run: string; readonly follows?: string } {
  return held.run === run && held.follows !== null ? { run, follows: held.follows } : { run };
}

export class KeptBrowser {
  readonly #finished: (runId: string) => Promise<boolean>;
  readonly #asksOwner: (runId: string) => boolean;
  readonly #heldBy: (deadline: string) => Promise<string | null>;
  readonly #displaced = new Set<string>();
  #held: Held | null = null;

  constructor(options: {
    readonly finished: (runId: string) => Promise<boolean>;
    readonly asksOwner: (runId: string) => boolean;
    readonly heldBy: (deadline: string) => Promise<string | null>;
  }) {
    this.#finished = options.finished;
    this.#asksOwner = options.asksOwner;
    this.#heldBy = options.heldBy;
  }

  async turnOf(
    run: string,
    opening: boolean,
    deadline: string,
  ): Promise<"mine" | "taken" | "asking"> {
    if (opening) return this.holderAsksOwner(run) ? "asking" : "mine";
    const { run: holder } = await this.#holder(deadline);
    if (holder === run) return "mine";
    if (this.#displaced.has(run)) return "taken";
    if (holder !== null && !(await this.#finished(holder))) return "taken";
    if (this.#held?.run !== holder) return this.heldBy(run) ? "mine" : "taken";
    this.take(run);
    return "mine";
  }

  take(run: string): () => void {
    const before = this.#held;
    const holder = before?.run ?? null;
    if (holder === run) return () => undefined;
    const wasDisplaced = this.#displaced.delete(run);
    if (holder !== null) this.#displaced.add(holder);
    const taken: Held = { run, follows: holder };
    this.#held = taken;
    return () => {
      if (this.#held !== taken) return;
      this.#held = before;
      if (holder !== null) this.#displaced.delete(holder);
      if (wasDisplaced) this.#displaced.add(run);
    };
  }

  heldBy(run: string): boolean {
    return this.#held === null || this.#held.run === null || this.#held.run === run;
  }

  holderAsksOwner(run: string): boolean {
    const holder = this.#held?.run ?? null;
    return holder !== null && holder !== run && this.#asksOwner(holder);
  }

  fields(run: string): { readonly run: string; readonly follows?: string } {
    return turnFields(run, this.#held ?? { run: null, follows: null });
  }

  settled(run: string): void {
    this.#displaced.delete(run);
  }

  async #holder(deadline: string): Promise<Held> {
    if (this.#held === null) {
      const run = await this.#heldBy(deadline);
      this.#held ??= { run, follows: null };
    }
    return this.#held;
  }
}

export class BrowserTabs {
  readonly #finished: (runId: string) => Promise<boolean>;
  readonly #open: (task: string, deadline: string) => Promise<OpenBrowserTabs>;
  readonly #now: () => number;
  readonly #tasks = new Map<string, Promise<Tab[]>>();
  readonly #turns = new Map<string, Promise<unknown>>();
  readonly #waiting = new Map<string, number>();
  readonly #kept: Readonly<Record<KeptBrowserProfile, KeptBrowser>>;

  constructor(options: {
    readonly finished: (runId: string) => Promise<boolean>;
    readonly open: (task: string, deadline: string) => Promise<OpenBrowserTabs>;
    readonly now: () => number;
  }) {
    this.#finished = options.finished;
    this.#open = options.open;
    this.#now = options.now;
    const kept = (profile: KeptBrowserProfile) =>
      new KeptBrowser({
        finished: options.finished,
        asksOwner: (run) => this.#asksOwner(run),
        heldBy: async (deadline) =>
          (await options.open(browserSession(profile), deadline)).heldBy[profile],
      });
    this.#kept = { owner: kept("owner"), himawari: kept("himawari") };
  }

  async take(input: {
    readonly task: string;
    readonly run: string;
    readonly opening: boolean;
    readonly deadline: string;
  }): Promise<BrowserTabTurn | null> {
    const taking = (this.#turns.get(input.task) ?? Promise.resolve()).then(() => this.#take(input));
    const turn = taking.catch(() => undefined);
    this.#turns.set(input.task, turn);
    try {
      return await taking;
    } finally {
      if (this.#turns.get(input.task) === turn) this.#turns.delete(input.task);
    }
  }

  async shown(task: string, deadline: string): Promise<string> {
    const tabs = await this.#tabsOf(task, deadline);
    const newest = [...tabs].sort((a, b) => b.usedAt - a.usedAt);
    const asking = newest.find((tab) => tab.run !== null && this.#asksOwner(tab.run));
    return (asking ?? newest[0])?.session ?? browserSession(task);
  }

  kept(profile: KeptBrowserProfile): KeptBrowser {
    return this.#kept[profile];
  }

  asksOwner(run: string, waitMs: number): void {
    this.#waiting.set(run, this.#now() + waitMs);
  }

  answered(run: string): void {
    this.#waiting.delete(run);
  }

  settled(run: string): void {
    this.#waiting.delete(run);
    for (const kept of Object.values(this.#kept)) kept.settled(run);
  }

  #asksOwner(run: string): boolean {
    const until = this.#waiting.get(run);
    if (until === undefined) return false;
    if (until > this.#now()) return true;
    this.#waiting.delete(run);
    return false;
  }

  #tabsOf(task: string, deadline: string): Promise<Tab[]> {
    const known = this.#tasks.get(task);
    if (known) return known;
    const loading = this.#open(browserSession(task), deadline).then(({ tabs }) =>
      tabs.map((tab) => ({ ...tab, follows: null })),
    );
    this.#tasks.set(task, loading);
    loading.catch(() => this.#tasks.delete(task));
    return loading;
  }

  async #take(input: {
    readonly task: string;
    readonly run: string;
    readonly opening: boolean;
    readonly deadline: string;
  }): Promise<BrowserTabTurn | null> {
    const { run } = input;
    const task = browserSession(input.task);
    const tabs = await this.#tabsOf(input.task, input.deadline);
    const newest = [...tabs].sort((a, b) => b.usedAt - a.usedAt);
    const use = (tab: Tab): BrowserTabTurn => {
      if (tab.run !== run) {
        tab.follows = tab.run;
        tab.run = run;
      }
      tab.usedAt = this.#now();
      return { session: tab.session, task, ...turnFields(run, tab) };
    };
    const mine = newest.find((tab) => tab.run === run);
    if (mine) return use(mine);
    for (const tab of newest)
      if (tab.run === null || (await this.#finished(tab.run))) return use(tab);
    if (tabs.length > 0 && !input.opening) return null;
    const tab: Tab = {
      session: tabs.length === 0 ? task : browserSession(`${input.task}\n${run}`),
      run,
      follows: null,
      usedAt: this.#now(),
    };
    tabs.push(tab);
    return use(tab);
  }
}
