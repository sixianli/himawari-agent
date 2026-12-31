import { spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parse } from "yaml";
import { getJson } from "../../scripts/check-incident-runs.mjs";
import { repositoryRoot } from "../../scripts/ci/contracts.mjs";
import { isMacRunner } from "../../scripts/ci/platforms.mjs";
import { githubReader, LIMIT_WAIT_VARIABLE } from "../../scripts/github-reader.mjs";

const directories = [];
const servers = [];

afterEach(() => {
  delete process.env[LIMIT_WAIT_VARIABLE];
  for (const server of servers.splice(0)) server.close();
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

async function github(answers) {
  let asked = 0;
  const server = createServer((_request, response) => {
    const { status = 200, headers = {}, body = {} } = answers[asked] ?? {};
    asked += 1;
    response.writeHead(status, headers);
    response.end(JSON.stringify(body));
  });
  servers.push(server);
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  return { api: `http://127.0.0.1:${server.address().port}`, asked: () => asked };
}

const usedUp = (seconds) => ({
  status: 403,
  headers: {
    "x-ratelimit-limit": "1000",
    "x-ratelimit-used": "1000",
    "x-ratelimit-remaining": "0",
    "x-ratelimit-reset": String(Math.floor(Date.now() / 1000) + seconds),
  },
  body: { message: "API rate limit exceeded for installation." },
});

const workflows = readdirSync(path.join(repositoryRoot, ".github/workflows")).map((file) => [
  file,
  parse(readFileSync(path.join(repositoryRoot, ".github/workflows", file), "utf8")),
]);

describe("[I-261223-zero] GitHub 每小时的读取次数用完时", () => {
  it("作业没写愿意等就马上失败，报错写明用了多少、什么时候恢复", async () => {
    const { api, asked } = await github([usedUp(600)]);
    await expect(getJson(api, "shared", "/x", [1])).rejects.toThrow(
      /^INCIDENT_RUNS_UNAVAILABLE \/x status=403 attempts=1 used=1000\/1000 API rate limit exceeded .* resets=20/u,
    );
    expect(asked()).toBe(1);
  });

  it("作业写了愿意等，就等到恢复再问同一个问题", async () => {
    process.env[LIMIT_WAIT_VARIABLE] = "1";
    const refused = usedUp(1);
    const { api, asked } = await github([refused, { body: { answer: 42 } }]);
    expect(await getJson(api, "shared", "/x", [1])).toEqual({ answer: 42 });
    expect(Date.now()).toBeGreaterThanOrEqual(Number(refused.headers["x-ratelimit-reset"]) * 1000);
    expect(asked()).toBe(2);
  });

  it("GitHub 说几秒后再来，就等几秒；一直这么说，等过 3 轮就失败", async () => {
    const soon = { status: 429, headers: { "retry-after": "0" } };
    const { api, asked } = await github([soon, soon, soon, soon, soon]);
    const read = githubReader({
      api,
      tokens: ["one"],
      code: "X",
      longestLimitWait: 60_000,
      log: () => {},
    });
    await expect(read("/x")).rejects.toThrow("status=429");
    expect(asked()).toBe(4);
  });

  it("没有权限的 403 不是次数用完，不等也不重试", async () => {
    process.env[LIMIT_WAIT_VARIABLE] = "1";
    const { api, asked } = await github([
      { status: 403, body: { message: "Resource not accessible by integration" } },
    ]);
    await expect(getJson(api, "shared", "/x", [1, 1])).rejects.toThrow(
      "status=403 attempts=1 Resource not accessible by integration",
    );
    expect(asked()).toBe(1);
  });

  it("愿意等的作业，时限里等待以外还留得出干活的时间；写着等的作业至少有上线、ci/required 和分片的集成测试", () => {
    const waiting = [];
    const { linux: workMinutes } = JSON.parse(
      readFileSync(path.join(repositoryRoot, "ci/speed-budgets.json"), "utf8"),
    ).preMergeMinutes;
    for (const [file, { jobs = {} }] of workflows)
      for (const [name, job] of Object.entries(jobs)) {
        const minutes = [job, ...(job.steps ?? [])]
          .map(({ env }) => Number(env?.[LIMIT_WAIT_VARIABLE] ?? 0))
          .filter(Boolean);
        if (minutes.length === 0) continue;
        waiting.push(`${file} ${name}`);
        expect(job["timeout-minutes"], `${file} ${name}`).toBeGreaterThanOrEqual(
          Math.max(...minutes) + workMinutes,
        );
        expect(isMacRunner(String(job["runs-on"])), `${file} ${name}`).toBe(false);
      }
    expect(waiting).toEqual(
      expect.arrayContaining(["ci.yml required", "ci.yml tests", "deploy-production.yml deploy"]),
    );
  });
});

describe("[I-261223-zero] PR 的提前提醒给真正拦人的检查让路", () => {
  const paperwork = Object.fromEntries(workflows)["pr-paperwork.yml"].jobs;

  function allowance(job, remaining) {
    const directory = mkdtempSync(path.join(os.tmpdir(), "paperwork-"));
    directories.push(directory);
    mkdirSync(path.join(directory, "bin"));
    const gh = path.join(directory, "bin", "gh");
    writeFileSync(
      gh,
      remaining === null
        ? "#!/bin/bash\nexit 1\n"
        : `#!/bin/bash\nprintf '%s\\t1000\\t1798036523\\n' ${remaining}\n`,
    );
    chmodSync(gh, 0o755);
    const output = path.join(directory, "output");
    writeFileSync(output, "");
    const step = paperwork[job].steps.find(({ id }) => id === "allowance");
    const child = spawnSync("bash", ["-e", "-o", "pipefail", "-c", step.run], {
      encoding: "utf8",
      env: { PATH: `${path.dirname(gh)}:${process.env.PATH}`, GITHUB_OUTPUT: output },
    });
    expect(child.status, child.stderr).toBe(0);
    return { stdout: child.stdout, output: readFileSync(output, "utf8") };
  }

  it.each(["paperwork", "adr-numbers"])("%s：剩不到两成就不查，写明留给谁查", (job) => {
    const low = allowance(job, 199);
    expect(low.output).toBe("enough=false\n");
    expect(low.stdout).toContain("ci/required 会查");
    expect(allowance(job, 200).output).toBe("");
    expect(allowance(job, null).output).toBe("");
    const steps = paperwork[job].steps;
    const later = steps.slice(steps.findIndex(({ id }) => id === "allowance") + 1);
    expect(later.length).toBeGreaterThan(0);
    for (const step of later)
      expect(step.if, step.name).toContain("steps.allowance.outputs.enough != 'false'");
  });
});
