import type { ModelInvocationPermit } from "@himawari-agent/application";
import { describe, expect, it, vi } from "vitest";
import { FILE_LABEL_OUTPUT_TOKENS_PER_FILE } from "../src/production-file-labels.js";
import { auxiliaryModelComposition } from "./auxiliary-model-composition.fixture.js";

const OWNER = "owner-labels";
const AGENT = "agent-labels";
const LABELS = '{"files":[{"id":"file-1","title":"豌豆射手","role":"result"}]}';

const THOUGHT_BEFORE_ANSWERING = 3_000;

async function ask(files: number, thinking = 0) {
  const { composition, runtime, descriptor } = auxiliaryModelComposition({
    ownerId: OWNER as never,
    agentId: AGENT as never,
    modelRef: "model-labels",
    reasoning: thinking > 0,
  });
  if (thinking > 0) runtime.tokensNeeded = thinking + files * FILE_LABEL_OUTPUT_TOKENS_PER_FILE;
  runtime.answer = LABELS;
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
    const answer = await composition.generateFileLabels?.(
      {
        ownerId: OWNER,
        agentId: AGENT,
        runId: "run:labels",
        threadId: "thread:labels",
        modelRef: descriptor.ref,
        dataClassification: "private",
        systemInstructionRef: "disclosure:labels",
        correlationId: "labels:test",
      } as never,
      "Name these files",
      { context: { ownerId: OWNER, agentId: AGENT, runId: "run:labels" }, begin } as never,
      files,
    );
    const options = stream.mock.calls[0]?.[2] as { maxTokens: number; timeoutMs: number };
    return { answer, options, begin };
  } finally {
    await composition.close();
  }
}

describe("[ADR-0385] the model call that names files", () => {
  it("returns the model's answer and is accounted under its own slot", async () => {
    const { answer, begin } = await ask(1);
    expect(answer).toBe(LABELS);
    expect(begin).toHaveBeenCalledWith(
      expect.objectContaining({ logicalSlot: "file-labels:run:labels" }),
    );
  });

  it("leaves room for one answer line per file, however many are asked about", async () => {
    const [few, many] = [await ask(1), await ask(20)];
    expect(many.options.maxTokens - few.options.maxTokens).toBe(
      19 * FILE_LABEL_OUTPUT_TOKENS_PER_FILE,
    );
  });

  it("[I-35] leaves a model that thinks first enough room to name every file", async () => {
    await expect(ask(20, THOUGHT_BEFORE_ANSWERING)).resolves.toMatchObject({ answer: LABELS });
  });
});
