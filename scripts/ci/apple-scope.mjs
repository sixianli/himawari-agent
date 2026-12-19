import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { appleImpact } from "./apple-targets.mjs";
import { findGreenBase, findLastRanBase, getJson, getPages, jobMatches } from "./main-green.mjs";

const APPLE_CLIENT = [
  /^clients\/apple\//u,
  /^\.github\/workflows\/apple\.yml$/u,
  /^scripts\/ci\/apple-scope\.mjs$/u,
  /^scripts\/ci\/main-green\.mjs$/u,
];

export const mainCheckPrefixes = ["apple/iphone"];
export const auditCheckPrefixes = [
  "apple/iphone-accessibility-build",
  "apple/iphone-accessibility",
];

export const APPLE_ROOT = "clients/apple/";
const WORKFLOWS = ".github/workflows/";
const WORKFLOW_FILE = /^\.github\/workflows\/[^/]+\.ya?ml$/u;
const SWIFT_PACKAGE_DEFAULT_ROOTS = ["Sources/", "Tests/"];
const TEXT_LIMIT = 2 * 1024 * 1024;

const trackedFiles = (root) =>
  String(execFileSync("git", ["ls-files", "-z", "--", APPLE_ROOT, WORKFLOWS], { cwd: root }))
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
  const relative = file.slice(APPLE_ROOT.length);
  return (
    text.includes(file) ||
    (relative.includes("/") && text.includes(relative)) ||
    (from.startsWith(APPLE_ROOT) &&
      text.includes(path.posix.relative(path.posix.dirname(from), file)))
  );
}

export function appleInputFilter({ root = process.cwd(), tracked, read } = {}) {
  try {
    const listed = tracked ?? trackedFiles(root);
    const files = listed.filter((file) => file.startsWith(APPLE_ROOT));
    const workflows = listed.filter((file) => WORKFLOW_FILE.test(file));
    if (workflows.length === 0) return () => true;
    const readFile = read ?? ((file) => readText(root, file));
    const buildRoots = appleBuildRoots(files, readFile);
    if (buildRoots.length === 0) return () => true;
    const underBuildRoot = (file) =>
      buildRoots.some((prefix) =>
        prefix.endsWith("/") ? file.startsWith(prefix) : file === prefix,
      );
    const source = (from) => ({ from, text: readFile(from) });
    const corpus = [...workflows, ...files.filter(underBuildRoot)].map(source);
    const inputs = new Set(files.filter(underBuildRoot));
    const pending = files.filter((file) => !inputs.has(file));
    for (let grew = true; grew; ) {
      grew = false;
      for (const file of pending) {
        if (inputs.has(file) || !corpus.some((entry) => mentions(entry, file))) continue;
        inputs.add(file);
        corpus.push(source(file));
        grew = true;
      }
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

export function needsIphoneEndToEnd(files) {
  if (files === null) return true;
  return files.some((file) => !DOCUMENTATION.some((pattern) => pattern.test(file)));
}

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

export async function backendImportsChange(
  files,
  { root = process.cwd(), load = () => import("vitest/node") } = {},
) {
  try {
    const { createVitest } = await load();
    const vitest = await createVitest(
      "test",
      {
        root,
        config: END_TO_END_CONFIG,
        related: files.map((file) => path.resolve(root, file)),
        watch: false,
        run: true,
      },
      {},
      { stdout: process.stderr, stderr: process.stderr },
    );
    try {
      return (await vitest.getRelevantTestSpecifications()).length > 0;
    } finally {
      await vitest.close();
    }
  } catch {
    return true;
  }
}

export async function decideEndToEnd(
  files,
  { workspaces = workspaceRoots(), reaches = backendImportsChange } = {},
) {
  const plan = endToEndPlan(files, workspaces);
  return plan === "graph" ? reaches(files) : plan === "run";
}

const WORKS_EVERYWHERE = [
  /^\.github\/workflows\/apple\.yml$/u,
  /^scripts\/ci\/apple-scope\.mjs$/u,
  /^scripts\/ci\/apple-targets\.mjs$/u,
  /^scripts\/ci\/main-green\.mjs$/u,
];

export function touchesTarget(files, relevant, isInput = () => true) {
  if (files === null) return true;
  return files.some(
    (file) =>
      WORKS_EVERYWHERE.some((pattern) => pattern.test(file)) ||
      (file.startsWith(APPLE_ROOT) && isInput(file) && relevant(file)),
  );
}

export async function appleScope(
  files,
  {
    isInput = appleInputFilter(),
    impact = appleImpact({ tracked: trackedFiles(process.cwd()) }),
    ...options
  } = {},
) {
  const client = touchesAppleClient(files, isInput);
  return {
    client,
    e2e: client || (await decideEndToEnd(files, options)),
    mac: client && touchesTarget(files, impact.mac, isInput),
    scroll: client && touchesTarget(files, impact.scroll, isInput),
  };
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

export function pullRequestChangesSince(tested, head, git = execFileSync) {
  if (!tested || !head) return null;
  try {
    for (const commit of new Set([tested, head]))
      git("git", ["fetch", "--no-tags", "--depth=2", "origin", commit], { stdio: "ignore" });
    const names = (from, to) =>
      String(git("git", ["diff", "--name-only", from, to], { encoding: "utf8" }))
        .split("\n")
        .filter(Boolean);
    const parents = (commit) =>
      String(git("git", ["rev-list", "--parents", "-n", "1", commit], { encoding: "utf8" }))
        .trim()
        .split(" ")
        .slice(1);
    if (parents(tested).length !== 2 || parents(head).length !== 2) return null;
    const ownThenOrNow = new Set([...names(`${tested}^1`, tested), ...names(`${head}^1`, head)]);
    return names(tested, head).filter((file) => ownThenOrNow.has(file));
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

export async function sinceGreenBase({
  repo = process.env.GITHUB_REPOSITORY,
  runId = process.env.GITHUB_RUN_ID,
  find = findGreenBase,
} = {}) {
  try {
    return await find({
      repo,
      workflow: "apple.yml",
      prefixes: mainCheckPrefixes,
      runId,
      getJson,
      getPages,
      event: "schedule",
    });
  } catch {
    return null;
  }
}

export async function sinceAuditBase({
  repo = process.env.GITHUB_REPOSITORY,
  runId = process.env.GITHUB_RUN_ID,
  find = findLastRanBase,
} = {}) {
  try {
    return await find({
      repo,
      workflow: "apple.yml",
      job: auditCheckPrefixes[0],
      event: "schedule",
      runId,
      getJson,
      getPages,
    });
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
      event: "schedule",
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
const PULL_REQUEST_RUNS_LOOKED_AT = 20;
const PULL_REQUEST_FILES_LIMIT = 3000;

export function pullRequestRunCovered(jobs) {
  const changes = jobs.filter((job) => job.name === "apple/changes");
  const iphone = jobs.filter((job) => jobMatches(job.name, mainCheckPrefixes[0]));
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
    const changes = jobs.find((job) => job.name === "apple/changes");
    const annotations = await readPages(
      `repos/${repo}/check-runs/${changes.id}/annotations?per_page=100`,
      (page) => page,
    );
    const tested = testedCommit(annotations);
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
  since: changesSince = pullRequestChangesSince,
  scope = appleScope,
  ownFiles,
}) {
  const files = ownFiles ? await ownFiles() : diff(base, head);
  const own = await scope(files);
  if (!own.client && !own.e2e) return { ...own, files, since: null };
  const earlier = await covered();
  if (!earlier) return { ...own, files, since: null };
  const changed = changesSince(earlier.tested, head);
  if (changed === null) return { ...own, files, since: null };
  const since = await scope(changed);
  return {
    client: own.client && since.client,
    e2e: own.e2e && since.e2e,
    mac: own.mac && since.mac,
    scroll: own.scroll && since.scroll,
    files,
    since: { ...earlier, files: changed.length },
  };
}

const bases = {
  "--since-green": sinceGreenBase,
  "--since-audit": sinceAuditBase,
  "--since-release": sinceReleaseBase,
};

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const [first, head = "HEAD"] = process.argv.slice(2);
  if (first === "--pull-request") {
    const [, base, tested = "HEAD"] = process.argv.slice(2);
    const result = await pullRequestScope({
      base,
      head: tested,
      ownFiles: pullRequestFiles,
    });
    process.stderr.write(
      `APPLE_SCOPE client=${result.client} e2e=${result.e2e} mac=${result.mac} scroll=${result.scroll} base=${base || "none"} files=${result.files === null ? "unknown" : result.files.length}${result.since ? ` covered_by_run=${result.since.runId} covered_commit=${result.since.tested} changed_since=${result.since.files}` : " covered_by_run=none"}\n`,
    );
    process.stdout.write(
      `client=${result.client}\ne2e=${result.e2e}\nmac=${result.mac}\nscroll=${result.scroll}\nbase=${base ?? ""}\n`,
    );
  } else {
    const base = Object.hasOwn(bases, first ?? "") ? await bases[first]() : first;
    const files = changedFiles(base, head);
    const { client, e2e } = await appleScope(files);
    process.stderr.write(
      `APPLE_SCOPE client=${client} e2e=${e2e} base=${base || "none"} files=${files === null ? "unknown" : files.length}\n`,
    );
    process.stdout.write(
      `client=${client}\ne2e=${e2e}\nmac=${client}\nscroll=${client}\nbase=${base ?? ""}\n`,
    );
  }
}
