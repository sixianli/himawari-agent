import { createHash } from "node:crypto";

export interface BrowserTabRecord {
  readonly session: string;
  readonly run: string | null;
  readonly usedAt: number;
}

export interface BrowserTabTurn {
  readonly session: string;
  readonly task: string;
  readonly run: string;
  readonly follows?: string;
}

interface Tab {
  readonly session: string;
  run: string | null;
  follows: string | null;
  usedAt: number;
}

export function browserSession(task: string): string {
  return createHash("sha256").update(task).digest("hex").slice(0, 32);
}

function newestFirst(tabs: readonly Tab[]): readonly Tab[] {
  return [...tabs].sort((a, b) => b.usedAt - a.usedAt);
}

export class BrowserTabs {
  readonly #finished: (runId: string) => Promise<boolean>;
  readonly #open: (task: string, deadline: string) => Promise<readonly BrowserTabRecord[]>;
  readonly #now: () => number;
  readonly #tasks = new Map<string, Promise<Tab[]>>();
  readonly #turns = new Map<string, Promise<unknown>>();

  constructor(options: {
    readonly finished: (runId: string) => Promise<boolean>;
    readonly open: (task: string, deadline: string) => Promise<readonly BrowserTabRecord[]>;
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
    const [newest] = newestFirst(await this.#tabsOf(task, deadline));
    return newest?.session ?? browserSession(task);
  }

  async giveTabTo(run: string, task: string, deadline: string): Promise<BrowserTabTurn> {
    const turn = await this.take({ task, run, opening: true, deadline });
    if (!turn) throw new Error("BROWSER_OPENING_WITHOUT_TAB");
    return turn;
  }

  async leftBy(task: string, run: string, deadline: string): Promise<string | null> {
    const tabs = await this.#tabsOf(task, deadline);
    return tabs.find((tab) => tab.run === run)?.session ?? null;
  }

  #tabsOf(task: string, deadline: string): Promise<Tab[]> {
    const known = this.#tasks.get(task);
    if (known) return known;
    const loading = this.#open(browserSession(task), deadline).then((tabs) =>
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
      const { session, follows } = tab;
      return { session, task, run, ...(follows === null ? {} : { follows }) };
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
