import { execFileSync } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  execute: vi.fn(),
  verify: vi.fn(),
  source: vi.fn(),
  extracted: vi.fn(),
  archive: vi.fn(),
  package: vi.fn(),
  manifest: vi.fn(),
  policy: vi.fn(),
  config: vi.fn(),
  context: vi.fn(),
}));
vi.mock("../../scripts/ci/platforms.mjs", async (original) =>
  (await import("./artifact-host.mjs")).artifactCapablePlatforms(await original()),
);
vi.mock("../../scripts/ci/context.mjs", () => ({
  verifyContext: mocks.context,
  outputPath: (output, root) => path.resolve(root, output),
}));
vi.mock("../../scripts/ci/check-policy.mjs", () => ({
  resolvePolicySource: mocks.policy,
  validateVitestProjects: mocks.config,
}));
vi.mock("../../scripts/ci/execute.mjs", async (original) => ({
  ...(await original()),
  execute: mocks.execute,
}));
vi.mock("../../scripts/ci/verify-artifact.mjs", async (original) => ({
  ...(await original()),
  verifyArtifact: mocks.verify,
  verifyExtractedArtifact: mocks.extracted,
  sourceTreeDigest: mocks.source,
  runArchiveTool: mocks.archive,
}));
vi.mock("../../scripts/package-node-runtime.mjs", () => ({ packageNodeRuntime: mocks.package }));
vi.mock("../../scripts/generate-artifact-manifest.mjs", () => ({
  generateArtifactManifest: mocks.manifest,
}));

import { digestFile } from "../../scripts/ci/artifact-files.mjs";
import { build, buildMain } from "../../scripts/ci/build.mjs";
import { runTests, testMain } from "../../scripts/ci/test.mjs";

const directories = [];
const ids = ["unit", "contracts", "integration", "e2e", "pi-compat"];
const context = {
  repository: "owner/repository",
  event: "workflow_dispatch",
  runId: "123",
  attempt: 1,
  testedSha: "a".repeat(40),
  headSha: "a".repeat(40),
  baseSha: "b".repeat(40),
  policySha256: "c".repeat(64),
  toolchainSha256: "d".repeat(64),
  initialization: true,
};
const runtime = {
  entrypoints: { himawari: "cli.js", agentService: "service.js" },
  externalDependencyClosure: {},
};
async function put(filename, content) {
  await mkdir(path.dirname(filename), { recursive: true });
  await writeFile(filename, content);
}
async function fixture() {
  const root = await mkdtemp(path.join(os.tmpdir(), "himawari-pipeline-"));
  directories.push(root);
  await put(path.join(root, "package-lock.json"), "{}");
  await put(path.join(root, "package.json"), '{"type":"module"}');
  await put(path.join(root, "vitest.workspace.ts"), "export default {};\n");
  for (const id of ids) await put(path.join(root, "test", `${id}.test.ts`), "export {};\n");
  execFileSync("git", ["init", "--quiet", root]);
  const artifact = path.join(root, "input.tar.gz");
  await put(artifact, "immutable artifact");
  const sha256 = await digestFile(artifact);
  mocks.verify.mockImplementation(async ({ extractTo }) => {
    if (extractTo) await put(path.join(extractTo, "runtime/runtime-manifest.json"), "{}");
    return { sha256, manifest: { platform: { os: process.platform } } };
  });
  mocks.source.mockResolvedValue("f".repeat(64));
  mocks.policy.mockReturnValue({
    policy: {
      checks: [{ id: "tests", projects: ids, timeoutMinutes: 30 }],
      testProjects: ids.map((id) => ({ id, include: [`test/${id}.test.ts`], exclude: [] })),
    },
  });
  mocks.package.mockImplementation(async ({ runtimeRoot }) => {
    await put(path.join(runtimeRoot, "runtime-manifest.json"), JSON.stringify(runtime));
    await put(path.join(runtimeRoot, "cli.js"), "compiled fresh");
    await put(
      path.join(
        runtimeRoot,
        "node_modules/@himawari-agent/persistence-sqlite/dist/migrations/0001.sql",
      ),
      "CREATE TABLE fixture(value);",
    );
  });
  mocks.manifest.mockImplementation(async ({ output }) => {
    await put(output, JSON.stringify({ runtime }));
    return { runtime };
  });
  mocks.archive.mockImplementation((_operation, _source, target) =>
    writeFileSync(target, "packed immutable fixture"),
  );
  mocks.execute.mockImplementation(async (_command, args, { log }) => {
    await put(
      log,
      JSON.stringify({ entryGzipBytes: 12, totalGzipBytes: 34 }) +
        "\n" +
        JSON.stringify({ exitCode: 0 }) +
        "\n",
    );
    if (args[0].endsWith("vite.js"))
      await put(path.join(args.at(-1), "index.html"), "<html>compiled</html>");
    if (args.includes("--project")) {
      const id = args[args.indexOf("--project") + 1];
      const json = args.find((arg) => arg.startsWith("--outputFile.json=")).split("=")[1];
      const junit = args.find((arg) => arg.startsWith("--outputFile.junit=")).split("=")[1];
      await put(
        json,
        JSON.stringify({
          success: true,
          testResults: [
            {
              name: path.join(root, `test/${id}.test.ts`),
              assertionResults: [{ status: "passed", title: `${id} case`, duration: 12.4 }],
            },
          ],
        }),
      );
      await put(junit, "<testsuites/>");
    }
    return { exitCode: 0, durationMs: 1 };
  });
  return { root, artifact, context, output: ".ci-output/check", projects: ids };
}
beforeEach(() => vi.resetAllMocks());
afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  for (const root of directories.splice(0)) await rm(root, { recursive: true, force: true });
});

describe("build process contract", () => {
  it.each([
    ["build", buildMain],
    ["test", testMain],
  ])("validates %s command arguments and serializes the actual outcome", async (name, main) => {
    const options = await fixture();
    const contextFile = path.join(options.root, "context.json");
    await put(contextFile, JSON.stringify(context));
    const stdout = { write: vi.fn() };
    const stderr = { write: vi.fn() };
    const environment = { root: options.root, stdout, stderr };
    expect(await main(["--shell", "anything"], environment)).toBe(1);
    expect(stderr.write).toHaveBeenCalledWith(
      expect.stringContaining("Invalid or duplicate argument"),
    );
    const args = ["--context", contextFile, "--output", options.output];
    if (name !== "build") args.push("--artifact", options.artifact);
    if (name === "test") args.push("--projects", ids.join(","));
    expect(await main(args, environment)).toBe(0);
    const result = JSON.parse(stdout.write.mock.calls[0][0]);
    expect(result.exitCode).toBe(0);
    expect(result.counts.executed).toBeGreaterThan(0);
  });
  it("compiles into fresh output, probes packaged SQLite and publishes one verified archive", async () => {
    const options = await fixture();
    const result = await build(options);
    expect(result.exitCode).toBe(0);
    expect(result.counts).toMatchObject({ executed: 6, passed: 6, failed: 0, skipped: 0 });
    expect(result.sha256).toBe(await digestFile(result.archive));
    expect(existsSync(path.join(options.root, options.output, "work"))).toBe(false);
    expect(mocks.execute.mock.calls[0][1].slice(-2)).toEqual([
      "--outDir",
      path.join(options.root, options.output, "work/compiled"),
    ]);
    expect(mocks.package.mock.calls[0][0].buildRoot).toContain("work/compiled");
    const probe = mocks.execute.mock.calls.find((call) => call[2].log.endsWith("native-probe.log"));
    expect(probe[2].cwd).toContain("payload/runtime");
    expect(probe[2].env).toMatchObject({ NODE_PATH: "", NODE_OPTIONS: "" });
    expect(mocks.extracted).toHaveBeenCalledOnce();
    expect(mocks.archive).toHaveBeenCalledOnce();
    expect(result.reports.filter((entry) => entry.kind === "artifact")).toHaveLength(1);
    await expect(build(options)).rejects.toThrow(/EEXIST/u);
  });
  it.each(["compile-node", "native-probe"])(
    "rejects %s failure and cleans temporary compilation",
    async (name) => {
      const options = await fixture();
      const original = mocks.execute.getMockImplementation();
      mocks.execute.mockImplementation(async (...args) => {
        const result = await original(...args);
        return args[2].log.endsWith(`${name}.log`) ? { ...result, exitCode: 2 } : result;
      });
      await expect(build(options)).rejects.toThrow(`CI_COMMAND_FAILED:${name}:2`);
      expect(mocks.archive).not.toHaveBeenCalled();
      expect(existsSync(path.join(options.root, options.output, "work"))).toBe(false);
    },
  );
  it.each([false, true])(
    "coordinates its own cleanup and preserves both failures: build failure=%s",
    async (failBuild) => {
      const options = await fixture();
      if (failBuild) mocks.execute.mockRejectedValue(new Error("primary build failure"));
      const work = path.join(options.root, options.output, "work");
      const cleanupError = new Error("owned cleanup failure");
      const cleanupCoordinator = vi.fn(async (reason, operation) => {
        expect(reason).toBe("build-work-cleanup");
        expect(existsSync(work)).toBe(true);
        await operation();
        expect(existsSync(work)).toBe(false);
        throw cleanupError;
      });
      const error = await build({ ...options, cleanupCoordinator }).catch((failure) => failure);
      expect(cleanupCoordinator).toHaveBeenCalledOnce();
      if (failBuild) {
        expect(error).toBeInstanceOf(AggregateError);
        expect(error.message).toBe("CI_BUILD_AND_CLEANUP_FAILED");
        expect(error.errors.map((cause) => cause.message)).toEqual([
          "primary build failure",
          "owned cleanup failure",
        ]);
      } else expect(error).toBe(cleanupError);
    },
  );
  it("rejects source changes before archive publication", async () => {
    const options = await fixture();
    mocks.source.mockResolvedValueOnce("f".repeat(64)).mockResolvedValueOnce("e".repeat(64));
    await expect(build(options)).rejects.toThrow("BUILD_INPUT_CHANGED_DURING_BUILD");
    expect(existsSync(path.join(options.root, options.output, "build.json"))).toBe(false);
  });
});

describe("five-project execution contract", () => {
  it("gives every project as many workers as the machine holds beside one free CPU, integration within its own budget", async () => {
    const options = await fixture();
    const value = mocks.policy.getMockImplementation()().policy;
    for (const project of value.testProjects) project.fileParallelism = true;
    value.testProjects.find((project) => project.id === "integration").workerLimits = {
      maximum: 3,
      cpusPerWorker: 1,
      memoryMiBPerWorker: 2048,
    };
    await runTests(options);
    const fitting = Math.max(
      1,
      Math.min(os.availableParallelism() - 1, Math.floor(os.totalmem() / (2 * 1024 ** 3))),
    );
    for (const [, args] of mocks.execute.mock.calls) {
      const project = args[args.indexOf("--project") + 1];
      expect(args[args.indexOf("--maxWorkers") + 1]).toBe(
        String(project === "integration" ? Math.min(3, fitting) : fitting),
      );
    }
  });
  it("shares the policy check budget across projects without an extra five-minute limit", async () => {
    const options = await fixture();
    let elapsed = 0;
    vi.spyOn(performance, "now").mockImplementation(() => elapsed);
    const original = mocks.execute.getMockImplementation();
    mocks.execute.mockImplementation(async (...args) => {
      const result = await original(...args);
      elapsed += 360_000;
      return result;
    });
    const result = await runTests(options);
    expect(result.exitCode).toBe(0);
    expect(mocks.execute.mock.calls.map((call) => call[2].timeoutMs)).toEqual([
      1_800_000, 1_440_000, 1_080_000, 720_000, 360_000,
    ]);
  });
  it("hands back how long the slowest cases of every project took", async () => {
    const { slowestCases } = await runTests(await fixture());
    expect(
      slowestCases.map(({ project, milliseconds, title }) => [project, milliseconds, title]),
    ).toEqual(ids.map((id) => [id, 12, `${id} case`]));
  });
  it("does not start another project after the parent check budget is exhausted", async () => {
    const options = await fixture();
    let elapsed = 0;
    vi.spyOn(performance, "now").mockImplementation(() => elapsed);
    const original = mocks.execute.getMockImplementation();
    mocks.execute.mockImplementation(async (...args) => {
      const result = await original(...args);
      elapsed = 1_001;
      return result;
    });
    await expect(runTests({ ...options, remainingBudgetMs: 1_000 })).rejects.toThrow(
      "CI_TEST_CHECK_TIMEOUT",
    );
    expect(mocks.execute).toHaveBeenCalledOnce();
  });
  it.each([
    ["empty", []],
    ["missing", undefined],
    ["outside the tests check", ["unit", "browser"]],
  ])("refuses a %s project selection before running anything", async (_name, projects) => {
    const options = await fixture();
    await expect(runTests({ ...options, projects })).rejects.toThrow(
      "CI_TEST_PROJECT_SELECTION_INVALID",
    );
    expect(mocks.execute).not.toHaveBeenCalled();
  });
  const shardFixture = async ({ reportAll = false } = {}) => {
    const options = await fixture();
    const files = ["a", "b", "c", "d", "e"].map((name) => `test/integration/${name}.test.ts`);
    for (const file of files) await put(path.join(options.root, file), "export {};\n");
    await put(path.join(options.root, "test/integration/untracked.test.ts"), "export {};\n");
    execFileSync("git", ["add", ...files], { cwd: options.root });
    const value = mocks.policy.getMockImplementation()().policy;
    value.testProjects.find((project) => project.id === "integration").include = [
      "test/integration/*.test.ts",
    ];
    const original = mocks.execute.getMockImplementation();
    mocks.execute.mockImplementation(async (command, args, settings) => {
      const result = await original(command, args, settings);
      const named = args.filter((arg) => arg.startsWith("test/integration/"));
      const json = args.find((arg) => arg.startsWith("--outputFile.json=")).split("=")[1];
      await put(
        json,
        JSON.stringify({
          success: true,
          testResults: (reportAll ? files : named).map((file) => ({
            name: path.join(options.root, file),
            assertionResults: [{ status: "passed" }],
          })),
        }),
      );
      return result;
    });
    return { options, files };
  };
  it("[ADR-0275] 分片按排好序的文件轮流分，两份合起来正好是全部集成测试文件", async () => {
    const ran = [];
    for (const index of [1, 2]) {
      const { options, files } = await shardFixture();
      const result = await runTests({
        ...options,
        projects: ["integration"],
        shard: { index, count: 2 },
      });
      expect(result.exitCode).toBe(0);
      const [[, args]] = mocks.execute.mock.calls;
      const named = args.filter((arg) => arg.startsWith("test/integration/"));
      expect(named).toEqual(files.filter((_file, position) => position % 2 === index - 1));
      expect(result.projects).toEqual([
        { id: "integration", counts: expect.objectContaining({ files: named.length }) },
      ]);
      ran.push(...named);
      mocks.execute.mockReset();
    }
    expect(ran.sort()).toEqual(
      ["a", "b", "c", "d", "e"].map((n) => `test/integration/${n}.test.ts`),
    );
  });
  it("有上次实测用时时，三片按用时分，合起来正好是全部集成测试文件", async () => {
    const ran = [];
    const durations = new Map(
      ["a", "b", "c", "d", "e"].map((name, index) => [
        `test/integration/${name}.test.ts`,
        [10, 50, 40, 30, 20][index],
      ]),
    );
    const shares = [];
    for (const index of [1, 2, 3]) {
      const { options } = await shardFixture();
      const result = await runTests({
        ...options,
        projects: ["integration"],
        shard: { index, count: 3 },
        durations,
      });
      expect(result.exitCode).toBe(0);
      const [[, args]] = mocks.execute.mock.calls;
      const named = args.filter((arg) => arg.startsWith("test/integration/"));
      shares.push(named);
      ran.push(...named);
      mocks.execute.mockReset();
    }
    expect(shares).toEqual([
      ["test/integration/b.test.ts"],
      ["test/integration/a.test.ts", "test/integration/c.test.ts"],
      ["test/integration/d.test.ts", "test/integration/e.test.ts"],
    ]);
    expect(ran.sort()).toEqual(
      ["a", "b", "c", "d", "e"].map((n) => `test/integration/${n}.test.ts`),
    );
  });
  it("要用安装包的文件都在第一份；别的份没有安装包也能跑，并告诉测试安装包在别处", async () => {
    const shares = [];
    for (const index of [1, 2]) {
      const { options } = await shardFixture();
      await put(
        path.join(options.root, "test/integration/d.test.ts"),
        'import "../fixtures/node-runtime.ts";\n',
      );
      await runTests({
        ...options,
        ...(index === 2 && { artifact: undefined }),
        projects: ["integration"],
        shard: { index, count: 2 },
      });
      const [[, args, settings]] = mocks.execute.mock.calls;
      shares.push({
        files: args.filter((arg) => arg.startsWith("test/integration/")),
        artifact: settings.env.HIMAWARI_TEST_ARTIFACT !== undefined,
        elsewhere: settings.env.HIMAWARI_TEST_PACKAGE_ELSEWHERE,
      });
      mocks.execute.mockReset();
    }
    const named = (...names) => names.map((name) => `test/integration/${name}.test.ts`);
    expect(shares).toEqual([
      { files: named("a", "c", "d"), artifact: true, elsewhere: undefined },
      { files: named("b", "e"), artifact: false, elsewhere: "1" },
    ]);
  });
  it("反向：第一份没有安装包时不跑", async () => {
    const { options } = await shardFixture();
    await expect(
      runTests({
        ...options,
        artifact: undefined,
        projects: ["integration"],
        shard: { index: 1, count: 2 },
      }),
    ).rejects.toThrow("CI_ARTIFACT_REQUIRED");
    expect(mocks.execute).not.toHaveBeenCalled();
  });
  it("[ADR-0275] 反向：分片里 vitest 多跑了不属于这一份的文件时失败", async () => {
    const { options } = await shardFixture({ reportAll: true });
    await expect(
      runTests({ ...options, projects: ["integration"], shard: { index: 1, count: 2 } }),
    ).rejects.toThrow("CI_TEST_FILE_SET_MISMATCH:integration");
  });
  it.each([
    ["编号超出份数", ["integration"], { index: 3, count: 2 }],
    ["编号为零", ["integration"], { index: 0, count: 2 }],
    ["只分一份", ["integration"], { index: 1, count: 1 }],
    ["一次分两个项目", ["integration", "unit"], { index: 1, count: 2 }],
  ])("[ADR-0275] 反向：分片写错（%s）时什么都不跑", async (_name, projects, shard) => {
    const { options } = await shardFixture();
    await expect(runTests({ ...options, projects, shard })).rejects.toThrow(
      "CI_TEST_SHARD_INVALID",
    );
    expect(mocks.execute).not.toHaveBeenCalled();
  });
  it("runs only the selected projects in their policy order", async () => {
    const options = await fixture();
    const result = await runTests({ ...options, projects: ["e2e", "pi-compat"] });
    expect(result.exitCode).toBe(0);
    expect(result.projects.map(({ id }) => id)).toEqual(["e2e", "pi-compat"]);
    expect(mocks.execute.mock.calls.map(([, args]) => args[args.indexOf("--project") + 1])).toEqual(
      ["e2e", "pi-compat"],
    );
  });
  it("runs projects that never touch the build without one, and tells them there is none", async () => {
    const { artifact: _artifact, ...options } = await fixture();
    const result = await runTests({ ...options, projects: ["unit", "e2e"] });
    expect(result.exitCode).toBe(0);
    expect(mocks.verify).not.toHaveBeenCalled();
    for (const [, , settings] of mocks.execute.mock.calls)
      expect(settings.env).not.toHaveProperty("HIMAWARI_TEST_ARTIFACT");
    expect(result.reports.some(({ kind }) => kind === "artifact")).toBe(false);
  });
  it("refuses integration tests without the build they start, before running anything", async () => {
    const { artifact: _artifact, ...options } = await fixture();
    await expect(runTests({ ...options, projects: ["unit", "integration"] })).rejects.toThrow(
      "CI_ARTIFACT_REQUIRED",
    );
    expect(mocks.execute).not.toHaveBeenCalled();
  });
  it("fails a share that has no file to run instead of reporting an empty success", async () => {
    const { options } = await shardFixture();
    await expect(
      runTests({ ...options, projects: ["integration"], shard: { index: 6, count: 6 } }),
    ).rejects.toThrow("CI_TEST_SHARD_EMPTY:integration");
    expect(mocks.execute).not.toHaveBeenCalled();
  });
  it("reports process termination before attempting to read a missing report", async () => {
    const options = await fixture();
    mocks.execute.mockResolvedValue({
      exitCode: 128,
      signal: "SIGKILL",
      termination: "timeout",
      durationMs: 1_800_000,
    });
    await expect(runTests(options)).rejects.toThrow("CI_TEST_PROCESS_TERMINATED:unit:timeout");
  });
  it("runs exact projects with no retry, private installed-artifact paths and real report counts", async () => {
    const options = await fixture();
    vi.stubEnv("NODE_PATH", "/source-only/modules");
    const result = await runTests(options);
    expect(result.counts).toEqual({ files: 5, executed: 5, passed: 5, failed: 0, skipped: 0 });
    expect(result.projects.map((entry) => entry.id)).toEqual(ids);
    expect(mocks.config).toHaveBeenCalledOnce();
    for (const call of mocks.execute.mock.calls) {
      expect(call[1]).toContain("--retry");
      expect(call[2].env.NODE_PATH).toBe("");
      expect(call[2].env.HIMAWARI_TEST_ARTIFACT).toBe(
        path.join(options.root, options.output, path.basename(options.artifact)),
      );
      expect(call[2].env.HIMAWARI_TEST_CONTEXT).toContain("context.json");
    }
    expect(result.reports.filter((entry) => entry.kind === "junit")).toHaveLength(5);
  });
  it("finishes other projects after failed assertions and returns failure", async () => {
    const options = await fixture();
    const original = mocks.execute.getMockImplementation();
    mocks.execute.mockImplementation(async (...args) => {
      const result = await original(...args);
      if (args[1].includes("integration")) {
        const json = args[1].find((arg) => arg.startsWith("--outputFile.json=")).split("=")[1];
        const report = JSON.parse(await readFile(json, "utf8"));
        report.success = false;
        report.testResults[0].assertionResults[0].status = "failed";
        await put(json, JSON.stringify(report));
        return { ...result, exitCode: 1 };
      }
      return result;
    });
    const result = await runTests(options);
    expect(result.exitCode).toBe(1);
    expect(result.counts.failed).toBe(1);
    expect(result.projects).toHaveLength(5);
  });
  it.each(["missing-file", "exit-contradiction", "mutated-archive"])(
    "rejects %s",
    async (fault) => {
      const options = await fixture();
      const original = mocks.execute.getMockImplementation();
      mocks.execute.mockImplementation(async (...args) => {
        const result = await original(...args);
        const json = args[1].find((arg) => arg.startsWith("--outputFile.json=")).split("=")[1];
        const report = JSON.parse(await readFile(json, "utf8"));
        if (fault === "missing-file")
          report.testResults[0].name = path.join(options.root, "test/not-selected.test.ts");
        if (fault === "exit-contradiction") {
          report.success = false;
          report.testResults[0].assertionResults[0].status = "failed";
        }
        if (fault === "mutated-archive") await put(options.artifact, "tampered");
        await put(json, JSON.stringify(report));
        return result;
      });
      await expect(runTests(options)).rejects.toThrow(
        {
          "missing-file": "CI_TEST_FILE_SET_MISMATCH",
          "exit-contradiction": "CI_TEST_EXIT_CONTRADICTION",
          "mutated-archive": "CI_TEST_ARCHIVE_CHANGED",
        }[fault],
      );
    },
  );
});
