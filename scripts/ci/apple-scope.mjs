import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { findGreenBase, findLastRanBase, getJson, getPages } from "./main-green.mjs";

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

export function touchesAppleClient(files) {
  if (files === null) return true;
  return files.some((file) => APPLE_CLIENT.some((pattern) => pattern.test(file)));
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

export async function appleScope(files, options = {}) {
  const client = touchesAppleClient(files);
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

const bases = {
  "--since-green": sinceGreenBase,
  "--since-audit": sinceAuditBase,
  "--since-release": sinceReleaseBase,
};

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const [first, head = "HEAD"] = process.argv.slice(2);
  const base = Object.hasOwn(bases, first ?? "") ? await bases[first]() : first;
  const files = changedFiles(base, head);
  const { client, e2e } = await appleScope(files);
  process.stderr.write(
    `APPLE_SCOPE client=${client} e2e=${e2e} base=${base || "none"} files=${files === null ? "unknown" : files.length}\n`,
  );
  process.stdout.write(`client=${client}\ne2e=${e2e}\nbase=${base ?? ""}\n`);
}
