import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  auditCheckPrefixes,
  backendImportsChange,
  changedFiles,
  decideEndToEnd,
  endToEndPlan,
  mainCheckPrefixes,
  sinceAuditBase,
  sinceGreenBase,
  sinceReleaseBase,
  touchesAppleClient,
  workspaceRoots,
} from "../../scripts/ci/apple-scope.mjs";
import { repositoryRoot } from "../../scripts/ci/contracts.mjs";

describe("Apple 工作流按改动决定要不要占 Mac 机器", () => {
  it("改了 iPhone 客户端、Apple 工作流或这个判断脚本时要跑", () => {
    expect(touchesAppleClient(["src/a.ts", "clients/apple/Sources/X.swift"])).toBe(true);
    expect(touchesAppleClient([".github/workflows/apple.yml"])).toBe(true);
    expect(touchesAppleClient(["scripts/ci/apple-scope.mjs"])).toBe(true);
    expect(touchesAppleClient(["scripts/ci/main-green.mjs"])).toBe(true);
  });
  it("main 上从 Apple 检查上次全部通过的提交算起；查不到或查询出错时返回空，照跑", async () => {
    const seen = [];
    const find = async (input) => {
      seen.push(input);
      return "a".repeat(40);
    };
    expect(await sinceGreenBase({ repo: "o/r", runId: "9", find })).toBe("a".repeat(40));
    expect(seen[0]).toMatchObject({ repo: "o/r", workflow: "apple.yml", runId: "9" });
    expect(seen[0].prefixes).toEqual(mainCheckPrefixes);
    expect(await sinceGreenBase({ repo: "o/r", runId: "9", find: async () => null })).toBeNull();
    expect(
      await sinceGreenBase({
        repo: "o/r",
        runId: "9",
        find: async () => {
          throw new Error("HTTP 502");
        },
      }),
    ).toBeNull();
    expect(touchesAppleClient(changedFiles(null, "HEAD"))).toBe(true);
  });
  it("凌晨审计从上次审计过的定时运行算起；查询出错时返回空，照跑", async () => {
    const seen = [];
    const find = async (input) => {
      seen.push(input);
      return "b".repeat(40);
    };
    expect(await sinceAuditBase({ repo: "o/r", runId: "9", find })).toBe("b".repeat(40));
    expect(seen[0]).toMatchObject({
      repo: "o/r",
      workflow: "apple.yml",
      job: auditCheckPrefixes[0],
      event: "schedule",
      runId: "9",
    });
    expect(
      await sinceAuditBase({
        repo: "o/r",
        runId: "9",
        find: async () => {
          throw new Error("HTTP 502");
        },
      }),
    ).toBeNull();
  });
  it("Mac 安装包从上次凌晨成功出包算起，失败的那次不算", async () => {
    const seen = [];
    const base = await sinceReleaseBase({
      repo: "o/r",
      runId: "9",
      find: async (input) => {
        seen.push(input);
        return "c".repeat(40);
      },
    });
    expect(base).toBe("c".repeat(40));
    expect(seen[0]).toMatchObject({
      workflow: "mac-release.yml",
      job: "mac-release/publish",
      event: "schedule",
    });
    expect(seen[0].accept("success")).toBe(true);
    expect(seen[0].accept("failure")).toBe(false);
  });
  it("只改服务端、网页、文档或别的工作流时不跑", () => {
    expect(touchesAppleClient(["src/server.ts", "docs/a.md", ".github/workflows/ci.yml"])).toBe(
      false,
    );
    expect(touchesAppleClient(["clients/applesauce/x", "web/clients/apple/x"])).toBe(false);
  });
  it("说不清改了什么时宁可跑", () => {
    expect(touchesAppleClient(null)).toBe(true);
    expect(changedFiles("", "HEAD")).toBeNull();
    expect(changedFiles("0000000000000000000000000000000000000000", "HEAD")).toBeNull();
    expect(
      changedFiles("abc", "HEAD", () => {
        throw new Error("fetch failed");
      }),
    ).toBeNull();
  });
  it("在真实 git 仓库里从命令行读出两次提交之间的改动", () => {
    const remote = mkdtempSync(path.join(tmpdir(), "apple-scope-"));
    const git = (...args) =>
      execFileSync("git", ["-C", remote, ...args], { encoding: "utf8" }).trim();
    git("init", "-q", "-b", "main");
    git("config", "user.email", "t@example.invalid");
    git("config", "user.name", "t");
    writeFileSync(path.join(remote, "server.ts"), "1");
    git("add", ".");
    git("commit", "-qm", "base");
    const base = git("rev-parse", "HEAD");
    const clone = mkdtempSync(path.join(tmpdir(), "apple-scope-clone-"));
    execFileSync("git", ["clone", "-q", remote, clone]);
    const run = () =>
      spawnSync("node", [path.join(repositoryRoot, "scripts/ci/apple-scope.mjs"), base, "HEAD"], {
        cwd: clone,
        encoding: "utf8",
      });
    const commit = (file) => {
      mkdirSync(path.dirname(path.join(clone, file)), { recursive: true });
      writeFileSync(path.join(clone, file), "2");
      execFileSync("git", ["-C", clone, "add", "."]);
      execFileSync("git", [
        "-C",
        clone,
        "-c",
        "user.email=t@example.invalid",
        "-c",
        "user.name=t",
        "commit",
        "-qm",
        file,
      ]);
    };
    const head = execFileSync("git", ["-C", clone, "rev-parse", "HEAD"], {
      encoding: "utf8",
    }).trim();
    const unchanged = spawnSync(
      "node",
      [path.join(repositoryRoot, "scripts/ci/apple-scope.mjs"), head, "HEAD"],
      { cwd: clone, encoding: "utf8" },
    );
    expect(unchanged.stdout).toBe(`client=false\ne2e=false\nbase=${head}\n`);
    commit("docs/notes.md");
    expect(run().stdout).toBe(`client=false\ne2e=false\nbase=${base}\n`);
    commit("server.ts");
    expect(run().stdout).toBe(`client=false\ne2e=true\nbase=${base}\n`);
    commit("clients/apple/Sources/App.swift");
    const result = run();
    expect(result.stdout).toBe(`client=true\ne2e=true\nbase=${base}\n`);
    expect(result.stderr).toContain(`APPLE_SCOPE client=true e2e=true base=${base} files=3`);
  });
});

describe("iPhone 端到端测试只在改动碰得到 App 或它的后端时才占 Mac", () => {
  const workspaces = workspaceRoots(repositoryRoot);
  const realPullRequests = {
    "PR 936 只改运维脚本和它的测试": [
      "scripts/operations/production-ops.sh",
      "test/tooling/production-ops.test.mjs",
    ],
    "PR 978 改上线工作流和平台说明": [
      ".github/workflows/release-acceptance.yml",
      "ci/policy.json",
      "scripts/platform-assumptions.json",
      "test/fixtures/product-path-device-client.ts",
    ],
    "PR 962 改事故检查脚本": [
      ".claude/rules/incident-gates.md",
      "scripts/check-incident-runs.mjs",
      "test/tooling/incident-runs.test.mjs",
    ],
    "PR 964 改安全例外清单": [
      "ci/security-exceptions.json",
      "ci/security-exceptions.schema.json",
      "docs/incidents-and-gates.md",
      "scripts/ci/security-exceptions.mjs",
    ],
  };
  it("工作区从 package.json 读出，不写死", () => {
    expect(workspaces).toEqual(expect.arrayContaining(["apps/", "packages/"]));
    expect(workspaceRoots("/nonexistent")).toBeNull();
  });
  for (const [name, files] of Object.entries(realPullRequests))
    it(`2026-12-03 排了 Mac 的 ${name}，后端引用不到这些文件，不再跑`, async () => {
      expect(await decideEndToEnd(files, { workspaces })).toBe(false);
    });
  it("2026-12-03 的 PR 972 改了端到端测试后端真会引用的服务端代码，照跑", async () => {
    const files = [
      "apps/agent-service/src/production-owner-steering.ts",
      "docs/incidents-and-gates.md",
      "packages/application/src/ports/intelligence.ts",
      "packages/application/src/services/attachment-tags.ts",
    ];
    expect(endToEndPlan(files, workspaces)).toBe("graph");
    expect(await decideEndToEnd(files, { workspaces })).toBe(true);
  });
  it("后端引用链深处的文件也认得出", async () => {
    expect(
      await backendImportsChange(["packages/persistence-sqlite/src/built-in-identity-recovery.ts"]),
    ).toBe(true);
    expect(await backendImportsChange(["scripts/operations/production-ops.sh"])).toBe(false);
  });
  it("只改文档不跑；根目录配置、端到端测试本身、工作区里的非代码文件一律照跑", () => {
    expect(endToEndPlan(["docs/a.md", "README.md"], workspaces)).toBe("skip");
    expect(endToEndPlan(["package-lock.json"], workspaces)).toBe("run");
    expect(endToEndPlan(["test/ios-e2e/answers.ts"], workspaces)).toBe("run");
    expect(
      endToEndPlan(["apps/agent-service/test/__prompt_golden__/chat.identity.txt"], workspaces),
    ).toBe("run");
    expect(endToEndPlan(["scripts/delivery-mode/make-packet.py"], workspaces)).toBe("skip");
  });
  it("说不清时宁可跑：改动或工作区读不出、引用关系算不出", async () => {
    expect(endToEndPlan(null, workspaces)).toBe("run");
    expect(endToEndPlan(["scripts/x.mjs"], null)).toBe("run");
    expect(
      await backendImportsChange(["scripts/x.mjs"], {
        load: async () => {
          throw new Error("vitest missing");
        },
      }),
    ).toBe(true);
    expect(await decideEndToEnd(["scripts/x.mjs"], { workspaces, reaches: async () => true })).toBe(
      true,
    );
  });
});
