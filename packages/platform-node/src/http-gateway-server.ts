import type { Socket } from "node:net";
import { type Duplex, Readable } from "node:stream";
import {
  type AgentGatewayV2Port,
  type AgentThreadGatewayPort,
  ApplicationPortError,
  type AuditLedgerPort,
  DEVICE_CONFIGURATION_DEFAULTS,
  type DeviceActionService,
  type DeviceConfiguration,
  type GatewayAuthenticationContext,
  type PairedDeviceScope,
  PORT_ERROR_CODES,
  VaultError,
  type VaultService,
  type VoiceGates,
} from "@himawari-agent/application";
import type { DeploymentHealthSnapshot } from "@himawari-agent/domain";
import {
  ContractValidationError,
  type GatewayV2Command,
  type GatewayV2Query,
  isGatewayErrorReasonCode,
  type ThreadExecutionEventsSubscription,
  type ThreadExecutionStreamEvent,
  type ThreadGatewayEvent,
  type ThreadGatewaySubscription,
} from "@himawari-agent/gateway-contracts";
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from "fastify";
import type { AccountDeletion } from "./account-deletion.js";
import type { HttpGatewayFilesPort } from "./browser-thread-files.js";
import type { DeviceActionHub } from "./device-action-hub.js";
import { boundedStream } from "./device-api/held-streams.js";
import {
  DEVICE_API_PREFIX,
  type DeviceApiRouteOptions,
  type DeviceHomePort,
  registerDeviceApiRoutes,
  type UtterancePrefetchPort,
} from "./device-api-routes.js";
import {
  DEVICE_BROWSER_CHROME_SOCKET_PATH,
  type DeviceBrowserChromeOptions,
  DeviceBrowserChromeTokens,
} from "./device-browser-chrome.js";
import { attachDeviceBrowserLive, type DeviceBrowserLiveOptions } from "./device-browser-live.js";
import { type DeviceGatewayAuditFailure, DeviceGatewayError } from "./device-gateway.js";
import type { DeviceProgramPort } from "./device-program.js";
import { DevicePushError, type DevicePushPort } from "./device-push.js";
import { DeviceSignatureError } from "./device-request-signature.js";
import type { DeviceSignInService } from "./device-sign-in.js";
import { registerSignInRoutes } from "./device-sign-in-routes.js";
import type { DeviceVoiceCallOptions } from "./device-voice-call.js";
import { GITHUB_EVENTS_PATH } from "./github-app.js";
import {
  PAIRED_DEVICE_ERROR_CODES,
  PairedDeviceError,
  type PairedDeviceService,
} from "./paired-device-service.js";
import type { PerceptionService } from "./perception-service.js";
import type { SpeechSynthesisPort } from "./speech-synthesis.js";

export const HTTP_GATEWAY_ERROR_CODES = Object.freeze({
  AUTHENTICATION_REQUIRED: "HTTP_GATEWAY_AUTHENTICATION_REQUIRED",
  BODY_INVALID: "HTTP_GATEWAY_BODY_INVALID",
  IDEMPOTENCY_MISMATCH: "HTTP_GATEWAY_IDEMPOTENCY_MISMATCH",
  METHOD_INVALID: "HTTP_GATEWAY_METHOD_INVALID",
  ORIGIN_REJECTED: "HTTP_GATEWAY_ORIGIN_REJECTED",
  REQUEST_INVALID: "HTTP_GATEWAY_REQUEST_INVALID",
  SCOPE_REJECTED: "HTTP_GATEWAY_SCOPE_REJECTED",
  STATIC_NOT_FOUND: "HTTP_GATEWAY_STATIC_NOT_FOUND",
} as const);

export interface HttpGatewayHealthPort {
  publicSnapshot(): {
    readonly live: boolean;
    readonly ready: boolean;
    readonly status: DeploymentHealthSnapshot["status"];
  };
}

function refusalOf(error: unknown): string {
  const { code, details } = error as {
    readonly code?: unknown;
    readonly details?: { readonly reasonCode?: unknown };
  };
  const named = [code, details?.reasonCode].filter(
    (part) => typeof part === "string" && REFUSAL_PART.test(part),
  );
  return named.length > 0 ? named.join("/") : "UNKNOWN";
}

const REFUSAL_PART = /^[A-Za-z0-9_.:-]{1,80}$/u;

export interface HttpGatewayFinishedRequest {
  readonly method: string;
  readonly path: string;
  readonly operation?: string;
  readonly outcome: "answered" | "aborted";
  readonly statusCode?: number;
  readonly refusal?: string;
  readonly totalMs: number;
  readonly concurrentRequests: number;
}

export interface HttpGatewayClosedConnections {
  readonly connections: number;
  readonly requests: number;
  readonly webSockets: number;
  readonly chromeSockets: number;
  readonly waitedMs: number;
  readonly cut: number;
}

export interface HttpGatewayServerOptions {
  readonly onRequestFinished?: (request: HttpGatewayFinishedRequest) => void;
  readonly onClosed?: (closed: HttpGatewayClosedConnections) => void;
  readonly gatewayV2?: AgentGatewayV2Port;
  readonly threadGateway?: AgentThreadGatewayPort;
  readonly payloadAdmission?: HttpGatewayPayloadAdmissionPort;
  readonly payloadRead?: HttpGatewayPayloadReadPort;
  readonly files?: HttpGatewayFilesPort;
  readonly publicOrigin: string;
  readonly maximumBodyBytes?: number;
  readonly heartbeatMilliseconds?: number;
  readonly devices?: {
    readonly service: PairedDeviceService;
    readonly configuration: () => DeviceConfiguration;
    readonly timeZones: DeviceApiRouteOptions["timeZones"];
    readonly screens?: NonNullable<DeviceApiRouteOptions["screens"]>;
    readonly audit: AuditLedgerPort;
    readonly onAuditFailed?: (failure: DeviceGatewayAuditFailure) => void;
    readonly push?: DevicePushPort;
    readonly signIn?: DeviceSignInService;
    readonly account?: AccountDeletion;
    readonly appleAppIds?: () => readonly string[];
    readonly perception?: PerceptionService;
    readonly vault?: (scope: PairedDeviceScope) => VaultService | undefined;
    readonly connections?: DeviceApiRouteOptions["connections"];
    readonly chatApps?: DeviceApiRouteOptions["chatApps"];
    readonly looks?: DeviceApiRouteOptions["looks"];
    readonly serviceLogos?: DeviceApiRouteOptions["serviceLogos"];
    readonly threadSignals?: DeviceApiRouteOptions["threadSignals"];
    readonly actions?: {
      readonly service: (scope: PairedDeviceScope) => DeviceActionService | undefined;
      readonly hub: DeviceActionHub;
    };
    readonly notifications?: DeviceApiRouteOptions["notifications"];
    readonly home?: DeviceHomePort;
    readonly voiceGates?: () => VoiceGates;
    readonly prefetch?: UtterancePrefetchPort;
    readonly speech?: SpeechSynthesisPort;
    readonly exportArchive?: DeviceApiRouteOptions["exportArchive"];
    readonly readExecutionImage?: DeviceApiRouteOptions["readExecutionImage"];
    readonly openBrowserLive?: DeviceBrowserLiveOptions["open"];
    readonly phone?: DeviceBrowserLiveOptions["phone"];
    readonly openBrowserChrome?: DeviceBrowserChromeOptions["open"];
    readonly voice?: DeviceVoiceCallOptions & {
      readonly show?: NonNullable<DeviceApiRouteOptions["showInVoiceCall"]>;
      readonly read?: NonNullable<DeviceApiRouteOptions["readInVoiceCall"]>;
    };
    readonly voiceFronts?: DeviceBrowserLiveOptions["voiceFronts"];
    readonly browser?: DeviceApiRouteOptions["browser"];
    readonly passwords?: DeviceApiRouteOptions["passwords"];
    readonly program?: DeviceProgramPort;
    readonly chatAttachments?: DeviceApiRouteOptions["chatAttachments"];
    readonly chatFiles?: DeviceApiRouteOptions["chatFiles"];
    readonly actionFiles?: DeviceApiRouteOptions["actionFiles"];
    readonly phoneErrands?: DeviceApiRouteOptions["phoneErrands"];
    readonly chatModels?: DeviceApiRouteOptions["chatModels"];
    readonly recordVoiceTiming?: DeviceApiRouteOptions["recordVoiceTiming"];
    readonly listVoiceTiming?: DeviceApiRouteOptions["listVoiceTiming"];
  };
  readonly closedAccount?: {
    readonly signIn: DeviceSignInService;
    readonly appleAppIds: () => readonly string[];
  };
  readonly githubEvents?: (input: {
    readonly signature: string | undefined;
    readonly body: Uint8Array;
  }) => Promise<boolean>;
  readonly health?: HttpGatewayHealthPort;
  readonly browserConfiguration?: {
    readonly installedGatewayV2Operations?: readonly (GatewayV2Query | GatewayV2Command)["type"][];
    readonly agentId: string;
    readonly deploymentId: string;
    readonly authorityEpoch: number;
    readonly fencingToken: number;
  };
}

export type HttpGatewayPayloadContentType =
  | "text/plain"
  | "text/x-himawari-attachment"
  | "text/x-himawari-image";

export interface HttpGatewayPayloadAdmissionPort {
  protect(input: {
    readonly authentication: GatewayAuthenticationContext;
    readonly idempotencyKey: string;
    readonly content: string;
    readonly dataClassification: "private" | "restricted";
    readonly contentType: HttpGatewayPayloadContentType;
  }): Promise<{ readonly payloadRef: string }>;
}

export interface HttpGatewayPayloadReadPort {
  read(input: {
    readonly authentication: GatewayAuthenticationContext;
    readonly agentId: string;
    readonly payloadRef: string;
  }): Promise<{
    readonly content: string;
    readonly dataClassification: "private" | "restricted";
    readonly contentType: "text/plain" | "text/x-himawari-image";
  }>;
}

const SSE_CONTENT_TYPE = "text/event-stream; charset=utf-8";
const DEFAULT_BODY_LIMIT = 256 * 1024;
const GITHUB_EVENT_BYTES = 4 * 1024 * 1024;
const DEFAULT_HEARTBEAT_MILLISECONDS = 15_000;
const CLOSING_MILLISECONDS = 2_000;
const STREAM_PATH = /\/(?:execution-)?events$/;
const UNMATCHED_ROUTE = "(no route)";

class HttpGatewayError extends Error {
  readonly code: string;
  readonly statusCode: number;

  constructor(code: string, statusCode: number) {
    super(code);
    this.name = "HttpGatewayError";
    this.code = code;
    this.statusCode = statusCode;
  }
}

function header(request: FastifyRequest, name: string): string | null {
  const value = request.headers[name];
  return typeof value === "string" ? value : null;
}

function requestPath(request: FastifyRequest): string {
  return request.url.split("?", 1)[0] ?? request.url;
}

const HEALTH_PATH = /^\/health\/[a-z]+$/;
function setSecurityHeaders(reply: FastifyReply): void {
  reply
    .header(
      "content-security-policy",
      `default-src 'none'; base-uri 'none'; connect-src 'self'; form-action 'self'; font-src 'self'; frame-ancestors 'none'; frame-src 'self'; img-src 'self' data:; manifest-src 'self'; script-src 'self'; style-src 'self'; worker-src 'self'`,
    )
    .header("cross-origin-opener-policy", "same-origin")
    .header("cross-origin-resource-policy", "same-origin")
    .header("permissions-policy", "camera=(), microphone=(), geolocation=(), payment=()")
    .header("referrer-policy", "no-referrer")
    .header("x-content-type-options", "nosniff")
    .header("x-frame-options", "DENY");
}

function sendJson(reply: FastifyReply, statusCode: number, body: unknown): FastifyReply {
  return reply
    .code(statusCode)
    .header("cache-control", "no-store")
    .type("application/json; charset=utf-8")
    .send(body);
}

function jsonObject(body: unknown): Record<string, unknown> {
  try {
    const parsed: unknown = Buffer.isBuffer(body) ? JSON.parse(body.toString("utf8")) : undefined;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed))
      return parsed as Record<string, unknown>;
  } catch {}
  throw new HttpGatewayError(HTTP_GATEWAY_ERROR_CODES.BODY_INVALID, 400);
}

function serializeSse(input: {
  readonly event: string;
  readonly data: unknown;
  readonly id?: string;
}) {
  const id = input.id ? `id: ${input.id}\n` : "";
  return `${id}event: ${input.event}\ndata: ${JSON.stringify(input.data)}\n\n`;
}

function heartbeatFrame(intervalMilliseconds: number) {
  return serializeSse({ event: "gateway.heartbeat", data: { intervalMilliseconds } });
}

async function* healthFrames(intervalMilliseconds: number): AsyncGenerator<string> {
  while (true) {
    yield heartbeatFrame(intervalMilliseconds);
    await new Promise((resolve) => setTimeout(resolve, intervalMilliseconds));
  }
}

const IDENTITY_SESSION_INVALID_FRAME = serializeSse({
  event: "gateway.stream_error",
  data: { code: "IDENTITY_SESSION_INVALID" },
});

async function identityStillValid(revalidate: () => Promise<void>): Promise<boolean> {
  try {
    await revalidate();
    return true;
  } catch {
    return false;
  }
}

async function* streamThreadGatewayEvents(input: {
  readonly revalidate: () => Promise<void>;
  readonly gateway: AgentThreadGatewayPort;
  readonly authentication: GatewayAuthenticationContext;
  readonly subscription: ThreadGatewaySubscription;
  readonly heartbeatMilliseconds: number;
  readonly gone: AbortSignal;
  readonly include?: (event: ThreadGatewayEvent) => boolean;
}): AsyncGenerator<string> {
  yield ": connected\n\n";
  const controller = new AbortController();
  const hangUp = () => controller.abort();
  if (input.gone.aborted) hangUp();
  else input.gone.addEventListener("abort", hangUp, { once: true });
  const iterator = input.gateway
    .subscribe(input.authentication, input.subscription, controller.signal)
    [Symbol.asyncIterator]();
  let pending = iterator.next();
  try {
    while (true) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      let result:
        | { readonly kind: "item"; readonly value: IteratorResult<ThreadGatewayEvent> }
        | { readonly kind: "heartbeat" };
      try {
        result = await Promise.race([
          pending.then((value) => ({ kind: "item" as const, value })),
          new Promise<{ readonly kind: "heartbeat" }>((resolve) => {
            timer = setTimeout(() => resolve({ kind: "heartbeat" }), input.heartbeatMilliseconds);
          }),
        ]);
      } catch (error) {
        if (!(await identityStillValid(input.revalidate))) {
          yield IDENTITY_SESSION_INVALID_FRAME;
          return;
        }
        if (error instanceof ApplicationPortError) {
          yield serializeSse({
            event:
              error.code === PORT_ERROR_CODES.NOT_FOUND
                ? "thread.snapshot_required"
                : "gateway.stream_error",
            data: {
              code: error.code,
              ...(error.code === PORT_ERROR_CODES.NOT_FOUND
                ? { reasonCode: "CURSOR_OUTSIDE_RETENTION" }
                : {}),
            },
          });
          return;
        }
        throw error;
      }
      if (timer) clearTimeout(timer);
      if (!(await identityStillValid(input.revalidate))) {
        yield IDENTITY_SESSION_INVALID_FRAME;
        return;
      }
      if (result.kind === "heartbeat") {
        yield heartbeatFrame(input.heartbeatMilliseconds);
        continue;
      }
      if (result.value.done) return;
      const event = result.value.value;
      yield input.include && !input.include(event)
        ? serializeSse({
            event: "device.scanned",
            id: event.payload.cursor,
            data: { cursor: event.payload.cursor },
          })
        : serializeSse({ event: "message", id: event.payload.cursor, data: event });
      pending = iterator.next();
    }
  } finally {
    input.gone.removeEventListener("abort", hangUp);
    controller.abort();
    void pending.catch(() => undefined);
    void iterator.return?.().catch(() => undefined);
  }
}

async function* streamThreadExecutionEvents(input: {
  readonly revalidate: () => Promise<void>;
  readonly watch: NonNullable<AgentThreadGatewayPort["watchExecution"]>;
  readonly authentication: GatewayAuthenticationContext;
  readonly subscription: ThreadExecutionEventsSubscription;
  readonly heartbeatMilliseconds: number;
  readonly gone: AbortSignal;
}): AsyncGenerator<string> {
  yield ": connected\n\n";
  const controller = new AbortController();
  const hangUp = () => controller.abort();
  if (input.gone.aborted) hangUp();
  else input.gone.addEventListener("abort", hangUp, { once: true });
  const iterator = input
    .watch(input.authentication, input.subscription, controller.signal)
    [Symbol.asyncIterator]();
  let pending = iterator.next();
  try {
    while (true) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      let result:
        | { readonly kind: "item"; readonly value: IteratorResult<ThreadExecutionStreamEvent> }
        | { readonly kind: "heartbeat" };
      try {
        result = await Promise.race([
          pending.then((value) => ({ kind: "item" as const, value })),
          new Promise<{ readonly kind: "heartbeat" }>((resolve) => {
            timer = setTimeout(() => resolve({ kind: "heartbeat" }), input.heartbeatMilliseconds);
          }),
        ]);
      } catch (error) {
        if (!(await identityStillValid(input.revalidate))) {
          yield IDENTITY_SESSION_INVALID_FRAME;
          return;
        }
        if (error instanceof ApplicationPortError) {
          yield error.code === PORT_ERROR_CODES.NOT_FOUND
            ? serializeSse({
                event: "thread.execution_unavailable",
                data: { code: error.code },
              })
            : serializeSse({ event: "gateway.stream_error", data: { code: error.code } });
          return;
        }
        throw error;
      } finally {
        if (timer) clearTimeout(timer);
      }
      if (!(await identityStillValid(input.revalidate))) {
        yield IDENTITY_SESSION_INVALID_FRAME;
        return;
      }
      if (result.kind === "heartbeat") {
        yield heartbeatFrame(input.heartbeatMilliseconds);
        continue;
      }
      if (result.value.done) return;
      yield serializeSse({ event: result.value.value.type, data: result.value.value });
      pending = iterator.next();
    }
  } finally {
    input.gone.removeEventListener("abort", hangUp);
    controller.abort();
    void pending.catch(() => undefined);
    void iterator.return?.().catch(() => undefined);
  }
}

function appAndLookPorts(
  devices: NonNullable<HttpGatewayServerOptions["devices"]>,
): Pick<DeviceApiRouteOptions, "connections" | "chatApps" | "looks" | "serviceLogos"> {
  return {
    ...(devices.connections ? { connections: devices.connections } : {}),
    ...(devices.chatApps ? { chatApps: devices.chatApps } : {}),
    ...(devices.looks ? { looks: devices.looks } : {}),
    ...(devices.serviceLogos ? { serviceLogos: devices.serviceLogos } : {}),
  };
}

export function buildHttpGatewayServer(options: HttpGatewayServerOptions): FastifyInstance {
  const publicOrigin = new URL(options.publicOrigin);
  if (publicOrigin.origin !== options.publicOrigin) {
    throw new Error("HTTP_GATEWAY_PUBLIC_ORIGIN_INVALID");
  }
  const heartbeatMilliseconds = options.heartbeatMilliseconds ?? DEFAULT_HEARTBEAT_MILLISECONDS;
  if (!Number.isSafeInteger(heartbeatMilliseconds) || heartbeatMilliseconds < 10) {
    throw new Error("HTTP_GATEWAY_HEARTBEAT_INVALID");
  }
  const app = Fastify({
    bodyLimit: options.maximumBodyBytes ?? DEFAULT_BODY_LIMIT,
    logger: false,
    trustProxy: false,
    forceCloseConnections: true,
    return503OnClosing: false,
  });
  const handover = new AbortController();
  const openConnections = new Set<Socket>();
  const requestsInHand = new Map<Socket, number>();
  const webSocketPaths = new Map<Duplex, string>();
  app.server.on("connection", (socket) => {
    openConnections.add(socket);
    socket.once("close", () => openConnections.delete(socket));
  });
  app.server.on("request", ({ socket }, response) => {
    requestsInHand.set(socket, (requestsInHand.get(socket) ?? 0) + 1);
    response.once("close", () => {
      const left = (requestsInHand.get(socket) ?? 1) - 1;
      if (left > 0) {
        requestsInHand.set(socket, left);
        return;
      }
      requestsInHand.delete(socket);
      if (handover.signal.aborted) socket.destroySoon();
    });
  });
  app.addHook("onSend", async (_request, reply, payload) => {
    if (handover.signal.aborted) reply.header("connection", "close");
    return payload;
  });
  app.addHook("preClose", async () => {
    const started = performance.now();
    const held = {
      connections: openConnections.size,
      requests: [...requestsInHand.values()].reduce((sum, count) => sum + count, 0),
      webSockets: webSocketPaths.size,
      chromeSockets: [...webSocketPaths.values()].filter(
        (path) => path === DEVICE_BROWSER_CHROME_SOCKET_PATH,
      ).length,
    };
    app.server.close();
    handover.abort();
    for (const socket of openConnections) if (socket.bytesRead === 0) socket.destroySoon();
    const ended = [...openConnections].map(
      (socket) => new Promise<void>((resolve) => socket.once("close", () => resolve())),
    );
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      Promise.all(ended),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, CLOSING_MILLISECONDS);
      }),
    ]);
    if (timer) clearTimeout(timer);
    const cut = openConnections.size;
    for (const socket of openConnections) socket.destroy();
    options.onClosed?.({ ...held, waitedMs: Math.round(performance.now() - started), cut });
  });

  const requestOperations = new WeakMap<FastifyRequest, string>();
  const requestRefusals = new WeakMap<FastifyRequest, string>();
  const onRequestFinished = options.onRequestFinished;
  if (onRequestFinished) {
    const started = new WeakMap<FastifyRequest, { at: number; concurrent: number }>();
    let inFlight = 0;
    const finish = (
      request: FastifyRequest,
      outcome: HttpGatewayFinishedRequest["outcome"],
      statusCode?: number,
    ) => {
      const start = started.get(request);
      if (!start) return;
      started.delete(request);
      inFlight -= 1;
      const totalMs = Math.round(performance.now() - start.at);
      const raw = requestPath(request);
      if (STREAM_PATH.test(raw)) return;
      const path = request.routeOptions.url ?? UNMATCHED_ROUTE;
      const operation = requestOperations.get(request);
      const refusal = requestRefusals.get(request);
      onRequestFinished({
        method: request.method,
        path,
        ...(operation === undefined ? {} : { operation }),
        outcome,
        ...(statusCode === undefined ? {} : { statusCode }),
        ...(refusal === undefined ? {} : { refusal }),
        totalMs,
        concurrentRequests: start.concurrent,
      });
    };
    app.addHook("onRequest", async (request) => {
      inFlight += 1;
      started.set(request, { at: performance.now(), concurrent: inFlight });
    });
    app.addHook("onResponse", async (request, reply) =>
      finish(request, "answered", reply.statusCode),
    );
    app.addHook("onRequestAbort", async (request) => finish(request, "aborted"));
  }

  app.addHook("onRequest", async (request) => {
    const path = requestPath(request);
    if (header(request, "host") === publicOrigin.host || HEALTH_PATH.test(path)) return;
    throw new HttpGatewayError(HTTP_GATEWAY_ERROR_CODES.ORIGIN_REJECTED, 403);
  });

  app.addHook("onSend", async (_request, reply) => {
    setSecurityHeaders(reply);
  });

  app.setErrorHandler((error, request, reply) => {
    requestRefusals.set(request, refusalOf(error));
    if (error instanceof PairedDeviceError) {
      const retryAfter = error.details["retryAfterSeconds"];
      if (typeof retryAfter === "number") reply.header("retry-after", String(retryAfter));
      sendJson(reply, error.statusCode, { error: { ...error.details, code: error.code } });
      return;
    }
    if (error instanceof VaultError) {
      sendJson(reply, error.status, { error: { code: error.code } });
      return;
    }
    if (error instanceof DeviceGatewayError || error instanceof DevicePushError) {
      sendJson(reply, error.statusCode, { error: { code: error.code } });
      return;
    }
    if (error instanceof DeviceSignatureError) {
      sendJson(reply, 401, {
        error: {
          code: error.code,
          ...(error.serverTime === undefined ? {} : { serverTime: error.serverTime }),
        },
      });
      return;
    }
    if (error instanceof HttpGatewayError) {
      sendJson(reply, error.statusCode, { error: { code: error.code } });
      return;
    }
    if (error instanceof ContractValidationError) {
      sendJson(reply, 400, { error: { code: HTTP_GATEWAY_ERROR_CODES.REQUEST_INVALID } });
      return;
    }
    if (error instanceof ApplicationPortError) {
      const statusCode =
        error.code === PORT_ERROR_CODES.NOT_AUTHORITATIVE
          ? 403
          : error.code === PORT_ERROR_CODES.NOT_FOUND
            ? 404
            : error.code === PORT_ERROR_CODES.OPERATION_NOT_INSTALLED
              ? 501
              : 409;
      sendJson(reply, statusCode, {
        error: {
          code: error.code,
          ...(isGatewayErrorReasonCode(error.message) ? { reasonCode: error.message } : {}),
        },
      });
      return;
    }
    const statusCode =
      typeof error === "object" &&
      error !== null &&
      "statusCode" in error &&
      error.statusCode === 413
        ? 413
        : 500;
    sendJson(reply, statusCode, {
      error: {
        code:
          statusCode === 413
            ? HTTP_GATEWAY_ERROR_CODES.BODY_INVALID
            : HTTP_GATEWAY_ERROR_CODES.REQUEST_INVALID,
      },
    });
  });

  app.get("/.well-known/apple-app-site-association", async (_request, reply) => {
    const apps = (options.devices ?? options.closedAccount)?.appleAppIds?.() ?? [];
    if (apps.length === 0) return sendJson(reply, 404, { error: { code: "NOT_FOUND" } });
    return sendJson(reply, 200, { webcredentials: { apps: [...apps] } });
  });

  app.get("/health/live", async (_request, reply) => {
    const snapshot = options.health?.publicSnapshot();
    const live = snapshot?.live ?? true;
    return sendJson(reply, live ? 200 : 503, { status: live ? "alive" : "unavailable" });
  });
  app.get("/health/ready", async (_request, reply) => {
    const snapshot = options.health?.publicSnapshot();
    const ready = snapshot?.ready ?? true;
    return sendJson(reply, ready ? 200 : 503, {
      status: ready ? "ready" : (snapshot?.status ?? "not_ready"),
    });
  });
  const { githubEvents } = options;
  if (githubEvents)
    void app.register(async (scope) => {
      scope.removeAllContentTypeParsers();
      scope.addContentTypeParser(
        "application/json",
        { parseAs: "buffer" },
        (_request, body, done) => done(null, body),
      );
      scope.post(GITHUB_EVENTS_PATH, { bodyLimit: GITHUB_EVENT_BYTES }, async (request, reply) => {
        const signature = header(request, "x-hub-signature-256") ?? undefined;
        const body = Buffer.isBuffer(request.body) ? request.body : Buffer.alloc(0);
        return (await githubEvents({ signature, body }))
          ? sendJson(reply, 202, { accepted: true })
          : sendJson(reply, 401, { error: { code: "GITHUB_SIGNATURE_INVALID" } });
      });
    });
  const healthStreams: Readable[] = [];
  app.get("/health/stream", async (request, reply) => {
    const configuration = options.devices?.configuration();
    const lifetimeSeconds =
      configuration?.connectionMaxSeconds ?? DEVICE_CONFIGURATION_DEFAULTS.connectionMaxSeconds;
    const connections =
      configuration?.streamConnections ?? DEVICE_CONFIGURATION_DEFAULTS.streamConnections;
    while (healthStreams.length >= connections) healthStreams.shift()?.destroy();
    const stream = Readable.from(
      boundedStream(healthFrames(heartbeatMilliseconds), lifetimeSeconds * 1000, handover.signal),
    );
    healthStreams.push(stream);
    const release = () => {
      const index = healthStreams.indexOf(stream);
      if (index >= 0) healthStreams.splice(index, 1);
      stream.destroy();
    };
    stream.once("close", release);
    request.raw.once("close", release);
    setSecurityHeaders(reply);
    reply
      .header("cache-control", "no-cache, no-store")
      .header("connection", "keep-alive")
      .header("x-accel-buffering", "no")
      .type(SSE_CONTENT_TYPE);
    return reply.send(stream);
  });
  if (
    options.devices &&
    options.threadGateway &&
    options.payloadAdmission &&
    options.browserConfiguration
  ) {
    const payloadAdmission = options.payloadAdmission;
    const browserConfiguration = options.browserConfiguration;
    const deviceWatchExecution = options.threadGateway.watchExecution?.bind(options.threadGateway);
    const chromeTokens = options.devices.openBrowserChrome
      ? new DeviceBrowserChromeTokens()
      : undefined;
    const { voice } = options.devices;
    if (
      options.devices.openBrowserLive ||
      options.devices.openBrowserChrome ||
      options.devices.program ||
      options.devices.phone ||
      options.devices.voiceFronts ||
      voice
    ) {
      app.server.on("upgrade", (request, socket) => {
        webSocketPaths.set(socket, (request.url ?? "").split("?")[0] as string);
        socket.once("close", () => webSocketPaths.delete(socket));
      });
      attachDeviceBrowserLive(app.server, {
        publicOrigin,
        closing: handover.signal,
        devices: options.devices.service,
        ...(options.devices.openBrowserLive ? { open: options.devices.openBrowserLive } : {}),
        ...(options.devices.program ? { program: options.devices.program } : {}),
        ...(options.devices.phone ? { phone: options.devices.phone } : {}),
        ...(options.devices.openBrowserChrome && chromeTokens
          ? { chrome: { tokens: chromeTokens, open: options.devices.openBrowserChrome } }
          : {}),
        ...(voice ? { voice } : {}),
        ...(options.devices.voiceFronts ? { voiceFronts: options.devices.voiceFronts } : {}),
      });
    }
    registerDeviceApiRoutes(app, {
      nameOperation: (request, operation) => requestOperations.set(request, operation),
      handover: handover.signal,
      publicOrigin,
      ...(options.devices.home ? { home: options.devices.home } : {}),
      devices: options.devices.service,
      configuration: options.devices.configuration,
      timeZones: options.devices.timeZones,
      ...(options.devices.screens ? { screens: options.devices.screens } : {}),
      ...(options.devices.signIn ? { signIn: options.devices.signIn } : {}),
      ...(options.devices.account ? { account: options.devices.account } : {}),
      ...(options.devices.perception ? { perception: options.devices.perception } : {}),
      ...(options.devices.actions ? { actions: options.devices.actions } : {}),
      ...(options.devices.threadSignals ? { threadSignals: options.devices.threadSignals } : {}),
      ...(options.devices.vault ? { vault: options.devices.vault } : {}),
      ...(options.devices.browser ? { browser: options.devices.browser } : {}),
      ...(options.devices.passwords ? { passwords: options.devices.passwords } : {}),
      ...(options.devices.program ? { program: options.devices.program } : {}),
      ...(chromeTokens ? { chromeTokens } : {}),
      ...appAndLookPorts(options.devices),
      ...(options.devices.notifications ? { notifications: options.devices.notifications } : {}),
      ...(options.devices.voiceGates ? { voiceGates: options.devices.voiceGates } : {}),
      ...(options.devices.prefetch ? { prefetch: options.devices.prefetch } : {}),
      ...(options.devices.speech ? { speech: options.devices.speech } : {}),
      ...(voice ? { voiceCalls: true } : {}),
      ...(voice?.show ? { showInVoiceCall: voice.show } : {}),
      ...(voice?.read ? { readInVoiceCall: voice.read } : {}),
      ...(options.devices.exportArchive ? { exportArchive: options.devices.exportArchive } : {}),
      ...(options.devices.readExecutionImage
        ? { readExecutionImage: options.devices.readExecutionImage }
        : {}),
      ...(options.files
        ? {
            readFile: async ({ authentication, fileId }) => {
              const content = await (options.files as HttpGatewayFilesPort).content({
                authentication,
                agentId: browserConfiguration.agentId,
                fileId,
              });
              return {
                bytes: content.bytes,
                mediaType: content.mediaType,
                fileName: content.fileName,
              };
            },
            readSentFile: async ({ authentication, ref }) => {
              const content = await (options.files as HttpGatewayFilesPort).sentOriginal({
                authentication,
                agentId: browserConfiguration.agentId,
                ref,
              });
              return {
                bytes: content.bytes,
                mediaType: content.mediaType,
                fileName: content.fileName,
              };
            },
          }
        : {}),
      authority: {
        agentId: browserConfiguration.agentId,
        deploymentId: browserConfiguration.deploymentId,
        authorityEpoch: browserConfiguration.authorityEpoch,
        fencingToken: browserConfiguration.fencingToken,
      },
      threadGateway: options.threadGateway,
      gateways: {
        ...(options.gatewayV2 ? { v2: options.gatewayV2 } : {}),
        "thread-v3": options.threadGateway,
      },
      audit: options.devices.audit,
      ...(options.devices.onAuditFailed ? { onAuditFailed: options.devices.onAuditFailed } : {}),
      ...(options.devices.push ? { push: options.devices.push } : {}),
      protectText: async (input) =>
        (
          await payloadAdmission.protect({
            authentication: input.authentication,
            idempotencyKey: input.idempotencyKey,
            content: input.content,
            dataClassification: input.dataClassification ?? "private",
            contentType: input.contentType ?? "text/plain",
          })
        ).payloadRef,
      ...(options.devices.listVoiceTiming
        ? { listVoiceTiming: options.devices.listVoiceTiming }
        : {}),
      ...(options.devices.recordVoiceTiming
        ? { recordVoiceTiming: options.devices.recordVoiceTiming }
        : {}),
      ...(options.devices.chatAttachments
        ? { chatAttachments: options.devices.chatAttachments }
        : {}),
      ...(options.devices.chatFiles ? { chatFiles: options.devices.chatFiles } : {}),
      ...(options.devices.actionFiles ? { actionFiles: options.devices.actionFiles } : {}),
      ...(options.devices.phoneErrands ? { phoneErrands: options.devices.phoneErrands } : {}),
      ...(options.devices.chatModels ? { chatModels: options.devices.chatModels } : {}),
      streamThreadEvents: streamThreadGatewayEvents,
      ...(options.payloadRead
        ? {
            readPayload: ({ authentication, payloadRef }) =>
              (options.payloadRead as HttpGatewayPayloadReadPort).read({
                authentication,
                agentId: browserConfiguration.agentId,
                payloadRef,
              }),
          }
        : {}),
      ...(deviceWatchExecution
        ? {
            streamExecution: (input) =>
              streamThreadExecutionEvents({ ...input, watch: deviceWatchExecution }),
          }
        : {}),
      setStreamHeaders: (reply) => {
        setSecurityHeaders(reply);
        reply
          .header("cache-control", "no-cache, no-store")
          .header("connection", "keep-alive")
          .header("x-accel-buffering", "no")
          .type(SSE_CONTENT_TYPE);
      },
      sendJson,
      rejectNotAllowed: () => {
        throw new PairedDeviceError(PAIRED_DEVICE_ERROR_CODES.PATH_NOT_ALLOWED, 404);
      },
      rejectBody: (statusCode) => {
        if (statusCode === 413)
          throw new PairedDeviceError(PAIRED_DEVICE_ERROR_CODES.BODY_TOO_LARGE, 413);
        throw new HttpGatewayError(HTTP_GATEWAY_ERROR_CODES.BODY_INVALID, statusCode);
      },
      rejectError: (error) => {
        throw error;
      },
    });
  }

  const closedAccount = options.closedAccount;
  if (closedAccount) {
    app.register(
      async (device) => {
        device.removeAllContentTypeParsers();
        device.addContentTypeParser(
          "application/json",
          { parseAs: "buffer" },
          (_request, body, done) => done(null, body),
        );
        registerSignInRoutes(device, {
          signIn: () => closedAccount.signIn,
          json: (request) => jsonObject(request.body),
          sendJson,
        });
      },
      { prefix: DEVICE_API_PREFIX },
    );
    app.setNotFoundHandler(async () => {
      throw new PairedDeviceError(PAIRED_DEVICE_ERROR_CODES.ACCOUNT_CLOSED, 410);
    });
    return app;
  }

  app.setNotFoundHandler((_request, reply) =>
    sendJson(reply, 404, { error: { code: HTTP_GATEWAY_ERROR_CODES.STATIC_NOT_FOUND } }),
  );

  return app;
}
