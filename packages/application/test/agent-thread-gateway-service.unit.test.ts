import {
  type ThreadExecutionChangedEvent,
  type ThreadExecutionEventsSubscription,
  type ThreadGatewayCommand,
  type ThreadGatewayEvent,
  type ThreadGatewayQuery,
  type ThreadGatewayRequestResult,
  type ThreadGatewaySubscription,
  threadGatewayMessageSchema,
} from "@himawari-agent/gateway-contracts";
import { describe, expect, it, vi } from "vitest";
import {
  AgentThreadGatewayService,
  PORT_ERROR_CODES,
  type GatewayAuthenticationContext,
  type ThreadGatewayAccessPolicyPort,
  type ThreadGatewayControlPlanePort,
  type ThreadGatewayReadModelPort,
} from "../src/index.js";
import { ManualStoredChanges } from "./manual-stored-changes.js";

const authentication: GatewayAuthenticationContext = {
  subjectId: "owner-01",
  ownerId: "owner-01",
  deviceId: "device-01",
  authenticatedAt: "2026-08-28T00:00:00.000Z",
  authenticationRef: "session-01",
};

const base = {
  schemaVersion: "gateway.thread.v3" as const,
  messageId: "message-thread-01",
  correlationId: "correlation-01",
  causationId: null,
  scope: { ownerId: "owner-01", agentId: "agent-01" },
  authority: { deploymentId: "deployment-01", authorityEpoch: 1, fencingToken: 1 },
  actor: { actorType: "owner" as const, actorId: "owner-01" },
};

function command(): ThreadGatewayCommand {
  const parsed = threadGatewayMessageSchema.parse({
    ...base,
    kind: "command",
    type: "thread.set_answer_locale",
    idempotencyKey: "idempotency-01",
    payload: {
      threadId: "thread-01",
      expectedRevision: 1,
      answerLocale: "ja",
      resultRef: "payload:result-01",
    },
  });
  if (parsed.kind !== "command") throw new Error("expected command");
  return parsed;
}

function query(): ThreadGatewayQuery {
  const parsed = threadGatewayMessageSchema.parse({
    ...base,
    kind: "query",
    type: "thread.list",
    payload: { statuses: ["active"], pinnedOnly: false, afterCursor: null, limit: 10 },
  });
  if (parsed.kind !== "query") throw new Error("expected query");
  return parsed;
}

function subscription(): ThreadGatewaySubscription {
  const parsed = threadGatewayMessageSchema.parse({
    ...base,
    kind: "subscription",
    type: "thread.events",
    payload: { afterCursor: null },
  });
  if (parsed.type !== "thread.events") throw new Error("expected subscription");
  return parsed;
}

function event(cursor: string, revision: number): ThreadGatewayEvent {
  const parsed = threadGatewayMessageSchema.parse({
    ...base,
    kind: "event",
    type: "thread.event",
    messageId: `event:${cursor}`,
    actor: { actorType: "system", actorId: "thread-gateway" },
    payload: {
      eventId: `event:${cursor}`,
      threadId: "thread-01",
      revision,
      cursor,
      causationCommandId: "thread-command:01",
      eventType: "thread.set_answer_locale",
      payloadRef: "payload:result-01",
      occurredAt: "2026-08-28T00:00:00.000Z",
    },
  });
  if (parsed.type !== "thread.event") throw new Error("expected event");
  return parsed;
}

function result(request: ThreadGatewayCommand | ThreadGatewayQuery): ThreadGatewayRequestResult {
  const parsed = threadGatewayMessageSchema.parse({
    schemaVersion: request.schemaVersion,
    messageId: request.messageId,
    correlationId: request.correlationId,
    causationId: request.messageId,
    scope: request.scope,
    authority: request.authority,
    kind: "result",
    type: "thread.command_result",
    actor: { actorType: "system", actorId: "thread-gateway" },
    payload: {
      commandType: "thread.set_answer_locale",
      commandId: "thread-command:01",
      threadId: "thread-01",
      threadRevision: 2,
      resultRef: "payload:result-01",
      replayed: false,
      committedAt: "2026-08-28T00:00:00.000Z",
    },
  });
  if (parsed.kind !== "result") throw new Error("expected result");
  return parsed;
}

function fixture(events: readonly ThreadGatewayEvent[] = [event("thread-cursor:1", 1)]) {
  const executions: ThreadGatewayCommand[] = [];
  const authorized: string[] = [];
  const access: ThreadGatewayAccessPolicyPort = {
    async authorize({ message }) {
      authorized.push(message.type);
      return { allowed: true, reasonCode: "OWNER_DEVICE_AUTHORIZED" };
    },
  };
  const controlPlane: ThreadGatewayControlPlanePort = {
    async execute({ command: message }) {
      executions.push(message);
      return result(message);
    },
  };
  const reads: ThreadGatewayReadModelPort = {
    async query({ query: message }) {
      const parsed = threadGatewayMessageSchema.parse({
        ...message,
        kind: "snapshot",
        type: "thread.collection_snapshot",
        actor: { actorType: "system", actorId: "thread-gateway" },
        payload: {
          threads: [],
          nextCursor: null,
          snapshotRef: "snapshot:01",
          generatedAt: "2026-08-28T00:00:00.000Z",
        },
      });
      if (parsed.kind !== "snapshot") throw new Error("expected snapshot");
      return parsed;
    },
    async *subscribe() {
      for (const item of events) yield item;
    },
  };
  const changes = new ManualStoredChanges();
  return {
    access,
    reads,
    authorized,
    executions,
    revoke() {
      access.authorize = async () => ({ allowed: false, reasonCode: "REVOKED" });
      changes.note();
    },
    gateway: new AgentThreadGatewayService({ access, controlPlane, reads, changes }),
  };
}

describe("AgentThreadGatewayService", () => {
  it("rejects the next event after authorization is revoked", async () => {
    const { gateway, revoke } = fixture([event("thread-cursor:1", 1), event("thread-cursor:2", 2)]);
    const stream = gateway.subscribe(authentication, subscription())[Symbol.asyncIterator]();
    expect((await stream.next()).done).toBe(false);
    revoke();
    await expect(stream.next()).rejects.toMatchObject({ code: PORT_ERROR_CODES.NOT_AUTHORITATIVE });
  });

  it("revokes an idle subscription and signals its source to stop", async () => {
    vi.useFakeTimers();
    try {
      const { gateway, revoke, reads } = fixture();
      let sourceSignal: AbortSignal | undefined;
      reads.subscribe = async function* ({ signal }) {
        sourceSignal = signal;
        await new Promise<void>((resolve) =>
          signal?.addEventListener("abort", () => resolve(), { once: true }),
        );
      };
      const stream = gateway.subscribe(authentication, subscription())[Symbol.asyncIterator]();
      const pending = stream.next();
      const assertion = expect(pending).rejects.toMatchObject({
        code: PORT_ERROR_CODES.NOT_AUTHORITATIVE,
      });
      await vi.advanceTimersByTimeAsync(0);
      revoke();
      await vi.advanceTimersByTimeAsync(1000);
      await assertion;
      expect(sourceSignal?.aborted).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not ask again whether an idle subscription is allowed while nothing was stored", async () => {
    vi.useFakeTimers();
    try {
      const { gateway, authorized, reads } = fixture();
      reads.subscribe = async function* ({ signal }) {
        await new Promise<void>((resolve) =>
          signal?.addEventListener("abort", () => resolve(), { once: true }),
        );
      };
      const leaving = new AbortController();
      const pending = gateway
        .subscribe(authentication, subscription(), leaving.signal)
        [Symbol.asyncIterator]()
        .next();
      await vi.advanceTimersByTimeAsync(10_000);
      expect(authorized).toHaveLength(1);
      leaving.abort();
      await vi.advanceTimersByTimeAsync(1000);
      expect((await pending).done).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("authorizes and routes commands, queries, and subscriptions", async () => {
    const { authorized, executions, gateway } = fixture();
    expect(await gateway.request(authentication, command())).toMatchObject({
      type: "thread.command_result",
    });
    expect(await gateway.request(authentication, query())).toMatchObject({
      type: "thread.collection_snapshot",
    });
    const streamed = [];
    for await (const item of gateway.subscribe(authentication, subscription())) streamed.push(item);
    expect(streamed).toHaveLength(1);
    expect(executions).toHaveLength(1);
    expect(authorized).toEqual(["thread.set_answer_locale", "thread.list", "thread.events"]);
  });

  it("rejects cross-owner scope before dispatch", async () => {
    const { executions, gateway } = fixture();
    await expect(
      gateway.request({ ...authentication, ownerId: "owner-02" }, command()),
    ).rejects.toMatchObject({ code: PORT_ERROR_CODES.NOT_AUTHORITATIVE });
    expect(executions).toEqual([]);
  });

  it("rejects repeated cursors and backwards Thread revisions", async () => {
    const duplicate = fixture([event("thread-cursor:1", 1), event("thread-cursor:1", 2)]).gateway;
    await expect(
      (async () => {
        for await (const _item of duplicate.subscribe(authentication, subscription())) {
        }
      })(),
    ).rejects.toMatchObject({ code: PORT_ERROR_CODES.INVALID_OPERATION });
    const backwards = fixture([event("thread-cursor:1", 2), event("thread-cursor:2", 1)]).gateway;
    await expect(
      (async () => {
        for await (const _item of backwards.subscribe(authentication, subscription())) {
        }
      })(),
    ).rejects.toMatchObject({ code: PORT_ERROR_CODES.INVALID_OPERATION });
  });
});

describe("AgentThreadGatewayService execution watch", () => {
  function executionSubscription(): ThreadExecutionEventsSubscription {
    const parsed = threadGatewayMessageSchema.parse({
      ...base,
      kind: "subscription",
      type: "thread.execution_events",
      payload: { threadId: "thread-01" },
    });
    if (parsed.type !== "thread.execution_events") throw new Error("expected subscription");
    return parsed;
  }
  function changed(threadId: string, ownerId = "owner-01"): ThreadExecutionChangedEvent {
    const parsed = threadGatewayMessageSchema.parse({
      ...base,
      scope: { ...base.scope, ownerId },
      kind: "event",
      type: "thread.execution_changed",
      actor: { actorType: "system", actorId: "thread-gateway" },
      payload: {
        threadId,
        runId: "run-01",
        runRevision: 1,
        traceSequence: 3,
        observedAt: "2026-08-28T00:00:00.000Z",
      },
    });
    if (parsed.type !== "thread.execution_changed") throw new Error("expected event");
    return parsed;
  }

  it("authorizes the subscription and passes the watched Thread's changes", async () => {
    const { gateway, reads, authorized } = fixture();
    reads.watchExecution = async function* () {
      yield changed("thread-01");
    };
    const streamed = [];
    for await (const item of gateway.watchExecution(authentication, executionSubscription()))
      if (item.type === "thread.execution_changed") streamed.push(item.payload.traceSequence);
    expect(streamed).toEqual([3]);
    expect(authorized.at(0)).toBe("thread.execution_events");
  });

  it.each([
    ["another Thread", changed("thread-02")],
    ["another Owner", changed("thread-01", "owner-02")],
  ])("rejects a change from %s", async (_label, item) => {
    const { gateway, reads } = fixture();
    reads.watchExecution = async function* () {
      yield item;
    };
    const stream = gateway
      .watchExecution(authentication, executionSubscription())
      [Symbol.asyncIterator]();
    await expect(stream.next()).rejects.toMatchObject({
      code: PORT_ERROR_CODES.NOT_AUTHORITATIVE,
    });
  });

  it("refuses when the read model cannot watch and when access is denied", async () => {
    const { gateway, access, reads } = fixture();
    await expect(
      gateway
        .watchExecution(authentication, executionSubscription())
        [Symbol.asyncIterator]()
        .next(),
    ).rejects.toThrow("THREAD_EXECUTION_EVENTS_NOT_INSTALLED");
    reads.watchExecution = async function* () {
      yield changed("thread-01");
    };
    access.authorize = async () => ({ allowed: false, reasonCode: "REVOKED" });
    await expect(
      gateway
        .watchExecution(authentication, executionSubscription())
        [Symbol.asyncIterator]()
        .next(),
    ).rejects.toMatchObject({ code: PORT_ERROR_CODES.NOT_AUTHORITATIVE });
  });
});
