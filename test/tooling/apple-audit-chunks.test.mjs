import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  AUDIT_CHUNK_SCENES,
  chunkScenes,
  roomForNextChunk,
} from "../../scripts/ci/apple-audit-chunks.mjs";
import { PR_AUDIT_BUDGET_MINUTES } from "../../scripts/ci/apple-audit-scenes.mjs";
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
});
