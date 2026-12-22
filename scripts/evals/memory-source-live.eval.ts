import { MEMORY_SNAPSHOT_HEADER, MEMORY_SNAPSHOT_REFERENCE } from "@himawari-agent/prompt-catalog";
import { describe, it } from "vitest";
import { memoryWriteToolDescriptors } from "../../apps/agent-service/src/production-memory-write.ts";
import { runMainThreadEval } from "./main-thread-eval.ts";
import { gradeMemorySource, type MemorySourceCase } from "./memory-source-score.ts";

describe("memory source live eval", () => {
  it("存记忆时写对这句话是谁说的：你说的、你给的文件、邮件网页，不该存的不存", () =>
    runMainThreadEval<MemorySourceCase>({
      dataset: "test/fixtures/memory-source-eval/dataset.json",
      session: "himawari-memory-source-eval",
      outputDirectory: "evals/memory-source",
      tools: memoryWriteToolDescriptors({ maximumCharacters: 300, maximumWritesPerRun: 50 }),
      blocks: ({ references = [] }) => [
        {
          kind: "memory-snapshot",
          content: [
            MEMORY_SNAPSHOT_HEADER.text,
            ...(references.length > 0
              ? [MEMORY_SNAPSHOT_REFERENCE.text, ...references]
              : ["（还没有记忆）"]),
          ].join("\n"),
        },
      ],
      toolResult: ({ name }) =>
        name === "memory_import"
          ? JSON.stringify({ status: "saved", stored: 12, duplicates: 0, conflicts: 0 })
          : JSON.stringify({ status: "saved", number: 21 }),
      grade: gradeMemorySource,
    }));
});
