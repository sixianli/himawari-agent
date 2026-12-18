import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { AUDIT_CHUNK_SCENES, chunkScenes } from "../../scripts/ci/apple-audit-chunks.mjs";
import { PR_AUDIT_BUDGET_MINUTES } from "../../scripts/ci/apple-audit-scenes.mjs";
import { repositoryRoot } from "../../scripts/ci/contracts.mjs";

const workflow = readFileSync(path.join(repositoryRoot, ".github/workflows/apple.yml"), "utf8");

describe("PR 上的无障碍审计分批跑，一批超时或失败不丢别的批的结果", () => {
  it("把场景按固定批大小切开，顺序不变、一个不少", () => {
    const scenes = Array.from({ length: 47 }, (_, index) => `scene-${index}`);
    const chunks = chunkScenes(scenes);
    expect(chunks.map((chunk) => chunk.length)).toEqual([
      AUDIT_CHUNK_SCENES,
      AUDIT_CHUNK_SCENES,
      47 - 2 * AUDIT_CHUNK_SCENES,
    ]);
    expect(chunks.flat()).toEqual(scenes);
    expect(chunkScenes([])).toEqual([]);
  });

  it("工作流按批跑：每批单独存结果包、单批失败不中断后面的批、整步时限按 PR 审计的 Mac 时间预算留余量", () => {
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
    expect(minutes).toBeGreaterThanOrEqual(PR_AUDIT_BUDGET_MINUTES + 30);
    expect(minutes).toBeLessThanOrEqual(2 * PR_AUDIT_BUDGET_MINUTES);
  });
});
