import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import {
  findLastRanBase,
  getJson,
  getPages,
  jobMatches,
  markFromAnyAttempt,
  NIGHTLY_RUN_TITLE,
} from "./main-green.mjs";

const APPLE_CLIENT = [
  /^clients\/apple\//u,
  /^\.github\/workflows\/apple\.yml$/u,
  /^scripts\/ci\/(?:apple-scope|apple-ui-tests|iphone-suite|main-green|simulator-room)\.mjs$/u,
];

export const PULL_REQUEST_CHECK = "apple/iphone";

export const APPLE_ROOT = "clients/apple/";
const WORKFLOWS = ".github/workflows/";
const WORKFLOW_FILE = /^\.github\/workflows\/[^/]+\.ya?ml$/u;
const SWIFT_PACKAGE_DEFAULT_ROOTS = ["Sources/", "Tests/"];
const TEXT_LIMIT = 2 * 1024 * 1024;

export const PULL_REQUEST_WORKFLOW = ".github/workflows/apple.yml";
const SUITE_RUNNER = "scripts/ci/iphone-suite.mjs";
const forEveryRun = (file) => WORKFLOW_FILE.test(file) || file === SUITE_RUNNER;
export const forPullRequests = (file) => file === PULL_REQUEST_WORKFLOW;

const trackedFiles = (root) =>
  String(
    execFileSync("git", ["ls-files", "-z", "--", APPLE_ROOT, WORKFLOWS, SUITE_RUNNER], {
      cwd: root,
    }),
  )
    .split("\0")
    .filter(Boolean);

const readText = (root, file) => {
  try {
    const text = readFileSync(path.join(root, file));
    if (text.length > TEXT_LIMIT || text.includes(0)) return "";
    return text.toString("utf8");
  } catch {
    return "";
  }
};

export function appleBuildRoots(tracked, read) {
  const roots = new Set();
  for (const file of tracked) {
    const project = file.match(/^(.*\/)[^/]+\.xcodeproj\//u);
    if (project) roots.add(project[1]);
    if (path.posix.basename(file) === "Package.swift") {
      const directory = path.posix.dirname(file);
      roots.add(file);
      roots.add(`${directory}/Package.resolved`);
      for (const sub of SWIFT_PACKAGE_DEFAULT_ROOTS) roots.add(`${directory}/${sub}`);
      for (const [, custom] of read(file).matchAll(/\bpath:\s*"([^"]+)"/gu))
        roots.add(`${path.posix.join(directory, custom)}/`);
    }
  }
  return [...roots];
}

export function mentions({ from, text }, file) {
  if (!text.includes(path.posix.basename(file))) return false;
  const relative = file.slice(APPLE_ROOT.length);
  return (
    text.includes(file) ||
    (relative.includes("/") && text.includes(relative)) ||
    (from.startsWith(APPLE_ROOT) &&
      text.includes(path.posix.relative(path.posix.dirname(from), file)))
  );
}

export function appleInputFilter(options) {
  let isInput;
  return (file) => {
    isInput ??= readAppleInputs(options);
    return isInput(file);
  };
}

function readAppleInputs({ root = process.cwd(), tracked, read, startsFrom = forEveryRun } = {}) {
  try {
    const listed = tracked ?? trackedFiles(root);
    const files = listed.filter((file) => file.startsWith(APPLE_ROOT));
    const starts = listed.filter(startsFrom);
    if (starts.length === 0) return () => true;
    const readFile = read ?? ((file) => readText(root, file));
    const buildRoots = appleBuildRoots(files, readFile);
    if (buildRoots.length === 0) return () => true;
    const underBuildRoot = (file) =>
      buildRoots.some((prefix) =>
        prefix.endsWith("/") ? file.startsWith(prefix) : file === prefix,
      );
    const source = (from) => ({ from, text: readFile(from) });
    const corpus = [...starts, ...files.filter(underBuildRoot)].map(source);
    const inputs = new Set(files.filter(underBuildRoot));
    let pending = files.filter((file) => !inputs.has(file));
    for (let unread = corpus; unread.length > 0 && pending.length > 0; ) {
      const found = new Set(
        pending.filter((file) => unread.some((entry) => mentions(entry, file))),
      );
      pending = pending.filter((file) => !found.has(file));
      unread = [...found].map(source);
      for (const file of found) inputs.add(file);
      corpus.push(...unread);
    }
    const known = new Set(files);
    return (file) =>
      !file.startsWith(APPLE_ROOT) ||
      underBuildRoot(file) ||
      inputs.has(file) ||
      (!known.has(file) && corpus.some((entry) => mentions(entry, file)));
  } catch {
    return () => true;
  }
}

export function touchesAppleClient(files, isInput = () => true) {
  if (files === null) return true;
  return files.some((file) => APPLE_CLIENT.some((pattern) => pattern.test(file)) && isInput(file));
}

const DOCUMENTATION = [/^docs\//u, /\.md$/u, /^\.agents\/evidence\//u];

export const END_TO_END_CONFIG = "test/ios-e2e/vitest.config.ts";

const SOURCE = /\.(?:ts|tsx|mts|cts|js|mjs|cjs)$/u;

export function workspaceRoots(root = process.cwd()) {
  try {
    const { workspaces = [] } = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8"));
    return (Array.isArray(workspaces) ? workspaces : (workspaces.packages ?? [])).map((pattern) =>
      pattern.replace(/\/\*+$/u, "/"),
    );
  } catch {
    return null;
  }
}

export function endToEndPlan(files, workspaces) {
  if (files === null) return "run";
  const code = files.filter((file) => !DOCUMENTATION.some((pattern) => pattern.test(file)));
  if (code.length === 0) return "skip";
  if (workspaces === null) return "run";
  const testDirectory = `${path.posix.dirname(END_TO_END_CONFIG)}/`;
  const runtimeAsset = (file) =>
    !SOURCE.test(file) && workspaces.some((prefix) => file.startsWith(prefix));
  if (
    code.some((file) => !file.includes("/") || file.startsWith(testDirectory) || runtimeAsset(file))
  )
    return "run";
  return code.some((file) => SOURCE.test(file)) ? "graph" : "skip";
}

export function openBackendImports({
  root = process.cwd(),
  load = () => import("vitest/node"),
} = {}) {
  let opened;
  let turn = Promise.resolve();
  const open = async () => {
    const { createVitest } = await load();
    return createVitest(
      "test",
      { root, config: END_TO_END_CONFIG, related: [], watch: false, run: true },
      {},
      { stdout: process.stderr, stderr: process.stderr },
    );
  };
  const ask = async (files) => {
    try {
      opened ??= open();
      const vitest = await opened;
      vitest.config.related = files.map((file) => path.resolve(root, file));
      return (await vitest.getRelevantTestSpecifications()).length > 0;
    } catch {
      return true;
    }
  };
  return {
    reach: (files) => {
      turn = turn.then(() => ask(files));
      return turn;
    },
    close: async () => {
      await turn;
      const vitest = await opened?.catch(() => undefined);
      await vitest?.close();
    },
  };
}

const CODE_DIRECTORIES = ["apps", "packages", "test", "scripts"];
const NO_MATCH = 1;

export function findPathReaders(root, files) {
  if (files.length === 0) return [];
  try {
    const patterns = files.flatMap((file) => ["-e", file]);
    return String(
      execFileSync("git", ["grep", "-l", "-F", ...patterns, "--", ...CODE_DIRECTORIES], {
        cwd: root,
        maxBuffer: 64 * 1024 * 1024,
      }),
    )
      .split("\n")
      .filter((file) => SOURCE.test(file));
  } catch (error) {
    if (error.status === NO_MATCH) return [];
    throw error;
  }
}

export async function decideEndToEnd(
  files,
  {
    workspaces = workspaceRoots(),
    reaches,
    mentionedBy = (sources) => findPathReaders(process.cwd(), sources),
  } = {},
) {
  const plan = endToEndPlan(files, workspaces);
  if (plan !== "graph") return plan === "run";
  if (!reaches) {
    const imports = openBackendImports();
    try {
      return await decideEndToEnd(files, { workspaces, reaches: imports.reach, mentionedBy });
    } finally {
      await imports.close();
    }
  }
  if (await reaches(files)) return true;
  const sources = files.filter((file) => SOURCE.test(file));
  let readers;
  try {
    readers = sources.length === 0 ? [] : mentionedBy(sources);
  } catch {
    return true;
  }
  const mentioners = readers.filter((file) => !files.includes(file));
  return mentioners.length > 0 && reaches(mentioners);
}

export async function appleScope(files, { isInput = appleInputFilter(), ...options } = {}) {
  const client = touchesAppleClient(files, isInput);
  return { client, e2e: client || (await decideEndToEnd(files, options)) };
}

export function changedFiles(base, head, git = execFileSync) {
  if (!base || /^0+$/u.test(base)) return null;
  try {
    git("git", ["fetch", "--no-tags", "--depth=1", "origin", base], { stdio: "ignore" });
    return String(git("git", ["diff", "--name-only", base, head], { encoding: "utf8" }))
      .split("\n")
      .filter(Boolean);
  } catch {
    return null;
  }
}

export async function pullRequestFiles({
  repo = process.env.GITHUB_REPOSITORY,
  number = process.env.PR_NUMBER,
  getPages: readPages = getPages,
} = {}) {
  if (!repo || !number) return null;
  try {
    const listed = await readPages(
      `repos/${repo}/pulls/${number}/files?per_page=100`,
      (page) => page,
    );
    if (listed.length >= PULL_REQUEST_FILES_LIMIT) return null;
    return listed.flatMap((file) => [file.filename, file.previous_filename].filter(Boolean));
  } catch {
    return null;
  }
}

export async function sinceReleaseBase({
  repo = process.env.GITHUB_REPOSITORY,
  runId = process.env.GITHUB_RUN_ID,
  find = findLastRanBase,
} = {}) {
  try {
    return await find({
      repo,
      workflow: "mac-release.yml",
      job: "mac-release/publish",
      runId,
      getJson,
      getPages,
      accept: (conclusion) => conclusion === "success",
    });
  } catch {
    return null;
  }
}

export const TESTED_TITLE = "apple-tested";
export const TESTED_MARK = /^APPLE_TESTED ([0-9a-f]{40})$/u;
const SCOPE_JOB = "apple/changes";
const PULL_REQUEST_RUNS_LOOKED_AT = 20;
const PULL_REQUEST_FILES_LIMIT = 3000;

export function pullRequestRunCovered(jobs) {
  const changes = jobs.filter((job) => job.name === SCOPE_JOB);
  const iphone = jobs.filter((job) => jobMatches(job.name, PULL_REQUEST_CHECK));
  return (
    changes.length === 1 &&
    changes[0].conclusion === "success" &&
    iphone.length > 0 &&
    iphone.every((job) => job.conclusion === "success" || job.conclusion === "skipped")
  );
}

export function testedCommit(annotations) {
  const marks = (annotations ?? [])
    .filter((note) => note.title === TESTED_TITLE)
    .map(
      (note) =>
        String(note.message ?? "")
          .trim()
          .match(TESTED_MARK)?.[1],
    )
    .filter(Boolean);
  return new Set(marks).size === 1 ? marks[0] : null;
}

export async function findPullRequestCovered({
  repo,
  branch,
  runId,
  getJson: readJson = getJson,
  getPages: readPages = getPages,
}) {
  if (!repo || !branch) return null;
  const query = new URLSearchParams({
    event: "pull_request",
    branch,
    status: "completed",
    per_page: String(PULL_REQUEST_RUNS_LOOKED_AT),
  });
  const { workflow_runs: runs = [] } = await readJson(
    `repos/${repo}/actions/workflows/apple.yml/runs?${query}`,
  );
  const earlier = runs
    .filter((run) => String(run.id) !== String(runId) && run.head_branch === branch)
    .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
  for (const run of earlier) {
    const jobs = await readPages(
      `repos/${repo}/actions/runs/${run.id}/jobs?filter=latest&per_page=100`,
      (page) => page.jobs,
    );
    if (!pullRequestRunCovered(jobs)) continue;
    const tested = await markFromAnyAttempt({
      repo,
      runId: run.id,
      job: SCOPE_JOB,
      read: testedCommit,
      pages: readPages,
    });
    if (tested) return { runId: String(run.id), tested };
  }
  return null;
}

export async function sincePullRequestCovered({
  repo = process.env.GITHUB_REPOSITORY,
  branch = process.env.GITHUB_HEAD_REF,
  runId = process.env.GITHUB_RUN_ID,
  find = findPullRequestCovered,
} = {}) {
  try {
    return await find({ repo, branch, runId });
  } catch {
    return null;
  }
}

export async function pullRequestScope({
  base,
  head,
  covered = sincePullRequestCovered,
  diff = changedFiles,
  isInput = appleInputFilter({ startsFrom: forPullRequests }),
  ownFiles,
}) {
  const files = ownFiles ? await ownFiles() : diff(base, head);
  if (!touchesAppleClient(files, isInput)) return { client: false, files, since: null };
  const earlier = await covered();
  const changed = earlier ? diff(earlier.tested, head) : null;
  if (changed === null) return { client: true, files, since: null };
  return {
    client: touchesAppleClient(changed, isInput),
    files,
    since: { ...earlier, files: changed.length },
  };
}

const ONE_NIGHT_MS = 20 * 3600 * 1000;

export async function startedOnTimeTonight({
  workflow,
  repo = process.env.GITHUB_REPOSITORY,
  now = Date.now(),
  read = getJson,
}) {
  try {
    const { workflow_runs: runs } = await read(
      `repos/${repo}/actions/workflows/${workflow}/runs?branch=main&event=workflow_dispatch&per_page=50`,
    );
    return runs.some(
      (run) =>
        run.display_title === NIGHTLY_RUN_TITLE && now - Date.parse(run.created_at) < ONE_NIGHT_MS,
    );
  } catch {
    return false;
  }
}

const nightly = {
  "--since-release": { base: sinceReleaseBase, workflow: "mac-release.yml" },
};
const counted = (files) => (files === null ? "unknown" : files.length);

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const [first, ...rest] = process.argv.slice(2);
  if (first === "--pull-request") {
    const [base, head = "HEAD"] = rest;
    const { client, files, since } = await pullRequestScope({
      base,
      head,
      ownFiles: pullRequestFiles,
    });
    process.stderr.write(
      `APPLE_SCOPE client=${client} base=${base || "none"} files=${counted(files)} covered_by_run=${since ? `${since.runId} covered_commit=${since.tested} changed_since=${since.files}` : "none"}\n`,
    );
    process.stdout.write(`client=${client}\n`);
  } else if (
    process.env.GITHUB_EVENT_NAME === "schedule" &&
    Object.hasOwn(nightly, first ?? "") &&
    (await startedOnTimeTonight(nightly[first]))
  ) {
    process.stderr.write("APPLE_SCOPE client=false already_started_on_time=true\n");
    process.stdout.write("client=false\n");
  } else {
    const base = Object.hasOwn(nightly, first ?? "") ? await nightly[first].base() : first;
    const files = changedFiles(base, rest[0] ?? "HEAD");
    const client = touchesAppleClient(files, appleInputFilter());
    process.stderr.write(
      `APPLE_SCOPE client=${client} base=${base || "none"} files=${counted(files)}\n`,
    );
    process.stdout.write(`client=${client}\nbase=${base ?? ""}\n`);
  }
}
