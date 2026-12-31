import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  lineBranchPrefix,
  ProjectGithub,
} from "../../apps/agent-service/src/production-project-github.ts";
import {
  ProjectMerging,
  type ProjectMergingOptions,
} from "../../apps/agent-service/src/production-project-merging.ts";
import { walkProjectMerge } from "../../scripts/operations/project-merge-walk.mjs";
import { type FakeGithub, fakeGithub } from "../support/fake-github.ts";

const REPOSITORY = "andy/try-here";
const BROKEN_LOG = "himawari-probe-broken-on-purpose";

describe("[ADR-0366] 上线后在测试仓库的临时分支上把合并整条路走一遍", { timeout: 30_000 }, () => {
  let github: FakeGithub;
  let gateway: ReturnType<typeof createServer>;
  let origin: string;
  let said: Record<string, string> = {};
  let accept: (body: Uint8Array, signature: string | undefined) => Promise<boolean>;

  beforeEach(async () => {
    github = await fakeGithub();
    await github.add(REPOSITORY);
    const receiver = new ProjectGithub({
      app: github.app,
      store: { notify: async () => ({ projects: 0, pulls: 0 }) },
      clock: { now: () => new Date().toISOString() },
    } as never);
    accept = (body, signature) => receiver.receive({ body, signature });
    gateway = createServer(async (request, response) => {
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(chunk as Buffer);
      const signature = request.headers["x-hub-signature-256"] as string | undefined;
      response.writeHead((await accept(Buffer.concat(chunks), signature)) ? 202 : 401).end();
    });
    await new Promise<void>((resolve) => gateway.listen(0, "127.0.0.1", resolve));
    origin = `http://127.0.0.1:${(gateway.address() as AddressInfo).port}`;
    const started = await github.git(REPOSITORY, "rev-parse", "refs/heads/main");
    github.checks = (commit) =>
      commit === started
        ? []
        : [{ name: "himawari-probe-good" }, { name: "himawari-probe-bad", conclusion: "failure" }];
  });

  afterEach(async () => {
    await new Promise((resolve) => gateway.close(resolve));
    await github.close();
  });

  const walk = async (
    log = BROKEN_LOG,
    Merging: unknown = ProjectMerging,
    Github: unknown = ProjectGithub,
  ) => {
    const verdicts: Record<string, boolean> = {};
    said = {};
    await walkProjectMerge({
      app: github.app,
      ProjectGithub: Github,
      ProjectMerging: Merging,
      lineBranchPrefix,
      repository: REPOSITORY,
      defaultBranch: "main",
      publicOrigin: origin,
      verdict: (name: string, pass: boolean, seen?: { readonly said?: string }) => {
        verdicts[name] = pass;
        said[name] = seen?.said ?? "";
      },
      readFailedLog: async () => ({ exitCode: 0, said: log }),
      checksWithinMs: 200,
      lookEveryMs: 20,
    });
    return verdicts;
  };
  const failing = (verdicts: Record<string, boolean>) =>
    Object.keys(verdicts).filter((name) => !verdicts[name]);
  const nothingLeft = async () => {
    expect(await github.git(REPOSITORY, "for-each-ref", "--format=%(refname)")).toBe(
      "refs/heads/main",
    );
    expect(await github.git(REPOSITORY, "rev-list", "--count", "main")).toBe("1");
    expect(github.repository(REPOSITORY)?.hooks).toEqual([]);
    expect(github.repository(REPOSITORY)?.pulls.map(({ state }) => state)).not.toContain("open");
  };

  it("假 GitHub 同时收到几个开 PR 的请求，编号也不重", async () => {
    const heads = ["one", "two", "three"];
    for (const head of heads) await github.git(REPOSITORY, "branch", head, "main");
    const opened = await Promise.all(
      heads.map(async (head) => {
        const answer = await fetch(github.openPull(REPOSITORY), {
          method: "POST",
          body: JSON.stringify({ head, title: head }),
        });
        return ((await answer.json()) as { number: number }).number;
      }),
    );
    expect(opened.toSorted()).toEqual([1, 2, 3]);
  });

  it("通知、检查、更新、合并、冲突都读回一遍，主分支没动，什么都不留下", async () => {
    const verdicts = await walk();
    expect(failing(verdicts)).toEqual([]);
    expect(Object.keys(verdicts)).toHaveLength(17);
    await nothingLeft();
  });

  it("GitHub 的通知我们这边不认、日志读不到、机器没轮到，各说各的，照样收拾干净", async () => {
    accept = async () => false;
    expect(failing(await walk("404"))).toEqual([
      "real_notices_arrive_and_are_accepted",
      "reads_why_the_check_failed",
    ]);
    await nothingLeft();
    github.checks = () => [
      { name: "himawari-probe-good", status: "queued" },
      { name: "himawari-probe-bad", status: "queued" },
    ];
    expect(await walk()).toHaveProperty("sees_its_checks_waiting_for_a_machine", true);
    await nothingLeft();
  });

  it("[I-261230-l2s7] 仓库里还有别的检查没跑完，读回说得出是哪一个，不算没认出红的那个；反向：红的没认出来照样判没过", async () => {
    github.checks = () => [
      { name: "himawari-probe-good" },
      { name: "himawari-probe-bad", conclusion: "failure" },
      { name: "slow-one", status: "in_progress" },
    ];
    expect(await walk()).toHaveProperty("knows_which_check_failed", true);
    expect(said["knows_which_check_failed"]).toContain("slow-one running");
    await nothingLeft();
    github.checks = () => [{ name: "himawari-probe-good" }, { name: "himawari-probe-bad" }];
    expect(await walk()).toHaveProperty("knows_which_check_failed", false);
    await nothingLeft();
  });

  it("GitHub 不让看分支规则，只有说这个套餐没有这项功能时才当没有合并队列", async () => {
    const repository = github.repository(REPOSITORY);
    if (!repository) throw new Error("没有测试仓库");
    expect(repository.refuseRules).toContain("Upgrade to GitHub Pro");
    expect(await walk()).toHaveProperty("knows_whether_there_is_a_merge_queue", true);
    repository.refuseRules = "Resource not accessible by integration";
    await expect(walk()).rejects.toThrow("GITHUB_REFUSED HTTP 403");
    await nothingLeft();
  });

  it("合并被 GitHub 拦下时判没过，照样收拾干净", async () => {
    const repository = github.repository(REPOSITORY);
    if (repository) repository.refuseMerge = "At least 1 approving review is required";
    expect(failing(await walk())).toEqual([
      "refuses_to_merge_a_commit_nobody_looked_at",
      "merges_and_reads_back_the_merge",
    ]);
    await nothingLeft();
  });

  it("[I-261230-rkn0] 刚写完提交，GitHub 头一次还说没落后，再看一次才算数", async () => {
    let asked = 0;
    class SeesTheCommitLate extends ProjectGithub {
      override async behind(...input: Parameters<ProjectGithub["behind"]>) {
        asked += 1;
        return asked > 1 && (await super.behind(...input));
      }
    }
    expect(failing(await walk(BROKEN_LOG, ProjectMerging, SeesTheCommitLate))).toEqual([]);
    expect(asked).toBeGreaterThan(1);
    await nothingLeft();
  });

  it("反向：合进项目自己的总分支却没说清主分支还没有，读回判没过", async () => {
    class SaysItIsInMain extends ProjectMerging {
      constructor(options: ProjectMergingOptions) {
        const { desk } = options;
        super({
          ...options,
          desk: {
            line: (threadId) => desk.line(threadId),
            handBack: (threadId, key, text) =>
              desk.handBack(threadId, key, text.replace(/\n这里说的主分支.*$/su, "")),
          },
        });
      }
    }
    expect(failing(await walk(BROKEN_LOG, SaysItIsInMain))).toEqual([
      "says_the_original_main_has_not_got_it_yet",
    ]);
    await nothingLeft();
  });
});
