import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  checkArguments,
  checkConcurrency,
  FAILED_OUTPUT_BUDGET,
  GATHERED_TESTS,
  gatherTests,
  prefixedLines,
  RUNS_AFTER_THE_REST,
  runAllChecks,
  runStep,
  STEP_TAIL_BYTES,
  slowestSteps,
  stepEnvironment,
  stepNames,
} from "../../scripts/run-all-checks.mjs";

const numbered = (count) => Array.from({ length: count }, (_, index) => `line ${index + 1}`);

const manifest = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8"));

describe("npm run check", () => {
  it("runs every step even after one fails and reports each failure", async () => {
    const ran = [];
    const lines = [];
    const status = await runAllChecks(
      ["format:check", "lint", "check:boundaries"],
      (name) => {
        ran.push(name);
        return name === "format:check" ? 1 : 0;
      },
      (line) => lines.push(line),
    );
    expect(ran).toEqual(["format:check", "lint", "check:boundaries"]);
    expect(status).toBe(1);
    expect(lines).toEqual([
      "CHECK_FAILED format:check exit=1",
      "CHECK_SUMMARY 1 of 3 steps failed",
    ]);
  });

  it("reports a later failure that an earlier failure used to hide", async () => {
    const lines = [];
    const status = await runAllChecks(
      ["format:check", "check:boundaries"],
      () => 1,
      (line) => lines.push(line),
    );
    expect(status).toBe(1);
    expect(lines).toContain("CHECK_FAILED check:boundaries exit=1");
  });

  it("repeats the end of a failed step's output after the summary so a truncated log still shows why", async () => {
    const lines = [];
    const output = numbered(150).join("\n");
    const status = await runAllChecks(
      ["check:delivery-deploy", "lint"],
      (name) =>
        name === "lint" ? { status: 0, output: "fine" } : { status: 1, output: `${output}\n` },
      (line) => lines.push(line),
    );
    expect(status).toBe(1);
    const start = lines.indexOf(
      `CHECK_FAILED_OUTPUT check:delivery-deploy last ${FAILED_OUTPUT_BUDGET - 1} lines`,
    );
    expect(start).toBeGreaterThan(lines.indexOf("CHECK_SUMMARY 1 of 2 steps failed"));
    expect(lines.slice(start + 1)).toEqual(numbered(150).slice(-(FAILED_OUTPUT_BUDGET - 1)));
    expect(lines.join("\n")).not.toContain("fine");
  });

  it("splits the repeated lines between failed steps so every failure fits in the log's last lines", async () => {
    const lines = [];
    await runAllChecks(
      ["a", "b", "c", "d"],
      (name) => ({
        status: 1,
        output: numbered(100)
          .map((line) => `${name} ${line}`)
          .join("\n"),
      }),
      (line) => lines.push(line),
    );
    const repeated = lines.slice(lines.indexOf("CHECK_SUMMARY 4 of 4 steps failed") + 1);
    expect(repeated.length).toBeLessThanOrEqual(FAILED_OUTPUT_BUDGET);
    for (const name of ["a", "b", "c", "d"]) {
      expect(repeated).toContain(`CHECK_FAILED_OUTPUT ${name} last 24 lines`);
      expect(repeated).toContain(`${name} line 100`);
      expect(repeated).not.toContain(`${name} line 76`);
    }
  });

  it.each([25, 49, 60])(
    "keeps the repeated block, titles included, within the budget when %i steps fail",
    async (count) => {
      const lines = [];
      const names = Array.from({ length: count }, (_, index) => `step-${index}`);
      await runAllChecks(
        names,
        (name) => ({
          status: 1,
          output: numbered(10)
            .map((line) => `${name} ${line}`)
            .join("\n"),
        }),
        (line) => lines.push(line),
      );
      const repeated = lines.slice(
        lines.indexOf(`CHECK_SUMMARY ${count} of ${count} steps failed`) + 1,
      );
      expect(repeated.length).toBeLessThanOrEqual(FAILED_OUTPUT_BUDGET);
      if (count <= FAILED_OUTPUT_BUDGET / 2) expect(repeated).toContain(`step-0 line 10`);
      else expect(repeated).toEqual([]);
    },
  );

  it("runs as many steps at once as the machine can hold, and reports failures in the listed order", async () => {
    const lines = [];
    const finish = new Map();
    let running = 0;
    let most = 0;
    const pending = runAllChecks(
      ["slow", "quick", "last"],
      (name) => {
        most = Math.max(most, ++running);
        return new Promise((resolve) =>
          finish.set(name, () => {
            running -= 1;
            resolve({ status: 1, output: "" });
          }),
        );
      },
      (line) => lines.push(line),
      { concurrency: 2 },
    );
    expect([...finish.keys()]).toEqual(["slow", "quick"]);
    finish.get("quick")();
    await vi.waitFor(() => expect([...finish.keys()]).toEqual(["slow", "quick", "last"]));
    finish.get("last")();
    finish.get("slow")();
    expect(await pending).toBe(1);
    expect(most).toBe(2);
    expect(lines.slice(0, 3)).toEqual([
      "CHECK_FAILED slow exit=1",
      "CHECK_FAILED quick exit=1",
      "CHECK_FAILED last exit=1",
    ]);
  });

  it("starts the step that undoes changes only after every other step ended, and gives it the machine alone", async () => {
    const events = [];
    let running = 0;
    const names = ["lint", "check:core-change-tests", "typecheck", "check:security-review"];
    const lines = [];
    const status = await runAllChecks(
      names,
      async (name, { alone }) => {
        running += 1;
        events.push([name, alone, running]);
        await new Promise((resolve) => setTimeout(resolve, 5));
        running -= 1;
        return { status: 1, output: "" };
      },
      (line) => lines.push(line),
      { concurrency: 3, afterTheRest: RUNS_AFTER_THE_REST },
    );
    expect(status).toBe(1);
    expect(events.at(-1)).toEqual(["check:core-change-tests", true, 1]);
    expect(events.slice(0, -1).every(([, alone]) => !alone)).toBe(true);
    expect(lines.slice(0, 4)).toEqual(names.map((name) => `CHECK_FAILED ${name} exit=1`));
    expect([...RUNS_AFTER_THE_REST]).toEqual(["check:core-change-tests", GATHERED_TESTS]);
    expect(stepNames(manifest.scripts["check:steps"])).toContain("check:core-change-tests");
  });

  it.each([
    ["GitHub's free Linux machine", 4, 16, 1],
    ["an 8 GB Mac", 8, 8, 2],
    ["a small container", 4, 2, 1],
    ["a machine with one core", 1, 16, 1],
  ])(
    "steps running side by side share the cores of %s instead of each taking all of them",
    async (_name, cpus, gib, expected) => {
      const memoryBytes = gib * 1024 ** 3;
      const concurrency = checkConcurrency({ cpus, memoryBytes });
      const env = stepEnvironment(concurrency, { cpus, memoryBytes, environment: { KEPT: "yes" } });
      expect(env).toEqual({ KEPT: "yes", VITEST_MAX_WORKERS: String(expected) });
      expect(concurrency * Number(env.VITEST_MAX_WORKERS)).toBeLessThanOrEqual(cpus);
      const seen = await runStep(
        process.execPath,
        ["-e", "process.stdout.write(process.env.VITEST_MAX_WORKERS)"],
        { env, write: () => {} },
      );
      expect(seen).toEqual({ status: 0, output: String(expected) });
    },
  );

  it("names the steps that took longest, slowest first", () => {
    const seconds = new Map([
      ["lint", 12.4],
      ["check:rule-registry", 98.6],
      ["typecheck", 40],
    ]);
    expect(slowestSteps(seconds, 2)).toBe("check:rule-registry=99s typecheck=40s");
  });

  it.each([
    ["GitHub's free Linux machine", 4, 16, 4],
    ["an 8 GB Mac", 8, 8, 2],
    ["a small container", 4, 2, 1],
  ])("starts no more steps at once than fit in memory on %s", (_name, cpus, gib, expected) => {
    expect(checkConcurrency({ cpus, memoryBytes: gib * 1024 ** 3 })).toBe(expected);
  });

  it("names the step on every line, because steps that run together share one log", () => {
    const written = [];
    const lines = prefixedLines("lint", (text) => written.push(text));
    lines.write("Checked 3 fi");
    expect(written).toEqual([]);
    lines.write("les\n\nFound no");
    lines.write("thing");
    expect(written.join("")).toBe("[lint] Checked 3 files\n[lint] \n");
    lines.end();
    lines.end();
    expect(written.join("")).toBe("[lint] Checked 3 files\n[lint] \n[lint] Found nothing\n");
  });

  it("prints no repeated block for a failed step that wrote nothing", async () => {
    const lines = [];
    await runAllChecks(
      ["a"],
      () => ({ status: 2, output: "\n" }),
      (line) => lines.push(line),
    );
    expect(lines).toEqual(["CHECK_FAILED a exit=2", "CHECK_SUMMARY 1 of 1 steps failed"]);
  });

  it("writes a real step's output before the step ends and keeps stdout and stderr", async () => {
    const written = [];
    let finished = false;
    const pending = runStep(
      process.execPath,
      [
        "-e",
        "console.log('out first'); setTimeout(() => { console.error('err last'); process.exit(3); }, 1500);",
      ],
      { write: (chunk) => written.push(chunk) },
    ).then((result) => {
      finished = true;
      return result;
    });
    await vi.waitFor(() => expect(written.join("")).toContain("out first"), { timeout: 1200 });
    expect(finished).toBe(false);
    const result = await pending;
    expect(result.status).toBe(3);
    expect(written.join("")).toContain("err last");
    expect(result.output).toContain("out first\n");
    expect(result.output).toContain("err last");
  });

  it("keeps a bounded tail even when a step writes one very long line", async () => {
    const result = await runStep(
      process.execPath,
      ["-e", "process.stdout.write('x'.repeat(1024 * 1024) + 'END'); process.exitCode = 1;"],
      { write: () => {} },
    );
    expect(result.status).toBe(1);
    expect(result.output.length).toBe(STEP_TAIL_BYTES);
    expect(result.output.endsWith("END")).toBe(true);
  });

  it("reports a step that cannot start as a failure with the reason", async () => {
    const result = await runStep(path.join(tmpdir(), "no-such-command-for-check"), [], {
      write: () => {},
    });
    expect(result.status).toBe(1);
    expect(result.output).toContain("ENOENT");
  });

  it("succeeds only when every step passes", async () => {
    const lines = [];
    expect(
      await runAllChecks(
        ["a", "b"],
        () => 0,
        (line) => lines.push(line),
      ),
    ).toBe(0);
    expect(lines).toEqual(["CHECK_ALL_PASSED 2 steps"]);
  });

  it("is wired so that npm run check uses the runner and every step is a real npm script", () => {
    expect(manifest.scripts.check).toBe("node scripts/run-all-checks.mjs");
    const names = stepNames(manifest.scripts["check:steps"]);
    expect(names).toContain("check:boundaries");
    for (const [name, file] of [
      ["check:delivery-packet", "test_make_packet.py"],
      ["check:delivery-deploy", "test_deploy.py"],
      ["check:delivery-rollback", "test_rollback.py"],
      ["check:delivery-cleanup", "test_release_cleanup.py"],
      ["check:untested-claims", "test_untested_claims.py"],
    ]) {
      expect(names).toContain(name);
      expect(manifest.scripts[name], name).toBe(`python3 -I scripts/delivery-mode/${file}`);
    }
    expect(names).toContain("check:check-runner");
    expect(names).toContain("check:security-review");
    expect(manifest.scripts["check:security-review"]).toBe(
      "vitest run --config vitest.workspace.ts --project tooling test/tooling/security-review.test.mjs",
    );
    expect(names).toContain("check:docs-links");
    for (const name of names) expect(manifest.scripts[name], name).toBeTypeOf("string");
  });

  it("leaves out a step that another job runs, and keeps every other one", () => {
    expect(
      checkArguments(
        ["lint", "check:core-change-tests", "typecheck"],
        ["--except", "check:core-change-tests", "--tests-elsewhere", "unit", "tooling"],
      ),
    ).toEqual({ names: ["lint", "typecheck"], testsElsewhere: ["unit", "tooling"] });
    expect(checkArguments(["lint"], [])).toEqual({ names: ["lint"], testsElsewhere: [] });
  });

  it("REVERSE: refuses to leave out a step that does not exist, or to guess an unknown option", () => {
    for (const args of [["--except"], ["--except", "check:typo"], ["check:core-change-tests"]])
      expect(() => checkArguments(["lint"], args)).toThrow("CHECK_ARGUMENT_UNKNOWN");
  });

  describe("tests named by several steps run once, together", () => {
    const VITEST = "vitest run --config vitest.workspace.ts";
    const projects = [
      { id: "unit", include: ["packages/**/*.unit.test.ts"], exclude: [] },
      { id: "integration", include: ["test/integration/**/*.test.ts"], exclude: [] },
      {
        id: "tooling",
        include: ["test/tooling/**/*.test.mjs"],
        exclude: ["test/tooling/by-hand.test.mjs"],
      },
    ];
    const scripts = {
      lint: "biome lint .",
      "check:links": `node links.mjs && ${VITEST} --project tooling test/tooling/links.test.mjs`,
      "check:rules": `${VITEST} --project unit packages/a/rules.unit.test.ts && node rules.mjs && ${VITEST} --project tooling test/tooling/links.test.mjs test/tooling/rules.test.mjs`,
      "check:vault": `${VITEST} --project integration test/integration/vault.test.ts -t vault`,
      "check:only-tests": `${VITEST} --project tooling test/tooling/by-hand.test.mjs`,
    };
    const names = Object.keys(scripts);

    it("keeps every other command where it was and runs each test file once", () => {
      expect(gatherTests(names, scripts, projects)).toEqual({
        steps: [
          { name: "lint", command: "biome lint ." },
          { name: "check:links", command: "node links.mjs" },
          { name: "check:rules", command: "node rules.mjs" },
          { name: "check:vault", command: scripts["check:vault"] },
          {
            name: GATHERED_TESTS,
            command: `${VITEST} --project tooling --project unit packages/a/rules.unit.test.ts test/tooling/by-hand.test.mjs test/tooling/links.test.mjs test/tooling/rules.test.mjs`,
          },
        ],
        gathered: [
          "packages/a/rules.unit.test.ts",
          "test/tooling/by-hand.test.mjs",
          "test/tooling/links.test.mjs",
          "test/tooling/rules.test.mjs",
        ],
        left: [],
      });
    });

    it("leaves out only the files that a project running in another job really takes", () => {
      const { steps, gathered, left } = gatherTests(names, scripts, projects, [
        "tooling",
        "integration",
      ]);
      expect(gathered).toEqual(["packages/a/rules.unit.test.ts", "test/tooling/by-hand.test.mjs"]);
      expect(left).toEqual([
        "test/integration/vault.test.ts",
        "test/tooling/links.test.mjs",
        "test/tooling/rules.test.mjs",
      ]);
      expect(steps.map(({ name }) => name)).toEqual([
        "lint",
        "check:links",
        "check:rules",
        GATHERED_TESTS,
      ]);
    });

    it("REVERSE: refuses a project nobody has, and leaves a test run it cannot read in its own step", () => {
      expect(() => gatherTests(names, scripts, projects, ["toolng"])).toThrow(
        "CHECK_TEST_PROJECT_UNKNOWN toolng",
      );
      const odd = { a: `${VITEST} --project unit --bail 1 packages/a/rules.unit.test.ts` };
      expect(gatherTests(["a"], odd, projects).steps).toEqual([{ name: "a", command: odd.a }]);
    });
  });

  it("runs a gathered command through the shell and reports how it ended", async () => {
    const result = await runStep("echo one && exit 4", [], { shell: true, write: () => {} });
    expect(result).toEqual({ status: 4, output: "one\n" });
  });

  it("refuses a step that is not a plain npm script", () => {
    expect(() => stepNames("npm run a && node b.mjs")).toThrow("CHECK_STEP_NOT_AN_NPM_SCRIPT");
  });

  it("compiles with the native compiler in every step that runs one", () => {
    const compiler = "node node_modules/@typescript/native/bin/tsc -p ";
    expect(manifest.scripts.typecheck).toBe(
      `${compiler}tsconfig.json && ${compiler}tsconfig.evals.json`,
    );
    expect(manifest.scripts["build:node"].split(" && ")[0]).toBe(
      `${compiler}tsconfig.node-build.json`,
    );
    const others = Object.values(manifest.scripts)
      .flatMap((script) => script.split(" && "))
      .filter((command) => /\btsc\b/u.test(command) && !command.startsWith(compiler));
    expect(others).toEqual([]);
  });
});
