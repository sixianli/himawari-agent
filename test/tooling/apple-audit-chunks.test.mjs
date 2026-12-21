import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  AUDIT_CHUNK_SCENES,
  auditReport,
  chunkScenes,
  roomForNextChunk,
  shardScenes,
} from "../../scripts/ci/apple-audit-chunks.mjs";
import {
  NIGHTLY_SHARD_AUDIT_MINUTES,
  PR_AUDIT_BUDGET_MINUTES,
} from "../../scripts/ci/apple-audit-scenes.mjs";
import { repositoryRoot } from "../../scripts/ci/contracts.mjs";

const workflow = readFileSync(path.join(repositoryRoot, ".github/workflows/apple.yml"), "utf8");

describe("PR 上的无障碍审计分批跑，一批超时或失败不丢别的批的结果", () => {
  it("把场景按固定批大小切开，顺序不变、一个不少", () => {
    const scenes = Array.from({ length: 47 }, (_, index) => `scene-${index}`);
    const chunks = chunkScenes(scenes);
    expect(chunks.slice(0, -1).every((chunk) => chunk.length === AUDIT_CHUNK_SCENES)).toBe(true);
    expect(chunks.at(-1).length).toBe(47 % AUDIT_CHUNK_SCENES || AUDIT_CHUNK_SCENES);
    expect(chunks.flat()).toEqual(scenes);
    expect(chunkScenes([])).toEqual([]);
  });

  it("工作流按批跑：每批单独存结果包、单批失败不中断后面的批、整步时限等于 Mac 时间预算，时间不够就不再开新的一批", () => {
    const step = workflow.slice(
      workflow.indexOf("id: pr-audit") - 400,
      workflow.indexOf("列出这次审计发现的问题"),
    );
    expect(step).toContain("apple-audit-chunks.mjs");
    expect(step).toContain("set +e");
    expect(step).toContain("pr-accessibility-audit-$index.xcresult");
    expect(step).toContain("PIPESTATUS[0]");
    expect(step).toContain("exit $failed");
    const minutes = Number(/timeout-minutes: (\d+)/u.exec(step)?.[1]);
    expect(minutes).toBe(PR_AUDIT_BUDGET_MINUTES);
    expect(step).toContain("AUDIT_STEP_SECONDS: " + minutes * 60);
    expect(step).toContain("A11Y_AUDIT_SKIPPED_FOR_TIME");
    expect(step).toContain("apple-audit-chunks.mjs --room");
    expect(step).not.toContain("AUDIT_CHUNK_RESERVE_SECONDS");
  });

  it("[I-261219-2rno] 按这次已跑批次里最慢的一批留余量：PR 1421 运行 50387265569 的第 4 批不该开", () => {
    const durations = [468, 547, 666];
    expect(roomForNextChunk({ elapsed: 1682, budget: 2400, durations })).toBe(false);
    expect(roomForNextChunk({ elapsed: 1015, budget: 2400, durations: [468, 547] })).toBe(true);
    expect(roomForNextChunk({ elapsed: 0, budget: 2400, durations: [] })).toBe(true);
    const cli = (args) => {
      try {
        execFileSync("node", ["scripts/ci/apple-audit-chunks.mjs", "--room", ...args], {
          cwd: repositoryRoot,
        });
        return true;
      } catch {
        return false;
      }
    };
    expect(cli(["1682", "2400", "468", "547", "666"])).toBe(false);
    expect(cli(["0", "2400"])).toBe(true);
  });

  it("夜间审计的分份和 App 里测试按序号取模分份的算法一致，三份合起来正好是全部场景", () => {
    const scenes = Array.from({ length: 11 }, (_, index) => `scene-${index}`);
    const parts = [0, 1, 2].map((index) => shardScenes(scenes, `${index}/3`));
    expect(parts[0]).toEqual(["scene-0", "scene-3", "scene-6", "scene-9"]);
    expect(parts.flat().sort()).toEqual([...scenes].sort());
    expect(() => shardScenes(scenes, "3/3")).toThrow();
  });

  it("夜间每份也分批跑：模拟器卡住或截图超时（没审出任何问题就中断）只重试那一批，不丢别的批", () => {
    const from = workflow.indexOf("apple-audit-chunks.mjs --shard");
    expect(from).toBeGreaterThan(-1);
    const nightly = workflow.slice(from, workflow.indexOf("列出这次审计发现的问题", from));
    expect(nightly).toContain("A11Y_AUDIT_INFRASTRUCTURE_FAILURE");
    expect(nightly).toContain("for attempt in 1 2");
    expect(nightly).toContain("accessibility-baseline.json allows");
    expect(nightly).toContain("exit $failed");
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

  it("审计这一步的时限比作业时限早到，跑满时后面的步骤还能列出结果；模拟器卡住后先重启再跑下一次", () => {
    const from = workflow.indexOf("id: nightly-audit");
    expect(from).toBeGreaterThan(-1);
    const step = workflow.slice(from, workflow.indexOf("列出这次审计发现的问题", from));
    const minutes = Number(/timeout-minutes: (\d+)/u.exec(step)?.[1]);
    expect(minutes).toBeGreaterThan(NIGHTLY_SHARD_AUDIT_MINUTES);
    expect(minutes).toBeLessThanOrEqual(50);
    expect(step).toContain("tee -a accessibility-audit.log");
    expect(step).toContain("grep --line-buffered");
    expect(step).toContain("always() && steps.nightly-audit.outcome != 'skipped'");
    expect(step).toContain("apple-audit-chunks.mjs --report accessibility-audit.log");
    const stuck = step.slice(step.indexOf("A11Y_AUDIT_INFRASTRUCTURE_FAILURE"));
    expect(stuck).toContain('xcrun simctl shutdown "$SIMULATOR_UDID"');
    expect(stuck).toContain('xcrun simctl bootstatus "$SIMULATOR_UDID" -b');
  });
});
