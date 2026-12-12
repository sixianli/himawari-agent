import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  affectedScenes,
  auditSceneNames,
  BASELINE,
  DEMO_SCENES,
  declarationBlocks,
  scenesOfChangedBaseline,
  MAX_PR_SCENES,
  sampled,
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

  it("改设计令牌或共用修饰符，所有用到它的场景都要审", () => {
    const { scenes } = pick(["clients/apple/Sources/HimawariDesign/Palette.swift"]);
    const all = auditSceneNames(read(DEMO_SCENES));
    expect(scenes.length).toBe(Math.min(MAX_PR_SCENES, all.length));
  });

  it("场景太多时均匀抽一部分，一台 Mac 不会为一个共用改动审上百个场景", () => {
    const names = Array.from({ length: 111 }, (_, i) => `s${i}`);
    const picked = sampled(names);
    expect(picked).toHaveLength(MAX_PR_SCENES);
    expect(picked[0]).toBe("s0");
    expect(new Set(picked).size).toBe(MAX_PR_SCENES);
    expect(sampled(names.slice(0, 7))).toHaveLength(7);
  });

  it("只改测试、文档、脚本不挑场景；改审计测试自己不挑场景（由每晚的全量审计验证），改工程文件、Package.swift 时全部场景都审", () => {
    expect(
      pick([
        "clients/apple/App/UITests/ChatComposerTests.swift",
        "clients/apple/scripts/ui-review.sh",
      ]).scenes,
    ).toEqual([]);
    const all = auditSceneNames(read(DEMO_SCENES));
    const sample = sampled(all);
    expect(pick(["clients/apple/App/UITests/AccessibilityAuditTests.swift"]).scenes).toEqual([]);
    expect(pick(["clients/apple/App/Himawari.xcodeproj/project.pbxproj"]).scenes).toEqual(sample);
    expect(pick(["clients/apple/Package.swift"]).scenes).toEqual(sample);
  });

  it("改了认不出怎么影响场景的资源文件时，宁可全审，不漏审", () => {
    const all = auditSceneNames(read(DEMO_SCENES));
    const result = pick(["clients/apple/App/Brand.xcassets/Contents.json"]);
    expect(result.scenes).toEqual(sampled(all));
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
});
