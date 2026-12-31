import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  BACKEND_START_SECONDS,
  changedTests,
  featureUiTests,
  fitInTime,
  guardingTests,
  maskSource,
  membersOf,
  OWN_STEP_CLASSES,
  PULL_REQUEST_TEST_SECONDS,
  SECONDS_WHEN_NEVER_MEASURED,
  smokeTest,
  touchesTheMacWindows,
  UI_TEST_MAP,
  UI_TESTS_DIR,
} from "../../scripts/ci/apple-ui-tests.mjs";
import { repositoryRoot } from "../../scripts/ci/contracts.mjs";

const files = String(
  execFileSync("git", ["ls-files", "-z", "--", "clients/apple/"], { cwd: repositoryRoot }),
)
  .split("\0")
  .filter(Boolean);
const read = (file) => {
  try {
    return readFileSync(path.join(repositoryRoot, file), "utf8");
  } catch {
    return "";
  }
};
const chat = `${UI_TESTS_DIR}ChatComposerTests.swift`;
const support = `${UI_TESTS_DIR}DemoSceneSupport.swift`;
const endToEnd = `${UI_TESTS_DIR}EndToEndTests.swift`;
const pick = (changed, was) =>
  changedTests({ changed, files, read, before: (file) => was[file] ?? read(file) });
const units = (tests) => tests.map((test) => `${test.why} ${test.unit}`);
const typing = "HimawariUITests/ChatComposerTests/testTypingBringsUpTheSendButton";

describe("合并前只跑这个 PR 新增或改动的界面测试（ADR 0373）", () => {
  it("改 App 代码、说明或后端，一条界面测试也不跑，留给合并后的整套测试", () => {
    expect(
      pick(
        [
          "clients/apple/Sources/HimawariManage/Timers/TimerDetailPage.swift",
          "clients/apple/App/Himawari.xcodeproj/project.pbxproj",
          "docs/glossary.md",
          "packages/domain/src/index.ts",
        ],
        {},
      ),
    ).toEqual([]);
  });

  it("新加的一条只跑这一条，同文件里没动的不跑", () => {
    const without = read(chat).replace("func testTypingBringsUpTheSendButton(", "func notHereYet(");
    expect(units(pick([chat], { [chat]: without }))).toEqual([`new ui:${typing}`]);
  });

  it("改了一条测试的内容就跑这一条，只改注释或空白不算", () => {
    const at = read(chat).indexOf("func testTypingBringsUpTheSendButton(");
    const open = read(chat).indexOf("{", at) + 1;
    const edited = (text) => `${read(chat).slice(0, open)}${text}${read(chat).slice(open)}`;
    expect(units(pick([chat], { [chat]: edited("\n        _ = 1\n") }))).toEqual([
      `changed ui:${typing}`,
    ]);
    expect(pick([chat], { [chat]: edited("\n        // 说明\n\n") })).toEqual([]);
  });

  it("改了同文件或公用文件里的辅助函数，跑用到它的测试，不跑没用到的", () => {
    const text = [
      "final class XTests: XCTestCase {",
      '    private let wanted = "a"',
      "    override func setUp() { ready() }",
      "    func testA() { open(); _ = wanted }",
      "    func testB() { shared() }",
      "    func testC() {}",
      "    private func open() { deeper() }",
      "    private func deeper() { _ = 1 }",
      "}",
    ].join("\n");
    const own = `${UI_TESTS_DIR}XTests.swift`;
    const helper = `${UI_TESTS_DIR}XSupport.swift`;
    const now = { [own]: text, [helper]: "func shared() { _ = 1 }\nfunc ready() { _ = 1 }" };
    const run = (was, changed) =>
      changedTests({
        changed,
        files: Object.keys(now),
        read: (file) => now[file],
        before: (file) => ({ ...now, ...was })[file],
      }).map((test) => `${test.why} ${test.unit.split("/").at(-1)}`);
    expect(run({ [own]: text.replace("deeper() { _ = 1 }", "deeper() { _ = 2 }") }, [own])).toEqual(
      ["helper testA"],
    );
    expect(run({ [own]: text.replace('"a"', '"b"') }, [own])).toEqual(["helper testA"]);
    expect(
      run({ [helper]: now[helper].replace("shared() { _ = 1 }", "shared() { _ = 2 }") }, [helper]),
    ).toEqual(["helper testB"]);
    expect(
      run({ [helper]: now[helper].replace("ready() { _ = 1 }", "ready() { _ = 2 }") }, [helper]),
    ).toEqual(["helper testA", "helper testB", "helper testC"]);
  });

  it("公用文件里给审计写的自查不算到别的测试类头上，只挑真的存在的测试", () => {
    const checks = `${UI_TESTS_DIR}ScreenContrastChecks.swift`;
    expect([...membersOf(read(checks)).keys()].some((name) => name.startsWith("test"))).toBe(true);
    const real = new Set(featureUiTests(files, read).map((test) => `ui:${test.id}`));
    const invented = (file, was) =>
      pick([file], { [file]: was })
        .map((test) => test.unit)
        .filter((unit) => unit.startsWith("ui:") && !real.has(unit));
    expect(invented(checks, "")).toEqual([]);
    expect(invented(support, read(support).replaceAll("{", "{ _ = 1;"))).toEqual([]);
  });

  it("端到端用例也一样；无障碍审计的改动不在合并前跑", () => {
    const first = /func (test\w+)\(/u.exec(read(endToEnd))[1];
    const was = read(endToEnd).replace(`func ${first}(`, "func notHereYet(");
    expect(units(pick([endToEnd], { [endToEnd]: was }))).toEqual([
      `new e2e:HimawariUITests/EndToEndTests/${first}`,
    ]);
    const audit = `${UI_TESTS_DIR}AccessibilityAuditTests.swift`;
    expect(pick([audit], { [audit]: "" })).toEqual([]);
  });

  it("真实历史：提交 734e7dd9a 改了数颜色的辅助函数，只挑出用到它的气泡颜色测试", () => {
    const show = (ref, file) => {
      try {
        return String(
          execFileSync("git", ["show", `${ref}:${file}`], {
            cwd: repositoryRoot,
            maxBuffer: 64 * 1024 * 1024,
            stdio: ["ignore", "pipe", "ignore"],
          }),
        );
      } catch {
        return undefined;
      }
    };
    const commit = "734e7dd9a";
    if (show(commit, chat) === undefined) return;
    const picked = changedTests({
      changed: [chat],
      files: [chat, support],
      read: (file) => show(commit, file),
      before: (file) => show(`${commit}^`, file),
    });
    expect(units(picked)).toEqual([
      "helper ui:HimawariUITests/ChatComposerTests/testAChosenBubbleColorShowsOnYourMessageAndNoChoiceKeepsTheDefault",
    ]);
  });

  it("字符串和注释里的花括号不影响切分", () => {
    expect(maskSource('a "{" b').length).toBe(7);
    const members = membersOf('func a() { _ = "}" /* } */ }\nvar b: Int { 1 }\nlet c = 2\n');
    expect([...members.keys()]).toEqual(["a", "b", "c"]);
  });
});

describe("挑出来的测试按 main 上量到的用时装进 8 分钟", () => {
  const test = (unit, why = "changed") => ({ unit, why });

  it("新增的排最前，装不下的列出来留给合并后，不悄悄丢", () => {
    const many = Array.from({ length: 30 }, (_, index) => test(`ui:T/C/test${index}`));
    const { run, left, seconds } = fitInTime(many);
    expect(run.length).toBe(Math.floor(PULL_REQUEST_TEST_SECONDS / SECONDS_WHEN_NEVER_MEASURED.ui));
    expect(run.length + left.length).toBe(30);
    expect(seconds).toBeLessThanOrEqual(PULL_REQUEST_TEST_SECONDS);
  });

  it("量过的按量到的算；第一条端到端加上起后端的时间；只有一条也超时照样跑这一条", () => {
    expect(fitInTime([test("ui:a")], { "ui:a": 7 }).seconds).toBe(7);
    expect(fitInTime([test("e2e:a"), test("e2e:b")], { "e2e:a": 10, "e2e:b": 10 }).seconds).toBe(
      20 + BACKEND_START_SECONDS,
    );
    const slow = fitInTime([test("e2e:a"), test("ui:b")], { "e2e:a": 5000, "ui:b": 1 });
    expect(slow.run.map((each) => each.unit)).toEqual(["e2e:a"]);
    expect(slow.left.map((each) => each.unit)).toEqual(["ui:b"]);
  });
});

describe("反复出过事的界面，改到画它的代码就在合并前跑看着它的测试（I-261130-t6s2）", () => {
  const map = JSON.parse(read(UI_TEST_MAP));
  const beside =
    "ui:HimawariUITests/ChatComposerTests/testMessagesScrolledUnderTheTopStillShowBesideHimawari";
  const broughtTheBarBack = [
    "clients/apple/App/UITests/VoiceCallTests.swift",
    "clients/apple/Sources/HimawariChat/ChatPuck.swift",
    "clients/apple/Sources/HimawariChat/ChatView.swift",
  ];

  it("把整条遮挡带回来的提交 55bce174f 改的这几个文件，原来一条也挑不到，现在挑得到，只挑一次", () => {
    expect(pick(broughtTheBarBack, {}).map((test) => test.unit)).not.toContain(beside);
    const guards = guardingTests({ changed: broughtTheBarBack, map });
    expect(guards.filter((test) => test.unit === beside)).toEqual([{ unit: beside, why: "guard" }]);
  });

  it("把项目输出页合成一段字的提交 93fd66e4ef 只改 App 代码，也挑得到看着它的那条（I-261231-avxz）", () => {
    expect(
      guardingTests({
        changed: ["clients/apple/Sources/HimawariManage/Projects/ProjectOutputPage.swift"],
        map,
      }).map(({ unit }) => unit),
    ).toEqual([
      "ui:HimawariUITests/SettingsPagesTests/testAFinishedProjectOpensAndShowsItsProofAndAnUnfinishedOneSaysWhatIsMissing",
    ]);
  });

  it("同一个提交改的试跑那张表，也挑得到看着它的那条（I-261231-avxz 第 2 次）", () => {
    expect(
      guardingTests({
        changed: ["clients/apple/Sources/HimawariManage/Skills/SkillTrialPages.swift"],
        map,
      }).map(({ unit }) => unit),
    ).toContain(
      "ui:HimawariUITests/SettingsPagesTests/testATrialShowsBothSidesAndASkillWithoutOneShowsNoTrial",
    );
  });

  it("反向：没碰聊天顶上的改动不多跑", () => {
    expect(
      guardingTests({ changed: ["clients/apple/Sources/HimawariManage/Changes/a.txt"], map }),
    ).toEqual([]);
    expect(guardingTests({ changed: broughtTheBarBack, map: {} })).toEqual([]);
  });
});

describe("改了跑界面测试这一步自己的脚本时，跑一条最短的证明它还能用", () => {
  const sources = { files, read };
  it("改脚本才跑，改别的不跑；有实测用时就选最短的", () => {
    expect(smokeTest({ changed: ["clients/apple/Sources/A.swift"], ...sources })).toEqual([]);
    for (const file of [
      ".github/workflows/apple.yml",
      "scripts/ci/iphone-suite.mjs",
      "clients/apple/scripts/suite-machine.sh",
    ])
      expect(smokeTest({ changed: [file], ...sources })).toHaveLength(1);
    expect(
      smokeTest({ changed: ["scripts/ci/iphone-suite.mjs"], ...sources }, { [`ui:${typing}`]: 3 }),
    ).toEqual([{ unit: `ui:${typing}`, why: "smoke" }]);
  });

  it("界面测试清单不含审计和端到端，它们各有自己的跑法", () => {
    const tests = featureUiTests(files, read);
    expect(tests.length).toBeGreaterThan(50);
    expect(
      tests.some((test) => OWN_STEP_CLASSES.some((name) => test.id.includes(`/${name}/`))),
    ).toBe(false);
  });
});

describe("改了 Mac 界面的 PR 要截主窗口和设置窗口的每一页", () => {
  it("只有 Mac 才用的界面、尺寸和截图脚本算，手机页面和测试不算", () => {
    for (const file of [
      "clients/apple/Sources/HimawariMacUI/MacMainView.swift",
      "clients/apple/Sources/HimawariManage/Mac/MacFilesPage.swift",
      "clients/apple/Sources/HimawariDesign/Generated/DesignTokens.swift",
      "clients/apple/App/macOS/HimawariMacApp.swift",
      "clients/apple/scripts/mac-ui-review.sh",
      ".github/workflows/apple.yml",
    ])
      expect(touchesTheMacWindows(["docs/x.md", file]), file).toBe(true);
    expect(
      touchesTheMacWindows([
        "clients/apple/Sources/HimawariManage/HerPage.swift",
        "clients/apple/Tests/HimawariMacUITests/MacMainTests.swift",
        "clients/apple/Sources/HimawariCore/Machine.swift",
      ]),
    ).toBe(false);
  });
});
