import type { ModelInvocationPermit } from "@himawari-agent/application";
import { describe, expect, it, vi } from "vitest";
import { modelJobLimits } from "../src/model-job-calls.js";
import { auxiliaryModelComposition } from "./auxiliary-model-composition.fixture.js";

const OWNER = "owner-steps";
const AGENT = "agent-steps";
const RESULTS = '{"steps":[{"id":"1","title":null,"result":"有 3 封未读"}]}';

async function ask(steps: number, again = false) {
  const { composition, runtime, descriptor } = auxiliaryModelComposition({
    ownerId: OWNER as never,
    agentId: AGENT as never,
    modelRef: "model-steps",
  });
  runtime.answer = RESULTS;
  const stream = vi.spyOn(runtime, "stream");
  const permit: ModelInvocationPermit = {
    assertActive: vi.fn(async () => {}),
    markStarted: vi.fn(async () => {}),
    releaseReserved: vi.fn(async () => {}),
    settle: vi.fn(async () => {}),
    settleRejected: vi.fn(async () => {}),
    markUnknown: vi.fn(async () => {}),
  };
  const begin = vi.fn(async () => ({ disposition: "fresh", permit }));
  try {
    const answer = await composition.generateStepResults?.(
      {
        ownerId: OWNER,
        agentId: AGENT,
        runId: "step-results:run-1",
        threadId: "thread:steps",
        modelRef: descriptor.ref,
        dataClassification: "private",
        systemInstructionRef: "disclosure:steps",
        correlationId: "steps:test",
      } as never,
      "Say how these steps came out",
      { context: { ownerId: OWNER, agentId: AGENT, runId: "step-results:run-1" }, begin } as never,
      { runId: "run-1", key: "batch", steps },
      again,
    );
    const options = stream.mock.calls[0]?.[2] as { maxTokens: number };
    return { answer, options, begin };
  } finally {
    await composition.close();
  }
}

describe("[ADR-0416] the model call that says how steps came out", () => {
  it("is accounted under its own slot for each batch, and under another when asked again", async () => {
    const { answer, begin } = await ask(1);
    expect(answer).toBe(RESULTS);
    expect(begin).toHaveBeenCalledWith(
      expect.objectContaining({ logicalSlot: "step-results:run-1:batch" }),
    );
    expect((await ask(1, true)).begin).toHaveBeenCalledWith(
      expect.objectContaining({ logicalSlot: "step-results:run-1:batch:main-model" }),
    );
  });

  it("leaves room for one sentence per step", async () => {
    const [few, many] = [await ask(1), await ask(8)];
    expect(many.options.maxTokens - few.options.maxTokens).toBe(
      modelJobLimits("step-results", 8).maxOutputTokens -
        modelJobLimits("step-results", 1).maxOutputTokens,
    );
  });
});
