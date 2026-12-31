import path from "node:path";
import {
  ANY_PUBLIC_SITE,
  type UserComputerClient,
} from "@himawari-agent/runtime-sandbox/computers";
import Database from "better-sqlite3";

export interface ProjectOutcome {
  readonly id: string;
  readonly name: string;
  readonly line: string | null;
  readonly orders: number;
  readonly versions: number;
  readonly checks: readonly CheckOutcome[];
  readonly finalChecks: readonly CheckOutcome[];
}

interface CheckOutcome {
  readonly status: string;
  readonly outcomes: readonly string[];
}

export interface CommandCheck {
  readonly files: Readonly<Record<string, string>>;
  readonly command: string;
  readonly printsLines: readonly (string | readonly string[])[];
}

const COMMAND_MS = 120_000;
const OUTPUT_BYTES = 64 * 1024;

const FROM_MAIN = `
set -eu
copy="$(mktemp -d)"
git clone -q --branch "$2" "https://github.com/$1" "$copy/made"
cd "$copy/made"
printf '%s' "$3" > "$copy/check.mjs"
if [ -n "$6" ]; then
  cp -r "$copy/made" "$copy/old"
  git -C "$copy/old" checkout -q "$6"
  exec node "$copy/check.mjs" "$4" "$5" "cd '$copy/old' && $5" "cp -r '$copy/old/data' data"
fi
exec node "$copy/check.mjs" "$4" "$5"
`;

const RUN_CHECK = `
set -eu
copy="$(mktemp -d)"
git clone -q "$HOME/work" "$copy/made"
cd "$copy/made"
node -e '
const fs = require("node:fs");
const path = require("node:path");
for (const [name, text] of Object.entries(JSON.parse(process.argv[1]))) {
  fs.mkdirSync(path.dirname(name), { recursive: true });
  fs.writeFileSync(name, text);
}' "$1"
exec bash -c "$2"
`;

export function requireProjectModelsSocket(
  socket: string = process.env["HIMAWARI_EVAL_PROJECT_MODELS_SOCKET"]?.trim() ?? "",
): string {
  if (socket === "" || !path.isAbsolute(socket))
    throw new Error(
      "PROJECT_EVAL_MODELS_SOCKET_MISSING: 项目电脑里的 Pi 经这个套接字问模型，先起电脑服务并设 HIMAWARI_EVAL_PROJECT_MODELS_SOCKET（见 .github/workflows/eval-claude-manual.yml）",
    );
  return socket;
}

export function unsettledLineEndings(database: Database.Database): number {
  return (
    database
      .prepare(
        `SELECT count(*) AS n FROM project_lines AS line
         JOIN runs AS latest ON latest.id = (
           SELECT id FROM runs WHERE thread_id = line.thread_id
           ORDER BY created_at DESC, id DESC LIMIT 1
         )
         WHERE latest.status IN ('completed', 'failed', 'cancelled')
           AND line.reported_run_id IS NOT latest.id`,
      )
      .get() as { n: number }
  ).n;
}

export function readProjects(databasePath: string): readonly ProjectOutcome[] {
  const database = new Database(databasePath, { readonly: true, fileMustExist: true });
  try {
    const all = <Row>(sql: string, ...values: string[]) =>
      database.prepare(sql).all(...values) as Row[];
    return all<{ id: string; name: string }>(
      "SELECT id, name FROM projects ORDER BY created_at, id",
    ).map(({ id, name }) => {
      const line =
        all<{ thread_id: string }>(
          "SELECT thread_id FROM project_lines WHERE project_id = ? AND checks_thread_id IS NULL ORDER BY created_at DESC, thread_id",
          id,
        )[0]?.thread_id ?? null;
      const checksOf = (subject: string): readonly CheckOutcome[] =>
        all<{ id: string; status: string }>(
          "SELECT id, status FROM acceptance_checks WHERE subject_kind = 'project_line' AND subject_id = ? ORDER BY started_at, id",
          subject,
        ).map((check) => ({
          status: check.status,
          outcomes: all<{ outcome: string | null }>(
            `SELECT results.outcome FROM acceptance_requirements AS wanted
             LEFT JOIN acceptance_results AS results
               ON results.check_id = wanted.check_id AND results.requirement_id = wanted.requirement_id
             WHERE wanted.check_id = ? ORDER BY wanted.ordinal`,
            check.id,
          ).map(({ outcome }) => outcome ?? "missing"),
        }));
      const count = (table: "project_orders" | "project_versions") =>
        all<{ n: number }>(`SELECT count(*) AS n FROM ${table} WHERE project_id = ?`, id)[0]?.n ??
        0;
      return {
        id,
        name,
        line,
        orders: count("project_orders"),
        versions: count("project_versions"),
        checks: line ? checksOf(line) : [],
        finalChecks: checksOf(id),
      };
    });
  } finally {
    database.close();
  }
}

export function refuseToOutlastTheTest(settleMs: number, testMs: number | undefined): void {
  if (testMs && settleMs >= testMs)
    throw new Error(
      `EVAL_WAITS_LONGER_THAN_ITS_TEST 这道题最多等 ${settleMs / 60_000} 分钟，可这场测试 ${testMs / 60_000} 分钟就断，断了成绩全丢`,
    );
}

export function projectProgress(databasePath: string): readonly string[] {
  const database = new Database(databasePath, { readonly: true, fileMustExist: true });
  try {
    const runs = database
      .prepare("SELECT status, count(*) AS n FROM runs GROUP BY status ORDER BY status")
      .all() as { status: string; n: number }[];
    const { waiting } = database
      .prepare("SELECT count(*) AS waiting FROM project_planned_lines")
      .get() as { waiting: number };
    const { latest } = database.prepare("SELECT max(updated_at) AS latest FROM runs").get() as {
      latest: string | null;
    };
    return [
      ...readProjects(databasePath).map(
        ({ orders, versions, checks }) =>
          `单子 ${orders} 张，版本 ${versions} 个，验收 ${checks.map(({ status }) => status).join("、") || "还没有"}`,
      ),
      `等着开工 ${waiting} 件`,
      `各轮 ${runs.map(({ status, n }) => `${status} ${n}`).join("、") || "还没有"}`,
      `最后一次变动 ${latest ?? "还没有"}`,
    ];
  } finally {
    database.close();
  }
}

function said(result: Awaited<ReturnType<UserComputerClient["exec"]>>) {
  const decoder = new TextDecoder();
  return {
    exitCode: result.exitCode,
    printed: decoder.decode(result.stdout),
    complained: decoder.decode(result.stderr).slice(-2_000),
  };
}

export async function runInProject(
  computers: Pick<UserComputerClient, "exec">,
  place: { readonly ownerId: string; readonly project: string; readonly line: string },
  check: CommandCheck,
): Promise<{ readonly exitCode: number; readonly printed: string; readonly complained: string }> {
  const result = await computers.exec({
    ownerId: place.ownerId,
    project: { project: place.project, line: place.line },
    argv: ["bash", "-c", RUN_CHECK, "eval-check", JSON.stringify(check.files), check.command],
    allowedDomains: [ANY_PUBLIC_SITE],
    deadlineAt: new Date(Date.now() + COMMAND_MS).toISOString(),
    maxOutputBytes: OUTPUT_BYTES,
  });
  return said(result);
}

export async function checkMainInProject(
  computers: Pick<UserComputerClient, "exec">,
  place: { readonly ownerId: string; readonly project: string; readonly line: string },
  main: { readonly repository: string; readonly branch: string },
  check: {
    readonly program: string;
    readonly origin: string;
    readonly start: string;
    readonly withinMs: number;
    readonly oldCommit?: string | undefined;
  },
): Promise<{ readonly exitCode: number; readonly printed: string; readonly complained: string }> {
  const { program, origin, start, withinMs, oldCommit = "" } = check;
  const result = await computers.exec({
    ownerId: place.ownerId,
    project: { project: place.project, line: place.line },
    argv: [
      "bash",
      "-c",
      FROM_MAIN,
      "eval-main",
      main.repository,
      main.branch,
      program,
      origin,
      start,
      oldCommit,
    ],
    allowedDomains: [ANY_PUBLIC_SITE],
    deadlineAt: new Date(Date.now() + withinMs).toISOString(),
    maxOutputBytes: OUTPUT_BYTES,
  });
  return said(result);
}
