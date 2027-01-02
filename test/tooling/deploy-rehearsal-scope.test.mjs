import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import {
  candidatePlan,
  matchesAny,
  pullRequestPlan,
  readPathTable,
  rehearsalScope,
  repositoryRoot,
} from "../../scripts/ci/deploy-rehearsal-scope.mjs";
import { requiredContexts } from "../../scripts/ci/merge-queue.mjs";

const table = readPathTable();
const tracked = String(execFileSync("git", ["ls-files", "-z"], { cwd: repositoryRoot }))
  .split("\0")
  .filter(Boolean);
const trackedSet = new Set(tracked);
const deployRoots = /^scripts\/(delivery-mode|install)\//u;
const notExecuted = /(^|\/)(test_[^/]*|[^/]*\.test\.[^/]+|fixtures\/.*|[^/]*\.md)$/u;
const repositoryPath =
  /\b(?:apps|packages|scripts|ci|clients)\/[A-Za-z0-9_./-]+\.(?:mjs|js|ts|py|sh|json|service)\b/gu;
const workflow = readFileSync(
  path.join(repositoryRoot, ".github/workflows/deploy-rehearsal.yml"),
  "utf8",
);

describe("上线演练的路径表", () => {
  it("上线包和装机脚本用到的仓库文件都在路径表里，改了它们就要演练", () => {
    const referenced = new Set();
    for (const file of tracked.filter((name) => deployRoots.test(name) && !notExecuted.test(name)))
      for (const match of readFileSync(path.join(repositoryRoot, file), "utf8").matchAll(
        repositoryPath,
      ))
        if (trackedSet.has(match[0])) referenced.add(match[0]);
    expect(referenced.size).toBeGreaterThan(10);
    expect([...referenced].filter((file) => !matchesAny(file, table.rehearse)).sort()).toEqual([]);
  });

  it("路径表里每一条都至少对上一个仓库文件，删掉的文件不留在表里", () => {
    const stale = [...table.rehearse, ...table.replay, ...table.erase].filter(
      (glob) => !tracked.some((file) => matchesAny(file, [glob])),
    );
    expect(stale).toEqual([]);
  });

  it("只改界面不演练；改上线包要演练；改演练本身还要先重放真实失败", () => {
    expect(rehearsalScope(["clients/apple/Sources/HimawariDesign/Chat.swift"], table)).toEqual({
      run: false,
      replay: false,
      erase: false,
    });
    expect(
      rehearsalScope(["scripts/delivery-mode/packet-template/systemd/S7-handover.py"], table),
    ).toEqual({ run: true, replay: false, erase: false });
    expect(rehearsalScope(["scripts/delivery-mode/rehearsal/replay.json"], table)).toEqual({
      run: true,
      replay: true,
      erase: false,
    });
  });

  it("改谁能写数据库的那把锁、或启动时怎么接手，都要演练新旧交接", () => {
    for (const file of ["state-root-lock.ts", "sqlite-service-start.ts"])
      expect(rehearsalScope([`packages/persistence-sqlite/src/${file}`], table)).toEqual({
        run: true,
        replay: false,
        erase: false,
      });
  });

  it("改了到期清空账号的程序，就在一次性机器上真删一次，再上线一次", () => {
    expect(rehearsalScope(["scripts/operations/account/himawari-account-erase.py"], table)).toEqual(
      { run: true, replay: false, erase: true },
    );
    expect(workflow).toContain("needs.scope.outputs.erase == '1'");
    expect(workflow).toContain("rehearse.sh erase-account");
  });

  it("候选里改了清空账号会用到的文件才多跑清空那一段，别的候选不多花这几分钟", () => {
    const eraser = "scripts/operations/account/himawari-account-erase.py";
    expect(candidatePlan([eraser], table)).toEqual({
      outputs: ["erase=1"],
      log: [`REHEARSAL_ERASE_HIT ${eraser}`],
    });
    expect(candidatePlan(["scripts/delivery-mode/deploy.sh"], table)).toEqual({
      outputs: ["erase=0"],
      log: [],
    });
  });

  it("匹配规则：* 不跨目录，** 跨目录", () => {
    expect(
      matchesAny("apps/agent-service/src/service-main.ts", ["apps/*/src/service-main.ts"]),
    ).toBe(true);
    expect(matchesAny("apps/a/b/src/service-main.ts", ["apps/*/src/service-main.ts"])).toBe(false);
    expect(matchesAny("scripts/install/a/b.sh", ["scripts/install/**"])).toBe(true);
  });

  it("改上线流程的 PR 由合并队列在候选上演练；PR 上只有改演练本身才跑，它的结果合并前必须过；main 每天跑一次", () => {
    const { on, jobs } = parse(workflow);
    expect(on.pull_request.paths).toBeUndefined();
    expect(jobs.scope.steps.at(-1).run).toContain("deploy-rehearsal-scope.mjs");
    expect(on.schedule).toHaveLength(1);
    expect(jobs.scope.name).toBe("deploy-rehearsal/scope");
    expect(jobs.rehearse.name).toBe("deploy-rehearsal/old-to-new");
    expect(jobs.rehearse.if).toContain("needs.scope.outputs.run == 'true'");
    expect(requiredContexts.find((context) => context.name === jobs.rehearse.name)).toMatchObject({
      passOnSkipped: true,
      optional: true,
      entryJob: jobs.scope.name,
    });
  });

  it("PR 上：改上线包不跑，日志写明由合并队列演练；改演练本身就跑；只改界面什么都不说", () => {
    const deploy = pullRequestPlan(["scripts/delivery-mode/deploy.sh"], table);
    expect(deploy.outputs).toEqual(["run=false", "replay=0", "erase=0"]);
    expect(deploy.log).toEqual([
      "REHEARSAL_PATH_HIT scripts/delivery-mode/deploy.sh",
      expect.stringContaining("REHEARSAL_ON_CANDIDATE"),
    ]);
    const rehearsal = pullRequestPlan(["scripts/delivery-mode/rehearsal/replay.json"], table);
    expect(rehearsal.outputs).toEqual(["run=true", "replay=1", "erase=0"]);
    expect(rehearsal.log).toHaveLength(1);
    const app = ["clients/apple/Sources/HimawariDesign/Chat.swift"];
    expect(pullRequestPlan(app, table)).toEqual({
      outputs: ["run=false", "replay=0", "erase=0"],
      log: [],
    });
  });

  it("候选上手动触发时一定演练，从队列给的 main 开始", () => {
    const { jobs } = parse(workflow);
    const step = (job, id) => jobs[job].steps.find((each) => each.id === id);
    const output = (job, id, env) => {
      const directory = mkdtempSync(path.join(tmpdir(), "rehearsal-plan-"));
      const file = path.join(directory, "output");
      writeFileSync(file, "");
      execFileSync("bash", ["-c", step(job, id).run], {
        cwd: repositoryRoot,
        env: {
          ...process.env,
          GITHUB_OUTPUT: file,
          GITHUB_STEP_SUMMARY: path.join(directory, "summary"),
          REHEARSAL_LOGS: directory,
          EVENT_NAME: "workflow_dispatch",
          ...env,
        },
      });
      const text = readFileSync(file, "utf8");
      rmSync(directory, { recursive: true });
      return text;
    };
    const head = String(execFileSync("git", ["rev-parse", "HEAD"], { cwd: repositoryRoot })).trim();
    expect(output("scope", "scope", { INPUT_REPLAY: "", INPUT_OLD: "" })).toBe(
      "run=true\nreplay=0\nerase=1\n",
    );
    expect(output("scope", "scope", { INPUT_REPLAY: "", INPUT_OLD: head })).toBe(
      "run=true\nreplay=0\nerase=0\n",
    );
    expect(output("rehearse", "plan", { INPUT_OLD: head })).toContain(`old=${head}\nnew=${head}\n`);
  });
});
