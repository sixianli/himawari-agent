import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";

const gate = "clients/apple/scripts/scroll-gate.py";
const after = "test/fixtures/scroll-bench/after-1181";
const before = "test/fixtures/scroll-bench/before-1181";
const counts =
  "realistic.answerLayoutsBuiltWhileShowing=0,sheet-memory.cellConfigures=0,sheet-memory.cellSizings=0";

function judge(
  dir,
  { counted = counts, over = "", loads = ["baseline", "realistic", "sheet-memory"] } = {},
) {
  return spawnSync(
    "python3",
    ["-I", gate, dir, "", "2000", over ? "baseline" : "", over, "", counted, ...loads],
    { encoding: "utf8" },
  );
}

function copyWith(dir, file, change) {
  const copy = mkdtempSync(path.join(tmpdir(), "scroll-gate-"));
  cpSync(dir, copy, { recursive: true });
  const target = path.join(copy, file);
  const row = JSON.parse(readFileSync(target, "utf8"));
  change(row);
  writeFileSync(target, JSON.stringify(row));
  return copy;
}

describe("滚动门槛只拦数得清的病根和远超噪声的变慢", () => {
  it("[I-261205-4ysa] PR 1181 修好后的真实测速：数得清的病根都是 0，通过", () => {
    const run = judge(after);
    expect(run.stderr).toBe("");
    expect(run.status).toBe(0);
    expect(run.stdout).toContain(
      "SCROLL_BENCH_COUNT load=realistic answerLayoutsBuiltWhileShowing all=[0, 0] cap=0",
    );
    expect(run.stdout).toContain(
      "SCROLL_BENCH_COUNT load=sheet-memory cellConfigures all=[0, 0] cap=0",
    );
  });

  it("[I-261205-4ysa] 修之前 main 的真实测速没有这些计数，算没量到，失败", () => {
    const run = judge(before);
    expect(run.status).toBe(1);
    expect(run.stderr).toContain("realistic.answerLayoutsBuiltWhileShowing=[None, None]>0");
  });

  it("任何一次跑里聊天页滚动时在主线程现场排了回答，就失败", () => {
    const run = judge(
      copyWith(after, "realistic-2.json", (row) => {
        row.cpu.answerLayoutsBuiltWhileShowing = 3;
      }),
    );
    expect(run.status).toBe(1);
    expect(run.stderr).toContain("realistic.answerLayoutsBuiltWhileShowing=[0, 3]>0");
  });

  it("弹层滚动时底下的聊天页重新配置了格子，就失败", () => {
    const run = judge(
      copyWith(after, "sheet-memory-1.json", (row) => {
        row.cpu.cellConfigures = 12;
      }),
    );
    expect(run.status).toBe(1);
    expect(run.stderr).toContain("sheet-memory.cellConfigures=[12, 0]>0");
  });

  it("同一行在一次滚动里被量了两次高，就失败", () => {
    const counted = `${counts},realistic.mostSizingsOfOneRow=1`;
    const once = copyWith(after, "realistic-1.json", (row) => {
      row.cpu.mostSizingsOfOneRow = 1;
    });
    const twice = copyWith(once, "realistic-2.json", (row) => {
      row.cpu.mostSizingsOfOneRow = 2;
    });
    expect(
      judge(
        copyWith(twice, "realistic-2.json", (row) => {
          row.cpu.mostSizingsOfOneRow = 1;
        }),
        { counted },
      ).status,
    ).toBe(0);
    const run = judge(twice, { counted });
    expect(run.status).toBe(1);
    expect(run.stderr).toContain("realistic.mostSizingsOfOneRow=[1, 2]>1");
  });

  it("掉帧比同机简单列表多出上限才失败", () => {
    expect(judge(after, { over: "realistic=200" }).status).toBe(0);
    const run = judge(after, { over: "realistic=100" });
    expect(run.status).toBe(1);
    expect(run.stderr).toContain("hitch ratio is too far above the plain list");
  });

  it("计数项写的场景不在这次跑的场景里，直接报用法错", () => {
    const run = judge(after, { counted: "long.cellSizings=0" });
    expect(run.status).toBe(2);
    expect(run.stderr).toContain("--max-count names long.cellSizings");
  });
});
