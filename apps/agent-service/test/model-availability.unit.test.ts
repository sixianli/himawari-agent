import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  openQualifiedDatabase,
  SqliteProductStateRepository,
} from "@himawari-agent/persistence-sqlite";
import { copyMigratedDatabase } from "@himawari-agent/persistence-sqlite/test-support";
import type { ConfiguredPiModelDescriptor } from "@himawari-agent/runtime-pi";
import { redactMachineSecrets } from "@himawari-agent/sensitive-capture";
import { createReferenceAdapterSet, testModelEgress } from "@himawari-agent/testing";
import { afterEach, describe, expect, it } from "vitest";
import { ModelAvailability } from "../src/model-availability.js";
import { createProductionModelComposition } from "../src/production-model-composition.js";

const NOW = "2026-12-19T01:36:00.000Z";
const KEY = "magpie-loopback-key";
const LEAKED = ["sk", "proj", "abcdefghijklmnopqrstuvwxyz012345"].join("-");
const ENDED =
  "The OpenCode Go subscription for this API key's workspace has ended. An owner or admin can get it back at https://opencode.ai/console/acme/go.";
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

interface Refusal {
  readonly status: number;
  readonly error: Record<string, unknown>;
}

const SUBSCRIPTION_ENDED: Refusal = {
  status: 403,
  error: { type: "permission_error", message: `${ENDED} key ${LEAKED}` },
};

async function magpie(refuses: (model: string) => boolean, refusal: Refusal) {
  const seen: { model: string; body: Record<string, unknown>; authorization: string }[] = [];
  const server = createServer(async (incoming, response) => {
    const body = JSON.parse(await readBody(incoming)) as Record<string, unknown>;
    const model = String(body["model"]);
    seen.push({ model, body, authorization: String(incoming.headers.authorization) });
    const provider = model.split("/")[0] ?? "magpie";
    if (refuses(model)) {
      response.writeHead(refusal.status, {
        "content-type": "application/json",
        "x-magpie-provider": provider,
      });
      response.end(
        JSON.stringify({
          type: "error",
          error: refusal.error,
          request_id: "req_011CSHoEeqs5C35K2UUqR7Fy",
        }),
      );
      return;
    }
    response.writeHead(200, {
      "content-type": "text/event-stream",
      "x-magpie-provider": provider,
    });
    response.write(
      sse({
        id: "c1",
        model,
        choices: [{ index: 0, delta: { role: "assistant", content: "p" } }],
      }),
    );
    response.write(
      sse({
        id: "c1",
        model,
        choices: [{ index: 0, delta: {}, finish_reason: "length" }],
        usage: { prompt_tokens: 8, completion_tokens: 1, total_tokens: 9 },
      }),
    );
    response.end("data: [DONE]\n\n");
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return { baseUrl: `http://127.0.0.1:${port}/v1`, seen };
}

const descriptor = (baseUrl: string, model: string, priority: number) =>
  ({
    ref: `magpie:${model}`,
    provider: "magpie",
    model,
    version: "v1",
    routingClass: "primary",
    priority,
    disclosure: "external_remote",
    capabilities: ["text"],
    secretRequirement: {
      secretRef: "magpie-gateway",
      secretVersion: "v1",
      purpose: "model-provider-auth",
    },
    name: model,
    api: "openai-completions",
    reasoning: true,
    thinkingLevels: ["low", "high"],
    input: ["text"],
    cost: { input: 0.3, output: 2.4, cacheRead: 0.03, cacheWrite: 0.3 },
    contextWindow: 128_000,
    maxTokens: 8192,
    baseUrl,
  }) as ConfiguredPiModelDescriptor;

const MODELS = [
  "group/himawari-main",
  "opencode-go/deepseek-v4.1-flash",
  "opencode-go/glm-5.3",
  "opencode-go/kimi-k3",
  "claude-2/claude-sonnet-5-5",
];

async function world(refuses: (model: string) => boolean, refusal = SUBSCRIPTION_ENDED) {
  const server = await magpie(refuses, refusal);
  const stateRoot = await mkdtemp(path.join(tmpdir(), "himawari-model-availability-"));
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
  const adapters = createReferenceAdapterSet();
  let availability: ModelAvailability | undefined;
  const composition = createProductionModelComposition({
    egress: testModelEgress(),
    ownerId: "o" as never,
    agentId: "a" as never,
    descriptors: MODELS.map((model, index) => descriptor(server.baseUrl, model, index + 1)),
    handles: adapters.secret,
    secretSource: { kind: "macos-keychain", productionSuitable: true, resolve: async () => KEY },
    payloads: adapters.payload,
    protector: adapters.payloadProtector,
    ids: adapters.ids,
    clock: adapters.clock,
    onModelResponse: (answer) => {
      void availability?.observe(answer);
    },
  });
  availability = new ModelAvailability({
    scope: { ownerId: "o", agentId: "a" },
    store: repository.modelAvailability(),
    catalog: () =>
      MODELS.map((model) => ({
        ref: `magpie:${model}`,
        provider: model.startsWith("group/") ? null : (model.split("/")[0] ?? null),
      })),
    probe: (modelRef) => composition.checkModel(modelRef),
    now: () => NOW,
    redact: (text) => redactMachineSecrets(text),
    onChanged: () => undefined,
    onFailure: (error) => {
      throw error;
    },
  });
  await availability.load();
  return {
    server,
    repository,
    availability,
    close: async () => {
      await composition.close();
      await repository.close();
    },
  };
}

describe("[ADR-0363] the record of models a provider refuses", () => {
  it("checks the rest of a refusing provider once with the smallest request, leaves other providers alone, masks keys and recovers on success", async () => {
    let ended = true;
    const w = await world((model) => ended && model.startsWith("opencode-go/"));
    try {
      await w.availability.observe({
        modelRef: "magpie:opencode-go/deepseek-v4.1-flash",
        status: 403,
        provider: "opencode-go",
        refusal: { reason: "refused", words: `${ENDED} key ${LEAKED}` },
      });
      await w.availability.idle();
      expect(w.server.seen.map(({ model }) => model).sort()).toEqual([
        "opencode-go/glm-5.3",
        "opencode-go/kimi-k3",
      ]);
      const asked = w.server.seen[0];
      expect(asked?.authorization).toBe(`Bearer ${KEY}`);
      expect(asked?.body["max_tokens"]).toBe(1);
      expect(asked?.body["reasoning_effort"]).toBe("none");
      expect(JSON.stringify(asked?.body["messages"])).toContain("ping");
      const recorded = await w.repository.modelAvailability().list({ ownerId: "o", agentId: "a" });
      expect(recorded.map(({ modelRef }) => modelRef)).toEqual([
        "magpie:opencode-go/deepseek-v4.1-flash",
        "magpie:opencode-go/glm-5.3",
        "magpie:opencode-go/kimi-k3",
      ]);
      expect(recorded.map(({ provider }) => provider)).toEqual([
        "opencode-go",
        "opencode-go",
        "opencode-go",
      ]);
      expect(recorded.every(({ detail }) => detail.includes("has ended"))).toBe(true);
      expect(JSON.stringify(recorded)).not.toContain(LEAKED);

      w.server.seen.length = 0;
      await w.availability.observe({
        modelRef: "magpie:opencode-go/deepseek-v4.1-flash",
        status: 403,
        provider: "opencode-go",
        refusal: { reason: "refused", words: ENDED },
      });
      await w.availability.idle();
      expect(w.server.seen).toEqual([]);

      ended = false;
      await w.availability.recheck();
      await w.availability.idle();
      expect(w.server.seen.map(({ model }) => model).sort()).toEqual([
        "opencode-go/deepseek-v4.1-flash",
        "opencode-go/glm-5.3",
        "opencode-go/kimi-k3",
      ]);
      expect(w.availability.list()).toEqual([]);
      expect(await w.repository.modelAvailability().list({ ownerId: "o", agentId: "a" })).toEqual(
        [],
      );
    } finally {
      await w.close();
    }
  });

  it("REVERSE: a model that is gone (404) is recorded alone and the rest of its provider is not checked", async () => {
    const w = await world(() => false);
    try {
      await w.availability.observe({
        modelRef: "magpie:opencode-go/glm-5.3",
        status: 404,
        provider: null,
        refusal: { reason: "gone", words: "model not found" },
      });
      await w.availability.idle();
      expect(w.server.seen).toEqual([]);
      expect(w.availability.unavailable("magpie:opencode-go/glm-5.3")).toMatchObject({
        provider: "opencode-go",
        reason: "gone",
        httpStatus: 404,
      });
    } finally {
      await w.close();
    }
  });

  it("records an account out of credit that answers 400 and checks the rest of that provider", async () => {
    const words =
      "Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing to upgrade or purchase credits.";
    const w = await world((model) => model.startsWith("claude-2/"), {
      status: 400,
      error: { type: "invalid_request_error", message: words },
    });
    try {
      await w.availability.recheck(["magpie:claude-2/claude-sonnet-5-5"]);
      await w.availability.idle();
      expect(w.availability.list()).toEqual([
        {
          modelRef: "magpie:claude-2/claude-sonnet-5-5",
          provider: "claude-2",
          reason: "quota_exceeded",
          httpStatus: 400,
          detail: words,
          foundAt: NOW,
          checkedAt: NOW,
        },
      ]);

      await w.availability.observe({
        modelRef: "magpie:opencode-go/glm-5.3",
        status: 400,
        provider: "opencode-go",
        refusal: { reason: "quota_exceeded", words },
      });
      await w.availability.idle();
      expect(w.server.seen.map(({ model }) => model).sort()).toEqual([
        "claude-2/claude-sonnet-5-5",
        "opencode-go/deepseek-v4.1-flash",
        "opencode-go/kimi-k3",
      ]);
    } finally {
      await w.close();
    }
  });

  it("cuts long words at a space so a web address is never cut into another one", async () => {
    const w = await world(() => false);
    const filler = "word ".repeat(74);
    try {
      await w.availability.observe({
        modelRef: "magpie:opencode-go/glm-5.3",
        status: 403,
        provider: "opencode-go",
        refusal: {
          reason: "refused",
          words: `${filler}https://provider.test/a-billing-page-longer-than-what-is-left`,
        },
      });
      await w.availability.idle();
      const detail = w.availability.unavailable("magpie:opencode-go/glm-5.3")?.detail ?? "";
      expect(detail).toBe(`${filler.trimEnd()}…`);
    } finally {
      await w.close();
    }
  });

  it("REVERSE: a 400 about the request itself is not recorded and nothing is checked", async () => {
    const w = await world((model) => model.startsWith("claude-2/"), {
      status: 400,
      error: {
        type: "invalid_request_error",
        message: "messages.1.content.0.type: Input should be 'thinking'",
      },
    });
    try {
      await w.availability.recheck(["magpie:claude-2/claude-sonnet-5-5"]);
      await w.availability.idle();
      expect(w.server.seen).toHaveLength(1);
      expect(w.availability.list()).toEqual([]);
    } finally {
      await w.close();
    }
  });
});
