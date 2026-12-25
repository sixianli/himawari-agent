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

export interface KeptBrowserTurn {
  readonly run: string;
  readonly follows?: string;
}

export interface BrowserTabTurn extends KeptBrowserTurn {
  readonly session: string;
  readonly task: string;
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

function newestFirst(tabs: readonly Tab[]): readonly Tab[] {
  return [...tabs].sort((a, b) => b.usedAt - a.usedAt);
}

function turnFields(run: string, held: Held): KeptBrowserTurn {
  return held.run === run && held.follows !== null ? { run, follows: held.follows } : { run };
}

export class KeptBrowser {
  readonly #finished: (runId: string) => Promise<boolean>;
  readonly #heldBy: (deadline: string) => Promise<string | null>;
  readonly #displaced = new Set<string>();
  #held: Held | null = null;

  constructor(options: {
    readonly finished: (runId: string) => Promise<boolean>;
    readonly heldBy: (deadline: string) => Promise<string | null>;
  }) {
    this.#finished = options.finished;
    this.#heldBy = options.heldBy;
  }

  async leftBy(run: string, deadline: string): Promise<boolean> {
    return (await this.#holder(deadline)).run === run;
  }

  async giveTo(run: string, deadline: string): Promise<KeptBrowserTurn> {
    await this.#holder(deadline);
    this.take(run);
    return this.fields(run);
  }

  async turnOf(run: string, opening: boolean, deadline: string): Promise<"mine" | "taken"> {
    if (opening) return "mine";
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

  fields(run: string): KeptBrowserTurn {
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
    const [newest] = newestFirst(await this.#tabsOf(task, deadline));
    return newest?.session ?? browserSession(task);
  }

  async giveTabTo(run: string, task: string, deadline: string): Promise<string> {
    const turn = await this.take({ task, run, opening: true, deadline });
    if (!turn) throw new Error("BROWSER_OPENING_WITHOUT_TAB");
    return turn.session;
  }

  async leftBy(task: string, run: string, deadline: string): Promise<string | null> {
    const tabs = await this.#tabsOf(task, deadline);
    return tabs.find((tab) => tab.run === run)?.session ?? null;
  }

  kept(profile: KeptBrowserProfile): KeptBrowser {
    return this.#kept[profile];
  }

  settled(run: string): void {
    for (const kept of Object.values(this.#kept)) kept.settled(run);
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
    const newest = newestFirst(tabs);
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
