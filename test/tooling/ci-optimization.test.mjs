import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import {
  jobCondition,
  REQUIRED_GATE_COMMAND,
  REQUIRED_NAME,
  REQUIRED_UNLESS_DRAFT,
} from "../../scripts/ci/check-policy.mjs";
import { githubExpression } from "../../scripts/ci/contracts.mjs";
import { gateLock } from "../../scripts/ci/install-gate-dependencies.mjs";
import { isRetriedCheckout } from "../../scripts/ci/job-budgets.mjs";

const usesGitHubCache = (step) => /^actions\/cache[@/]/u.test(step.uses ?? "");

const lock = JSON.parse(readFileSync("package-lock.json", "utf8"));
describe("CI 最小依赖安装", () => {
  it("保留锁文件中的版本和完整性，只安装报告校验依赖", () => {
    const result = gateLock(lock);
    expect(Object.keys(result.manifest.dependencies).sort()).toEqual(["ajv", "typescript", "yaml"]);
    expect(Object.keys(result.lock.packages).length).toBeLessThan(15);
    for (const [location, entry] of Object.entries(result.lock.packages)) {
      if (location) expect(entry).toEqual(lock.packages[location]);
    }
    expect(result.lock.packages["node_modules/better-sqlite3"]).toBeUndefined();
    expect(result.lock.packages["node_modules/ajv/node_modules/fast-uri"]).toBeDefined();
  });
  it.each(["hasInstallScript", "link"])("拒绝需要额外执行的依赖：%s", (field) => {
    const value = structuredClone(lock);
    value.packages["node_modules/ajv"][field] = true;
    expect(() => gateLock(value)).toThrow("GATE_DEPENDENCY_UNSAFE");
  });
  it("拒绝缺失的传递依赖", () => {
    const value = structuredClone(lock);
    delete value.packages["node_modules/json-schema-traverse"];
    expect(() => gateLock(value)).toThrow("GATE_DEPENDENCY_MISSING");
  });
});
it("CI 只从 GitHub 缓存取下载好的东西、只装最小汇总依赖，作业之间不传构建包", () => {
  const workflow = parse(readFileSync(".github/workflows/ci.yml", "utf8"));
  expect(Object.keys(workflow.on).sort()).toEqual(["pull_request", "workflow_dispatch"]);
  expect(
    workflow.jobs.required.steps.some((s) => s.run?.includes("install-gate-dependencies.mjs")),
  ).toBe(true);
  expect(
    workflow.jobs.required.steps.some((s) => s.run?.includes("install-dependencies.mjs")),
  ).toBe(false);
  for (const job of Object.values(workflow.jobs))
    for (const step of job.steps.filter(usesGitHubCache)) {
      expect(step.uses).toMatch(/^actions\/cache\/restore@[0-9a-f]{40}$/u);
      expect(downloadCaches[step.with.key.split("-v1-")[0]]).toBe(step.with.path);
    }
});

const downloadCaches = {
  "ci-tools": "~/.cache/himawari-ci/downloads",
  "ci-deps": "~/.cache/himawari-ci/npm\n~/.cache/himawari-ci/native\n.ci-output/browsers\n",
  "ci-apt": "~/.cache/himawari-ci/apt",
  "embedding-model": ".ci-output/embedding-state",
};

describe("依赖、工具和浏览器的下载缓存", () => {
  const ci = parse(readFileSync(".github/workflows/ci.yml", "utf8"));
  const warm = parse(readFileSync(".github/workflows/ci-cache.yml", "utf8"));
  const restores = (job) =>
    job.steps.filter((step) => step.uses?.startsWith("actions/cache/restore@"));
  const cacheKind = (step) => step.with.key.split("-v1-")[0];

  it("PR 上的作业只读不写：装工具的作业都先取工具缓存，装依赖的作业再取依赖缓存，装 Ubuntu 软件包的作业再取软件包缓存", () => {
    for (const [id, job] of Object.entries(ci.jobs)) {
      const runs = job.steps.map((step) => step.run ?? "");
      const kinds = restores(job).map(cacheKind);
      const installsTools = runs.some((run) => run.includes("install-tools.mjs"));
      const installsDependencies = runs.some((run) => run.includes("install-dependencies.mjs"));
      const installsPackages = runs.some((run) =>
        run.includes(
          'prepare-hosted.sh "$PWD/.ci-output/tools/bin/node" "$HOME/.cache/himawari-ci/apt"',
        ),
      );
      expect(installsPackages, id).toBe(runs.some((run) => run.includes("prepare-hosted.sh")));
      const buildsEmbeddingModel = runs.some((run) => run.includes("ensure-model.sh"));
      expect([id, kinds]).toEqual([
        id,
        [
          ...(installsTools ? ["ci-tools"] : []),
          ...(installsDependencies ? ["ci-deps"] : []),
          ...(installsPackages ? ["ci-apt"] : []),
          ...(buildsEmbeddingModel ? ["embedding-model"] : []),
        ],
      ]);
      const firstInstall = runs.findIndex((run) => run.includes("install-tools.mjs"));
      for (const step of restores(job)) expect(job.steps.indexOf(step)).toBeLessThan(firstInstall);
    }
  });

  it("只有 main 写缓存：预热工作流只在 main 推送和手动触发时跑，并且作业限定 main", () => {
    expect(Object.keys(warm.on).sort()).toEqual(["push", "workflow_dispatch"]);
    expect(warm.on.push.branches).toEqual(["main"]);
    expect(warm.permissions).toEqual({ contents: "read" });
    expect(warm.jobs.warm.if).toBe(githubExpression("github.ref == 'refs/heads/main'"));
    expect(warm.jobs.warm.strategy.matrix.include.map((entry) => entry.runner).sort()).toEqual([
      "ubuntu-24.04",
      "ubuntu-24.04-arm",
    ]);
  });

  it("预热和取用用同一组路径和键，键里带锁文件摘要和周号，换锁文件或过一周就存新的一份", () => {
    const saves = warm.jobs.warm.steps.filter((step) =>
      step.uses?.startsWith("actions/cache/save@"),
    );
    expect(saves.map(cacheKind).sort()).toEqual([
      "ci-apt",
      "ci-deps",
      "ci-tools",
      "embedding-model",
    ]);
    for (const save of saves.filter((step) => cacheKind(step) !== "embedding-model")) {
      expect(save.with.path).toBe(downloadCaches[cacheKind(save)]);
      expect(save.with.key).toMatch(
        cacheKind(save) === "ci-apt"
          ? /hashFiles\('scripts\/ci\/prepare-hosted\.sh', 'scripts\/ci\/saved-packages\.sh'\)/u
          : /hashFiles\([^)]*'ci\/toolchain-lock\.json'[^)]*\)/u,
      );
      expect(save.with.key.endsWith(githubExpression("steps.week.outputs.week"))).toBe(true);
      for (const job of Object.values(ci.jobs))
        for (const restore of restores(job).filter((step) => cacheKind(step) === cacheKind(save))) {
          expect(restore.with.key).toBe(save.with.key);
          expect(save.with.key.startsWith(restore.with["restore-keys"])).toBe(true);
        }
    }
    expect(saves.find((step) => cacheKind(step) === "ci-deps").with.key).toContain(
      "package-lock.json",
    );
    expect(saves.find((step) => cacheKind(step) === "ci-deps").with.key).toContain(
      "scripts/ci/install-dependencies.mjs",
    );
  });

  it("记忆评测用的本机向量模型只在 ARM 机器上做、只给 ARM 上的 tooling 取：键跟着模型来源变，不带周号", () => {
    const save = warm.jobs.warm.steps.find(
      (step) =>
        step.uses?.startsWith("actions/cache/save@") && cacheKind(step) === "embedding-model",
    );
    expect(save.if).toContain("matrix.runner == 'ubuntu-24.04-arm'");
    expect(save.with.path).toBe(downloadCaches["embedding-model"]);
    expect(save.with.key).toContain("hashFiles('scripts/embedding-models/build-artifact.py')");
    expect(save.with.key).not.toContain("week");
    const takers = Object.entries(ci.jobs).filter(([, job]) =>
      restores(job).some((step) => cacheKind(step) === "embedding-model"),
    );
    expect(takers.map(([id]) => id)).toEqual(["tooling"]);
    expect(new Set(ci.jobs.tooling.strategy.matrix.include.map(({ runner }) => runner))).toEqual(
      new Set(["ubuntu-24.04-arm"]),
    );
    for (const [, job] of takers)
      for (const restore of restores(job).filter((step) => cacheKind(step) === "embedding-model"))
        expect(restore.with.key).toBe(save.with.key);
  });

  it("取回的东西照样逐个核对：工具按锁文件摘要、npm 包按锁文件完整性校验，都不跳过", () => {
    for (const job of Object.values(ci.jobs)) {
      const runs = job.steps.map((step) => step.run ?? "");
      if (runs.some((run) => run.includes("install-dependencies.mjs")))
        expect(runs.find((run) => run.includes("install-dependencies.mjs"))).toContain(
          "--cache runner",
        );
    }
    const download = readFileSync("scripts/ci/verified-download.mjs", "utf8");
    expect(download).toContain("sha256Of(bytes) !== sha256");
    expect(readFileSync("scripts/ci/install-dependencies.mjs", "utf8")).toContain('"ci"');
  });
});

it("质量工作流不用 GitHub 缓存，所有工作流都不上传或下载 GitHub 产物", () => {
  for (const uses of ["actions/cache@x", "actions/cache/restore@x", "actions/cache/save@x"])
    expect(usesGitHubCache({ uses })).toBe(true);
  for (const uses of ["actions/checkout@x", "actions/cachet@x", undefined])
    expect(usesGitHubCache({ uses })).toBe(false);
  for (const name of ["ci.yml", "quality.yml"]) {
    const workflow = parse(readFileSync(`.github/workflows/${name}`, "utf8"));
    const steps = Object.values(workflow.jobs).flatMap((job) => job.steps ?? []);
    if (name !== "ci.yml") expect(steps.filter(usesGitHubCache)).toEqual([]);
    expect(steps.filter((s) => /artifact/u.test(s.uses ?? ""))).toEqual([]);
    expect(steps.filter((s) => s.run?.includes("ci-summary.mjs")).length).toBeGreaterThan(0);
  }
});

it("[I-93] 没有哪个工作流的作业调用另一个工作流，所以不会因为调用方给的权限不够而整轮起不来", () => {
  const calls = (sources) =>
    Object.entries(sources).flatMap(([name, source]) =>
      Object.entries(parse(source).jobs)
        .filter(([, job]) => job.uses !== undefined)
        .map(([id]) => `${name}/${id}`),
    );
  const directory = ".github/workflows";
  const names = readdirSync(directory).filter((name) => /\.ya?ml$/u.test(name));
  expect(names).toContain("ci.yml");
  expect(
    calls(
      Object.fromEntries(
        names.map((name) => [name, readFileSync(path.join(directory, name), "utf8")]),
      ),
    ),
  ).toEqual([]);
  expect(
    calls({
      "main.yml":
        "on: push\njobs:\n  plan:\n    runs-on: ubuntu-24.04\n    steps: []\n  full:\n    uses: ./.github/workflows/ci.yml\n",
    }),
  ).toEqual(["main.yml/full"]);
});

it("[I-261222-lc80] 结果作为作业输出交给汇总作业，不经过会被清掉的缓存", () => {
  const workflow = parse(readFileSync(".github/workflows/ci.yml", "utf8"));
  expect(
    workflow.jobs.required.steps
      .filter(usesGitHubCache)
      .map(({ with: { key } }) => key.split("-v1-")[0]),
  ).toEqual(["ci-tools"]);
  const gate = workflow.jobs.required.steps.filter((step) => step.env?.CI_NEEDS);
  expect(gate.map((step) => step.run)).toEqual([REQUIRED_GATE_COMMAND]);
  for (const job of Object.values(workflow.jobs)) {
    expect(JSON.stringify(job.permissions ?? {})).not.toContain("write");
    for (const step of job.steps ?? [])
      expect(step.uses ?? "").not.toContain("actions/download-artifact");
  }
});

describe("草稿和被取消的运行不占 runner", () => {
  const workflow = parse(readFileSync(".github/workflows/ci.yml", "utf8"));
  const entry = workflow.jobs.required.steps[0];
  const runEntry = (env) => {
    const directory = mkdtempSync(path.join(tmpdir(), "ci-entry-"));
    const output = path.join(directory, "output");
    writeFileSync(output, "");
    const { status, stdout } = spawnSync(
      "bash",
      ["--noprofile", "--norc", "-e", "-o", "pipefail", "-c", entry.run],
      { encoding: "utf8", env: { PATH: process.env.PATH, GITHUB_OUTPUT: output, ...env } },
    );
    const written = readFileSync(output, "utf8");
    rmSync(directory, { recursive: true });
    return { status, stdout, output: written };
  };
  it("汇总作业第一步就认出草稿、判被取消的运行失败，排在检出和装工具之前", () => {
    expect(entry.id).toBe("entry");
    expect(entry.uses).toBeUndefined();
    expect(workflow.on.pull_request.types).not.toContain("edited");
    const policy = JSON.parse(readFileSync("ci/policy.json", "utf8"));
    for (const check of policy.checks.filter(({ id }) => id !== "required")) {
      const condition = jobCondition(policy, check);
      expect(condition).toContain("github.event.pull_request.draft != true");
      expect(workflow.jobs[check.id].if).toBe(githubExpression(condition));
    }
  });
  it.each([
    [{ CI_DRAFT: "true", CI_CANCELLED: "false" }, 0, "CI_DRAFT_SKIPPED", "draft=true\n"],
    [{ CI_DRAFT: "true", CI_CANCELLED: "true" }, 0, "CI_DRAFT_SKIPPED", "draft=true\n"],
    [{ CI_DRAFT: "false", CI_CANCELLED: "true" }, 1, "CI_UPSTREAM_CANCELLED", ""],
    [{ CI_DRAFT: "", CI_CANCELLED: "false" }, 1, "CI_DRAFT_UNKNOWN", ""],
    [{ CI_DRAFT: "false", CI_CANCELLED: "" }, 1, "CI_UPSTREAM_CANCELLED", ""],
    [{ CI_DRAFT: "false", CI_CANCELLED: "false" }, 0, "", ""],
  ])("入口检查 %j 退出 %i", (env, status, marker, output) => {
    const result = runEntry(env);
    expect(result.status).toBe(status);
    expect(result.output).toBe(output);
    if (marker) expect(result.stdout).toContain(marker);
    else expect(result.stdout).toBe("");
  });
  it("草稿那一轮不红；汇总作业的名字是写死的，跳过时 GitHub 也认得出它是哪一项", () => {
    const { name, steps } = workflow.jobs.required;
    expect(name).toBe(REQUIRED_NAME);
    expect(name).toBe("ci/required");
    const afterEntry = steps.filter(
      (_, index) => index > 0 && !isRetriedCheckout(steps, index - 1),
    );
    expect(afterEntry).toHaveLength(steps.length - 2);
    expect(afterEntry.map((step) => step.if)).toEqual(afterEntry.map(() => REQUIRED_UNLESS_DRAFT));
  });
});

it("PR 手续的提前提醒只提示不拦，红了也不算进 PR 复盘的次数", () => {
  const workflow = parse(
    readFileSync(
      path.join(import.meta.dirname, "../../.github/workflows/pr-paperwork.yml"),
      "utf8",
    ),
  );
  expect(Object.keys(workflow.on)).toEqual(["pull_request"]);
  const jobs = Object.values(workflow.jobs);
  expect(jobs.length).toBeGreaterThan(0);
  for (const job of jobs) expect(job["continue-on-error"]).toBe(true);
  const ci = readFileSync(path.join(import.meta.dirname, "../../.github/workflows/ci.yml"), "utf8");
  for (const script of [
    "scripts/check-incident-runs.mjs",
    "scripts/check-pr-reflection.mjs",
    "scripts/check-pr-safety.mjs",
    "scripts/check-pr-as-user.mjs",
  ])
    expect(ci).toContain(script);
});
