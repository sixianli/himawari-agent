import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  casesAt,
  changedLines,
  checkCoreChangeTests,
  declaredRefactors,
  importGraph,
  isCoreSource,
  judgeCoreChanges,
  likeliestFirst,
  likelihood,
  namePattern,
  newlyFailing,
  sameCode,
  sharedWords,
  shareWorkers,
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

describe("testOutcomes when vitest itself cannot start", () => {
  const asked = ["a.test.ts", "b.test.ts"];

  it("marks every file it was asked to run as unable to load", () => {
    const outcomes = testOutcomes({ testResults: [] }, "/repo", { asked, exitCode: 1 });
    expect([...outcomes]).toEqual([
      ["a.test.ts::*", "failed"],
      ["b.test.ts::*", "failed"],
    ]);
  });

  it("REVERSE: a run that simply found no test to run marks nothing", () => {
    expect([...testOutcomes({ testResults: [] }, "/repo", { asked, exitCode: 0 })]).toEqual([]);
  });
});

describe("judgeCoreChanges", () => {
  const change = (file, before, after) => ({ file, before, after });
  const adapterBefore = "export const id = (p) => p.compaction?.id ?? null;\n";
  const adapterAfter = "export const id = (p) => lastSummary(p.history);\n";

  it("fails a core change that no changed test notices when it is undone (the compaction id case)", async () => {
    const outcomes = new Map([["t/service.test.ts::swaps after compaction", "passed"]]);
    const result = await judgeCoreChanges({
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

  it("REVERSE: passes when undoing the change turns a changed test red", async () => {
    let reverted = false;
    const result = await judgeCoreChanges({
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

  it("fails every behavior change when the PR changes no test, and runs nothing", async () => {
    const result = await judgeCoreChanges({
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

  it("skips type-only changes and declared refactors without running tests", async () => {
    const result = await judgeCoreChanges({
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
  it("reruns only the tests that reach the undone file, and all useful tests when none do", async () => {
    const runs = [];
    const passed = new Map([
      ["t/a.test.ts::a", "passed"],
      ["t/b.test.ts::b", "passed"],
    ]);
    await judgeCoreChanges({
      changes: [
        { file: "src/x.ts", before: "export const x = 1;", after: "export const x = 2;" },
        { file: "src/y.ts", before: "export const y = 1;", after: "export const y = 2;" },
      ],
      tests: ["t/a.test.ts", "t/b.test.ts"],
      declared: new Map(),
      reaches: (test, file) => test === "t/a.test.ts" && file === "src/x.ts",
      runTests: (files, options) => {
        runs.push([files, options?.stopAtFirstFailure === true]);
        return passed;
      },
      swap: (_change, run) => run(),
    });
    expect(runs).toEqual([
      [["t/a.test.ts"], true],
      [["t/a.test.ts"], false],
      [["t/a.test.ts", "t/b.test.ts"], true],
      [["t/b.test.ts"], false],
    ]);
  });

  it("stops an undone run at its first failure and still reports the file as caught, and REVERSE: a run with no failure is untested", async () => {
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
    const stopped = await judge(new Map([["t/a.test.ts::a", "failed"]]));
    expect(stopped.errors).toEqual([]);
    expect(stopped.notices.some((notice) => notice.startsWith("CORE_CHANGE_CAUGHT src/x.ts"))).toBe(
      true,
    );
    const green = await judge(baseline);
    expect(green.errors).toEqual([
      "CORE_CHANGE_UNTESTED src/x.ts reverted, yet every test this PR changed still passes",
    ]);
  });

  it("runs again without stopping early when both copies of a red test were cut off unfinished, and REVERSE: a skipped test is no reason to (the PR 1935 case)", async () => {
    const runs = [];
    const judge = (stoppedEarly, undone) => {
      let undoing = false;
      runs.length = 0;
      return judgeCoreChanges({
        changes: [
          { file: "src/x.ts", before: "export const x = 1;", after: "export const x = 2;" },
        ],
        tests: ["t/a.test.ts"],
        declared: new Map(),
        runTests: (_files, { stopAtFirstFailure = false } = {}) => {
          runs.push([undoing, stopAtFirstFailure]);
          if (!undoing) return new Map([["t/a.test.ts::a", "passed"]]);
          return new Map([["t/a.test.ts::a", stopAtFirstFailure ? stoppedEarly : undone]]);
        },
        swap: async (_change, run) => {
          undoing = true;
          const outcomes = await run();
          undoing = false;
          return outcomes;
        },
      });
    };
    const caught = await judge("pending", "failed");
    expect(caught.errors).toEqual([]);
    expect(caught.notices).toEqual(["CORE_CHANGE_CAUGHT src/x.ts by t/a.test.ts::a"]);
    expect(runs.slice(0, 2)).toEqual([
      [true, true],
      [true, false],
    ]);
    expect((await judge("pending", "passed")).errors).toEqual([
      "CORE_CHANGE_UNTESTED src/x.ts reverted, yet every test this PR changed still passes",
    ]);
    await judge("skipped", "failed");
    expect(runs).not.toContainEqual([true, false]);
  });
});

describe("judgeCoreChanges order", () => {
  const quick = "packages/a/test/a.unit.test.ts";
  const small = "test/integration/small.test.ts";
  const large = "test/integration/large.test.ts";
  const sizes = new Map([
    [small, 10],
    [large, 900],
  ]);
  const judge = async ({ before, after, tests = [large, quick, small] }) => {
    const runs = [];
    let undone = false;
    const result = await judgeCoreChanges({
      changes: [{ file: "src/x.ts", before: "export const x = 1;", after: "export const x = 2;" }],
      tests,
      declared: new Map(),
      groups: (files) => likeliestFirst(files, (file) => [sizes.get(file) ?? 0]),
      runTests: (files, { stopAtFirstFailure = false, only } = {}) => {
        runs.push([
          undone ? "undone" : "before",
          files,
          only ?? (stopAtFirstFailure ? "stop" : ""),
        ]);
        const outcomes = undone ? after : before;
        return new Map(
          [...outcomes].filter(([key]) => {
            const [file, name] = key.split("::");
            return files.includes(file) && (!only || only.includes(name));
          }),
        );
      },
      swap: (_change, run) => {
        undone = true;
        try {
          return run();
        } finally {
          undone = false;
        }
      },
    });
    return { ...result, runs };
  };
  const allPass = new Map([
    [`${quick}::q`, "passed"],
    [`${small}::s`, "passed"],
    [`${large}::l`, "passed"],
  ]);

  it("never starts the slow files once a quick test catches the undone change (the 54 minute PR 1515 case)", async () => {
    const { errors, notices, runs } = await judge({
      before: allPass,
      after: new Map([...allPass, [`${quick}::q`, "failed"]]),
    });
    expect(errors).toEqual([]);
    expect(notices).toEqual([`CORE_CHANGE_CAUGHT src/x.ts by ${quick}::q`]);
    expect(runs).toEqual([
      ["undone", [quick], "stop"],
      ["before", [quick], ["q"]],
    ]);
  });

  it("goes on to the integration files from the smallest up when the quick tests stay green", async () => {
    const { errors, runs } = await judge({
      before: allPass,
      after: new Map([...allPass, [`${small}::s`, "failed"]]),
    });
    expect(errors).toEqual([]);
    expect(runs.map(([when, files]) => [when, files])).toEqual([
      ["undone", [quick]],
      ["undone", [small]],
      ["before", [small]],
    ]);
  });

  it("REVERSE: a test that was already failing is no evidence, and the slower files still decide", async () => {
    const before = new Map([...allPass, [`${quick}::broken`, "failed"]]);
    const untested = await judge({ before, after: before });
    expect(untested.errors).toEqual([
      "CORE_CHANGE_UNTESTED src/x.ts reverted, yet every test this PR changed still passes",
    ]);
    const caught = await judge({ before, after: new Map([...before, [`${large}::l`, "failed"]]) });
    expect(caught.errors).toEqual([]);
    expect(caught.notices).toEqual([`CORE_CHANGE_CAUGHT src/x.ts by ${large}::l`]);
  });

  it("counts a file that no longer loads only when one of its tests passed before", async () => {
    const after = new Map([[`${quick}::*`, "failed"]]);
    expect((await judge({ before: allPass, after, tests: [quick] })).notices).toEqual([
      `CORE_CHANGE_CAUGHT src/x.ts by ${quick}::q`,
    ]);
    expect((await judge({ before: after, after, tests: [quick] })).errors).toEqual([
      `CORE_CHANGE_TESTS_NONE_PASS tests=${quick}`,
    ]);
  });

  it("runs one quick file, then two, then four, and gives an integration file its own run where its rank puts it", () => {
    const rank = new Map(
      ["a.test.ts", "b.test.ts", small, "c.test.ts", "d.test.ts", "e.test.ts", large].map(
        (file, position) => [file, position],
      ),
    );
    expect(likeliestFirst([...rank.keys()].reverse(), (file) => [rank.get(file)])).toEqual([
      ["a.test.ts"],
      ["b.test.ts"],
      [small],
      ["c.test.ts", "d.test.ts"],
      ["e.test.ts"],
      [large],
    ]);
    expect(likeliestFirst([], () => [0])).toEqual([]);
  });

  it("weighs a word by how few of the tests carry it, and takes plurals as the same word", () => {
    const tests = [
      "a/test/developer-metrics.unit.test.ts",
      "a/test/developer-pages.unit.test.ts",
      "a/test/run-observation.unit.test.ts",
      "a/test/voice.unit.test.ts",
    ];
    expect([...sharedWords(tests, "a/src/developer-metric-operations.ts").values()]).toEqual([
      1.5, 0.5, 0, 0,
    ]);
  });

  describe("likelihood", () => {
    const changed = "packages/store/src/reminder-queue.ts";
    const named = "test/integration/reminder-queue.test.ts";
    const near = "packages/store/test/adapters.unit.test.ts";
    const far = "apps/service/test/pages.unit.test.ts";
    const integration = "test/integration/chat.test.ts";
    const order = (caughtBefore = new Map()) => {
      const files = [integration, far, near, named];
      const distances = new Map([
        [named, 5],
        [near, 1],
        [far, 4],
        [integration, 6],
      ]);
      const rank = likelihood(files, changed, {
        caughtBefore,
        distanceOf: (file) => distances.get(file),
        sizeOf: () => 1,
      });
      return likeliestFirst(files, rank).flat();
    };

    it("starts with the test named after the changed file, even a slow one, then the nearest quick ones", () => {
      expect(order()).toEqual([named, near, far, integration]);
    });

    it("moves a test that already caught another file of this PR ahead of the ones that caught nothing", () => {
      expect(order(new Map([[integration, 2]]))).toEqual([named, integration, near, far]);
    });
  });

  it("escapes a test name so that only that test is run again", () => {
    const pattern = new RegExp(namePattern(["adds (1+1) [fast]?", "a|b"]), "u");
    expect(pattern.test("adds (1+1) [fast]?")).toBe(true);
    expect(pattern.test("a|b")).toBe(true);
    expect(pattern.test("a")).toBe(false);
    expect(pattern.test("adds (1+1) [fast]? twice")).toBe(false);
  });
});

describe("casesAt", () => {
  const text = `import { describe, expect, it } from "vitest";
const helper = () => 1;
describe("store (v2)", () => {
  it("keeps a row", () => {
    expect(helper()).toBe(1);
  });
  it.each([1, 2])("reads row %s of $name", (row) => {
    expect(row).toBeGreaterThan(0);
  });
  it(\`drops \${helper()} rows\`, () => {
    expect(helper()).toBe(1);
  });
});
it("stands alone", { timeout: 5 }, () => {});
`;
  const at = (...lines) => casesAt(text, "store.test.ts", lines);

  it("names the cases that hold a changed line, with whatever the title fills in left open", () => {
    expect(at([5, 5])).toEqual(["store \\(v2\\) keeps a row"]);
    expect(at([8, 11], [14, 14])).toEqual([
      "store \\(v2\\) reads row .* of .*",
      "store \\(v2\\) drops .* rows",
      "stands alone",
    ]);
  });

  it("REVERSE: a changed line outside every case names none, so whole files decide", () => {
    expect(at([1, 3], [13, 13])).toEqual([]);
  });

  it("reads the changed lines from a diff, and takes a deletion as a change of the lines around it", () => {
    const diff = `diff --git a/a.test.ts b/a.test.ts
--- a/a.test.ts
+++ b/a.test.ts
@@ -3 +3,2 @@ describe
-  old
+  new
+  more
@@ -9,2 +10,0 @@
-  gone
-  gone
@@ -20 +19 @@
-  a
+  b
`;
    expect(changedLines(diff)).toEqual([
      [3, 4],
      [10, 11],
      [19, 19],
    ]);
  });
});

describe("judgeCoreChanges side by side", () => {
  const files = ["src/x.ts", "src/y.ts", "src/z.ts"];
  const changes = files.map((file) => ({
    file,
    before: "export const v = 1;",
    after: "export const v = 2;",
  }));

  it("undoes one change per copy at a time, shares the untouched run between copies, and reports in the PR's order", async () => {
    const undone = new Map();
    const baselineRuns = [];
    let most = 0;
    const result = await judgeCoreChanges({
      changes,
      tests: ["t/a.test.ts"],
      declared: new Map(),
      lanes: ["one", "two"],
      runTests: async (_tests, { lane, stopAtFirstFailure }) => {
        if (!stopAtFirstFailure) baselineRuns.push(lane);
        const file = undone.get(lane);
        await new Promise((resolve) => setTimeout(resolve, file === "src/x.ts" ? 60 : 5));
        return new Map([
          stopAtFirstFailure ? ["t/a.test.ts::*", "failed"] : ["t/a.test.ts::a", "passed"],
        ]);
      },
      swap: async (change, run, lane) => {
        expect(undone.has(lane)).toBe(false);
        undone.set(lane, change.file);
        most = Math.max(most, undone.size);
        try {
          return await run();
        } finally {
          undone.delete(lane);
        }
      },
    });
    expect(most).toBe(2);
    expect(baselineRuns).toHaveLength(1);
    expect(result.errors).toEqual([]);
    expect(result.notices).toEqual(
      files.map((file) => `CORE_CHANGE_CAUGHT ${file} by t/a.test.ts::a`),
    );
  });

  it("REVERSE: still reports every change that no test notices, in the PR's order", async () => {
    const result = await judgeCoreChanges({
      changes,
      tests: ["t/a.test.ts"],
      declared: new Map(),
      lanes: ["one", "two", "three"],
      runTests: async () => new Map([["t/a.test.ts::a", "passed"]]),
      swap: (_change, run) => run(),
    });
    expect(result.errors).toEqual(
      files.map(
        (file) =>
          `CORE_CHANGE_UNTESTED ${file} reverted, yet every test this PR changed still passes`,
      ),
    );
  });

  it.each([
    [1, 3, { lanes: 1, workersPerLane: 3 }],
    [2, 3, { lanes: 2, workersPerLane: 1 }],
    [17, 3, { lanes: 3, workersPerLane: 1 }],
    [17, 1, { lanes: 1, workersPerLane: 1 }],
    [0, 3, { lanes: 0, workersPerLane: 3 }],
  ])(
    "%i changes and %i test processes never take more processes than allowed",
    (count, workers, expected) => {
      expect(shareWorkers(count, workers)).toEqual(expected);
    },
  );
});

describe("checkCoreChangeTests on a real repository", () => {
  const repositoryRoot = path.resolve(import.meta.dirname, "../..");
  const scenario = async (
    quickTest,
    { existing = {}, later = {}, edited = {}, programs = {} } = {},
  ) => {
    const root = mkdtempSync(path.join(os.tmpdir(), "core-change-real-"));
    const put = (file, text) => {
      mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
      writeFileSync(path.join(root, file), text);
    };
    const git = (...args) =>
      execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args], {
        cwd: root,
        encoding: "utf8",
      });
    try {
      symlinkSync(path.join(repositoryRoot, "node_modules"), path.join(root, "node_modules"));
      put(".gitignore", "node_modules\nslow-ran\nseen\n");
      put("package.json", JSON.stringify({ type: "module", workspaces: ["packages/*"] }));
      put("vitest.workspace.ts", "export default { test: { include: ['**/*.test.ts'] } };\n");
      put("ci/core-areas.json", JSON.stringify({ areas: [{ name: "a", paths: ["packages/a/"] }] }));
      put("packages/a/src/x.ts", "export const x = 1;\n");
      for (const [file, text] of Object.entries(existing)) put(file, text(root));
      git("init", "-q");
      git("add", "-A");
      git("commit", "-q", "-m", "before");
      const base = git("rev-parse", "HEAD").trim();
      put("packages/a/src/x.ts", "export const x = 2;\n");
      const seen = path.join(root, "seen");
      put("packages/a/test/x.unit.test.ts", quickTest(root, seen));
      for (const [file, text] of Object.entries(later)) put(file, text(root));
      for (const [file, text] of Object.entries(programs)) {
        put(file, text);
        chmodSync(path.join(root, file), 0o755);
      }
      put(
        "test/integration/slow.test.ts",
        `import { writeFileSync } from "node:fs";
import { expect, it } from "vitest";
import { x } from "../../packages/a/src/x.js";
it("slow", () => {
  writeFileSync(${JSON.stringify(path.join(root, "slow-ran"))}, "");
  expect(x).toBeGreaterThan(0);
});
`,
      );
      git("add", "-A");
      git("commit", "-q", "-m", "after");
      for (const [file, text] of Object.entries(edited)) put(file, text);
      const result = await checkCoreChangeTests({ root, base });
      return {
        ...result,
        slowRan: existsSync(path.join(root, "slow-ran")),
        clean: git("status", "--porcelain") === "",
        copiesLeft: git("worktree", "list").trim().split("\n").length - 1,
        seen: existsSync(seen) ? readFileSync(seen, "utf8").trim().split("\n") : [],
      };
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  };
  const quickTest = (expected) => () =>
    `import { describe, expect, it } from "vitest";
import { x } from "../src/x.js";
describe("x (v2)", () => {
  it("is what callers expect", () => expect(x).${expected});
});
`;

  it("undoes the change, sees the quick test go red, and leaves the slow file alone", async () => {
    const { errors, notices, slowRan, clean, copiesLeft } = await scenario(quickTest("toBe(2)"));
    expect(errors).toEqual([]);
    expect(notices).toContain(
      "CORE_CHANGE_CAUGHT packages/a/src/x.ts by packages/a/test/x.unit.test.ts::x (v2) is what callers expect",
    );
    expect(slowRan).toBe(false);
    expect(clean).toBe(true);
    expect(copiesLeft).toBe(0);
  });

  it("REVERSE: reports the change as untested after every file stayed green, slow one included", async () => {
    const { errors, slowRan, clean } = await scenario(quickTest("toBeGreaterThan(0)"));
    expect(errors).toEqual([
      "CORE_CHANGE_UNTESTED packages/a/src/x.ts reverted, yet every test this PR changed still passes",
    ]);
    expect(slowRan).toBe(true);
    expect(clean).toBe(true);
  });

  it("stops at the first test file when undoing the change keeps vitest from starting (the PR 1470 case)", async () => {
    const { errors, notices, slowRan } = await scenario(quickTest("toBeGreaterThan(0)"), {
      programs: {
        "vitest.workspace.ts":
          "export default { test: { globalSetup: ['./setup.ts'], include: ['**/*.test.ts'] } };\n",
        "setup.ts":
          "import { x } from './packages/a/src/x.ts';\nexport default () => { if (x !== 2) throw new Error('old code'); };\n",
      },
    });
    expect(errors).toEqual([]);
    expect(notices).toContain(
      "CORE_CHANGE_CAUGHT packages/a/src/x.ts by packages/a/test/x.unit.test.ts::x (v2) is what callers expect",
    );
    expect(slowRan).toBe(false);
  });

  const bigTest =
    ({ old, added = "" }) =>
    (root) =>
      `import { writeFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { x } from "../../packages/a/src/x.js";
describe("big", () => {
  it("was here before", () => {
    writeFileSync(${JSON.stringify(path.join(root, "seen"))}, "old case ran");
    expect(x).${old};
  });
${added}});
`;
  const bigFile = "test/integration/big.test.ts";
  const addedCase = (expected) => `  it("is new", () => expect(x).${expected});\n`;

  it("runs only the cases this PR added to a big test file when they already notice the undone change (the PR 1551 case)", async () => {
    const old = "toBeGreaterThan(0)";
    const { errors, notices, seen, slowRan } = await scenario(quickTest("toBeGreaterThan(0)"), {
      existing: { [bigFile]: bigTest({ old }) },
      later: { [bigFile]: bigTest({ old, added: addedCase("toBe(2)") }) },
    });
    expect(errors).toEqual([]);
    expect(notices).toContain(
      "CORE_CHANGE_CAUGHT packages/a/src/x.ts by test/integration/big.test.ts::big is new",
    );
    expect(seen).toEqual([]);
    expect(slowRan).toBe(false);
  });

  it("runs the test files this PR added before a whole older file, however likely that older file looks", async () => {
    const old = "toBeGreaterThan(0)";
    const likely = "test/integration/x.test.ts";
    const { errors, notices, seen } = await scenario(quickTest("toBeGreaterThan(0)"), {
      existing: { [likely]: bigTest({ old }) },
      later: {
        [likely]: bigTest({ old, added: addedCase("toBeGreaterThan(0)") }),
        "packages/b/test/other.unit.test.ts": () =>
          `import { expect, it } from "vitest";
import { x } from "../../a/src/x.js";
it("notices", () => expect(x).toBe(2));
`,
      },
    });
    expect(errors).toEqual([]);
    expect(notices).toContain(
      "CORE_CHANGE_CAUGHT packages/a/src/x.ts by packages/b/test/other.unit.test.ts::notices",
    );
    expect(seen).toEqual([]);
  });

  it("runs a whole quick file before any case in a slow file, however likely the slow one looks (the 12 minute PR 1950 case)", async () => {
    const old = "toBeGreaterThan(0)";
    const likely = "test/integration/x.test.ts";
    const { errors, notices, seen, slowRan } = await scenario(quickTest("toBe(2)"), {
      existing: { [likely]: bigTest({ old }) },
      later: { [likely]: bigTest({ old: "toBeLessThan(9)", added: "" }) },
    });
    expect(errors).toEqual([]);
    expect(notices).toContain(
      "CORE_CHANGE_CAUGHT packages/a/src/x.ts by packages/a/test/x.unit.test.ts::x (v2) is what callers expect",
    );
    expect(seen).toEqual([]);
    expect(slowRan).toBe(false);
  });

  it("REVERSE: goes on to whole files when the added cases do not notice, so an older case in the same file still counts", async () => {
    const old = "not.toBe(1)";
    const { errors, notices, seen } = await scenario(quickTest("toBeGreaterThan(0)"), {
      existing: { [bigFile]: bigTest({ old }) },
      later: { [bigFile]: bigTest({ old, added: addedCase("toBeGreaterThan(0)") }) },
    });
    expect(errors).toEqual([]);
    expect(notices).toContain(
      "CORE_CHANGE_CAUGHT packages/a/src/x.ts by test/integration/big.test.ts::big was here before",
    );
    expect(seen).toEqual(["old case ran"]);
  });

  const judgeWithSlowFile = async (quickNotices) => {
    const quick = "packages/a/test/x.unit.test.ts";
    const events = [];
    let undone = false;
    await judgeCoreChanges({
      changes: [{ file: "packages/a/src/x.ts", before: "a(1);", after: "a(2);" }],
      tests: [quick, bigFile],
      declared: new Map(),
      groups: (files) => files.map((file) => [file]),
      runTests: async (files) => {
        events.push(...files);
        return new Map(
          files.map((file) => [
            `${file}::x`,
            undone && quickNotices && file === quick ? "failed" : "passed",
          ]),
        );
      },
      swap: async (_change, runChanged) => {
        undone = true;
        try {
          return await runChanged();
        } finally {
          undone = false;
        }
      },
      tell: (line) => events.push(line),
    });
    return events;
  };
  const notCaughtYet =
    "CORE_CHANGE_NOT_CAUGHT_YET packages/a/src/x.ts no quick test notices it is undone, trying the slow ones";

  it("names the file nobody noticed before the slow files start, so a run cut off by the time limit still says which one (the PR 2071 case)", async () => {
    const events = await judgeWithSlowFile(false);
    expect(events).toContain(notCaughtYet);
    expect(events.indexOf(notCaughtYet)).toBeLessThan(events.indexOf(bigFile));
  });

  it("REVERSE: says nothing about a file a quick test already noticed", async () => {
    const events = await judgeWithSlowFile(true);
    expect(events).not.toContain(notCaughtYet);
    expect(events).not.toContain(bigFile);
  });

  it("REVERSE: still reports the change as untested when neither the added cases nor the rest notice", async () => {
    const old = "toBeGreaterThan(0)";
    const { errors } = await scenario(quickTest("toBeGreaterThan(0)"), {
      existing: { [bigFile]: bigTest({ old }) },
      later: { [bigFile]: bigTest({ old, added: addedCase("toBeGreaterThan(0)") }) },
    });
    expect(errors).toEqual([
      "CORE_CHANGE_UNTESTED packages/a/src/x.ts reverted, yet every test this PR changed still passes",
    ]);
  });

  it("undoes the change in a copy, so checks running at the same time never read the old code", async () => {
    const { errors, seen } = await scenario(
      (root, log) => `import { appendFileSync, readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { x } from "../src/x.js";
it("reads", () => {
  const original = readFileSync(${JSON.stringify(path.join(root, "packages/a/src/x.ts"))}, "utf8");
  appendFileSync(${JSON.stringify(log)}, \`copy=\${x} original=\${original}\`);
  expect(x).toBe(2);
});
`,
    );
    expect(errors).toEqual([]);
    expect(seen).toEqual([
      "copy=1 original=export const x = 2;",
      "copy=2 original=export const x = 2;",
    ]);
  });

  it("translates a source file again only when its text changed, however many times it runs tests (the 11 minute PR 1470 case)", async () => {
    const { errors, seen } = await scenario(
      (root, seen) => {
        writeFileSync(
          path.join(root, "vitest.workspace.ts"),
          `import { appendFileSync } from "node:fs";
export default {
  plugins: [{
    name: "count-translations",
    enforce: "pre",
    transform(code, id) {
      if (id.includes("/src/")) appendFileSync(${JSON.stringify(seen)}, id.split("/").at(-1) + " " + code.trim() + "\\n");
    },
  }],
  test: { include: ["**/*.test.ts"] },
};
`,
        );
        return quickTest("toBeGreaterThan(0)")();
      },
      {
        existing: { "packages/a/src/same.ts": () => "export const same = 0;\n" },
        later: {
          "packages/a/test/y.unit.test.ts": () => `import { expect, it } from "vitest";
import { same } from "../src/same.js";
import { x } from "../src/x.js";
it("adds up", () => expect(x + same).toBe(2));
`,
          "packages/a/test/z.unit.test.ts": () => `import { expect, it } from "vitest";
import { same } from "../src/same.js";
import { x } from "../src/x.js";
it("is not negative", () => expect(x + same).toBeGreaterThan(0));
`,
        },
      },
    );
    expect(errors).toEqual([]);
    expect(seen.sort()).toEqual([
      "same.ts export const same = 0;",
      "x.ts export const x = 1;",
      "x.ts export const x = 2;",
    ]);
  });

  it("puts a new program back as runnable as it was, so the tests that run it pass again", async () => {
    const { errors, notices } = await scenario(
      () => `import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { x } from "../src/x.js";
it("runs the program", () => {
  const program = fileURLToPath(new URL("../src/run.mjs", import.meta.url));
  expect(execFileSync(program, { encoding: "utf8" })).toBe("ran");
});
it("reads x", () => expect(x).toBe(2));
`,
      {
        programs: {
          "packages/a/src/run.mjs": '#!/usr/bin/env node\nprocess.stdout.write("ran");\n',
        },
      },
    );
    expect(errors).toEqual([]);
    expect(notices.filter((notice) => notice.startsWith("CORE_CHANGE_CAUGHT"))).toHaveLength(2);
  });

  it("judges the files as they are now, edits that are not committed yet included", async () => {
    const { errors, notices } = await scenario(quickTest("toBe(3)"), {
      edited: { "packages/a/src/x.ts": "export const x = 3;\n" },
    });
    expect(errors).toEqual([]);
    expect(notices.at(-1)).toContain("CORE_CHANGE_CAUGHT packages/a/src/x.ts");
  });
});
