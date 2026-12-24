import type { RequestDecision } from "@anthropic-ai/sandbox-runtime/dist/sandbox/request-filter.js";
import {
  GITHUB_GIT_HOST,
  GITHUB_HOSTS,
  type GithubLine,
  type GithubRefusal,
  githubGate,
} from "./github-gate.ts";
import type { ProjectLine } from "./project-line.ts";

export interface GithubAccess extends GithubLine {
  readonly token: string;
}

export type GithubAccessOf = (
  line: ProjectLine,
  signal: AbortSignal,
) => Promise<GithubAccess | null>;

export interface GithubBound {
  readonly method: string;
  readonly host: string;
  readonly path: string;
  readonly authorization: string | null;
  readonly opening: () => Promise<{ readonly bytes: Uint8Array; readonly complete: boolean }>;
}

export const GITHUB_PLACEHOLDER_TOKEN = "swapped-on-the-way-out";
export const GITHUB_REVIEWED_BYTES = 1024 * 1024;

const LOOKING_ONLY = new Set(["GET", "HEAD"]);

const REFUSED: Readonly<Record<GithubRefusal | "NOT_REACHED", string>> = Object.freeze({
  BRANCH_NOT_YOURS:
    "只能推任务说明里给你的那个前缀开头的分支；主分支和别人的分支都不能推，没有送出去。",
  MERGE_IS_ASKED_FOR: "合并不由你做，由 Himawari 排队或者用户来点，没有送出去。",
  NOT_FROM_A_PROJECT_COMPUTER:
    "这台电脑在 GitHub 上只能对这个项目自己的仓库推自己的分支、开 PR、改 PR、回评论、重跑失败的检查；这一步不在里面，没有送出去。做完能做的，把这一步写进交回里。",
  UNREADABLE:
    "看不懂这个请求要在 GitHub 上做什么，没有送出去。改用普通的 git 命令，或者 gh 的普通命令。",
  NOT_REACHED: "暂时拿不到这个仓库的权限，没有送出去，不是你做错了。过一会儿再试一次。",
});

const credential = (host: string, token: string) =>
  host === GITHUB_GIT_HOST
    ? `Basic ${Buffer.from(`x-access-token:${token}`).toString("base64")}`
    : `Bearer ${token}`;

export async function githubDecision(
  line: ProjectLine,
  accessOf: GithubAccessOf,
  bound: GithubBound,
  signal: AbortSignal,
): Promise<RequestDecision | undefined> {
  if (!GITHUB_HOSTS.has(bound.host)) return undefined;
  const refuse = (reason: keyof typeof REFUSED, status = 403): RequestDecision => ({
    action: "deny",
    status,
    mark: reason,
    reason: REFUSED[reason],
  });
  let access: GithubAccess | null;
  try {
    access = await accessOf(line, signal);
  } catch {
    return refuse("NOT_REACHED", 503);
  }
  if (!access)
    return LOOKING_ONLY.has(bound.method) && bound.authorization?.includes(GITHUB_PLACEHOLDER_TOKEN)
      ? { action: "allow", removeHeaders: ["authorization"] }
      : undefined;
  const { bytes, complete } = await bound.opening();
  const verdict = githubGate(access, { ...bound, body: bytes, complete });
  if (verdict.action === "refuse") return refuse(verdict.reason);
  return {
    action: "allow",
    removeHeaders: ["authorization"],
    ...(verdict.action === "with_credential"
      ? { setHeaders: [["authorization", credential(bound.host, access.token)]] }
      : {}),
  };
}
