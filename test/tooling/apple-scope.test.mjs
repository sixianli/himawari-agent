import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  appleBuildRoots,
  appleInputFilter,
  auditCheckPrefixes,
  backendImportsChange,
  changedFiles,
  decideEndToEnd,
  endToEndPlan,
  findPullRequestCovered,
  mainCheckPrefixes,
  pullRequestChangesSince,
  pullRequestFiles,
  pullRequestRunCovered,
  pullRequestScope,
  sinceAuditBase,
  sinceGreenBase,
  sinceReleaseBase,
  TESTED_MARK,
  TESTED_TITLE,
  testedCommit,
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
  it("每天定时的 iPhone 全套从它上次在定时运行里全部通过的提交算起（ADR 0336）；查不到或查询出错时返回空，照跑", async () => {
    const seen = [];
    const find = async (input) => {
      seen.push(input);
      return "a".repeat(40);
    };
    expect(await sinceGreenBase({ repo: "o/r", runId: "9", find })).toBe("a".repeat(40));
    expect(seen[0]).toMatchObject({
      repo: "o/r",
      workflow: "apple.yml",
      runId: "9",
      event: "schedule",
    });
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
    expect(unchanged.stdout).toBe(
      `client=false\ne2e=false\nmac=false\nscroll=false\nbase=${head}\n`,
    );
    commit("docs/notes.md");
    expect(run().stdout).toBe(`client=false\ne2e=false\nmac=false\nscroll=false\nbase=${base}\n`);
    commit("server.ts");
    expect(run().stdout).toBe(`client=false\ne2e=true\nmac=false\nscroll=false\nbase=${base}\n`);
    commit("clients/apple/Sources/App.swift");
    const result = run();
    expect(result.stdout).toBe(`client=true\ne2e=true\nmac=true\nscroll=true\nbase=${base}\n`);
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
    expect(await backendImportsChange(["packages/persistence-sqlite/src/state-root-lock.ts"])).toBe(
      true,
    );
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

describe("clients/apple 下只有 App 编译、测试和工作流真正读到的文件才算 App 的改动", () => {
  const isInput = appleInputFilter({ root: repositoryRoot });
  it("说明、截图、只给 Linux 检查用的清单和脚本不算", () => {
    for (const file of [
      "clients/apple/README.md",
      "clients/apple/information-architecture.json",
      "clients/apple/ui-test-map.json",
      "clients/apple/scripts/check-ui-test-map.mjs",
      "clients/apple/scripts/check-information-architecture.mjs",
    ])
      expect(isInput(file), file).toBe(false);
    expect(touchesAppleClient(["clients/apple/README.md", "docs/a.md"], isInput)).toBe(false);
  });
  it("Swift 包和 Xcode 工程目录里的、工作流或它们用到的脚本写到的文件都算", () => {
    for (const file of [
      "clients/apple/Sources/HimawariChat/ChatView.swift",
      "clients/apple/Tests/HimawariCoreTests/NewTests.swift",
      "clients/apple/App/iOS/Info.plist",
      "clients/apple/Package.swift",
      "clients/apple/Package.resolved",
      "clients/apple/scripts/e2e.sh",
      "clients/apple/scripts/block-trust-store-updates.sh",
      "clients/apple/scripts/testflight.sh",
    ])
      expect(isInput(file), file).toBe(true);
    expect(touchesAppleClient([".github/workflows/apple.yml"], isInput)).toBe(true);
  });
  it("引用按工作流和已算进去的脚本逐层找，同目录的脚本按文件名、别处按路径", () => {
    const texts = {
      ".github/workflows/apple.yml": "run: clients/apple/scripts/run.sh",
      "clients/apple/Package.swift": '.target(name: "A", path: "Custom/A")',
      "clients/apple/scripts/run.sh": 'exec "$(dirname "$0")/helper.sh"',
      "clients/apple/scripts/helper.sh": "cat data/table.json",
      "clients/apple/scripts/data/table.json": "{}",
      "clients/apple/Sources/A/NOTICE.txt": "see README.md",
      "clients/apple/README.md": "",
      "clients/apple/scripts/lonely.sh": "",
    };
    const filter = appleInputFilter({
      tracked: Object.keys(texts),
      read: (file) => texts[file] ?? "",
    });
    expect(filter("clients/apple/scripts/run.sh")).toBe(true);
    expect(filter("clients/apple/scripts/helper.sh")).toBe(true);
    expect(filter("clients/apple/scripts/data/table.json")).toBe(true);
    expect(filter("clients/apple/Custom/A/File.swift")).toBe(true);
    expect(filter("clients/apple/README.md")).toBe(false);
    expect(filter("clients/apple/scripts/lonely.sh")).toBe(false);
    expect(appleBuildRoots(Object.keys(texts), (file) => texts[file] ?? "")).toContain(
      "clients/apple/Custom/A/",
    );
  });
  it("找不到工程、工作流或读不出文件时一律算改动，照跑", () => {
    expect(appleInputFilter({ tracked: [], read: () => "" })("clients/apple/README.md")).toBe(true);
    expect(
      appleInputFilter({
        tracked: ["clients/apple/Package.swift"],
        read: () => "",
      })("clients/apple/README.md"),
    ).toBe(true);
    expect(
      appleInputFilter({
        tracked: ["clients/apple/Package.swift", ".github/workflows/apple.yml"],
        read: () => {
          throw new Error("EIO");
        },
      })("clients/apple/README.md"),
    ).toBe(true);
  });
});

describe("同一个 PR 上次通过的运行测过的提交之后没再碰 App 和后端，就不再占 Mac", () => {
  const sha = (letter) => letter.repeat(40);
  const job = (name, conclusion, id = 1) => ({ name, conclusion, id });
  it("只认 apple/changes 成功、apple/iphone 通过或按改动跳过的运行", () => {
    expect(
      pullRequestRunCovered([job("apple/changes", "success"), job("apple/iphone", "success")]),
    ).toBe(true);
    expect(
      pullRequestRunCovered([job("apple/changes", "success"), job("apple/iphone", "skipped")]),
    ).toBe(true);
    for (const iphone of ["failure", "cancelled", "timed_out", null])
      expect(
        pullRequestRunCovered([job("apple/changes", "success"), job("apple/iphone", iphone)]),
      ).toBe(false);
    expect(
      pullRequestRunCovered([job("apple/changes", "skipped"), job("apple/iphone", "skipped")]),
    ).toBe(false);
    expect(pullRequestRunCovered([job("apple/changes", "success")])).toBe(false);
  });
  it("测过的提交从工作流写下的那条注解里读，和工作流的写法对得上", () => {
    const workflow = readFileSync(path.join(repositoryRoot, ".github/workflows/apple.yml"), "utf8");
    const line = workflow.match(/echo "::notice title=([^:]+)::([^"]+)"/u);
    expect(line[1]).toBe(TESTED_TITLE);
    const message = line[2].replace("$GITHUB_SHA", sha("a"));
    expect(message).toMatch(TESTED_MARK);
    expect(testedCommit([{ title: TESTED_TITLE, message }])).toBe(sha("a"));
    expect(testedCommit([])).toBeNull();
    expect(testedCommit([{ title: "other", message }])).toBeNull();
    expect(
      testedCommit([
        { title: TESTED_TITLE, message },
        { title: TESTED_TITLE, message: message.replace(sha("a"), sha("b")) },
      ]),
    ).toBeNull();
  });
  it("从最近的运行往前找，跳过本次、红的和没有注解的", async () => {
    const runs = [
      { id: 9, head_branch: "b", created_at: "2026-12-04T09:00:00Z" },
      { id: 8, head_branch: "b", created_at: "2026-12-04T08:00:00Z" },
      { id: 7, head_branch: "b", created_at: "2026-12-04T07:00:00Z" },
      { id: 6, head_branch: "b", created_at: "2026-12-04T06:00:00Z" },
      { id: 5, head_branch: "other", created_at: "2026-12-04T10:00:00Z" },
    ];
    const jobs = {
      9: [job("apple/changes", "success", 90), job("apple/iphone", "success")],
      8: [job("apple/changes", "success", 80), job("apple/iphone", "failure")],
      7: [job("apple/changes", "success", 70), job("apple/iphone", "success")],
      6: [job("apple/changes", "success", 60), job("apple/iphone", "success")],
      5: [job("apple/changes", "success", 50), job("apple/iphone", "success")],
    };
    const notes = { 70: [], 60: [{ title: TESTED_TITLE, message: `APPLE_TESTED ${sha("6")}` }] };
    const asked = [];
    const found = await findPullRequestCovered({
      repo: "o/r",
      branch: "b",
      runId: "9",
      getJson: async (endpoint) => {
        asked.push(endpoint);
        return { workflow_runs: runs };
      },
      getPages: async (endpoint, pick) => {
        const run = endpoint.match(/runs\/(\d+)\/jobs/u);
        if (run) return pick({ jobs: jobs[run[1]] });
        return pick(notes[endpoint.match(/check-runs\/(\d+)\//u)[1]] ?? []);
      },
    });
    expect(found).toEqual({ runId: "6", tested: sha("6") });
    expect(asked[0]).toContain("event=pull_request");
    expect(asked[0]).toContain("branch=b");
    expect(await findPullRequestCovered({ repo: "o/r", branch: "", runId: "9" })).toBeNull();
  });
  const scopeOf = (map) => async (files) => map.get(files) ?? { client: true, e2e: true };
  it("PR 自己碰了 App，但上次通过之后只合进了别处的改动：不占 Mac", async () => {
    const own = ["clients/apple/Sources/A.swift"];
    const since = ["scripts/operations/x.sh"];
    const result = await pullRequestScope({
      base: sha("b"),
      head: sha("h"),
      covered: async () => ({ runId: "6", tested: sha("6") }),
      diff: () => own,
      since: () => since,
      scope: scopeOf(
        new Map([
          [own, { client: true, e2e: true }],
          [since, { client: false, e2e: false }],
        ]),
      ),
    });
    expect(result).toMatchObject({ client: false, e2e: false, since: { runId: "6", files: 1 } });
  });
  it("上次通过之后又改了 App 或后端：照跑；只碰后端时只跑端到端", async () => {
    const own = ["clients/apple/Sources/A.swift"];
    const since = ["packages/application/src/x.ts"];
    const result = await pullRequestScope({
      base: sha("b"),
      head: sha("h"),
      covered: async () => ({ runId: "6", tested: sha("6") }),
      diff: () => own,
      since: () => since,
      scope: scopeOf(
        new Map([
          [own, { client: true, e2e: true }],
          [since, { client: false, e2e: true }],
        ]),
      ),
    });
    expect(result).toMatchObject({ client: false, e2e: true });
  });
  it("找不到上次通过的运行、比对不出改动时照原来的判断；PR 本身不碰就不去找", async () => {
    const own = ["clients/apple/Sources/A.swift"];
    const scope = scopeOf(new Map([[own, { client: true, e2e: true }]]));
    for (const [covered, diffSince] of [
      [async () => null, own],
      [async () => ({ runId: "6", tested: sha("6") }), null],
    ])
      expect(
        await pullRequestScope({
          base: sha("b"),
          head: sha("h"),
          covered,
          diff: () => own,
          since: () => diffSince,
          scope,
        }),
      ).toMatchObject({ client: true, e2e: true, since: null });
    let looked = false;
    const docs = ["docs/a.md"];
    expect(
      await pullRequestScope({
        base: sha("b"),
        head: sha("h"),
        covered: async () => {
          looked = true;
          return null;
        },
        diff: () => docs,
        scope: scopeOf(new Map([[docs, { client: false, e2e: false }]])),
      }),
    ).toMatchObject({ client: false, e2e: false });
    expect(looked).toBe(false);
  });
});

describe("同一个 PR 上次通过之后，只把 main 合进来、PR 自己的改动没变时不重跑 iPhone 检查", () => {
  const repo = () => {
    const root = mkdtempSync(path.join(tmpdir(), "apple-since-"));
    const run = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
    run("init", "-q", "-b", "main");
    run("config", "user.email", "t@example.com");
    run("config", "user.name", "t");
    const write = (file, text) => {
      mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
      writeFileSync(path.join(root, file), text);
    };
    const commit = (message) => {
      run("add", "-A");
      run("commit", "-q", "-m", message);
      return run("rev-parse", "HEAD");
    };
    const pullRef = (main, head) => {
      run("checkout", "-q", "--detach", main);
      run("merge", "-q", "--no-ff", "-m", "pull ref", head);
      return run("rev-parse", "HEAD");
    };
    const git = (command, args, options) =>
      args[0] === "fetch" ? "" : execFileSync(command, args, { ...options, cwd: root });
    return { run, write, commit, pullRef, git };
  };

  it("PR 合了 main（main 期间改了 250 个苹果端文件），PR 自己的 3 个文件没变：没有要重测的文件", () => {
    const { run, write, commit, pullRef, git } = repo();
    write("clients/apple/Sources/Shared.swift", "1");
    const base = commit("base");
    run("checkout", "-q", "-b", "pr");
    for (const name of ["A", "B", "C"]) write(`packages/application/src/${name}.ts`, "pr");
    const prHead = commit("pr");
    const tested = pullRef(base, prHead);
    run("checkout", "-q", "main");
    for (let index = 0; index < 250; index += 1)
      write(`clients/apple/Sources/Main${index}.swift`, String(index));
    const newMain = commit("main moves");
    run("checkout", "-q", "pr");
    run("merge", "-q", "--no-edit", "main");
    const mergedHead = run("rev-parse", "HEAD");
    const head = pullRef(newMain, mergedHead);
    expect(
      execFileSync("git", ["diff", "--name-only", tested, head], {
        cwd: run("rev-parse", "--show-toplevel"),
      })
        .toString()
        .split("\n")
        .filter(Boolean),
    ).toHaveLength(250);
    expect(pullRequestChangesSince(tested, head, git)).toEqual([]);
  });

  it("PR 自己又改了文件，或改了 main 也改过的同一个文件：这些文件要重测", () => {
    const { run, write, commit, pullRef, git } = repo();
    write("clients/apple/Sources/Shared.swift", "1");
    const base = commit("base");
    run("checkout", "-q", "-b", "pr");
    write("clients/apple/Sources/Own.swift", "pr");
    const tested = pullRef(base, commit("pr"));
    run("checkout", "-q", "main");
    write("clients/apple/Sources/Shared.swift", "main");
    write("clients/apple/Sources/Other.swift", "main");
    const newMain = commit("main moves");
    run("checkout", "-q", "pr");
    run("merge", "-q", "--no-edit", "main");
    write("clients/apple/Sources/Own.swift", "pr again");
    write("clients/apple/Sources/Shared.swift", "pr");
    const head = pullRef(newMain, commit("pr again"));
    expect(pullRequestChangesSince(tested, head, git)?.sort()).toEqual([
      "clients/apple/Sources/Own.swift",
      "clients/apple/Sources/Shared.swift",
    ]);
  });

  it("比的不是 PR 和 main 拼出来的合并提交、或拉不到提交时返回空，照原来的判断跑", () => {
    const { write, commit, git } = repo();
    write("a.txt", "1");
    const one = commit("one");
    write("a.txt", "2");
    const two = commit("two");
    expect(pullRequestChangesSince(one, two, git)).toBeNull();
    expect(pullRequestChangesSince("f".repeat(40), two, git)).toBeNull();
    expect(pullRequestChangesSince(null, two, git)).toBeNull();
  });
});

describe("PR 的改动范围只算 PR 自己改的文件，不把 main 在这期间的新改动算进来", () => {
  const sha = (letter) => letter.repeat(40);
  const drifted = [
    "clients/apple/App/ListenActivity/ListenActivityBundle.swift",
    "packages/application/src/ports/rule-review.ts",
    "scripts/ci/run.mjs",
  ];
  const own = ["scripts/ci/run.mjs", "docs/incidents-and-gates.md"];

  it("2026-12-07 PR 1087 的复现：PR 只改 scripts/ci，base 和测试合并提交之间 main 又走了，旧算法把 main 的 App 改动算成 PR 的，白占 4 小时 Mac", async () => {
    const stale = await pullRequestScope({
      base: sha("b"),
      head: sha("h"),
      covered: async () => null,
      diff: () => drifted,
    });
    expect(stale.client).toBe(true);
    const fixed = await pullRequestScope({
      base: sha("b"),
      head: sha("h"),
      covered: async () => null,
      diff: () => drifted,
      ownFiles: async () => own,
    });
    expect(fixed).toMatchObject({ client: false, e2e: false, mac: false, scroll: false });
    expect(fixed.files).toEqual(own);
  });

  it("文件列表取自 GitHub 的 PR 文件接口，改名的文件新旧两个名字都算", async () => {
    const asked = [];
    const files = await pullRequestFiles({
      repo: "o/r",
      number: "7",
      getPages: async (endpoint, pick) => {
        asked.push(endpoint);
        return pick([
          { filename: "a.ts" },
          { filename: "clients/apple/New.swift", previous_filename: "clients/apple/Old.swift" },
        ]);
      },
    });
    expect(asked).toEqual(["repos/o/r/pulls/7/files?per_page=100"]);
    expect(files).toEqual(["a.ts", "clients/apple/New.swift", "clients/apple/Old.swift"]);
  });

  it("没有 PR 号、读不到接口、或文件多到接口截断（3000）时说不知道，让调用方按都碰到处理", async () => {
    expect(await pullRequestFiles({ repo: "o/r", number: "" })).toBeNull();
    expect(
      await pullRequestFiles({
        repo: "o/r",
        number: "7",
        getPages: async () => {
          throw new Error("down");
        },
      }),
    ).toBeNull();
    expect(
      await pullRequestFiles({
        repo: "o/r",
        number: "7",
        getPages: async (_, pick) =>
          pick(Array.from({ length: 3000 }, (_, index) => ({ filename: `f${index}` }))),
      }),
    ).toBeNull();
    expect(
      (await pullRequestScope({ base: sha("b"), head: sha("h"), ownFiles: async () => null }))
        .client,
    ).toBe(true);
  });

  it("工作流把 PR 号交给脚本，脚本的命令行入口用 PR 文件接口，不再拿 base 和测试合并提交直接 diff", () => {
    const workflow = readFileSync(path.join(repositoryRoot, ".github/workflows/apple.yml"), "utf8");
    expect(workflow).toContain("PR_NUMBER: ${{ github.event.pull_request.number");
    const script = readFileSync(path.join(repositoryRoot, "scripts/ci/apple-scope.mjs"), "utf8");
    expect(script).toContain("ownFiles: pullRequestFiles");
  });
});
