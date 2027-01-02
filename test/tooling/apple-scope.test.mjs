import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
  appleBuildRoots,
  appleInputFilter,
  changedFiles,
  decideEndToEnd,
  endToEndPlan,
  findPullRequestCovered,
  forPullRequests,
  openBackendImports,
  pullRequestFiles,
  pullRequestRunCovered,
  pullRequestScope,
  sinceReleaseBase,
  startedOnTimeTonight,
  TESTED_MARK,
  TESTED_TITLE,
  testedCommit,
  touchesAppleClient,
  workspaceRoots,
} from "../../scripts/ci/apple-scope.mjs";
import { repositoryRoot } from "../../scripts/ci/contracts.mjs";
import { NIGHTLY_RUN_TITLE } from "../../scripts/ci/main-green.mjs";

describe("Apple 工作流按改动决定要不要占 Mac 机器", () => {
  it("改了 iPhone 客户端、Apple 工作流或这个判断脚本时要跑", () => {
    expect(touchesAppleClient(["src/a.ts", "clients/apple/Sources/X.swift"])).toBe(true);
    expect(touchesAppleClient([".github/workflows/apple.yml"])).toBe(true);
    expect(touchesAppleClient(["scripts/ci/apple-scope.mjs"])).toBe(true);
    expect(touchesAppleClient(["scripts/ci/main-green.mjs"])).toBe(true);
  });

  it("GitHub 的定时晚到几小时时，生产机已经准点触发过就不再跑一遍；没触发过、昨晚的、手动跑的都不算，读不到时照跑", async () => {
    const now = Date.parse("2026-12-23T22:53:00Z");
    const started = (over) => ({
      display_title: NIGHTLY_RUN_TITLE,
      created_at: "2026-12-23T15:30:02Z",
      ...over,
    });
    const asked = [];
    const answer = (...runs) =>
      startedOnTimeTonight({
        workflow: "mac-release.yml",
        repo: "o/r",
        now,
        read: async (endpoint) => {
          asked.push(endpoint);
          return { workflow_runs: runs };
        },
      });
    expect(await answer(started())).toBe(true);
    expect(asked[0]).toContain(
      "workflows/mac-release.yml/runs?branch=main&event=workflow_dispatch&per_page=",
    );
    expect(await answer()).toBe(false);
    expect(await answer(started({ created_at: "2026-12-22T15:30:02Z" }))).toBe(false);
    expect(await answer(started({ display_title: "Mac release" }))).toBe(false);
    const unreadable = async () => {
      throw new Error("HTTP 502");
    };
    expect(await startedOnTimeTonight({ workflow: "mac-release.yml", now, read: unreadable })).toBe(
      false,
    );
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
    expect(unchanged.stdout).toBe(`client=false\nbase=${head}\n`);
    commit("docs/notes.md");
    expect(run().stdout).toBe(`client=false\nbase=${base}\n`);
    commit("server.ts");
    expect(run().stdout).toBe(`client=false\nbase=${base}\n`);
    commit("clients/apple/Sources/App.swift");
    const result = run();
    expect(result.stdout).toBe(`client=true\nbase=${base}\n`);
    expect(result.stderr).toContain(`APPLE_SCOPE client=true base=${base} files=3`);
  });
});

describe("iPhone 端到端测试只在改动碰得到 App 或它的后端时才占 Mac", () => {
  const workspaces = workspaceRoots(repositoryRoot);
  const imports = openBackendImports({ root: repositoryRoot });
  const reaches = imports.reach;
  afterAll(() => imports.close());
  const realPullRequests = {
    "PR 936 只改运维脚本和它的测试": [
      "scripts/operations/production-ops.sh",
      "test/tooling/production-ops.test.mjs",
    ],
    "PR 978 改上线工作流和平台说明": [
      ".github/workflows/release-acceptance.yml",
      "ci/policy.json",
      "scripts/platform-assumptions.json",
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
      expect(await decideEndToEnd(files, { workspaces, reaches })).toBe(false);
    });
  it("2026-12-03 的 PR 972 改了端到端测试后端真会引用的服务端代码，照跑", async () => {
    const files = [
      "apps/agent-service/src/production-owner-steering.ts",
      "docs/incidents-and-gates.md",
      "packages/application/src/ports/intelligence.ts",
      "packages/application/src/services/attachment-tags.ts",
    ];
    expect(endToEndPlan(files, workspaces)).toBe("graph");
    expect(await decideEndToEnd(files, { workspaces, reaches })).toBe(true);
  });
  it("2026-12-19 的 PR 1464 改了端到端后台当程序起的浏览器程序，没人 import 它也照跑", async () => {
    const files = [
      "docs/incidents/I-261218-m2at.md",
      "packages/runtime-sandbox/computer-image/himawari-browser.mjs",
      "test/integration/browser-live.test.ts",
    ];
    expect(endToEndPlan(files, workspaces)).toBe("graph");
    expect(await reaches(files)).toBe(false);
    expect(await decideEndToEnd(files, { workspaces, reaches })).toBe(true);
  });
  it("[ADR-0381] 端到端后台里那台 Mac 用到的设备程序，改了照跑", async () => {
    const files = ["test/fixtures/product-path-device-client.ts"];
    expect(await decideEndToEnd(files, { workspaces, reaches })).toBe(true);
  });
  it("按路径提到改动文件的代码，只有它本身在端到端引用链上才算", async () => {
    const reached = [];
    const reaches = async (files) => {
      reached.push(files);
      return files.includes("test/fixtures/runner.ts");
    };
    const mentionedBy = (files) =>
      files.includes("tools/run.mjs") ? ["test/fixtures/runner.ts"] : [];
    expect(await decideEndToEnd(["tools/run.mjs"], { workspaces, reaches, mentionedBy })).toBe(
      true,
    );
    expect(reached).toEqual([["tools/run.mjs"], ["test/fixtures/runner.ts"]]);
    expect(await decideEndToEnd(["tools/other.mjs"], { workspaces, reaches, mentionedBy })).toBe(
      false,
    );
    expect(
      await decideEndToEnd(["tools/run.mjs"], {
        workspaces,
        reaches: async () => false,
        mentionedBy: () => {
          throw new Error("git grep failed");
        },
      }),
    ).toBe(true);
  });
  it("后端引用链深处的文件也认得出", async () => {
    expect(await reaches(["packages/persistence-sqlite/src/state-root-lock.ts"])).toBe(true);
    expect(await reaches(["scripts/operations/production-ops.sh"])).toBe(false);
  });
  it("同时问几次各答各的，不会拿别人问的文件来答", async () => {
    const deep = ["packages/persistence-sqlite/src/state-root-lock.ts"];
    const unrelated = ["scripts/operations/production-ops.sh"];
    expect(await Promise.all([reaches(deep), reaches(unrelated), reaches(deep)])).toEqual([
      true,
      false,
      true,
    ]);
  });
  it("没人给现成的引用关系时自己算一遍，用完就关", async () => {
    expect(await decideEndToEnd(["test/ios-e2e-nowhere.ts"], { workspaces })).toBe(false);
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
      await openBackendImports({
        load: async () => {
          throw new Error("vitest missing");
        },
      }).reach(["scripts/x.mjs"]),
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
  it("PR 只看合并前那台 Mac 用得到的脚本，出包脚本不算；main 上连整套测试用的脚本也算", () => {
    const forPull = appleInputFilter({ startsFrom: forPullRequests });
    const forMain = appleInputFilter();
    const scripts = "clients/apple/scripts";
    for (const file of [`${scripts}/suite-build.sh`, `${scripts}/mac-app-and-unit-tests.sh`])
      expect([forPull(file), forMain(file)], file).toEqual([true, true]);
    for (const file of [`${scripts}/mac-publish.sh`, `${scripts}/testflight.sh`])
      expect([forPull(file), forMain(file)], file).toEqual([false, true]);
    expect(forMain(`${scripts}/e2e.sh`)).toBe(true);
    expect(touchesAppleClient(["scripts/ci/iphone-suite.mjs"], forPull)).toBe(true);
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
  it("没分到 Mac、重排几次才绿的运行：GitHub 重排时复制出来的 apple/changes 不带注解，要认第一次尝试留下的标记", async () => {
    const run = { id: 51372105469, head_branch: "b", created_at: "2026-12-23T15:42:46Z" };
    const attempt = (number, scope, iphone, conclusion) => [
      { ...job("apple/changes", "success", scope), run_attempt: number },
      { ...job("apple/iphone", conclusion, iphone), run_attempt: number },
    ];
    const last = attempt(3, 158749290247, 158749288417, "success");
    const every = [
      ...attempt(1, 158719753056, 158723825483, "cancelled"),
      ...attempt(2, 158737430777, 158737428388, "cancelled"),
      ...last,
    ];
    const tested = "3bd766fa837e0976f9be96687e0bcd4110b5baae";
    const notes = {
      158719753056: [
        { title: "", message: "Node.js 20 is deprecated." },
        { title: TESTED_TITLE, message: `APPLE_TESTED ${tested}` },
      ],
    };
    expect(
      await findPullRequestCovered({
        repo: "o/r",
        branch: "b",
        runId: "51386678524",
        getJson: async () => ({ workflow_runs: [run] }),
        getPages: async (endpoint, pick) => {
          const copy = endpoint.match(/check-runs\/(\d+)\//u);
          if (copy) return pick(notes[copy[1]] ?? []);
          return pick({ jobs: endpoint.includes("filter=all") ? every : last });
        },
      }),
    ).toEqual({ runId: "51372105469", tested });
  });
  const app = ["clients/apple/Sources/HimawariChat/ChatView.swift"];
  const scopeAfter = (since, covered = async () => ({ runId: "6", tested: sha("6") })) =>
    pullRequestScope({
      base: sha("b"),
      head: sha("h"),
      covered,
      diff: (from) => (from === sha("b") ? app : since),
    });
  it("PR 自己碰了 App，但上次通过之后只合进了别处的改动：不占 Mac；又改了 App 就照跑", async () => {
    expect(await scopeAfter(["scripts/operations/x.sh"])).toMatchObject({
      client: false,
      since: { runId: "6", files: 1 },
    });
    expect(await scopeAfter(["packages/application/src/x.ts"])).toMatchObject({ client: false });
    expect(await scopeAfter(app)).toMatchObject({ client: true, since: { runId: "6" } });
  });
  it("找不到上次通过的运行、比对不出改动时照原来的判断；PR 本身不碰就不去找", async () => {
    expect(await scopeAfter(["docs/a.md"], async () => null)).toMatchObject({
      client: true,
      since: null,
    });
    expect(await scopeAfter(null)).toMatchObject({ client: true, since: null });
    let looked = false;
    expect(
      await pullRequestScope({
        base: sha("b"),
        head: sha("h"),
        covered: async () => {
          looked = true;
          return null;
        },
        diff: () => ["docs/a.md"],
      }),
    ).toMatchObject({ client: false });
    expect(looked).toBe(false);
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
    expect(fixed).toMatchObject({ client: false, since: null });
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
