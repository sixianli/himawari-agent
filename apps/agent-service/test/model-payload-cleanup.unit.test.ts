// biome-ignore-all lint/complexity/useLiteralKeys: fake Pi SDK records are intentionally untrusted

import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { ModelInvocationPermit, PayloadStorePort } from "@himawari-agent/application";
import { createReferenceAdapterSet } from "@himawari-agent/testing";
import { describe, expect, it, vi } from "vitest";
import { auxiliaryModelComposition } from "../../../test/fixtures/auxiliary-model-composition.ts";

function countingStore(inner: PayloadStorePort) {
  const live = new Set<string>();
  const store: PayloadStorePort = {
    put: async (payload) => {
      await inner.put(payload);
      live.add(payload.ref);
    },
    get: (ref) => inner.get(ref),
    delete: async (ref) => {
      live.delete(ref);
      return inner.delete(ref);
    },
  };
  return { store, live };
}

function setup() {
  const adapters = createReferenceAdapterSet();
  const counting = countingStore(adapters.payload);
  const { composition, runtime, descriptor } = auxiliaryModelComposition({
    ownerId: "owner-cleanup" as never,
    agentId: "agent-cleanup" as never,
    modelRef: "model-cleanup",
    adapters,
    payloads: counting.store,
  });
  const permit: ModelInvocationPermit = {
    assertActive: vi.fn(async () => {}),
    markStarted: vi.fn(async () => {}),
    releaseReserved: vi.fn(async () => {}),
    settle: vi.fn(async () => {}),
    settleRejected: vi.fn(async () => {}),
    markUnknown: vi.fn(async () => {}),
  };
  const request = {
    ownerId: "owner-cleanup",
    agentId: "agent-cleanup",
    runId: "run:cleanup",
    threadId: "thread:cleanup",
    modelRef: descriptor.ref,
    dataClassification: "private",
    systemInstructionRef: "disclosure:cleanup",
    correlationId: "cleanup:test",
  };
  const gate = {
    context: { ownerId: request.ownerId, agentId: request.agentId, runId: request.runId },
    begin: vi.fn(async () => ({ disposition: "fresh", permit })),
  };
  return { composition, runtime, live: counting.live, request, gate };
}

const PURPOSES = ["thread-title", "memory-capture", "memory-consolidation"] as const;

describe("[P0-5] model prompt and answer payloads left by auxiliary text calls", () => {
  it.each(PURPOSES)("leaves no payload behind after a %s call that succeeds", async (purpose) => {
    const { composition, live, request, gate } = setup();
    try {
      const answer = await composition.generateText?.(
        request as never,
        "private prompt",
        gate as never,
        {
          purpose,
          invocationId: `${purpose}:run:cleanup`,
          maxOutputTokens: 128,
          reasoningOutputTokens: 1024,
          requestTimeoutMs: 20000,
          errorPrefix: "CLEANUP",
        },
      );
      expect(answer).toBe("答案");
      expect([...live]).toEqual([]);
    } finally {
      await composition.close();
    }
  });

  it.each(PURPOSES)("leaves no payload behind after a %s call that fails", async (purpose) => {
    const { composition, runtime, live, request, gate } = setup();
    runtime.failing = true;
    try {
      await expect(
        composition.generateText?.(request as never, "private prompt", gate as never, {
          purpose,
          invocationId: `${purpose}:run:cleanup`,
          maxOutputTokens: 128,
          reasoningOutputTokens: 1024,
          requestTimeoutMs: 20000,
          errorPrefix: "CLEANUP",
        }),
      ).rejects.toThrow();
      expect([...live]).toEqual([]);
    } finally {
      await composition.close();
    }
  });

  it("[I-261215-mizb] answers a background memory call made from a chat turn's request, because the batch the call is charged to decides which run it belongs to", async () => {
    const { composition, live, request, gate } = setup();
    const { systemInstructionRef: _turnOnly, ...rest } = request;
    const batchGate = {
      ...gate,
      context: { ...gate.context, runId: "memory-batch:memory-episode:1" },
    };
    try {
      expect(
        await composition.generateText?.(rest as never, "private prompt", batchGate as never, {
          purpose: "memory-episode",
          invocationId: "memory-episode:1:1",
          maxOutputTokens: 128,
          reasoningOutputTokens: 1024,
          requestTimeoutMs: 20000,
          errorPrefix: "CLEANUP",
        }),
      ).toBe("答案");
      expect([...live]).toEqual([]);
    } finally {
      await composition.close();
    }
  });

  it("leaves no payload behind after a thread title", async () => {
    const { composition, live, request, gate } = setup();
    try {
      expect(
        await composition.generateTitle?.(request as never, "title prompt", gate as never),
      ).toBe("答案");
      expect([...live]).toEqual([]);
    } finally {
      await composition.close();
    }
  });

  it("keeps the prompt and answer of a mail judgement until the caller releases them", async () => {
    const { composition, live } = setup();
    try {
      const model = composition.proactiveModel("model-cleanup", {
        maxOutputTokens: 128,
        requestTimeoutMs: 20000,
      });
      const authority = await model.prepare({
        invocationId: "mail-cleanup",
        prompt: "mail prompt",
        dataClassification: "private",
        deadlineAt: "2099-01-01T00:00:00.000Z",
      });
      await authority.release();
      expect([...live]).toEqual([authority.inputRef]);
      await model.release([authority.inputRef]);
      expect([...live]).toEqual([]);
    } finally {
      await composition.close();
    }
  });

  it("knows every place that calls generateText, so a new call site cannot skip cleanup", () => {
    const directory = path.join(path.dirname(fileURLToPath(import.meta.url)), "../src");
    const callers = readdirSync(directory)
      .filter((file) => file.endsWith(".ts") && file !== "production-model-composition.ts")
      .filter((file) => /\bgenerateText\b/u.test(readFileSync(path.join(directory, file), "utf8")))
      .sort();
    expect(callers).toEqual(["service-main.ts"]);
  });
});
