import type { JudgmentKind, RunExecutionSource } from "@himawari-agent/application";
import { afterEach, expect, it } from "vitest";
import {
  modelMayThinkMore,
  productionMessageEffort,
} from "../../apps/agent-service/src/production-message-effort.js";
import { type JudgmentService, startJudgmentService } from "../fixtures/judgment-service.js";

const RUN = "run:a" as never;
const services: JudgmentService[] = [];

afterEach(async () => {
  await Promise.all(services.splice(0).map((service) => service.close()));
});

async function judged(
  answer: unknown,
  options: {
    readonly text?: string;
    readonly minConfidence?: number;
    readonly kinds?: readonly JudgmentKind[];
    readonly ownLevel?: "low" | null;
    readonly raisable?: readonly string[];
  } = {},
) {
  const text = options.text ?? "三张账单对不上，帮我找出差在哪几笔";
  const service = await startJudgmentService({
    kinds: options.kinds ?? ["messageEffort"],
    settings: { minConfidence: options.minConfidence ?? 500 },
    answer: () => answer,
  });
  services.push(service);
  const source = {
    runId: RUN,
    sourceType: "user_message",
    threadId: "thread:a",
    sourceId: "m1",
    payloadRef: "ref:1",
    modelSelection: { modelRef: "magpie:model-a", thinkingLevel: options.ownLevel ?? null },
  } as unknown as RunExecutionSource;
  const message = {
    id: "m1",
    threadId: "thread:a",
    sequence: 1,
    role: "owner",
    status: "committed",
    dataClassification: "private",
    contentRef: "ref:1",
  } as never;
  const effort = productionMessageEffort({
    mayThinkMore: modelMayThinkMore({
      automaticRef: () => "magpie:automatic",
      main: async () => ({ modelRef: "magpie:best", thinkingLevel: "high" }),
      catalog: () => [
        {
          ref: "magpie:model-a",
          thinkingLevels: ["low", "medium", "high"],
          raisableThinkingLevels: options.raisable ?? ["low", "medium"],
        },
      ],
    }),
    configuration: { ownerId: "owner:a", agentId: "agent:a" } as never,
    judge: service.judge,
    source: { read: async () => source },
    threads: {
      readCommittedMessagesByIds: async () => [message],
      listMessages: async () => [message],
      readRunOwnerMessages: async () => [{ messageId: "m1", came: "asked" }],
    } as never,
    payloads: { get: async () => ({ contentType: "text/plain" }) as never },
    protector: { unprotect: async () => new TextEncoder().encode(text) } as never,
  });
  const needsMoreThought = (signal = new AbortController().signal) => {
    if (!effort) throw new Error("Expected a judge");
    return effort.needsMoreThought({ runId: RUN, signal });
  };
  return { effort, asked: service.asked, needsMoreThought };
}

it("[ADR-0396] asks for more thought when the judge says the owner's message is hard", async () => {
  const { asked, needsMoreThought } = await judged({ choice: "hard", confidence: 96 });
  expect(await needsMoreThought()).toBe(true);
  expect(asked.map(({ data }) => data)).toEqual([
    { ownerWords: ["三张账单对不上，帮我找出差在哪几笔"] },
  ]);
});

it("[ADR-0396] REVERSE: a plain message, or a hard one the judge is not sure enough about, stays at the chosen level", async () => {
  const plain = await judged({ choice: "plain", confidence: 98 }, { text: "现在几点" });
  expect(await plain.needsMoreThought()).toBe(false);
  const unsure = await judged({ choice: "hard", confidence: 60 }, { minConfidence: 700 });
  expect(await unsure.needsMoreThought()).toBe(false);
});

it("[ADR-0396] REVERSE: a level the owner set is kept, and nothing is judged", async () => {
  const { asked, needsMoreThought } = await judged(
    { choice: "hard", confidence: 96 },
    { ownLevel: "low" },
  );
  expect(await needsMoreThought()).toBe(false);
  expect(asked).toEqual([]);
});

it("[ADR-0396] REVERSE: a model that cannot change level between messages is not worth a judgment", async () => {
  const { asked, needsMoreThought } = await judged(
    { choice: "hard", confidence: 96 },
    { raisable: [] },
  );
  expect(await needsMoreThought()).toBe(false);
  expect(asked).toEqual([]);
});

it("[ADR-0396] looks at the level “自动” really uses, and at the picked model when the owner picked one", async () => {
  const model = (ref: string, raisableThinkingLevels: readonly string[]) => ({
    ref,
    thinkingLevels: ["low", "medium", "high"],
    raisableThinkingLevels,
  });
  const mayThinkMore = (thinkingLevel?: "high") =>
    modelMayThinkMore({
      automaticRef: () => "automatic",
      main: async () => ({ modelRef: "best", ...(thinkingLevel ? { thinkingLevel } : {}) }),
      catalog: () => [model("best", ["low", "medium"]), model("picked", [])],
    });
  expect(await mayThinkMore()(undefined)).toBe(true);
  expect(await mayThinkMore()("automatic")).toBe(true);
  expect(await mayThinkMore("high")("automatic")).toBe(false);
  expect(await mayThinkMore()("picked")).toBe(false);
  expect(await mayThinkMore()("no-longer-listed")).toBe(false);
});

it("[ADR-0396] REVERSE: a message that carries a password is never sent out to be judged", async () => {
  const { asked, needsMoreThought } = await judged(
    { choice: "hard", confidence: 96 },
    { text: "我的密码是 Tr0ub4dor&3xyz" },
  );
  expect(await needsMoreThought()).toBe(false);
  expect(asked).toEqual([]);
});

it("[ADR-0396] REVERSE: a judge that refuses is a failure, never a hard message", async () => {
  const { needsMoreThought } = await judged(null);
  await expect(needsMoreThought()).rejects.toThrow("JUDGMENT_REFUSED_402");
});

it("[ADR-0396] REVERSE: without the setting nothing is judged", async () => {
  const { effort } = await judged(
    { choice: "hard", confidence: 96 },
    { kinds: ["importDuplicate"] },
  );
  expect(effort).toBeUndefined();
});
