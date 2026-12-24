import { expect, it } from "vitest";
import { threadBackgroundWorkSchema, threadRoundsSchema } from "../src/index.js";
import { describeSchema } from "../src/validation.js";

const PROSE_LENGTH = 200;

function singleLineProse(description: unknown, path: string, found: string[]): void {
  if (!description || typeof description !== "object") return;
  const node = description as Record<string, unknown>;
  if (
    node["type"] === "string" &&
    node["pattern"] === undefined &&
    node["enum"] === undefined &&
    typeof node["maxLength"] === "number" &&
    node["maxLength"] >= PROSE_LENGTH &&
    node["lineBreaks"] !== true
  )
    found.push(path);
  for (const [key, value] of Object.entries(node)) {
    if (key === "properties" && value && typeof value === "object")
      for (const [name, child] of Object.entries(value))
        singleLineProse(child, `${path}.${name}`, found);
    else if (key === "items") singleLineProse(value, `${path}[]`, found);
    else if (key === "anyOf" && Array.isArray(value))
      for (const child of value) singleLineProse(child, path, found);
  }
}

it("[I-126] the background work and task tree snapshots let every prose field span several lines", () => {
  const found: string[] = [];
  singleLineProse(describeSchema(threadBackgroundWorkSchema), "work", found);
  singleLineProse(describeSchema(threadRoundsSchema), "rounds", found);
  expect(found).toEqual([]);
  const at = "2026-12-16T00:00:00.000Z";
  const lines = "目标：比较三家酒店\n背景：主人下周去大阪\n😀".repeat(3);
  const work = {
    matters: [
      {
        matter: "酒店",
        subthreads: [
          {
            subthreadId: "thread:sub:1",
            parentSubthreadId: null,
            openedByRunId: "run:main:1",
            forMessageId: null,
            openedByStepId: "tool:abc",
            onlineComputer: false,
            layer: 2,
            waitingApproval: false,
            doing: null,
            status: "open",
            activity: "running",
            openedAt: at,
            updatedAt: at,
            progress: lines,
            progressAt: at,
            runCount: 1,
            spentMicros: 0,
            budgetMicros: 1,
            title: "查第一家",
            startedBy: "self",
            own: { basis: "来信说改了时间", told: false, reason: lines },
            runs: [],
            exchanges: [{ direction: "to_subthread", kind: "brief", text: lines, at }],
            tasks: [{ number: 1, status: "in_progress", subject: lines, activeForm: lines }],
          },
        ],
      },
    ],
  };
  expect(threadBackgroundWorkSchema.parse(work)).toEqual(work);
});
