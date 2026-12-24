import { createHash } from "node:crypto";

export interface BrowserTabRecord {
  readonly session: string;
  readonly run: string | null;
  readonly usedAt: number;
}

export interface OpenBrowserTabs {
  readonly tabs: readonly BrowserTabRecord[];
  readonly ownerRun: string | null;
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

export class BrowserTabs {
  readonly #finished: (runId: string) => Promise<boolean>;
  readonly #open: (task: string, deadline: string) => Promise<OpenBrowserTabs>;
  readonly #now: () => number;
  readonly #tasks = new Map<string, Promise<Tab[]>>();
  readonly #turns = new Map<string, Promise<unknown>>();
  readonly #waiting = new Map<string, number>();
  readonly #displaced = new Set<string>();
  #owner: Held | null = null;

  constructor(options: {
    readonly finished: (runId: string) => Promise<boolean>;
    readonly open: (task: string, deadline: string) => Promise<OpenBrowserTabs>;
    readonly now: () => number;
  }) {
    this.#finished = options.finished;
    this.#open = options.open;
    this.#now = options.now;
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

  async ownerFor(
    run: string,
    opening: boolean,
    deadline: string,
  ): Promise<"mine" | "taken" | "asking"> {
    if (opening) return this.ownerAsking(run) ? "asking" : "mine";
    const { run: holder } = await this.#ownerHeld(deadline);
    if (holder === run) return "mine";
    if (this.#displaced.has(run)) return "taken";
    if (holder !== null && !(await this.#finished(holder))) return "taken";
    if (this.#owner?.run !== holder) return this.ownerHeldBy(run) ? "mine" : "taken";
    this.takeOwner(run);
    return "mine";
  }

  takeOwner(run: string): () => void {
    const before = this.#owner;
    const holder = before?.run ?? null;
    if (holder === run) return () => undefined;
    const wasDisplaced = this.#displaced.delete(run);
    if (holder !== null) this.#displaced.add(holder);
    const taken: Held = { run, follows: holder };
    this.#owner = taken;
    return () => {
      if (this.#owner !== taken) return;
      this.#owner = before;
      if (holder !== null) this.#displaced.delete(holder);
      if (wasDisplaced) this.#displaced.add(run);
    };
  }

  ownerHeldBy(run: string): boolean {
    return this.#owner === null || this.#owner.run === null || this.#owner.run === run;
  }

  ownerAsking(run: string): boolean {
    const holder = this.#owner?.run ?? null;
    return holder !== null && holder !== run && this.#asksOwner(holder);
  }

  ownerFields(run: string): { readonly run: string; readonly follows?: string } {
    return turnFields(run, this.#owner ?? { run: null, follows: null });
  }

  asksOwner(run: string, waitMs: number): void {
    this.#waiting.set(run, this.#now() + waitMs);
  }

  answered(run: string): void {
    this.#waiting.delete(run);
  }

  settled(run: string): void {
    this.#waiting.delete(run);
    this.#displaced.delete(run);
  }

  #asksOwner(run: string): boolean {
    const until = this.#waiting.get(run);
    if (until === undefined) return false;
    if (until > this.#now()) return true;
    this.#waiting.delete(run);
    return false;
  }

  async #ownerHeld(deadline: string): Promise<Held> {
    if (this.#owner === null) {
      const { ownerRun } = await this.#open(browserSession("owner"), deadline);
      this.#owner ??= { run: ownerRun, follows: null };
    }
    return this.#owner;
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
