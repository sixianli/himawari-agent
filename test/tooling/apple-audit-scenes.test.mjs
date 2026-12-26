import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import {
  auditSceneNames,
  DEMO_SCENES,
  declarationBlocks,
  NIGHTLY_SECONDS_PER_SCENE,
  NIGHTLY_SHARD_AUDIT_MINUTES,
  nightlyShards,
  sceneReach,
  scenesByPull,
  scenesOverBaseline,
} from "../../scripts/ci/apple-audit-scenes.mjs";
import { repositoryRoot } from "../../scripts/ci/contracts.mjs";

const root = repositoryRoot;
const files = String(execFileSync("git", ["ls-files", "-z", "--", "clients/apple/"], { cwd: root }))
  .split("\0")
  .filter(Boolean);
const read = (file) => readFileSync(path.join(root, file), "utf8");
const reach = sceneReach(files, read);
const owners = (scenes, ...pulls) =>
  Object.fromEntries(
    scenesByPull({
      scenes,
      pulls: pulls.map((changed, index) => ({ number: index + 1, files: changed })),
      reach,
    }),
  );
const timerPage = "clients/apple/Sources/HimawariManage/Timers/TimerDetailPage.swift";
const listenPage = "clients/apple/Sources/HimawariListenUI/ListenLiveViews.swift";
const server = "packages/domain/src/index.ts";

describe("每晚审计多出来的问题分给改了那一页的 PR", () => {
  it("场景名和审计测试用同一个规则从 DemoScenes.swift 读出，跳过动效和系统提示词场景", () => {
    const names = auditSceneNames(read(DEMO_SCENES));
    expect(names).toContain("04-chat");
    expect(names).toContain("next-9-timer-condition");
    expect(names.some((name) => name.startsWith("motion-"))).toBe(false);
    expect(names.some((name) => name.includes("system-prompt"))).toBe(false);
  });

  it("从日志里读出超出登记表的场景，登记范围内的问题不算", () => {
    const log = [
      "A11Y_AUDIT_ISSUE 04-chat|light|contrast|x :: y",
      "A.swift:466: error: -[HimawariUITests.AccessibilityAuditTests testEveryDemoScene] : failed - next-9-timers|dark|contrast: 3 accessibility issues, App/UITests/accessibility-baseline.json allows 2; fix the new ones",
      "A.swift:466: error: -[HimawariUITests.AccessibilityAuditTests testEveryDemoScene] : failed - next-9-timers|light|dynamicType: 1 accessibility issues, App/UITests/accessibility-baseline.json allows 0; fix",
      "::warning::A11Y_AUDIT_STALE 05-memory|light|contrast: only 1 accessibility issues left, lower",
    ].join("\n");
    expect(scenesOverBaseline(log)).toEqual(["next-9-timers"]);
    expect(scenesOverBaseline("")).toEqual([]);
  });

  it("聊天页的问题只找用得到的代码改过的 PR，只改听写页或服务器的不找", () => {
    const listen = [...reach.keys()].find((scene) => scene.startsWith("23-listen"));
    const chatView = "clients/apple/Sources/HimawariChat/ChatView.swift";
    expect(owners(["04-chat"], [timerPage], [listenPage], [server], [chatView])).toEqual({
      4: ["04-chat"],
    });
    expect(owners([listen], [timerPage], [listenPage])).toEqual({ 2: [listen] });
  });

  it("公用代码谁改了都找；都对不上时全部都找，不落空", () => {
    const shared = "clients/apple/Sources/HimawariDesign/Palette.swift";
    expect(owners(["04-chat"], [shared], [server])).toEqual({ 1: ["04-chat"] });
    expect(owners(["04-chat"], [server], [server])).toEqual({ 1: ["04-chat"], 2: ["04-chat"] });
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

  it("场景不能对半拆，所以份数按每份装得下的整数个场景算：从 1 个到 600 个都不超时，也不多开一份", () => {
    const minutes = (count, shards) => (Math.ceil(count / shards) * NIGHTLY_SECONDS_PER_SCENE) / 60;
    const counts = Array.from({ length: 600 }, (_, index) => index + 1);
    expect(
      counts.filter(
        (count) => minutes(count, nightlyShards(count).length) > NIGHTLY_SHARD_AUDIT_MINUTES,
      ),
    ).toEqual([]);
    expect(
      counts.filter((count) => {
        const shards = nightlyShards(count).length;
        return shards > 1 && minutes(count, shards - 1) <= NIGHTLY_SHARD_AUDIT_MINUTES;
      }),
    ).toEqual([]);
  });

  it("场景数不管加到多少，最大的那一份都审得完", () => {
    const overTime = Array.from({ length: 1000 }, (_, index) => index + 1).filter((count) => {
      const largest = Math.ceil(count / nightlyShards(count).length);
      return largest * NIGHTLY_SECONDS_PER_SCENE > NIGHTLY_SHARD_AUDIT_MINUTES * 60;
    });
    expect(overTime).toEqual([]);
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
