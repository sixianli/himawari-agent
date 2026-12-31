import { readFileSync } from "node:fs";
import type { GithubBound } from "../../packages/runtime-sandbox/src/user-computer/github-egress.ts";
import { githubDecision as decide } from "../../packages/runtime-sandbox/src/user-computer/github-egress.ts";
import { GITHUB_HOSTS } from "../../packages/runtime-sandbox/src/user-computer/github-gate.ts";

export { GITHUB_REVIEWED_BYTES } from "../../packages/runtime-sandbox/src/user-computer/github-egress.ts";

export interface PastExams {
  readonly lastPull: number;
  readonly commits: readonly string[];
}

const PULL = /\/(?:pull|pulls|issues)\/(\d+)/gu;
const NAMED_PULL = /"?\w*(?:number|pr|pull|issue)\w*"?\s*:\s*"?(\d+)/giu;
const COMMIT = /\b[0-9a-f]{7,40}\b/gu;
const GRAPHQL = "/graphql";
const TAKING = "/git-upload-pack";

const decoded = (path: string) => {
  try {
    return decodeURIComponent(path);
  } catch {
    return path;
  }
};

function names(past: PastExams, text: string, pulls: RegExp): boolean {
  return (
    [...text.matchAll(pulls)].some(([, number]) => Number(number) <= past.lastPull) ||
    [...text.matchAll(COMMIT)].some(([start]) =>
      past.commits.some((commit) => commit.startsWith(start)),
    )
  );
}

export async function looksAtPastExam(past: PastExams, bound: GithubBound): Promise<boolean> {
  if (!GITHUB_HOSTS.has(bound.host)) return false;
  const path = decoded(bound.path);
  if (names(past, path, PULL)) return true;
  const graphql = path.startsWith(GRAPHQL);
  if (bound.method !== "POST" || !(graphql || path.endsWith(TAKING))) return false;
  const said = Buffer.from((await bound.opening()).bytes).toString("utf8");
  return names(past, said, PULL) || (graphql && names(past, said, NAMED_PULL));
}

function readPastExams(): PastExams | undefined {
  try {
    return JSON.parse(readFileSync(process.env["EVAL_PAST_EXAMS_FILE"] ?? "", "utf8"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

export const githubDecision: typeof decide = async (line, accessOf, bound, signal) => {
  let opened: ReturnType<GithubBound["opening"]> | undefined;
  const once: GithubBound = {
    ...bound,
    opening: () => {
      opened ??= bound.opening();
      return opened;
    },
  };
  const past = readPastExams();
  if (past && (await looksAtPastExam(past, once)))
    return { action: "deny", status: 404, mark: "NOT_FOUND", reason: '{"message":"Not Found"}' };
  return decide(line, accessOf, once, signal);
};

console.log("EXAM_WALL_UP");
