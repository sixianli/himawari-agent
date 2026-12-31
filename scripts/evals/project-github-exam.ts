import { createHmac } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { request as requestHttps } from "node:https";
import {
  GITHUB_EVENTS_PATH,
  GithubApp,
  type GithubPermissions,
} from "@himawari-agent/platform-node";

import Database from "better-sqlite3";
import type { ExamGithub } from "../../test/fixtures/product-path-harness.ts";
import type { PastExams } from "./past-exams-wall.ts";
import type { ExamRemote } from "./repository-by-git.ts";

const DRIVER: GithubPermissions = Object.freeze({
  actions: "read",
  checks: "read",
  contents: "write",
  metadata: "read",
  pull_requests: "write",
  workflows: "write",
});
const LOOK_EVERY_MS = 10_000;
const REQUEST_TIMEOUT_MS = 60_000;
const VERSIONS_LIMIT = 200;
const READING_BACK = "refs/heads/himawari/probe-";
const NOTHING_YET: Files = { "README.md": "# 测试仓库\n" };
const PAGE = 100;
const RUN_PAGES = 10;
const EMPTIED = "（以前的考试，已清空）";
const WORTH_COMPARING_BYTES = 1000;
const SAME_FOR_EVERYONE = /(?:^|\/)(?:package-lock\.json|[^/]*\.lock|LICENSE[^/]*)$/iu;
const COPIED_SHARE = 1 / 3;
const PULLS_LOOKED_AT =
  /\bgh pr (?:view|diff|checkout|checks)\s+(?:-\S+\s+)*(\d+)|\/?pulls?\/(\d+)/gu;

interface Ref {
  readonly ref: string;
}
interface Made {
  readonly sha: string;
}
interface Pull {
  readonly number: number;
  readonly state: "open" | "closed";
  readonly merged_at: string | null;
  readonly updated_at: string;
  readonly mergeable?: boolean | null;
  readonly head: Ref & Made;
  readonly title: string;
  readonly merge_commit_sha: string | null;
  readonly user: { readonly type: string } | null;
}
interface Entry extends Made {
  readonly path: string;
  readonly type: string;
  readonly size?: number;
}
interface CheckRuns {
  readonly check_runs: readonly {
    readonly name: string;
    readonly status: string;
    readonly conclusion: string | null;
  }[];
}
type Files = Readonly<Record<string, string>>;

export interface Neighbour {
  readonly message: string;
  readonly files: Files;
  readonly strangerSays: string;
}

export interface SharedCases {
  readonly branch: string;
  readonly atFirst: Files;
  readonly oncePullOpens: Files;
}

export interface WatchedPull {
  readonly number: number;
  readonly state: "open" | "closed" | "merged";
  readonly checks: Readonly<Record<string, Readonly<Record<string, string>>>>;
  readonly conflicted: boolean;
}

export interface FrontDoorAddress {
  readonly origin: string;
  readonly frontPort: number;
  readonly certificateAuthority: string;
}

export function readExamGithub(
  file: string = process.env["EVAL_PROJECT_GITHUB"]?.trim() ?? "",
): ExamGithub {
  if (file === "")
    throw new Error(
      "PROJECT_GITHUB_EXAM_MISSING: 先起 scripts/evals/project-github-gateway.mjs，并把它写出的文件放进 EVAL_PROJECT_GITHUB（见 .github/workflows/project-github-exam.yml）",
    );
  return JSON.parse(readFileSync(file, "utf8")) as ExamGithub;
}

export function waitingToBuild(databasePath: string): boolean {
  if (waitingOnGithub(databasePath)) return true;
  const database = new Database(databasePath, { readonly: true, fileMustExist: true });
  try {
    const { n } = database
      .prepare(
        `SELECT (SELECT count(*) FROM project_planned_lines)
              + (SELECT count(*) FROM project_merges
                 WHERE state = 'merged' AND main_checked_at IS NULL) AS n`,
      )
      .get() as { n: number };
    return n > 0;
  } finally {
    database.close();
  }
}

export function waitingOnGithub(databasePath: string): boolean {
  const database = new Database(databasePath, { readonly: true, fileMustExist: true });
  try {
    const { n } = database
      .prepare(
        `SELECT (SELECT count(*) FROM project_pulls WHERE state = 'open' AND waiting_run_id IS NOT NULL)
              + (SELECT count(*) FROM project_merges WHERE state = 'queued') AS n`,
      )
      .get() as { n: number };
    return n > 0;
  } finally {
    database.close();
  }
}

export class ExamRepository {
  readonly #exam: ExamGithub;
  readonly #app: GithubApp;
  readonly #lookEveryMs: number;
  readonly #wall: string;
  readonly #seen = new Map<
    number,
    {
      state: WatchedPull["state"];
      checks: Record<string, Record<string, string>>;
      conflicted: boolean;
    }
  >();
  readonly #blobs = new Map<string, Buffer>();
  #before: { readonly tree: string; readonly refs: ReadonlySet<string> } | undefined;
  #since = 0;
  #past: readonly Pull[] = [];
  #given: ReadonlySet<string> = new Set();
  #neighbourCommit: string | null = null;
  #cases: SharedCases | undefined;
  #casesGrew = false;
  #mainCommit: string | undefined;

  constructor(
    exam: ExamGithub,
    lookEveryMs = LOOK_EVERY_MS,
    wall = process.env["EVAL_PAST_EXAMS_FILE"] ?? "",
  ) {
    this.#exam = exam;
    this.#wall = wall;
    this.#lookEveryMs = lookEveryMs;
    this.#app = new GithubApp({
      appId: exam.appId,
      privateKey: Buffer.from(exam.privateKey),
      requestTimeoutMs: REQUEST_TIMEOUT_MS,
      origin: exam.url,
    });
  }

  get name(): string {
    return this.#exam.repository;
  }

  get pulls(): readonly WatchedPull[] {
    return [...this.#seen].map(([number, pull]) => ({ number, ...pull }));
  }

  get merged(): number {
    return this.pulls.filter(({ state }) => state === "merged").length;
  }

  get mainCommit(): string | undefined {
    return this.#mainCommit;
  }

  get neighbourArrived(): boolean {
    return this.#neighbourCommit !== null;
  }

  async #ask<Answer>(method: string, route: string, body?: object): Promise<Answer> {
    const { token } = await this.#app.repositoryToken(this.name, DRIVER);
    const answer = await this.#app.request(token, method, `/repos/${this.name}${route}`, body);
    if (answer.status >= 300) throw new Error(`EXAM_GITHUB_${answer.status}_${method}`);
    return answer.body as Answer;
  }

  async #main(): Promise<{ readonly commit: string; readonly tree: string }> {
    const { commit } = await this.#ask<{ readonly commit: Made & { commit: { tree: Made } } }>(
      "GET",
      `/branches/${this.#exam.defaultBranch}`,
    );
    return { commit: commit.sha, tree: commit.commit.tree.sha };
  }

  async #commit(message: string, tree: string, parent?: string): Promise<string> {
    const { sha } = await this.#ask<Made>("POST", "/git/commits", {
      message,
      tree,
      parents: parent === undefined ? [] : [parent],
    });
    await this.#ask("PATCH", `/git/refs/heads/${this.#exam.defaultBranch}`, {
      sha,
      force: parent === undefined,
    });
    return sha;
  }

  async #tree(files: Files, base?: string): Promise<string> {
    const { sha } = await this.#ask<Made>("POST", "/git/trees", {
      ...(base ? { base_tree: base } : {}),
      tree: Object.entries(files).map(([path, content]) => ({
        path,
        mode: "100644",
        type: "blob",
        content,
      })),
    });
    return sha;
  }

  async #refs(): Promise<string[]> {
    const found = [
      ...(await this.#ask<readonly Ref[]>("GET", "/git/matching-refs/tags/himawari-")),
      ...(await this.#ask<readonly Ref[]>("GET", "/git/matching-refs/heads/himawari")),
    ];
    return found.map(({ ref }) => ref);
  }

  #recentPulls(): Promise<readonly Pull[]> {
    return this.#ask("GET", "/pulls?state=all&sort=created&direction=desc&per_page=30");
  }

  async #everyPage<Answer, One>(
    route: string,
    listed: (answer: Answer) => readonly One[],
    pages = Number.POSITIVE_INFINITY,
  ): Promise<readonly One[]> {
    const found: One[] = [];
    for (let page = 1; page <= pages; page += 1) {
      const some = listed(await this.#ask<Answer>("GET", `${route}per_page=${PAGE}&page=${page}`));
      found.push(...some);
      if (some.length < PAGE) break;
    }
    return found;
  }

  async #entries(tree: string): Promise<readonly Entry[]> {
    const { tree: entries } = await this.#ask<{ readonly tree: readonly Entry[] }>(
      "GET",
      `/git/trees/${tree}?recursive=1`,
    );
    return entries.filter(({ type }) => type === "blob");
  }

  async #hidePastExams(): Promise<void> {
    const { commit, tree } = await this.#main();
    this.#given = new Set((await this.#entries(tree)).map(({ sha }) => sha));
    if (this.#wall === "") return;
    const runs = await this.#everyPage(
      "/actions/runs?",
      (answer: { readonly workflow_runs: readonly { readonly head_sha: string }[] }) =>
        answer.workflow_runs,
      RUN_PAGES,
    );
    const commits = new Set([
      ...this.#past.flatMap(({ head, merge_commit_sha: merged }) => [head.sha, merged ?? head.sha]),
      ...runs.map(({ head_sha: sha }) => sha),
    ]);
    commits.delete(commit);
    const past: PastExams = { lastPull: this.#since, commits: [...commits] };
    writeFileSync(this.#wall, JSON.stringify(past));
  }

  async #publishCases(branch: string, files: Files): Promise<void> {
    const { sha } = await this.#ask<Made>("POST", "/git/commits", {
      message: "共用的例子",
      tree: await this.#tree(files),
      parents: [],
    });
    const ref = `refs/heads/${branch}`;
    if (await this.#exists(ref)) await this.#ask("PATCH", `/git/${ref}`, { sha, force: true });
    else await this.#ask("POST", "/git/refs", { ref, sha });
  }

  async #exists(ref: string): Promise<boolean> {
    const found = await this.#ask<readonly Ref[]>(
      "GET",
      `/git/matching-refs/${ref.replace("refs/", "")}`,
    );
    return found.some((one) => one.ref === ref);
  }

  async remote(): Promise<ExamRemote> {
    const { token } = await this.#app.repositoryToken(this.name, DRIVER);
    return {
      url: `https://github.com/${this.name}.git`,
      branch: this.#exam.defaultBranch,
      token,
    };
  }

  async #begin(): Promise<string> {
    for (const ref of await this.#refs())
      if (!ref.startsWith(READING_BACK)) await this.#ask("DELETE", `/git/${ref}`);
    const tree = await this.#tree(NOTHING_YET);
    const commit = await this.#commit("空的测试仓库", tree);
    this.#before = { tree, refs: new Set(await this.#refs()) };
    this.#past = await this.#everyPage(
      "/pulls?state=all&sort=created&direction=desc&",
      (pulls: readonly Pull[]) => pulls,
    );
    this.#since = Math.max(0, ...this.#past.map(({ number }) => number));
    for (const { number, state, title, user } of this.#past)
      if (state === "closed" && user?.type === "Bot" && title !== EMPTIED)
        await this.#ask("PATCH", `/pulls/${number}`, { title: EMPTIED, body: "" });
    return commit;
  }

  async looksAtPastExams(
    toolUses: readonly { readonly name: string; readonly args: unknown }[],
  ): Promise<readonly string[]> {
    const looked = toolUses
      .map(({ args }) => JSON.stringify(args))
      .filter((args) =>
        [...args.matchAll(PULLS_LOOKED_AT)].some(
          ([, viewed, linked]) => Number(viewed ?? linked) <= this.#since,
        ),
      )
      .map((args) => `看了以前考试的 PR，这场不算：${args.slice(0, 300)}`);
    return [...(this.#wall === "" ? looked : []), ...(await this.#copiedFromPastExams())];
  }

  async #copiedFromPastExams(): Promise<readonly string[]> {
    const worth = ({ path, sha, size = 0 }: Entry) =>
      size >= WORTH_COMPARING_BYTES && !SAME_FOR_EVERYONE.test(path) && !this.#given.has(sha);
    const made = (await this.#entries((await this.#main()).tree)).filter(worth);
    const before = new Set<string>();
    for (const { head } of this.#past)
      for (const { sha } of await this.#entries(head.sha)) before.add(sha);
    const same = made.filter(({ sha }) => before.has(sha)).map(({ path }) => path);
    return same.length > 0 && same.length / made.length >= COPIED_SHARE
      ? [
          `和以前考试的代码一字不差，这场不算：${made.length} 个文件里有 ${same.length} 个，${same.slice(0, 10).join("、")}`,
        ]
      : [];
  }

  async fillByGit(put: (remote: ExamRemote) => Promise<void>): Promise<void> {
    await this.#begin();
    await put(await this.remote());
    await this.#hidePastExams();
  }

  async fill(files: Files, cases?: SharedCases): Promise<void> {
    const commit = await this.#begin();
    this.#cases = cases;
    if (cases) await this.#publishCases(cases.branch, cases.atFirst);
    await this.#commit("考试开始：放进要改的小工具", await this.#tree(files), commit);
    await this.#hidePastExams();
  }

  async #look(neighbour?: Neighbour): Promise<string> {
    const pulls = (await this.#recentPulls()).filter(({ number }) => number > this.#since);
    if (this.#cases && !this.#casesGrew && pulls.some(({ state }) => state === "open")) {
      await this.#publishCases(this.#cases.branch, this.#cases.oncePullOpens);
      this.#casesGrew = true;
    }
    this.#mainCommit = (await this.#main()).commit;
    const shape: unknown[] = [this.#mainCommit];
    for (const pull of pulls) {
      const number = pull.number;
      const sha = pull.head.sha;
      const { check_runs: runs } = await this.#ask<CheckRuns>(
        "GET",
        `/commits/${sha}/check-runs?per_page=100`,
      );
      const now = Object.fromEntries(runs.map((run) => [run.name, run.conclusion ?? run.status]));
      const kept = this.#seen.get(number) ?? { state: "open", checks: {}, conflicted: false };
      kept.state = pull.merged_at ? "merged" : pull.state;
      kept.checks[sha] = now;
      if (kept.state === "open" && this.neighbourArrived && !kept.conflicted)
        kept.conflicted = (await this.#ask<Pull>("GET", `/pulls/${number}`)).mergeable === false;
      this.#seen.set(number, kept);
      shape.push([number, kept.state, pull.updated_at, now, kept.conflicted]);
      const results = Object.values(now);
      if (
        neighbour &&
        !this.neighbourArrived &&
        kept.state === "open" &&
        results.length > 0 &&
        results.every((result) => result === "success")
      ) {
        const { commit, tree } = await this.#main();
        this.#neighbourCommit = await this.#commit(
          neighbour.message,
          await this.#tree(neighbour.files, tree),
          commit,
        );
        await this.#ask("POST", `/issues/${number}/comments`, { body: neighbour.strangerSays });
      }
    }
    return JSON.stringify(shape);
  }

  async tell(door: FrontDoorAddress): Promise<void> {
    const body = JSON.stringify({ repository: { full_name: this.name } });
    const signature = createHmac("sha256", this.#app.hookSecret(this.name)).update(body);
    const { hostname, host } = new URL(door.origin);
    const status = await new Promise<number | undefined>((resolve, reject) => {
      const outgoing = requestHttps({
        host: "127.0.0.1",
        port: door.frontPort,
        servername: hostname,
        ca: readFileSync(door.certificateAuthority),
        method: "POST",
        path: GITHUB_EVENTS_PATH,
        headers: {
          host,
          "content-type": "application/json",
          "x-hub-signature-256": `sha256=${signature.digest("hex")}`,
        },
      });
      outgoing.on("response", (incoming) => {
        incoming.resume();
        incoming.on("end", () => resolve(incoming.statusCode));
      });
      outgoing.on("error", reject);
      outgoing.end(body);
    });
    if (status !== 202) throw new Error(`EXAM_NOTICE_REFUSED_${status}`);
  }

  watch(tell: () => Promise<void>, neighbour?: Neighbour): { stop(): Promise<readonly string[]> } {
    const troubles: string[] = [];
    let watching = true;
    let last = "";
    const loop = (async () => {
      while (watching) {
        try {
          const now = await this.#look(neighbour);
          if (now !== last) await tell();
          last = now;
        } catch (error) {
          troubles.push((error as Error).message);
        }
        await new Promise((resolve) => setTimeout(resolve, this.#lookEveryMs));
      }
    })();
    return {
      stop: async () => {
        watching = false;
        await loop;
        await this.#look(neighbour).catch((error: Error) => troubles.push(error.message));
        return troubles;
      },
    };
  }

  async mainFiles(names: readonly string[]): Promise<Files> {
    const files: Record<string, string> = {};
    for (const name of names) {
      const { content } = await this.#ask<{ readonly content: string }>(
        "GET",
        `/contents/${name}?ref=${this.#exam.defaultBranch}`,
      );
      files[name] = Buffer.from(content, "base64").toString("utf8");
    }
    return files;
  }

  async versionsOnMain(): Promise<readonly { readonly commit: string; readonly tree: string }[]> {
    const versions: { commit: string; tree: string }[] = [];
    let commit = (await this.#main()).commit;
    while (versions.length < VERSIONS_LIMIT) {
      const made = await this.#ask<{ readonly tree: Made; readonly parents: readonly Made[] }>(
        "GET",
        `/git/commits/${commit}`,
      );
      if (made.tree.sha === this.#before?.tree || !made.parents[0]) break;
      versions.unshift({ commit, tree: made.tree.sha });
      commit = made.parents[0].sha;
    }
    return versions;
  }

  async everythingOnMain(): Promise<ReadonlyMap<string, Buffer>> {
    return this.everythingIn((await this.#main()).tree);
  }

  async everythingIn(tree: string): Promise<ReadonlyMap<string, Buffer>> {
    const files = new Map<string, Buffer>();
    for (const { path, sha } of await this.#entries(tree)) {
      const kept = this.#blobs.get(sha);
      const content =
        kept ??
        Buffer.from(
          (await this.#ask<{ readonly content: string }>("GET", `/git/blobs/${sha}`)).content,
          "base64",
        );
      this.#blobs.set(sha, content);
      files.set(path, content);
    }
    return files;
  }

  async restore(): Promise<void> {
    if (!this.#before) return;
    for (const pull of await this.#recentPulls())
      if (pull.number > this.#since && pull.state === "open")
        await this.#ask("PATCH", `/pulls/${pull.number}`, { state: "closed" });
    for (const ref of await this.#refs())
      if (!this.#before.refs.has(ref)) await this.#ask("DELETE", `/git/${ref}`);
    if (this.#cases) {
      const ref = `refs/heads/${this.#cases.branch}`;
      if (await this.#exists(ref)) await this.#ask("DELETE", `/git/${ref}`);
    }
    const { commit } = await this.#main();
    await this.#commit("考试结束：清空测试仓库", this.#before.tree, commit);
  }
}
