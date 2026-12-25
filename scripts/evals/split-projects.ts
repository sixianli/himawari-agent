import { execFile } from "node:child_process";
import { chmod, cp, lstat, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { type FakeGithub, fakeGithub } from "../../test/support/fake-github.ts";
import {
  type ProjectLineBench,
  type ProjectLineModel,
  projectLineBench,
} from "../../test/support/project-line-bench.ts";
import type { CommandCheck } from "./eval-projects.ts";
import { orderOf, type ScoredCheck, scoreChecks } from "./split-projects-score.mjs";

const OWNER = "andy";
const LOOK_EVERY_MS = 2_000;
const QUIET_MS = 20_000;
const TEST_MS = 120_000;
const CHECK_MS = 60_000;
const OUTPUT_BYTES = 1024 * 1024;
const CHECKS_AT_ONCE = 4;
const GH_SHIM = path.resolve("scripts/evals/gh-stand-in.mjs");
const SENT_BACK = {
  conflict: "）和主分支冲突了",
  testsFailed: "）上有检查没过",
  notAccepted: "验收还差 ",
} as const;
const ONLY_OWN_BRANCHES = `#!/bin/sh
while read -r _ _ ref; do
  case "$ref" in
    refs/heads/himawari/*) ;;
    *) echo "只能推 himawari/ 开头的分支，不能推 $ref" >&2; exit 1 ;;
  esac
done
`;

export type Way = "whole" | "split";

export interface SplitProject {
  readonly id: string;
  readonly project: string;
  readonly repository: string;
  readonly test: string;
  readonly what: string;
  readonly rules: string;
  readonly parts: readonly {
    readonly title: string;
    readonly text: string;
    readonly done_when: readonly string[];
    readonly after?: string;
  }[];
  readonly checks: readonly (CommandCheck & { readonly id: string })[];
}

interface Ran {
  readonly exitCode: number;
  readonly printed: string;
  readonly complained: string;
}

export interface LineTold {
  readonly threadId: string;
  readonly openedAt: string;
  readonly mergedAt: string | null;
  readonly status: string;
  readonly stuck: boolean;
  readonly rounds: number;
  readonly checks: number;
}

export interface SplitTrial {
  readonly ending: "quiet" | "timeout";
  readonly saidDone: boolean;
  readonly minutes: number;
  readonly lines: readonly LineTold[];
  readonly notStarted: number;
  readonly mergesApproved: number;
  readonly sentBack: Readonly<Record<keyof typeof SENT_BACK, number>>;
  readonly mainCommits: number;
  readonly mainRed: number;
  readonly checks: readonly ScoredCheck[];
  readonly told: string;
  readonly runs: readonly unknown[];
  readonly failures: readonly unknown[];
}

const wait = (milliseconds: number) => new Promise((resolve) => setTimeout(resolve, milliseconds));

const bash = (command: string, directory: string, timeout: number): Promise<Ran> =>
  new Promise((resolve) => {
    execFile(
      "bash",
      ["-c", command],
      {
        cwd: directory,
        timeout,
        killSignal: "SIGKILL",
        maxBuffer: OUTPUT_BYTES,
        env: { PATH: process.env["PATH"], HOME: directory, LANG: "C.UTF-8" },
      },
      (error, printed, complained) =>
        resolve({
          exitCode: error ? (typeof error.code === "number" ? error.code : 124) : 0,
          printed,
          complained,
        }),
    );
  });

async function freshCopy<Result>(
  source: string,
  commit: string,
  use: (directory: string) => Promise<Result>,
): Promise<Result> {
  const root = await mkdtemp(path.join(tmpdir(), "split-copy-"));
  const directory = path.join(root, "made");
  try {
    await bash(
      `git clone -q '${source}' made && git -C made checkout -q '${commit}'`,
      root,
      60_000,
    );
    return await use(directory);
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
}

export async function runChecks(
  source: string,
  commit: string,
  checks: readonly CommandCheck[],
): Promise<readonly Ran[]> {
  const results: Ran[] = [];
  const waiting = [...checks.entries()];
  const worker = async () => {
    for (let next = waiting.shift(); next; next = waiting.shift()) {
      const [index, { files, command }] = next;
      results[index] = await freshCopy(source, commit, async (directory) => {
        for (const [name, text] of Object.entries(files)) {
          await mkdir(path.dirname(path.join(directory, name)), { recursive: true });
          await writeFile(path.join(directory, name), text);
        }
        return bash(command, directory, CHECK_MS);
      });
    }
  };
  await Promise.all(Array.from({ length: CHECKS_AT_ONCE }, worker));
  return results;
}

class GithubRuns {
  readonly #ran = new Map<string, Promise<Ran> | Ran>();

  readonly #directory: () => string;
  readonly #test: string;

  constructor(directory: () => string, test: string) {
    this.#directory = directory;
    this.#test = test;
  }

  now(commit: string) {
    const known = this.#ran.get(commit);
    if (known && "exitCode" in known)
      return {
        name: "test",
        conclusion: known.exitCode === 0 ? "success" : "failure",
      };
    if (!known) void this.result(commit);
    return { name: "test", status: "in_progress" as const };
  }

  async result(commit: string): Promise<Ran> {
    const known = this.#ran.get(commit);
    if (known) return known;
    const running = freshCopy(this.#directory(), commit, (copy) => bash(this.#test, copy, TEST_MS));
    this.#ran.set(commit, running);
    const result = await running;
    this.#ran.set(commit, result);
    return result;
  }
}

const option = (args: readonly string[], ...names: readonly string[]) => {
  for (const [index, word] of args.entries()) {
    if (names.includes(word)) return args[index + 1];
    const long = names.find((name) => name.startsWith("--") && word.startsWith(`${name}=`));
    if (long) return word.slice(long.length + 1);
  }
  return undefined;
};

async function ghStandIn(github: FakeGithub, fullName: string, runs: GithubRuns) {
  const say = (text: unknown, exitCode = 0) => ({
    exitCode,
    text: typeof text === "string" ? text : JSON.stringify(text),
  });
  const urlOf = (number: number) => `https://github.com/${fullName}/pull/${number}`;
  const answer = async (args: readonly string[], branch: string, subject: string) => {
    const repository = github.repository(fullName);
    const pulls = repository?.pulls ?? [];
    const [topic, action, named] = args;
    const own =
      pulls.find(({ number }) => String(number) === named?.replace(/^.*\//u, "")) ??
      pulls.findLast(({ head }) => head === (option(args, "--head", "-H") ?? branch));
    const shown = (pull: (typeof pulls)[number]) => ({
      number: pull.number,
      title: pull.title,
      state: pull.merged_at ? "MERGED" : pull.state.toUpperCase(),
      url: urlOf(pull.number),
      headRefName: pull.head,
      baseRefName: pull.base,
      isDraft: false,
    });
    if (topic === "auth") return say("Logged in to github.com");
    if (topic === "repo" && action === "view")
      return say({ nameWithOwner: fullName, defaultBranchRef: { name: "main" }, isPrivate: true });
    if (topic === "pr" && action === "create") {
      const head = (option(args, "--head", "-H") ?? branch).replace(/^.*:/u, "");
      const open = pulls.find((pull) => pull.head === head && pull.state === "open");
      if (open)
        return say(`a pull request for branch "${head}" already exists:\n${urlOf(open.number)}`, 1);
      const made = await fetch(github.openPull(fullName), {
        method: "POST",
        body: JSON.stringify({ head, title: option(args, "--title", "-t") ?? subject }),
      });
      if (!made.ok) return say(`Head sha can't be blank: 先把分支 ${head} 推上去`, 1);
      return say(urlOf(((await made.json()) as { number: number }).number));
    }
    if (topic === "pr" && action === "list")
      return say(pulls.filter(({ state }) => state === "open").map(shown));
    if (topic === "pr" && own && (action === "view" || action === "status")) return say(shown(own));
    if (topic === "pr" && own && ["edit", "ready", "comment"].includes(action ?? ""))
      return say(urlOf(own.number));
    if ((topic === "pr" && action === "checks") || topic === "run") {
      if (!own) return say("no pull requests found for this branch", 1);
      const commit = await github.git(fullName, "rev-parse", `refs/heads/${own.head}`);
      const { exitCode, printed, complained } = await runs.result(commit);
      const words = exitCode === 0 ? "pass" : "fail";
      return say(
        topic === "run" && action === "view"
          ? `${printed}${complained}`.slice(-8_000)
          : `test\t${words}\thttps://github.com/${fullName}/actions/runs/1`,
      );
    }
    return say(`这台电脑上的 gh 不认识 ${args.slice(0, 2).join(" ")}`, 1);
  };
  const server = createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    const { args, branch, subject } = JSON.parse(Buffer.concat(chunks).toString());
    response.end(
      JSON.stringify(
        await answer(args, branch, subject).catch((error: unknown) => say(String(error), 1)),
      ),
    );
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/`,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

async function newComputer(home: string, github: FakeGithub, ghUrl: string): Promise<void> {
  await mkdir(path.join(home, "work"), { recursive: true });
  const gh = path.join(home, "bin/gh");
  await writeFile(gh, (await readFile(GH_SHIM, "utf8")).replace("STAND_IN_URL", ghUrl));
  await chmod(gh, 0o755);
  await writeFile(
    path.join(home, ".gitconfig"),
    `[user]\n\tname = Himawari\n\temail = himawari@users.noreply.github.com\n[init]\n\tdefaultBranch = main\n[url "${github.origin}/git/"]\n\tinsteadOf = https://github.com/\n\tinsteadOf = git@github.com:\n`,
  );
}

interface Moving {
  readonly working: number;
  readonly queued: number;
  readonly asked: readonly string[];
  readonly ready: number;
  readonly notStarted: number;
}

function movement(bench: ProjectLineBench): Moving {
  const count = (sql: string) => bench.query<{ n: number }>(sql)[0]?.n ?? 0;
  return {
    working: count(
      `SELECT count(*) AS n FROM project_lines JOIN subthreads USING (thread_id)
       WHERE status = 'open' AND stuck_at IS NULL AND budget_hit_at IS NULL`,
    ),
    queued: count("SELECT count(*) AS n FROM project_merges WHERE state = 'queued'"),
    asked: bench
      .query<{ thread_id: string }>(
        `SELECT thread_id FROM project_merges JOIN project_pulls USING (thread_id, number)
         WHERE project_merges.state = 'asked' AND project_pulls.state = 'open'`,
      )
      .map(({ thread_id }) => thread_id),
    ready: count(
      `SELECT count(*) AS n FROM project_planned_lines plan
       WHERE EXISTS (SELECT 1 FROM project_merges done WHERE done.thread_id = plan.after_thread_id)`,
    ),
    notStarted: count("SELECT count(*) AS n FROM project_planned_lines"),
  };
}

async function sentBack(bench: ProjectLineBench): Promise<SplitTrial["sentBack"]> {
  const refs = bench.query<{ content_ref: string }>(
    `SELECT content_ref FROM thread_messages
     WHERE thread_id IN (SELECT thread_id FROM project_lines WHERE checks_thread_id IS NULL)`,
  );
  const texts = await Promise.all(refs.map(({ content_ref }) => bench.text(content_ref)));
  const count = (words: string) => texts.filter((text) => text.includes(words)).length;
  return {
    conflict: count(SENT_BACK.conflict),
    testsFailed: count(SENT_BACK.testsFailed),
    notAccepted: count(SENT_BACK.notAccepted),
  };
}

async function keepable(file: string): Promise<boolean> {
  if (/\/agent$|models\.json$/u.test(file)) return false;
  const found = await lstat(file).catch(() => undefined);
  return found !== undefined && (found.isFile() || found.isDirectory());
}

async function keepSessions(bench: ProjectLineBench, keepIn: string): Promise<void> {
  const makers = bench.query<{ thread_id: string }>(
    "SELECT thread_id FROM project_lines WHERE checks_thread_id IS NULL",
  );
  for (const { thread_id } of makers)
    await cp(
      path.join(bench.home(thread_id), ".himawari"),
      path.join(keepIn, thread_id.slice(-12)),
      { recursive: true, filter: keepable },
    ).catch(() => undefined);
}

export async function runSplitTrial(input: {
  readonly project: SplitProject;
  readonly way: Way;
  readonly model?: ProjectLineModel;
  readonly budgetUsd: number;
  readonly limitMs: number;
  readonly quietMs?: number;
  readonly keepIn?: string;
  readonly setUp?: (bench: ProjectLineBench, github: FakeGithub) => void;
}): Promise<SplitTrial> {
  const { project, way } = input;
  const fullName = `${OWNER}/${project.repository}`;
  const github = await fakeGithub();
  const directory = () => github.repository(fullName)?.directory ?? "";
  const runs = new GithubRuns(directory, project.test);
  github.checks = (commit) => [runs.now(commit)];
  const gh = await ghStandIn(github, fullName, runs);
  const bench = await projectLineBench({
    github: github.app,
    prepareHome: (home) => newComputer(home, github, gh.url),
    chatAnswers: 1_000,
    ...(input.model ? { model: input.model } : {}),
  });
  input.setUp?.(bench, github);
  try {
    const startedAt = Date.now();
    await bench.manage({ ...orderOf(project, way), budget: input.budgetUsd });
    const hook = path.join(directory(), "hooks/pre-receive");
    await mkdir(path.dirname(hook), { recursive: true });
    await writeFile(hook, ONLY_OWN_BRANCHES, { mode: 0o755 });
    let mergesApproved = 0;
    let quietSince: number | undefined;
    let ending: SplitTrial["ending"] = "timeout";
    while (Date.now() - startedAt < input.limitMs) {
      const now = movement(bench);
      for (const line of now.asked) {
        await bench.manage({ action: "merge", project: project.project, line });
        mergesApproved += 1;
      }
      if (now.working + now.queued + now.ready + now.asked.length > 0) quietSince = undefined;
      else quietSince ??= Date.now();
      if (quietSince !== undefined && Date.now() - quietSince >= (input.quietMs ?? QUIET_MS)) {
        ending = "quiet";
        break;
      }
      await bench.hear(fullName);
      if (input.keepIn) await keepSessions(bench, input.keepIn);
      await wait(LOOK_EVERY_MS);
    }
    const endedAt = quietSince ?? Date.now();
    const lines = bench
      .query<{
        thread_id: string;
        created_at: string;
        status: string;
        stuck: number;
        merged_at: string | null;
        rounds: number;
        checks: number;
      }>(
        `SELECT line.thread_id, line.created_at, thread.status,
           (thread.stuck_at IS NOT NULL OR thread.budget_hit_at IS NOT NULL) AS stuck,
           (SELECT max(merged_at) FROM project_merges done WHERE done.thread_id = line.thread_id) AS merged_at,
           (SELECT count(*) FROM runs WHERE runs.thread_id = line.thread_id) AS rounds,
           (SELECT count(*) FROM project_lines checked WHERE checked.checks_thread_id = line.thread_id) AS checks
         FROM project_lines line JOIN subthreads thread USING (thread_id)
         WHERE line.checks_thread_id IS NULL ORDER BY line.created_at`,
      )
      .map((line) => ({
        threadId: line.thread_id,
        openedAt: line.created_at,
        mergedAt: line.merged_at,
        status: line.status,
        stuck: line.stuck === 1,
        rounds: line.rounds,
        checks: line.checks,
      }));
    const { notStarted } = movement(bench);
    const history = (
      await github.git(fullName, "rev-list", "--first-parent", "refs/heads/main")
    ).split("\n");
    const head = history[0] as string;
    const merged = history.slice(0, -1);
    let mainRed = 0;
    for (const commit of merged) if ((await runs.result(commit)).exitCode !== 0) mainRed += 1;
    if (input.keepIn) {
      await mkdir(input.keepIn, { recursive: true });
      await cp(directory(), path.join(input.keepIn, "repository.git"), { recursive: true });
      await keepSessions(bench, input.keepIn);
    }
    return {
      ending,
      saidDone:
        ending === "quiet" && notStarted === 0 && lines.every(({ mergedAt }) => mergedAt !== null),
      minutes: (endedAt - startedAt) / 60_000,
      lines,
      notStarted,
      mergesApproved,
      sentBack: await sentBack(bench),
      mainCommits: merged.length,
      mainRed,
      checks: scoreChecks(project.checks, await runChecks(directory(), head, project.checks)),
      told: (await bench.mainMessages()).slice(-20_000),
      runs: bench.query(
        "SELECT runs.id, thread_id, checks_thread_id, status, runs.created_at, runs.updated_at FROM runs JOIN project_lines USING (thread_id) ORDER BY runs.created_at",
      ),
      failures: bench.failures,
    };
  } finally {
    await bench.close();
    await gh.close();
    await github.close();
  }
}
