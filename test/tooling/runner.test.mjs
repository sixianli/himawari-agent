import { execFileSync } from "node:child_process";
import {
  copyFileSync,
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
import { afterEach, describe, expect, it, vi } from "vitest";
import { createContext } from "../../scripts/ci/context.mjs";
import {
  expectedMembers,
  fileSha256,
  repositoryRoot,
  validateRecord,
} from "../../scripts/ci/contracts.mjs";
import { execute, slowestCases, sumCounts, vitestCounts } from "../../scripts/ci/execute.mjs";
import { publish, publishQuality, redactReport } from "../../scripts/ci/publish.mjs";
import { validateQualityPolicy } from "../../scripts/ci/quality-policy.mjs";
import { required } from "../../scripts/ci/required.mjs";
import { memberRunsOnHost, reportEntry, runCheck, selectCheck } from "../../scripts/ci/run.mjs";

vi.mock("../../scripts/ci/platforms.mjs", async (original) =>
  (await import("./artifact-host.mjs")).artifactCapablePlatforms(await original()),
);

const directories = [];
const directory = () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "himawari-runner-"));
  directories.push(root);
  return root;
};
const write = (filename, value) => {
  mkdirSync(path.dirname(filename), { recursive: true });
  writeFileSync(filename, typeof value === "string" ? value : JSON.stringify(value));
};
const read = (filename) => JSON.parse(readFileSync(filename, "utf8"));
const fixture = () => {
  const root = directory();
  const git = (...args) =>
    execFileSync("git", args, { cwd: root, stdio: "pipe" }).toString().trim();
  git("init", "-q");
  git("config", "user.name", "Fixture");
  git("config", "user.email", "fixture@example.invalid");
  write(path.join(root, "README.md"), "fixture\n");
  git("add", "README.md");
  git("commit", "-qm", "fixture");
  mkdirSync(path.join(root, "ci"));
  for (const file of [
    "policy.json",
    "coverage-policy.json",
    "toolchain-lock.json",
    "quality-policy.json",
  ])
    copyFileSync(path.join(repositoryRoot, "ci", file), path.join(root, "ci", file));
  return { root, context: createContext({ root }) };
};
afterEach(() => {
  for (const root of directories.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe("JSON公开报告的原始字节与脱敏", () => {
  it.each([
    '{"files":1,"groups":{}}',
    ' \n{ "files" : 1,\t"groups": {} }\n\n',
    JSON.stringify({ text: 'line one\nline two\t"quoted" \\ path', nested: [1, true] }),
    JSON.stringify({ text: 'line one\nline two\t"quoted" \\ path', nested: [1, true] }, null, 2),
  ])("无需脱敏时保留紧凑或空白JSON的原始字节：%s", (text) => {
    expect(redactReport(text, "json", [])).toBe(text);
  });
  it.each([
    ["token", false],
    ["token", true],
    ["sentinel", false],
    ["sentinel", true],
  ])("不保留被重复key覆盖的编码%s，重复key编码=%s", (kind, encodedKey) => {
    const sentinel = "HIMAWARI_PRIVATE_SENTINEL";
    const value = kind === "token" ? `ghp_${"C2d3".repeat(9)}` : sentinel;
    const encodedValue = `\\u${value.charCodeAt(0).toString(16).padStart(4, "0")}${value.slice(1)}`;
    const key = encodedKey ? "\\u0069gnored" : "ignored";
    const text = `{"ignored":"${encodedValue}","${key}":"clean"}`;
    expect(JSON.parse(text)).toEqual({ ignored: "clean" });
    expect(redactReport(text, "json", [sentinel])).toBe('{\n  "ignored": "clean"\n}\n');
  });
  it("解码后逐个脱敏Unicode转义的值，原始与转义哨兵均不保留", () => {
    const token = `ghp_${"A0b1".repeat(9)}`;
    const encoded = JSON.stringify({ nested: { value: token } }).replace("g", "\\u0067");
    expect(JSON.parse(redactReport(encoded, "json", [])).nested.value).toBe("[REDACTED]");
    const sentinel = "HIMAWARI_PRIVATE_SENTINEL";
    for (const text of [
      JSON.stringify({ value: sentinel }),
      JSON.stringify({ value: sentinel }).replace("H", "\\u0048"),
    ]) {
      expect(JSON.parse(redactReport(text, "json", [sentinel])).value).toBe("[REDACTED]");
    }
    const duplicate = `{"ignored":"${sentinel}","ignored":"clean"}`;
    expect(redactReport(duplicate, "json", [sentinel])).not.toContain(sentinel);
    expect(() => redactReport("{malformed", "json", [])).toThrow();
  });
  it("Unicode转义的敏感key不能因保留原始字节绕过公开检查", async () => {
    const token = `ghp_${"B1c2".repeat(9)}`;
    for (const text of [
      JSON.stringify({ [token]: 1 }).replace("g", "\\u0067"),
      JSON.stringify(
        Object.fromEntries([["password", ["synthetic", "credential", "value"].join("_")]]),
      ).replace("p", "\\u0070"),
    ]) {
      const root = directory(),
        input = path.join(root, ".ci-output/input");
      write(path.join(input, "quality.json"), text);
      expect(redactReport(text, "json", [])).not.toBe(text);
      await expect(publishQuality({ root, input, output: ".ci-output/public" })).rejects.toThrow(
        "PUBLIC_ARTIFACT_CONTAINS_SECRET",
      );
      expect(existsSync(path.join(root, ".ci-output/public"))).toBe(false);
    }
  });
  it("候选中的原报告摘要可直接核验发布后的覆盖率JSON字节", async () => {
    const { root, context } = fixture(),
      input = path.join(root, ".ci-output/input");
    const result = await runCheck({
      root,
      context,
      checkId: "tests",
      matrixKey: "others",
      output: input,
      toolsDirectory: path.join(root, "missing"),
    });
    const report = path.join(input, "coverage/coverage-final.json");
    const candidate = path.join(input, "initial-coverage-baseline.json");
    const bytes = '{"syntheticCoverage":{"s":{"0":1},"f":{},"b":{}}}';
    write(report, bytes);
    write(candidate, { baseline: { reportSha256: fileSha256(report) } });
    result.reports.push(reportEntry(report, "json", input), reportEntry(candidate, "json", input));
    write(path.join(input, "result.json"), result);
    const published = await publish({ root, input, output: ".ci-output/public" });
    const publishedDirectory = path.join(root, ".ci-output/public/reports");
    expect(
      readFileSync(path.join(publishedDirectory, "coverage/coverage-final.json"), "utf8"),
    ).toBe(bytes);
    const bound = read(path.join(publishedDirectory, "initial-coverage-baseline.json")).baseline
      .reportSha256;
    expect(bound).toBe(fileSha256(path.join(publishedDirectory, "coverage/coverage-final.json")));
    expect(
      published.reports.find((entry) => entry.path === "coverage/coverage-final.json").sha256,
    ).toBe(bound);
  });
});

describe("受控子进程与真实报告", () => {
  it("保留非零退出码并在完整分块后脱敏", async () => {
    const root = directory();
    const log = path.join(root, "failure.log");
    const outcome = await execute(
      process.execPath,
      [
        "-e",
        "process.stdout.write('Bearer ');process.stderr.write('a'.repeat(24));process.exitCode=7",
      ],
      { cwd: root, env: { PATH: process.env.PATH }, log },
    );
    expect(outcome.exitCode).toBe(7);
    expect(readFileSync(log, "utf8")).toContain("[REDACTED]");
    expect(readFileSync(log, "utf8")).not.toContain("a".repeat(24));
  });
  it("区分启动失败及超时，并终止子进程组", async () => {
    const root = directory();
    expect(
      await execute(path.join(root, "missing"), [], {
        cwd: root,
        env: {},
        log: path.join(root, "missing.log"),
      }),
    ).toMatchObject({ exitCode: 127, error: "ENOENT" });
    expect(
      await execute(process.execPath, ["-e", "setInterval(()=>{},1000)"], {
        cwd: root,
        env: {},
        log: path.join(root, "timeout.log"),
        timeoutMs: 50,
      }),
    ).toMatchObject({ termination: "timeout", exitCode: 128 });
  });
  it("子进程环境带上 runner 的进程追踪号，runner 结束作业时能认出它", async () => {
    const root = directory();
    const log = path.join(root, "tracking.log");
    const previous = process.env.RUNNER_TRACKING_ID;
    process.env.RUNNER_TRACKING_ID = "github_tracking_fixture";
    try {
      await execute(
        process.execPath,
        ["-e", "process.stdout.write(['id', process.env.RUNNER_TRACKING_ID].join('='))"],
        {
          cwd: root,
          env: { PATH: process.env.PATH },
          log,
        },
      );
    } finally {
      if (previous === undefined) delete process.env.RUNNER_TRACKING_ID;
      else process.env.RUNNER_TRACKING_ID = previous;
    }
    expect(readFileSync(log, "utf8")).toContain("id=github_tracking_fixture");
  });
  it("输出过大不能吞掉资源失败", async () => {
    const root = directory();
    expect(
      await execute(
        process.execPath,
        ["-e", "const b=Buffer.alloc(1024*1024,65);setInterval(()=>process.stdout.write(b),1)"],
        { cwd: root, env: {}, log: path.join(root, "limit.log") },
      ),
    ).toMatchObject({ termination: "output_limit", exitCode: 128 });
  });
  it("从执行记录挑出用时最长的几条用例", () => {
    const report = {
      testResults: [
        {
          name: path.resolve("a.test.ts"),
          assertionResults: [
            { fullName: "quick", duration: 3.2 },
            { fullName: "slow", duration: 4100.6 },
          ],
        },
        { name: path.resolve("b.test.ts"), assertionResults: [{ title: "middle", duration: 900 }] },
        { name: path.resolve("c.test.ts"), assertionResults: [{ title: "never ran" }] },
      ],
    };
    expect(slowestCases(report, 2)).toEqual([
      { milliseconds: 4101, file: "a.test.ts", title: "slow" },
      { milliseconds: 900, file: "b.test.ts", title: "middle" },
    ]);
  });
  it("从执行记录计数，拒绝空项目和自相矛盾的成功", () => {
    const report = { success: true, testResults: [{ assertionResults: [{ status: "passed" }] }] };
    expect(vitestCounts(report)).toEqual({
      files: 1,
      executed: 1,
      passed: 1,
      failed: 0,
      skipped: 0,
    });
    for (const value of [
      null,
      {},
      { testResults: [] },
      { testResults: [{}] },
      { testResults: [{ assertionResults: [] }] },
      { success: true, testResults: [{ assertionResults: [{ status: "todo" }] }] },
      { success: true, testResults: [{ assertionResults: [{ status: "failed" }] }] },
    ])
      expect(() => vitestCounts(value)).toThrow();
    const failed = vitestCounts({
      success: false,
      testResults: [{ assertionResults: [{ status: "failed" }, { status: "pending" }] }],
    });
    expect(failed).toMatchObject({ failed: 1, skipped: 1 });
    expect(sumCounts([{ counts: failed }, { counts: vitestCounts(report) }])).toMatchObject({
      files: 2,
      executed: 2,
      passed: 1,
      failed: 1,
      skipped: 1,
    });
  });
});

describe("受控检查与公开输出", () => {
  it("拒绝未知检查、平台和不安全报告路径", () => {
    const policy = read(path.join(repositoryRoot, "ci/policy.json"));
    expect(selectCheck(policy, "static").member.key).toBe("default");
    expect(() => selectCheck(policy, "required")).toThrow("UNSUPPORTED");
    expect(() => selectCheck(policy, "build", "windows")).toThrow("UNSUPPORTED");
    expect(() => selectCheck(policy, "build", "linux-arm64")).toThrow("CI_MATRIX_UNSUPPORTED");
    const local = selectCheck(policy, "build", "linux-arm64", { local: true });
    expect(local.member).toMatchObject({ key: "linux-arm64", arch: "arm64", runner: "local" });
    expect(() => selectCheck(policy, "tests", "linux-arm64", { local: true })).toThrow(
      "CI_MATRIX_UNSUPPORTED",
    );
    const root = directory();
    const output = path.join(root, "output");
    mkdirSync(output);
    write(path.join(root, "outside.json"), "{}");
    symlinkSync(path.join(root, "outside.json"), path.join(output, "link"));
    expect(() => reportEntry(path.join(output, "link"), "json", output)).toThrow("OUTSIDE");
    expect(() => reportEntry(output, "json", output)).toThrow("OUTSIDE");
  });
  it("安装失败也留下严格schema的非成功结果，不覆盖既有输出", async () => {
    const { root, context } = fixture();
    const options = {
      root,
      context,
      checkId: "static",
      output: ".ci-output/result",
      toolsDirectory: path.join(root, "missing"),
    };
    const result = await runCheck(options);
    expect(result.status).toBe("infrastructure_failed");
    expect(result.counts.executed).toBe(0);
    validateRecord("CheckResult", result);
    expect(read(path.join(root, ".ci-output/result/result.json"))).toEqual(result);
    await expect(runCheck(options)).rejects.toThrow("EXISTS");
    await expect(
      runCheck({ ...options, artifact: path.join(root, "missing"), output: ".ci-output/bad" }),
    ).rejects.toThrow("ARTIFACT_INVALID");
    await expect(runCheck({ ...options, output: "outside" })).rejects.toThrow("OUTPUT_OUTSIDE");
  });
  it("只公开经过hash核验的声明材料，脱敏后更新摘要", async () => {
    const { root, context } = fixture();
    const input = path.join(root, ".ci-output/input");
    const result = await runCheck({
      root,
      context,
      checkId: "static",
      output: input,
      toolsDirectory: path.join(root, "missing"),
    });
    const report = path.join(input, "log.txt");
    write(report, `Bearer ${"x".repeat(24)}`);
    result.reports.push(reportEntry(report, "diagnostic", input));
    write(path.join(input, "result.json"), result);
    write(path.join(input, "environment-dump.txt"), "never publish");
    const published = await publish({ root, input, output: ".ci-output/public" });
    const entry = published.reports.find((item) => item.path === "log.txt");
    expect(readFileSync(path.join(root, ".ci-output/public/reports/log.txt"), "utf8")).toBe(
      "[REDACTED]",
    );
    expect(entry.sha256).toBe(fileSha256(path.join(root, ".ci-output/public/reports/log.txt")));
    await expect(publish({ root, input, output: ".ci-output/public" })).rejects.toThrow("EXISTS");
    write(report, "modified");
    await expect(publish({ root, input, output: ".ci-output/modified" })).rejects.toThrow(
      "SOURCE_CHANGED",
    );
    expect(existsSync(path.join(root, ".ci-output/modified"))).toBe(false);
  });
  it("被拒绝的二进制诊断不会留在workflow可上传目录", async () => {
    const root = directory();
    const input = path.join(root, ".ci-output/input");
    const screenshot = path.join(input, "failure.png");
    const sentinel = "synthetic-private-sentinel-for-test";
    write(screenshot, sentinel);
    write(path.join(input, "quality.json"), {
      commands: [],
      observations: [{ reports: [{ path: screenshot, kind: "diagnostic" }] }],
    });
    await expect(
      publishQuality({ root, input, output: ".ci-output/public", sentinels: [sentinel] }),
    ).rejects.toThrow("CONTAINS_SECRET");
    expect(existsSync(path.join(root, ".ci-output/public"))).toBe(false);
  });
  it("质量报告也只公开本次显式证据", async () => {
    const root = directory();
    const input = path.join(root, ".ci-output/input");
    write(path.join(input, "quality.json"), { commands: [{ name: "scale" }], observations: [] });
    write(path.join(input, "scale.log"), "done");
    write(path.join(input, "measurement.json"), { count: 42 });
    const entries = await publishQuality({ root, input, output: ".ci-output/public" });
    expect(entries.map((entry) => entry.path)).toEqual([
      "reports/quality.json",
      "reports/measurement.json",
      "reports/scale.log",
    ]);
  });
});

describe("required 失败证据和平台 artifact ID", () => {
  it("依赖全部失败、没有一份结果交上来，仍有明确GateSummary", () => {
    const { root, context } = fixture();
    const { context: gateContext, summary } = required({
      root,
      output: ".ci-output/gate",
      base: context.baseSha,
      needs: { static: { result: "failure" } },
      env: {},
    });
    expect(summary.status).toBe("failed");
    const policy = read(path.join(root, "ci/policy.json"));
    expect(summary.missing).toEqual(expectedMembers(policy, gateContext.event).map(({ id }) => id));
    expect(read(path.join(root, ".ci-output/gate/summary.json"))).toEqual(summary);
    expect(read(path.join(root, ".ci-output/gate/context.json"))).toEqual(gateContext);
    expect(() => required({ root, output: ".ci-output/gate", needs: {}, env: {} })).toThrow(
      "EXISTS",
    );
  });
  it("计划中的schedule保持停用，保留期限和观察集合不能暗改", () => {
    const policy = read(path.join(repositoryRoot, "ci/quality-policy.json"));
    expect(validateQualityPolicy(policy)).toBe(policy);
    expect(policy.schedule.enabled).toBe(false);
    for (const value of [
      { ...policy, schemaVersion: 2 },
      { ...policy, defaultBranch: "other" },
      { ...policy, schedule: { ...policy.schedule, enabled: "true" } },
      { ...policy, checks: [] },
      { ...policy, brands: [] },
      { ...policy, retentionDays: { reports: 31, diagnostics: 7 } },
      { ...policy, securityFreshnessHours: 25 },
    ])
      expect(() => validateQualityPolicy(value)).toThrow();
  });
});

it("[ADR-0287] 放在 ARM 上的检查在 ARM 或应急退回的 x64 runner 上都能跑，别的检查只在 x64 上跑", () => {
  const policy = JSON.parse(readFileSync(path.join(repositoryRoot, "ci/policy.json"), "utf8"));
  const member = (id) => policy.checks.find((check) => check.id === id).members[0];
  for (const id of ["tooling", "security", "required"]) {
    expect(memberRunsOnHost(member(id), "linux", "arm64")).toBe(true);
    expect(memberRunsOnHost(member(id), "linux", "x64")).toBe(true);
    expect(memberRunsOnHost(member(id), "darwin", "arm64")).toBe(false);
    expect(memberRunsOnHost(member(id), "linux", "ia32")).toBe(false);
  }
  for (const id of ["static", "build", "tests"]) {
    expect(memberRunsOnHost(member(id), "linux", "x64")).toBe(true);
    expect(memberRunsOnHost(member(id), "linux", "arm64")).toBe(false);
  }
});
