import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import {
  AUDIT_CHUNK_SCENES,
  auditReport,
  chunkScenes,
  shardScenes,
} from "../../scripts/ci/apple-audit-chunks.mjs";
import { NIGHTLY_SHARD_AUDIT_MINUTES } from "../../scripts/ci/apple-audit-scenes.mjs";
import { repositoryRoot } from "../../scripts/ci/contracts.mjs";

const script = readFileSync(
  path.join(repositoryRoot, "clients/apple/scripts/audit-scenes.sh"),
  "utf8",
);
const workflows = ["apple.yml", "main-iphone.yml"].map((name) => [
  name,
  Object.values(
    parse(readFileSync(path.join(repositoryRoot, ".github/workflows", name), "utf8")).jobs,
  ).find((job) => job.steps?.some((step) => step.run?.includes("audit-scenes.sh"))),
]);

describe("无障碍审计分批跑，一批超时或失败不丢别的批的结果", () => {
  it("把场景按固定批大小切开，顺序不变、一个不少", () => {
    const scenes = Array.from({ length: 47 }, (_, index) => `scene-${index}`);
    const chunks = chunkScenes(scenes);
    expect(chunks.slice(0, -1).every((chunk) => chunk.length === AUDIT_CHUNK_SCENES)).toBe(true);
    expect(chunks.at(-1).length).toBe(47 % AUDIT_CHUNK_SCENES || AUDIT_CHUNK_SCENES);
    expect(chunks.flat()).toEqual(scenes);
    expect(chunkScenes([])).toEqual([]);
  });

  it("夜间审计的分份和 App 里测试按序号取模分份的算法一致，三份合起来正好是全部场景", () => {
    const scenes = Array.from({ length: 11 }, (_, index) => `scene-${index}`);
    const parts = [0, 1, 2].map((index) => shardScenes(scenes, `${index}/3`));
    expect(parts[0]).toEqual(["scene-0", "scene-3", "scene-6", "scene-9"]);
    expect(parts.flat().sort()).toEqual([...scenes].sort());
    expect(() => shardScenes(scenes, "3/3")).toThrow();
  });

  it("夜间每份也分批跑：模拟器卡住或截图超时（没审出任何问题就中断）只重试那一批，不丢别的批", () => {
    expect(script).toContain("A11Y_AUDIT_INFRASTRUCTURE_FAILURE");
    expect(script).toContain("for attempt in 1 2");
    expect(script).toContain("accessibility-baseline.json allows");
    expect(script).toContain('exit "$failed"');
  });

  it("[I-261209-l9v2] 时间不够再审一批就停手，剩下的批记成留给下一轮；一份里没有页面就报错", () => {
    const folder = mkdtempSync(path.join(tmpdir(), "audit-left-"));
    const products = path.join(folder, "Build/Products");
    const bin = path.join(folder, "bin");
    for (const directory of [products, bin]) mkdirSync(directory, { recursive: true });
    writeFileSync(path.join(products, "Himawari_test.xctestrun"), "");
    writeFileSync(path.join(folder, "chunks"), "a,b\nc,d\n");
    writeFileSync(path.join(bin, "xcodebuild"), "#!/bin/bash\nsleep 1.1\n", { mode: 0o755 });
    const run = (minutes) =>
      spawnSync(
        "bash",
        [
          path.join(repositoryRoot, "clients/apple/scripts/audit-scenes.sh"),
          ...[folder, "udid", path.join(folder, "chunks")],
        ],
        {
          cwd: folder,
          encoding: "utf8",
          env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, AUDIT_MINUTES: minutes },
        },
      );
    expect(run("0").stdout).toContain("A11Y_AUDIT_LEFT c,d");
    expect(run("0").status).toBe(0);
    expect(readFileSync(path.join(folder, "accessibility-audit.log"), "utf8")).toContain(
      "A11Y_AUDIT_LEFT c,d",
    );
    expect(run("45").stdout).not.toContain("A11Y_AUDIT_LEFT");
    rmSync(folder, { recursive: true, force: true });
    const none = spawnSync("node", ["scripts/ci/apple-audit-chunks.mjs", ""], {
      cwd: repositoryRoot,
      encoding: "utf8",
    });
    expect(none.status).not.toBe(0);
    expect(none.stderr).toContain("A11Y_AUDIT_NO_SCENES");
    const [, nightly] = workflows.find(([name]) => name === "main-iphone.yml");
    const step = nightly.steps.find((each) => each.run?.includes("audit-scenes.sh"));
    expect(step.env.AUDIT_MINUTES).toBe(NIGHTLY_SHARD_AUDIT_MINUTES);
    expect(step.run).toContain('apple-audit-chunks.mjs "$SCENES"');
  });

  it("[I-121] 画面都审过、只是量法自己的检查没过：点名那条检查，不当成模拟器卡住去重跑", () => {
    const folder = mkdtempSync(path.join(tmpdir(), "audit-scenes-"));
    const run = (lines) => {
      const products = path.join(folder, "Build/Products");
      const bin = path.join(folder, "bin");
      for (const directory of [products, bin]) mkdirSync(directory, { recursive: true });
      writeFileSync(path.join(products, "Himawari_test.xctestrun"), "");
      writeFileSync(path.join(folder, "chunks"), "a,b\n");
      writeFileSync(path.join(folder, "output"), lines.join("\n"));
      const program = (name, body) =>
        writeFileSync(path.join(bin, name), `#!/bin/bash\n${body}\n`, { mode: 0o755 });
      program("xcodebuild", `cat "${path.join(folder, "output")}"; exit 65`);
      program("xcrun", "exit 0");
      return spawnSync(
        "bash",
        [
          path.join(repositoryRoot, "clients/apple/scripts/audit-scenes.sh"),
          folder,
          "udid",
          path.join(folder, "chunks"),
        ],
        {
          cwd: folder,
          encoding: "utf8",
          env: { ...process.env, PATH: `${bin}:${process.env.PATH}` },
        },
      );
    };
    const check =
      "Test Case '-[HimawariUITests.AccessibilityAuditTests testALineUnderTheWordsIsNotCountedAsWords]' failed (0.5 seconds).";
    const scenes =
      "Test Case '-[HimawariUITests.AccessibilityAuditTests testEveryDemoScene]' passed (47.3 seconds).";
    const measuring = run([check, scenes, "** TEST EXECUTE FAILED **"]);
    expect(measuring.status).toBe(1);
    expect(measuring.stdout).toContain("A11Y_AUDIT_CHECK_FAILED");
    expect(measuring.stdout).toContain("testALineUnderTheWordsIsNotCountedAsWords");
    expect(measuring.stdout).not.toContain("第 2 次");
    const stuck = run(["** TEST EXECUTE FAILED **"]);
    expect(stuck.status).toBe(1);
    expect(stuck.stdout).toContain("A11Y_AUDIT_INFRASTRUCTURE_FAILURE");
    expect(stuck.stdout).toContain("第 2 次");
    rmSync(folder, { recursive: true, force: true });
  });
});

describe("[I-261218-y8qj] 每晚每份审计跑满时限或某个场景特别慢时，说得出是哪个场景", () => {
  const nightOfDecember20 = [
    "A11Y_AUDIT_TIME next-18-her-file-changes total=782 audit-light=71 reverify-largest=671",
    "A11Y_AUDIT_TIME next-14-her-developer-run total=464 reverify-largest=225 reverify-scroll=203",
    "A11Y_AUDIT_TIME next-14-her-developer-ttft total=219 reverify-largest=157",
    "A11Y_AUDIT_DONE scenes=3 issues=9",
    "** TEST EXECUTE FAILED **",
  ].join("\n");
  const planned = [
    "next-18-her-file-changes",
    "next-14-her-developer-run",
    "next-14-her-developer-ttft",
  ];
  const report = (log, chunks) => {
    const folder = mkdtempSync(path.join(tmpdir(), "audit-report-"));
    writeFileSync(path.join(folder, "log"), log);
    writeFileSync(path.join(folder, "chunks"), chunks);
    return spawnSync(
      "node",
      [
        "scripts/ci/apple-audit-chunks.mjs",
        "--report",
        path.join(folder, "log"),
        path.join(folder, "chunks"),
      ],
      { cwd: repositoryRoot, encoding: "utf8" },
    );
  };

  it("12-20 那晚的真实用时会报红，点名 782 秒和 464 秒的两个场景，219 秒的不算", () => {
    expect(auditReport(nightOfDecember20, planned).tooSlow).toEqual([
      ["next-18-her-file-changes", 782],
      ["next-14-her-developer-run", 464],
    ]);
    const run = report(nightOfDecember20, `${planned.join(",")}\n`);
    expect(run.status).toBe(1);
    expect(run.stdout).toContain("A11Y_AUDIT_SCENE_TOO_SLOW next-18-her-file-changes");
    expect(run.stdout).not.toContain("A11Y_AUDIT_SCENE_TOO_SLOW next-14-her-developer-ttft");
  });

  it("一批跑到一半被停、或模拟器卡住两次都没审成，里面的场景都算没审完", () => {
    const log = [
      "A11Y_AUDIT_TIME a total=40",
      "A11Y_AUDIT_DONE scenes=1 issues=0",
      "** TEST EXECUTE SUCCEEDED **",
      "A11Y_AUDIT_TIME b total=50",
      "** TEST EXECUTE FAILED **",
      "A11Y_AUDIT_TIME c total=50",
    ].join("\n");
    expect(auditReport(log, ["a", "b", "c", "d"]).unfinished).toEqual(["b", "c", "d"]);
    const run = report(log, "a,b\nc,d\n");
    expect(run.status).toBe(1);
    expect(run.stdout).toContain("A11Y_AUDIT_UNFINISHED 3 个场景没审完：b,c,d");
  });

  it("重试后审完、每个场景都不慢时通过", () => {
    const log = [
      "** TEST EXECUTE FAILED **",
      "A11Y_AUDIT_TIME a total=300",
      "A11Y_AUDIT_DONE scenes=1 issues=0",
    ].join("\n");
    expect(report(log, "a\n").status).toBe(0);
  });

  it.each(workflows)(
    "%s 审计这一步的时限比作业时限早到，跑满时后面的步骤还能列出结果",
    (_name, { steps, "timeout-minutes": jobMinutes }) => {
      const at = steps.findIndex((step) => step.run?.includes("audit-scenes.sh"));
      const minutes = steps[at]["timeout-minutes"];
      expect(minutes).toBeGreaterThan(NIGHTLY_SHARD_AUDIT_MINUTES);
      expect(minutes).toBeLessThanOrEqual(50);
      expect(jobMinutes).toBeGreaterThanOrEqual(minutes + 10);
      const listing = steps
        .slice(at + 1)
        .find((step) => step.run?.includes("--report accessibility-audit.log"));
      expect(listing.if).toMatch(/always\(\)|!cancelled\(\)/u);
    },
  );

  it("边跑边记日志；模拟器卡住后先重启再跑下一次", () => {
    expect(script).toContain("tee -a accessibility-audit.log");
    expect(script).toContain("grep --line-buffered");
    const stuck = script.slice(script.indexOf("A11Y_AUDIT_INFRASTRUCTURE_FAILURE"));
    expect(stuck).toContain('xcrun simctl shutdown "$udid"');
    expect(stuck).toContain('xcrun simctl bootstatus "$udid" -b');
  });

  it("[I-261209-l9v2] 写给收尾那一步的结果：超出登记表的页面、没审完的页面；都没有才算过", () => {
    const folder = mkdtempSync(path.join(tmpdir(), "audit-results-"));
    const results = (log) => {
      writeFileSync(path.join(folder, "log"), log);
      writeFileSync(path.join(folder, "chunks"), "a,b\n");
      spawnSync(
        "node",
        [
          "scripts/ci/apple-audit-chunks.mjs",
          "--report",
          ...["log", "chunks"].map((name) => path.join(folder, name)),
          "audit:4/7",
          path.join(folder, "results.json"),
        ],
        { cwd: repositoryRoot },
      );
      return JSON.parse(readFileSync(path.join(folder, "results.json"), "utf8"));
    };
    const done = ["A11Y_AUDIT_TIME a total=40", "A11Y_AUDIT_TIME b total=40", "A11Y_AUDIT_DONE x"];
    expect(results(done.join("\n"))).toEqual([
      {
        unit: "audit:4/7",
        state: "passed",
        scenes: [],
        unfinished: [],
        left: [],
        seconds: { a: 40, b: 40 },
      },
    ]);
    const issue =
      "A.swift:578: error: -[T t] : failed - a|light|contrast: 1 accessibility issues, App/UITests/accessibility-baseline.json allows 0; fix the new ones";
    expect(results([...done, issue].join("\n"))).toEqual([
      {
        unit: "audit:4/7",
        state: "failed",
        scenes: ["a"],
        unfinished: [],
        left: [],
        seconds: { a: 40, b: 40 },
      },
    ]);
    expect(results("A11Y_AUDIT_TIME a total=40\nA11Y_AUDIT_DONE x")).toEqual([
      {
        unit: "audit:4/7",
        state: "failed",
        scenes: [],
        unfinished: ["b"],
        left: [],
        seconds: { a: 40 },
      },
    ]);
    expect(results("A11Y_AUDIT_TIME a total=40\nA11Y_AUDIT_DONE x\nA11Y_AUDIT_LEFT b")).toEqual([
      {
        unit: "audit:4/7",
        state: "passed",
        scenes: [],
        unfinished: [],
        left: ["b"],
        seconds: { a: 40 },
      },
    ]);
  });
});
