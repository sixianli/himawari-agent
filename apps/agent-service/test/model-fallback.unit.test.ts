import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import type {
  ModelInvocationAdmissionInput,
  ModelInvocationAdmissionPort,
  ModelInvocationExecutionContext,
  RuntimeEvent,
  RuntimeProjection,
  RuntimeProjectionPort,
  RuntimeRequest,
  RuntimeToolPort,
} from "@himawari-agent/application/runtime-port";
import { fixedTimeZone } from "@himawari-agent/application/runtime-port";
import {
  openQualifiedDatabase,
  SqliteProductStateRepository,
} from "@himawari-agent/persistence-sqlite";
import {
  ConfiguredPiModelBindingPort,
  type ConfiguredPiModelDescriptor,
  PiAgentRuntimeAdapter,
} from "@himawari-agent/runtime-pi";
import { redactMachineSecrets } from "@himawari-agent/sensitive-capture";
import { testModelEgress } from "@himawari-agent/testing";
import { afterEach, describe, expect, it } from "vitest";
import { ModelAvailability } from "../src/model-availability.js";

const NOW = "2026-12-19T03:00:00.000Z";
const DEFAULT = "group/himawari-main";
const CHOSEN = "opencode-go/deepseek-v4.1-flash";
const WORKING = "claude-2/claude-sonnet-5-5";
const ENDED = "The OpenCode Go subscription for this API key's workspace has ended.";
const servers: Server[] = [];
const directories: string[] = [];

afterEach(async () => {
  await Promise.all(
    servers
      .splice(0)
      .map((server) => new Promise<void>((resolve) => server.close(() => resolve()))),
  );
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true })));
});

const readBody = async (request: IncomingMessage) => {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks).toString("utf8");
};

const sse = (data: unknown) => `data: ${JSON.stringify(data)}\n\n`;

async function magpie(answer: (model: string) => number) {
  const seen: { model: string; body: Record<string, unknown> }[] = [];
  const server = createServer(async (incoming, response) => {
    const body = JSON.parse(await readBody(incoming)) as Record<string, unknown>;
    const model = String(body["model"]);
    seen.push({ model, body });
    const provider = model.split("/")[0] ?? "magpie";
    const status = answer(model);
    if (status !== 200) {
      response.writeHead(status, {
        "content-type": "application/json",
        "x-magpie-provider": provider,
      });
      response.end(
        JSON.stringify({ type: "error", error: { type: "permission_error", message: ENDED } }),
      );
      return;
    }
    response.writeHead(200, { "content-type": "text/event-stream", "x-magpie-provider": provider });
    response.write(
      sse({
        id: "c1",
        model,
        choices: [{ index: 0, delta: { role: "assistant", content: "带伞" } }],
      }),
    );
    response.write(
      sse({
        id: "c1",
        model,
        choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
        usage: { prompt_tokens: 20, completion_tokens: 2, total_tokens: 22 },
      }),
    );
    response.end("data: [DONE]\n\n");
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return { baseUrl: `http://127.0.0.1:${port}/v1`, seen };
}

const descriptor = (baseUrl: string, model: string, priority: number, levels: string[]) =>
  ({
    ref: `magpie:${model}`,
    provider: "magpie",
    model,
    version: "v1",
    routingClass: "primary",
    priority,
    disclosure: "external_remote",
    capabilities: ["text", "tool_calling"],
    secretRequirement: { secretRef: "k", secretVersion: "v1", purpose: "model-provider-auth" },
    name: model,
    api: "openai-completions",
    reasoning: levels.length > 0,
    ...(levels.length > 0 ? { thinkingLevels: levels } : {}),
    input: ["text"],
    cost: { input: 0.3, output: 2.4, cacheRead: 0.03, cacheWrite: 0.3 },
    contextWindow: 128_000,
    maxTokens: 8192,
    baseUrl,
  }) as ConfiguredPiModelDescriptor;

class Projection implements RuntimeProjectionPort {
  async resolveProjection(): Promise<RuntimeProjection> {
    return {
      systemInstruction: "你是 Himawari，主人的个人助手。",
      history: [],
      prompt: { id: "prompt", content: "明天要带伞吗", occurredAt: NOW },
      contextBlocks: [],
    };
  }

  async captureHistory(input: { runId: RuntimeRequest["runId"] }) {
    return {
      runId: input.runId,
      operationKey: `snapshot:${input.runId}`,
      payloadRef: `native-${input.runId}`,
      dataClassification: "private" as const,
    };
  }

  async capture(): Promise<string> {
    return "captured";
  }

  async captureFinalAnswer(): Promise<string> {
    return "final-answer";
  }

  async proposeCompaction(): Promise<string> {
    return "compaction";
  }
}

const tools: RuntimeToolPort = {
  preflight: async () => ({
    allowed: true,
    permissionDecisionRef: "permission",
    reasonCode: "grant_allows",
  }),
  execute: async () => ({
    outcome: "succeeded",
    resultRef: "payload-tool-result",
    errorCode: null,
    externalActionId: null,
    modelContent: "",
  }),
  listAuthorized: async () => [],
};

const lease = Object.freeze({
  executionLeaseId: "execution-fallback",
  expectedLeaseRevision: 1,
  authorityLeaseId: "authority-fallback",
  authorityFencingToken: 1,
  deploymentId: "deployment-fallback",
  authorityEpoch: 1,
  fencingToken: 1,
  consumerId: "fallback-test",
}) as unknown as ModelInvocationExecutionContext["executionLease"];

function admission(scope: {
  readonly ownerId: RuntimeRequest["ownerId"];
  readonly agentId: RuntimeRequest["agentId"];
  readonly runId: RuntimeRequest["runId"];
}): ModelInvocationAdmissionPort {
  return {
    context: { ...scope, executionLease: lease },
    begin: async (input: ModelInvocationAdmissionInput) => ({
      disposition: "fresh",
      identity: { invocationId: `invocation-${input.ordinal}` } as never,
      permit: {
        assertActive: async () => undefined,
        markStarted: async () => undefined,
        releaseReserved: async () => undefined,
        settle: async () => undefined,
        settleRejected: async () => undefined,
        markUnknown: async () => undefined,
      },
    }),
  };
}

async function world(answer: (model: string) => number) {
  const server = await magpie(answer);
  const stateRoot = await mkdtemp(path.join(tmpdir(), "himawari-model-fallback-"));
  directories.push(stateRoot);
  const repository = await SqliteProductStateRepository.open({ stateRoot, minimumFreeBytes: 0 });
  const database = openQualifiedDatabase(path.join(stateRoot, "product.sqlite"));
  try {
    database.prepare("INSERT INTO owners (id, revision) VALUES ('o', 0)").run();
    database.prepare("INSERT INTO agents (id, owner_id, revision) VALUES ('a', 'o', 0)").run();
  } finally {
    database.close();
  }
  const models = new ConfiguredPiModelBindingPort({
    descriptors: [
      descriptor(server.baseUrl, DEFAULT, 1, ["low", "medium"]),
      descriptor(server.baseUrl, CHOSEN, 2, ["low", "high"]),
      descriptor(server.baseUrl, WORKING, 3, []),
    ],
    secretSource: { productionSuitable: true, resolve: async () => "loopback-fixture-key" },
  });
  const availability = new ModelAvailability({
    scope: { ownerId: "o", agentId: "a" },
    store: repository.modelAvailability(),
    catalog: () =>
      [DEFAULT, CHOSEN, WORKING].map((model) => ({
        ref: `magpie:${model}`,
        provider: model.startsWith("group/") ? null : (model.split("/")[0] ?? null),
      })),
    probe: async () => undefined,
    now: () => NOW,
    redact: (text) => redactMachineSecrets(text),
    onFailure: (error) => {
      throw error;
    },
  });
  await availability.load();
  const adapter = new PiAgentRuntimeAdapter({
    egress: testModelEgress(),
    projection: new Projection(),
    tools,
    models,
    cwd: process.cwd(),
    timeZone: fixedTimeZone("Asia/Tokyo"),
    now: () => NOW,
    admission: async (scope) => admission(scope),
    logicalSlot: (run, ordinal) => `${run.runId}:fallback:${ordinal}`,
    onModelResponse: (_request, response) => {
      void availability.observe(response);
    },
    modelFallback: {
      fallbackRef: () => `magpie:${DEFAULT}`,
      unavailable: async (modelRef) => {
        const known = await availability.settled(modelRef);
        return (
          known && {
            provider: known.provider,
            httpStatus: known.httpStatus,
            detail: known.detail,
          }
        );
      },
    },
  });
  let runs = 0;
  const turn = async (model: string, thinkingLevel: string) => {
    runs += 1;
    const events: RuntimeEvent[] = [];
    for await (const event of adapter.run({
      ownerId: "o",
      agentId: "a",
      runId: `run-fallback-${runs}`,
      executionLease: lease,
      sessionId: "session-fallback",
      threadId: "thread-main",
      modelRef: `magpie:${model}`,
      thinkingLevel,
      systemInstructionRef: "payload-system",
      contextEnvelopeRef: "payload-context",
      workerResultRefs: [],
      capabilityHandleRefs: [],
      budget: { maxTurns: 4 },
      correlationId: "correlation-fallback",
      dataClassification: "private",
    } as unknown as RuntimeRequest))
      events.push(event);
    return events;
  };
  return {
    server,
    availability,
    turn,
    close: async () => {
      await models.close();
      await repository.close();
    },
  };
}

const substitutions = (events: readonly RuntimeEvent[]) =>
  events.filter((event) => event.type === "runtime.model_substituted");

describe("[ADR-0363-D6] a turn on a model the provider refuses is answered by the default model", () => {
  it("answers with the default model the first time the chosen model is refused, says so, and on the next turn asks the default model straight away", async () => {
    const w = await world((model) => (model.startsWith("opencode-go/") ? 403 : 200));
    try {
      const first = await w.turn(CHOSEN, "high");
      expect(first.at(-1)?.type, JSON.stringify(first)).toBe("runtime.completed");
      expect(w.server.seen.map(({ model }) => model)).toEqual([CHOSEN, DEFAULT]);
      expect(substitutions(first)).toEqual([
        expect.objectContaining({
          chosenModelRef: `magpie:${CHOSEN}`,
          chosenModelName: CHOSEN,
          modelRef: `magpie:${DEFAULT}`,
          modelName: DEFAULT,
          provider: "opencode-go",
          httpStatus: 403,
          thinkingLevel: "medium",
        }),
      ]);
      expect(w.server.seen[1]?.body["reasoning_effort"]).toBe("medium");
      expect(w.availability.unavailable(`magpie:${CHOSEN}`)?.httpStatus).toBe(403);

      const second = await w.turn(CHOSEN, "high");
      expect(second.at(-1)?.type, JSON.stringify(second)).toBe("runtime.completed");
      expect(w.server.seen.map(({ model }) => model)).toEqual([CHOSEN, DEFAULT, DEFAULT]);
      expect(substitutions(second)).toEqual([
        expect.objectContaining({
          chosenModelRef: `magpie:${CHOSEN}`,
          chosenModelName: CHOSEN,
          modelName: DEFAULT,
          modelRef: `magpie:${DEFAULT}`,
          provider: "opencode-go",
          httpStatus: 403,
        }),
      ]);
      expect(second).toContainEqual(
        expect.objectContaining({ type: "runtime.model_started", modelRef: `magpie:${DEFAULT}` }),
      );
    } finally {
      await w.close();
    }
  });

  it("REVERSE: a working chosen model answers itself with no note and no switch", async () => {
    const w = await world((model) => (model.startsWith("opencode-go/") ? 403 : 200));
    try {
      const events = await w.turn(WORKING, "off");
      expect(events.at(-1)?.type, JSON.stringify(events)).toBe("runtime.completed");
      expect(w.server.seen.map(({ model }) => model)).toEqual([WORKING]);
      expect(substitutions(events)).toEqual([]);
    } finally {
      await w.close();
    }
  });

  it("REVERSE: a refusal that is not about the account (400) fails the turn without switching", async () => {
    const w = await world((model) => (model === CHOSEN ? 400 : 200));
    try {
      const events = await w.turn(CHOSEN, "high");
      const failed = events.find(({ type }) => type === "runtime.failed");
      expect(failed).toBeDefined();
      expect(failed).not.toHaveProperty("refusal");
      expect(events.some(({ type }) => type === "runtime.completed")).toBe(false);
      expect(w.server.seen.map(({ model }) => model)).toEqual([CHOSEN]);
      expect(substitutions(events)).toEqual([]);
    } finally {
      await w.close();
    }
  });

  it("fails with the real reason when the default model is refused too", async () => {
    const w = await world((model) => (model === WORKING ? 200 : 403));
    try {
      await w.availability.observe({
        modelRef: `magpie:${DEFAULT}`,
        status: 403,
        provider: null,
        detail: ENDED,
      });
      const events = await w.turn(CHOSEN, "high");
      expect(events.find(({ type }) => type === "runtime.failed")).toMatchObject({
        errorCode: "PI_MODEL_REFUSED",
        refusal: {
          provider: "opencode-go",
          httpStatus: 403,
          detail: expect.stringContaining(ENDED),
        },
      });
      expect(w.server.seen.map(({ model }) => model)).toEqual([CHOSEN]);
      expect(substitutions(events)).toEqual([]);
    } finally {
      await w.close();
    }
  });

  it("[ADR-0363-D7] names the provider that refused last when the default model turns out to be refused after the switch", async () => {
    const w = await world((model) => (model === CHOSEN ? 403 : model === DEFAULT ? 402 : 200));
    try {
      const events = await w.turn(CHOSEN, "high");
      expect(w.server.seen.map(({ model }) => model)).toEqual([CHOSEN, DEFAULT]);
      expect(events.find(({ type }) => type === "runtime.failed")).toMatchObject({
        errorCode: "PI_MODEL_QUOTA_EXCEEDED",
        refusal: { provider: "group", httpStatus: 402, detail: expect.stringContaining(ENDED) },
      });
    } finally {
      await w.close();
    }
  });
});
