import { spawnSync } from "node:child_process";
import {
  chmodSync,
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
import { afterEach, describe, expect, it } from "vitest";
import { parse } from "yaml";
import { DEMO_SCENES } from "../../scripts/ci/apple-audit-scenes.mjs";
import { MOST_SCENES, scenesToShow } from "../../scripts/ci/apple-screens.mjs";
import { repositoryRoot } from "../../scripts/ci/contracts.mjs";

const temporary = [];
afterEach(() => {
  for (const directory of temporary.splice(0)) rmSync(directory, { recursive: true, force: true });
});

const sources = "clients/apple/Sources";
const pages = Array.from({ length: 10 }, (_, index) => ({
  route: `page${"abcdefghij"[index]}`,
  view: `Page${"ABCDEFGHIJ"[index]}`,
  scene: `page-${index}`,
}));

function app() {
  const cases = pages.map(({ route, scene }) => `    case ${route} = "${scene}"`).join("\n");
  const arms = pages.map(({ route }) => `        case .${route}: hub([.${route}])`).join("\n");
  const shown = pages.map(({ route, view }) => `            case .${route}: ${view}()`).join("\n");
  return {
    [DEMO_SCENES]: `import SwiftUI\nenum DemoScene: String {\n    case chat = "chat"\n${cases}\n    case moving = "motion-wave"\n}\nstruct DemoSceneView: View {\n    var body: some View {\n        switch scene {\n        case .chat: ChatPage()\n${arms}\n        }\n    }\n    func hub(_ path: [HubPage.Page]) -> some View { HubPage(path: path) }\n}\n`,
    [`${sources}/Hub/HubPage.swift`]: `import SwiftUI\nstruct HubPage: View {\n    var body: some View {\n        List {}.navigationDestination(for: Page.self) { page in\n            switch page {\n${shown}\n            }\n        }\n    }\n}\n`,
    ...Object.fromEntries(
      pages.map(({ view }) => [
        `${sources}/Hub/${view}.swift`,
        `import SwiftUI\nstruct ${view}: View {\n    var body: some View { Row(title: "x") }\n}\n`,
      ]),
    ),
    [`${sources}/Design/Row.swift`]:
      "import SwiftUI\nstruct Row: View {\n    var body: some View { Text(title) }\n}\n",
    [`${sources}/Chat/ChatPage.swift`]:
      "import SwiftUI\nstruct ChatPage: View {\n    var body: some View { Bubble() }\n}\n",
    [`${sources}/Chat/Bubble.swift`]:
      "import SwiftUI\nstruct Bubble: View {\n    var body: some View { Text(ChatClock.now) }\n}\n",
    [`${sources}/Chat/ChatClock.swift`]:
      "import Foundation\nenum ChatClock {\n    static let now = 1\n}\n",
  };
}

function choose(changed, { tree = app(), before = tree, most } = {}) {
  return scenesToShow({
    changed,
    files: Object.keys(tree),
    read: (file) => tree[file] ?? "",
    before: (file) => before[file] ?? "",
    ...(most === undefined ? {} : { most }),
  });
}

describe("按改到的界面文件挑要截图的示例场景（ADR 0373）", () => {
  it("改哪一页就截打开那一页的场景，不截同一个入口下面的别的页", () => {
    expect(choose([`${sources}/Hub/PageC.swift`])).toEqual({ show: ["page-2"], left: [] });
    expect(choose([`${sources}/Chat/Bubble.swift`])).toEqual({ show: ["chat"], left: [] });
  });

  it("好多页共用的零件只加一张，已经要截的页里有它就不再加", () => {
    const row = `${sources}/Design/Row.swift`;
    expect(choose([row]).show).toHaveLength(1);
    expect(choose([row, `${sources}/Hub/PageC.swift`]).show).toEqual(["page-2"]);
  });

  it("不画界面的代码、服务器代码、测试和删掉的文件不截图", () => {
    for (const file of [
      `${sources}/Chat/ChatClock.swift`,
      "packages/domain/src/index.ts",
      "clients/apple/App/UITests/ChatTests.swift",
      `${sources}/Chat/Gone.swift`,
    ])
      expect(choose([file]), file).toEqual({ show: [], left: [] });
  });

  it("只改了截图脚本自己时也截一页，让改动在真 Mac 上跑一次", () => {
    const script = "clients/apple/scripts/ui-review.sh";
    expect(choose([script])).toEqual({ show: ["chat"], left: [] });
    expect(choose([script, `${sources}/Hub/PageC.swift`]).show).toEqual(["page-2"]);
  });

  it("新加的示例场景排最前，动效场景不算", () => {
    const tree = app();
    const before = {
      ...tree,
      [DEMO_SCENES]: tree[DEMO_SCENES]
        .replace('    case pagef = "page-5"\n', "")
        .replace('    case moving = "motion-wave"\n', ""),
    };
    expect(choose([DEMO_SCENES, `${sources}/Hub/PageC.swift`], { tree, before }).show).toEqual([
      "page-5",
      "page-2",
    ]);
  });

  it("改的页太多就每个文件轮着来，截不下的列出来", () => {
    const changed = pages.map(({ view }) => `${sources}/Hub/${view}.swift`);
    const { show, left } = choose(changed);
    expect(show).toHaveLength(MOST_SCENES);
    expect([...show, ...left].sort()).toEqual(pages.map(({ scene }) => scene).sort());
  });
});

const TOOLS = {
  xcodebuild: '[ "$1" = "-version" ] || echo "xcodebuild $*" >> "$CALLS"',
  taskpolicy: 'echo "taskpolicy $*" >> "$CALLS"',
  plutil: "echo win.example.app",
  pgrep: "echo 4242",
  pkill: 'echo "pkill $*" >> "$CALLS"',
  ps: 'echo "4242 $LOAD"',
  sleep: "exit 0",
  sips: 'echo "  pixelWidth: 1206"',
  date: 'n=$(cat "$BOX/clock"); echo $((n + 1)) > "$BOX/clock"; echo "$n"',
  xcrun: `echo "$*" >> "$CALLS"
case "$2" in
  get_app_container) echo "$BOX/container" ;;
  ui) echo "$5" > "$BOX/appearance" ;;
  launch)
    scene=$(printf '%s\\n' "$@" | grep -A1 HimawariDemoScene | tail -1)
    [ "$scene" = "$BROKEN" ] || printf '%s' "$scene" > "$BOX/container/tmp/himawari-demo-scene-shown" ;;
  io) printf '%s-%s' "$(cat "$BOX/container/tmp/himawari-demo-scene-shown")" "$(cat "$BOX/appearance")" > "\${6}" ;;
  bootstatus) [ -z "$STUCK_BOOT" ] || exec /bin/sleep 30 ;;
esac`,
};

function takeScreens({ args = [], load = "3", broken = "", stuckBoot = "" } = {}) {
  const box = mkdtempSync(path.join(tmpdir(), "apple-screens-"));
  temporary.push(box);
  mkdirSync(path.join(box, "bin"));
  mkdirSync(path.join(box, "container/tmp"), { recursive: true });
  mkdirSync(path.join(box, "Himawari.app"));
  writeFileSync(path.join(box, "clock"), "1000");
  writeFileSync(path.join(box, "calls"), "");
  for (const [name, body] of Object.entries(TOOLS)) {
    const file = path.join(box, "bin", name);
    writeFileSync(file, `#!/usr/bin/env bash\n${body}\n`);
    chmodSync(file, 0o755);
  }
  const out = path.join(box, "screens");
  const result = spawnSync(
    path.join(repositoryRoot, "clients/apple/scripts/ui-review.sh"),
    [
      "--only",
      "04-chat,05-memory",
      "--out",
      out,
      "--app",
      path.join(box, "Himawari.app"),
      "--simulator",
      "PHONE",
      ...args,
    ],
    {
      encoding: "utf8",
      timeout: 60_000,
      env: {
        ...process.env,
        PATH: `${path.join(box, "bin")}:${process.env.PATH}`,
        HIMAWARI_APPLE_CACHE: path.join(box, "cache"),
        BOX: box,
        CALLS: path.join(box, "calls"),
        LOAD: load,
        BROKEN: broken,
        STUCK_BOOT: stuckBoot,
      },
    },
  );
  return {
    status: result.status,
    output: `${result.stdout}${result.stderr}`,
    shots: existsSync(out) ? readdirSync(out).sort() : [],
    calls: readFileSync(path.join(box, "calls"), "utf8"),
  };
}

function releaseBuild() {
  const box = mkdtempSync(path.join(tmpdir(), "release-build-"));
  temporary.push(box);
  const calls = path.join(box, "calls");
  mkdirSync(path.join(box, "bin"));
  const xcodebuild = path.join(box, "bin/xcodebuild");
  writeFileSync(
    xcodebuild,
    `#!/usr/bin/env bash\necho "$*" >> "$CALLS"\n[ -z "$BUILD_FAILS" ] || exit 65\n`,
  );
  chmodSync(xcodebuild, 0o755);
  const run = (env) =>
    spawnSync(
      path.join(repositoryRoot, "clients/apple/scripts/ui-review.sh"),
      ["--only", "release", "--out", path.join(box, "screens")],
      {
        encoding: "utf8",
        timeout: 60_000,
        env: {
          ...process.env,
          PATH: `${path.join(box, "bin")}:${process.env.PATH}`,
          HIMAWARI_APPLE_CACHE: path.join(box, "cache"),
          HIMAWARI_TESTFLIGHT_WORK: path.join(box, "work"),
          CALLS: calls,
          ...env,
        },
      },
    );
  return { box, calls, run };
}

const FOUR = ["04-chat-dark.png", "04-chat-light.png", "05-memory-dark.png", "05-memory-light.png"];

describe("截图脚本用 PR 检查已经编好的 App 和已经开着的模拟器（ADR 0373）", () => {
  it("不再编译、不另建模拟器、不关别人的模拟器，深浅各一张", () => {
    const { status, output, shots, calls } = takeScreens();
    expect(output).toContain("UI_REVIEW_DONE 4 screenshots");
    expect(status).toBe(0);
    expect(shots).toEqual(FOUR);
    expect(calls).not.toMatch(/xcodebuild|taskpolicy|swiftc|simctl create|simctl shutdown/u);
    expect(calls).toContain("simctl install PHONE");
  });

  it("[I-261212-46ra] 界面测试暂停过的推送服务先恢复，否则场景一直报不出“已在屏幕上”", () => {
    const { calls } = takeScreens();
    const resumed = calls.indexOf("pkill -CONT -P 4242 -f ApplePushService.framework/apsd");
    expect(resumed).toBeGreaterThan(-1);
    expect(resumed).toBeLessThan(calls.indexOf("simctl launch"));
  });

  it("时间到了就停在那里，已经截好的留着，不算失败", () => {
    const { status, output, shots } = takeScreens({ args: ["--until", "1006"] });
    expect(status).toBe(0);
    expect(output).toMatch(
      /UI_REVIEW_OUT_OF_TIME (\d) of 4 taken; left from \S+-(?:light|dark) on/u,
    );
    expect(shots).toHaveLength(Number(output.match(/OUT_OF_TIME (\d)/u)[1]));
    expect(shots.length).toBeGreaterThan(0);
    expect(shots.length).toBeLessThan(4);
  });

  it("模拟器一直开不完机，到点也会停，不把整个检查拖到被取消", () => {
    const { status, output, shots } = takeScreens({ args: ["--until", "1003"], stuckBoot: "1" });
    expect(status).toBe(0);
    expect(output).toContain("UI_REVIEW_OUT_OF_TIME 0 of 4 taken");
    expect(shots).toEqual([]);
  });

  it("有场景显示不出来就报错，不拿别的画面顶替", () => {
    const { status, output, shots } = takeScreens({ broken: "05-memory" });
    expect(status).toBe(1);
    expect(output).toContain("scene 05-memory never reported that it was on screen");
    expect(shots).toEqual(["04-chat-light.png"]);
  });

  it("[I-112] 场景只填 release 就照出包的方式编一次 Release，不截图；编不过就红", () => {
    const { box, calls, run } = releaseBuild();
    const passed = run({ BUILD_FAILS: "" });
    expect(readFileSync(calls, "utf8")).toMatch(
      /archive .*-scheme Himawari -configuration Release/u,
    );
    expect(passed.stdout).not.toContain("UI_REVIEW_BUILD");
    expect(existsSync(path.join(box, "screens"))).toBe(false);
    const failed = run({ BUILD_FAILS: "1" });
    expect(failed.status).not.toBe(0);
    expect(failed.stdout).not.toContain("UI_REVIEW_RELEASE archived");
  });

  it("只给了 App 或只给了模拟器、拿它去更新快照，都拒绝", () => {
    const script = path.join(repositoryRoot, "clients/apple/scripts/ui-review.sh");
    const run = (...args) => spawnSync(script, args, { encoding: "utf8" });
    expect(run("--app", "/tmp").status).toBe(2);
    expect(run("--until", "5").status).toBe(2);
    const approve = run("--approve", "--app", "/tmp", "--simulator", "PHONE");
    expect(approve.status).toBe(1);
    expect(approve.stderr).toContain("work only when recording");
  });
});

describe("PR 的 Mac 检查里顺手截图（ADR 0373）", () => {
  const workflow = parse(
    readFileSync(path.join(repositoryRoot, ".github/workflows/apple.yml"), "utf8"),
  );
  const { steps } = workflow.jobs.iphone;
  const at = (text) => steps.findIndex((step) => String(step.run).includes(text));
  const shoot = steps[at("ui-review.sh")];
  const upload = steps.find((step) => step.with?.name === "apple-screens");

  it("排在编译和界面测试之后，用同一次编译的 App 和同一台模拟器", () => {
    expect(at("ui-review.sh")).toBeGreaterThan(at("iphone-suite.mjs"));
    expect(shoot.run).toContain('--app "$RUNNER_TEMP/dd/Build/Products/');
    expect(shoot.run).toContain('--simulator "$UDID"');
    expect(steps[at("suite-build.sh")].run).toContain('"$RUNNER_TEMP/dd"');
    expect(shoot.env.UDID).toContain("steps.simulator.outputs.udid");
  });

  it("挑不出来、截不出来、传不上去都不让检查变红，前面红了就不截", () => {
    const pick = workflow.jobs.changes.steps.find((step) => step.id === "screens");
    for (const step of [pick, shoot, upload]) {
      expect(step["continue-on-error"]).toBe(true);
      expect(step.if).not.toMatch(/failure|always|cancelled/u);
    }
  });

  it("没有页面要截就不为它开模拟器，也不等机器安静", () => {
    expect(steps[at("ready-simulator.sh")].if).toContain("env.SCENES != ''");
    expect(steps[at("suite-machine.sh")].if).not.toContain("SCENES");
    for (const step of [shoot, upload]) expect(step.if).toContain("env.SCENES != ''");
  });

  it.each([
    ["还剩 90 秒：不开始", 90, null],
    ["还剩 4 分钟：截到收尾时间为止", 240, 240],
    ["还剩很久：最多截 6 分钟", 1200, 360],
  ])("%s", (_label, left, expected) => {
    const box = mkdtempSync(path.join(tmpdir(), "apple-screens-step-"));
    temporary.push(box);
    mkdirSync(path.join(box, "clients/apple/scripts"), { recursive: true });
    const script = path.join(box, "clients/apple/scripts/ui-review.sh");
    writeFileSync(script, '#!/usr/bin/env bash\necho "TOOK $*"\n');
    chmodSync(script, 0o755);
    writeFileSync(path.join(box, "date"), "#!/usr/bin/env bash\necho 5000\n");
    chmodSync(path.join(box, "date"), 0o755);
    const result = spawnSync("bash", ["-e", "-o", "pipefail", "-c", shoot.run], {
      cwd: box,
      encoding: "utf8",
      env: {
        ...process.env,
        PATH: `${box}:${process.env.PATH}`,
        RUNNER_TEMP: "/runner",
        SCENES: "04-chat",
        UDID: "PHONE",
        TESTS_UNTIL: String(5000 + left),
      },
    });
    expect(result.status).toBe(0);
    if (expected === null) {
      expect(result.stdout).toContain("::notice title=apple-screens::没截图");
      expect(result.stdout).not.toContain("TOOK");
    } else expect(result.stdout).toContain(`--until ${5000 + expected}\n`);
  });
});
