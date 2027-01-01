import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { comparisonBase } from "./adr-approval.mjs";
import { tokyoDate } from "./check-adr-implementation.mjs";

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const LONGEST_DAYS = 90;
const DAY_MS = 24 * 60 * 60 * 1000;
const DATE = /^\d{4}-\d{2}-\d{2}$/u;
const THREAD = /^cmsg_[A-Za-z0-9]{20,}$/u;

export const EXCEPTION_LISTS = [
  {
    path: "ci/operations-pending.json",
    entries: ({ operations = {}, notInstalled = {} }) =>
      [...Object.entries(operations), ...Object.entries(notInstalled)].map(([name, fields]) => ({
        name,
        fields,
      })),
  },
  {
    path: "clients/apple/scripts/design-baseline.json",
    entries: (list) =>
      list.map((fields) => ({
        name: `${fields.file} ${fields.code}`,
        file: `clients/apple/${fields.file}`,
        fields,
      })),
  },
  {
    path: "clients/apple/App/UITests/accessibility-baseline.json",
    entries: (list) => list.map((fields) => ({ name: fields.key, fields })),
  },
  {
    path: "scripts/whole-file-reads-allowed.json",
    entries: (files) =>
      Object.entries(files).flatMap(([file, reads]) =>
        reads.map((fields) => ({ name: `${file} ${fields.call}`, file, fields })),
      ),
  },
  {
    path: "scripts/test-clock-limits-allowed.json",
    entries: (files) =>
      Object.entries(files).map(([file, fields]) => ({ name: file, file, fields })),
  },
];

export function readExceptions(root) {
  return EXCEPTION_LISTS.flatMap(({ path: list, entries }) =>
    entries(JSON.parse(readFileSync(path.join(root, list), "utf8"))).map((entry) => ({
      list,
      ...entry,
    })),
  );
}

function dayNumber(date) {
  if (typeof date !== "string" || !DATE.test(date)) return undefined;
  const time = Date.parse(`${date}T00:00:00.000Z`);
  return Number.isNaN(time) || new Date(time).toISOString().slice(0, 10) !== date
    ? undefined
    : time / DAY_MS;
}

export function findDeadlineProblems(
  exceptions,
  { today, changed = [], overdueBlocksAll = false },
) {
  const errors = [];
  const notices = [];
  const touched = new Set(changed);
  for (const { list, name, file, fields } of exceptions) {
    const where = `${list} ${name}`;
    const { lasting, due, owner } = fields;
    if (lasting === true && due === undefined && owner === undefined) continue;
    if (lasting !== undefined && due !== undefined) {
      errors.push(
        `EXCEPTION_BOTH ${where} 只能写一种：一直成立写 "lasting": true，以后要改掉写 due 和 owner`,
      );
      continue;
    }
    if (due === undefined) {
      errors.push(
        `EXCEPTION_NO_DEADLINE ${where} 要么写 "lasting": true（一直成立，原因里说清为什么不用改），要么写 "due": "YYYY-MM-DD" 和 "owner": "线程编号"`,
      );
      continue;
    }
    const dueDay = dayNumber(due);
    if (dueDay === undefined) {
      errors.push(
        `EXCEPTION_BAD_DATE ${where} due 要写真有的日子，如 2027-02-28，现在是「${due}」`,
      );
      continue;
    }
    if (typeof owner !== "string" || !THREAD.test(owner)) {
      errors.push(
        `EXCEPTION_NO_OWNER ${where} owner 要写负责改掉它的线程编号（cmsg_ 开头），现在是「${owner ?? ""}」`,
      );
      continue;
    }
    if (dueDay - dayNumber(today) > LONGEST_DAYS) {
      errors.push(
        `EXCEPTION_TOO_FAR ${where} 到期日 ${due} 离今天超过 ${LONGEST_DAYS} 天，定近一点`,
      );
      continue;
    }
    if (due < today) {
      const message = `${where} ${due} 到期还没改掉，负责的线程 ${owner}。改掉并删掉这一条；来不及就改日期，并在原因里写为什么`;
      if (overdueBlocksAll || touched.has(list) || (file && touched.has(file)))
        errors.push(`EXCEPTION_OVERDUE ${message}`);
      else notices.push(`EXCEPTION_OVERDUE_ELSEWHERE ${message}`);
    }
  }
  return { errors, notices };
}

function changedFiles(root, eventPath) {
  const located = comparisonBase(root, eventPath);
  if (located.error) throw new Error(located.error);
  if (!located.base) return [];
  return execFileSync("git", ["diff", "--name-only", "-z", `${located.base}...HEAD`], {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  })
    .split("\0")
    .filter(Boolean);
}

function option(args, name) {
  const index = args.indexOf(`--${name}`);
  return index === -1 ? undefined : args[index + 1];
}

function main(args) {
  const root = path.resolve(option(args, "root") ?? repositoryRoot);
  const today = option(args, "today") ?? tokyoDate();
  if (dayNumber(today) === undefined) throw new Error(`EXCEPTION_USAGE --today ${today}`);
  const overdueBlocksAll = args.includes("--all-overdue");
  const exceptions = readExceptions(root);
  const { errors, notices } = findDeadlineProblems(exceptions, {
    today,
    overdueBlocksAll,
    changed: overdueBlocksAll ? [] : changedFiles(root, process.env.GITHUB_EVENT_PATH),
  });
  for (const notice of notices) console.log(notice);
  for (const error of errors) console.error(error);
  const waiting = exceptions.filter(({ fields }) => fields.due !== undefined).length;
  console.log(
    `EXCEPTION_DEADLINES ${errors.length === 0 ? "passed" : "failed"} exceptions=${exceptions.length} with_deadline=${waiting} errors=${errors.length}`,
  );
  return errors.length === 0 ? 0 : 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  process.exitCode = main(process.argv.slice(2));
