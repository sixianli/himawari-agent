import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { gzipSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { expectedMembers, readJson, repositoryRoot } from "../../scripts/ci/contracts.mjs";
import {
  PACKED_LIMIT,
  packResult,
  reportsFromNeeds,
  unpackResult,
} from "../../scripts/ci/member-report.mjs";

const policy = readJson(path.join(repositoryRoot, "ci/policy.json"));
const LINUX_ARGUMENT_BYTES = 128 * 1024;
const result = (checkId = "security", matrixKey = "default") => ({
  schemaVersion: 1,
  checkId,
  matrixKey,
  repository: "sixianli/himawari-agent",
  event: "workflow_dispatch",
  runId: "50918075126",
  attempt: 1,
  testedSha: "a".repeat(40),
  headSha: "b".repeat(40),
  baseSha: "c".repeat(40),
  policySha256: "d".repeat(64),
  toolchainSha256: "e".repeat(64),
  initialization: false,
  toolchain: {
    node: "22.22.3",
    npm: "11.8.0",
    os: "linux",
    arch: "arm64",
    abi: "127",
    runnerImage: "20261214.1",
  },
  status: "passed",
  exitCode: 0,
  durationMs: 1234,
  retryCount: 0,
  counts: { files: 1, executed: 2, passed: 2, failed: 0, skipped: 0 },
  projects: [],
  reports: [{ path: "tests.json", kind: "json", bytes: 2, sha256: "f".repeat(64) }],
  artifacts: [],
});
const oversized = () => ({
  ...result(),
  reports: Array.from({ length: 200 }, (_, index) => ({
    path: `${index}.json`,
    kind: "json",
    bytes: 2,
    sha256: randomBytes(32).toString("hex"),
  })),
});

describe("检查结果作为作业输出交给汇总作业 [I-261222-lc80]", () => {
  let directory;
  beforeEach(() => {
    directory = mkdtempSync(path.join(os.tmpdir(), "ci-member-report-"));
  });
  afterEach(() => rmSync(directory, { recursive: true, force: true }));

  const handOver = (value, key = "default") => {
    writeFileSync(path.join(directory, "result.json"), JSON.stringify(value));
    return spawnSync(
      process.execPath,
      ["scripts/ci/member-report.mjs", "--from", directory, "--output-key", key],
      {
        cwd: repositoryRoot,
        encoding: "utf8",
        env: { ...process.env, GITHUB_OUTPUT: path.join(directory, "output") },
      },
    );
  };

  it("命令行把结果写成一行作业输出，汇总作业原样取回", () => {
    const value = result();
    expect(handOver(value)).toMatchObject({ status: 0, stderr: "" });
    const [line, rest] = readFileSync(path.join(directory, "output"), "utf8").split("\n");
    expect(rest).toBe("");
    const packed = line.slice("default=".length);
    expect(line.startsWith("default=")).toBe(true);
    expect(
      reportsFromNeeds({ security: { result: "success", outputs: { default: packed } } }, policy),
    ).toEqual([{ source: "security/default", result: value }]);
  });

  it("没交上来的成员不冒充有结果，策略里没有的检查和成员一律不收", () => {
    const packed = packResult(result());
    expect(
      reportsFromNeeds(
        {
          security: { result: "failure", outputs: { default: "" } },
          static: { result: "skipped", outputs: {} },
          tooling: { result: "success", outputs: { other: packed } },
          build: { result: "success", outputs: { archive: "a".repeat(64) } },
          unknown: { result: "success", outputs: { default: packed } },
        },
        policy,
      ),
    ).toEqual([]);
    expect(reportsFromNeeds({}, policy)).toEqual([]);
  });

  it.each([
    ["不是 base64", "不是结果"],
    ["不是压缩内容", Buffer.from("plain").toString("base64")],
    ["压缩的不是 JSON", gzipSync("not json").toString("base64")],
    ["只剩半截", packResult(result()).slice(0, 40)],
  ])("%s 的输出当成坏结果拒绝，不当成没交", (_name, packed) => {
    expect(() => unpackResult(packed)).toThrow("CI_REPORT_UNREADABLE");
  });

  it("结果不合格式或太大时交接步骤失败，不写输出", () => {
    const invalid = handOver({ ...result(), status: "maybe" });
    expect(invalid.status).toBe(1);
    const large = handOver(oversized());
    expect(large.status).toBe(1);
    expect(large.stderr).toMatch(/^CI_REPORT_TOO_LARGE bytes=\d+ limit=8192\n$/u);
    expect(() => readFileSync(path.join(directory, "output"))).toThrow("ENOENT");
    expect(handOver(result(), "Not A Key").status).toBe(1);
  });

  it("每个成员都顶到上限，合起来仍放得进 Linux 一个环境变量", () => {
    const members = expectedMembers(policy, "workflow_dispatch").length;
    expect(members * PACKED_LIMIT).toBeLessThan(LINUX_ARGUMENT_BYTES);
  });
});
