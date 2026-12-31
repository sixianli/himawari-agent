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
import { copyMigratedDatabase } from "@himawari-agent/persistence-sqlite/test-support";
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
const CLAUDE = "claude-2/claude-opus-5-5";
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

type Answer = number | { readonly status: number; readonly error: Record<string, unknown> };

const CREDIT_USED_UP =
  "Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing to upgrade or purchase credits.";
const OUT_OF_CREDIT: Answer = {
  status: 400,
  error: { type: "invalid_request_error", message: CREDIT_USED_UP },
};

async function magpie(answer: (model: string) => Answer) {
  const seen: { model: string; body: Record<string, unknown> }[] = [];
  const server = createServer(async (incoming, response) => {
    const body = JSON.parse(await readBody(incoming)) as Record<string, unknown>;
    const model = String(body["model"]);
    seen.push({ model, body });
    const provider = model.split("/")[0] ?? "magpie";
    const answered = answer(model);
    const { status, error } =
      typeof answered === "number"
        ? { status: answered, error: { type: "permission_error", message: ENDED } }
        : answered;
    if (status !== 200) {
      response.writeHead(status, {
        "content-type": "application/json",
        "x-magpie-provider": provider,
      });
      response.end(
        JSON.stringify({ type: "error", error, request_id: "req_011CSHoEeqs5C35K2UUqR7Fy" }),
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

async function world(answer: (model: string) => Answer, probeAnswer = answer) {
  const server = await magpie(answer);
  const stateRoot = await mkdtemp(path.join(tmpdir(), "himawari-model-fallback-"));
  directories.push(stateRoot);
  await copyMigratedDatabase(path.join(stateRoot, "product.sqlite"));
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
      { ...descriptor(server.baseUrl, CLAUDE, 4, []), nativeApi: "anthropic-messages" },
    ],
    secretSource: { productionSuitable: true, resolve: async () => "loopback-fixture-key" },
  });
  const probed: string[] = [];
  const availability: ModelAvailability = new ModelAvailability({
    connection: "magpie",
    coveredByPlan: () => true,
    scope: { ownerId: "o", agentId: "a" },
    store: repository.modelAvailability(),
    catalog: () =>
      [DEFAULT, CHOSEN, WORKING, CLAUDE].map((model) => ({
        ref: `magpie:${model}`,
        provider: model.startsWith("group/") ? null : (model.split("/")[0] ?? null),
      })),
    probe: async (modelRef) => {
      const model = modelRef.slice("magpie:".length);
      probed.push(model);
      const answered = probeAnswer(model);
      await availability.observe({
        smallestRequest: true,
        modelRef,
        status: typeof answered === "number" ? answered : answered.status,
        provider: null,
        refusal:
          answered === 200 ? null : { reason: answered === 400 ? null : "refused", words: ENDED },
      });
    },
    now: () => NOW,
    redact: (text) => redactMachineSecrets(text),
    onChanged: () => undefined,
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
            reason: known.reason,
            httpStatus: known.httpStatus,
            detail: known.detail,
          }
        );
      },
      recheck: (modelRef) => availability.recheck([modelRef]),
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
      budget: { maxTurns: 4 },
      correlationId: "correlation-fallback",
      dataClassification: "private",
    } as unknown as RuntimeRequest))
      events.push(event);
    return events;
  };
  return {
    server,
    probed,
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

  it("answers with the default model when an unexplained 400 also comes back for the smallest request", async () => {
    const w = await world((model) => (model === CHOSEN ? 400 : 200));
    try {
      const events = await w.turn(CHOSEN, "high");
      expect(events.at(-1)?.type, JSON.stringify(events)).toBe("runtime.completed");
      expect(w.probed[0]).toBe(CHOSEN);
      expect(w.server.seen.map(({ model }) => model)).toEqual([CHOSEN, DEFAULT]);
      expect(substitutions(events)).toEqual([
        expect.objectContaining({ reason: "refused", httpStatus: 400, provider: "opencode-go" }),
      ]);
    } finally {
      await w.close();
    }
  });

  it("[ADR-0363-D7] says the provider refuses the model when the default model itself gets the unexplained 400", async () => {
    const w = await world((model) => (model === DEFAULT ? 400 : 200));
    try {
      const events = await w.turn(DEFAULT, "low");
      const failed = events.find(({ type }) => type === "runtime.failed");
      expect(failed).toMatchObject({
        errorCode: "PI_MODEL_REFUSED",
        refusal: { reason: "refused", httpStatus: 400 },
      });
      expect(substitutions(events)).toEqual([]);
    } finally {
      await w.close();
    }
  });

  it("REVERSE: a 400 about the request itself, which the smallest request does not get, fails the turn without switching", async () => {
    const w = await world(
      (model) => (model === CHOSEN ? 400 : 200),
      () => 200,
    );
    try {
      const events = await w.turn(CHOSEN, "high");
      const failed = events.find(({ type }) => type === "runtime.failed");
      expect(failed).toMatchObject({ errorCode: "PI_MODEL_ERROR" });
      expect(failed).not.toHaveProperty("refusal");
      expect(events.some(({ type }) => type === "runtime.completed")).toBe(false);
      expect(w.probed).toEqual([CHOSEN]);
      expect(w.server.seen.map(({ model }) => model)).toEqual([CHOSEN]);
      expect(substitutions(events)).toEqual([]);
      expect(w.availability.list()).toEqual([]);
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
        refusal: { reason: "refused", words: ENDED },
      });
      const events = await w.turn(CHOSEN, "high");
      expect(events.find(({ type }) => type === "runtime.failed")).toMatchObject({
        errorCode: "PI_MODEL_REFUSED",
        refusal: {
          provider: "opencode-go",
          reason: "refused",
          httpStatus: 403,
          detail: ENDED,
          defaultAlsoRefused: true,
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
        refusal: {
          provider: "group",
          reason: "quota_exceeded",
          httpStatus: 402,
          detail: ENDED,
          defaultAlsoRefused: true,
        },
      });
    } finally {
      await w.close();
    }
  });

  it.each([
    ["over the Chat interface", WORKING],
    ["over the Messages interface", CLAUDE],
  ])(
    "[ADR-0363-D1] switches when the chosen model's account is out of credit and answers 400 %s",
    async (_name, chosen) => {
      const w = await world((model) => (model === chosen ? OUT_OF_CREDIT : 200));
      try {
        const events = await w.turn(chosen, "off");
        expect(events.at(-1)?.type, JSON.stringify(events)).toBe("runtime.completed");
        expect(w.server.seen.map(({ model }) => model)).toEqual([chosen, DEFAULT]);
        expect(substitutions(events)).toEqual([
          expect.objectContaining({
            chosenModelRef: `magpie:${chosen}`,
            modelRef: `magpie:${DEFAULT}`,
            provider: "claude-2",
            reason: "quota_exceeded",
            httpStatus: 400,
          }),
        ]);
        expect(w.availability.unavailable(`magpie:${chosen}`)).toMatchObject({
          reason: "quota_exceeded",
          detail: CREDIT_USED_UP,
        });
      } finally {
        await w.close();
      }
    },
  );

  it("[ADR-0363-D6] says both are out when the default model draws on the same spent account, and answers again once it is topped up", async () => {
    let spent = true;
    const w = await world(() => (spent ? OUT_OF_CREDIT : 200));
    try {
      const events = await w.turn(WORKING, "off");
      expect(w.server.seen.map(({ model }) => model)).toEqual([WORKING, DEFAULT]);
      expect(events.find(({ type }) => type === "runtime.failed")).toMatchObject({
        errorCode: "PI_MODEL_QUOTA_EXCEEDED",
        refusal: {
          reason: "quota_exceeded",
          httpStatus: 400,
          detail: CREDIT_USED_UP,
          defaultAlsoRefused: true,
        },
      });

      const again = await w.turn(WORKING, "off");
      expect(substitutions(again)).toEqual([]);
      expect(again.find(({ type }) => type === "runtime.failed")).toMatchObject({
        errorCode: "PI_MODEL_QUOTA_EXCEEDED",
        refusal: { provider: "claude-2", defaultAlsoRefused: true },
      });

      spent = false;
      w.server.seen.length = 0;
      const recovered = await w.turn(WORKING, "off");
      expect(recovered.at(-1)?.type).toBe("runtime.completed");
      expect(w.server.seen.map(({ model }) => model)).toEqual([WORKING]);
      expect(substitutions(recovered)).toEqual([]);
    } finally {
      await w.close();
    }
  });

  it("REVERSE: when the default model itself is the chosen one, the failure does not speak of a second model", async () => {
    const w = await world(() => OUT_OF_CREDIT);
    try {
      const events = await w.turn(DEFAULT, "medium");
      const failed = events.find(({ type }) => type === "runtime.failed");
      expect(failed).toMatchObject({ refusal: { reason: "quota_exceeded" } });
      expect((failed as { refusal?: object }).refusal).not.toHaveProperty("defaultAlsoRefused");
    } finally {
      await w.close();
    }
  });

  it("goes back to the chosen model by itself on the turn after its account works again", async () => {
    let ended = true;
    const w = await world((model) => (ended && model === CHOSEN ? 403 : 200));
    try {
      await w.turn(CHOSEN, "high");
      ended = false;
      const waiting = await w.turn(CHOSEN, "high");
      expect(substitutions(waiting)).toHaveLength(1);
      await w.availability.idle();
      expect(w.probed).toEqual([CHOSEN]);
      w.server.seen.length = 0;
      const back = await w.turn(CHOSEN, "high");
      expect(w.server.seen.map(({ model }) => model)).toEqual([CHOSEN]);
      expect(substitutions(back)).toEqual([]);
    } finally {
      await w.close();
    }
  });

  it("asks a default model that was refused earlier once more before saying both are out", async () => {
    const w = await world((model) => (model === CHOSEN ? 403 : 200));
    try {
      await w.availability.observe({
        modelRef: `magpie:${DEFAULT}`,
        status: 403,
        provider: null,
        refusal: { reason: "refused", words: ENDED },
      });
      const events = await w.turn(CHOSEN, "high");
      expect(events.at(-1)?.type, JSON.stringify(events)).toBe("runtime.completed");
      expect(w.probed).toContain(DEFAULT);
      expect(w.server.seen.map(({ model }) => model)).toEqual([CHOSEN, DEFAULT]);
      expect(substitutions(events)).toHaveLength(1);
    } finally {
      await w.close();
    }
  });
});
