import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parse } from "yaml";
import { repositoryRoot } from "../../scripts/ci/contracts.mjs";
import { DEPLOY_JOB, DEPLOY_STEP } from "../../scripts/delivery-mode/deploy-brake.mjs";

const script = path.join(repositoryRoot, "scripts/delivery-mode/deploy-brake.mjs");
const brakeStep = parse(
  readFileSync(path.join(repositoryRoot, ".github/workflows/deploy-production.yml"), "utf8"),
).jobs.deploy.steps.find((step) => step.id === "brake");
const servers = [];
const directories = [];

afterEach(() => {
  for (const server of servers.splice(0)) server.close();
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

function deployRun(id, deployStep) {
  return {
    run: {
      id,
      conclusion: deployStep === "braked" ? "success" : (deployStep ?? "skipped"),
      html_url: `https://example.invalid/runs/${id}`,
    },
    jobs: [
      {
        name: DEPLOY_JOB,
        steps: [
          { name: "确定要上线的提交", conclusion: "success" },
          ...(deployStep
            ? [{ name: DEPLOY_STEP, conclusion: deployStep === "braked" ? "skipped" : deployStep }]
            : []),
        ],
      },
    ],
  };
}

async function github(runs, { broken = false, refusedFirst = 0 } = {}) {
  let left = refusedFirst;
  const server = createServer((request, response) => {
    if (left > 0) {
      left -= 1;
      response.writeHead(403, {
        "x-ratelimit-remaining": "0",
        "x-ratelimit-reset": String(Math.floor(Date.now() / 1000) + 1),
      });
      response.end(JSON.stringify({ message: "API rate limit exceeded for installation." }));
      return;
    }
    if (broken) {
      response.statusCode = 503;
      response.end("{}");
      return;
    }
    const url = new URL(request.url, "http://127.0.0.1");
    response.setHeader("content-type", "application/json");
    if (url.pathname === "/repos/owner/name/actions/workflows/deploy-production.yml/runs") {
      const asked = url.searchParams.get("status");
      const listed = runs.map(({ run }) => ({ status: "completed", ...run }));
      response.end(
        JSON.stringify({ workflow_runs: listed.filter((run) => !asked || run.status === asked) }),
      );
      return;
    }
    const jobs = url.pathname.match(/^\/repos\/owner\/name\/actions\/runs\/(\d+)\/jobs$/);
    const found = jobs && runs.find((entry) => String(entry.run.id) === jobs[1]);
    if (found) {
      response.end(JSON.stringify({ jobs: found.jobs }));
      return;
    }
    response.statusCode = 500;
    response.end("{}");
  });
  servers.push(server);
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  return `http://127.0.0.1:${server.address().port}`;
}

function brake(api) {
  const directory = mkdtempSync(path.join(os.tmpdir(), "deploy-brake-"));
  directories.push(directory);
  const output = path.join(directory, "output");
  const summary = path.join(directory, "summary");
  writeFileSync(output, "");
  writeFileSync(summary, "");
  return new Promise((done) => {
    const child = spawn("node", [script], {
      env: {
        PATH: process.env.PATH,
        GITHUB_API_URL: api,
        GITHUB_REPOSITORY: "owner/name",
        GITHUB_RUN_ID: "999",
        GITHUB_OUTPUT: output,
        GITHUB_STEP_SUMMARY: summary,
        DEPLOY_WORKFLOW_FILE: "deploy-production.yml",
        DEPLOY_BRAKE_RETRY_MS: "0 0 0",
        GITHUB_LIMIT_WAIT_MINUTES: String(brakeStep.env.GITHUB_LIMIT_WAIT_MINUTES),
      },
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    child.on("close", (status) =>
      done({
        status,
        stdout,
        stderr,
        output: readFileSync(output, "utf8"),
        summary: readFileSync(summary, "utf8"),
      }),
    );
  });
}

describe("失败后自动上线刹车", () => {
  it("[I-120] 上一次上线失败时，自动上线不跑", async () => {
    const api = await github([
      deployRun(261, "braked"),
      deployRun(260),
      deployRun(259, "failure"),
      deployRun(258, "success"),
    ]);
    const result = await brake(api);
    expect(result.stdout).toContain("DEPLOY_BRAKE_ON last=259 failure");
    expect(result.output).toBe("braked=true\n");
    expect(result.summary).toContain("运行 259");
  });

  it("[I-261225-oh3a] 失败的那次在列表里还没更新成已结束，也照样刹住", async () => {
    const failed = deployRun(259, "failure");
    Object.assign(failed.run, { status: "in_progress", conclusion: null });
    const waiting = deployRun(260);
    Object.assign(waiting.run, { status: "queued", conclusion: null });
    const result = await brake(await github([waiting, failed, deployRun(258, "success")]));
    expect(result.stdout).toContain("DEPLOY_BRAKE_ON last=259 failure");
  });

  it("[I-261209-4it5] 刹住时这一步失败，运行显示失败并写明没有上线，不显示成功", async () => {
    const api = await github([deployRun(261, "braked"), deployRun(259, "failure")]);
    const result = await brake(api);
    expect(result.status).toBe(1);
    expect(result.stdout).toMatch(/^::error title=DEPLOY_BRAKED [^\n]*::[^\n]*运行 259/m);
    expect(result.summary).toContain("自动上线已刹住，这次没有上线");
    const workflow = parse(
      readFileSync(path.join(repositoryRoot, ".github/workflows/deploy-production.yml"), "utf8"),
    );
    const step = workflow.jobs.deploy.steps.find((candidate) => candidate.id === "brake");
    expect(step["continue-on-error"]).toBeUndefined();
    expect(workflow.jobs.deploy["continue-on-error"]).toBeUndefined();
  });

  it("[I-120] 被取消的上线也算没成功", async () => {
    const api = await github([deployRun(259, "cancelled")]);
    const result = await brake(api);
    expect(result.status).toBe(1);
    expect(result.output).toBe("braked=true\n");
  });

  it("上一次上线成功时照常上线，被刹住没跑的运行不算一次上线", async () => {
    const api = await github([
      deployRun(262, "braked"),
      deployRun(261),
      deployRun(260, "success"),
      deployRun(259, "failure"),
    ]);
    const result = await brake(api);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain("DEPLOY_BRAKE_OFF last=260 success");
    expect(result.output).toBe("braked=false\n");
    expect(result.summary).toBe("");
  });

  it("这一次运行自己不算上一次", async () => {
    const api = await github([deployRun(999, "failure"), deployRun(258, "success")]);
    const result = await brake(api);
    expect(result.output).toBe("braked=false\n");
  });

  it("没有任何上线记录时照常上线", async () => {
    const result = await brake(await github([]));
    expect(result.stdout).toContain("DEPLOY_BRAKE_OFF last=none");
    expect(result.output).toBe("braked=false\n");
  });

  it("读不到 GitHub 时直接失败，不上线", async () => {
    const api = await github([], { broken: true });
    const result = await brake(api);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("DEPLOY_BRAKE_UNAVAILABLE");
    expect(result.output).toBe("");
  });

  it("[I-261223-zero] 读取次数用完时等到恢复再看上一次，不当成失败，也不当成没刹住", async () => {
    const failedBefore = await brake(
      await github([deployRun(259, "failure")], { refusedFirst: 1 }),
    );
    expect(failedBefore.stderr).toContain("DEPLOY_BRAKE_LIMIT_WAIT");
    expect(failedBefore.output).toBe("braked=true\n");
  });

  it("工作流里的上线步骤名字和刹车认的名字一致，刹住时上线和放行两步都不跑", () => {
    const workflow = parse(
      readFileSync(path.join(repositoryRoot, ".github/workflows/deploy-production.yml"), "utf8"),
    );
    const job = workflow.jobs.deploy;
    expect(job.name).toBe(DEPLOY_JOB);
    const names = job.steps.map((step) => step.name);
    const brakeAt = job.steps.findIndex((step) => step.id === "brake");
    const deployAt = names.indexOf(DEPLOY_STEP);
    expect(brakeAt).toBeGreaterThanOrEqual(0);
    expect(deployAt).toBeGreaterThan(brakeAt);
    expect(job.steps[brakeAt].if).toContain("github.event_name == 'push'");
    for (const step of job.steps.slice(deployAt))
      if (step.name !== "写运行摘要" && step.name !== "保存部署日志" && step.name !== "清掉钥匙")
        expect(step.if, step.name).toContain("steps.brake.outputs.braked != 'true'");
    expect(workflow.permissions.actions).toBe("read");
  });
});
