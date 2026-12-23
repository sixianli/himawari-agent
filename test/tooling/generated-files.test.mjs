import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parse } from "yaml";
import {
  generatedFilesVariable,
  leftToQueue,
  sentToQueue,
  settleGenerated,
} from "../../packages/testing/src/generated-files.mjs";
import { githubExpression, repositoryRoot } from "../../scripts/ci/contracts.mjs";
import {
  generatedFromLogs,
  generatedOutbox,
  loadGenerators,
  packGenerated,
} from "../../scripts/ci/generated-files.mjs";
import { passedThroughEnvironment } from "../../scripts/ci/run.mjs";

let root;
beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "generated-files-"));
  mkdirSync(path.join(root, "docs/prompts"), { recursive: true });
  writeFileSync(path.join(root, "docs/prompts/same.txt"), "同\n");
  writeFileSync(path.join(root, "docs/prompts/old.txt"), "旧\n");
  writeFileSync(path.join(root, "docs/prompts/gone.txt"), "多\n");
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

const wanted = new Map([
  ["docs/prompts/same.txt", "同\n"],
  ["docs/prompts/old.txt", "新\n"],
  ["docs/prompts/gone.txt", null],
  ["docs/prompts/added.txt", "加\n"],
]);
const stale = ["docs/prompts/old.txt", "docs/prompts/gone.txt", "docs/prompts/added.txt"];
const read = (file) => readFileSync(path.join(root, file), "utf8");

describe("自动生成的文件对不上时怎么办", () => {
  it("本机照旧报出是哪几个；带写入时改成该有的内容，再查就一致", () => {
    vi.stubEnv(generatedFilesVariable, undefined);
    expect(settleGenerated(wanted, { root })).toEqual(stale);
    expect(read("docs/prompts/old.txt")).toBe("旧\n");
    expect(settleGenerated(wanted, { root, write: true })).toEqual([]);
    expect(read("docs/prompts/old.txt")).toBe("新\n");
    expect(existsSync(path.join(root, "docs/prompts/gone.txt"))).toBe(false);
    expect(settleGenerated(wanted, { root })).toEqual([]);
  });

  it("PR 上不算没过，只写一行交给队列；候选上算没过，并把该有的内容原样交给队列", () => {
    const said = [];
    const say = (line) => said.push(line);
    expect(settleGenerated(wanted, { root, mode: leftToQueue, say })).toEqual([]);
    expect(said).toEqual([`GENERATED_FILES_LEFT_TO_QUEUE ${stale.join(" ")}`]);
    expect(existsSync(path.join(root, ".ci-output"))).toBe(false);

    expect(settleGenerated(wanted, { root, mode: sentToQueue })).toEqual(stale);
    const line = packGenerated(path.join(root, generatedOutbox));
    const received = generatedFromLogs(
      [`2026-12-22T00:00:00Z ${line}\n别的\n`, line],
      loadGenerators(),
    );
    expect(received).toEqual(new Map([...wanted].filter(([file]) => stale.includes(file))));
  });

  it("都一致时什么都不交", () => {
    const same = new Map([["docs/prompts/same.txt", "同\n"]]);
    expect(settleGenerated(same, { root, mode: sentToQueue })).toEqual([]);
    expect(packGenerated(path.join(root, generatedOutbox))).toBeNull();
  });

  it("两个作业交来的内容不一样时停下，不随便选一个", () => {
    const pack = (content) => {
      const outbox = path.join(root, generatedOutbox);
      rmSync(outbox, { recursive: true, force: true });
      settleGenerated([["docs/prompts/old.txt", content]], { root, mode: sentToQueue });
      return packGenerated(outbox);
    };
    expect(() => generatedFromLogs([pack("甲"), pack("乙")], loadGenerators())).toThrow(
      "GENERATED_FILES_DISAGREE docs/prompts/old.txt",
    );
  });
});

describe("登记和接线", () => {
  const tests = execFileSync("git", ["ls-files", "*.test.ts", "*.test.mjs"], {
    cwd: repositoryRoot,
    encoding: "utf8",
  })
    .split("\n")
    .filter(Boolean);

  it("每个会改写仓库文件的生成测试都登记了，登记的都还在；要人写原因的清单不算", () => {
    const writers = tests.filter((file) =>
      /settleGenerated\(/u.test(readFileSync(path.join(repositoryRoot, file), "utf8")),
    );
    const registered = loadGenerators();
    expect(registered.map(({ test }) => test).sort()).toEqual(
      writers.filter((file) => file !== "test/tooling/generated-files.test.mjs").sort(),
    );
    for (const { test, writeVariable, paths } of registered) {
      expect(readFileSync(path.join(repositoryRoot, test), "utf8")).toContain(
        `process.env["${writeVariable}"]`,
      );
      for (const prefix of paths)
        expect(readdirSync(path.join(repositoryRoot, prefix)).length).toBeGreaterThan(0);
    }
  });

  it("测试里自己写回仓库文件、不走这一套的，只有登记提示词修改原因的那份清单", () => {
    const own = tests.filter((file) =>
      /process\.env\["[A-Z_]*WRITE[A-Z_]*"\] === "1"\) \{?\s*(?:\n.*){0,20}?writeFile/u.test(
        readFileSync(path.join(repositoryRoot, file), "utf8"),
      ),
    );
    expect(own).toEqual(["apps/agent-service/test/prompt-catalog.unit.test.ts"]);
  });

  it("CI 把 PR 和候选分开告诉测试；候选没过时由会查这些文件的作业把内容打进日志", () => {
    const { env, jobs } = parse(
      readFileSync(path.join(repositoryRoot, ".github/workflows/ci.yml"), "utf8"),
    );
    expect(env[generatedFilesVariable]).toBe(
      githubExpression(
        `github.event_name == 'pull_request' && '${leftToQueue}' || '${sentToQueue}'`,
      ),
    );
    expect(passedThroughEnvironment).toContain(generatedFilesVariable);
    for (const job of [jobs.static, jobs.tests]) {
      const send = job.steps.find((step) => step.run === "node scripts/ci/generated-files.mjs");
      expect(send.if).toBe(
        githubExpression("failure() && github.event_name == 'workflow_dispatch'"),
      );
    }
  });
});
