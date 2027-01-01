import type { ModelInvocationPermit } from "@himawari-agent/application";
import { describe, expect, it, vi } from "vitest";
import { auxiliaryModelComposition } from "./auxiliary-model-composition.fixture.js";

const OWNER = "owner-words";
const AGENT = "agent-words";
const WORDS = '{"action":{"zh":"新建页面","ja":"ページを作る","en":"Create a page"}}';

const THOUGHT_BEFORE_ANSWERING = 3_000;
const WORDS_AT_THEIR_LONGEST = 900;

async function ask(thinking = 0) {
  const { composition, runtime, descriptor } = auxiliaryModelComposition({
    ownerId: OWNER as never,
    agentId: AGENT as never,
    modelRef: "model-words",
    reasoning: thinking > 0,
  });
  if (thinking > 0) runtime.tokensNeeded = thinking + WORDS_AT_THEIR_LONGEST;
  runtime.answer = WORDS;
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
    const answer = await composition.generateAppToolWords?.(
      {
        ownerId: OWNER,
        agentId: AGENT,
        runId: "app-tool-words:1",
        threadId: "thread:words",
        modelRef: descriptor.ref,
        dataClassification: "private",
        systemInstructionRef: "disclosure:words",
        correlationId: "words:test",
      } as never,
      "Say what this tool does",
      { context: { ownerId: OWNER, agentId: AGENT, runId: "app-tool-words:1" }, begin } as never,
    );
    return { answer, begin };
  } finally {
    await composition.close();
  }
}

describe("[ADR-0450] the model call that says what an app's tool does", () => {
  it("returns the model's answer and is accounted under that tool's own slot", async () => {
    const { answer, begin } = await ask();
    expect(answer).toBe(WORDS);
    expect(begin).toHaveBeenCalledWith(
      expect.objectContaining({ logicalSlot: "app-tool-words:1" }),
    );
  });

  it("[I-35] leaves a model that thinks first enough room to finish the words", async () => {
    await expect(ask(THOUGHT_BEFORE_ANSWERING)).resolves.toMatchObject({ answer: WORDS });
  });
});
