import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { repositoryRoot } from "../../scripts/ci/contracts.mjs";

const realSiteTests = [
  {
    file: "test/integration/browser-tool-real-sites.test.ts",
    project: "qualification-browser-real-sites",
  },
  {
    file: "test/integration/browser-vault.test.ts",
    project: "qualification-browser-vault-real-sites",
  },
  {
    file: "test/integration/web-fetch-real-sites.test.ts",
    project: "qualification-web-fetch-real-sites",
  },
  {
    file: "test/integration/service-logos-real-sites.test.ts",
    project: "qualification-service-logos-real-sites",
  },
];
const read = (relative) => readFileSync(path.join(repositoryRoot, relative), "utf8");
const workflow = parse(read(".github/workflows/real-sites.yml"));
const policy = JSON.parse(read("ci/policy.json"));

const sourceOf = (imported) =>
  existsSync(path.join(repositoryRoot, imported)) ? imported : imported.replace(/\.js$/u, ".ts");
const usedDirectly = (file) => {
  const source = read(file);
  const imports = [...source.matchAll(/from "(\.[^"]+)"/gu)].map(([, target]) =>
    sourceOf(path.posix.join(path.posix.dirname(file), target)),
  );
  const named = [...source.matchAll(/"((?:apps|packages|test|scripts)\/[^"]+\.[a-z]+)"/gu)].map(
    ([, target]) => target,
  );
  return [...imports, ...named];
};
const harness = "test/fixtures/browser-tool-harness.ts";

describe("访问真实外网的浏览器工具测试", () => {
  it("不进 PR 的合并门槛：从 integration 排除，单独登记成自己的项目", () => {
    const integration = policy.testProjects.find((entry) => entry.id === "integration");
    for (const { file, project } of realSiteTests) {
      expect(integration.exclude).toContain(file);
      expect(policy.registeredTests.find((entry) => entry.path === file)).toMatchObject({
        kind: "qualification",
        project,
        allowedModifiers: [],
      });
    }
  });

  it("main 每次推送都跑，可以手动触发", () => {
    expect(Object.keys(workflow.on).sort()).toEqual(["pull_request", "push", "workflow_dispatch"]);
    expect(workflow.on.push.branches).toEqual(["main"]);
    expect(workflow.on.push.paths).toBeUndefined();
    expect(workflow.permissions).toEqual({ contents: "read" });
  });

  it("PR 改到这些测试、它们的夹具，或者夹具直接用到的产品文件时，合并前就在 PR 上跑一遍；草稿不跑", () => {
    const { types, paths } = workflow.on.pull_request;
    expect(types).toEqual(["opened", "synchronize", "reopened", "ready_for_review"]);
    expect(workflow.jobs.run.if).toMatch(
      /^\$\{\{ github\.event_name != 'pull_request' \|\| github\.event\.pull_request\.draft != true \}\}$/u,
    );
    const files = realSiteTests.map(({ file }) => file);
    const used = [...files, harness].flatMap((file) => [file, ...usedDirectly(file)]);
    expect(used).toContain("apps/agent-service/src/production-browser-tools.ts");
    expect(used).toContain("packages/runtime-sandbox/computer-image/himawari-browser.mjs");
    expect(paths).toEqual(
      [...new Set([".github/workflows/real-sites.yml", ...used])].sort((a, b) => (a < b ? -1 : 1)),
    );
    for (const file of paths) expect(existsSync(path.join(repositoryRoot, file)), file).toBe(true);
  });

  it("PR 上的一轮不顶掉 main 上的，也不顶掉别的 PR 的", () => {
    expect(workflow.concurrency.group).toMatch(
      /^real-sites-\$\{\{ github\.event\.pull_request\.number \|\| github\.ref \}\}-/u,
    );
  });

  it("在免费的标准 Linux 机器上先准备沙箱和浏览器，再不重试地跑这个项目", () => {
    const job = workflow.jobs.run;
    expect(job["runs-on"]).toBe("ubuntu-24.04");
    const runs = job.steps.map((step) => String(step.run ?? ""));
    const prepare = runs.findIndex((run) =>
      run.startsWith("sudo bash scripts/ci/prepare-hosted.sh "),
    );
    const browser = runs.findIndex((run) => run.includes("playwright/cli.js install"));
    const test = runs.findIndex((run) => run.includes("--project qualification-browser"));
    expect(prepare).toBeGreaterThanOrEqual(0);
    expect(browser).toBeGreaterThan(prepare);
    expect(test).toBeGreaterThan(browser);
    for (const { project } of realSiteTests) expect(runs[test]).toContain(`--project ${project}`);
    expect(runs[test]).toContain("--retry 0");
  });

  it("static 检查用 actionlint 检查这个工作流", () => {
    expect(read("scripts/ci/run.mjs")).toContain('".github/workflows/real-sites.yml"');
  });

  it("main 上失败时在上次通过以来合进 main 的每个 PR 上留言请它认领", () => {
    const claim = workflow.jobs.claim;
    expect(claim.needs).toBe("run");
    expect(claim.if).toContain("failure()");
    expect(claim.if).toContain("github.event_name == 'push'");
    expect(claim.if).toContain("refs/heads/main");
    expect(claim["runs-on"]).toBe("ubuntu-24.04");
    expect(claim.permissions).toEqual({
      contents: "read",
      actions: "read",
      "pull-requests": "write",
    });
    expect(claim.steps.at(-1).run).toBe(
      "node scripts/ci/main-claim.mjs real-sites.yml any real-sites/run",
    );
  });
});
