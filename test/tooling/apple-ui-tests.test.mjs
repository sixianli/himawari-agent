import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { ciTestRuns, runByCi } from "../../clients/apple/scripts/check-ui-test-map.mjs";
import {
  enumCases,
  featureUiTests,
  maskSource,
  OWN_STEP_CLASSES,
  selectUiTests,
  testScenes,
} from "../../scripts/ci/apple-ui-tests.mjs";
import { repositoryRoot } from "../../scripts/ci/contracts.mjs";

const root = repositoryRoot;
const files = String(execFileSync("git", ["ls-files", "-z", "--", "clients/apple/"], { cwd: root }))
  .split("\0")
  .filter(Boolean);
const read = (file) => {
  try {
    return readFileSync(path.join(root, file), "utf8");
  } catch {
    return "";
  }
};
const pick = (changed) => selectUiTests({ changed, files, read });
const ids = (tests) => tests.map((test) => test.id);
const tests = featureUiTests(files, read);

describe("PR 上的示例场景 UI 测试只跑改动牵动到的", () => {
  it("每条示例场景 UI 测试都读出它打开的场景，读不出的只有不开示例场景的那条", () => {
    expect(tests.length).toBeGreaterThan(50);
    expect(
      tests.some((test) => OWN_STEP_CLASSES.some((name) => test.id.includes(`/${name}/`))),
    ).toBe(false);
    expect(ids(tests.filter((test) => test.scenes === null))).toEqual([
      "HimawariUITests/ApprovalsTests/testTappingANotificationBannerKeepsTheAppRunning",
    ]);
    const scrolling = tests.find((test) =>
      test.id.endsWith("/testEverySettingsPageScrollsToItsLastLineAtTheLargestTextSize"),
    );
    expect([...scrolling.scenes]).toEqual(
      enumCases(read("clients/apple/Sources/HimawariManage/ManageDemo.swift"), "ManageDemoScreen"),
    );
    expect(scrolling.scenes.has("05-memory")).toBe(true);
  });

  it("测试调用的同文件辅助函数里打开的场景也算这条测试的", () => {
    const source = [
      "final class XTests: XCTestCase {",
      "    func testA() { open() }",
      '    private func open() { _ = DemoApp.launch("04-chat") // "05-memory"',
      "    }",
      "}",
    ].join("\n");
    const [only] = testScenes("XTests", source, new Set(["04-chat", "05-memory"]));
    expect(only.id).toBe("HimawariUITests/XTests/testA");
    expect([...only.scenes]).toEqual(["04-chat"]);
    expect(maskSource('a "{" b').length).toBe(7);
  });

  it("改定时提醒详情页，跑打开定时提醒页的测试，不跑聊天输入框的测试", () => {
    const { run, skip, reason } = pick([
      "clients/apple/Sources/HimawariManage/Timers/TimerDetailPage.swift",
    ]);
    expect(reason).toBe("affected");
    expect(run.length).toBeGreaterThan(0);
    expect(ids(run)).toContain(
      "HimawariUITests/SettingsPagesTests/testEverySettingsPageScrollsToItsLastLineAtTheLargestTextSize",
    );
    expect(ids(run).some((id) => id.includes("/ChatComposerTests/"))).toBe(false);
    expect(ids(skip)).toContain(
      "HimawariUITests/ChatComposerTests/testTypingBringsUpTheSendButton",
    );
  });

  it("只改了某个测试文件，就跑这个文件里的全部测试", () => {
    const { run } = pick(["clients/apple/App/UITests/ChatOptionsTests.swift"]);
    expect(run.length).toBe(tests.filter((test) => test.id.includes("/ChatOptionsTests/")).length);
    expect(run.every((test) => test.id.includes("/ChatOptionsTests/"))).toBe(true);
  });

  it.each([
    ["clients/apple/App/Himawari.xcodeproj/project.pbxproj", "all:project"],
    [
      "clients/apple/App/UITests/DemoSceneSupport.swift",
      "all:clients/apple/App/UITests/DemoSceneSupport.swift",
    ],
    ["clients/apple/Sources/HimawariShell/Resources/Assets.xcassets/Contents.json", "all:"],
  ])("改了 %s 认不出牵动哪些场景，全跑", (file, reason) => {
    const picked = pick([file]);
    expect(picked.reason.startsWith(reason)).toBe(true);
    expect(picked.run.length).toBe(tests.length);
    expect(picked.skip).toEqual([]);
  });

  it("只改了说明文字、更新记录或后端，就一条也不跑", () => {
    expect(
      pick(["docs/glossary.md", "clients/apple/Sources/HimawariManage/Changes/x.txt"]).run,
    ).toEqual([]);
    expect(pick(["packages/domain/src/index.ts"]).run).toEqual([]);
  });

  it("工作流里的示例场景 UI 测试步骤把挑剩的用 -skip-testing 跳过，每条测试仍登记在 CI 里会跑", () => {
    const workflow = readFileSync(path.join(root, ".github/workflows/apple.yml"), "utf8");
    expect(workflow).toContain('node scripts/ci/apple-ui-tests.mjs "$PR_BASE" "$GITHUB_SHA"');
    expect(workflow).toContain("node scripts/ci/apple-ui-tests.mjs --all");
    expect(workflow).toContain("$UI_TESTS_SKIP");
    expect(workflow).toContain("needs.changes.outputs.ui_tests_run == 'true'");
    const runs = ciTestRuns({
      workflows: [{ file: "apple.yml", source: workflow }],
      readScript: read,
    });
    for (const test of tests) expect(runByCi(test.id, runs), test.id).toBe(true);
  });
});
