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
  openQualifiedDatabase,
  SqliteProductStateRepository,
} from "@himawari-agent/persistence-sqlite";
import { openMigratedDatabase } from "@himawari-agent/persistence-sqlite/test-support";
import { ConfiguredPiModelBindingPort, PiAgentRuntimeAdapter } from "@himawari-agent/runtime-pi";
import { afterEach, describe, expect, it } from "vitest";
import {
  type ModelChargeWatch,
  watchModelCharge,
} from "../../apps/agent-service/src/model-charge-watch.ts";
import { testModelEgress } from "../../packages/runtime-pi/test/helpers/model-egress.ts";

const OWNER_ID = createOwnerId("owner-refused-call");
const AGENT_ID = createAgentId("agent-refused-call");
const DEPLOYMENT_ID = createDeploymentId("deployment-refused-call");
const AUTHORITY_LEASE_ID = createAuthorityLeaseId("lease-refused-call");
const EXECUTION_LEASE_ID = createRunExecutionLeaseId("execution-refused-call");
const RUN_ID = createRunId("run-refused-call");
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

afterEach(async () => {
  await Promise.all(
    servers
      .splice(0)
      .map((server) => new Promise<void>((resolve) => server.close(() => resolve()))),
  );
  await Promise.all(
    directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

type FirstReply = "refused" | "rate-limited" | "cut-off-after-output";

async function gateway(first: FirstReply) {
  let requests = 0;
  const bodies: string[] = [];
  const server = createServer(async (incoming, response) => {
    let body = "";
    for await (const chunk of incoming) body += String(chunk);
    bodies.push(body);
    requests += 1;
    if (requests === 1 && first === "refused") {
      response.writeHead(403, { "content-type": "application/json" });
      response.end(JSON.stringify({ error: { message: "subscription ended" } }));
      return;
    }
    if (requests <= 3 && first === "rate-limited") {
      response.writeHead(429, { "content-type": "application/json", "retry-after-ms": "1" });
      response.end(JSON.stringify({ error: { message: "slow down" } }));
      return;
    }
    response.writeHead(200, { "content-type": "text/event-stream" });
    const frame = (delta: Record<string, unknown>, finish?: string) =>
      `data: ${JSON.stringify({
        id: `chatcmpl-${requests}`,
        model: "group/main",
        choices: [{ index: 0, delta, ...(finish ? { finish_reason: finish } : {}) }],
        ...(finish ? { usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } } : {}),
      })}\n\n`;
    response.write(frame({ role: "assistant", content: "好的，已经恢复了。" }));
    if (requests === 1 && first === "cut-off-after-output") {
      response.end(`data: ${JSON.stringify({ error: { message: "upstream died" } })}\n\n`);
      return;
    }
    response.write(frame({}, "stop"));
    response.end("data: [DONE]\n\n");
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return { baseUrl: `http://127.0.0.1:${port}/v1`, requests: () => requests, bodies };
}

async function productState() {
  const directory = await mkdtemp(path.join(tmpdir(), "himawari-refused-call-"));
  directories.push(directory);
  const databasePath = path.join(directory, "product.sqlite");
  const database = await openMigratedDatabase(databasePath);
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
    now: () => NOW,
  });
  return { repository, databasePath };
}

async function turnWithOneRetry(first: FirstReply, knownRetry = false) {
  const server = await gateway(first);
  const { repository, databasePath } = await productState();
  try {
    const dispatch = repository.runDispatch(
      OWNER_ID,
      AGENT_ID,
      AUTHORITY,
      AUTHORITY_LEASE,
      "refused-call",
    );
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
    if (!binding.descriptor || !binding.admissionCost) throw new Error("binding lacks admission");
    const admission = new ModelInvocationAdmissionService({
      ownerId: OWNER_ID,
      agentId: AGENT_ID,
      runId: RUN_ID,
      executionLease,
      dispatch,
      invocations: repository.modelInvocationIdentityPort(
        OWNER_ID,
        AGENT_ID,
        AUTHORITY,
        AUTHORITY_LEASE,
      ),
      clock: { now: () => NOW },
      registry: [{ ...binding.descriptor, ...binding.admissionCost }],
    });
    const watches: ModelChargeWatch<typeof admission>[] = [];
    const adapter = new PiAgentRuntimeAdapter({
      egress: testModelEgress(),
      projection: {
        resolveProjection: async () => ({
          systemInstruction: "你是 Himawari。",
          history: [],
          prompt: { id: "prompt", content: "模型好了吗？", occurredAt: NOW },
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
      now: () => NOW,
      admission: async () => watches.at(-1)?.gate,
      logicalSlot: (_request, ordinal) => `agent-stream:${ordinal}`,
    });
    const request = {
      ownerId: OWNER_ID,
      agentId: AGENT_ID,
      runId: RUN_ID,
      sessionId: createSessionId("session-refused-call"),
      threadId: null,
      modelRef: "loopback-chat",
      systemInstructionRef: "system",
      contextEnvelopeRef: "context",
      capabilityHandleRefs: [],
      workerResultRefs: [],
      budget: { maxTurns: 2 },
      correlationId: "refused-call",
      dataClassification: "private",
      executionLease,
    } as unknown as RuntimeRequest;
    const attempt = async (retry: Partial<RuntimeRequest> = {}) => {
      watches.push(watchModelCharge(admission));
      const events: RuntimeEvent[] = [];
      for await (const event of adapter.run({ ...request, ...retry })) events.push(event);
      return events.find(
        (event) =>
          event.type === "runtime.completed" ||
          event.type === "runtime.failed" ||
          event.type === "runtime.cancelled",
      );
    };
    const failed = await attempt();
    const firstTerminal = failed?.type;
    const modelCallsBefore = failed?.type === "runtime.failed" ? failed.modelCalls : undefined;
    const secondTerminal = (
      await attempt(knownRetry && modelCallsBefore !== undefined ? { modelCallsBefore } : {})
    )?.type;
    const budget = await repository
      .modelBudgetPort(OWNER_ID, AGENT_ID, AUTHORITY, AUTHORITY_LEASE)
      .read({ parent: { kind: "run", runId: RUN_ID }, limit: 10 });
    await repository.close();
    const database = openQualifiedDatabase(databasePath);
    const calls = database
      .prepare(
        `SELECT identity.logical_slot AS slot, identity.sequence, identity.status,
                identity.actual_cost_micros AS cost, rejection.http_status AS refused
           FROM model_invocation_identities identity
           LEFT JOIN model_invocation_rejections rejection
             ON rejection.owner_id = identity.owner_id
            AND rejection.agent_id = identity.agent_id
            AND rejection.invocation_id = identity.invocation_id
          ORDER BY identity.logical_slot, identity.sequence`,
      )
      .all();
    database.close();
    return {
      firstTerminal,
      secondTerminal,
      requests: server.requests(),
      sameBytes: server.bodies.every((body) => body === server.bodies[0]),
      charged: watches.map((watch) => watch.charged()),
      calls,
      accountStatus: budget?.account.status,
    };
  } catch (error) {
    await repository.close().catch(() => undefined);
    throw error;
  }
}

describe("a model call the gateway refused before answering", () => {
  it("is recorded as costing nothing so the run's retry is really sent and answers", async () => {
    const outcome = await turnWithOneRetry("refused");
    expect(outcome.firstTerminal).toBe("runtime.failed");
    expect(outcome.secondTerminal).toBe("runtime.completed");
    expect(outcome.requests).toBe(2);
    expect(outcome.charged).toEqual([false, true]);
    expect(outcome.calls).toEqual([
      { slot: "agent-stream:1", sequence: 1, status: "settled", cost: 0, refused: 403 },
      { slot: "agent-stream:1", sequence: 2, status: "settled", cost: 15, refused: null },
    ]);
    expect(outcome.accountStatus).toBe("active");
  });

  it("records the last refusal when the gateway keeps rate limiting through the client's own retries", async () => {
    const outcome = await turnWithOneRetry("rate-limited");
    expect(outcome.firstTerminal).toBe("runtime.failed");
    expect(outcome.secondTerminal).toBe("runtime.completed");
    expect(outcome.charged).toEqual([false, true]);
    expect(outcome.calls).toEqual([
      { slot: "agent-stream:1", sequence: 1, status: "settled", cost: 0, refused: 429 },
      { slot: "agent-stream:1", sequence: 2, status: "settled", cost: 15, refused: null },
    ]);
  });

  it("[ADR-0405] sends the same bytes once more when the line dropped mid-answer, books the dropped call and leaves the run resumable", async () => {
    const outcome = await turnWithOneRetry("cut-off-after-output", true);
    expect(outcome.firstTerminal).toBe("runtime.failed");
    expect(outcome.secondTerminal).toBe("runtime.completed");
    expect(outcome.requests).toBe(2);
    expect(outcome.sameBytes).toBe(true);
    expect(outcome.calls).toEqual([
      {
        slot: "agent-stream:1",
        sequence: 1,
        status: "settled",
        cost: expect.any(Number),
        refused: null,
      },
      { slot: "agent-stream:2", sequence: 1, status: "settled", cost: 15, refused: null },
    ]);
    expect((outcome.calls[0] as { readonly cost: number }).cost).toBeGreaterThan(0);
    expect(outcome.accountStatus).toBe("active");
  });

  it("still holds back a resend nobody marked as a retry when the provider had started answering, since it may have charged", async () => {
    const outcome = await turnWithOneRetry("cut-off-after-output");
    expect(outcome.firstTerminal).toBe("runtime.failed");
    expect(outcome.secondTerminal).toBe("runtime.failed");
    expect(outcome.requests).toBe(1);
    expect(outcome.charged).toEqual([true, false]);
    expect(outcome.calls).toEqual([
      {
        slot: "agent-stream:1",
        sequence: 1,
        status: "settled",
        cost: expect.any(Number),
        refused: null,
      },
    ]);
  });
});
