import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { comparisonBase, decisionSection, frontmatterFields, readAdrs } from "./adr-approval.mjs";

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const TABLE_HEADING = /^## 实现对照\s*$/;
export const TABLE_COLUMNS = ["决定", "状态", "证明或去向", "到期"];
const CHECK_FILE = "scripts/check-adr-implementation.mjs";
export const REMOVED_NAME_PATHS = [":(glob)apps/*/src/**", ":(glob)packages/*/src/**"];
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const TEST_PROOF = /`([^`]+)`\s*「([^」]+)」/gu;
const REMOVED_PROOF = /不再出现「([^」]+)」/gu;
const SCRIPT_PROOF = /`npm run ([a-z0-9:-]+)`/gu;

function body(text) {
  const normalized = text.replace(/\r\n/g, "\n");
  const match = /^---\n[\s\S]*?\n---\n/.exec(normalized);
  return match ? normalized.slice(match[0].length) : normalized;
}

export function decisionNumbers(text) {
  const section = decisionSection(text);
  if (section === null) return [];
  return [...section.matchAll(/^(\d+)\. /gm)].map((match) => match[1]);
}

export function implementationTable(text) {
  const lines = body(text).split("\n");
  const start = lines.findIndex((line) => TABLE_HEADING.test(line));
  if (start === -1) return null;
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((line) => /^#{1,2} /.test(line));
  const rows = [];
  let hasColumns = false;
  for (const line of rest.slice(0, end === -1 ? rest.length : end)) {
    if (!line.startsWith("|")) continue;
    const cells = line
      .replace(/^\|/, "")
      .replace(/\|\s*$/, "")
      .split("|")
      .map((cell) => cell.trim());
    if (TABLE_COLUMNS.every((column, index) => cells[index] === column)) hasColumns = true;
    if (!/^\d+$/.test(cells[0] ?? "")) continue;
    rows.push({
      number: cells[0],
      status: cells[1] ?? "",
      proof: cells[2] ?? "",
      due: cells[3] ?? "",
    });
  }
  return hasColumns ? rows : null;
}

export function coversPatterns(value) {
  return (value ?? "")
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean)
    .map((entry) => {
      if (!/[*?]/.test(entry)) {
        const plain = entry.replace(/\/+$/, "");
        return (file) => file === plain || file.startsWith(`${plain}/`);
      }
      let source = "";
      for (let index = 0; index < entry.length; index += 1) {
        const character = entry[index];
        if (character === "*" && entry[index + 1] === "*") {
          const slash = entry[index + 2] === "/";
          source += slash ? "(?:.*/)?" : ".*";
          index += slash ? 2 : 1;
        } else if (character === "*") source += "[^/]*";
        else if (character === "?") source += "[^/]";
        else source += character.replace(/[.+^${}()|[\]\\]/g, "\\$&");
      }
      const pattern = new RegExp(`^${source}$`);
      return (file) => pattern.test(file);
    });
}

export function hasTestNamed(text, name) {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return (
    ['"', "'", "`"].some((quote) => text.includes(`${quote}${name}${quote}`)) ||
    new RegExp(`\\b(?:func|def)\\s+${escaped}\\s*\\(`).test(text)
  );
}

export function expectedImplementation(done, total) {
  if (done === total) return "implemented";
  return done === 0 ? "not_started" : "in_progress";
}

function proofProblems(file, row, world) {
  const problems = [];
  const tests = [...row.proof.matchAll(TEST_PROOF)];
  const removed = [...row.proof.matchAll(REMOVED_PROOF)];
  const scripts = [...row.proof.matchAll(SCRIPT_PROOF)];
  if (tests.length + removed.length + scripts.length === 0)
    return [
      `ADR_IMPL_PROOF_MISSING ${file} 决定 ${row.number} 写着已做，但没写证明：写测试文件路径加完整测试名（\`路径\`「测试名」），删东西的写 不再出现「名字」，或写检查命令 \`npm run 名字\``,
    ];
  for (const [, testFile, testName] of tests) {
    const text = world.readFile(testFile);
    if (text === null)
      problems.push(
        `ADR_IMPL_PROOF_GONE ${file} 决定 ${row.number} 证明它的测试文件 ${testFile} 不存在了（删了或改名）`,
      );
    else if (!hasTestNamed(text, testName))
      problems.push(
        `ADR_IMPL_PROOF_GONE ${file} 决定 ${row.number} ${testFile} 里找不到完整名字是「${testName}」的测试（删了、改名或没写全）`,
      );
  }
  for (const [, script] of scripts)
    if (!world.scripts.has(script))
      problems.push(
        `ADR_IMPL_PROOF_GONE ${file} 决定 ${row.number} package.json 里没有检查命令 ${script}`,
      );
  for (const [, names] of removed)
    for (const name of names
      .split("、")
      .map((entry) => entry.trim())
      .filter(Boolean)) {
      const hits = world.findName(name);
      if (hits.length > 0)
        problems.push(
          `ADR_IMPL_REMOVED_CAME_BACK ${file} 决定 ${row.number} 说删掉的「${name}」又出现在 ${hits.join("、")}`,
        );
    }
  return problems;
}

export function findImplementationProblems({
  adrs,
  today,
  changed,
  overdueBlocksAll = false,
  added = new Set(),
  tablesAtBase = new Set(),
  world,
}) {
  const errors = [];
  const notices = [];
  let checked = 0;
  let waiting = 0;
  for (const [file, text] of adrs) {
    const fields = frontmatterFields(text);
    if (fields.get("decision_status") !== "accepted") continue;
    const rows = implementationTable(text);
    if (rows === null) {
      if (tablesAtBase.has(file))
        errors.push(
          `ADR_IMPL_TABLE_REMOVED ${file} 原来有“## 实现对照”一节，这次被删了。对照表只能改，不能删（ADR 0349 决定 1）`,
        );
      else if (added.has(file))
        errors.push(
          `ADR_IMPL_TABLE_MISSING ${file} 是新加的已同意 ADR，要在“决定”一节后面加“## 实现对照”表：| 决定 | 状态 | 证明或去向 | 到期 |，每条决定一行，同意时都是没做，到期日是同意那天加 14 天（ADR 0349 决定 1、3）`,
        );
      else waiting += 1;
      continue;
    }
    checked += 1;
    const numbers = decisionNumbers(text);
    const seen = new Map();
    for (const row of rows) {
      if (seen.has(row.number))
        errors.push(`ADR_IMPL_ROW_DUPLICATE ${file} 决定 ${row.number} 在表里出现了两次`);
      seen.set(row.number, row);
      if (!numbers.includes(row.number))
        errors.push(`ADR_IMPL_ROW_UNKNOWN ${file} 表里有决定 ${row.number}，“决定”一节没有这一条`);
    }
    const isRelated = (() => {
      if (overdueBlocksAll) return true;
      if (!changed) return false;
      const patterns = coversPatterns(fields.get("covers"));
      return changed.some((changedFile) => patterns.some((matches) => matches(changedFile)));
    })();
    let done = 0;
    for (const number of numbers) {
      const row = seen.get(number);
      if (!row) {
        errors.push(`ADR_IMPL_ROW_MISSING ${file} 对照表少了决定 ${number} 这一行`);
        continue;
      }
      if (row.status === "已做") {
        done += 1;
        errors.push(...proofProblems(file, row, world));
      } else if (row.status === "没做") {
        if (!row.proof)
          errors.push(
            `ADR_IMPL_NO_OWNER ${file} 决定 ${number} 没做，但没写还差什么、交给了谁（线程或 PR）`,
          );
        if (!DATE.test(row.due))
          errors.push(
            `ADR_IMPL_NO_DUE ${file} 决定 ${number} 没做，到期一栏要写日期，如 2027-01-04，现在是「${row.due}」`,
          );
        else if (row.due < today) {
          const message = `${file} 决定 ${number} ${row.due} 到期还没做：${row.proof}。做完改成已做并写证明；来不及就在到期前改日期并写明为什么（ADR 0349 决定 3）`;
          if (isRelated) errors.push(`ADR_IMPL_OVERDUE ${message}`);
          else notices.push(`ADR_IMPL_OVERDUE_ELSEWHERE ${message}`);
        }
      } else
        errors.push(
          `ADR_IMPL_BAD_STATUS ${file} 决定 ${number} 状态只能写“已做”或“没做”，现在是「${row.status}」`,
        );
    }
    const written = fields.get("implementation") ?? "implemented";
    const expected = expectedImplementation(done, numbers.length);
    if (numbers.length > 0 && written !== expected)
      errors.push(
        `ADR_IMPL_STATUS_MISMATCH ${file} implementation 写的 ${written}，按对照表应是 ${expected}（${done}/${numbers.length} 条已做）${expected === "implemented" ? "：全部做完就去掉 implementation 字段" : ""}`,
      );
  }
  return { errors, notices, checked, waiting };
}

function git(root, args) {
  return execFileSync("git", args, {
    cwd: root,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: 64 * 1024 * 1024,
  });
}

export function repositoryWorld(root) {
  const manifest = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8"));
  return {
    scripts: new Set(Object.keys(manifest.scripts ?? {})),
    readFile(relative) {
      const absolute = path.join(root, relative);
      if (!absolute.startsWith(`${root}${path.sep}`) || !existsSync(absolute)) return null;
      return readFileSync(absolute, "utf8");
    },
    findName(name) {
      try {
        return git(root, ["grep", "-l", "-w", "-F", "-e", name, "--", ...REMOVED_NAME_PATHS])
          .split("\n")
          .filter(Boolean);
      } catch (error) {
        if (error.status === 1) return [];
        throw error;
      }
    },
  };
}

function baseState(root, base) {
  const baseHasThisCheck = git(root, ["ls-tree", "--name-only", base, CHECK_FILE]).trim() !== "";
  const added = new Set(
    git(root, [
      "diff",
      "--name-only",
      "--no-renames",
      "--diff-filter=A",
      `${base}...HEAD`,
      "--",
      "docs/adr",
    ])
      .split("\n")
      .filter((file) => file !== "" && baseHasThisCheck),
  );
  const changed = git(root, ["diff", "--name-only", `${base}...HEAD`])
    .split("\n")
    .filter(Boolean);
  const tablesAtBase = new Set();
  for (const file of git(root, ["ls-tree", "--name-only", base, "docs/adr/"])
    .split("\n")
    .filter(Boolean)) {
    if (!file.endsWith(".md")) continue;
    const text = git(root, ["show", `${base}:${file}`]);
    if (implementationTable(text) !== null) tablesAtBase.add(file);
  }
  return { added, changed, tablesAtBase };
}

export function tokyoDate(now = new Date()) {
  return new Date(now.getTime() + 9 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

export function checkAdrImplementation({
  root = repositoryRoot,
  eventPath = process.env.GITHUB_EVENT_PATH,
  today = tokyoDate(),
  overdueBlocksAll = false,
} = {}) {
  const located = comparisonBase(root, eventPath);
  if (located.error) return { errors: [located.error], notices: [], checked: 0, waiting: 0 };
  const state = located.base
    ? baseState(root, located.base)
    : { added: new Set(), changed: undefined, tablesAtBase: new Set() };
  const result = findImplementationProblems({
    adrs: readAdrs(root),
    today,
    overdueBlocksAll,
    ...state,
    world: repositoryWorld(root),
  });
  if (located.skip) result.notices.unshift(`ADR_IMPL_NOTE ${located.skip}`);
  return result;
}

function option(args, name) {
  const index = args.indexOf(`--${name}`);
  return index === -1 ? undefined : args[index + 1];
}

function main(args) {
  const today = option(args, "today") ?? tokyoDate();
  if (!DATE.test(today)) {
    console.error(`ADR_IMPL_USAGE --today 要写 YYYY-MM-DD，收到 ${today}`);
    return 2;
  }
  const { errors, notices, checked, waiting } = checkAdrImplementation({
    root: option(args, "root") ?? repositoryRoot,
    today,
    overdueBlocksAll: args.includes("--all-overdue"),
  });
  for (const notice of notices) console.log(notice);
  if (waiting > 0)
    console.log(
      `ADR_IMPL_NOTE 还有 ${waiting} 份已同意的 ADR 没补“## 实现对照”，补上之前不检查（ADR 0349 决定 6）`,
    );
  if (errors.length > 0) {
    for (const error of errors) console.error(error);
    console.error(`ADR_IMPL_FAILED errors=${errors.length}`);
    return 1;
  }
  console.log(`ADR_IMPL_PASSED checked=${checked} today=${today}`);
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}
