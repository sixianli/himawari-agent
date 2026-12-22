import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  claimFromRunExecutionLease,
  fixedTimeZone,
  ModelInvocationAdmissionService,
  type RuntimeEvent,
  type RuntimeRequest,
} from "@himawari-agent/application";
import {
  createAgentId,
  createAuthorityLeaseId,
  createDeploymentId,
  createOwnerId,
  createRunExecutionLeaseId,
  createRunId,
  createSessionId,
  type ProductAuthorityFence,
} from "@himawari-agent/domain";
import {
  applyMigrations,
  loadBundledMigrations,
  openQualifiedDatabase,
  SqliteProductStateRepository,
} from "@himawari-agent/persistence-sqlite";
import { RuntimeHealthModel } from "@himawari-agent/platform-node";
import { ConfiguredPiModelBindingPort, PiAgentRuntimeAdapter } from "@himawari-agent/runtime-pi";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ModelAvailability } from "../../apps/agent-service/src/model-availability.ts";
import {
  MODEL_ROUTE_ALERT_AFTER_MS,
  type ModelRouteAnnouncement,
  ModelRouteMonitor,
} from "../../apps/agent-service/src/model-route-monitor.ts";
import { testModelEgress } from "../../packages/runtime-pi/test/helpers/model-egress.ts";

const OWNER_ID = createOwnerId("owner-model-route");
const AGENT_ID = createAgentId("agent-model-route");
const DEPLOYMENT_ID = createDeploymentId("deployment-model-route");
const AUTHORITY_LEASE_ID = createAuthorityLeaseId("lease-model-route");
const EXECUTION_LEASE_ID = createRunExecutionLeaseId("execution-model-route");
const RUN_ID = createRunId("run-model-route");
const NOW = "2026-12-12T00:00:00.000Z";
const FAR_FUTURE = "2999-12-31T23:59:59.999Z";
const AUTHORITY: ProductAuthorityFence = {
  deploymentId: DEPLOYMENT_ID,
  authorityEpoch: 1,
  fencingToken: 1,
};
const AUTHORITY_LEASE = { leaseId: AUTHORITY_LEASE_ID, fencingToken: 1 };
const directories: string[] = [];
const servers: Server[] = [];
let clock = NOW;

afterEach(async () => {
  clock = NOW;
  await Promise.all(
    servers
      .splice(0)
      .map((server) => new Promise<void>((resolve) => server.close(() => resolve()))),
  );
  await Promise.all(
    directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

const later = (milliseconds: number) => new Date(Date.parse(clock) + milliseconds).toISOString();

async function gateway() {
  const state = { refuseWith: 0, words: "subscription ended", requests: 0 };
  const server = createServer(async (incoming, response) => {
    for await (const _chunk of incoming);
    state.requests += 1;
    if (state.refuseWith !== 0) {
      response.writeHead(state.refuseWith, { "content-type": "application/json" });
      response.end(
        JSON.stringify({ error: { type: "invalid_request_error", message: state.words } }),
      );
      return;
    }
    response.writeHead(200, { "content-type": "text/event-stream" });
    const frame = (delta: Record<string, unknown>, finish?: string) =>
      `data: ${JSON.stringify({
        id: `chatcmpl-${state.requests}`,
        model: "group/main",
        choices: [{ index: 0, delta, ...(finish ? { finish_reason: finish } : {}) }],
        ...(finish ? { usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } } : {}),
      })}\n\n`;
    response.write(frame({ role: "assistant", content: "在的。" }));
    response.write(frame({}, "stop"));
    response.end("data: [DONE]\n\n");
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return { baseUrl: `http://127.0.0.1:${port}/v1`, state };
}

async function productState() {
  const directory = await mkdtemp(path.join(tmpdir(), "himawari-model-route-"));
  directories.push(directory);
  const databasePath = path.join(directory, "product.sqlite");
  const database = openQualifiedDatabase(databasePath);
  applyMigrations(database, await loadBundledMigrations());
  database.prepare("INSERT INTO owners (id, revision) VALUES (?, 0)").run(OWNER_ID);
  database
    .prepare("INSERT INTO agents (id, owner_id, revision) VALUES (?, ?, 0)")
    .run(AGENT_ID, OWNER_ID);
  database
    .prepare(
      `INSERT INTO deployments (
        id, owner_id, agent_id, revision, status, authority_epoch, fencing_token
      ) VALUES (?, ?, ?, 0, 'active', 1, 1)`,
    )
    .run(DEPLOYMENT_ID, OWNER_ID, AGENT_ID);
  database
    .prepare(
      `INSERT INTO authority_leases (
        id, owner_id, agent_id, deployment_id, holder_id, authority_epoch,
        fencing_token, acquired_at, expires_at, released_at
      ) VALUES (?, ?, ?, ?, 'holder-refused-call', 1, 1, ?, ?, NULL)`,
    )
    .run(AUTHORITY_LEASE_ID, OWNER_ID, AGENT_ID, DEPLOYMENT_ID, NOW, FAR_FUTURE);
  database
    .prepare(
      `INSERT INTO payloads (
        ref, owner_id, agent_id, classification, storage_kind, ciphertext,
        content_digest, lifecycle_state, created_at, content_type
      ) VALUES ('payload-refused-call', ?, ?, 'private', 'sqlite_blob', X'00',
        'sha256:refused-call', 'active', ?, 'application/octet-stream')`,
    )
    .run(OWNER_ID, AGENT_ID, NOW);
  database
    .prepare(
      `INSERT INTO triggers (
        id, owner_id, agent_id, thread_id, idempotency_key, source_type,
        source_id, payload_ref, source_proof_ref, occurred_at
      ) VALUES ('trigger-refused-call', ?, ?, NULL, 'trigger-refused-call',
        'schedule', 'refused-call', 'payload-refused-call', 'proof-refused-call', ?)`,
    )
    .run(OWNER_ID, AGENT_ID, NOW);
  database
    .prepare(
      `INSERT INTO runs (
        id, owner_id, agent_id, thread_id, session_id, trigger_id, revision,
        status, created_at, updated_at
      ) VALUES (?, ?, ?, NULL, 'session-refused-call', 'trigger-refused-call',
        1, 'accepted', ?, ?)`,
    )
    .run(RUN_ID, OWNER_ID, AGENT_ID, NOW, NOW);
  database.close();
  const repository = await SqliteProductStateRepository.open({
    stateRoot: directory,
    databasePath,
    minimumFreeBytes: 0,
    now: () => clock,
  });
  return { repository, databasePath };
}

async function startHimawari(beforeRefusalIsRecorded?: Promise<void>) {
  const server = await gateway();
  const { repository, databasePath } = await productState();
  const dispatch = repository.runDispatch(OWNER_ID, AGENT_ID, AUTHORITY, AUTHORITY_LEASE, "route");
  const claimed = await dispatch.claim({
    runId: RUN_ID,
    expectedRunRevision: 1,
    expectedLeaseRevision: 0,
    executionLeaseId: EXECUTION_LEASE_ID,
    claimedAt: NOW,
    expiresAt: FAR_FUTURE,
  });
  const executionLease = Object.freeze(claimFromRunExecutionLease(claimed));
  const models = new ConfiguredPiModelBindingPort({
    descriptors: [
      {
        ref: "loopback-chat",
        routingClass: "primary",
        priority: 1,
        provider: "magpie",
        model: "group/main",
        version: "v1",
        name: "loopback",
        api: "openai-completions",
        baseUrl: server.baseUrl,
        reasoning: false,
        input: ["text"],
        cost: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 },
        contextWindow: 100_000,
        maxTokens: 4096,
        capabilities: ["text"],
        disclosure: "external_remote",
        secretRequirement: {
          secretRef: "k",
          secretVersion: "v1",
          purpose: "model-provider-auth",
        },
      },
    ],
    secretSource: { productionSuitable: true, resolve: async () => "loopback-fixture-key" },
  });
  const binding = await models.resolve("loopback-chat");
  const { descriptor, admissionCost } = binding;
  if (!descriptor || !admissionCost) throw new Error("binding lacks admission");
  const health = new RuntimeHealthModel({ publicMode: false, now: () => clock });
  const announcements: ModelRouteAnnouncement[] = [];
  const failures: unknown[] = [];
  const monitors: ModelRouteMonitor[] = [];
  const startMonitor = () => {
    const monitor = new ModelRouteMonitor({
      scope: { ownerId: OWNER_ID, agentId: AGENT_ID },
      store: repository.modelRouteAlerts(),
      observe: (dependency) => health.observe(dependency),
      announce: async (announcement) => {
        announcements.push(announcement);
      },
      now: () => clock,
      onFailure: (error) => failures.push(error),
      setTimer: () => ({}),
      clearTimer: () => undefined,
    });
    monitors.push(monitor);
    return monitor;
  };
  let monitor = startMonitor();
  const refusalRecords = repository.modelAvailability();
  const availability = new ModelAvailability({
    scope: { ownerId: OWNER_ID, agentId: AGENT_ID },
    store: {
      list: (scope) => refusalRecords.list(scope),
      clear: (scope) => refusalRecords.clear(scope),
      record: async (refusal) => {
        await beforeRefusalIsRecorded;
        return refusalRecords.record(refusal);
      },
    },
    catalog: () => [{ ref: "loopback-chat", provider: "claude-2" }],
    probe: async () => undefined,
    now: () => clock,
    redact: (words) => words,
    onChanged: () => void monitor.refresh(),
    onFailure: (error) => failures.push(error),
  });
  let turn = 0;
  const adapter = new PiAgentRuntimeAdapter({
    egress: testModelEgress(),
    projection: {
      resolveProjection: async () => ({
        systemInstruction: "你是 Himawari。",
        history: [],
        prompt: { id: "prompt", content: "在吗？", occurredAt: clock },
        contextBlocks: [],
      }),
      captureFinalAnswer: async () => "final-answer",
      proposeCompaction: async () => "compaction",
    },
    tools: {
      listAuthorized: async () => [],
      preflight: async () => {
        throw new Error("No tools expected");
      },
      execute: async () => {
        throw new Error("No tools expected");
      },
    },
    models,
    cwd: process.cwd(),
    timeZone: fixedTimeZone("Asia/Tokyo"),
    now: () => clock,
    admission: async () =>
      new ModelInvocationAdmissionService({
        ownerId: OWNER_ID,
        agentId: AGENT_ID,
        runId: RUN_ID,
        executionLease,
        dispatch,
        invocations: monitor.watch(
          repository.modelInvocationIdentityPort(OWNER_ID, AGENT_ID, AUTHORITY, AUTHORITY_LEASE),
        ),
        clock: { now: () => clock },
        registry: [{ ...descriptor, ...admissionCost }],
      }),
    logicalSlot: (_request, ordinal) => `turn-${turn}:${ordinal}`,
    onModelResponse: (_request, response) => {
      void availability.observe(response);
    },
  });
  const request = {
    ownerId: OWNER_ID,
    agentId: AGENT_ID,
    runId: RUN_ID,
    sessionId: createSessionId("session-model-route"),
    threadId: null,
    modelRef: "loopback-chat",
    systemInstructionRef: "system",
    contextEnvelopeRef: "context",
    capabilityHandleRefs: [],
    workerResultRefs: [],
    budget: { maxTurns: 2 },
    correlationId: "model-route",
    dataClassification: "private",
    executionLease,
  } as unknown as RuntimeRequest;
  const chat = async () => {
    turn += 1;
    const events: RuntimeEvent[] = [];
    for await (const event of adapter.run(request)) events.push(event);
    if (beforeRefusalIsRecorded === undefined) await availability.idle();
    await monitor.refresh();
    return events.find(
      (event) => event.type === "runtime.completed" || event.type === "runtime.failed",
    )?.type;
  };
  const modelStatus = () => {
    const dependency = health
      .authenticatedSnapshot(true)
      .dependencies.find(({ name }) => name === "model-provider");
    return {
      status: dependency?.status,
      reasonCode: dependency?.reasonCode,
      since: dependency?.since ?? null,
      alertedAt: dependency?.alertedAt ?? null,
    };
  };
  const alertRow = () => {
    const database = openQualifiedDatabase(databasePath);
    try {
      return database
        .prepare("SELECT state, since, http_status AS httpStatus FROM model_route_alerts")
        .all();
    } finally {
      database.close();
    }
  };
  return {
    gateway: server.state,
    chat,
    modelStatus,
    announcements,
    failures,
    alertRow,
    restart: async () => {
      monitor.close();
      monitor = startMonitor();
      await monitor.refresh();
    },
    tick: () => monitor.refresh(),
    close: async () => {
      for (const each of monitors) each.close();
      await repository.close();
    },
  };
}

describe("model status follows real model calls and pushes once on outage and recovery", () => {
  it("turns red with the gateway's status on a refused call, pushes after it lasts, and pushes recovery once", async () => {
    const himawari = await startHimawari();
    try {
      expect(await himawari.chat()).toBe("runtime.completed");
      expect(himawari.modelStatus()).toEqual({
        status: "healthy",
        reasonCode: null,
        since: null,
        alertedAt: null,
      });

      himawari.gateway.refuseWith = 403;
      clock = later(60_000);
      const outageStartedAt = clock;
      expect(await himawari.chat()).toBe("runtime.failed");
      expect(himawari.modelStatus()).toEqual({
        status: "unavailable",
        reasonCode: "MODEL_SERVICE_REFUSED_403",
        since: outageStartedAt,
        alertedAt: null,
      });
      expect(himawari.announcements).toEqual([]);

      clock = later(MODEL_ROUTE_ALERT_AFTER_MS);
      const alertedAt = clock;
      await himawari.tick();
      expect(himawari.announcements).toEqual([
        { state: "down", since: outageStartedAt, httpStatus: 403, quotaExceeded: false },
      ]);
      expect(himawari.modelStatus()).toEqual({
        status: "unavailable",
        reasonCode: "MODEL_SERVICE_REFUSED_403",
        since: outageStartedAt,
        alertedAt,
      });

      clock = later(3_600_000);
      expect(await himawari.chat()).toBe("runtime.failed");
      await himawari.restart();
      expect(himawari.modelStatus()).toEqual({
        status: "unavailable",
        reasonCode: "MODEL_SERVICE_REFUSED_403",
        since: outageStartedAt,
        alertedAt,
      });
      expect(himawari.announcements).toHaveLength(1);

      himawari.gateway.refuseWith = 0;
      clock = later(60_000);
      const recoveredAt = clock;
      expect(await himawari.chat()).toBe("runtime.completed");
      expect(himawari.modelStatus()).toEqual({
        status: "healthy",
        reasonCode: null,
        since: null,
        alertedAt: null,
      });
      expect(himawari.announcements.slice(1)).toEqual([
        { state: "up", since: outageStartedAt, recoveredAt },
      ]);

      await himawari.restart();
      expect(await himawari.chat()).toBe("runtime.completed");
      expect(himawari.announcements).toHaveLength(2);
      expect(himawari.alertRow()).toEqual([
        { state: "up", since: outageStartedAt, httpStatus: 403 },
      ]);
      expect(himawari.failures).toEqual([]);
    } finally {
      await himawari.close();
    }
  });

  it("[ADR-0363-D7] says in the status and the push that the quota is used up when the provider answers 400 for it", async () => {
    const himawari = await startHimawari();
    try {
      himawari.gateway.refuseWith = 400;
      himawari.gateway.words =
        "Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing to upgrade or purchase credits.";
      const since = clock;
      expect(await himawari.chat()).toBe("runtime.failed");
      expect(himawari.modelStatus()).toMatchObject({ reasonCode: "MODEL_SERVICE_QUOTA_EXCEEDED" });
      clock = later(MODEL_ROUTE_ALERT_AFTER_MS);
      await himawari.tick();
      expect(himawari.announcements).toEqual([
        { state: "down", since, httpStatus: 400, quotaExceeded: true },
      ]);

      himawari.gateway.words = "messages.1.content.0.type: Input should be 'thinking'";
      himawari.gateway.refuseWith = 0;
      expect(await himawari.chat()).toBe("runtime.completed");
      himawari.gateway.refuseWith = 400;
      clock = later(60_000);
      expect(await himawari.chat()).toBe("runtime.failed");
      expect(himawari.modelStatus()).toMatchObject({ reasonCode: "MODEL_SERVICE_REFUSED_400" });
      expect(himawari.failures).toEqual([]);
    } finally {
      await himawari.close();
    }
  });

  it("[ADR-0363-D7] corrects the status by itself when the reason for the refusal is written down after the status was read", async () => {
    let writeReasonDown = () => {};
    const himawari = await startHimawari(
      new Promise<void>((resolve) => {
        writeReasonDown = resolve;
      }),
    );
    try {
      himawari.gateway.refuseWith = 400;
      himawari.gateway.words =
        "Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing to upgrade or purchase credits.";
      expect(await himawari.chat()).toBe("runtime.failed");
      expect(himawari.modelStatus()).toMatchObject({ reasonCode: "MODEL_SERVICE_REFUSED_400" });
      writeReasonDown();
      await vi.waitFor(() =>
        expect(himawari.modelStatus()).toMatchObject({
          reasonCode: "MODEL_SERVICE_QUOTA_EXCEEDED",
        }),
      );
      expect(himawari.failures).toEqual([]);
    } finally {
      await himawari.close();
    }
  });

  it("shows a brief rate limit in the status but pushes nothing when the next call gets through", async () => {
    const himawari = await startHimawari();
    try {
      himawari.gateway.refuseWith = 429;
      const refusedAt = clock;
      expect(await himawari.chat()).toBe("runtime.failed");
      expect(himawari.modelStatus()).toEqual({
        status: "unavailable",
        reasonCode: "MODEL_SERVICE_REFUSED_429",
        since: refusedAt,
        alertedAt: null,
      });

      himawari.gateway.refuseWith = 0;
      clock = later(MODEL_ROUTE_ALERT_AFTER_MS - 60_000);
      expect(await himawari.chat()).toBe("runtime.completed");
      clock = later(MODEL_ROUTE_ALERT_AFTER_MS);
      await himawari.tick();

      expect(himawari.modelStatus()).toEqual({
        status: "healthy",
        reasonCode: null,
        since: null,
        alertedAt: null,
      });
      expect(himawari.announcements).toEqual([]);
      expect(himawari.alertRow()).toEqual([]);
      expect(himawari.failures).toEqual([]);
    } finally {
      await himawari.close();
    }
  });
});
