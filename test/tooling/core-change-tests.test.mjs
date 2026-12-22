import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  declaredRefactors,
  importGraph,
  isCoreSource,
  judgeCoreChanges,
  newlyFailing,
  sameCode,
  testOutcomes,
} from "../../scripts/check-core-change-tests.mjs";

const areas = [{ name: "模型调用", paths: ["packages/runtime-pi/"] }];

describe("isCoreSource", () => {
  it("takes product sources under a core area and leaves tests, fixtures and other areas out", () => {
    expect(isCoreSource("packages/runtime-pi/src/adapter.ts", areas)).toBe(true);
    expect(isCoreSource("packages/runtime-pi/test/adapter.compat.test.ts", areas)).toBe(false);
    expect(isCoreSource("packages/runtime-pi/test/helpers/fixture.ts", areas)).toBe(false);
    expect(isCoreSource("packages/runtime-pi/src/types.d.ts", areas)).toBe(false);
    expect(isCoreSource("packages/runtime-pi/package.json", areas)).toBe(false);
    expect(isCoreSource("packages/application/src/service.ts", areas)).toBe(false);
  });
});

describe("sameCode", () => {
  const before = "export function f(a: number): number {\n  return a + 1;\n}\n";

  it("treats a change in types, comments or layout as the same code", () => {
    expect(
      sameCode(
        before,
        "// note\nexport function f(a: number | bigint): number { return a + 1 }\n",
        "f.ts",
      ),
    ).toBe(true);
  });

  it("REVERSE: a changed value, operator or string is different code", () => {
    expect(sameCode(before, before.replace("+ 1", "+ 2"), "f.ts")).toBe(false);
    expect(sameCode(before, before.replace("+ 1", "- 1"), "f.ts")).toBe(false);
    expect(sameCode('const s = "a b";', 'const s = "ab";', "s.ts")).toBe(false);
  });
});

describe("declaredRefactors", () => {
  it("reads a path and reason from commit trailers, and ignores a trailer without a reason", () => {
    const declared = declaredRefactors([
      "refactor\n\nCore-refactor-only: packages/runtime-pi/src/a.ts 只把函数挪进新文件\n",
      "fix\n\nCore-refactor-only: packages/runtime-pi/src/b.ts\n",
    ]);
    expect([...declared.keys()]).toEqual(["packages/runtime-pi/src/a.ts"]);
  });
});

describe("newlyFailing", () => {
  it("counts a test that passed before and failed after, including a file that no longer loads", () => {
    const before = new Map([
      ["t/a.test.ts::one", "passed"],
      ["t/b.test.ts::two", "passed"],
      ["t/c.test.ts::three", "failed"],
    ]);
    const after = new Map([
      ["t/a.test.ts::one", "failed"],
      ["t/b.test.ts::*", "failed"],
      ["t/c.test.ts::three", "failed"],
    ]);
    expect(newlyFailing(before, after, ["t/a.test.ts", "t/b.test.ts", "t/c.test.ts"])).toEqual([
      "t/a.test.ts::one",
      "t/b.test.ts::two",
    ]);
  });

  it("REVERSE: a test that was already failing or still passes is not evidence", () => {
    const before = new Map([
      ["t/a.test.ts::one", "passed"],
      ["t/c.test.ts::three", "failed"],
    ]);
    expect(newlyFailing(before, new Map(before), ["t/a.test.ts", "t/c.test.ts"])).toEqual([]);
  });

  it("REVERSE: a test file that was not rerun is not evidence", () => {
    const before = new Map([["t/a.test.ts::one", "passed"]]);
    expect(newlyFailing(before, new Map(), ["t/b.test.ts"])).toEqual([]);
  });
});

describe("testOutcomes", () => {
  it("keys each assertion by its file and full name, and marks a file that failed to load", () => {
    const outcomes = testOutcomes(
      {
        testResults: [
          {
            name: "/repo/t/a.test.ts",
            status: "passed",
            assertionResults: [{ fullName: "a works", status: "passed" }],
          },
          { name: "/repo/t/b.test.ts", status: "failed", assertionResults: [] },
        ],
      },
      "/repo",
    );
    expect([...outcomes]).toEqual([
      ["t/a.test.ts::a works", "passed"],
      ["t/b.test.ts::*", "failed"],
    ]);
  });

  it("keeps a failure when a file run by two projects failed in one copy and was skipped in the other", () => {
    const copy = (status) => ({
      name: "/repo/t/a.test.ts",
      status: "failed",
      assertionResults: [{ fullName: "a works", status }],
    });

    expect([...testOutcomes({ testResults: [copy("failed"), copy("skipped")] }, "/repo")]).toEqual([
      ["t/a.test.ts::a works", "failed"],
    ]);
    expect([...testOutcomes({ testResults: [copy("skipped"), copy("passed")] }, "/repo")]).toEqual([
      ["t/a.test.ts::a works", "passed"],
    ]);
  });

  it("keeps a failure when the same file also ran in a second project that the bail left pending", () => {
    const outcomes = testOutcomes(
      {
        testResults: [
          {
            name: "/repo/t/a.test.ts",
            status: "passed",
            assertionResults: [{ fullName: "a works", status: "pending" }],
          },
          {
            name: "/repo/t/a.test.ts",
            status: "failed",
            assertionResults: [{ fullName: "a works", status: "failed" }],
          },
          {
            name: "/repo/t/a.test.ts",
            status: "passed",
            assertionResults: [{ fullName: "a works", status: "skipped" }],
          },
        ],
      },
      "/repo",
    );
    expect([...outcomes]).toEqual([["t/a.test.ts::a works", "failed"]]);
  });
});

describe("judgeCoreChanges", () => {
  const change = (file, before, after) => ({ file, before, after });
  const adapterBefore = "export const id = (p) => p.compaction?.id ?? null;\n";
  const adapterAfter = "export const id = (p) => lastSummary(p.history);\n";

  it("fails a core change that no changed test notices when it is undone (the compaction id case)", () => {
    const outcomes = new Map([["t/service.test.ts::swaps after compaction", "passed"]]);
    const result = judgeCoreChanges({
      changes: [change("packages/runtime-pi/src/adapter.ts", adapterBefore, adapterAfter)],
      tests: ["t/service.test.ts"],
      declared: new Map(),
      runTests: () => outcomes,
      swap: (_change, run) => run(),
    });
    expect(result.errors).toEqual([
      "CORE_CHANGE_UNTESTED packages/runtime-pi/src/adapter.ts reverted, yet every test this PR changed still passes",
    ]);
  });

  it("REVERSE: passes when undoing the change turns a changed test red", () => {
    let reverted = false;
    const result = judgeCoreChanges({
      changes: [change("packages/runtime-pi/src/adapter.ts", adapterBefore, adapterAfter)],
      tests: ["t/adapter.test.ts"],
      declared: new Map(),
      runTests: () =>
        new Map([["t/adapter.test.ts::marks compaction", reverted ? "failed" : "passed"]]),
      swap: (_change, run) => {
        reverted = true;
        try {
          return run();
        } finally {
          reverted = false;
        }
      },
    });
    expect(result.errors).toEqual([]);
    expect(result.notices).toEqual([
      "CORE_CHANGE_CAUGHT packages/runtime-pi/src/adapter.ts by t/adapter.test.ts::marks compaction",
    ]);
  });

  it("fails every behavior change when the PR changes no test, and runs nothing", () => {
    const result = judgeCoreChanges({
      changes: [change("packages/runtime-pi/src/adapter.ts", adapterBefore, adapterAfter)],
      tests: [],
      declared: new Map(),
      runTests: () => {
        throw new Error("should not run");
      },
      swap: () => {
        throw new Error("should not swap");
      },
    });
    expect(result.errors).toEqual([
      "CORE_CHANGE_UNTESTED packages/runtime-pi/src/adapter.ts tests=none",
    ]);
  });

  it("skips type-only changes and declared refactors without running tests", () => {
    const result = judgeCoreChanges({
      changes: [
        change(
          "packages/runtime-pi/src/types.ts",
          "export const a = 1;\n",
          "export const a: number = 1;\n",
        ),
        change("packages/runtime-pi/src/moved.ts", adapterBefore, adapterAfter),
      ],
      tests: [],
      declared: new Map([["packages/runtime-pi/src/moved.ts", "只挪位置"]]),
      runTests: () => {
        throw new Error("should not run");
      },
      swap: () => {
        throw new Error("should not swap");
      },
    });
    expect(result.errors).toEqual([]);
    expect(result.notices).toEqual([
      "CORE_CHANGE_SAME_CODE packages/runtime-pi/src/types.ts",
      "CORE_CHANGE_DECLARED_REFACTOR packages/runtime-pi/src/moved.ts 只挪位置",
    ]);
  });
});

describe("importGraph", () => {
  it("follows relative and workspace package imports to the source files a test reaches", () => {
    const root = mkdtempSync(path.join(os.tmpdir(), "core-change-graph-"));
    const put = (file, text) => {
      mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
      writeFileSync(path.join(root, file), text);
    };
    try {
      put("package.json", JSON.stringify({ workspaces: ["packages/*"] }));
      put(
        "packages/a/package.json",
        JSON.stringify({ name: "@x/a", exports: { ".": "./src/index.ts" } }),
      );
      put("packages/a/src/index.ts", 'export { f } from "./f.js";\n');
      put("packages/a/src/f.ts", "export const f = 1;\n");
      put("packages/a/src/unused.ts", "export const g = 2;\n");
      put("test/a.test.ts", 'import { f } from "@x/a";\nimport "vitest";\n');
      const reached = importGraph(root)("test/a.test.ts");
      expect([...reached]).toEqual([
        ["test/a.test.ts", 0],
        ["packages/a/src/index.ts", 1],
        ["packages/a/src/f.ts", 2],
      ]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("judgeCoreChanges narrowing", () => {
  it("reruns only the tests that reach the undone file, and all useful tests when none do", () => {
    const runs = [];
    const passed = new Map([
      ["t/a.test.ts::a", "passed"],
      ["t/b.test.ts::b", "passed"],
    ]);
    judgeCoreChanges({
      changes: [
        { file: "src/x.ts", before: "export const x = 1;", after: "export const x = 2;" },
        { file: "src/y.ts", before: "export const y = 1;", after: "export const y = 2;" },
      ],
      tests: ["t/a.test.ts", "t/b.test.ts"],
      declared: new Map(),
      reach: (test) => new Map([[test === "t/a.test.ts" ? "src/x.ts" : "src/z.ts", 1]]),
      runTests: (files, options) => {
        runs.push([files, options?.stopAtFirstFailure === true]);
        return passed;
      },
      swap: (_change, run) => run(),
    });
    expect(runs).toEqual([
      [["t/a.test.ts", "t/b.test.ts"], false],
      [["t/a.test.ts"], true],
      [["t/a.test.ts", "t/b.test.ts"], true],
    ]);
  });

  it("stops an undone run at its first failure and still reports the file as caught, and REVERSE: a run with no failure is untested", () => {
    const baseline = new Map([
      ["t/a.test.ts::a", "passed"],
      ["t/b.test.ts::b", "passed"],
    ]);
    const judge = (reverted) =>
      judgeCoreChanges({
        changes: [
          { file: "src/x.ts", before: "export const x = 1;", after: "export const x = 2;" },
        ],
        tests: ["t/a.test.ts", "t/b.test.ts"],
        declared: new Map(),
        runTests: (_files, options) => (options?.stopAtFirstFailure ? reverted : baseline),
        swap: (_change, run) => run(),
      });
    const stopped = judge(new Map([["t/a.test.ts::a", "failed"]]));
    expect(stopped.errors).toEqual([]);
    expect(stopped.notices.some((notice) => notice.startsWith("CORE_CHANGE_CAUGHT src/x.ts"))).toBe(
      true,
    );
    const green = judge(baseline);
    expect(green.errors).toEqual([
      "CORE_CHANGE_UNTESTED src/x.ts reverted, yet every test this PR changed still passes",
    ]);
  });

  const far = Array.from({ length: 20 }, (_, index) => `t/far-${index}.test.ts`);
  const reachOf = (test) =>
    new Map([
      ["src/x.ts", test === "t/near.test.ts" ? 1 : 3],
      ...Array.from({ length: test === "t/small.test.ts" ? 1 : 5 }, (_, n) => [`src/${n}.ts`, 2]),
    ]);
  const judgeMany = (red) => {
    const runs = [];
    const tests = [...far, "t/small.test.ts", "t/near.test.ts"];
    const outcomes = (failing) =>
      new Map(tests.map((test) => [`${test}::works`, failing(test) ? "failed" : "passed"]));
    const result = judgeCoreChanges({
      changes: [{ file: "src/x.ts", before: "export const x = 1;", after: "export const x = 2;" }],
      tests,
      declared: new Map(),
      reach: reachOf,
      runTests: (files, options) => {
        if (!options?.stopAtFirstFailure) return outcomes(() => false);
        runs.push(files);
        return outcomes((test) => files.includes(test) && test === red);
      },
      swap: (_change, run) => run(),
    });
    return { runs, tests, result };
  };

  it("asks the tests closest to the undone file first and stops once one turns red", () => {
    const { runs, result } = judgeMany("t/near.test.ts");
    expect(runs).toHaveLength(1);
    expect(runs[0].slice(0, 2)).toEqual(["t/near.test.ts", "t/small.test.ts"]);
    expect(result.errors).toEqual([]);
  });

  it("REVERSE: still reaches a far test that turns red, and calls the file untested only after every related test ran", () => {
    const last = judgeMany("t/far-19.test.ts");
    expect(last.runs.length).toBeGreaterThan(1);
    expect(last.result.errors).toEqual([]);
    const none = judgeMany(undefined);
    expect(none.runs.flat().sort()).toEqual([...none.tests].sort());
    expect(none.result.errors).toEqual([
      "CORE_CHANGE_UNTESTED src/x.ts reverted, yet every test this PR changed still passes",
    ]);
  });
});
