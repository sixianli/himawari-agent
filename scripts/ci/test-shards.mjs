import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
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

export function planShards(files, durations, count) {
  const known = files.filter((file) => durations.has(file)).map((file) => durations.get(file));
  const fallback = known.length ? median(known) : 1;
  const weighted = files
    .map((file) => ({ file, ms: durations.get(file) ?? fallback }))
    .sort((a, b) => b.ms - a.ms || (a.file < b.file ? -1 : a.file > b.file ? 1 : 0));
  const shares = Array.from({ length: count }, () => ({ load: 0, files: [] }));
  for (const { file, ms } of weighted) {
    let lightest = shares[0];
    for (const share of shares) if (share.load < lightest.load) lightest = share;
    lightest.load += ms;
    lightest.files.push(file);
  }
  return shares.map((share) => share.files.sort());
}

export function shardFiles(files, shard, durations) {
  if (!durations || ![...durations.keys()].some((file) => files.includes(file)))
    return {
      files: files.filter((_file, index) => index % shard.count === shard.index - 1),
      mode: "fallback",
    };
  return { files: planShards(files, durations, shard.count)[shard.index - 1], mode: "measured" };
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

async function github(endpoint, { token, fetcher, retryDelayMs, text = false }) {
  let last;
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      const response = await fetcher(`https://api.github.com${endpoint}`, {
        headers: {
          accept: "application/vnd.github+json",
          authorization: `Bearer ${token}`,
          "x-github-api-version": "2022-11-28",
        },
      });
      if (!response.ok) throw new Error(`CI_TEST_DURATIONS_API ${response.status} ${endpoint}`);
      return text ? await response.text() : await response.json();
    } catch (error) {
      last = error;
      await new Promise((resolve) => setTimeout(resolve, attempt * retryDelayMs));
    }
  }
  throw last;
}

export const candidateBranchPrefix = "mq/";

export async function fetchDurations({
  repository,
  runId,
  token,
  fetcher = fetch,
  project = "integration",
  lookback = 5,
  retryDelayMs = 2000,
}) {
  const options = { token, fetcher, retryDelayMs };
  const current = await github(`/repos/${repository}/actions/runs/${runId}`, options);
  const listed = await github(
    `/repos/${repository}/actions/workflows/ci.yml/runs?event=workflow_dispatch&status=success&per_page=30`,
    options,
  );
  const finished = listed.workflow_runs
    .filter(
      (run) =>
        run.head_branch?.startsWith(candidateBranchPrefix) &&
        run.conclusion === "success" &&
        run.updated_at < current.created_at,
    )
    .sort((a, b) =>
      a.updated_at < b.updated_at ? 1 : a.updated_at > b.updated_at ? -1 : b.id - a.id,
    )
    .slice(0, lookback);
  for (const run of finished) {
    const { jobs } = await github(
      `/repos/${repository}/actions/runs/${run.id}/jobs?per_page=100`,
      options,
    );
    const shards = jobs.filter(
      (job) => job.name.startsWith(`tests / ${project}-`) && job.conclusion === "success",
    );
    if (shards.length === 0) continue;
    const merged = new Map();
    for (const job of shards)
      for (const [file, ms] of durationsFromLog(
        await github(`/repos/${repository}/actions/jobs/${job.id}/logs`, {
          ...options,
          text: true,
        }),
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
    const args = parseArguments(rest, ["--output"]);
    const { source, durations } = await fetchDurations({
      repository: env.GITHUB_REPOSITORY,
      runId: env.GITHUB_RUN_ID,
      token: env.HIMAWARI_CI_GITHUB_TOKEN,
      fetcher,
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
