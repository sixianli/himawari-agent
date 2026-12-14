import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  BACKGROUND_SOURCES,
  COMPOSITION,
  check,
  PRODUCERS,
  TITLED_RUNTIME,
} from "../../scripts/check-background-memory-budget.mjs";

function current() {
  const sources = {};
  for (const file of [...BACKGROUND_SOURCES, COMPOSITION])
    sources[file] = readFileSync(file, "utf8");
  return sources;
}

function run(sources) {
  return check((file) => sources[file] ?? "");
}

describe("后台记忆工作不许挂在触发它的那一轮对话上", () => {
  it("现在的代码通过", () => {
    expect(run(current())).toEqual([]);
  });

  it("[I-261214-dt9k] 拦下 cascade:17 那种写法：级联借那一轮对话的预算、对话一结束就被拒", () => {
    const sources = current();
    sources[COMPOSITION] = sources[COMPOSITION]
      .replaceAll("backgroundMemoryGeneration(", "auxiliaryMemoryGeneration(")
      .replace(
        "memoryBatchAdmission(",
        'const gate = await admission(request); gate.begin({ budgetAccount: "thread-title" }); (',
      );
    sources[PRODUCERS.ProductionMemoryCascade] = sources[PRODUCERS.ProductionMemoryCascade].replace(
      "readonly claimant: () => string;",
      "readonly claimant: () => string;\n  readonly onAdmitted: () => void;",
    );
    sources[TITLED_RUNTIME] = sources[TITLED_RUNTIME].replace(
      "memoryBackground?.wake(request);",
      "await memoryCascade?.start(request);",
    );

    const problems = run(sources);

    expect(problems).toEqual(
      expect.arrayContaining([
        expect.stringContaining(`${PRODUCERS.ProductionMemoryCascade} uses a chat turn's budget`),
        expect.stringContaining(
          `${TITLED_RUNTIME} starts background memory work inside a chat turn`,
        ),
        expect.stringContaining("has no backgroundMemoryGeneration"),
        expect.stringContaining("ProductionMemoryCascade is not given backgroundMemoryGeneration"),
      ]),
    );
  });

  it("拦下只换了函数内容、改回按对话记账的写法", () => {
    const sources = current();
    sources[COMPOSITION] = sources[COMPOSITION].replace(
      "memoryBatchAdmission(",
      "admission(request, ",
    );

    expect(run(sources)).toEqual([
      "BACKGROUND_MEMORY_BUDGET backgroundMemoryGeneration does not charge the claimed memory batch",
      "BACKGROUND_MEMORY_BUDGET backgroundMemoryGeneration charges a chat turn",
    ]);
  });
});
