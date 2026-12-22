import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  matchesAny,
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
      rehearsalScope(
        ["scripts/delivery-mode/packet-template/systemd/S7-switch-start-readback.py"],
        table,
      ),
    ).toEqual({ run: true, replay: false, erase: false });
    expect(rehearsalScope(["scripts/delivery-mode/rehearsal/replay.json"], table)).toEqual({
      run: true,
      replay: true,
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

  it("匹配规则：* 不跨目录，** 跨目录", () => {
    expect(
      matchesAny("apps/agent-service/src/service-main.ts", ["apps/*/src/service-main.ts"]),
    ).toBe(true);
    expect(matchesAny("apps/a/b/src/service-main.ts", ["apps/*/src/service-main.ts"])).toBe(false);
    expect(matchesAny("scripts/install/a/b.sh", ["scripts/install/**"])).toBe(true);
  });

  it("演练结果是合并队列的必需检查，工作流每个 PR 都跑、按路径表决定跳过，main 每天跑一次", () => {
    const entry = requiredContexts.find(
      (context) => context.name === "deploy-rehearsal/old-to-new",
    );
    expect(entry).toMatchObject({
      passOnSkipped: true,
      optional: true,
      entryJob: "deploy-rehearsal/scope",
    });
    expect(workflow).toContain("name: deploy-rehearsal/old-to-new");
    expect(workflow).toContain("name: deploy-rehearsal/scope");
    expect(workflow).not.toMatch(/^\s+paths:/mu);
    expect(workflow).toMatch(/^\s+schedule:\n\s+- cron:/mu);
    expect(workflow).toContain("needs.scope.outputs.run == 'true'");
  });
});
