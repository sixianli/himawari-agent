import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { repositoryRoot } from "../../scripts/ci/contracts.mjs";
import {
  ANSWER_MS_LIMITS,
  acceptanceProblems,
  builtArtifact,
  REQUIRED_SCENARIOS,
} from "../../scripts/ci/release-walkthrough.mjs";

const read = (relative) => readFileSync(path.join(repositoryRoot, relative), "utf8");
const workflow = parse(read(".github/workflows/release-walkthrough.yml"));
const ARTIFACT = "a".repeat(64);

function record({ sha = ARTIFACT, statuses = {}, answerMs = {} } = {}) {
  const timings = { "accept-run-command": 5721, "accept-unrelated-no-memory": 1223, ...answerMs };
  return {
    schema: "himawari-browser-acceptance.v1",
    artifactSha256: sha,
    results: REQUIRED_SCENARIOS.map((scenario) => ({
      scenario,
      status: Object.hasOwn(statuses, scenario) ? statuses[scenario] : "passed",
      ...(timings[scenario] === undefined || timings[scenario] === null
        ? {}
        : { answerMs: timings[scenario] }),
    })),
  };
}

describe("发布走查在合并后单独跑，不在上线路径上", () => {
  it("每个必需场景都通过、用时在限内、走的是这次构建出的安装包时才算通过", () => {
    expect(acceptanceProblems(record(), ARTIFACT)).toEqual([]);
  });

  it("走的是别的安装包、有场景没过或没跑、该计时的没计时或太慢，都不算通过", () => {
    expect(acceptanceProblems(record({ sha: "b".repeat(64) }), ARTIFACT)[0]).toMatch(
      /^WALKTHROUGH_OTHER_ARTIFACT /,
    );
    expect(
      acceptanceProblems(record({ statuses: { "accept-search-toggle": "failed" } }), ARTIFACT),
    ).toEqual(['WALKTHROUGH_NOT_PASSED accept-search-toggle ["failed"]']);
    const missing = record();
    missing.results = missing.results.filter((item) => item.scenario !== "accept-memory-page");
    expect(acceptanceProblems(missing, ARTIFACT)).toEqual([
      "WALKTHROUGH_NOT_PASSED accept-memory-page null",
    ]);
    for (const [scenario, limit] of Object.entries(ANSWER_MS_LIMITS)) {
      expect(acceptanceProblems(record({ answerMs: { [scenario]: limit + 1 } }), ARTIFACT)).toEqual(
        [`WALKTHROUGH_TOO_SLOW ${scenario} answerMs=${limit + 1} limit=${limit}`],
      );
      expect(acceptanceProblems(record({ answerMs: { [scenario]: null } }), ARTIFACT)).toEqual([
        `WALKTHROUGH_UNTIMED ${scenario}`,
      ]);
    }
    expect(acceptanceProblems({ ...record(), schema: "other" }, ARTIFACT)).toEqual([
      "WALKTHROUGH_SCHEMA other",
    ]);
  });

  it("只用通过了的那次构建的唯一一个安装包", () => {
    const directory = mkdtempSync(path.join(tmpdir(), "walkthrough-build-"));
    mkdirSync(path.join(directory, "artifacts"));
    writeFileSync(path.join(directory, "artifacts/linux.tar.gz"), "archive");
    const write = (result) =>
      writeFileSync(path.join(directory, "result.json"), JSON.stringify(result));
    write({ checkId: "build", status: "passed", artifacts: [{ path: "artifacts/linux.tar.gz" }] });
    expect(builtArtifact(directory)).toMatch(/artifacts\/linux\.tar\.gz$/u);
    write({ checkId: "build", status: "failed", artifacts: [{ path: "artifacts/linux.tar.gz" }] });
    expect(() => builtArtifact(directory)).toThrow("WALKTHROUGH_BUILD_NOT_PASSED");
    write({ checkId: "build", status: "passed", artifacts: [] });
    expect(() => builtArtifact(directory)).toThrow("WALKTHROUGH_BUILD_NOT_PASSED");
  });

  it("main 每次推送都跑，也能手动触发，PR 上不跑", () => {
    expect(Object.keys(workflow.on).sort()).toEqual(["push", "workflow_dispatch"]);
    expect(workflow.on.push.branches).toEqual(["main"]);
    expect(workflow.permissions).toEqual({ contents: "read" });
  });

  it("在免费的标准 Linux 机器上先准备沙箱和浏览器、构建，再不重试地走查", () => {
    const job = workflow.jobs.run;
    expect(job["runs-on"]).toBe("ubuntu-24.04");
    const runs = job.steps.map((step) => String(step.run ?? ""));
    const prepare = runs.findIndex((run) =>
      run.startsWith("sudo bash scripts/ci/prepare-hosted.sh "),
    );
    const browser = runs.findIndex((run) => run.includes("playwright/cli.js install chromium"));
    const build = runs.findIndex((run) => run.includes("scripts/ci/run.mjs --check build"));
    const walk = runs.findIndex((run) => run.includes("scripts/ci/release-walkthrough.mjs"));
    expect(prepare).toBeGreaterThanOrEqual(0);
    expect(browser).toBeGreaterThan(prepare);
    expect(build).toBeGreaterThan(browser);
    expect(walk).toBeGreaterThan(build);
    expect(read("scripts/ci/release-walkthrough.mjs")).toContain('"--retry",\n      "0"');
  });

  it("main 上失败时在上次通过以来合进 main 的每个 PR 上留言请它认领", () => {
    const claim = workflow.jobs.claim;
    expect(claim.needs).toBe("run");
    expect(claim.if).toContain("failure()");
    expect(claim.if).toContain("refs/heads/main");
    expect(claim.steps.at(-1).run).toBe(
      "node scripts/ci/main-claim.mjs release-walkthrough.yml walkthrough release-walkthrough/run",
    );
  });

  it("static 检查用 actionlint 检查这个工作流", () => {
    expect(read("scripts/ci/run.mjs")).toContain('".github/workflows/release-walkthrough.yml"');
  });

  it("出包和上线都不再跑走查、不再要求走查记录", () => {
    expect(read("scripts/delivery-mode/make-packet.py")).not.toMatch(/walkthrough/u);
    expect(read("scripts/delivery-mode/deploy.sh")).not.toMatch(/browser-acceptance|walkthrough/u);
  });
});
