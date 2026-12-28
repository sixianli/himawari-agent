import { createHash } from "node:crypto";

export interface BrowserTabRecord {
  readonly session: string;
  readonly run: string | null;
  readonly usedAt: number;
  readonly own?: boolean;
}

export interface BrowserTabTurn {
  readonly session: string;
  readonly task: string;
  readonly run: string;
  readonly follows?: string;
  readonly own?: true;
}

interface TabWanted {
  readonly task: string;
  readonly run: string;
  readonly opening: boolean;
  readonly deadline: string;
  readonly own?: boolean;
}

interface Tab {
  readonly session: string;
  readonly own: boolean;
  run: string | null;
  follows: string | null;
  usedAt: number;
}

const OWN_TABS = "himawari";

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

  async take(input: TabWanted): Promise<BrowserTabTurn | null> {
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

  async giveTabTo(
    run: string,
    task: string,
    own: boolean,
    deadline: string,
  ): Promise<BrowserTabTurn> {
    const turn = await this.take({ task, run, opening: true, own, deadline });
    if (!turn) throw new Error("BROWSER_OPENING_WITHOUT_TAB");
    return turn;
  }

  async leftBy(task: string, run: string, own: boolean, deadline: string): Promise<string | null> {
    const tabs = await this.#tabsOf(task, deadline);
    return tabs.find((tab) => tab.run === run && tab.own === own)?.session ?? null;
  }

  #tabsOf(task: string, deadline: string): Promise<Tab[]> {
    const known = this.#tasks.get(task);
    if (known) return known;
    const loading = this.#open(browserSession(task), deadline).then((tabs) =>
      tabs.map((tab) => ({ ...tab, own: tab.own ?? false, follows: null })),
    );
    this.#tasks.set(task, loading);
    loading.catch(() => this.#tasks.delete(task));
    return loading;
  }

  async #take(input: TabWanted): Promise<BrowserTabTurn | null> {
    const { run } = input;
    const task = browserSession(input.task);
    const tabs = await this.#tabsOf(input.task, input.deadline);
    const fitting = tabs.filter(({ own }) => input.own === undefined || own === input.own);
    const newest = newestFirst(fitting);
    const use = (tab: Tab): BrowserTabTurn => {
      if (tab.run !== run) {
        tab.follows = tab.run;
        tab.run = run;
      }
      tab.usedAt = this.#now();
      const { session, follows, own } = tab;
      return {
        session,
        task,
        run,
        ...(follows === null ? {} : { follows }),
        ...(own ? { own } : {}),
      };
    };
    const mine = newest.find((tab) => tab.run === run);
    if (mine) return use(mine);
    for (const tab of newest)
      if (tab.run === null || (await this.#finished(tab.run))) return use(tab);
    if (fitting.length > 0 && !input.opening) return null;
    const own = input.own ?? false;
    const name = own ? `${OWN_TABS}\n${input.task}` : input.task;
    const tab: Tab = {
      session: browserSession(fitting.length === 0 ? name : `${name}\n${run}`),
      own,
      run,
      follows: null,
      usedAt: this.#now(),
    };
    tabs.push(tab);
    return use(tab);
  }
}
