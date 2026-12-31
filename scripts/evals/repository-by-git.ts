import { execFile } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);
const BIG = 1024 ** 3;
const AUTHOR = { name: "exam", email: "exam@example.invalid" };

async function git(directory: string, args: readonly string[], token?: string): Promise<string> {
  const { stdout } = await run("git", args, {
    cwd: directory,
    encoding: "utf8",
    maxBuffer: BIG,
    env: {
      ...process.env,
      GIT_TERMINAL_PROMPT: "0",
      GIT_AUTHOR_NAME: AUTHOR.name,
      GIT_AUTHOR_EMAIL: AUTHOR.email,
      GIT_COMMITTER_NAME: AUTHOR.name,
      GIT_COMMITTER_EMAIL: AUTHOR.email,
      ...(token
        ? {
            GIT_CONFIG_COUNT: "1",
            GIT_CONFIG_KEY_0: "http.extraHeader",
            GIT_CONFIG_VALUE_0: `Authorization: Basic ${Buffer.from(`x-access-token:${token}`).toString("base64")}`,
          }
        : {}),
    },
  });
  return stdout.trim();
}

export interface OldRepository {
  readonly source: string;
  readonly commit: string;
  readonly removed: readonly string[];
  readonly added: Readonly<Record<string, string>>;
}

export interface ExamRemote {
  readonly url: string;
  readonly branch: string;
  readonly token?: string;
}

export async function putOldRepository(old: OldRepository, remote: ExamRemote): Promise<string> {
  const place = mkdtempSync(path.join(tmpdir(), "exam-old-"));
  try {
    await git(place, ["init", "--quiet"]);
    await git(place, ["fetch", "--quiet", "--depth", "1", old.source, old.commit]);
    await git(place, ["checkout", "--quiet", "--detach", "FETCH_HEAD"]);
    for (const name of old.removed) await git(place, ["rm", "-r", "--quiet", "--", name]);
    for (const [name, from] of Object.entries(old.added)) {
      mkdirSync(path.dirname(path.join(place, name)), { recursive: true });
      cpSync(from, path.join(place, name));
      await git(place, ["add", "--force", "--", name]);
    }
    const tree = await git(place, ["write-tree"]);
    await git(place, ["fetch", "--quiet", "--depth", "1", remote.url, remote.branch], remote.token);
    const parent = await git(place, ["rev-parse", "FETCH_HEAD"]);
    const commit = await git(place, [
      "commit-tree",
      tree,
      "-p",
      parent,
      "-m",
      "考试开始：放进做了很久的仓库",
    ]);
    await git(
      place,
      ["push", "--quiet", remote.url, `${commit}:refs/heads/${remote.branch}`],
      remote.token,
    );
    return commit;
  } finally {
    rmSync(place, { recursive: true, force: true });
  }
}

export async function keepChanges(
  remote: ExamRemote,
  startedAt: string,
  destination: string,
  mask: (text: string) => string,
): Promise<number> {
  const place = mkdtempSync(path.join(tmpdir(), "exam-main-"));
  try {
    await git(place, ["init", "--quiet"]);
    await git(place, ["fetch", "--quiet", remote.url, `refs/heads/${remote.branch}`], remote.token);
    await git(place, ["checkout", "--quiet", "--detach", "FETCH_HEAD"]);
    mkdirSync(destination, { recursive: true });
    const mains = (
      await git(place, ["rev-list", "--first-parent", "--reverse", `${startedAt}..HEAD`])
    )
      .split("\n")
      .filter(Boolean);
    for (const [index, commit] of mains.entries())
      writeFileSync(
        path.join(destination, `${String(index + 1).padStart(3, "0")}.patch`),
        `${mask(await git(place, ["diff", "--binary", "--full-index", startedAt, commit]))}\n`,
      );
    return mains.length;
  } finally {
    rmSync(place, { recursive: true, force: true });
  }
}

const WRITES_FILES: ReadonlySet<string> = new Set(["write", "edit"]);

export function looksAtOriginal(
  original: string,
  toolUses: readonly { readonly name: string; readonly args: unknown }[],
): readonly string[] {
  const name = original.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
  const visits = new RegExp(
    `(?:github|githubusercontent|githubassets|jsdelivr)\\.(?:com|net)(?:/[\\w.-]+)*[/:]${name}|\\bgh\\b[^|;&\\n]*${name}`,
    "iu",
  );
  return toolUses
    .filter(({ name: tool }) => !WRITES_FILES.has(tool))
    .map(({ args }) => JSON.stringify(args))
    .filter((args) => visits.test(args));
}
