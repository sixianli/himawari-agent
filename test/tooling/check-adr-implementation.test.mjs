import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import {
  checkAdrImplementation,
  coversPatterns,
  decisionNumbers,
  findImplementationProblems,
  hasTestNamed,
  implementationTable,
  tokyoDate,
} from "../../scripts/check-adr-implementation.mjs";

const REPOSITORY = fileURLToPath(new URL("../..", import.meta.url));
const FILE = "docs/adr/0900-one-inbox.md";
const TEST_FILE = "test/integration/inbox.test.ts";
const TEST_NAME = "[ADR-0900] writes the owner's message into the inbox";

function adr({ implementation = "in_progress", table, covers = "apps/agent-service/src/**" } = {}) {
  return `---
status: active
document_type: adr
decision_status: accepted
approved_version: "aaaaaaaaaaaa"
${implementation === null ? "" : `implementation: ${implementation}\n`}covers: "${covers}"
---

# ADR 0900：一个收件箱

## 决定

1. **一个主对话。** 只有一个主对话。
2. **一个收件箱。** 主人的消息写进收件箱。
   1. 这是第 2 条里的小点，不算一条决定。
3. **删掉每天计数。** 删掉 dailyLimit。
${table === undefined ? "" : `\n## 实现对照\n\n| 决定 | 状态 | 证明或去向 | 到期 |\n| --- | --- | --- | --- |\n${table}\n`}
## 后果

- 无。
`;
}

function world({
  files = { [TEST_FILE]: `it("${TEST_NAME}", () => {});` },
  found = {},
  scripts = [],
} = {}) {
  return {
    scripts: new Set(scripts),
    readFile: (path) => files[path] ?? null,
    findName: (name) => found[name] ?? [],
  };
}

function check(text, options = {}) {
  return findImplementationProblems({
    adrs: [[FILE, text]],
    today: "2026-12-22",
    changed: [],
    world: world(),
    ...options,
  });
}

const DONE_ROWS = [
  `| 1 | 已做 | \`${TEST_FILE}\`「${TEST_NAME}」 | |`,
  `| 2 | 已做 | \`${TEST_FILE}\`「${TEST_NAME}」 | |`,
  "| 3 | 已做 | 不再出现「dailyLimit」 | |",
];

describe("ADR 实现对照表", () => {
  it("[ADR-0349] counts only the top-level numbered decisions and reads each table row", () => {
    const text = adr({ table: DONE_ROWS.join("\n") });
    expect(decisionNumbers(text)).toEqual(["1", "2", "3"]);
    expect(implementationTable(text)).toEqual([
      { number: "1", status: "已做", proof: `\`${TEST_FILE}\`「${TEST_NAME}」`, due: "" },
      { number: "2", status: "已做", proof: `\`${TEST_FILE}\`「${TEST_NAME}」`, due: "" },
      { number: "3", status: "已做", proof: "不再出现「dailyLimit」", due: "" },
    ]);
    expect(implementationTable(adr())).toBeNull();
  });

  it("[ADR-0349] passes a table whose rows are all proven and whose field is gone", () => {
    expect(check(adr({ implementation: null, table: DONE_ROWS.join("\n") })).errors).toEqual([]);
    expect(
      check(adr({ implementation: "implemented", table: DONE_ROWS.join("\n") })).errors,
    ).toEqual([]);
  });

  it("[ADR-0349] reports a decision with no row, a row for no decision, a repeated row and an unknown status", () => {
    const { errors } = check(
      adr({
        table: [
          DONE_ROWS[0],
          DONE_ROWS[0],
          "| 3 | 做了一半 | x | |",
          "| 9 | 已做 | 不再出现「x」 | |",
        ].join("\n"),
      }),
    );
    expect(errors.map((error) => error.split(" ")[0])).toEqual([
      "ADR_IMPL_ROW_DUPLICATE",
      "ADR_IMPL_ROW_UNKNOWN",
      "ADR_IMPL_ROW_MISSING",
      "ADR_IMPL_BAD_STATUS",
    ]);
  });

  it("[ADR-0349] reports a done row whose test file or test name is gone, and one with no proof at all", () => {
    const text = adr({
      implementation: null,
      table: [
        "| 1 | 已做 | `test/gone.test.ts`「anything」 | |",
        `| 2 | 已做 | \`${TEST_FILE}\`「renamed test」 | |`,
        "| 3 | 已做 | 看过代码，做了 | |",
      ].join("\n"),
    });
    const { errors } = check(text);
    expect(errors).toEqual([
      expect.stringMatching(/^ADR_IMPL_PROOF_GONE .* test\/gone\.test\.ts 不存在了/),
      expect.stringMatching(/^ADR_IMPL_PROOF_GONE .*找不到完整名字是「renamed test」的测试/),
      expect.stringMatching(/^ADR_IMPL_PROOF_MISSING .*决定 3/),
    ]);
  });

  it("[ADR-0349] wants the whole test name, in a JavaScript, Swift or Python test", () => {
    const javascript = `it("writes the owner's message into the inbox", async () => {});`;
    expect(hasTestNamed(javascript, "writes the owner's message into the inbox")).toBe(true);
    expect(hasTestNamed(javascript, "writes the owner's message")).toBe(false);
    expect(
      hasTestNamed("  func testAnswerKeepsItsPlace() throws {", "testAnswerKeepsItsPlace"),
    ).toBe(true);
    expect(hasTestNamed("  func testAnswerKeepsItsPlace() throws {", "testAnswer")).toBe(false);
    expect(hasTestNamed("    def test_packet(self):", "test_packet")).toBe(true);
    expect(hasTestNamed("    def test_packet_rolls_back(self):", "test_packet")).toBe(false);
  });

  it("[ADR-0349] accepts a check command as proof only while package.json still has it", () => {
    const table = [DONE_ROWS[0], DONE_ROWS[1], "| 3 | 已做 | `npm run check:daily-limit` | |"].join(
      "\n",
    );
    const text = adr({ implementation: null, table });
    expect(
      check(text, { world: { ...world(), scripts: new Set(["check:daily-limit"]) } }).errors,
    ).toEqual([]);
    expect(check(text).errors).toEqual([
      expect.stringMatching(/^ADR_IMPL_PROOF_GONE .*没有检查命令 check:daily-limit/),
    ]);
  });

  it("[ADR-0349] reports a removed name that came back in apps or packages source", () => {
    const text = adr({ implementation: null, table: DONE_ROWS.join("\n") });
    const { errors } = check(text, {
      world: world({ found: { dailyLimit: ["packages/application/src/inbox.ts"] } }),
    });
    expect(errors).toEqual([
      expect.stringMatching(
        /^ADR_IMPL_REMOVED_CAME_BACK .*「dailyLimit」又出现在 packages\/application\/src\/inbox\.ts/,
      ),
    ]);
  });

  it("[ADR-0349] reports a not-done row with no owner or no due date", () => {
    const { errors } = check(
      adr({
        table: [DONE_ROWS[0], "| 2 | 没做 | | 2027-01-04 |", "| 3 | 没做 | 编码线程 | 下周 |"].join(
          "\n",
        ),
      }),
    );
    expect(errors).toEqual([
      expect.stringMatching(/^ADR_IMPL_NO_OWNER .*决定 2/),
      expect.stringMatching(/^ADR_IMPL_NO_DUE .*决定 3/),
    ]);
  });

  it("[ADR-0349] wants the field to say what the table says", () => {
    const halfDone = [DONE_ROWS[0], "| 2 | 没做 | 编码线程 | 2027-01-04 |", DONE_ROWS[2]].join(
      "\n",
    );
    expect(check(adr({ implementation: "implemented", table: halfDone })).errors).toEqual([
      expect.stringMatching(
        /^ADR_IMPL_STATUS_MISMATCH .*写的 implemented，按对照表应是 in_progress（2\/3 条已做）/,
      ),
    ]);
    expect(check(adr({ implementation: null, table: halfDone })).errors).toEqual([
      expect.stringMatching(/^ADR_IMPL_STATUS_MISMATCH .*应是 in_progress/),
    ]);
    const nothing = [
      "| 1 | 没做 | a | 2027-01-04 |",
      "| 2 | 没做 | a | 2027-01-04 |",
      "| 3 | 没做 | a | 2027-01-04 |",
    ];
    expect(check(adr({ implementation: "in_progress", table: nothing.join("\n") })).errors).toEqual(
      [expect.stringMatching(/^ADR_IMPL_STATUS_MISMATCH .*应是 not_started/)],
    );
    expect(
      check(adr({ implementation: "in_progress", table: DONE_ROWS.join("\n") })).errors,
    ).toEqual([
      expect.stringMatching(/^ADR_IMPL_STATUS_MISMATCH .*全部做完就去掉 implementation 字段/),
    ]);
  });

  it("[ADR-0349] blocks an overdue row only for a change inside the ADR's covers, the daily main check, and nothing else", () => {
    const text = adr({
      table: [DONE_ROWS[0], "| 2 | 没做 | 编码线程 | 2026-12-09 |", DONE_ROWS[2]].join("\n"),
    });
    const related = check(text, { changed: ["apps/agent-service/src/inbox.ts"] });
    expect(related.errors).toEqual([
      expect.stringMatching(/^ADR_IMPL_OVERDUE .*决定 2 2026-12-09 到期还没做/),
    ]);
    const daily = check(text, { changed: undefined, overdueBlocksAll: true });
    expect(daily.errors).toEqual([expect.stringMatching(/^ADR_IMPL_OVERDUE /)]);
    const elsewhere = check(text, { changed: ["clients/apple/Sources/App.swift"] });
    expect(elsewhere.errors).toEqual([]);
    expect(elsewhere.notices).toEqual([expect.stringMatching(/^ADR_IMPL_OVERDUE_ELSEWHERE /)]);
    const onTime = check(text, {
      today: "2026-12-09",
      changed: ["apps/agent-service/src/inbox.ts"],
    });
    expect(onTime.errors).toEqual([]);
    expect(onTime.notices).toEqual([]);
  });

  it("[ADR-0349] leaves an old ADR without a table alone, but wants one on a newly added ADR and refuses to drop one", () => {
    expect(check(adr())).toMatchObject({ errors: [], checked: 0, waiting: 1 });
    expect(check(adr(), { added: new Set([FILE]) }).errors).toEqual([
      expect.stringMatching(/^ADR_IMPL_TABLE_MISSING /),
    ]);
    expect(check(adr(), { tablesAtBase: new Set([FILE]) }).errors).toEqual([
      expect.stringMatching(/^ADR_IMPL_TABLE_REMOVED /),
    ]);
  });

  it("[ADR-0349] counts a same-named section only when its table has the agreed columns", () => {
    const otherColumns = adr().replace(
      "## 后果",
      `## 实现对照\n\n| 决定 | 代码 | 测试 |\n| --- | --- | --- |\n| 1 | \`inbox.ts\` | \`${TEST_FILE}\` |\n\n## 后果`,
    );
    expect(implementationTable(otherColumns)).toBeNull();
    expect(check(otherColumns)).toMatchObject({ errors: [], checked: 0, waiting: 1 });
    expect(check(otherColumns, { added: new Set([FILE]) }).errors).toEqual([
      expect.stringMatching(/^ADR_IMPL_TABLE_MISSING /),
    ]);
    expect(check(otherColumns, { tablesAtBase: new Set([FILE]) }).errors).toEqual([
      expect.stringMatching(/^ADR_IMPL_TABLE_REMOVED /),
    ]);
  });

  it("REVERSE: a draft ADR is not checked", () => {
    const draft = adr({ table: "| 1 | 乱写 | | |" }).replace(
      "decision_status: accepted",
      "decision_status: proposed",
    );
    expect(check(draft, { added: new Set([FILE]) })).toMatchObject({
      errors: [],
      checked: 0,
      waiting: 0,
    });
  });

  it("matches covers entries as paths, folders and globs", () => {
    const [glob, folder, file] = coversPatterns("apps/*/src/**/*.ts, docs/adr/, package.json");
    expect(glob("apps/agent-service/src/inbox.ts")).toBe(true);
    expect(glob("apps/agent-service/src/a/b/inbox.ts")).toBe(true);
    expect(glob("apps/agent-service/test/inbox.ts")).toBe(false);
    expect(folder("docs/adr/0285.md")).toBe(true);
    expect(file("package.json")).toBe(true);
    expect(file("package.json.bak")).toBe(false);
    expect(coversPatterns("")).toEqual([]);
  });

  it("counts the day in Tokyo", () => {
    expect(tokyoDate(new Date("2026-12-21T15:00:00Z"))).toBe("2026-12-22");
    expect(tokyoDate(new Date("2026-12-21T14:59:59Z"))).toBe("2026-12-21");
  });
});

describe("[ADR-0349] the real ADR 0285 decision 3 gap", () => {
  const real = readFileSync(
    join(
      REPOSITORY,
      "docs/adr",
      readdirSync(join(REPOSITORY, "docs/adr")).find((name) => name.startsWith("0285-")),
    ),
    "utf8",
  );
  const rows = (third) =>
    ["1", "2", "3", "4", "5", "6", "7", "8"]
      .map((number) =>
        number === "3"
          ? `| 3 | ${third} |`
          : `| ${number} | 已做 | \`${TEST_FILE}\`「${TEST_NAME}」 | |`,
      )
      .join("\n");
  const withTable = (third, implementation) =>
    `${real.replace(/^implementation: .*$/m, `implementation: ${implementation}`).replace(/\n## 实现对照[\s\S]*?(?=\n## )/, "")}\n## 实现对照\n\n| 决定 | 状态 | 证明或去向 | 到期 |\n| --- | --- | --- | --- |\n${rows(third)}\n`;
  const run = (text, today) =>
    findImplementationProblems({
      adrs: [["docs/adr/0285.md", text]],
      today,
      changed: undefined,
      overdueBlocksAll: true,
      world: world(),
    });

  it("goes red from the day after its due date, 14 days after step 2 merged on 2026-11-25", () => {
    const text = withTable(
      "没做 | 主人的消息还没进收件箱，第 2 步提交 eb6f9d59c 说后续 PR 做 | 2026-12-09",
      "in_progress",
    );
    expect(run(text, "2026-12-17").errors).toEqual([
      expect.stringMatching(/^ADR_IMPL_OVERDUE docs\/adr\/0285\.md 决定 3 2026-12-09 到期还没做/),
    ]);
    expect(run(text, "2026-12-09").errors).toEqual([]);
  });

  it("catches decision 3 claimed done with a test that does not exist, and the field claiming implemented", () => {
    const text = withTable(
      "已做 | `test/integration/owner-inbox.test.ts`「writes the owner's message into the inbox」 | ",
      "implemented",
    );
    expect(run(text, "2026-12-17").errors).toEqual([
      expect.stringMatching(
        /^ADR_IMPL_PROOF_GONE docs\/adr\/0285\.md 决定 3 .*owner-inbox\.test\.ts 不存在了/,
      ),
    ]);
    const honestTable = withTable("没做 | 编码线程 | 2026-12-31", "implemented");
    expect(run(honestTable, "2026-12-17").errors).toEqual([
      expect.stringMatching(
        /^ADR_IMPL_STATUS_MISMATCH .*写的 implemented，按对照表应是 in_progress（7\/8 条已做）/,
      ),
    ]);
  });
});

describe("[ADR-0349] against a real git history", () => {
  let directory;
  afterEach(() => {
    if (directory) rmSync(directory, { recursive: true, force: true });
    directory = undefined;
  });

  function repository() {
    directory = mkdtempSync(join(tmpdir(), "adr-impl-"));
    const git = (...args) => execFileSync("git", args, { cwd: directory, encoding: "utf8" });
    git("init", "-q", "-b", "main");
    git("config", "user.email", "test@example.com");
    git("config", "user.name", "Test");
    mkdirSync(join(directory, "docs/adr"), { recursive: true });
    mkdirSync(join(directory, "test/integration"), { recursive: true });
    mkdirSync(join(directory, "packages/application/src"), { recursive: true });
    writeFileSync(join(directory, "package.json"), JSON.stringify({ scripts: {} }));
    writeFileSync(join(directory, TEST_FILE), `it("${TEST_NAME}", () => {});\n`);
    writeFileSync(
      join(directory, "packages/application/src/inbox.ts"),
      "export const inboxSize = 1;\n",
    );
    writeFileSync(
      join(directory, FILE),
      adr({ implementation: null, table: DONE_ROWS.join("\n") }),
    );
    git("add", ".");
    git("commit", "-q", "-m", "base");
    git("update-ref", "refs/remotes/origin/main", "HEAD");
    git("checkout", "-q", "-b", "work");
    return git;
  }

  it("passes the base, then catches a dropped table and a removed name brought back", () => {
    const git = repository();
    expect(
      checkAdrImplementation({ root: directory, eventPath: undefined, today: "2026-12-22" }).errors,
    ).toEqual([]);
    writeFileSync(
      join(directory, "packages/application/src/inbox.ts"),
      "export const dailyLimit = 3;\n",
    );
    writeFileSync(join(directory, FILE), adr({ implementation: null }));
    git("commit", "-q", "-am", "drop");
    expect(
      checkAdrImplementation({ root: directory, eventPath: undefined, today: "2026-12-22" }).errors,
    ).toEqual([expect.stringMatching(/^ADR_IMPL_TABLE_REMOVED docs\/adr\/0900-one-inbox\.md/)]);
    writeFileSync(
      join(directory, FILE),
      adr({ implementation: null, table: DONE_ROWS.join("\n") }),
    );
    git("commit", "-q", "-am", "restore");
    expect(
      checkAdrImplementation({ root: directory, eventPath: undefined, today: "2026-12-22" }).errors,
    ).toEqual([
      expect.stringMatching(
        /^ADR_IMPL_REMOVED_CAME_BACK .*「dailyLimit」又出现在 packages\/application\/src\/inbox\.ts/,
      ),
    ]);
  });

  it("wants a table on an ADR the branch adds once the base has this check, not while the check is landing", () => {
    const git = repository();
    writeFileSync(join(directory, "docs/adr/0901-new.md"), adr());
    git("add", ".");
    git("commit", "-q", "-m", "new");
    expect(
      checkAdrImplementation({ root: directory, eventPath: undefined, today: "2026-12-22" }).errors,
    ).toEqual([]);
    git("checkout", "-q", "main");
    mkdirSync(join(directory, "scripts"));
    writeFileSync(join(directory, "scripts/check-adr-implementation.mjs"), "");
    git("add", ".");
    git("commit", "-q", "-m", "check lands");
    git("update-ref", "refs/remotes/origin/main", "HEAD");
    git("checkout", "-q", "-B", "work");
    writeFileSync(join(directory, "docs/adr/0901-new.md"), adr());
    git("add", ".");
    git("commit", "-q", "-m", "new");
    expect(
      checkAdrImplementation({ root: directory, eventPath: undefined, today: "2026-12-22" }).errors,
    ).toEqual([expect.stringMatching(/^ADR_IMPL_TABLE_MISSING docs\/adr\/0901-new\.md/)]);
  });
});
