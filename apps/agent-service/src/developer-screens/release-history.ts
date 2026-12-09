import { readFile } from "node:fs/promises";
import path from "node:path";

export interface MainCommit {
  readonly sha: string;
  readonly at: string;
  readonly pr: number | null;
  readonly title: string;
  readonly deployable: boolean;
  readonly version: string | null;
}

export interface DeployAttempt {
  readonly run: string;
  readonly attempt: number;
  readonly trigger: "merge" | "manual";
  readonly startedAt: string;
  readonly finishedAt: string;
  readonly commit: string | null;
  readonly outcome: "deployed" | "skipped" | "failed";
  readonly reason: string | null;
  readonly production: "changed" | "unchanged" | "restored" | "unknown";
}

export interface ReleaseHistory {
  readonly commits: readonly MainCommit[];
  readonly releases: Readonly<Record<string, string>>;
  readonly attempts: readonly DeployAttempt[];
}

export const EMPTY_RELEASE_HISTORY: ReleaseHistory = { commits: [], releases: {}, attempts: [] };

const SHA = /^[0-9a-f]{40}$/u;
const RELEASE_COMMIT = /-c([0-9a-f]{12,40})$/u;

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function day(at: string, timeZone: string): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date(at));
}

export function versionedCommits(
  commits: readonly Omit<MainCommit, "version">[],
  since: string,
  timeZone: string,
): MainCommit[] {
  const firstFullDay = day(since, timeZone);
  const counted = new Map<string, number>();
  return commits.map((commit) => {
    const date = day(commit.at, timeZone);
    const nth = (counted.get(date) ?? 0) + 1;
    counted.set(date, nth);
    const covered = date > firstFullDay;
    return {
      ...commit,
      version: covered
        ? `${date.slice(0, 4)}.${date.slice(5, 7)}${date.slice(8, 10)}.${nth}`
        : null,
    };
  });
}

function parseMain(text: string, timeZone: string): Omit<ReleaseHistory, "attempts"> {
  const main = record(JSON.parse(text));
  if (main?.["schema"] !== "himawari-main-history.v1" || typeof main["since"] !== "string")
    return { commits: [], releases: {} };
  const commits = (Array.isArray(main["commits"]) ? main["commits"] : [])
    .map(record)
    .filter(
      (commit): commit is Record<string, unknown> =>
        commit !== null &&
        typeof commit["sha"] === "string" &&
        SHA.test(commit["sha"]) &&
        typeof commit["at"] === "string" &&
        Number.isFinite(Date.parse(commit["at"])) &&
        typeof commit["title"] === "string" &&
        typeof commit["deployable"] === "boolean",
    )
    .map((commit) => ({
      sha: commit["sha"] as string,
      at: commit["at"] as string,
      pr: Number.isSafeInteger(commit["pr"]) ? (commit["pr"] as number) : null,
      title: commit["title"] as string,
      deployable: commit["deployable"] as boolean,
    }));
  const releases = Object.fromEntries(
    Object.entries(record(main["releases"]) ?? {}).filter(
      (entry): entry is [string, string] => typeof entry[1] === "string" && SHA.test(entry[1]),
    ),
  );
  return { commits: versionedCommits(commits, main["since"], timeZone), releases };
}

function parseAttempts(text: string): DeployAttempt[] {
  const latest = new Map<string, DeployAttempt>();
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    let attempt: Record<string, unknown> | null;
    try {
      attempt = record(JSON.parse(line));
    } catch {
      continue;
    }
    if (
      attempt?.["schema"] !== "himawari-deploy-attempt.v1" ||
      typeof attempt["run"] !== "string" ||
      typeof attempt["finishedAt"] !== "string"
    )
      continue;
    latest.set(attempt["run"], attempt as unknown as DeployAttempt);
  }
  return [...latest.values()].sort((left, right) =>
    left.finishedAt.localeCompare(right.finishedAt),
  );
}

async function optionalText(file: string): Promise<string | null> {
  try {
    return await readFile(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

export async function readReleaseHistory(
  directory: string,
  timeZone: string,
): Promise<ReleaseHistory> {
  const [main, deploys] = await Promise.all([
    optionalText(path.join(directory, "main.json")),
    optionalText(path.join(directory, "deploys.jsonl")),
  ]);
  return {
    ...(main === null ? { commits: [], releases: {} } : parseMain(main, timeZone)),
    attempts: deploys === null ? [] : parseAttempts(deploys),
  };
}

export function commitOfRelease(history: ReleaseHistory, release: string): MainCommit | null {
  const recorded = history.releases[release];
  const short = RELEASE_COMMIT.exec(release)?.[1];
  return (
    history.commits.find(
      (commit) => commit.sha === recorded || (short !== undefined && commit.sha.startsWith(short)),
    ) ?? null
  );
}

export function mergedNotLive(history: ReleaseHistory, release: string | null): number | null {
  if (release === null) return null;
  const live = commitOfRelease(history, release);
  if (live === null) return null;
  const index = history.commits.indexOf(live);
  return history.commits.slice(index + 1).filter((commit) => commit.deployable).length;
}
