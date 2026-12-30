import { get as httpGet, type IncomingMessage } from "node:http";
import { connect as connectSocket, type Socket } from "node:net";
import {
  AgentGatewayService,
  type AgentGatewayV2Port,
  type AgentThreadGatewayPort,
  ApplicationPortError,
  DEVICE_CONFIGURATION_DEFAULTS,
  type GatewayAccessPolicyPort,
  type GatewayAuthenticationContext,
  type GatewayCommandExecution,
  type GatewayControlPlanePort,
  type GatewayReadModelPort,
  type PayloadProtectorPort,
  type PayloadRecord,
  type PayloadStorePort,
  PORT_ERROR_CODES,
  type ThreadArtifact,
  type ThreadArtifactStorePort,
} from "@himawari-agent/application";
import type {
  EventSubscription,
  GatewayCommand,
  GetRunSnapshotQuery,
  GetThreadSnapshotQuery,
  RunSnapshot,
  StreamEvent,
  ThreadSnapshot,
  TraceQuery,
} from "@himawari-agent/gateway-contracts";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BrowserThreadFiles } from "../src/browser-thread-files.js";
import {
  buildHttpGatewayServer,
  HTTP_GATEWAY_ERROR_CODES,
  type HttpGatewayClosedConnections,
  type HttpGatewayFinishedRequest,
  type HttpGatewayServerOptions,
} from "../src/http-gateway-server.js";

const ORIGIN = "https://agent.example.test";
const NOW = "2026-08-27T00:00:00.000Z";
function envelope(kind: "command" | "query" | "subscription", type: string) {
  return {
    schemaVersion: "gateway.v1" as const,
    kind,
    type,
    messageId: `message:${type}`,
    correlationId: "correlation-01",
    causationId: null,
    dataClassification: "private" as const,
    scope: { ownerId: "owner-01", agentId: "agent-01" },
    actor: { actorType: "owner" as const, actorId: "owner-01" },
  };
}

function command(overrides: Partial<GatewayCommand> = {}): GatewayCommand {
  return {
    ...envelope("command", "trigger.admit"),
    kind: "command",
    type: "trigger.admit",
    idempotencyKey: "idempotency-01",
    payload: {
      triggerId: "trigger-01",
      sourceType: "user_message",
      sourceId: "source-01",
      occurredAt: NOW,
      threadId: "thread-01",
      payloadRef: "payload-01",
      sourceProofRef: "proof-01",
    },
    ...overrides,
  } as GatewayCommand;
}

function event(cursor: string, sequence: number): StreamEvent {
  return {
    ...envelope("subscription", "events.subscribe"),
    kind: "event",
    type: "stream.event",
    messageId: `event:${cursor}`,
    causationId: "message:events.subscribe",
    payload: {
      cursor,
      sessionId: "session-01",
      threadId: "thread-01",
      runId: "run-01",
      turnId: null,
      parentEventId: null,
      sequence,
      occurredAt: NOW,
      recordedAt: NOW,
      eventType: "run.changed",
      payloadRef: null,
    },
  };
}

class AccessPolicy implements GatewayAccessPolicyPort {
  readonly observed: string[] = [];

  async authorize(input: { readonly message: { readonly type: string } }) {
    this.observed.push(input.message.type);
    return { allowed: true, reasonCode: "OWNER_DEVICE_AUTHORIZED" };
  }
}

class ControlPlane implements GatewayControlPlanePort {
  readonly executions: GatewayCommandExecution[] = [];
  private readonly accepted = new Map<string, string>();

  async execute(input: GatewayCommandExecution) {
    this.executions.push(input);
    const existing = this.accepted.get(input.command.idempotencyKey);
    if (existing) return { resultRef: existing, replayed: true };
    const resultRef = "run:run-01";
    this.accepted.set(input.command.idempotencyKey, resultRef);
    return { resultRef, replayed: false };
  }
}

class ReadModel implements GatewayReadModelPort {
  staleCursor = false;
  delayMilliseconds = 0;
  events: readonly StreamEvent[] = [event("cursor-02", 2)];

  async getThreadSnapshot(query: GetThreadSnapshotQuery): Promise<ThreadSnapshot> {
    return {
      ...query,
      kind: "snapshot",
      type: "thread.snapshot",
      messageId: "snapshot:thread-01",
      causationId: query.messageId,
      payload: {
        threadId: query.payload.threadId,
        status: "open",
        revision: 3,
        sessionIds: ["session-01"],
        runIds: ["run-01"],
      },
    };
  }

  async getRunSnapshot(query: GetRunSnapshotQuery): Promise<RunSnapshot> {
    return {
      ...query,
      kind: "snapshot",
      type: "run.snapshot",
      messageId: "snapshot:run-01",
      causationId: query.messageId,
      payload: {
        runId: query.payload.runId,
        threadId: "thread-01",
        sessionId: "session-01",
        triggerId: "trigger-01",
        status: "completed",
        revision: 4,
        latestSequence: 2,
        activeApprovalRequestId: null,
      },
    };
  }

  async queryTrace(_query: TraceQuery): Promise<readonly StreamEvent[]> {
    return this.events;
  }

  async *subscribe(_subscription: EventSubscription): AsyncIterable<StreamEvent> {
    if (this.staleCursor) {
      throw new ApplicationPortError(PORT_ERROR_CODES.NOT_FOUND, "cursor outside retention");
    }
    if (this.delayMilliseconds > 0) {
      await new Promise((resolve) => setTimeout(resolve, this.delayMilliseconds));
    }
    for (const item of this.events) yield item;
  }
}

function requestHeaders(idempotencyKey = "idempotency-01") {
  return {
    host: "agent.example.test",
    origin: ORIGIN,
    "sec-fetch-site": "same-origin",
    "content-type": "application/json; charset=utf-8",
    "idempotency-key": idempotencyKey,
  };
}

function createFixture(
  gatewayV2?: AgentGatewayV2Port,
  threadGateway?: AgentThreadGatewayPort,
  extensions: Pick<
    HttpGatewayServerOptions,
    | "browserConfiguration"
    | "payloadAdmission"
    | "payloadRead"
    | "heartbeatMilliseconds"
    | "files"
    | "onRequestFinished"
    | "onClosed"
  > = {},
) {
  const access = new AccessPolicy();
  const controlPlane = new ControlPlane();
  const reads = new ReadModel();
  const gateway = new AgentGatewayService({ access, controlPlane, reads });
  const app = buildHttpGatewayServer({
    gateway,
    ...(gatewayV2 ? { gatewayV2 } : {}),
    ...(threadGateway ? { threadGateway } : {}),
    ...extensions,
    publicOrigin: ORIGIN,
    maximumBodyBytes: 2048,
    heartbeatMilliseconds: extensions.heartbeatMilliseconds ?? 20,
  });
  return { access, controlPlane, reads, app };
}

describe("HTTP Gateway contract and security boundary", () => {
  it("[P5-B] reports how long a request took by its route, so a key in the path never reaches the log", async () => {
    let clock = 1_000;
    const now = vi.spyOn(performance, "now").mockImplementation(() => clock);
    const finished: HttpGatewayFinishedRequest[] = [];
    const { app } = createFixture(undefined, undefined, {
      onRequestFinished: (request) => finished.push(request),
    });
    const key = "k".repeat(43);
    app.get("/api/mcp/v1/:secret", async () => {
      clock += 2_500;
      return { ok: true };
    });
    try {
      expect(
        (await app.inject({ url: `/api/mcp/v1/${key}?probe=1`, headers: requestHeaders() }))
          .statusCode,
      ).toBe(200);
      expect(finished).toEqual([
        {
          method: "GET",
          path: "/api/mcp/v1/:secret",
          outcome: "answered",
          statusCode: 200,
          totalMs: 2_500,
          concurrentRequests: 1,
        },
      ]);
      now.mockImplementation(() => {
        clock += 2_500;
        return clock;
      });
      const fallback = await app.inject({
        url: `/api/mcp/v1/${key}/extra`,
        headers: requestHeaders(),
      });
      expect(fallback.statusCode).toBe(404);
      expect(finished.at(-1)).toMatchObject({ method: "GET", path: "(no route)", statusCode: 404 });
      const unmatched = await app.inject({
        method: "POST",
        url: `/api/mcp/v1/${key}/extra`,
        headers: { ...requestHeaders(), "content-type": "application/json" },
        payload: {},
      });
      expect(unmatched.statusCode).toBe(404);
      expect(finished.at(-1)).toMatchObject({
        method: "POST",
        path: "(no route)",
        statusCode: 404,
      });
      expect(JSON.stringify(finished)).not.toContain(key);
    } finally {
      now.mockRestore();
      await app.close();
    }
  });
  it("[I-261231-i3lo] says why a request was refused, without repeating what the error said", async () => {
    const finished: HttpGatewayFinishedRequest[] = [];
    const { app } = createFixture(undefined, undefined, {
      onRequestFinished: (request) => finished.push(request),
    });
    app.get("/api/refused", async () => {
      throw new ApplicationPortError(PORT_ERROR_CODES.NOT_AUTHORITATIVE, "private words", {
        reasonCode: "APPROVAL_RUN_OVER",
      });
    });
    app.get("/api/odd", async () => {
      throw Object.assign(new Error("private words"), { code: "private words" });
    });
    try {
      await app.inject({ url: "/api/refused", headers: requestHeaders() });
      await app.inject({ url: "/api/odd", headers: requestHeaders() });
      await app.inject({ url: "/health/ready" });
      expect(finished.map(({ statusCode, refusal }) => [statusCode, refusal])).toEqual([
        [403, "PORT_NOT_AUTHORITATIVE/APPROVAL_RUN_OVER"],
        [500, "UNKNOWN"],
        [200, undefined],
      ]);
      expect(JSON.stringify(finished)).not.toContain("private words");
    } finally {
      await app.close();
    }
  });
  const fixtures: ReturnType<typeof createFixture>[] = [];

  afterEach(async () => {
    await Promise.all(fixtures.splice(0).map(({ app }) => app.close()));
  });

  function fixture() {
    const result = createFixture();
    fixtures.push(result);
    return result;
  }

  it("answers every web page path with a 404 that keeps the security headers, while the API still works", async () => {
    const { app } = fixture();
    for (const url of [
      "/",
      "/assets/app.js",
      "/sw.js",
      "/manifest.webmanifest",
      "/apple-touch-icon.png",
      "/icons/icon-192.png",
      "/threads/thread-01?cursor=cursor-01",
    ]) {
      const response = await app.inject({
        method: "GET",
        url,
        headers: { host: "agent.example.test", accept: "text/html" },
      });
      expect(response.statusCode, url).toBe(404);
      expect(response.json(), url).toEqual({ error: { code: "HTTP_GATEWAY_STATIC_NOT_FOUND" } });
      expect(response.headers["x-content-type-options"], url).toBe("nosniff");
      expect(response.headers["content-security-policy"], url).toContain("frame-ancestors 'none'");
    }
    const unknownApi = await app.inject({
      method: "GET",
      url: "/api/not-defined",
      headers: { accept: "text/html", host: "agent.example.test" },
    });
    expect(unknownApi.statusCode).toBe(404);
    expect(unknownApi.headers["content-type"]).toContain("application/json");
    const ready = await app.inject({ method: "GET", url: "/health/ready" });
    expect(ready.statusCode).toBe(200);
  });

  it("answers the removed web-era routes with 404", async () => {
    const { app } = fixture();
    for (const [method, url] of [
      ["POST", "/api/gateway/v1/commands"],
      ["POST", "/api/gateway/v2/queries"],
      ["POST", "/api/gateway/thread/v3/commands"],
      ["GET", "/api/gateway/thread/v3/events"],
      ["POST", "/api/payload/v1/text"],
      ["POST", "/api/files/v1/list"],
      ["POST", "/api/files/v1/preview-ticket"],
      ["POST", "/api/thread-search/v1/prepare"],
      ["GET", "/api/control-center/v1/config"],
      ["GET", "/api/metrics/v1"],
      ["GET", "/api/health/v1/dependencies"],
      ["GET", "/api/files/v1/content/file-png"],
      ["POST", "/api/devices/v1/list"],
      ["POST", "/api/devices/v1/revoke"],
    ] as const) {
      const response = await app.inject({
        method,
        url,
        headers: requestHeaders(),
        ...(method === "POST" ? { payload: command() } : {}),
      });
      expect(response.statusCode, url).toBe(404);
    }
  });

  it("bounds request bodies and exposes health on separate minimal routes", async () => {
    const { app } = fixture();
    const oversized = await app.inject({
      method: "POST",
      url: "/api/not-defined",
      headers: requestHeaders(),
      payload: { value: "x".repeat(4096) },
    });
    const health = await app.inject({ method: "GET", url: "/health/live" });

    expect(oversized.statusCode).toBe(413);
    expect(oversized.json()).toEqual({
      error: { code: HTTP_GATEWAY_ERROR_CODES.BODY_INVALID },
    });
    expect(health.statusCode).toBe(200);
    expect(health.json()).toEqual({ status: "alive" });
  });

  it("[ADR 0351] keeps a health stream open with heartbeats for the deploy probe, and drops the oldest past the device stream limit", async () => {
    const { app } = fixture();
    await app.listen({ host: "127.0.0.1", port: 0 });
    const address = app.server.address();
    if (address === null || typeof address === "string") throw new Error("no port");
    const open = () =>
      new Promise<{ response: IncomingMessage; first: string }>((resolve, reject) => {
        const request = httpGet(
          { host: "127.0.0.1", port: address.port, path: "/health/stream" },
          (response) => {
            response.setEncoding("utf8");
            response.once("data", (first: string) => resolve({ response, first }));
          },
        );
        request.once("error", reject);
      });
    const first = await open();
    expect(first.response.statusCode).toBe(200);
    expect(first.response.headers["content-type"]).toContain("text/event-stream");
    expect(first.first).toContain("event: gateway.heartbeat");
    const second = await new Promise<string>((resolve) =>
      first.response.once("data", (chunk: string) => resolve(chunk)),
    );
    expect(second).toContain("event: gateway.heartbeat");
    const ended = new Promise<void>((resolve) => first.response.once("close", () => resolve()));
    const others = [];
    for (let index = 0; index < DEVICE_CONFIGURATION_DEFAULTS.streamConnections; index += 1)
      others.push(await open());
    await ended;
    for (const other of others) other.response.destroy();
  });

  it("[ADR 0351] tells every open stream to reconnect before the service closes, so the app hands over without showing a disconnect", async () => {
    const { app } = fixture();
    await app.listen({ host: "127.0.0.1", port: 0 });
    const address = app.server.address();
    if (address === null || typeof address === "string") throw new Error("no port");
    const response = await new Promise<IncomingMessage>((resolve, reject) => {
      const request = httpGet(
        { host: "127.0.0.1", port: address.port, path: "/health/stream" },
        resolve,
      );
      request.once("error", reject);
    });
    response.setEncoding("utf8");
    let received = "";
    response.on("data", (chunk: string) => {
      received += chunk;
    });
    const ended = new Promise<void>((resolve) => response.once("close", () => resolve()));
    await new Promise<void>((resolve) => response.once("data", () => resolve()));
    await app.close();
    await ended;
    const frames = received.trim().split("\n\n");
    expect(frames.at(-1)).toBe(
      `event: device.reconnect\ndata: ${JSON.stringify({ reasonCode: "SERVICE_HANDOVER" })}`,
    );
  });

  it("[ADR 0351] refuses new connections at once and still answers the request in hand when the service leaves", async () => {
    const { app } = fixture();
    let answer = () => {};
    const held = new Promise<void>((resolve) => {
      answer = resolve;
    });
    let arrived = () => {};
    const inHand = new Promise<void>((resolve) => {
      arrived = resolve;
    });
    app.get("/health/slow", async () => {
      arrived();
      await held;
      return { answered: true };
    });
    await app.listen({ host: "127.0.0.1", port: 0 });
    const address = app.server.address();
    if (address === null || typeof address === "string") throw new Error("no port");
    const request = (path: string) =>
      new Promise<number>((resolve, reject) => {
        const sent = httpGet({ host: "127.0.0.1", port: address.port, path }, (response) => {
          response.resume();
          response.once("end", () => resolve(response.statusCode ?? 0));
        });
        sent.once("error", reject);
      });
    const first = request("/health/slow");
    await inHand;
    const closed = app.close();
    await expect
      .poll(() => request("/health/ready").catch((error: NodeJS.ErrnoException) => error.code), {
        timeout: 1_000,
        interval: 5,
      })
      .toBe("ECONNREFUSED");
    answer();
    expect(await first).toBe(200);
    await closed;
  });

  it("[I-261223-a0mi] cuts a connection that nobody ends, whatever protocol it was upgraded to", async () => {
    const { app } = fixture();
    app.server.on("upgrade", (_request, socket) => {
      socket.write(
        "HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: held\r\n\r\n",
      );
    });
    await app.listen({ host: "127.0.0.1", port: 0 });
    const address = app.server.address();
    if (address === null || typeof address === "string") throw new Error("no port");
    const held = await new Promise<Socket>((resolve, reject) => {
      const sent = httpGet({
        host: "127.0.0.1",
        port: address.port,
        path: "/",
        headers: { connection: "Upgrade", upgrade: "held" },
      });
      sent.once("upgrade", (_response, socket) => resolve(socket));
      sent.once("error", reject);
    });
    const cut = new Promise<void>((resolve) => held.once("close", () => resolve()));
    held.on("error", () => undefined);
    await app.close();
    await cut;
  });

  it("[I-261223-a0mi] waits only for requests it still has to answer, not for connections that merely stay open", async () => {
    const reports: HttpGatewayClosedConnections[] = [];
    const { app } = createFixture(undefined, undefined, {
      onClosed: (closed) => reports.push(closed),
    });
    let answer = () => {};
    const held = new Promise<void>((resolve) => {
      answer = resolve;
    });
    app.get("/health/half-sent", (_request, reply) => {
      reply.hijack();
      reply.raw.writeHead(200, { "content-length": "4", connection: "keep-alive" });
      reply.raw.write("ha");
      void held.then(() => reply.raw.end("lf"));
    });
    await app.listen({ host: "127.0.0.1", port: 0 });
    const address = app.server.address();
    if (address === null || typeof address === "string") throw new Error("no port");
    const open = async () => {
      const socket = connectSocket(address.port, "127.0.0.1");
      await new Promise<void>((resolve, reject) => {
        socket.once("connect", () => resolve());
        socket.once("error", reject);
      });
      return socket;
    };
    const neverUsed = await open();
    neverUsed.resume();
    const halfAnswered = await open();
    let received = "";
    halfAnswered.setEncoding("utf8");
    halfAnswered.on("data", (chunk: string) => {
      received += chunk;
    });
    halfAnswered.write("GET /health/half-sent HTTP/1.1\r\nhost: agent.example.test\r\n\r\n");
    await expect.poll(() => received).toMatch(/ha$/u);
    const closed = app.close();
    await new Promise<void>((resolve) => neverUsed.once("close", () => resolve()));
    expect(halfAnswered.destroyed).toBe(false);
    answer();
    await closed;
    expect(reports).toEqual([
      {
        connections: 2,
        requests: 1,
        webSockets: 0,
        chromeSockets: 0,
        waitedMs: expect.any(Number),
        cut: 0,
      },
    ]);
    expect(received).toMatch(/half$/u);
  });

  it("[FD-2] reads a delivered file's bytes, media type and name for its owner only", async () => {
    const artifacts: ThreadArtifact[] = [
      ["file-html-1", "game/index.html", "web", "text/html", 1],
      ["file-html-2", "game/index.html", "web", "text/html", 2],
      ["file-png", "out/图表.png", "image", "image/png", 1],
      ["thread-artifact:4dbdf5fa-e238-4e2a-9958-564a64351b80", "snake.html", "web", "text/html", 1],
    ].map(([id, path, kind, mediaType, version]) => ({
      id: id as string,
      threadId: "thread-01",
      runId: "run-01",
      toolCallId: `call-${id}`,
      source: "bash",
      path: path as string,
      kind: kind as ThreadArtifact["kind"],
      mediaType: mediaType as string,
      sizeBytes: 5,
      sha256: null,
      version: version as number,
      turn: 2,
      copyRef: `copy-${id}`,
      overlapped: false,
      createdAt: NOW,
      deletedAt: null,
      deletedRunId: null,
      deletedToolCallId: null,
    }));
    const store: ThreadArtifactStorePort = {
      register: async () => {
        throw new Error("unused");
      },
      latest: async () => null,
      get: async ({ id }) => artifacts.find((artifact) => artifact.id === id) ?? null,
      versions: async ({ path }) => artifacts.filter((artifact) => artifact.path === path),
      list: async () => ({ items: artifacts, nextCursor: null }),
      handedBack: async () => [],
      markDeleted: async () => {
        throw new Error("unused");
      },
      hold: async () => {
        throw new Error("unused");
      },
      held: async () => null,
      settleHeld: async () => null,
    };
    const payloads = {
      get: async (ref: string) => ({ ref }) as unknown as PayloadRecord,
    } as unknown as PayloadStorePort;
    const protector = {
      unprotect: async ({ payload }: { payload: { ref: string } }) =>
        new TextEncoder().encode(`bytes:${payload.ref}`),
    } as unknown as PayloadProtectorPort;
    const files = new BrowserThreadFiles({
      ownerId: "owner-01",
      agentId: "agent-01",
      store,
      payloads: () => payloads,
      protector,
    });
    const owner = { ownerId: "owner-01" } as GatewayAuthenticationContext;
    const read = (fileId: string, authentication = owner) =>
      files.content({ authentication, agentId: "agent-01", fileId });
    expect(await read("file-png")).toEqual({
      bytes: new TextEncoder().encode("bytes:copy-file-png"),
      mediaType: "image/png",
      fileName: "图表.png",
    });
    const storedId = "thread-artifact:4dbdf5fa-e238-4e2a-9958-564a64351b80";
    expect(await read(storedId)).toMatchObject({ mediaType: "text/html", fileName: "snake.html" });
    await expect(read("missing")).rejects.toMatchObject({ code: PORT_ERROR_CODES.NOT_FOUND });
    await expect(
      read("file-png", { ownerId: "owner-02" } as GatewayAuthenticationContext),
    ).rejects.toMatchObject({ code: PORT_ERROR_CODES.NOT_AUTHORITATIVE });
  });

  it("[FD-3] answers a host other than the public one only with health checks, whatever the method", async () => {
    {
      const { app } = createFixture();
      const reached: string[] = [];
      app.post("/api/fixture/v1/probe", async (request) => {
        reached.push(request.url);
        return { ok: true };
      });
      app.post("/api/fixture/v1/second", async (request) => {
        reached.push(request.url);
        return { ok: true };
      });
      for (const request of [
        { method: "POST", url: "/api/fixture/v1/probe" },
        { method: "POST", url: "/api/fixture/v1/second" },
        { method: "POST", url: "/api/gateway/v1/commands" },
        { method: "PUT", url: "/preview/abc.def" },
        { method: "POST", url: "/preview/abc.def" },
        { method: "DELETE", url: "/api/files/v1/content/file-png" },
        { method: "OPTIONS", url: "/api/fixture/v1/probe" },
        {
          method: "GET",
          url: "/api/gateway/v1/events",
          headers: { connection: "Upgrade", upgrade: "websocket", "sec-websocket-version": "13" },
        },
      ] as const) {
        const response = await app.inject({
          method: request.method,
          url: request.url,
          headers: {
            ...requestHeaders(),
            ...("headers" in request ? request.headers : {}),
            host: "files.example.test",
            origin: "https://files.example.test",
          },
          ...(request.method === "GET" || request.method === "OPTIONS" ? {} : { payload: {} }),
        });
        expect(response.statusCode, `${request.method} ${request.url}`).toBe(403);
        expect(response.json()).toEqual({ error: { code: "HTTP_GATEWAY_ORIGIN_REJECTED" } });
      }
      expect(reached).toEqual([]);
      const health = await app.inject({
        method: "GET",
        url: "/health/live",
        headers: { host: "files.example.test" },
      });
      expect(health.statusCode).toBe(200);
      const probe = await app.inject({
        method: "POST",
        url: "/api/fixture/v1/probe",
        headers: requestHeaders(),
        payload: {},
      });
      expect(probe.statusCode).toBe(200);
      expect(reached).toEqual(["/api/fixture/v1/probe"]);
    }
  });
});
