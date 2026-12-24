import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { githubExpression, repositoryRoot } from "../../scripts/ci/contracts.mjs";

const read = (file) => readFileSync(path.join(repositoryRoot, file), "utf8");
const { on, jobs } = parse(read(".github/workflows/testflight-trial.yml"));
const runs = (job) => job.steps.map((step) => step.run ?? "").join("\n");
const commit = "a".repeat(40);

function pick({ asked = commit, branches = "claude/trial", latest = "515" } = {}) {
  const directory = mkdtempSync(path.join(tmpdir(), "trial-pick-"));
  const output = path.join(directory, "output");
  writeFileSync(output, "");
  writeFileSync(
    path.join(directory, "gh"),
    `#!/bin/bash\ncase "$2" in\n*branches-where-head) echo "${branches}" ;;\n*testflight.yml/runs*) echo "${latest}" ;;\n*) exit 9 ;;\nesac\n`,
    { mode: 0o755 },
  );
  const result = spawnSync("bash", ["-eo", "pipefail", "-c", jobs.pick.steps[0].run], {
    encoding: "utf8",
    env: {
      PATH: `${directory}:${process.env.PATH}`,
      GITHUB_REPOSITORY: "owner/repo",
      GITHUB_OUTPUT: output,
      GITHUB_STEP_SUMMARY: path.join(directory, "summary"),
      COMMIT: asked,
      TRIAL: "3",
    },
  });
  return { status: result.status, output: readFileSync(output, "utf8") };
}

describe("TestFlight 试验包", () => {
  it("只能在 main 上手动触发", () => {
    expect(Object.keys(on)).toEqual(["workflow_dispatch"]);
    expect(jobs.pick.if).toContain("github.ref == 'refs/heads/main'");
    expect(jobs.archive.needs).toBe("pick");
    expect(jobs.upload.needs).toEqual(["pick", "archive"]);
    expect(jobs.installable.needs).toEqual(["pick", "upload"]);
  });

  it("build 号比上一个正式包大、比下一个小，早上的正式包照样能盖过它", () => {
    expect(pick()).toEqual({ status: 0, output: `commit=${commit}\nbuild=515.3\n` });
  });

  it.each([
    ["不是完整编号", { asked: "main" }],
    ["不在本仓库任何分支上，例如别人复刻里的提交", { branches: "" }],
    ["读不到上一个正式包的编号", { latest: "null" }],
  ])("%s时停下，不出包", (_label, input) => {
    expect(pick(input)).toEqual({ status: 1, output: "" });
  });

  it("编译试验分支的作业拿不到签名密钥", () => {
    expect(jobs.archive.steps[0].with.ref).toBe(githubExpression("needs.pick.outputs.commit"));
    expect(jobs.archive.environment).toBeUndefined();
    expect(JSON.stringify(jobs.archive)).not.toContain("secrets.");
  });

  it("拿得到密钥的作业只用 main 上的脚本，不取试验分支的代码", () => {
    for (const job of [jobs.upload, jobs.installable]) {
      expect(job.environment).toBe("testflight");
      expect(job.steps[0].with.ref).toBeUndefined();
      expect(JSON.stringify(job)).not.toContain("outputs.commit");
    }
    expect(runs(jobs.upload)).toContain("clients/apple/scripts/testflight.sh upload-archive");
    expect(runs(jobs.upload)).not.toMatch(/xcodebuild|npm /u);
  });

  it("上传现成归档前核对权限和 build 号，不重新编译", () => {
    const body = /upload_existing_archive\(\) \{([^}]*)\}/su.exec(
      read("clients/apple/scripts/testflight.sh"),
    )[1];
    expect(body).not.toMatch(/archive_app|xcode_archive/u);
    const order = ["check_entitlements", "check_archive_version", "write_key", "export_and_upload"];
    const at = order.map((name) => body.indexOf(name));
    expect(at.every((index) => index >= 0)).toBe(true);
    expect(at).toEqual([...at].sort((one, other) => one - other));
  });
});
