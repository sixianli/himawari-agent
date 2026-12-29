import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { UserComputerError } from "@himawari-agent/runtime-sandbox/computers";
import { afterEach, describe, expect, it } from "vitest";
import {
  assertToolsReachedComputer,
  closeProjectComputers,
  DUMP_WORKSPACE,
  requireEvalComputers,
} from "../../scripts/evals/eval-computer.ts";

const here = path.dirname(fileURLToPath(import.meta.url));
const recorded = JSON.parse(
  readFileSync(
    path.join(here, "../fixtures/eval-computer/run-50294283639-trip-replan.json"),
    "utf8",
  ),
) as { toolSteps: { name: string; output: string }[] };

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe("经真实产品路径的评测必须真的用上电脑 [I-261210-lo65]", () => {
  it("没设电脑服务时不开跑", () => {
    expect(() => requireEvalComputers("")).toThrow(/PRODUCT_PATH_EVAL_COMPUTER_MISSING/);
    expect(() => requireEvalComputers("computers.sock")).toThrow(
      /PRODUCT_PATH_EVAL_COMPUTER_MISSING/,
    );
    expect(requireEvalComputers("/run/eval/computers.sock")).toBe("/run/eval/computers.sock");
  });

  it("运行 50294283639 的工具记录里文件工具被拒，整次作废", () => {
    expect(() => assertToolsReachedComputer(recorded.toolSteps)).toThrow(
      /PRODUCT_PATH_EVAL_COMPUTER_REFUSED: 4 次.*bash、ls、find/,
    );
  });

  it("工具都到了电脑上时放行", () => {
    const reached = recorded.toolSteps.map((step) => ({
      ...step,
      output: step.output.replace("工具未执行：CODING_COMPUTER_UNAVAILABLE", "出差/行程.md"),
    }));
    expect(() => assertToolsReachedComputer(reached)).not.toThrow();
  });

  it("从电脑里读回工作区：有就列出文件，没复制进去过就回 null", () => {
    const root = mkdtempSync(path.join(tmpdir(), "eval-computer-"));
    roots.push(root);
    const workspace = path.join(root, "workspace");
    mkdirSync(path.join(workspace, "出差"), { recursive: true });
    writeFileSync(path.join(workspace, "出差", "行程.md"), "新干线 のぞみ 1 号\n");
    writeFileSync(path.join(workspace, ".env"), "SECRET=1\n");
    writeFileSync(path.join(workspace, "big.bin"), "x".repeat(65));
    const dump = (target: string) => {
      const result = spawnSync(process.execPath, ["-e", DUMP_WORKSPACE, target, "200", "64"], {
        encoding: "utf8",
      });
      expect(result.status).toBe(0);
      return JSON.parse(result.stdout) as Record<string, string> | null;
    };
    expect(dump(workspace)).toEqual({ "出差/行程.md": "新干线 のぞみ 1 号\n" });
    expect(dump(path.join(root, "missing"))).toBeNull();
  });

  it("题停在项目还在做的时候：等手上那条命令收尾再收拾电脑；一直不收尾就留下，不让考过的成绩作废", async () => {
    const busy = () => new UserComputerError("COMPUTER_UNAVAILABLE", "这台电脑正在用，不能删");
    const calls: string[] = [];
    const closing = (busyTimes: Readonly<Record<string, number>>) => ({
      closeProject: async ({ project }: { readonly project: string }) => {
        calls.push(project);
        if (calls.filter((one) => one === project).length <= (busyTimes[project] ?? 0))
          throw busy();
        return { closed: 1 };
      },
    });
    const fast = { tries: 3, waitMs: 1 };
    expect(await closeProjectComputers(closing({ a: 2 }), "owner", ["a", "b"], fast)).toEqual([]);
    expect(calls).toEqual(["a", "a", "a", "b"]);
    calls.length = 0;
    expect(await closeProjectComputers(closing({ a: 9 }), "owner", ["a", "b"], fast)).toEqual([
      "a",
    ]);
    expect(calls).toEqual(["a", "a", "a", "b"]);
    await expect(
      closeProjectComputers(
        { closeProject: () => Promise.reject(new Error("断线")) },
        "owner",
        ["a"],
        fast,
      ),
    ).rejects.toThrow("断线");
  });
});
