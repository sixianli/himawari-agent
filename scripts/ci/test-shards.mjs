import { execFileSync } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { githubReader } from "../github-reader.mjs";
import { parseArguments } from "./contracts.mjs";

export const durationsVersion = 1;

const entities = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
const unescapeXml = (value) =>
  value.replace(/&(amp|lt|gt|quot|apos);/gu, (_m, name) => entities[name]);

export function junitDurations(xml) {
  const durations = new Map();
  for (const [tag] of xml.matchAll(/<testsuite\s[^>]*>/gu)) {
    const name = /\sname="([^"]*)"/u.exec(tag)?.[1];
    const time = /\stime="([^"]*)"/u.exec(tag)?.[1];
    const seconds = Number(time);
    if (name === undefined || !Number.isFinite(seconds) || seconds < 0)
      throw new Error(`CI_TEST_DURATIONS_UNREADABLE:${tag.slice(0, 120)}`);
    durations.set(unescapeXml(name), Math.round(seconds * 1000));
  }
  return durations;
}

const median = (values) => {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : Math.round((sorted[middle - 1] + sorted[middle]) / 2);
};

export const PACKAGING_LOAD_MS = 120_000;

export const packagingShare = (shard) => shard === undefined || shard.index === 1;

export const filesNeedingThePackage = (root, files) =>
  files.filter((file) =>
    /fixtures\/node-runtime\.ts|HIMAWARI_TEST_ARTIFACT/u.test(
      readFileSync(path.join(root, file), "utf8"),
    ),
  );

export function planShards(files, durations, count, needPackage = []) {
  const known = files.filter((file) => durations.has(file)).map((file) => durations.get(file));
  const fallback = known.length ? median(known) : 1;
  const msOf = (file) => durations.get(file) ?? fallback;
  const shares = Array.from({ length: count }, () => ({ load: 0, files: [] }));
  if (needPackage.length > 0) {
    shares[0].files.push(...needPackage);
    shares[0].load = needPackage.reduce((sum, file) => sum + msOf(file), PACKAGING_LOAD_MS);
  }
  const weighted = files
    .filter((file) => !needPackage.includes(file))
    .map((file) => ({ file, ms: msOf(file) }))
    .sort((a, b) => b.ms - a.ms || (a.file < b.file ? -1 : a.file > b.file ? 1 : 0));
  for (const { file, ms } of weighted) {
    let lightest = shares[0];
    for (const share of shares) if (share.load < lightest.load) lightest = share;
    lightest.load += ms;
    lightest.files.push(file);
  }
  return shares.map((share) => share.files.sort());
}

export function shardFiles(files, shard, durations, needPackage = []) {
  if (!durations || ![...durations.keys()].some((file) => files.includes(file))) {
    const turns = files.filter((file) => !needPackage.includes(file));
    const turn = turns.filter((_file, index) => index % shard.count === shard.index - 1);
    return {
      files: (packagingShare(shard) ? [...turn, ...needPackage] : turn).sort(),
      mode: "fallback",
    };
  }
  return {
    files: planShards(files, durations, shard.count, needPackage)[shard.index - 1],
    mode: "measured",
  };
}

export const validShard = (shard) =>
  Number.isSafeInteger(shard?.count) &&
  Number.isSafeInteger(shard?.index) &&
  shard.count > 1 &&
  shard.index >= 1 &&
  shard.index <= shard.count;

export const projectFiles = (root, project, scope = ["--cached"]) =>
  [
    ...new Set(
      execFileSync("git", ["ls-files", ...scope, "-z"], { cwd: root, encoding: "utf8" }).split(
        "\0",
      ),
    ),
  ]
    .filter(
      (filename) =>
        project.include.some((glob) => path.matchesGlob(filename, glob)) &&
        !project.exclude.some((glob) => path.matchesGlob(filename, glob)),
    )
    .sort();

export function projectShard({ root, project, shard, durations, needPackage = () => [] }) {
  if (!validShard(shard)) throw new Error("CI_TEST_SHARD_INVALID");
  const candidates = projectFiles(root, project);
  const { files, mode } = shardFiles(candidates, shard, durations, needPackage(root, candidates));
  process.stdout.write(
    `${mode === "fallback" ? "CI_TEST_SHARD_FALLBACK" : "CI_TEST_SHARD_MEASURED"} ${project.id} share=${shard.index}/${shard.count} files=${files.length}/${candidates.length}\n`,
  );
  if (files.length === 0) throw new Error(`CI_TEST_SHARD_EMPTY:${project.id}`);
  return files;
}

export function readDurations(filename) {
  if (!filename) return undefined;
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(filename, "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") return undefined;
    throw error;
  }
  if (parsed?.version !== durationsVersion || typeof parsed.files !== "object")
    throw new Error(`CI_TEST_DURATIONS_INVALID:${filename}`);
  return new Map(Object.entries(parsed.files));
}

function reportsUnder(directory, project) {
  return readdirSync(directory, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name === `${project}.xml`)
    .map((entry) => path.join(entry.parentPath, entry.name))
    .sort();
}

export const durationsMarker = "CI_TEST_DURATIONS_JSON ";

export function durationsFromLog(text) {
  const merged = new Map();
  for (const line of text.split("\n")) {
    const at = line.indexOf(durationsMarker);
    if (at < 0) continue;
    const parsed = JSON.parse(line.slice(at + durationsMarker.length));
    if (parsed?.version !== durationsVersion || typeof parsed.files !== "object")
      throw new Error("CI_TEST_DURATIONS_INVALID:log");
    for (const [file, ms] of Object.entries(parsed.files)) merged.set(file, ms);
  }
  return merged;
}

const sortedObject = (map) =>
  Object.fromEntries([...map].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));

export function measuredDurations(from, project) {
  const merged = new Map();
  for (const report of reportsUnder(from, project))
    for (const [file, ms] of junitDurations(readFileSync(report, "utf8"))) merged.set(file, ms);
  return merged;
}

export const candidateBranchPrefix = "mq/";

const SHARDED_PROJECTS = {
  integration: {
    event: "workflow_dispatch",
    job: "tests / integration-",
    counts: (run) => run.head_branch?.startsWith(candidateBranchPrefix),
  },
  tooling: { event: "pull_request", job: "tooling / tooling-", counts: () => true },
};

export async function fetchDurations({
  repository,
  runId,
  token,
  fetcher = fetch,
  project = "integration",
  lookback = 5,
}) {
  const source = SHARDED_PROJECTS[project];
  if (!source) throw new Error(`CI_TEST_DURATIONS_PROJECT:${project}`);
  const read = githubReader({
    api: "https://api.github.com",
    tokens: [token],
    code: "CI_TEST_DURATIONS",
    fetcher,
  });
  const current = await read(`/repos/${repository}/actions/runs/${runId}`);
  const listed = await read(
    `/repos/${repository}/actions/workflows/ci.yml/runs?event=${source.event}&status=success&created=${encodeURIComponent(`<=${current.created_at}`)}&per_page=30`,
  );
  const finished = listed.workflow_runs
    .filter(
      (run) =>
        source.counts(run) && run.conclusion === "success" && run.updated_at < current.created_at,
    )
    .sort((a, b) =>
      a.updated_at < b.updated_at ? 1 : a.updated_at > b.updated_at ? -1 : b.id - a.id,
    )
    .slice(0, lookback);
  for (const run of finished) {
    const { jobs } = await read(`/repos/${repository}/actions/runs/${run.id}/jobs?per_page=100`);
    const shards = jobs.filter(
      (job) => job.name.startsWith(source.job) && job.conclusion === "success",
    );
    if (shards.length === 0) continue;
    const merged = new Map();
    for (const job of shards)
      for (const [file, ms] of durationsFromLog(
        await read(`/repos/${repository}/actions/jobs/${job.id}/logs`, { text: true }),
      ))
        merged.set(file, ms);
    if (merged.size > 0) return { source: run.id, durations: merged };
  }
  return { source: null, durations: new Map() };
}

export async function durationsMain(
  argv = process.argv.slice(2),
  { stdout = process.stdout, env = process.env, fetcher = fetch } = {},
) {
  const [command, ...rest] = argv;
  if (command === "durations") {
    const args = parseArguments(rest, ["--from", "--project"]);
    const merged = measuredDurations(args["--from"], args["--project"]);
    stdout.write(
      `${durationsMarker}${JSON.stringify({ version: durationsVersion, files: sortedObject(merged) })}\n`,
    );
    stdout.write(
      `CI_TEST_DURATIONS files=${merged.size} total_ms=${[...merged.values()].reduce((a, b) => a + b, 0)}\n`,
    );
    return;
  }
  if (command === "fetch") {
    const args = parseArguments(rest, ["--output", "--project"]);
    const { source, durations } = await fetchDurations({
      repository: env.GITHUB_REPOSITORY,
      runId: env.GITHUB_RUN_ID,
      token: env.HIMAWARI_CI_GITHUB_TOKEN,
      fetcher,
      project: args["--project"],
    });
    mkdirSync(path.dirname(args["--output"]), { recursive: true });
    if (source !== null)
      writeFileSync(
        args["--output"],
        `${JSON.stringify({ version: durationsVersion, source, files: sortedObject(durations) }, null, 2)}\n`,
      );
    stdout.write(`CI_TEST_DURATIONS_SOURCE run=${source ?? "none"} files=${durations.size}\n`);
    return;
  }
  throw new Error("CI_TEST_DURATIONS_USAGE");
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) await durationsMain();
