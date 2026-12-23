import { appendFile, mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  type DraftPaths,
  draftNews,
  draftPaths,
  draftStoreRoot,
  mountDraft,
  refreshDraft,
  removeDraft,
  settleDraft,
} from "../../packages/runtime-sandbox/src/user-computer/drafts.ts";

const enabled = process.env["HIMAWARI_COMPUTER_QUALIFICATION"] === "1";
const draftDescribe = enabled ? describe : describe.skip;

const ORDERS = 200;
const STEPS = 14;
const TIMEOUT_MS = 10_000;
const HASH_LIMIT_BYTES = 256;
const NEWS_LIMIT = 2;
const REPORT = {
  scope: "workspace",
  skipNames: ["node_modules"],
  limit: 100,
  hashLimitBytes: HASH_LIMIT_BYTES,
};
const LARGE = `${"大".repeat(HASH_LIMIT_BYTES)}\n`;
const FILES: Readonly<Record<string, string>> = {
  "workspace/plan.md": "start-plan\n",
  "workspace/site/index.html": "start-index\n",
  "workspace/large.csv": `start-large\n${LARGE}`,
  "workspace/node_modules/tool.js": "start-tool\n",
  ".config/tool.ini": "start-config\n",
};
const TARGETS = [...Object.keys(FILES), "workspace/site/new.html", "workspace/fresh/notes.md"];

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

function dice(seed: number) {
  let state = seed;
  const next = () => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296;
  };
  return {
    chance: (share: number) => next() < share,
    pick: <T>(items: readonly T[]) => items[Math.floor(next() * items.length)] as T,
  };
}

const contentOf = (file: string) => readFile(file, "utf8").catch(() => null);
const marksIn = (text: string | null) => new Set(text?.match(/(?:start|round)-[a-z0-9-]+/g) ?? []);
const shownPath = (file: string) =>
  file.startsWith("workspace/") ? file.slice("workspace/".length) : `~/${file}`;

async function home() {
  const state = await mkdtemp(path.join(tmpdir(), "draft-saves-"));
  cleanups.push(() => rm(state, { recursive: true, force: true }));
  const lower = path.join(state, "home");
  for (const [file, text] of Object.entries(FILES)) {
    await mkdir(path.dirname(path.join(lower, file)), { recursive: true });
    await writeFile(path.join(lower, file), text);
  }
  await mkdir(draftStoreRoot(state, "owner"), { recursive: true });
  await new Promise((resolve) => setTimeout(resolve, 5));
  const open = async (key: string) => {
    const paths = draftPaths(state, "owner", key);
    const mount = () =>
      mountDraft({ lower, paths, openedAt: new Date().toISOString(), timeoutMs: TIMEOUT_MS });
    await mount();
    const close = () => removeDraft(paths, TIMEOUT_MS);
    cleanups.push(close);
    return paths;
  };
  return { lower, open };
}

interface Attempt {
  readonly file: string;
  readonly mark: string | null;
  readonly knew: string | null | undefined;
}

interface LongCommand {
  readonly file: string;
  readonly knew: string | null;
}

class Round {
  readonly memory = new Map<string, string | null>();
  readonly name: string;
  readonly #lower: string;
  readonly #paths: DraftPaths;
  readonly #heard = new Map<string, number>();
  #calls = 0;
  #batch = 0;
  running = 0;
  long: LongCommand | null = null;

  constructor(name: string, lower: string, paths: DraftPaths) {
    this.name = name;
    this.#lower = lower;
    this.#paths = paths;
  }

  nextBatch() {
    this.#batch++;
  }

  view(file: string) {
    return path.join(this.#paths.view, file);
  }

  async begin(): Promise<void> {
    await refreshDraft({
      lower: this.#lower,
      paths: this.#paths,
      timeoutMs: TIMEOUT_MS,
      othersRunning: this.running > 0,
      heard: [...this.#heard].filter(([, batch]) => batch !== this.#batch).map(([id]) => id),
    });
    this.running++;
  }

  end() {
    this.running--;
  }

  async settle(modelSees: boolean): Promise<readonly string[]> {
    const settled = await settleDraft({
      lower: this.#lower,
      paths: this.#paths,
      settleId: `call-${this.#calls++}`,
      report: REPORT,
      othersRunning: this.running > 0,
    });
    const conflicts = settled.changes.filter((change) => change.conflict);
    if (modelSees) {
      const news = await draftNews({
        paths: this.#paths,
        othersRunning: this.running > 0,
        report: { ...REPORT, limit: NEWS_LIMIT },
        heard: [...this.#heard.keys()],
      });
      for (const { newsId } of conflicts) if (newsId) this.#heard.set(newsId, this.#batch);
      for (const { id } of [...news.latest, ...news.waiting]) this.#heard.set(id, this.#batch);
      const told = new Set(
        [...conflicts, ...news.latest, ...news.waiting].map((item) => item.path),
      );
      for (const file of TARGETS) if (told.has(shownPath(file))) this.memory.delete(file);
    }
    for (const file of TARGETS) if (file.includes("node_modules")) this.memory.delete(file);
    return conflicts.map((change) => change.path);
  }

  mark() {
    return `round-${this.name}-${this.#batch}-${this.#calls}-${Math.random().toString(36).slice(2, 8)}`;
  }
}

async function finishLong(round: Round, { file, knew }: LongCommand): Promise<Attempt> {
  const mark = round.mark();
  const viewed = round.view(file);
  await mkdir(path.dirname(viewed), { recursive: true });
  await writeFile(viewed, `${knew ?? ""}${mark}\n`);
  round.memory.delete(file);
  round.long = null;
  return { file, mark, knew };
}

async function act(round: Round, file: string, roll: ReturnType<typeof dice>): Promise<Attempt> {
  const viewed = round.view(file);
  const knew = round.memory.get(file);
  if (knew === undefined) {
    round.memory.set(file, await contentOf(viewed));
    return { file, mark: null, knew };
  }
  if (knew !== null && roll.chance(0.2)) {
    await rm(viewed, { force: true });
    round.memory.set(file, null);
    return { file, mark: null, knew };
  }
  const mark = round.mark();
  await mkdir(path.dirname(viewed), { recursive: true });
  if (roll.chance(0.3)) {
    await appendFile(viewed, `${mark}\n`);
    round.memory.delete(file);
  } else {
    const text = `${knew ?? ""}${mark}\n`;
    if (roll.chance(0.5)) await writeFile(viewed, text);
    else {
      await writeFile(`${viewed}.part`, text);
      await rename(`${viewed}.part`, viewed);
    }
    round.memory.set(file, text);
  }
  return { file, mark, knew };
}

draftDescribe("两轮同时改同一批文件（真的草稿层）", () => {
  it(`[I-261223-xkg9] 随机 ${ORDERS} 种先后：先存的从不被悄悄盖掉，没存上的每次都报出来`, async () => {
    let refusals = 0;
    let saves = 0;
    for (let seed = 1; seed <= ORDERS; seed++) {
      const roll = dice(seed);
      const { lower, open } = await home();
      const rounds = [
        new Round("a", lower, await open("a".repeat(16))),
        new Round("b", lower, await open("b".repeat(16))),
      ] as const;
      const log: string[] = [];
      let before = new Map<string, string | null>();
      const snapshot = async () =>
        new Map(
          await Promise.all(
            TARGETS.map(async (file) => [file, await contentOf(path.join(lower, file))] as const),
          ),
        );
      before = await snapshot();
      for (let step = 0; step < STEPS; step++) {
        const together = roll.chance(0.5);
        const acting = together ? rounds : [roll.pick(rounds)];
        const shared = roll.pick(TARGETS);
        const attempts = new Map<Round, readonly Attempt[]>();
        const settling: { readonly round: Round; readonly modelSees: boolean }[] = [];
        for (const round of acting) {
          const done: Attempt[] = [];
          attempts.set(round, done);
          if (round.long && roll.chance(0.3)) {
            done.push(await finishLong(round, round.long));
            round.end();
            settling.push({ round, modelSees: false });
            if (roll.chance(0.5)) continue;
          }
          if (roll.chance(0.8)) round.nextBatch();
          if (!round.long && roll.chance(0.1)) {
            await round.begin();
            const file = roll.pick(TARGETS);
            round.long = {
              file,
              knew: round.memory.get(file) ?? (await contentOf(round.view(file))),
            };
            round.nextBatch();
          }
          await round.begin();
          done.push(await act(round, together ? shared : roll.pick(TARGETS), roll));
          round.end();
          settling.push({ round, modelSees: true });
        }
        const refused = new Map(acting.map((round) => [round, [] as string[]]));
        await Promise.all(
          settling.map(async ({ round, modelSees }) =>
            refused.get(round)?.push(...(await round.settle(modelSees))),
          ),
        );
        const after = await snapshot();
        const said = acting.map((round) => ({
          name: round.name,
          refused: refused.get(round) ?? [],
          attempts: attempts.get(round) ?? [],
        }));
        log.push(
          JSON.stringify(said, (key, value: unknown) =>
            key === "knew" && typeof value === "string" ? [...marksIn(value)] : value,
          ),
        );
        const trail = `先后 ${seed} 第 ${step} 步\n${log.join("\n")}`;
        for (const { refused, attempts } of said)
          for (const { file, mark } of attempts) {
            if (mark === null) continue;
            const reported = refused.includes(shownPath(file));
            if (reported) refusals++;
            else {
              saves++;
              expect(marksIn(after.get(file) ?? null).has(mark), trail).toBe(true);
            }
          }
        for (const file of TARGETS) {
          const left = marksIn(after.get(file) ?? null);
          const lost = [...marksIn(before.get(file) ?? null)].filter((mark) => !left.has(mark));
          if (lost.length === 0) continue;
          const knowingly = said.some(({ name, refused, attempts }) =>
            attempts.some(
              (attempt) =>
                attempt.file === file &&
                !refused.includes(shownPath(file)) &&
                lost.every(
                  (mark) =>
                    mark.startsWith(`round-${name}-`) ||
                    (attempt.mark === null && marksIn(attempt.knew ?? null).has(mark)),
                ),
            ),
          );
          expect(knowingly, `${trail}\n${file} 少了 ${lost.join("、")}`).toBe(true);
        }
        before = after;
      }
      for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
    }
    expect(refusals).toBeGreaterThan(ORDERS / 10);
    expect(saves).toBeGreaterThan(ORDERS);
  }, 600_000);
});
