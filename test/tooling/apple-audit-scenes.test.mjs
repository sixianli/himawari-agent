import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import {
  affectedScenes,
  auditSceneNames,
  BASELINE,
  DEMO_SCENES,
  declarationBlocks,
  scenesOfChangedBaseline,
  MAX_PR_SCENES,
  MAX_PR_SCENES_MUST,
  fixedSample,
  fixedSampleShortfall,
  FIXED_SAMPLE_WANTED,
  LEFT_OUT_OF_FIXED_SAMPLE,
  FIXED_FANOUT_SAMPLE,
  NIGHTLY_SECONDS_PER_SCENE,
  NIGHTLY_SHARD_AUDIT_MINUTES,
  nightlyShards,
} from "../../scripts/ci/apple-audit-scenes.mjs";
import { repositoryRoot } from "../../scripts/ci/contracts.mjs";

const root = repositoryRoot;
const files = String(execFileSync("git", ["ls-files", "-z", "--", "clients/apple/"], { cwd: root }))
  .split("\0")
  .filter(Boolean);
const read = (file) => readFileSync(path.join(root, file), "utf8");
const pick = (changed, extra = {}) =>
  affectedScenes({
    changed,
    files,
    read,
    baseBaseline: read(BASELINE),
    headBaseline: read(BASELINE),
    ...extra,
  });

describe("PR 上的无障碍审计只跑改动碰到的页面场景", () => {
  it("场景名和审计测试用同一个规则从 DemoScenes.swift 读出，跳过动效和系统提示词场景", () => {
    const names = auditSceneNames(read(DEMO_SCENES));
    expect(names).toContain("04-chat");
    expect(names).toContain("next-9-timer-condition");
    expect(names.some((name) => name.startsWith("motion-"))).toBe(false);
    expect(names.some((name) => name.includes("system-prompt"))).toBe(false);
  });

  it("改定时提醒详情页，只挑出引用到它的场景，不碰听写页场景", () => {
    const { scenes, reason } = pick([
      "clients/apple/Sources/HimawariManage/Timers/TimerDetailPage.swift",
    ]);
    expect(reason.startsWith("affected")).toBe(true);
    expect(scenes.length).toBeLessThanOrEqual(MAX_PR_SCENES);
    expect(scenes.some((scene) => scene.startsWith("next-9-timer"))).toBe(true);
    expect(scenes.some((scene) => scene.startsWith("23-listen"))).toBe(false);
    expect(scenes).not.toContain("04-chat");
  });

  it("改听写界面，不会挑出聊天页场景", () => {
    const { scenes } = pick(["clients/apple/Sources/HimawariListenUI/ListenLiveViews.swift"]);
    expect(scenes.some((scene) => scene.startsWith("23-listen"))).toBe(true);
    expect(scenes).not.toContain("04-chat");
  });

  it("改设计令牌或共用修饰符，牵出一大片场景时审固定样本，不随机、不随 main 加场景而变", () => {
    const { scenes, reason } = pick(["clients/apple/Sources/HimawariDesign/Palette.swift"]);
    expect(reason).toBe("affected:fixed-sample");
    for (const scene of FIXED_FANOUT_SAMPLE) expect(scenes).toContain(scene);
    expect(pick(["clients/apple/Sources/HimawariDesign/Palette.swift"]).scenes).toEqual(scenes);
    expect(scenes.length).toBeLessThanOrEqual(MAX_PR_SCENES);
  });

  it("固定样本里的场景都真实存在，并覆盖聊天、设置、Himawari 页、深色", () => {
    const all = auditSceneNames(read(DEMO_SCENES));
    expect(fixedSample(all)).toEqual(FIXED_FANOUT_SAMPLE);
    for (const key of ["04-chat", "05-memory", "next-3-her", "next-14-her-appearance"])
      expect(FIXED_FANOUT_SAMPLE).toContain(key);
    expect(
      FIXED_FANOUT_SAMPLE.some(
        (scene) => scene.includes("settings") || scene.startsWith("next-3-her"),
      ),
    ).toBe(true);
  });

  it("全局改动审固定样本的同时，直接改到的小范围场景仍全审", () => {
    const { scenes, reason } = pick([
      "clients/apple/Sources/HimawariListenUI/ListenLiveViews.swift",
    ]);
    expect(reason).toBe("affected:fixed-sample");
    expect(scenes.filter((scene) => scene.startsWith("23-listen"))).toHaveLength(7);
    expect(scenes).not.toContain("04-chat");
  });

  it("直接改到的页面场景不会被 40 个上限挤掉（2026-12-17 事故：改了登录页、权限说明页、记忆编辑页、规则详情页，同一个 PR 里还改了共用文件，这几页的审计一个也没跑）", () => {
    const screens = [
      "clients/apple/Sources/HimawariShell/SignInView.swift",
      "clients/apple/Sources/HimawariManage/DeviceActions/DeviceActionViews.swift",
      "clients/apple/Sources/HimawariManage/Memory/MemoryDetailPage.swift",
      "clients/apple/Sources/HimawariManage/Memory/RuleDetailPage.swift",
    ];
    const reported = [
      "15-sign-in-1-code",
      "15-sign-in-4-server",
      "18-memory-more-1-edit",
      "18-memory-more-3-rule-detail",
      "19-settings-more-2-permission-primer",
      "19-settings-more-3-permission-denied",
    ];
    const withShared = pick([...screens, "clients/apple/Sources/HimawariDesign/Palette.swift"]);
    expect(withShared.reason).toBe("affected:fixed-sample");
    for (const scene of reported) expect(withShared.scenes).toContain(scene);
    expect(withShared.scenes.length).toBeLessThanOrEqual(MAX_PR_SCENES_MUST);
    const withProject = pick([...screens, "clients/apple/App/Himawari.xcodeproj/project.pbxproj"]);
    expect(withProject.reason).toMatch(/fixed-sample/u);
    for (const scene of reported) expect(withProject.scenes).toContain(scene);
    expect(withProject.scenes.length).toBeLessThanOrEqual(MAX_PR_SCENES_MUST);
    const withAsset = pick([...screens, "clients/apple/App/Brand.xcassets/Contents.json"]);
    expect(withAsset.reason).toMatch(/fixed-sample/u);
    for (const scene of reported) expect(withAsset.scenes).toContain(scene);
  });

  it("只改测试、文档、脚本不挑场景；改审计测试自己不挑场景（由每晚的全量审计验证），改工程文件、Package.swift 时全部场景都审", () => {
    expect(
      pick([
        "clients/apple/App/UITests/ChatComposerTests.swift",
        "clients/apple/scripts/ui-review.sh",
      ]).scenes,
    ).toEqual([]);
    const all = auditSceneNames(read(DEMO_SCENES));
    const sample = fixedSample(all);
    expect(pick(["clients/apple/App/UITests/AccessibilityAuditTests.swift"]).scenes).toEqual([]);
    expect(pick(["clients/apple/App/Himawari.xcodeproj/project.pbxproj"]).scenes).toEqual(sample);
    expect(pick(["clients/apple/Package.swift"]).scenes).toEqual(sample);
  });

  it("改了认不出怎么影响场景的资源文件时，宁可全审，不漏审", () => {
    const all = auditSceneNames(read(DEMO_SCENES));
    const result = pick(["clients/apple/App/Brand.xcassets/Contents.json"]);
    expect(result.scenes).toEqual(fixedSample(all));
    expect(result.reason).toMatch(/^unindexed:/u);
  });

  it("只在登记表里改了某个场景的数，就审那个场景，防止改数放行不被量出来", () => {
    const head = JSON.stringify([{ key: "next-9-timer-condition|light|dynamicType", count: 8 }]);
    const base = JSON.stringify([{ key: "next-9-timer-condition|light|dynamicType", count: 0 }]);
    expect([...scenesOfChangedBaseline(base, head)]).toEqual(["next-9-timer-condition"]);
    const result = pick([BASELINE], { baseBaseline: base, headBaseline: head });
    expect(result.scenes).toEqual(["next-9-timer-condition"]);
    const lowered = pick([BASELINE], { baseBaseline: head, headBaseline: base });
    expect(lowered.scenes).toEqual([]);
  });

  it("没改苹果客户端就没有场景要审", () => {
    expect(pick(["src/a.ts", "docs/x.md"]).scenes).toEqual([]);
  });

  it("按顶层声明切块，字符串和注释里的花括号不影响切分", () => {
    const blocks = declarationBlocks(
      "A.swift",
      'struct A {\n  let s = "}{"\n  // }\n  func f() { }\n}\nextension B {\n  func g() {}\n}\n',
    );
    expect(blocks.map((block) => `${block.kind}:${block.name}`)).toEqual([
      "struct:A",
      "extension:B",
    ]);
  });

  it("固定样本少于要求个数时，每个被拿掉的场景都要写明对应的事故编号，CI 报出缺哪几个，样本不能悄悄缩水（I-121）", () => {
    const all = auditSceneNames(read(DEMO_SCENES));
    const have = fixedSample(all).length;
    const left = Object.keys(LEFT_OUT_OF_FIXED_SAMPLE);
    expect(have + left.length).toBeGreaterThanOrEqual(FIXED_SAMPLE_WANTED);
    for (const scene of left) {
      expect(all).toContain(scene);
      expect(FIXED_FANOUT_SAMPLE).not.toContain(scene);
      expect(LEFT_OUT_OF_FIXED_SAMPLE[scene]).toMatch(/^I-/u);
    }
    const report = fixedSampleShortfall(all);
    if (have < FIXED_SAMPLE_WANTED) {
      expect(report).toContain(`have=${have} want=${FIXED_SAMPLE_WANTED}`);
      for (const scene of left) expect(report).toContain(`${scene}(I-121)`);
    } else expect(report).toBe("");
    expect(fixedSampleShortfall(all.filter((scene) => scene !== "04-chat"))).toContain("have=");
  });
});

describe("每晚全量审计按场景数分份，每份在作业时限内审得完", () => {
  const workflow = parse(read(".github/workflows/apple.yml"));
  const job = Object.values(workflow.jobs).find((entry) =>
    String(entry.name ?? "").startsWith("apple/iphone-accessibility $"),
  );
  const scenes = auditSceneNames(read(DEMO_SCENES)).length;
  const perShardMinutes = (shards) => (Math.ceil(scenes / shards) * NIGHTLY_SECONDS_PER_SCENE) / 60;

  it("每份场景按慢机器的用时算也审得完，审计之外给开机、解包、上传留出至少 10 分钟", () => {
    const shards = nightlyShards(scenes);
    expect(perShardMinutes(shards.length)).toBeLessThanOrEqual(NIGHTLY_SHARD_AUDIT_MINUTES);
    expect(job["timeout-minutes"] - NIGHTLY_SHARD_AUDIT_MINUTES).toBeGreaterThanOrEqual(10);
    expect(shards[0]).toBe(`0/${shards.length}`);
  });

  it("写死三份时审不完：12-15 到 12-18 每晚 1/3、2/3 都跑满 60 分钟被取消", () => {
    expect(perShardMinutes(3)).toBeGreaterThan(NIGHTLY_SHARD_AUDIT_MINUTES);
  });

  it("工作流的份数由脚本按场景数算，不在工作流里写死", () => {
    const step = workflow.jobs.changes.steps.find((entry) => entry.id === "audit-scenes");
    expect(step.run).toContain("node scripts/ci/apple-audit-scenes.mjs --nightly-shards");
    expect(step.run).not.toMatch(/\["0\/3"/u);
  });
});
