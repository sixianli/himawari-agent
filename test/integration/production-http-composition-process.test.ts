import { type ChildProcessWithoutNullStreams, execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { chmod, cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, request as requestHttp, type ServerResponse } from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { createAgentId, createDeploymentId, createOwnerId } from "@himawari-agent/domain";
import { PI_CONTAINER_RUNNER_INPUT_VARIABLE } from "@himawari-agent/execution-contracts";
import {
  type ClientGateway,
  findClientCapability,
  requiredClientTier,
} from "@himawari-agent/gateway-contracts";
import { openQualifiedDatabase } from "@himawari-agent/persistence-sqlite";
import { openMigratedDatabase } from "@himawari-agent/persistence-sqlite/test-support";
import {
  generateSetupCode,
  initializeStateRoot,
  writeAuthorityFile,
  writeSetupCode,
} from "@himawari-agent/platform-node";
import {
  BACKGROUND_OUTCOME_INTERRUPTED,
  CHAT_MEMORY_SNAPSHOT_MARKER,
  CONVERSATION_RECALL_HEADER,
} from "@himawari-agent/prompt-catalog";
import type {
  UserComputerCommandRef,
  UserComputerExecInput,
  UserComputerExecResult,
} from "@himawari-agent/runtime-sandbox/computers";
import {
  buildDeviceTestRequest,
  generateDeviceTestKeyPair,
  SoftwarePasskey,
} from "@himawari-agent/testing";
import { settleGenerated } from "@himawari-agent/testing/generated-files";
import { testTemporaryRoot } from "@himawari-agent/testing/temporary-root";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import {
  installLocalEmbeddingModel,
  LOCAL_EMBEDDING_DIMENSIONS,
  LOCAL_EMBEDDING_MODEL,
  localEmbeddingDescriptor,
} from "../../apps/agent-service/test/local-embedding.fixture.ts";
import { serveUserComputers } from "../../packages/runtime-sandbox/src/user-computer/protocol.ts";
import { computerCommandUnknown } from "../../packages/runtime-sandbox/src/user-computer/types.ts";
import { isAgentRequest } from "../fixtures/agent-request.ts";
import { installTestNodeRuntime, type TestNodeRuntime } from "../fixtures/node-runtime.ts";
import { readRequestBody } from "../fixtures/request-body.ts";

const FILE_SAFETY_RULE = "修改或删除文件前先确认路径和内容";

const repositoryRoot = fileURLToPath(new URL("../../", import.meta.url));
const childFixture = path.join(
  repositoryRoot,
  "test/fixtures/production-http-composition-child.mjs",
);
const ownerId = "owner-production-process";
const agentId = "agent-production-process";
const deploymentId = "deployment-production-process";
const authority = { deploymentId, authorityEpoch: 2, fencingToken: 7 };
const publicOrigin = "https://agent.example.test";
const searchKey = "11".repeat(32);
const payloadKey = "22".repeat(32);
const PROCESS_SETUP_TIMEOUT_MS = 240_000;
const PROCESS_CLEANUP_TIMEOUT_MS = 30_000;
const CHILD_EXIT_TIMEOUT_MS = 5_000;
const PROCESS_REQUEST_TIMEOUT_MS = 10_000;
const PROCESS_RESPONSE_BODY_MAX_BYTES = 1_048_576;
const cleanupRoots: string[] = [];
const children = new Set<ChildProcessWithoutNullStreams>();

let testRoot = "";
let runtimePrefix = "";
let installation: TestNodeRuntime | undefined;
let stateRoot = "";
let databasePath = "";
let secretDirectory = "";
let configurationPath = "";
let providerPort = 0;
let provider: ReturnType<typeof createServer> | undefined;
let providerAvailable = true;
type EmbeddingFailure =
  | "a failed computation"
  | "a vector of the wrong length"
  | "a stuck computation";
let embeddingFailure: EmbeddingFailure | undefined;
let releaseStuckEmbeddings: (() => void)[] = [];
let embedByCharacters = false;
let mainDiagnostics = "";
const providerRequests: Array<{
  readonly path: string;
  readonly accept: string | undefined;
  readonly receivedAt: number;
  body?: Readonly<Record<string, unknown>>;
  raw?: string;
}> = [];
type ChatReply = (
  | { readonly text: string }
  | { readonly tool: string; readonly input: object; readonly text?: string }
) & { readonly sentenceMs?: number };
let chatReply: ((input: Readonly<Record<string, unknown>>) => ChatReply) | undefined;
let chatGate: Promise<void> | undefined;
let sentencesSent = 0;
const answerFailedRead = (response: ServerResponse) => () => {
  if (response.destroyed || response.writableEnded) return;
  if (!response.headersSent) response.writeHead(500);
  response.end();
};

function characterVector(input: unknown, dimensions: number): number[] {
  const text =
    (Array.isArray(input) ? String(input[0]) : String(input)).split("Query: ").at(-1) ?? "";
  const vector = Array<number>(dimensions).fill(0);
  for (const character of text) {
    const slot = createHash("sha256").update(character).digest().readUInt32BE(0) % dimensions;
    vector[slot] = (vector[slot] ?? 0) + 1;
  }
  return vector;
}

type HttpResult = {
  readonly status: number;
  readonly headers: Headers;
  readonly body: unknown;
  readonly raw: string;
};

function recoverEmbeddings() {
  embeddingFailure = undefined;
  for (const release of releaseStuckEmbeddings) release();
  releaseStuckEmbeddings = [];
}

const isEmbeddingCall = ({ path: route }: { readonly path: string }) => route === "/v1/embeddings";
const isChatCall = ({ path: route }: { readonly path: string }) => route === "/v1/chat/completions";

async function listenProvider(): Promise<void> {
  provider = createServer((request, response) => {
    const requestPath = request.url ?? "/";
    const capturedRequest = {
      path: requestPath,
      accept: typeof request.headers.accept === "string" ? request.headers.accept : undefined,
      receivedAt: performance.now(),
    } as (typeof providerRequests)[number];
    providerRequests.push(capturedRequest);
    if (!providerAvailable) {
      response.writeHead(503, { connection: "close" });
      response.end();
      return;
    }
    if (requestPath === "/v1/embeddings") {
      if (embeddingFailure === "a failed computation") {
        response.writeHead(500);
        response.end();
        return;
      }
      void readRequestBody(request)
        .then(async (body) => {
          const input = JSON.parse(body);
          capturedRequest.body = input;
          if (embeddingFailure === "a stuck computation")
            await new Promise<void>((resolve) => releaseStuckEmbeddings.push(resolve));
          const dimensions =
            embeddingFailure === "a vector of the wrong length" ? 8 : input.dimensions;
          response.writeHead(200, { "content-type": "application/json" });
          response.end(
            JSON.stringify({
              object: "list",
              model: input.model,
              data: [
                {
                  object: "embedding",
                  index: 0,
                  embedding: embedByCharacters
                    ? characterVector(input.input, dimensions)
                    : Array(dimensions).fill(0.1),
                },
              ],
            }),
          );
        })
        .catch(answerFailedRead(response));
      return;
    }
    if (requestPath === "/v1/chat/completions") {
      void readRequestBody(request)
        .then(async (body) => {
          const input = JSON.parse(body);
          capturedRequest.body = input;
          capturedRequest.raw = body;
          if (isAgentRequest({ path: requestPath, body: input })) await chatGate;
          const reply = chatReply?.(input) ?? { text: "安装后的持久回答" };
          response.writeHead(200, { "content-type": "text/event-stream" });
          const send = (delta: object) =>
            response.write(
              `data: ${JSON.stringify({
                id: "completion-installed",
                object: "chat.completion.chunk",
                created: Math.floor(Date.now() / 1000),
                model: input.model,
                choices: [{ index: 0, delta, finish_reason: null }],
              })}\n\n`,
            );
          if (reply.sentenceMs !== undefined)
            for (const sentence of reply.text?.split(/(?<=。)/u) ?? []) {
              send({ role: "assistant", content: sentence });
              sentencesSent += 1;
              await new Promise((resolve) => setTimeout(resolve, reply.sentenceMs));
            }
          else if (reply.text !== undefined) send({ role: "assistant", content: reply.text });
          if ("tool" in reply)
            send({
              role: "assistant",
              tool_calls: [
                {
                  index: 0,
                  id: `call-${providerRequests.length}`,
                  type: "function",
                  function: { name: reply.tool, arguments: JSON.stringify(reply.input) },
                },
              ],
            });
          response.write(
            `data: ${JSON.stringify({
              id: "completion-installed",
              object: "chat.completion.chunk",
              model: input.model,
              choices: [
                {
                  index: 0,
                  delta: {},
                  finish_reason: "tool" in reply ? "tool_calls" : "stop",
                },
              ],
              usage: {
                prompt_tokens: 10,
                completion_tokens: 5,
                total_tokens: 15,
              },
            })}\n\n`,
          );
          response.end("data: [DONE]\n\n");
        })
        .catch(answerFailedRead(response));
      return;
    }
    if (requestPath === "/v1/models") {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(
        JSON.stringify({
          object: "list",
          data: [{ id: "deepseek-v4.1-flash", object: "model", context_window: 32768 }],
        }),
      );
      return;
    }
    response.writeHead(404);
    response.end();
  });
  await new Promise<void>((resolve, reject) => {
    provider?.once("error", reject);
    provider?.listen({ host: "127.0.0.1", port: 0 }, () => resolve());
  });
  const address = provider.address();
  if (!address || typeof address === "string") throw new Error("Provider has no bound port");
  providerPort = address.port;
}

async function closeProvider(): Promise<void> {
  if (!provider) return;
  const current = provider;
  provider = undefined;
  if (!current.listening) return;
  await new Promise<void>((resolve, reject) => {
    current.close((error) => (error ? reject(error) : resolve()));
  });
}

function rawConfiguration(): Record<string, unknown> {
  return {
    schemaVersion: "himawari.configuration.v1",
    deploymentId,
    ownerId,
    agentId,
    stateRoot,
    runtimeDirectory: path.join(stateRoot, "runtime"),
    cacheDirectory: path.join(stateRoot, "cache"),
    publicOrigin,
    publicMode: true,
    http: {
      listenHost: "127.0.0.1",
      listenPort: 0,
      maximumBodyBytes: 256 * 1024,
      heartbeatMilliseconds: 15_000,
    },
    identity: {
      kind: "built-in",
      recentAuthentication: {
        maximumAgeMilliseconds: 900_000,
        clockSkewMilliseconds: 30_000,
      },
    },
    modelDescriptors: [
      {
        ref: "model-primary",
        role: "primary",
        provider: "deterministic",
        model: "deterministic-primary",
        version: "v1",
        disclosure: "local_only",
        secretRef: null,
        capabilities: ["text"],
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        priority: 1,
        name: "Production process primary",
        api: "openai-completions",
        reasoning: false,
        input: ["text"],
        contextWindow: 32768,
        maxTokens: 1024,
      },
      {
        ref: "model-embedding",
        role: "embedding",
        provider: "deterministic",
        model: "deterministic-embedding",
        version: "v1",
        disclosure: "local_only",
        secretRef: null,
        capabilities: ["embedding"],
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        dimensions: 16,
      },
    ],
    memory: {
      version: "3.3.1",
      storagePath: path.join(stateRoot, "data", "memory"),
      dimensions: 16,
    },
    repositoryAllowlistRefs: [],
    secretReferences: [
      { ref: "payload-kek", version: "v1", purpose: "payload-encryption", scope: "agent" },
      { ref: "identity-csrf", version: "v1", purpose: "thread-search", scope: "agent" },
    ],
    concurrency: { totalRuns: 4, foregroundReserved: 1, perCategory: { foreground: 2 } },
    deadlines: { runMs: 60_000, workerRequestMs: 5_000, providerRequestMs: 5_000 },
  };
}

async function httpRequest(
  address: string,
  requestPath: string,
  init: RequestInit = {},
): Promise<HttpResult> {
  const target = new URL(requestPath, address);
  if (target.protocol !== "http:" || target.hostname !== "127.0.0.1") {
    throw new Error(`Production HTTP process test requires a loopback HTTP child: ${target}`);
  }
  const headers = new Headers(init.headers);
  if (!headers.has("host")) headers.set("host", "agent.example.test");
  if (!headers.has("origin")) headers.set("origin", publicOrigin);
  if (!headers.has("sec-fetch-site")) headers.set("sec-fetch-site", "same-origin");
  if (init.body !== undefined && !headers.has("content-type")) {
    headers.set("content-type", "application/json");
  }
  if (init.body !== undefined && typeof init.body !== "string") {
    throw new Error("Production HTTP process test only supports string request bodies");
  }

  const response = await new Promise<{
    readonly status: number;
    readonly headers: Headers;
    readonly raw: string;
  }>((resolve, reject) => {
    let settled = false;
    let timeout: ReturnType<typeof setTimeout> | undefined;
    let request: ReturnType<typeof requestHttp> | undefined;

    const finish = (callback: () => void): void => {
      if (settled) return;
      settled = true;
      if (timeout) clearTimeout(timeout);
      callback();
    };
    const fail = (error: unknown): void => {
      if (settled) return;
      request?.destroy();
      finish(() =>
        reject(
          new Error(
            `${init.method ?? "GET"} ${requestPath}: ${error instanceof Error ? error.message : String(error)}`,
          ),
        ),
      );
    };

    timeout = setTimeout(() => {
      fail(
        new Error(
          `Production HTTP process request timed out after ${PROCESS_REQUEST_TIMEOUT_MS}ms`,
        ),
      );
    }, PROCESS_REQUEST_TIMEOUT_MS);
    request = requestHttp(
      {
        hostname: target.hostname,
        path: `${target.pathname}${target.search}`,
        port: target.port,
        method: init.method ?? "GET",
        headers: Object.fromEntries([...headers]),
      },
      (incoming) => {
        let bodyBytes = 0;
        const chunks: Buffer[] = [];
        incoming.on("data", (chunk: Buffer | string) => {
          const buffer = Buffer.from(chunk);
          bodyBytes += buffer.byteLength;
          if (bodyBytes > PROCESS_RESPONSE_BODY_MAX_BYTES) {
            incoming.destroy();
            fail(
              new Error(
                `Production HTTP process response exceeded ${PROCESS_RESPONSE_BODY_MAX_BYTES} bytes`,
              ),
            );
            return;
          }
          chunks.push(buffer);
        });
        incoming.once("aborted", () => fail(new Error("Production HTTP process response aborted")));
        incoming.once("error", fail);
        incoming.once("end", () => {
          const responseHeaders = new Headers();
          for (const [name, value] of Object.entries(incoming.headers)) {
            if (Array.isArray(value)) {
              for (const item of value) responseHeaders.append(name, item);
            } else if (value !== undefined) {
              responseHeaders.set(name, value);
            }
          }
          finish(() =>
            resolve({
              status: incoming.statusCode ?? 0,
              headers: responseHeaders,
              raw: Buffer.concat(chunks).toString("utf8"),
            }),
          );
        });
      },
    );
    request.once("error", fail);
    request.end(init.body);
  });
  let body: unknown = null;
  if (response.raw) {
    try {
      body = JSON.parse(response.raw) as unknown;
    } catch {
      body = response.raw;
    }
  }
  return { status: response.status, headers: response.headers, body, raw: response.raw };
}

function jsonRequestBody(body: unknown): RequestInit {
  return { method: "POST", body: JSON.stringify(body) };
}

async function waitForChildReady(
  child: ChildProcessWithoutNullStreams,
): Promise<{ readonly address: string }> {
  return new Promise((resolve, reject) => {
    let output = "";
    let errors = "";
    let settled = false;
    const timeout = setTimeout(() => {
      if (!settled) reject(new Error(`HTTP child readiness timed out: ${errors}`));
    }, 20_000);
    const finish = (callback: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      callback();
    };
    child.stdout.on("data", (chunk: Buffer) => {
      output += chunk.toString("utf8");
      const line = output
        .split("\n")
        .find((candidate) => candidate.startsWith("HIMAWARI_PRODUCTION_HTTP_READY "));
      if (line) {
        try {
          finish(() => resolve(JSON.parse(line.slice("HIMAWARI_PRODUCTION_HTTP_READY ".length))));
        } catch (error) {
          finish(() => reject(error));
        }
      }
    });
    child.stderr.on("data", (chunk: Buffer) => {
      errors += chunk.toString("utf8");
    });
    child.once("exit", (code, signal) => {
      finish(() =>
        reject(new Error(`HTTP child exited before ready: ${code ?? signal}: ${errors}`)),
      );
    });
  });
}

async function startChild(): Promise<{
  readonly child: ChildProcessWithoutNullStreams;
  readonly address: string;
}> {
  const child = spawn(process.execPath, ["--no-global-search-paths", childFixture], {
    cwd: testRoot,
    stdio: ["pipe", "pipe", "pipe"],
    env: {
      ...process.env,
      HIMAWARI_TEST_RUNTIME_ROOT: path.join(runtimePrefix, "lib/himawari-agent"),
      HIMAWARI_TEST_CONFIGURATION: configurationPath,
      HIMAWARI_TEST_STATE_ROOT: stateRoot,
      HIMAWARI_TEST_DATABASE: databasePath,
      HIMAWARI_TEST_SECRET_DIRECTORY: secretDirectory,
      HIMAWARI_TEST_AUTHORITY: JSON.stringify(authority),
      NODE_PATH: "",
      NODE_OPTIONS: "",
    },
  });
  children.add(child);
  const ready = await waitForChildReady(child);
  return { child, address: ready.address };
}

async function stopChild(child: ChildProcessWithoutNullStreams): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) {
    children.delete(child);
    return;
  }
  const waitForExit = (timeoutMs: number): Promise<boolean> => {
    if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve(true);
    return new Promise((resolve) => {
      let settled = false;
      const timeout = setTimeout(() => {
        if (settled) return;
        settled = true;
        child.removeListener("exit", onExit);
        resolve(false);
      }, timeoutMs);
      const onExit = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        resolve(true);
      };
      child.once("exit", onExit);
    });
  };

  child.kill("SIGTERM");
  let exited = await waitForExit(CHILD_EXIT_TIMEOUT_MS);
  if (!exited) {
    child.kill("SIGKILL");
    exited = await waitForExit(CHILD_EXIT_TIMEOUT_MS);
  }
  if (!exited) {
    throw new Error("HTTP child did not exit after SIGKILL");
  }
  children.delete(child);
}

async function productionBrowserSettings(): Promise<Record<string, unknown>> {
  const instance = JSON.parse(
    await readFile(
      path.join(repositoryRoot, "scripts/delivery-mode/instances/andy-production.json"),
      "utf8",
    ),
  );
  return instance.configTargets.computers.browser;
}

async function initializeTestDatabase(): Promise<void> {
  databasePath = path.join((await initializeStateRoot(stateRoot)).data, "product.sqlite");
  const database = await openMigratedDatabase(databasePath);
  database.prepare("INSERT INTO owners (id, revision) VALUES (?, 0)").run(ownerId);
  database
    .prepare("INSERT INTO agents (id, owner_id, revision) VALUES (?, ?, 0)")
    .run(agentId, ownerId);
  database
    .prepare(
      `INSERT INTO deployments (
        id, owner_id, agent_id, revision, status, authority_epoch, fencing_token
      ) VALUES (?, ?, ?, 0, 'active', ?, ?)`,
    )
    .run(deploymentId, ownerId, agentId, authority.authorityEpoch, authority.fencingToken);
  database.close();
}

beforeAll(async () => {
  const { HIMAWARI_TEST_ARTIFACT: artifact, HIMAWARI_TEST_CONTEXT: contextFile } = process.env;
  if (!artifact || !contextFile) {
    throw new Error(
      "PROCESS_HTTP_TEST_REQUIRES_PREBUILT_ARTIFACT: provide HIMAWARI_TEST_ARTIFACT and HIMAWARI_TEST_CONTEXT",
    );
  }
  testRoot = await mkdtemp(path.join(os.tmpdir(), "himawari-production-http-process-"));
  cleanupRoots.push(testRoot);
  stateRoot = await mkdtemp(`${testTemporaryRoot()}/hma-http-state-`);
  cleanupRoots.push(stateRoot);
  secretDirectory = path.join(testRoot, "secrets");
  configurationPath = path.join(testRoot, "configuration.json");
  await mkdir(secretDirectory, { mode: 0o700 });
  await writeFile(path.join(secretDirectory, "payload-kek.v1"), payloadKey, { mode: 0o600 });
  await writeFile(path.join(secretDirectory, "identity-csrf.v1"), searchKey, { mode: 0o600 });
  await listenProvider();
  await initializeTestDatabase();
  await writeFile(configurationPath, JSON.stringify(rawConfiguration()), { mode: 0o600 });
  await chmod(configurationPath, 0o600);
  installation = await installTestNodeRuntime("PROCESS_HTTP");
  runtimePrefix = installation.prefix;
  process.stderr.write(
    `[production-http-process] node runtime install elapsed ${installation.installElapsedMs}ms${
      installation.shared ? " (shared installation reused read-only)" : ""
    }\n`,
  );
}, PROCESS_SETUP_TIMEOUT_MS);

afterAll(async () => {
  const cleanupErrors: unknown[] = [];
  await installation?.close();
  await Promise.all(
    [...children].map(async (child) => {
      try {
        await stopChild(child);
      } catch (error) {
        cleanupErrors.push(error);
      }
    }),
  );
  await closeProvider();
  if (cleanupErrors.length > 0) {
    throw cleanupErrors[0];
  }
  await Promise.all(
    cleanupRoots.splice(0).map((root) => rm(root, { recursive: true, force: true, maxRetries: 5 })),
  );
}, PROCESS_CLEANUP_TIMEOUT_MS);

describe("production HTTP composition over a real installed process", { timeout: 120_000 }, () => {
  it("keeps durable SQLite and fail-closed routes across restart", async () => {
    let running = await startChild();
    let appAddress = running.address;
    try {
      expect(new URL(appAddress).hostname).toBe("127.0.0.1");

      const missingV1 = await httpRequest(
        appAddress,
        "/api/gateway/v1/commands",
        jsonRequestBody({}),
      );
      expect(missingV1.status).toBe(404);
      const missingBreakGlass = await httpRequest(appAddress, "/break-glass", jsonRequestBody({}));
      expect(missingBreakGlass.status).toBe(404);

      const device = await installedDevice(() => appAddress);
      const unsigned = await httpRequest(
        appAddress,
        "/api/device/v1/threads",
        jsonRequestBody({ requestId: "device-request-unsigned-01", answerLocale: "zh-CN" }),
      );
      expect(unsigned.status).toBe(401);
      const created = await device.post("threads", {
        requestId: "device-request-production-process",
        answerLocale: "zh-CN",
      });
      expect(created.status, created.raw).toBe(200);
      expect(created.body).toMatchObject({
        type: "thread.command_result",
        payload: { threadRevision: 1, replayed: false },
      });
      const threadId = (created.body as { payload: { threadId: string } }).payload.threadId;
      const submitMessage = {
        messageId: "message-production-process-owner",
        threadId,
        expectedRevision: 1,
        text: "hello from the process owner",
      };
      const admitted = await device.post("messages", submitMessage);
      expect(admitted.status, admitted.raw).toBe(200);
      expect(admitted.body).toMatchObject({
        type: "thread.command_result",
        payload: { threadRevision: 2, replayed: false },
      });
      const detail = () =>
        device.gateway({
          gateway: "thread-v3",
          type: "thread.detail",
          messageId: `message:production-process-detail:${Date.now()}`,
          payload: { threadId, afterSequence: 0, limit: 10 },
        });
      const accepted = await detail();
      expect(accepted.status, accepted.raw).toBe(200);
      expect(accepted.body).toMatchObject({
        payload: { thread: { revision: 2 }, runs: [{ status: "accepted" }] },
      });

      const exportStart = await device.gateway({
        gateway: "v2",
        type: "data.export.start",
        messageId: "message-production-process-export",
        idempotencyKey: "production-process-export",
        dataClassification: "private",
        risk: "low",
        payload: {},
      });
      expect(exportStart.status, exportStart.raw).toBe(200);
      const exportId = (exportStart.body as { resultRef: string }).resultRef;
      await expect
        .poll(
          async () => {
            const status = await device.gateway({
              gateway: "v2",
              type: "data.export.status.read",
              messageId: `message-production-process-export-status-${Date.now()}`,
              dataClassification: "private",
              risk: "low",
              payload: { exportId },
            });
            return (status.body as { payload: { state: string } }).payload.state;
          },
          { timeout: 30_000, interval: 100 },
        )
        .toBe("ready");
      const exported = await device.request("GET", "data-export/archive", undefined, {
        query: `exportId=${encodeURIComponent(exportId)}`,
      });
      expect(exported.status).toBe(200);
      expect(exported.headers.get("content-type")).toBe("application/zip");
      expect(exported.headers.get("cache-control")).toBe("no-store");
      expect(exported.raw.startsWith("PK")).toBe(true);
      const anonymousExport = await httpRequest(
        appAddress,
        `/api/device/v1/data-export/archive?exportId=${encodeURIComponent(exportId)}`,
      );
      expect(anonymousExport.status).toBe(401);

      providerAvailable = false;
      const readWithoutProvider = await detail();
      expect(readWithoutProvider.status, readWithoutProvider.raw).toBe(200);
      expect(readWithoutProvider.body).toMatchObject({
        payload: { thread: { revision: 2 }, runs: [{ status: "accepted" }] },
      });
      providerAvailable = true;

      await stopChild(running.child);
      running = await startChild();
      appAddress = running.address;
      const replay = await device.post("messages", submitMessage);
      expect(replay.status, replay.raw).toBe(200);
      expect(replay.body).toMatchObject({
        type: "thread.command_result",
        payload: { threadRevision: 2, replayed: true },
      });
      const detailAfterRestart = await detail();
      expect(detailAfterRestart.status, detailAfterRestart.raw).toBe(200);
      expect(detailAfterRestart.body).toMatchObject({
        payload: { thread: { revision: 2 }, runs: [{ status: "accepted" }] },
      });
    } finally {
      await stopChild(running.child);
    }
  });
});

const WORKSPACE_GRANT_ID = "directory-installed";
const WORKSPACE_PATH = "/srv/himawari/workspace-installed";

type ServiceEvent = Readonly<Record<string, unknown>> & { readonly event: string };

async function writeRelease(name: string): Promise<string> {
  const prefix = path.join(testRoot, "releases", name);
  await mkdir(path.join(prefix, "bin"), { recursive: true });
  const launch = async (entry: string, command: readonly string[]) =>
    writeFile(
      path.join(prefix, "bin", entry),
      `#!/bin/sh\nexec ${command.map((part) => `'${part}'`).join(" ")} "$@"\n`,
      { mode: 0o755 },
    );
  await launch("himawari-agent-service", [
    process.execPath,
    "--no-global-search-paths",
    path.join(repositoryRoot, "test/fixtures/production-service-main-child.mjs"),
  ]);
  return prefix;
}

async function startSupervisedPair(env: NodeJS.ProcessEnv) {
  const handoverFile = path.join(testRoot, "handover.json");
  const supervisor = spawn(
    process.execPath,
    [
      path.join(
        repositoryRoot,
        "scripts/delivery-mode/packet-template/systemd/pair-supervisor.mjs",
      ),
      ...["--prefix", await writeRelease("serving")],
      ...["--config", configurationPath],
      ...["--handover-file", handoverFile],
    ],
    { cwd: testRoot, stdio: ["pipe", "pipe", "pipe"], env },
  );
  children.add(supervisor);
  const events: ServiceEvent[] = [];
  const addresses: string[] = [];
  for (const stream of [supervisor.stdout, supervisor.stderr]) {
    let pending = "";
    stream.on("data", (chunk: Buffer) => {
      process.stderr.write(`[installed-pair] ${chunk.toString("utf8")}`);
      const lines = (pending + chunk.toString("utf8")).split("\n");
      pending = lines.pop() ?? "";
      for (const line of lines) {
        if (line.startsWith("HIMAWARI_PRODUCTION_HTTP_READY "))
          addresses.push(
            JSON.parse(line.slice("HIMAWARI_PRODUCTION_HTTP_READY ".length)).address as string,
          );
        else if (line.startsWith("{")) events.push(JSON.parse(line) as ServiceEvent);
      }
    });
  }
  const waitForEvent = async (event: string, fields: Readonly<Record<string, unknown>> = {}) => {
    let found: ServiceEvent | undefined;
    await expect
      .poll(
        () => {
          found = events.find(
            (candidate) =>
              candidate.event === event &&
              Object.entries(fields).every(([name, value]) => candidate[name] === value),
          );
          return found?.event;
        },
        { timeout: 60_000, interval: 50 },
      )
      .toBe(event);
    return found as ServiceEvent;
  };
  const request = async (action: string, fields: Readonly<Record<string, string>> = {}) => {
    await writeFile(handoverFile, JSON.stringify({ requestId: action, action, ...fields }), {
      mode: 0o644,
    });
    supervisor.kill("SIGUSR2");
  };
  await expect
    .poll(() => addresses.length, { timeout: 60_000, interval: 50 })
    .toBeGreaterThanOrEqual(1);
  return {
    supervisor,
    events,
    waitForEvent,
    address: () => addresses.at(-1) as string,
    standBy: async (runPolicy: Readonly<Record<string, unknown>> = {}) => {
      const serving = JSON.parse(await readFile(configurationPath, "utf8"));
      await writeFile(
        configurationPath,
        JSON.stringify({
          ...serving,
          runtimeDirectory: path.join(stateRoot, "runtime", "next"),
          runPolicy: { ...serving.runPolicy, ...runPolicy },
        }),
        { mode: 0o600 },
      );
      await request("start-next", {
        prefix: await writeRelease("next"),
        config: configurationPath,
      });
      await waitForEvent("startup.step", { step: "standby" });
    },
    retire: () => request("retire-current"),
    waitForNext: async () => {
      await waitForEvent("pair.retired");
      await expect.poll(() => addresses.length, { timeout: 60_000, interval: 50 }).toBe(2);
    },
  };
}

async function openInstalledMain(
  options: {
    readonly coding?: boolean;
    readonly runPolicy?: Record<string, unknown>;
    readonly supervised?: boolean;
    readonly computerSocket?: string;
    readonly deviceKind?: InstalledDeviceKind;
  } = {},
) {
  const coding = options.coding || options.computerSocket !== undefined;
  stateRoot = await mkdtemp(`${testTemporaryRoot()}/hma-main-state-`);
  cleanupRoots.push(stateRoot);
  await initializeTestDatabase();
  providerAvailable = true;
  const raw = rawConfiguration();
  const models = raw["modelDescriptors"] as Array<Record<string, unknown>>;
  const [primary] = models;
  raw["modelDescriptors"] = [
    {
      ...primary,
      provider: "magpie",
      model: "deepseek-v4.1-flash",
      cost: { input: 0.3, output: 2.4, cacheRead: 0.3, cacheWrite: 0.3 },
      baseUrl: `http://127.0.0.1:${providerPort}/v1`,
      disclosure: "trusted_remote",
      secretRef: "magpie-api-key",
    },
    localEmbeddingDescriptor(await installLocalEmbeddingModel(stateRoot)),
  ];
  raw["memory"] = {
    ...(raw["memory"] as Record<string, unknown>),
    dimensions: LOCAL_EMBEDDING_DIMENSIONS,
  };
  raw["runPolicy"] = {
    ...options.runPolicy,
    version: "installed-policy-v1",
    memoryLimit: 10,
    ...(coding
      ? {
          coding: {
            hostId: "host-installed",
            grantId: WORKSPACE_GRANT_ID,
            capabilityRef: "installed.coding",
            capabilityVersion: "1.0.0",
            maximumBytes: 4096,
            enabledTools: options.computerSocket === undefined ? ["read"] : ["read", "bash"],
          },
        }
      : {}),
    ...(options.computerSocket === undefined
      ? {}
      : { userComputers: { socketPath: options.computerSocket } }),
  };
  if (options.computerSocket !== undefined)
    raw["deadlines"] = { ...(raw["deadlines"] as object), commandWaitMs: 1000 };
  if (coding) {
    const seeded = openQualifiedDatabase(databasePath);
    try {
      seeded
        .prepare(
          "INSERT INTO product_state_records (key, owner_id, agent_id, revision, value_json, updated_at) VALUES (?, ?, ?, 1, ?, ?)",
        )
        .run(
          `host-workspace:directory-grant:${WORKSPACE_GRANT_ID}`,
          ownerId,
          agentId,
          JSON.stringify({
            id: WORKSPACE_GRANT_ID,
            revision: 1,
            hostId: "host-installed",
            canonicalRootId: "root-installed",
            displayPath: WORKSPACE_PATH,
            operations:
              options.computerSocket === undefined ? ["read"] : ["read", "create", "update"],
            dataClassification: "private",
            disclosure: "model",
            pathPolicy: "same_filesystem_no_links",
            mountPolicy: "fixed_device",
            authorizationRef: "authorization-installed",
            expiresAt: "2099-01-01T00:00:00.000Z",
            revokedAt: null,
          }),
          new Date().toISOString(),
        );
    } finally {
      seeded.close();
    }
  }
  raw["secretReferences"] = [
    ...(raw["secretReferences"] as object[]),
    {
      ref: "magpie-api-key",
      version: "v1",
      purpose: "model-provider-auth",
      scope: "agent",
    },
  ];
  await writeFile(path.join(secretDirectory, "magpie-api-key.v1"), "local-provider-fixture", {
    mode: 0o600,
  });
  await writeFile(configurationPath, JSON.stringify(raw), { mode: 0o600 });
  const layout = await initializeStateRoot(stateRoot);
  await writeAuthorityFile(layout, {
    ownerId: createOwnerId(ownerId),
    agentId: createAgentId(agentId),
    id: createDeploymentId(deploymentId),
    revision: 0,
    status: "active",
    authorityEpoch: authority.authorityEpoch,
    fencingToken: authority.fencingToken,
    transferId: null,
  });
  const args = ["--config", configurationPath, "--profile", "production"];
  const env = {
    ...process.env,
    NODE_PATH: "",
    NODE_OPTIONS: "",
    HIMAWARI_TEST_RUNTIME_ROOT: path.join(runtimePrefix, "lib/himawari-agent"),
    HIMAWARI_TEST_CONFIGURATION: configurationPath,
    HIMAWARI_TEST_SECRET_DIRECTORY: secretDirectory,
    HIMAWARI_TEST_MODEL_URL: `http://127.0.0.1:${providerPort}/v1`,
  };
  const start = async () => {
    const main = spawn(
      process.execPath,
      [
        "--no-global-search-paths",
        path.join(repositoryRoot, "test/fixtures/production-service-main-child.mjs"),
        ...args,
      ],
      { cwd: testRoot, stdio: ["pipe", "pipe", "pipe"], env },
    );
    children.add(main);
    main.stdout.on("data", (chunk: Buffer) =>
      process.stderr.write(`[installed-main] ${chunk.toString("utf8")}`),
    );
    main.stderr.on("data", (chunk: Buffer) => {
      mainDiagnostics += chunk.toString("utf8");
      process.stderr.write(`[installed-main-error] ${chunk.toString("utf8")}`);
    });
    const ready = await waitForChildReady(main);
    return { main, address: ready.address };
  };
  const pair = options.supervised ? await startSupervisedPair(env) : undefined;
  let running = pair ? undefined : await start();
  const stop = async () => {
    if (pair) return stopChild(pair.supervisor);
    if (!running) return;
    await stopChild(running.main);
  };
  const serving = () => {
    if (!running) throw new Error("SUPERVISED_PAIR_HAS_NO_SEPARATE_PROCESSES");
    return running;
  };
  const device = await installedDevice(
    () => pair?.address() ?? serving().address,
    options.deviceKind,
  );
  const upload = async (name: string, content: string) => {
    const response = await device.post("payloads/text/new", {
      idempotencyKey: deviceKey(name),
      content,
      dataClassification: "private",
    });
    expect(response.status, response.raw).toBe(201);
    return (response.body as { payloadRef: string }).payloadRef;
  };
  const command = async (type: string, key: string, payload: object) => {
    const result = await device.gateway({
      gateway: "thread-v3",
      type,
      messageId: `message:${key}`,
      idempotencyKey: key,
      payload,
    });
    expect(result.status, result.raw).toBe(200);
  };
  const query = (type: string, payload: object) =>
    device.gateway({
      gateway: "thread-v3",
      type,
      messageId: `message:${type}:${Date.now()}`,
      payload,
    });
  const readAnswer = async (detail: HttpResult, runId?: string) => {
    const payload = detail.body as {
      payload: { messages: Array<{ role: string; contentRef: string; runId?: string | null }> };
    };
    const answer = payload.payload.messages.find(
      (message) => message.role === "agent" && (runId === undefined || message.runId === runId),
    );
    if (!answer) throw new Error("PERSISTENT_ANSWER_MISSING");
    const read = await device.post("payloads/text", { refs: [answer.contentRef] });
    expect(read.status, read.raw).toBe(200);
    expect(read.body).toMatchObject({
      items: { [answer.contentRef]: { text: "安装后的持久回答" } },
    });
  };
  const submit = async (input: {
    threadId: string;
    expectedRevision: number;
    name: string;
    content: string;
  }) => {
    const messageId = deviceKey(input.name);
    const result = await device.post("messages", {
      messageId,
      threadId: input.threadId,
      expectedRevision: input.expectedRevision,
      text: input.content,
    });
    expect(result.status, result.raw).toBe(200);
    return deviceRunId(device.deviceId, messageId);
  };
  return {
    device,
    upload,
    command,
    query,
    readAnswer,
    submit,
    pair,
    running: serving,
    restart: async () => {
      await stop();
      running = await start();
    },
    stop,
  };
}

async function waitForRunToLeaveExecution(
  service: Awaited<ReturnType<typeof openInstalledMain>>,
  threadId: string,
  runId: string,
) {
  const deadline = Date.now() + 20_000;
  for (;;) {
    const detail = await service.query("thread.detail", {
      threadId,
      afterSequence: 0,
      limit: 100,
    });
    expect(detail.status).toBe(200);
    const run = (
      detail.body as { payload: { runs: Array<{ runId: string; status: string }> } }
    ).payload.runs.find((candidate) => candidate.runId === runId);
    if (run && !["accepted", "building_context", "running"].includes(run.status))
      return { detail, run };
    if (Date.now() >= deadline) return { detail, run };
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

function indexedTurns(threadId: string) {
  const database = openQualifiedDatabase(databasePath);
  try {
    return {
      turns: database
        .prepare(
          "SELECT first_sequence AS firstSequence, embedding IS NOT NULL AS embedded FROM conversation_turns WHERE thread_id = ? ORDER BY first_sequence",
        )
        .all(threadId) as { firstSequence: number; embedded: number }[],
      chargedToTurns: (
        database
          .prepare(
            "SELECT count(*) AS count FROM model_invocation_identities WHERE source = 'embedding' AND logical_slot LIKE 'conversation-turn-%'",
          )
          .get() as { count: number }
      ).count,
    };
  } finally {
    database.close();
  }
}

function readRunBilling(database: ReturnType<typeof openQualifiedDatabase>, runId: string) {
  const identities = database
    .prepare(
      "SELECT invocation_id AS invocationId, source, provider, model, status, actual_cost_micros AS actualCostMicros, budget_account_id AS accountId, budget_operation_key AS operationKey FROM model_invocation_identities WHERE run_id = ? ORDER BY invocation_id",
    )
    .all(runId) as {
    invocationId: string;
    source: string;
    status: string;
    actualCostMicros: number;
    accountId: string;
    operationKey: string;
  }[];
  const allocations = database
    .prepare(
      "SELECT account_id AS accountId, operation_key AS operationKey, status, actual_cost_micros AS actualCostMicros FROM model_budget_allocations WHERE account_id IN (SELECT budget_account_id FROM model_invocation_identities WHERE run_id = ?) ORDER BY account_id, operation_key",
    )
    .all(runId) as {
    accountId: string;
    operationKey: string;
    status: string;
    actualCostMicros: number;
  }[];
  const accounts = database
    .prepare(
      "SELECT account_id AS accountId, spent_cost_micros AS spentCostMicros FROM model_budget_accounts WHERE account_id IN (SELECT budget_account_id FROM model_invocation_identities WHERE run_id = ?) ORDER BY account_id",
    )
    .all(runId) as { accountId: string; spentCostMicros: number }[];
  return { identities, allocations, accounts };
}

function answerBySaving(memory: { readonly text: string; readonly quote: string }) {
  return (input: Readonly<Record<string, unknown>>): ChatReply => {
    if (!isAgentRequest({ path: "/v1/chat/completions", body: input }))
      return { text: "安装后的持久回答" };
    const messages = input["messages"] as { role: string }[];
    return messages.at(-1)?.role === "tool"
      ? { text: "好的" }
      : {
          tool: "memory_create",
          input: {
            text: memory.text,
            category: "event",
            source: "owner_said",
            quote: memory.quote,
          },
        };
  };
}

function answerPlainly() {
  return { text: "安装后的持久回答" };
}

it("[R2-L5] executes authenticated HTTP requests and persists what each model call cost after restart", async () => {
  chatReply = answerPlainly;
  const service = await openInstalledMain();
  await service.command("thread.create", "installed-main-create", {
    threadId: "thread-production-main",
    answerLocale: "zh-CN",
    resultRef: await service.upload("installed-main-create-payload", "create"),
  });
  const runId = await service.submit({
    threadId: "thread-production-main",
    expectedRevision: 1,
    name: "installed-main",
    content: "你好",
  });
  const detail = () =>
    service.query("thread.detail", {
      threadId: "thread-production-main",
      afterSequence: 0,
      limit: 100,
    });

  try {
    let result = await detail();
    const deadline = Date.now() + 20_000;
    while (
      !/"status":"(?:completed|failed|cancelled)"/u.test(JSON.stringify(result.body)) &&
      Date.now() < deadline
    ) {
      await new Promise((resolve) => setTimeout(resolve, 100));
      result = await detail();
    }
    expect(result.status).toBe(200);
    if (!JSON.stringify(result.body).includes('"status":"completed"')) {
      const diagnostic = openQualifiedDatabase(databasePath);
      try {
        process.stderr.write(
          `[installed-run-diagnostic] ${JSON.stringify({
            checkpoints: diagnostic
              .prepare("SELECT phase, diagnostic_code FROM run_coordination_checkpoints")
              .all(),
            invocations: diagnostic
              .prepare("SELECT source, status FROM model_invocation_identities")
              .all(),
            providerPaths: providerRequests
              .map(({ path }) => path)
              .filter((route) => route.startsWith("/v1/")),
          })}\n`,
        );
      } finally {
        diagnostic.close();
      }
    }
    expect(result.body).toMatchObject({ payload: { runs: [{ status: "completed" }] } });
    await service.readAnswer(result);
    const ready = await httpRequest(service.running().address, "/health/ready");
    expect(ready.status).toBe(200);
    expect(ready.body).toMatchObject({ status: "ready" });
    expect(providerRequests.some(isEmbeddingCall)).toBe(true);
    expect(providerRequests.some(isChatCall)).toBe(true);
    await expect
      .poll(() => indexedTurns("thread-production-main"), { timeout: 30_000 })
      .toEqual({
        turns: [{ firstSequence: expect.any(Number), embedded: 1 }],
        chargedToTurns: 0,
      });
    await expect
      .poll(
        () => {
          const database = openQualifiedDatabase(databasePath);
          try {
            return readRunBilling(database, runId).identities.filter(
              ({ status }) => status === "settled",
            ).length;
          } finally {
            database.close();
          }
        },
        { timeout: 30_000 },
      )
      .toBe(3);
    const chatCalls = providerRequests.filter(isChatCall);
    for (const call of chatCalls) {
      expect(call.body?.["model"]).toBe("deepseek-v4.1-flash");
      expect(Number(call.body?.["max_tokens"])).toBeLessThanOrEqual(32768);
    }
    const billingDatabase = openQualifiedDatabase(databasePath);
    let billingBeforeRestart: ReturnType<typeof readRunBilling>;
    try {
      billingBeforeRestart = readRunBilling(billingDatabase, runId);
      const { identities, allocations, accounts } = billingBeforeRestart;
      const retained = path.resolve(".ci-output/r2-l5-http", path.basename(stateRoot));
      await mkdir(retained, { recursive: true });
      await writeFile(
        path.join(retained, "billing-before-restart.json"),
        JSON.stringify(billingBeforeRestart, null, 2),
      );
      expect(identities.map(({ source }) => source).sort()).toEqual([
        "agent-stream",
        "embedding",
        "model-port",
      ]);
      expect(identities).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            source: "embedding",
            provider: "local-onnx",
            model: LOCAL_EMBEDDING_MODEL,
            status: "settled",
            actualCostMicros: 0,
          }),
          ...["agent-stream", "model-port"].map((source) =>
            expect.objectContaining({
              source,
              provider: "magpie",
              model: "deepseek-v4.1-flash",
              status: "settled",
              actualCostMicros: 15,
            }),
          ),
        ]),
      );
      expect(chatCalls).toHaveLength(
        identities.filter(({ source }) => source !== "embedding").length,
      );
      expect(allocations).toHaveLength(identities.length);
      for (const identity of identities) {
        expect(
          allocations.filter(
            (allocation) =>
              allocation.accountId === identity.accountId &&
              allocation.operationKey === identity.operationKey,
          ),
        ).toEqual([
          {
            accountId: identity.accountId,
            operationKey: identity.operationKey,
            status: "settled",
            actualCostMicros: identity.actualCostMicros,
          },
        ]);
      }
      expect(accounts.map(({ accountId }) => accountId)).toEqual([
        `run:${runId}`,
        `thread-title:${runId}`,
      ]);
      for (const account of accounts) {
        expect(account.spentCostMicros).toBe(
          identities
            .filter(({ accountId }) => accountId === account.accountId)
            .reduce((sum, row) => sum + row.actualCostMicros, 0),
        );
      }
      expect(accounts.reduce((sum, account) => sum + account.spentCostMicros, 0)).toBe(
        identities.reduce((sum, row) => sum + row.actualCostMicros, 0),
      );
      await writeFile(
        path.join(retained, "provider-model-requests.json"),
        JSON.stringify(
          chatCalls.map(({ path, body }) => ({ path, body })),
          null,
          2,
        ),
      );
    } finally {
      billingDatabase.close();
    }
    const chatCallsBeforeRestart = providerRequests.filter(isChatCall).length;
    await service.restart();
    const restored = await detail();
    expect(restored.body).toMatchObject({ payload: { runs: [{ status: "completed" }] } });
    await service.readAnswer(restored);
    const restoredDatabase = openQualifiedDatabase(databasePath);
    try {
      const restoredBilling = readRunBilling(restoredDatabase, runId);
      expect(restoredBilling).toEqual(billingBeforeRestart);
      await writeFile(
        path.resolve(
          ".ci-output/r2-l5-http",
          path.basename(stateRoot),
          "billing-after-restart.json",
        ),
        JSON.stringify(restoredBilling, null, 2),
      );
    } finally {
      restoredDatabase.close();
    }
    expect(providerRequests.filter(isChatCall).length).toBe(chatCallsBeforeRestart);
  } finally {
    chatReply = undefined;
    await service.stop();
  }
}, 90_000);

it.each<EmbeddingFailure>([
  "a failed computation",
  "a vector of the wrong length",
  "a stuck computation",
])(
  "[P3-2] answers with the memory found by keywords and writes one retrieval fallback record after %s",
  async (failure) => {
    const service = await openInstalledMain();
    const threadId = "thread-memory-fallback";
    const degradeRows = () => {
      const database = openQualifiedDatabase(databasePath);
      try {
        return database
          .prepare(
            "SELECT outcome, reason_code AS reasonCode FROM decision_ledger WHERE kind = 'retrieval_degrade'",
          )
          .all();
      } finally {
        database.close();
      }
    };
    try {
      await service.command("thread.create", "memory-fallback-create", {
        threadId,
        answerLocale: "zh-CN",
        resultRef: await service.upload("memory-fallback-create-payload", "create"),
      });
      chatReply = answerBySaving({ text: "主人的牙医是樱井医生", quote: "我的牙医是樱井医生" });
      expect(
        (await submitTurn(service, threadId, "memory-fallback-learn", "请记住，我的牙医是樱井医生"))
          .run?.status,
      ).toBe("completed");
      await expect
        .poll(
          () => {
            const database = openQualifiedDatabase(databasePath);
            try {
              return database
                .prepare(
                  "SELECT count(*) AS indexed FROM memory_search_index WHERE embedding IS NOT NULL",
                )
                .get();
            } finally {
              database.close();
            }
          },
          { timeout: 30_000 },
        )
        .toEqual({ indexed: 1 });
      expect(degradeRows()).toEqual([]);

      chatReply = answerPlainly;
      embeddingFailure = failure;
      mainDiagnostics = "";
      const embeddingRequestsBefore = providerRequests.filter(isEmbeddingCall).length;
      const start = providerRequests.length;
      const recalled = await submitTurn(
        service,
        threadId,
        "memory-fallback-recall",
        "我的牙医叫什么来着？",
      );
      recoverEmbeddings();
      expect(recalled.run?.status).toBe("completed");
      await service.readAnswer(recalled.detail, recalled.runId);
      expect(providerRequests.filter(isEmbeddingCall).length).toBeGreaterThan(
        embeddingRequestsBefore,
      );
      const answered = agentRequests(start);
      expect(answered.length).toBeGreaterThan(0);
      expect(lastMessage(answered[0] as (typeof answered)[number])).toContain("樱井医生");
      expect(mainDiagnostics).toContain(
        failure === "a stuck computation"
          ? '"event":"memory.embedding_skipped"'
          : '"event":"memory.embedding_failed"',
      );
      await expect.poll(() => degradeRows().length).toBeGreaterThan(0);
      expect(degradeRows()).toEqual([
        { outcome: "degraded", reasonCode: "vector_search_unavailable" },
      ]);
      const database = openQualifiedDatabase(databasePath);
      try {
        expect(
          database
            .prepare(
              "SELECT source, status FROM model_invocation_identities WHERE run_id = ? AND source = 'embedding' AND logical_slot NOT LIKE 'conversation-turn-%'",
            )
            .all(recalled.runId),
        ).toEqual([{ source: "embedding", status: "settled" }]);
        await expect.poll(() => indexedTurns(threadId).turns.length, { timeout: 30_000 }).toBe(2);
        expect(indexedTurns(threadId)).toEqual({
          turns: [
            { firstSequence: expect.any(Number), embedded: expect.any(Number) },
            { firstSequence: expect.any(Number), embedded: expect.any(Number) },
          ],
          chargedToTurns: 0,
        });
        expect(
          database
            .prepare("SELECT status FROM model_budget_accounts WHERE account_id = ?")
            .get(`run:${recalled.runId}`),
        ).toEqual({ status: "active" });
      } finally {
        database.close();
      }
      expect(service.running().main.exitCode).toBeNull();
    } finally {
      chatReply = undefined;
      recoverEmbeddings();
      await service.stop();
    }
  },
  90_000,
);

type ChatBody = {
  readonly messages: readonly { readonly role: string; readonly content: unknown }[];
  readonly tools?: unknown;
};

function agentRequests(from: number) {
  return providerRequests
    .slice(from)
    .filter(isAgentRequest)
    .map(({ raw, body }) => ({ raw: raw ?? "", body: body as unknown as ChatBody }));
}

function requestHead(request: { readonly raw: string; readonly body: ChatBody }) {
  const second = request.body.messages[1];
  const end = second === undefined ? -1 : request.raw.indexOf(JSON.stringify(second));
  if (end < 0) throw new Error("REQUEST_HEAD_NOT_FOUND");
  return { prefix: request.raw.slice(0, end), tools: JSON.stringify(request.body.tools ?? null) };
}

function expectAppendOnly(
  previous: { readonly body: ChatBody },
  next: { readonly body: ChatBody },
) {
  expect(next.body.messages.length).toBeGreaterThan(previous.body.messages.length);
  previous.body.messages.forEach((message, index) => {
    expect(JSON.stringify(next.body.messages[index])).toBe(JSON.stringify(message));
  });
}

const lastMessage = (request: { readonly body: ChatBody }) =>
  JSON.stringify(request.body.messages.at(-1));

async function submitTurn(
  service: Awaited<ReturnType<typeof openInstalledMain>>,
  threadId: string,
  name: string,
  content: string,
) {
  const detail = await service.query("thread.detail", { threadId, afterSequence: 0, limit: 100 });
  const revision = (detail.body as { payload: { thread: { revision: number } } }).payload.thread
    .revision;
  const runId = await service.submit({
    threadId,
    expectedRevision: revision,
    name,
    content,
  });
  return { ...(await waitForRunToLeaveExecution(service, threadId, runId)), runId };
}

it("[PR-A] keeps the request head byte-identical when the workspace grant expires and sends the runtime environment only when it changes", async () => {
  const service = await openInstalledMain({ coding: true });
  const threadId = "thread-runtime-environment";
  try {
    await service.command("thread.create", "runtime-environment-create", {
      threadId,
      answerLocale: "zh-CN",
      resultRef: await service.upload("runtime-environment-create-payload", "create"),
    });
    const start = providerRequests.length;
    expect((await submitTurn(service, threadId, "environment-first", "第一轮")).run?.status).toBe(
      "completed",
    );
    const first = agentRequests(start);
    expect((await submitTurn(service, threadId, "environment-second", "第二轮")).run?.status).toBe(
      "completed",
    );
    const second = agentRequests(start).slice(first.length);
    const database = openQualifiedDatabase(databasePath);
    try {
      database
        .prepare(
          "UPDATE product_state_records SET value_json = json_set(value_json, '$.expiresAt', ?) WHERE key = ?",
        )
        .run("2020-01-01T00:00:00.000Z", `host-workspace:directory-grant:${WORKSPACE_GRANT_ID}`);
    } finally {
      database.close();
    }
    expect((await submitTurn(service, threadId, "environment-third", "第三轮")).run?.status).toBe(
      "completed",
    );
    const third = agentRequests(start).slice(first.length + second.length);
    const turns = [first.at(-1), second.at(-1), third.at(-1)];
    const [one, two, three] = turns;
    if (!one || !two || !three) throw new Error("AGENT_REQUEST_MISSING");
    expect(requestHead(two)).toEqual(requestHead(one));
    expect(requestHead(three)).toEqual(requestHead(one));
    expect(requestHead(one).prefix).not.toContain(WORKSPACE_PATH);
    expect(requestHead(one).tools).not.toContain(WORKSPACE_PATH);
    expectAppendOnly(one, two);
    expectAppendOnly(two, three);
    expect(lastMessage(one)).toContain(`工作目录：${WORKSPACE_PATH}。`);
    expect(lastMessage(two)).not.toContain("以上运行环境说明");
    expect(lastMessage(two)).not.toContain("工作目录：");
    expect(lastMessage(three)).toContain("工作目录：本轮没有。");
    expect(lastMessage(three)).not.toContain(WORKSPACE_PATH);
  } finally {
    await service.stop();
  }
}, 120_000);

it("[PR-A] [ADR-0400] asks a tool loop once for another way, stops it when it keeps asking for the same step, only ever appends, and keeps the messages for the next turn", async () => {
  const service = await openInstalledMain();
  const threadId = "thread-tool-loop";
  let chosen = "";
  chatReply = (input) => {
    const names = ((input["tools"] as { function: { name: string } }[] | undefined) ?? []).map(
      (tool) => tool.function.name,
    );
    chosen ||= names.includes("reminder_list") ? "reminder_list" : (names[0] ?? "");
    const messages = input["messages"] as { role: string; content: unknown }[];
    if (JSON.stringify(messages.at(-1)).includes("不要说整个任务已经成功"))
      return { text: "已确认的结果：提醒列表是空的；这一步卡住了，我换个办法。" };
    if (!isAgentRequest({ path: "/v1/chat/completions", body: input }) || !chosen)
      return { text: "安装后的持久回答" };
    return { tool: chosen, input: {} };
  };
  try {
    await service.command("thread.create", "tool-loop-create", {
      threadId,
      answerLocale: "zh-CN",
      resultRef: await service.upload("tool-loop-create-payload", "create"),
    });
    const start = providerRequests.length;
    const stopped = await submitTurn(service, threadId, "tool-loop-first", "列出提醒");
    expect(chosen).not.toBe("");
    expect(stopped.run?.status).toBe("failed");
    const loop = agentRequests(start);
    expect(loop.length).toBe(9);
    const askedForAnotherWay = loop.map(({ raw }) => raw.split("换一条路接着办：").length - 1);
    expect(askedForAnotherWay).toEqual([0, 0, 0, 0, 1, 1, 1, 1, 1]);
    const [repeating, asked] = [loop[3], loop[4]];
    if (!repeating || !asked) throw new Error("LOOP_REQUESTS_MISSING");
    expectAppendOnly(repeating, asked);
    const [before, summary] = [loop.at(-2), loop.at(-1)];
    if (!before || !summary) throw new Error("LOOP_REQUESTS_MISSING");
    expect(requestHead(summary)).toEqual(requestHead(loop[0] as (typeof loop)[number]));
    expect(JSON.parse(requestHead(summary).tools)).not.toEqual([]);
    expectAppendOnly(before, summary);
    expect(summary.body.messages.length).toBe(before.body.messages.length + 3);
    expect(summary.body.messages.at(-1)?.role).toBe("user");
    expect(lastMessage(summary)).toContain("不要说整个任务已经成功");
    expect(requestHead(summary).prefix).not.toContain("不要说整个任务已经成功");
    chatReply = undefined;
    expect((await submitTurn(service, threadId, "tool-loop-second", "好的")).run?.status).toBe(
      "completed",
    );
    const next = agentRequests(start).slice(loop.length).at(-1);
    if (!next) throw new Error("NEXT_TURN_REQUEST_MISSING");
    expect(requestHead(next)).toEqual(requestHead(summary));
    expectAppendOnly(summary, next);
    expect(
      next.body.messages
        .slice(0, -1)
        .some((message) => JSON.stringify(message).includes("不要说整个任务已经成功")),
    ).toBe(true);
  } finally {
    chatReply = undefined;
    await service.stop();
  }
}, 120_000);

async function reconfigure(
  service: Awaited<ReturnType<typeof openInstalledMain>>,
  change: (raw: Record<string, unknown> & { runPolicy: Record<string, unknown> }) => void,
) {
  const raw = JSON.parse(await readFile(configurationPath, "utf8"));
  change(raw);
  await writeFile(configurationPath, JSON.stringify(raw), { mode: 0o600 });
  await service.restart();
}

function bundleRows(threadId: string) {
  const database = openQualifiedDatabase(databasePath);
  try {
    return database
      .prepare(
        `SELECT generation, origin, superseded_at IS NOT NULL AS superseded
         FROM thread_prompt_bundles WHERE thread_id = ? ORDER BY generation`,
      )
      .all(threadId) as Array<{ generation: number; origin: string; superseded: number }>;
  } finally {
    database.close();
  }
}

function invalidationTraces(threadId: string) {
  const database = openQualifiedDatabase(databasePath);
  try {
    return database
      .prepare(
        "SELECT run_id AS runId FROM trace_events WHERE thread_id = ? AND event_type = 'prompt.bundle.invalidated' ORDER BY occurred_at, sequence",
      )
      .all(threadId) as Array<{ runId: string }>;
  } finally {
    database.close();
  }
}

const toolNames = (request: { readonly body: ChatBody }) =>
  ((request.body.tools as { function: { name: string } }[] | undefined) ?? []).map(
    (tool) => tool.function.name,
  );

async function systemInstructionChange(runPolicy: Record<string, unknown>) {
  const service = await openInstalledMain({ runPolicy });
  const threadId = `thread-frozen-instruction-${Object.keys(runPolicy).length}`;
  try {
    await service.command("thread.create", `${threadId}-create`, {
      threadId,
      answerLocale: "zh-CN",
      resultRef: await service.upload(`${threadId}-create-payload`, "create"),
    });
    const start = providerRequests.length;
    expect((await submitTurn(service, threadId, `${threadId}-1`, "第一轮")).run?.status).toBe(
      "completed",
    );
    const first = agentRequests(start).at(-1);
    await reconfigure(service, (raw) => {
      raw.runPolicy["version"] = "policy-v2-between-turns";
    });
    expect((await submitTurn(service, threadId, `${threadId}-2`, "第二轮")).run?.status).toBe(
      "completed",
    );
    const second = agentRequests(start).at(-1);
    if (!first || !second || first === second) throw new Error("AGENT_REQUEST_MISSING");
    return { first, second, rows: bundleRows(threadId) };
  } finally {
    await service.stop();
  }
}

it("[P5-3] serves the MCP entry only to an OAuth access token and points a bare request to the sign-in details", async () => {
  const service = await openInstalledMain();
  try {
    const token = seedMcpConnection();
    const call = async (bearer?: string) =>
      httpRequest(service.running().address, "/api/mcp/v1", {
        ...jsonRequestBody({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "today_context", arguments: {} },
        }),
        headers: {
          accept: "application/json, text/event-stream",
          "mcp-protocol-version": "2025-06-18",
          ...(bearer ? { authorization: `Bearer ${bearer}` } : {}),
        },
      });
    const bare = await call();
    expect(bare.status).toBe(401);
    expect(bare.headers.get("www-authenticate")).toContain(
      `resource_metadata="${publicOrigin}/.well-known/oauth-protected-resource/api/mcp/v1"`,
    );
    const metadata = await httpRequest(
      service.running().address,
      "/.well-known/oauth-protected-resource/api/mcp/v1",
      { method: "GET" },
    );
    expect(metadata.status).toBe(200);
    expect(JSON.parse(metadata.raw)).toMatchObject({
      resource: `${publicOrigin}/api/mcp/v1`,
      authorization_servers: [publicOrigin],
    });
    expect((await call("eyJhbGciOiJSUzI1NiJ9.e30.c2lnbmF0dXJl")).status).toBe(401);
    expect((await call("B".repeat(43))).status).toBe(401);
    const served = await call(token);
    expect(served.status).toBe(200);
    expect(served.raw).toContain(String(new Date().getUTCFullYear()));
    const names = await installedMcpToolNames(service.running().address, token);
    expect(names).toEqual(expect.arrayContaining(["today_context", "propose_memory"]));
  } finally {
    await service.stop();
  }
}, 120_000);

function seedMcpConnection(): string {
  const token = "A".repeat(43);
  const now = new Date().toISOString();
  const seeded = openQualifiedDatabase(databasePath);
  try {
    seeded
      .prepare(
        `INSERT OR IGNORE INTO mcp_connections (
          id, owner_id, agent_id, name, secret_sha256, capabilities, read_ceiling, push_policy,
          status, reported_client, created_at, updated_at, secret_rotated_at, last_seen_at
        ) VALUES (?, ?, ?, ?, ?, '["mcp"]', 'private', 'ask', 'active', NULL, ?, ?, NULL, NULL)`,
      )
      .run(
        "conn-installed-process",
        ownerId,
        agentId,
        "installed-process",
        createHash("sha256").update("unused-installed-process").digest("hex"),
        now,
        now,
      );
    seeded
      .prepare(
        `INSERT OR IGNORE INTO mcp_oauth_clients (
          client_id, owner_id, agent_id, registration, client_name, redirect_uris,
          connection_id, created_at, updated_at
        ) VALUES (?, ?, ?, 'dynamic', 'installed-process', '["http://127.0.0.1/callback"]', ?, ?, ?)`,
      )
      .run("client-installed-process", ownerId, agentId, "conn-installed-process", now, now);
    seeded
      .prepare(
        `INSERT OR REPLACE INTO mcp_oauth_tokens (
          token_sha256, owner_id, agent_id, kind, connection_id, client_id, family_id, scopes,
          resource, created_at, expires_at, used_at, revoked_at
        ) VALUES (?, ?, ?, 'access', ?, ?, ?, '["himawari:read","himawari:write"]', ?, ?, ?, NULL, NULL)`,
      )
      .run(
        createHash("sha256").update(token, "utf8").digest("hex"),
        ownerId,
        agentId,
        "conn-installed-process",
        "client-installed-process",
        "family-installed-process",
        `${publicOrigin}/api/mcp/v1`,
        now,
        new Date(Date.now() + 3_600_000).toISOString(),
      );
  } finally {
    seeded.close();
  }
  return token;
}

async function installedMcpToolNames(address: string, token: string): Promise<string[]> {
  const client = new Client(
    { name: "claude-code", version: "2.1.400" },
    {
      versionNegotiation: { mode: { pin: "2026-07-28" } },
      capabilities: { elicitation: { form: {} } },
    },
  );
  await client.connect(
    new StreamableHTTPClientTransport(new URL("/api/mcp/v1", address), {
      fetch: async (input, init) => {
        const headers = new Headers(init?.headers);
        headers.set("authorization", `Bearer ${token}`);
        const target = new URL(input instanceof Request ? input.url : String(input));
        const result = await httpRequest(address, `${target.pathname}${target.search}`, {
          method: init?.method ?? "GET",
          headers,
          ...(typeof init?.body === "string" ? { body: init.body } : {}),
        });
        return new Response(result.status === 204 ? null : result.raw, {
          status: result.status,
          headers: result.headers,
        });
      },
    }),
  );
  try {
    return (await client.listTools()).tools.map((tool) => tool.name).sort();
  } finally {
    await client.close();
  }
}

it("[PR-B] keeps the request head byte-identical when the configured system instruction changes between turns", async () => {
  const { first, second, rows } = await systemInstructionChange({});
  expect(requestHead(second)).toEqual(requestHead(first));
  expectAppendOnly(first, second);
  expect(requestHead(second).prefix).toContain(FILE_SAFETY_RULE);
  expect(rows).toEqual([{ generation: 1, origin: "new_thread", superseded: 0 }]);
}, 120_000);

it("[PR-B] REVERSE: with the production switch turning the freeze off, nothing is frozen for the conversation", async () => {
  const { second, rows } = await systemInstructionChange({ freezeThreadPrompts: false });
  expect(requestHead(second).prefix).toContain(FILE_SAFETY_RULE);
  expect(rows).toEqual([]);
}, 120_000);

async function sentMainThreadPrompt(coding: boolean) {
  const service = await openInstalledMain({ coding });
  const threadId = `thread-reviewed-prompt-${coding ? "coding" : "chat"}`;
  try {
    await service.command("thread.create", `${threadId}-create`, {
      threadId,
      answerLocale: "zh-CN",
      resultRef: await service.upload(`${threadId}-create-payload`, "create"),
    });
    const start = providerRequests.length;
    expect((await submitTurn(service, threadId, `${threadId}-1`, "第一轮")).run?.status).toBe(
      "completed",
    );
    const request = agentRequests(start).at(-1);
    if (!request) throw new Error("AGENT_REQUEST_MISSING");
    const [system] = request.body.messages;
    if (system?.role !== "system" || typeof system.content !== "string")
      throw new Error("SYSTEM_MESSAGE_MISSING");
    return {
      systemPrompt: system.content,
      tools: `${JSON.stringify(request.body.tools ?? [], null, 2)}\n`,
    };
  } finally {
    await service.stop();
  }
}

function expectReviewedFiles(files: ReadonlyArray<readonly [string, string]>) {
  expect(
    settleGenerated(
      files.map(([file, sent]) => [`docs/prompts/${file}`, sent] as const),
      { root: repositoryRoot, write: process.env["PROMPT_DOCS_WRITE"] === "1" },
    ),
    "这些文件和主对话实际发给模型的不一致：用 PROMPT_DOCS_WRITE=1 重跑这条测试重新生成，再在 PR 里看差异",
  ).toEqual([]);
}

for (const coding of [false, true])
  it(`[F9] docs/prompts holds byte for byte the system prompt and tools the main conversation sends${coding ? " with files and commands" : ""}`, async () => {
    const sent = await sentMainThreadPrompt(coding);
    const suffix = coding ? ".coding" : "";
    expectReviewedFiles([
      [`main-thread-system-prompt${suffix}.txt`, sent.systemPrompt],
      [`main-thread-tools${suffix}.json`, sent.tools],
    ]);
  }, 120_000);

it("[PR-B] renews the frozen prompt once when web search is turned on and once when the model changes, and web_search, turned on with no use yet, is offered through tool_search [ADR-0360]", async () => {
  const service = await openInstalledMain();
  const threadId = "thread-frozen-renewal";
  try {
    await service.command("thread.create", "frozen-renewal-create", {
      threadId,
      answerLocale: "zh-CN",
      resultRef: await service.upload("frozen-renewal-create-payload", "create"),
    });
    const start = providerRequests.length;
    expect((await submitTurn(service, threadId, "renewal-first", "第一轮")).run?.status).toBe(
      "completed",
    );
    const first = agentRequests(start).at(-1);
    await reconfigure(service, (raw) => {
      raw.runPolicy["publicSearch"] = {
        hostId: "host-installed",
        capabilityRef: "installed.search",
        capabilityVersion: "1.0.0",
        maximumBytes: 4096,
        scopeSource: "private_temp",
      };
    });
    const renewalSecond = await submitTurn(service, threadId, "renewal-second", "第二轮");
    expect(renewalSecond.run?.status).toBe("completed");
    const second = agentRequests(start).at(-1);
    expect((await submitTurn(service, threadId, "renewal-third", "第三轮")).run?.status).toBe(
      "completed",
    );
    const third = agentRequests(start).at(-1);
    if (!first || !second || !third) throw new Error("AGENT_REQUEST_MISSING");
    const systemText = (request: { readonly body: ChatBody }) =>
      JSON.stringify(request.body.messages[0]?.content ?? "");
    expect(toolNames(first)).not.toContain("web_search");
    expect(systemText(first)).not.toContain("- web_search:");
    expect(toolNames(second)).not.toContain("web_search");
    expect(toolNames(second)).toContain("tool_search");
    expect(systemText(second)).toContain("- web_search:");
    expect(requestHead(second)).not.toEqual(requestHead(first));
    expect(requestHead(third)).toEqual(requestHead(second));
    expectAppendOnly(second, third);
    expect(bundleRows(threadId)).toEqual([
      { generation: 1, origin: "new_thread", superseded: 1 },
      { generation: 2, origin: "tool_set_changed", superseded: 0 },
    ]);
    await reconfigure(service, (raw) => {
      const models = raw["modelDescriptors"] as Array<Record<string, unknown>>;
      raw["modelDescriptors"] = models.map((model) =>
        model["role"] === "primary" ? { ...model, ref: "model-primary-next" } : model,
      );
    });
    const renewalFourth = await submitTurn(service, threadId, "renewal-fourth", "第四轮");
    expect(renewalFourth.run?.status).toBe("completed");
    expect(bundleRows(threadId)).toEqual([
      { generation: 1, origin: "new_thread", superseded: 1 },
      { generation: 2, origin: "tool_set_changed", superseded: 1 },
      { generation: 3, origin: "model_changed", superseded: 0 },
    ]);
    expect(invalidationTraces(threadId)).toEqual([
      { runId: renewalSecond.runId },
      { runId: renewalFourth.runId },
    ]);
  } finally {
    await service.stop();
  }
}, 180_000);

const turnTime = /本轮请求时间：[^（]+（([^）]+)），[^。]+。/gu;
const withoutTurnTime = (raw: string) => raw.replace(turnTime, "本轮请求时间：<time>（$1）。");

type InstalledDeviceKind = "iphone" | "mac";

interface InstalledDevice {
  readonly deviceId: string;
  request(
    method: "GET" | "POST",
    route: string,
    body?: object,
    options?: { readonly query?: string; readonly nonce?: string },
  ): Promise<HttpResult>;
  post(route: string, body: object, confirmed?: boolean): Promise<HttpResult>;
  gateway(message: Record<string, unknown>): Promise<HttpResult>;
}

function deviceKey(name: string): string {
  return name
    .replace(/[^A-Za-z0-9_-]/gu, "-")
    .padEnd(16, "-")
    .slice(0, 64);
}

function deviceRunId(deviceId: string, messageId: string): string {
  return `run:${createHash("sha256").update(`${deviceId}\n${messageId}`).digest("hex").slice(0, 40)}`;
}

async function installedDevice(
  address: () => string,
  kind: InstalledDeviceKind = "iphone",
): Promise<InstalledDevice> {
  const setupCode = generateSetupCode();
  await writeSetupCode({
    stateRoot,
    scope: { ownerId: createOwnerId(ownerId), agentId: createAgentId(agentId) },
    code: setupCode,
    now: new Date(),
    minutes: 15,
  });
  const keys = generateDeviceTestKeyPair();
  const confirmKeys = generateDeviceTestKeyPair();
  const passkey = new SoftwarePasskey(publicOrigin);
  const signIn = (route: string, body: object) =>
    httpRequest(address(), `/api/device/v1/sign-in/${route}`, {
      method: "POST",
      body: JSON.stringify(body),
    });
  const options = await signIn("setup/options", {
    setupCode,
    device: {
      kind,
      name: `Andy ${kind}`,
      releaseChannel: "direct",
      devicePublicKey: keys.publicKeySpkiBase64,
      confirmPublicKey: confirmKeys.publicKeySpkiBase64,
    },
  });
  expect(options.status, options.raw).toBe(200);
  const started = options.body as {
    flowId: string;
    publicKey: { challenge: string; rp: { id: string } };
  };
  const finished = await signIn("setup/finish", {
    flowId: started.flowId,
    credential: passkey.create(started.publicKey),
  });
  expect(finished.status, finished.raw).toBe(201);
  const deviceId = (finished.body as { device: { id: string } }).device.id;
  const request: InstalledDevice["request"] = async (method, route, body, options = {}) => {
    const signed = buildDeviceTestRequest({
      origin: publicOrigin,
      deviceId,
      deviceKey: keys.privateKey,
      method,
      path: `/api/device/v1/${route}`,
      ...(options.query ? { query: options.query } : {}),
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      ...(options.nonce === undefined
        ? {}
        : { confirmKey: confirmKeys.privateKey, nonce: options.nonce }),
    });
    return httpRequest(
      address(),
      `/api/device/v1/${route}${options.query ? `?${options.query}` : ""}`,
      {
        method,
        headers: signed.headers,
        ...(signed.body ? { body: signed.body.toString("utf8") } : {}),
      },
    );
  };
  const post: InstalledDevice["post"] = async (route, body, confirmed = false) => {
    if (!confirmed) return request("POST", route, body);
    const issued = await request("POST", "approvals/challenge", {});
    expect(issued.status, issued.raw).toBe(201);
    return request("POST", route, body, {
      nonce: (issued.body as { challenge: string }).challenge,
    });
  };
  return {
    deviceId,
    request,
    post,
    gateway: (message) => {
      const entry = findClientCapability(
        message["gateway"] as ClientGateway,
        String(message["type"]),
      );
      return post(
        "gateway",
        message,
        entry !== undefined && requiredClientTier(entry, message["payload"]) === "change",
      );
    },
  };
}

async function pairInstalledDevice(service: Awaited<ReturnType<typeof openInstalledMain>>) {
  return (route: string, body: object, confirmed = false) =>
    service.device.post(route, body, confirmed);
}

async function waitForThreadRun(
  service: Awaited<ReturnType<typeof openInstalledMain>>,
  threadId: string,
) {
  await expect
    .poll(
      async () => {
        const detail = await service.query("thread.detail", {
          threadId,
          afterSequence: 0,
          limit: 100,
        });
        return (detail.body as { payload: { runs: { status: string }[] } }).payload.runs.map(
          ({ status }) => status,
        );
      },
      { timeout: 30_000, interval: 200 },
    )
    .toEqual(["completed"]);
}

it("[PR-A] [iOS-8] a half sentence prepared while the owner speaks sends the model the same bytes, memories and order as no preparation", async () => {
  const service = await openInstalledMain();
  const remembered = [
    "主人想把每周的会都改到下午开",
    "主人想把明天的例会改到下午三点",
    "主人的牙医是樱井医生",
  ];
  embedByCharacters = true;
  try {
    await service.command("thread.create", "prefetch-bytes-seed-create", {
      threadId: "thread-prefetch-bytes-seed",
      answerLocale: "zh-CN",
      resultRef: await service.upload("prefetch-bytes-seed-payload", "create"),
    });
    for (const [index, text] of remembered.entries()) {
      const quote = `请记住，${text.replace("主人", "我")}`;
      chatReply = answerBySaving({ text, quote });
      expect(
        (
          await submitTurn(
            service,
            "thread-prefetch-bytes-seed",
            `prefetch-bytes-seed-${index}`,
            quote,
          )
        ).run?.status,
      ).toBe("completed");
    }
    await expect
      .poll(
        () => {
          const database = openQualifiedDatabase(databasePath);
          try {
            return database
              .prepare(
                "SELECT count(*) AS indexed FROM memory_search_index WHERE embedding IS NOT NULL",
              )
              .get();
          } finally {
            database.close();
          }
        },
        { timeout: 30_000 },
      )
      .toEqual({ indexed: remembered.length });
    chatReply = answerPlainly;
    const device = await pairInstalledDevice(service);
    const finalWords = "帮我把明天的会改到下午。";
    const spoken = async (name: string, partial: string | null) => {
      const created = await device("threads", {
        requestId: `device-request-${name}-0001`,
        answerLocale: "zh-CN",
      });
      expect(created.status, created.raw).toBe(200);
      const threadId = (created.body as { payload: { threadId: string } }).payload.threadId;
      const start = providerRequests.length;
      if (partial !== null) {
        const prepared = await device("utterances/partial", {
          utteranceId: `utt-${name}`,
          text: partial,
        });
        expect(prepared.body).toEqual({ prepared: true, reason: null });
      }
      const afterPartial = providerRequests.length;
      const sent = await device("messages", {
        messageId: `device-message-${name}-0001`,
        threadId,
        expectedRevision: 1,
        text: finalWords,
        utteranceId: `utt-${name}`,
      });
      expect(sent.status, sent.raw).toBe(200);
      await waitForThreadRun(service, threadId);
      const embedded = (from: number, to?: number) =>
        providerRequests
          .slice(from, to)
          .filter(isEmbeddingCall)
          .map(({ body }) => String(body?.["input"]))
          .filter((input) => input.includes("Query:"))
          .map((input) => input.split("Query: ").at(-1));
      const request = agentRequests(afterPartial)[0];
      if (!request) throw new Error("AGENT_REQUEST_MISSING");
      return {
        request,
        whilePreparing: embedded(start, afterPartial),
        afterFinal: embedded(afterPartial),
      };
    };
    const cold = await spoken("prefetch-bytes-cold", null);
    const warm = await spoken("prefetch-bytes-warm", "帮我把明天的会改到下午");

    expect(cold.whilePreparing).toEqual([]);
    expect(cold.afterFinal).toEqual(["帮我把明天的会改到下午"]);
    expect(warm.whilePreparing).toEqual(["帮我把明天的会改到下午"]);
    expect(warm.afterFinal).toEqual([]);

    const outsideSnapshot = (message: string) => {
      const start = message.indexOf(CHAT_MEMORY_SNAPSHOT_MARKER.text);
      if (start < 0) return message;
      const end = message.indexOf("\\n[", start + CHAT_MEMORY_SNAPSHOT_MARKER.text.length);
      return message.slice(0, start) + (end < 0 ? "" : message.slice(end));
    };
    const fullCold = lastMessage(cold.request);
    expect(fullCold).toContain(CHAT_MEMORY_SNAPSHOT_MARKER.text);
    for (const text of remembered) expect(fullCold).toContain(text);
    const lastCold = outsideSnapshot(fullCold);
    const order = (message: string) =>
      remembered
        .map((text) => [text, message.indexOf(text)] as const)
        .filter(([, at]) => at >= 0)
        .sort((a, b) => a[1] - b[1])
        .map(([text]) => text);
    expect(order(lastCold)).toEqual([]);
    expect(order(outsideSnapshot(lastMessage(warm.request)))).toEqual([]);
    expect(lastCold).toContain(finalWords);
    const withoutRecall = (raw: string) => {
      const header = raw.indexOf(CONVERSATION_RECALL_HEADER.text);
      if (header < 0) return raw;
      const start = raw.lastIndexOf("\\n[Himawari 资料 ", header);
      const ends = ["\\n[Himawari", "\\n[记忆变化", "\\n</himawari-context>"]
        .map((next) => raw.indexOf(next, header))
        .filter((at) => at >= 0);
      if (start < 0 || ends.length === 0) throw new Error("CONVERSATION_RECALL_BLOCK_UNBOUNDED");
      return raw.slice(0, start) + raw.slice(Math.min(...ends));
    };
    expect(withoutTurnTime(withoutRecall(warm.request.raw))).toBe(
      withoutTurnTime(withoutRecall(cold.request.raw)),
    );
    expect(warm.request.raw.match(turnTime)).toHaveLength(1);
  } finally {
    chatReply = undefined;
    embedByCharacters = false;
    await service.stop();
  }
}, 180_000);

it("[ADR-0335] a freshly installed service tells the model the owner's time zone is not known yet, and names it from the turn after the phone reports one", async () => {
  const service = await openInstalledMain();
  chatReply = answerPlainly;
  try {
    await service.command("thread.create", "zone-create", {
      threadId: "thread-zone",
      answerLocale: "zh-CN",
      resultRef: await service.upload("zone-payload", "create"),
    });
    const headOf = async (name: string) => {
      const start = providerRequests.length;
      expect((await submitTurn(service, "thread-zone", name, "明早八点叫我")).run?.status).toBe(
        "completed",
      );
      const request = agentRequests(start)[0];
      if (!request) throw new Error("AGENT_REQUEST_MISSING");
      return [...lastMessage(request).matchAll(turnTime)].map(([, zone]) => zone);
    };
    expect(await headOf("zone-before")).toEqual(["UTC，还不知道用户在哪个时区"]);
    const reported = await service.device.post("time-zone", {
      timeZone: "Asia/Tokyo",
      usedAt: new Date().toISOString(),
    });
    expect(reported.status, reported.raw).toBe(200);
    expect(await headOf("zone-after")).toEqual(["用户时区 Asia/Tokyo"]);
  } finally {
    chatReply = undefined;
    await service.stop();
  }
}, 180_000);

async function settingsConversation(service: Awaited<ReturnType<typeof openInstalledMain>>) {
  const device = await pairInstalledDevice(service);
  let script: ChatReply[] = [];
  chatReply = (input) => {
    if (!isAgentRequest({ path: "/v1/chat/completions", body: input })) return answerPlainly();
    const messages = input["messages"] as { role: string }[];
    if (messages.at(-1)?.role === "tool") return script.shift() ?? { text: "好了" };
    return script.shift() ?? { text: "好了" };
  };
  const created = await device("threads", {
    requestId: "device-request-settings-0001",
    answerLocale: "zh-CN",
  });
  expect(created.status, created.raw).toBe(200);
  const threadId = (created.body as { payload: { threadId: string } }).payload.threadId;
  let sent = 0;
  const say = async (text: string, replies: ChatReply[]) => {
    script = [...replies];
    const start = providerRequests.length;
    const detail = await service.query("thread.detail", { threadId, afterSequence: 0, limit: 100 });
    const revision = (detail.body as { payload: { thread: { revision: number } } }).payload.thread
      .revision;
    sent += 1;
    const posted = await device("messages", {
      messageId: `device-message-settings-${String(sent).padStart(4, "0")}`,
      threadId,
      expectedRevision: revision,
      text,
    });
    expect(posted.status, posted.raw).toBe(200);
    let status: string[] = [];
    await expect
      .poll(
        async () => {
          const current = await service.query("thread.detail", {
            threadId,
            afterSequence: 0,
            limit: 100,
          });
          status = (current.body as { payload: { runs: { status: string }[] } }).payload.runs.map(
            (run) => run.status,
          );
          return (
            status.length === sent &&
            !["accepted", "building_context", "running"].includes(status.at(-1) ?? "")
          );
        },
        { timeout: 30_000, interval: 200 },
      )
      .toBe(true);
    const messages = agentRequests(start).at(-1)?.body.messages ?? [];
    const asked = messages.map((message) => message.role).lastIndexOf("user");
    const results = messages
      .slice(asked + 1)
      .filter((message) => message.role === "tool")
      .map((message) => JSON.parse(String(message.content)) as Record<string, unknown>);
    return { status: status.at(-1), results, requests: agentRequests(start) };
  };
  let reads = 0;
  const read = async (type: string, payload: object = {}) => {
    reads += 1;
    const answered = await device("gateway", {
      gateway: "v2",
      type,
      messageId: `settings-read-${reads}`,
      dataClassification: "private",
      risk: "low",
      payload,
    });
    expect(answered.status, answered.raw).toBe(200);
    return (answered.body as { payload: Record<string, unknown> }).payload;
  };
  let approvals = 0;
  const approve = async (detail: Record<string, unknown>) => {
    approvals += 1;
    const approval = detail as {
      approvalRequestId: string;
      revision: number;
      finalRisk: string;
      semanticSnapshotHash: string;
    };
    const answered = await device(
      "gateway",
      {
        gateway: "v2",
        type: "approval.respond",
        messageId: `settings-approve-${approvals}`,
        idempotencyKey: `settings-approve-key-${approvals}`,
        dataClassification: "private",
        risk: approval.finalRisk,
        payload: {
          approvalRequestId: approval.approvalRequestId,
          expectedRevision: approval.revision,
          decision: "approved",
          semanticSnapshotHash: approval.semanticSnapshotHash,
          editedPayloadRef: null,
          recentAuthenticationRef: "device",
        },
      },
      true,
    );
    expect(answered.status, answered.raw).toBe(200);
    await expect
      .poll(
        async () => {
          const current = await service.query("thread.detail", {
            threadId,
            afterSequence: 0,
            limit: 100,
          });
          const runs = (current.body as { payload: { runs: { status: string }[] } }).payload.runs;
          return runs.at(-1)?.status;
        },
        { timeout: 30_000, interval: 200 },
      )
      .toBe("completed");
  };
  let commands = 0;
  const command = async (type: string, payload: object) => {
    commands += 1;
    return device("gateway", {
      gateway: "v2",
      type,
      messageId: `settings-command-${commands}`,
      idempotencyKey: `settings-command-key-${commands}`,
      dataClassification: "private",
      risk: "low",
      payload,
    });
  };
  const support = async (actions: readonly string[]) => {
    const answered = await device("actions/supported", { actions });
    expect(answered.status, answered.raw).toBe(200);
  };
  return { say, read, approve, command, support };
}

function settingsApprovals() {
  const database = openQualifiedDatabase(databasePath);
  try {
    return (
      database
        .prepare("SELECT status, record_json AS record FROM approval_requests ORDER BY rowid")
        .all() as { status: string; record: string }[]
    ).map(
      ({ status, record }) =>
        ({ ...(JSON.parse(record) as Record<string, unknown>), status }) as Record<string, unknown>,
    );
  } finally {
    database.close();
  }
}

const nightly = [{ days: [0, 1, 2, 3, 4, 5, 6], start: "23:00", end: "07:00" }];

it("[ADR 0315][SET-1] 在聊天里说“暂停记忆”就直接暂停，读回确认，设置页读到暂停；说“撤销”改回；“打开勿扰”直接打开", async () => {
  const service = await openInstalledMain();
  try {
    const chat = await settingsConversation(service);
    const listed = await chat.say("你能改哪些设置？", [
      { tool: "settings_list", input: {} },
      { text: "这些都能改。" },
    ]);
    const catalog = listed.results[0] as { settings: { setting: string; tier: number }[] };
    expect(catalog.settings.map(({ setting }) => setting)).toEqual(
      expect.arrayContaining(["memory.settings.set", "quiet_hours.set", "owner.preferences.set"]),
    );
    expect(JSON.stringify(catalog)).not.toMatch(/vault/iu);
    const tools = (listed.requests[0]?.body.tools ?? []) as { function: { name: string } }[];
    expect(tools.map((tool) => tool.function.name)).toEqual(
      expect.arrayContaining(["settings_list", "settings_change", "settings_undo"]),
    );
    expect(JSON.stringify(tools)).not.toContain("quiet_hours.set");

    expect((await chat.read("memory.overview.read"))["capturePaused"]).toBe(false);
    const paused = await chat.say("暂停记忆", [
      {
        tool: "settings_change",
        input: { setting: "memory.settings.set", values: { capturePaused: true } },
      },
      { text: "已暂停记忆，想撤销说一声就行。" },
    ]);
    expect(paused.status).toBe("completed");
    const change = paused.results[0] as Record<string, unknown>;
    expect(change).toMatchObject({
      setting: "memory.settings.set",
      tier: 1,
      confirmed: true,
      before: { capturePaused: false },
      after: { capturePaused: true },
    });
    expect((await chat.read("memory.overview.read"))["capturePaused"]).toBe(true);

    const undone = await chat.say("撤销", [
      { tool: "settings_undo", input: { changeId: change["changeId"] } },
      { text: "已恢复记忆。" },
    ]);
    expect(undone.results[0]).toMatchObject({
      tier: 2,
      confirmed: true,
      after: { capturePaused: false },
      undoOf: change["changeId"],
    });
    expect((await chat.read("memory.overview.read"))["capturePaused"]).toBe(false);

    const quiet = await chat.read("quiet_hours.read");
    const opened = await chat.say("打开勿扰", [
      {
        tool: "settings_change",
        input: {
          setting: "quiet_hours.set",
          values: { enabled: true, periods: nightly },
        },
      },
      { text: "已打开勿扰。" },
    ]);
    expect(opened.results[0]).toMatchObject({
      tier: 1,
      confirmed: true,
      after: { enabled: true, periods: nightly },
    });
    const after = await chat.read("quiet_hours.read");
    expect(after).toMatchObject({ enabled: true, periods: nightly });
    expect(after["version"]).not.toBe(quiet["version"]);
    expect(settingsApprovals().filter((card) => card["status"] === "pending")).toEqual([]);
  } finally {
    chatReply = undefined;
    await service.stop();
  }
}, 180_000);

it("[ADR-0322] 聊天里改的设置在手机“做过的事”里一键撤回并读回；之后被改过就停下不覆盖", async () => {
  const service = await openInstalledMain();
  try {
    const chat = await settingsConversation(service);
    type Entry = { entryId: string; tool: string; undo: string };
    const entries = async () =>
      ((await chat.read("actions.read", { threadId: null, before: null }))["entries"] ??
        []) as Entry[];
    const latest = async (tool: string) => (await entries()).find((entry) => entry.tool === tool);

    await chat.say("暂停记忆", [
      {
        tool: "settings_change",
        input: { setting: "memory.settings.set", values: { capturePaused: true } },
      },
      { text: "已暂停记忆。" },
    ]);
    expect((await chat.read("memory.overview.read"))["capturePaused"]).toBe(true);
    const paused = await latest("settings_change");
    expect(paused?.undo).toBe("available");
    const undone = await chat.command("actions.change", {
      entryIds: [paused?.entryId],
      action: "undo",
    });
    expect(undone.status, undone.raw).toBe(200);
    expect((await chat.read("memory.overview.read"))["capturePaused"]).toBe(false);
    expect((await entries()).find((entry) => entry.entryId === paused?.entryId)?.undo).toBe(
      "undone",
    );

    await chat.say("再暂停一次记忆", [
      {
        tool: "settings_change",
        input: { setting: "memory.settings.set", values: { capturePaused: true } },
      },
      { text: "已暂停记忆。" },
    ]);
    const again = (await entries()).find(
      (entry) => entry.tool === "settings_change" && entry.entryId !== paused?.entryId,
    );
    expect(again?.undo).toBe("available");
    await chat.say("恢复记忆", [
      {
        tool: "settings_change",
        input: { setting: "memory.settings.set", values: { capturePaused: false } },
      },
      { text: "已恢复。" },
    ]);
    const stopped = await chat.command("actions.change", {
      entryIds: [again?.entryId],
      action: "undo",
    });
    expect(stopped.status, stopped.raw).toBe(200);
    expect((await chat.read("memory.overview.read"))["capturePaused"]).toBe(false);
    expect((await entries()).find((entry) => entry.entryId === again?.entryId)?.undo).toBe(
      "changed",
    );
  } finally {
    chatReply = undefined;
    await service.stop();
  }
}, 180_000);

it("[ADR 0315][SET-2][reverse] 只问用法不改设置；改名先出同意卡片、移除设备卡片要 Face ID，没点同意什么都不变；不存在的设置和保险箱被拒绝", async () => {
  const service = await openInstalledMain();
  try {
    const chat = await settingsConversation(service);
    const asked = await chat.say("记忆功能怎么用？", [{ text: "记忆会自动记下你说过的事。" }]);
    expect(asked.results).toEqual([]);
    expect((await chat.read("memory.overview.read"))["capturePaused"]).toBe(false);

    const devices = (await chat.read("device.list.read"))["devices"] as {
      id: string;
      name: string;
    }[];
    const phone = devices[0];
    if (!phone) throw new Error("DEVICE_MISSING");
    const renamed = await chat.say("把这台手机改名叫小葵", [
      {
        tool: "settings_change",
        input: { setting: "device.rename", values: { deviceId: phone.id, name: "小葵" } },
      },
      { text: "等你同意。" },
    ]);
    expect(renamed.status).not.toBe("completed");
    const card = settingsApprovals().at(-1);
    expect(card).toMatchObject({
      status: "pending",
      recentAuthenticationRequired: false,
      display: { displayTitle: "改设置 · 给设备改名" },
    });
    const preview = String((card?.["display"] as { bodyPreview: string }).bodyPreview);
    expect(preview).toContain("小葵");
    expect(preview).not.toContain("expectedRevision");
    const named = (await chat.read("device.list.read"))["devices"] as { name: string }[];
    expect(named[0]?.name).toBe(phone.name);

    const detail = await chat.read("approval.detail", { approvalRequestId: card?.["id"] });
    await chat.approve(detail);
    await expect
      .poll(
        async () =>
          ((await chat.read("device.list.read"))["devices"] as { name: string }[])[0]?.name,
        { timeout: 30_000, interval: 200 },
      )
      .toBe("小葵");

    const removed = await chat.say("把这台手机移除", [
      {
        tool: "settings_change",
        input: { setting: "device.revoke", values: { deviceId: phone.id } },
      },
      { text: "等你确认。" },
    ]);
    expect(removed.status).not.toBe("completed");
    expect(settingsApprovals().at(-1)).toMatchObject({
      status: "pending",
      recentAuthenticationRequired: true,
      display: { displayTitle: "改设置 · 移除一台设备" },
    });
    expect(((await chat.read("device.list.read"))["devices"] as unknown[]).length).toBe(
      devices.length,
    );
  } finally {
    chatReply = undefined;
    await service.stop();
  }
}, 180_000);

it("[ADR-0374][ADR 0370] 在聊天里说“以后动日历先问我”当场改严，不存成规矩；说“不用问了”先出一张写明哪件事的卡，点了才改松；删日程改不成直接做", async () => {
  const service = await openInstalledMain();
  try {
    const chat = await settingsConversation(service);
    await chat.support(["calendar.create", "calendar.delete"]);
    type Ability = { abilityId: string; action: string; choice: string; deviceName: string };
    const ability = async (action: string) => {
      const listed = (await chat.read("device.abilities.read"))["abilities"] as Ability[];
      const found = listed.find((item) => item.action === action);
      if (!found) throw new Error(`ABILITY_MISSING ${action}`);
      return found;
    };
    const create = await ability("calendar.create");
    const change = (abilityId: string, choice: string) => ({
      tool: "settings_change",
      input: { setting: "device.ability.set", values: { abilityId, choice } },
    });
    const memories = (await chat.read("memory.overview.read"))["memories"];

    const listed = await chat.say("以后动日历先问我", [
      { tool: "settings_list", input: { setting: "device.ability.set" } },
      change(create.abilityId, "ask"),
      { text: "改好了，以后往日历里加东西前先问你。" },
    ]);
    expect(listed.status).toBe("completed");
    expect(JSON.stringify(listed.results[0])).toContain(create.abilityId);
    expect(listed.results[1]).toMatchObject({
      tier: 1,
      confirmed: true,
      before: { choice: "do" },
      after: { choice: "ask" },
    });
    expect((await ability("calendar.create")).choice).toBe("ask");
    expect((await chat.read("memory.overview.read"))["memories"]).toEqual(memories);
    expect(settingsApprovals().filter((card) => card["status"] === "pending")).toEqual([]);

    const refused = await chat.say("删日程也不用问我", [
      change((await ability("calendar.delete")).abilityId, "do"),
      { text: "删日程改不成不用问，只能先问你或者不许。" },
    ]);
    expect(refused.status).toBe("completed");
    expect(refused.results[0]).toMatchObject({ error: "SETTINGS_REJECTED" });
    expect(settingsApprovals().filter((card) => card["status"] === "pending")).toEqual([]);
    expect((await ability("calendar.delete")).choice).toBe("ask");

    const loosened = await chat.say("加日程以后不用问我了", [
      change(create.abilityId, "do"),
      { text: "等你同意。" },
    ]);
    expect(loosened.status).not.toBe("completed");
    expect((await ability("calendar.create")).choice).toBe("ask");
    const card = settingsApprovals().at(-1);
    expect(card).toMatchObject({
      status: "pending",
      display: {
        displayTitle: `改设置 · 新建日程（${create.deviceName}）`,
        bodyPreview: "现在是“先问我”，要改成“直接做”",
      },
    });
    await chat.approve(await chat.read("approval.detail", { approvalRequestId: card?.["id"] }));
    await expect
      .poll(async () => (await ability("calendar.create")).choice, {
        timeout: 30_000,
        interval: 200,
      })
      .toBe("do");
    const done = (await chat.read("actions.read", { threadId: null, before: null }))["entries"];
    expect(JSON.stringify(done)).toContain(`新建日程（${create.deviceName}）`);
    expect(JSON.stringify(done)).not.toContain(create.abilityId);
  } finally {
    chatReply = undefined;
    await service.stop();
  }
}, 180_000);

it("[FIRST-1] 全新安装、Himawari 还没记下任何事：第一句话就能设提醒、打开勿扰，记忆页能手动添加", async () => {
  const service = await openInstalledMain();
  try {
    const chat = await settingsConversation(service);
    expect((await chat.read("memory.overview.read"))["manualAddReady"]).toBe(true);
    const reminded = await chat.say("提醒我 2030 年 1 月 2 日上午 9 点交房租", [
      {
        tool: "reminder_create",
        input: {
          title: "交房租",
          text: "交房租",
          due: `${new Date(Date.now() + 3 * 86_400_000).toISOString().slice(0, 10)}T09:00`,
        },
      },
      { text: "记下了。" },
    ]);
    expect(reminded.results).toHaveLength(1);
    expect(JSON.stringify(reminded.results[0])).not.toMatch(/NOT_READY|GENERATION_MISSING/u);
    expect(reminded.results[0]).not.toHaveProperty("error");
    const opened = await chat.say("打开勿扰", [
      {
        tool: "settings_change",
        input: {
          setting: "quiet_hours.set",
          values: { enabled: true, periods: nightly },
        },
      },
      { text: "已打开勿扰。" },
    ]);
    expect(opened.results[0]).toMatchObject({ tier: 1, confirmed: true });
    expect(await chat.read("quiet_hours.read")).toMatchObject({ enabled: true });
  } finally {
    chatReply = undefined;
    await service.stop();
  }
}, 180_000);

async function threadRevision(
  service: Awaited<ReturnType<typeof openInstalledMain>>,
  threadId: string,
) {
  const detail = await service.query("thread.detail", { threadId, afterSequence: 0, limit: 100 });
  return (detail.body as { payload: { thread: { revision: number } } }).payload.thread.revision;
}

it("[ADR-0285] answers three owner messages sent back to back in one run that sees all of them, through the inbox", async () => {
  const service = await openInstalledMain({ runPolicy: { inbox: { ownerWaitSeconds: 60 } } });
  const threadId = "thread-owner-inbox";
  let release = () => {};
  chatGate = new Promise<void>((resolve) => {
    release = resolve;
  });
  chatReply = (request) =>
    isAgentRequest({ path: "/v1/chat/completions", body: request })
      ? { text: "收到。这就记下。稍后提醒你。", sentenceMs: 200 }
      : { text: "好的" };
  const beingPlaced = (count: number) =>
    expect
      .poll(
        () => {
          const database = openQualifiedDatabase(databasePath);
          try {
            return (
              database
                .prepare(
                  "SELECT count(*) AS placed FROM inbox_events WHERE source_kind = 'owner_message' AND thread_id = ? AND status <> 'queued'",
                )
                .get(threadId) as { placed: number }
            ).placed;
          } finally {
            database.close();
          }
        },
        { timeout: 30_000 },
      )
      .toBeGreaterThanOrEqual(count);
  try {
    await service.command("thread.create", "owner-inbox-create", {
      threadId,
      answerLocale: "zh-CN",
      resultRef: await service.upload("owner-inbox-create-payload", "create"),
    });
    const start = providerRequests.length;
    const texts = ["第一句：明天下午", "第二句：三点和牙医", "第三句：提前半小时提醒我"];
    const runIds: string[] = [];
    for (const [index, content] of texts.entries()) {
      runIds.push(
        await service.submit({
          threadId,
          expectedRevision: await threadRevision(service, threadId),
          name: `owner-inbox-${index}`,
          content,
        }),
      );
    }
    await expect.poll(() => agentRequests(start).length, { timeout: 30_000 }).toBe(1);
    await beingPlaced(2);
    chatGate = beingPlaced(3);
    release();
    for (const runId of runIds) {
      const { run } = await waitForRunToLeaveExecution(service, threadId, runId);
      expect(run?.status).toBe("completed");
    }
    const final = agentRequests(start).at(-1);
    if (!final) throw new Error("AGENT_REQUEST_MISSING");
    for (const text of texts) expect(final.raw.split(text)).toHaveLength(2);
    const database = openQualifiedDatabase(databasePath);
    try {
      const rows = database
        .prepare(
          "SELECT source_ref AS sourceRef, status, run_id AS runId FROM inbox_events WHERE source_kind = 'owner_message' AND thread_id = ?",
        )
        .all(threadId) as Array<{ sourceRef: string; status: string; runId: string | null }>;
      expect(rows).toHaveLength(3);
      expect(rows.every((row) => row.status === "done")).toBe(true);
      expect(new Set(rows.map((row) => row.runId)).size).toBe(1);
      const answered = rows[0]?.runId;
      const answers = database
        .prepare(
          "SELECT COUNT(DISTINCT run_id) AS runs FROM thread_messages WHERE thread_id = ? AND role = 'agent'",
        )
        .get(threadId) as { runs: number };
      expect(answers.runs).toBe(1);
      expect(runIds).toContain(answered);
    } finally {
      database.close();
    }
    chatGate = undefined;
    const thanked = await submitTurn(service, threadId, "owner-inbox-later", "第四句：谢谢");
    expect(thanked.run?.status).toBe("completed");
    const later = agentRequests(start).at(-1);
    if (!later) throw new Error("AGENT_REQUEST_MISSING");
    for (const text of [...texts, "第四句：谢谢"])
      expect([text, later.raw.split(text).length - 1]).toEqual([text, 1]);
  } finally {
    release();
    chatGate = undefined;
    chatReply = undefined;
    await service.stop();
  }
}, 120_000);

function longAnswer(opening: string): string {
  return Array.from(
    { length: 40 },
    (_, index) => `${opening}第 ${index + 1} 句，把这一步说清楚再往下写。`,
  ).join("");
}

async function answerWhileTheReleaseChanges(input: {
  readonly name: string;
  readonly say: string;
  readonly replies: readonly ChatReply[];
  readonly beforeRetiring?: string;
  readonly whileRetiring?: string;
  readonly nextRunPolicy?: Readonly<Record<string, unknown>>;
  readonly ownerWaitSeconds?: number;
}) {
  const service = await openInstalledMain({
    supervised: true,
    ...(input.ownerWaitSeconds === undefined
      ? {}
      : { runPolicy: { inbox: { ownerWaitSeconds: input.ownerWaitSeconds } } }),
  });
  const pair = service.pair;
  if (!pair) throw new Error("SUPERVISED_PAIR_MISSING");
  const threadId = `thread-${input.name}`;
  const replies = [...input.replies];
  chatReply = (request) =>
    isAgentRequest({ path: "/v1/chat/completions", body: request })
      ? (replies.shift() ?? { text: "这一轮不该再问模型" })
      : answerPlainly();
  const read = () => service.query("thread.detail", { threadId, afterSequence: 0, limit: 100 });
  const say = async (name: string, content: string) =>
    service.submit({
      threadId,
      expectedRevision: await threadRevision(service, threadId),
      name: `${input.name}-${name}`,
      content,
    });
  try {
    await service.command("thread.create", `${input.name}-create`, {
      threadId,
      answerLocale: "zh-CN",
      resultRef: await service.upload(`${input.name}-create-payload`, "create"),
    });
    await pair.standBy(input.nextRunPolicy);
    const start = providerRequests.length;
    sentencesSent = 0;
    const runIds = [await say("say", input.say)];
    await expect.poll(() => sentencesSent, { timeout: 20_000, interval: 10 }).toBeGreaterThan(5);
    if (input.beforeRetiring !== undefined) {
      runIds.push(await say("before", input.beforeRetiring));
    }
    const sentencesWhenRetired = sentencesSent;
    await pair.retire();
    await pair.waitForEvent("pair.retiring");
    if (input.whileRetiring !== undefined) runIds.push(await say("while", input.whileRetiring));
    const refused: string[] = [];
    let answered = 0;
    while (sentencesSent < 40) {
      const outcome = await read().then(
        ({ status }) => (status === 200 ? undefined : `HTTP ${status}`),
        (error: Error) => error.message,
      );
      if (sentencesSent >= 40) break;
      if (outcome === undefined) answered += 1;
      else refused.push(outcome);
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    await pair.waitForNext();
    const statuses: (string | undefined)[] = [];
    for (const runId of runIds)
      statuses.push((await waitForRunToLeaveExecution(service, threadId, runId)).run?.status);
    const { messages } = (
      (await read()).body as {
        payload: { messages: Array<{ role: string; contentRef: string }> };
      }
    ).payload;
    const refs = messages
      .filter(({ role }) => role === "agent")
      .map(({ contentRef }) => contentRef);
    const texts =
      refs.length > 0 ? await service.device.post("payloads/text", { refs }) : undefined;
    const items = (texts?.body as { items?: Record<string, { text: string }> } | undefined)?.items;
    return {
      statuses,
      answers: refs.map((ref) => items?.[ref]?.text),
      requests: agentRequests(start),
      sentencesWhenRetired,
      whileRetiring: { answered, refused },
      paused: pair.events.find(({ event }) => event === "runs.handover_pause"),
    };
  } finally {
    chatReply = undefined;
    await service.stop();
  }
}

function reminderReply(said: string): ChatReply {
  return {
    text: said,
    sentenceMs: 50,
    tool: "reminder_create",
    input: {
      title: "交房租",
      text: "交房租",
      due: `${new Date(Date.now() + 3 * 86_400_000).toISOString().slice(0, 10)}T09:00`,
    },
  };
}

it("[ADR-0351] a release change in the middle of a round keeps that round and lets the new release run its tool once", async () => {
  const said = longAnswer("先记下来，");
  const concluded = longAnswer("都办好了，");
  const outcome = await answerWhileTheReleaseChanges({
    name: "handover-round",
    say: "提醒我三天后上午 9 点交房租，再详细说说你怎么安排的",
    replies: [reminderReply(said), { text: concluded }],
  });
  expect(outcome.sentencesWhenRetired).toBeLessThan(40);
  expect(outcome.paused).toMatchObject({ paused: 1, unsettled: 0 });
  expect(outcome.statuses).toEqual(["completed"]);
  expect(outcome.requests).toHaveLength(2);
  const [asked, continued] = outcome.requests as [
    (typeof outcome.requests)[number],
    (typeof outcome.requests)[number],
  ];
  expectAppendOnly(asked, continued);
  expect(continued.raw.split(said)).toHaveLength(2);
  const results = continued.body.messages.filter(({ role }) => role === "tool");
  expect(results).toHaveLength(1);
  expect(JSON.parse(String(results[0]?.content))).toMatchObject({ created: true });
  expect(outcome.answers).toEqual([`${said}\n\n${concluded}`]);
}, 180_000);

it("[ADR-0351] a new release with one more tool still continues the round it took over", async () => {
  const said = longAnswer("先记下来，");
  const outcome = await answerWhileTheReleaseChanges({
    name: "handover-new-tool",
    say: "提醒我三天后上午 9 点交房租，再详细说说你怎么安排的",
    replies: [reminderReply(said), { text: "都办好了。" }],
    nextRunPolicy: {
      publicSearch: {
        hostId: "host-installed",
        capabilityRef: "installed.search",
        capabilityVersion: "1.0.0",
        maximumBytes: 4096,
        scopeSource: "private_temp",
      },
    },
  });
  expect(outcome.paused).toMatchObject({ paused: 1, unsettled: 0 });
  expect(outcome.statuses).toEqual(["completed"]);
  expect(outcome.requests).toHaveLength(2);
  expect(outcome.answers).toEqual([`${said}\n\n都办好了。`]);
}, 180_000);

it.each([
  { gets: "joins the round while it may still wait", ownerWaitSeconds: 60, requests: 2 },
  { gets: "gets a round of its own once it waited long enough", ownerWaitSeconds: 1, requests: 3 },
])(
  "[ADR-0351] a message the owner adds during the round reaches the model once after the release change and $gets",
  async ({ ownerWaitSeconds, requests }) => {
    const added = "房租从 9 万涨到 10 万了";
    const outcome = await answerWhileTheReleaseChanges({
      name: `handover-follow-up-${ownerWaitSeconds}`,
      say: "提醒我三天后上午 9 点交房租，再详细说说你怎么安排的",
      beforeRetiring: `再加一句：${added}`,
      replies: [
        reminderReply(longAnswer("先记下来，")),
        ...Array.from({ length: requests - 1 }, () => ({ text: "办好了。" })),
      ],
      ownerWaitSeconds,
    });
    expect(outcome.sentencesWhenRetired).toBeLessThan(40);
    expect(outcome.paused).toMatchObject({ paused: 1, unsettled: 0 });
    expect(outcome.requests).toHaveLength(requests);
    const reached = outcome.requests.filter(({ raw }) => raw.includes(added));
    expect(reached.map(({ raw }) => raw.split(added).length - 1)).toEqual([1]);
  },
  180_000,
);

it("[ADR-0351] the old release keeps answering the App while it finishes writing, and a message sent meanwhile is answered by the new release", async () => {
  const answer = longAnswer("回答，");
  const outcome = await answerWhileTheReleaseChanges({
    name: "handover-answer",
    say: "详细说说怎么安排搬家",
    whileRetiring: "搬完以后再提醒我退押金",
    replies: [{ text: answer, sentenceMs: 100 }, { text: "好，押金也记着。" }],
  });
  expect(outcome.sentencesWhenRetired).toBeLessThan(40);
  expect(outcome.whileRetiring.refused).toEqual([]);
  expect(outcome.whileRetiring.answered).toBeGreaterThan(5);
  expect(outcome.statuses).toEqual(["completed", "completed"]);
  expect(outcome.requests).toHaveLength(2);
  expect(outcome.requests.at(-1)?.raw).toContain("搬完以后再提醒我退押金");
  expect(outcome.answers).toEqual([answer, "好，押金也记着。"]);
}, 180_000);

async function openOwnerComputer() {
  const socketPath = path.join(testRoot, `computer-${children.size}-${Date.now()}.sock`);
  const commands = new Map<
    string,
    {
      readonly keep: string;
      readonly result: Promise<UserComputerExecResult>;
      readonly finish: (output: string) => void;
    }
  >();
  const started: string[] = [];
  const followed: string[] = [];
  const stopped: string[] = [];
  const forgotten = new Set<string>();
  const emptyDraft = async () => ({ changes: [], truncated: false, pendingUntil: null });
  const commandOf = ({ keep }: Pick<UserComputerCommandRef, "keep">) =>
    [...commands].find(([, entry]) => entry.keep === keep);
  const server = await serveUserComputers(
    {
      exec: async ({ env, keep }: UserComputerExecInput) => {
        const { parametersJson } = JSON.parse(
          env?.[PI_CONTAINER_RUNNER_INPUT_VARIABLE] ?? "{}",
        ) as {
          parametersJson: string;
        };
        const { command } = JSON.parse(parametersJson) as { command: string };
        if (keep === undefined) throw computerCommandUnknown();
        let settle: (result: UserComputerExecResult) => void = () => {};
        const result = new Promise<UserComputerExecResult>((resolve) => {
          settle = resolve;
        });
        started.push(command);
        commands.set(command, {
          keep,
          result,
          finish: (output) =>
            settle({
              exitCode: 0,
              stdout: new TextEncoder().encode(
                JSON.stringify({ content: [{ type: "text", text: output }], isError: false }),
              ),
              stderr: new Uint8Array(),
              truncated: false,
            }),
        });
        return result;
      },
      attach: async (input) => {
        const [command, entry] = commandOf(input) ?? [];
        if (command !== undefined) followed.push(command);
        if (command === undefined || !entry || forgotten.has(command))
          throw computerCommandUnknown();
        return entry.result;
      },
      stopCommand: async ({ keep }) => {
        for (const [command, entry] of commands)
          if (keep === undefined || entry.keep === keep) stopped.push(command);
      },
      seedWorkspace: async () => ({ copied: true, seededFrom: null, seededAt: null }),
      settleDraft: emptyDraft,
      closeDraft: emptyDraft,
      applyDraftChange: async () => ({ outcome: "gone", sha256Current: null }),
      dropDraftChange: async () => ({ dropped: false }),
      readDraftChange: async () => ({ content: null, truncated: false }),
      readDraftNews: async () => ({ latest: [], waiting: [] }),
      inspectTrialDraft: async () => ({ changes: [], truncated: false }),
      readTrialDraftFile: async () => ({ content: null, truncated: false }),
      dropTrialDraft: async () => ({ dropped: false }),
    },
    socketPath,
  );
  return {
    socketPath,
    started,
    followed,
    stopped,
    forget: (command: string) => forgotten.add(command),
    finish: (command: string, output: string) => commands.get(command)?.finish(output),
    close: () => {
      for (const { finish } of commands.values()) finish("");
      return new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

async function openMainWithComputer(name: string, replies: readonly ChatReply[]) {
  const computer = await openOwnerComputer();
  const service = await openInstalledMain({
    supervised: true,
    computerSocket: computer.socketPath,
  });
  const { pair } = service;
  if (!pair) throw new Error("SUPERVISED_PAIR_MISSING");
  const threadId = `thread-${name}`;
  const queued = [...replies];
  chatReply = (request) =>
    isAgentRequest({ path: "/v1/chat/completions", body: request })
      ? (queued.shift() ?? { text: "结果收到了。" })
      : answerPlainly();
  sentencesSent = 0;
  await service.command("thread.create", `${name}-create`, {
    threadId,
    answerLocale: "zh-CN",
    resultRef: await service.upload(`${name}-create-payload`, "create"),
  });
  const start = providerRequests.length;
  const runId = await service.submit({
    threadId,
    expectedRevision: await threadRevision(service, threadId),
    name,
    content: "把项目的依赖装好",
  });
  return {
    computer,
    pair,
    requests: () => agentRequests(start),
    lastRequest: () => agentRequests(start).at(-1)?.raw ?? "",
    finished: async () => (await waitForRunToLeaveExecution(service, threadId, runId)).run?.status,
    close: async () => {
      chatReply = undefined;
      await service.stop();
      await computer.close();
    },
  };
}

const times = (text: string, part: string) => text.split(part).length - 1;

it("[ADR-0369] commands left in the background after the answer survive a release change, and the owner hears each real outcome once", async () => {
  const session = await openMainWithComputer("keep-after-answer", [
    { tool: "bash", input: { command: "npm ci" } },
    { tool: "bash", input: { command: "npm run build" } },
    { text: "两条都在后台跑着，做完告诉你。" },
  ]);
  const { computer, pair, requests, lastRequest } = session;
  try {
    await expect.poll(() => requests().length, { timeout: 20_000, interval: 50 }).toBe(3);
    expect(computer.started).toEqual(["npm ci", "npm run build"]);
    await pair.standBy();
    computer.forget("npm run build");
    await pair.retire();
    await pair.waitForNext();
    await expect
      .poll(() => [...computer.followed].sort(), { timeout: 30_000, interval: 50 })
      .toEqual(["npm ci", "npm run build"]);
    expect(requests()).toHaveLength(3);
    computer.finish("npm ci", "added 812 packages");
    await expect
      .poll(() => times(lastRequest(), "added 812 packages"), { timeout: 30_000, interval: 50 })
      .toBe(1);
    expect(times(lastRequest(), BACKGROUND_OUTCOME_INTERRUPTED.text)).toBe(1);
    expect(await session.finished()).toBe("completed");
    expect(computer.started).toEqual(["npm ci", "npm run build"]);
    expect(computer.stopped).toEqual([]);
  } finally {
    await session.close();
  }
}, 180_000);

it("[ADR-0369] a command running while the round is handed to the new release is followed there and reported once", async () => {
  const opening = longAnswer("先装依赖，");
  const session = await openMainWithComputer("keep-mid-round", [
    { text: opening, sentenceMs: 80, tool: "bash", input: { command: "npm ci" } },
    reminderReply(longAnswer("装着的时候，")),
    { text: "提醒记好了，依赖还在装。" },
  ]);
  const { computer, pair, requests, lastRequest } = session;
  try {
    await pair.standBy();
    await expect.poll(() => sentencesSent, { timeout: 20_000, interval: 10 }).toBeGreaterThan(45);
    await pair.retire();
    await pair.waitForNext();
    expect(pair.events.find(({ event }) => event === "runs.handover_pause")).toMatchObject({
      paused: 1,
      unsettled: 0,
    });
    await expect
      .poll(() => computer.followed, { timeout: 30_000, interval: 50 })
      .toEqual(["npm ci"]);
    computer.finish("npm ci", "added 812 packages");
    await expect
      .poll(() => times(lastRequest(), "added 812 packages"), { timeout: 30_000, interval: 50 })
      .toBe(1);
    expect(requests().every(({ raw }) => !raw.includes(BACKGROUND_OUTCOME_INTERRUPTED.text))).toBe(
      true,
    );
    expect(await session.finished()).toBe("completed");
    expect(computer.started).toEqual(["npm ci"]);
    expect(computer.stopped).toEqual([]);
  } finally {
    await session.close();
  }
}, 180_000);

it("[ADR-0369] a round the old release could not hand over in time has its commands stopped instead of left running unattended", async () => {
  const session = await openMainWithComputer("keep-not-handed-over", [
    { tool: "bash", input: { command: "npm ci" } },
    { text: longAnswer("还在装，"), sentenceMs: 200 },
  ]);
  const { computer, pair } = session;
  try {
    await pair.standBy();
    await expect.poll(() => sentencesSent, { timeout: 20_000, interval: 10 }).toBeGreaterThan(5);
    expect(computer.stopped).toEqual([]);
    await pair.retire();
    await pair.waitForNext();
    expect(pair.events.find(({ event }) => event === "runs.handover_pause")).toMatchObject({
      paused: 0,
      unsettled: 1,
    });
    await expect
      .poll(() => [...new Set(computer.stopped)], { timeout: 10_000, interval: 50 })
      .toEqual(["npm ci"]);
    expect(computer.started).toEqual(["npm ci"]);
    expect(computer.followed).toEqual([]);
  } finally {
    await session.close();
  }
}, 180_000);

it("[I-261223-a0mi] the old release leaves by itself while the Mac's Chrome stays connected", async () => {
  const service = await openInstalledMain({
    supervised: true,
    deviceKind: "mac",
    runPolicy: {
      userComputers: {
        socketPath: path.join(testRoot, "computers.sock"),
        projectModelSocketPath: path.join(testRoot, "project-models.sock"),
      },
      browser: await productionBrowserSettings(),
    },
  });
  const pair = service.pair;
  if (!pair) throw new Error("SUPERVISED_PAIR_MISSING");
  try {
    const issued = await service.device.post("browser/chrome/token", {});
    expect(issued.status, issued.raw).toBe(200);
    const url = new URL("/api/device/v1/browser/chrome/socket", pair.address());
    url.protocol = "ws:";
    const chrome = new WebSocket(
      url,
      ["himawari.chrome.v1", `token.${(issued.body as { token: string }).token}`],
      { headers: { host: new URL(publicOrigin).host } },
    );
    await new Promise<void>((resolve, reject) => {
      chrome.once("open", () => resolve());
      chrome.once("error", reject);
    });
    const closed = new Promise<number>((resolve) => chrome.once("close", resolve));
    await pair.standBy();
    await pair.retire();
    await pair.waitForNext();
    const events = pair.events.map(({ event }) => event);
    expect(events).not.toContain("pair.retire_timeout");
    expect(events).not.toContain("service.stop_step_stuck");
    expect(events).toContain("service.stopped");
    expect(pair.events.find(({ event }) => event === "http.closed")).toMatchObject({
      webSockets: 1,
      chromeSockets: 1,
      cut: 0,
    });
    expect(await closed).toBe(1012);
  } finally {
    await service.stop();
  }
}, 180_000);

it("[ADR-0441] 从备份取回的 Himawari 自己启动起来，像手机那样登录进去，读到最近的聊天、记忆和一个附件", async () => {
  const service = await openInstalledMain();
  const file = Buffer.from("备份演练要读到的附件".repeat(50));
  let sequence = 0;
  try {
    const device = await pairInstalledDevice(service);
    chatReply = () => answerPlainly();
    const main = await service.query("thread.main", {});
    const { threadId } = (main.body as { payload: { thread: { threadId: string } } }).payload
      .thread;
    const begun = await device("files/begin", {
      requestId: "RRRRRRRRRRRRRRRRRRRRRR",
      threadId,
      name: "drill.txt",
      bytes: file.length,
      sha256: createHash("sha256").update(file).digest("hex"),
    });
    expect(begun.status, begun.raw).toBeLessThan(300);
    const { uploadId } = begun.body as { uploadId: string };
    await device("files/chunk", { uploadId, offset: 0, data: file.toString("base64") });
    const uploaded = await device("files/complete", { uploadId });
    expect(uploaded.status, uploaded.raw).toBeLessThan(300);
    const { ref, original } = uploaded.body as { ref: string; original: string };
    const posted = await device("messages", {
      messageId: "device-message-restore-drill-0001",
      threadId,
      expectedRevision: await threadRevision(service, threadId),
      text: `备份里最近的一句话\n\n<file name="drill.txt" ref="${ref}" bytes="${file.length}" kind="file" original="${original}"/>`,
    });
    expect(posted.status, posted.raw).toBe(200);
    await waitForThreadRun(service, threadId);
    const detail = await service.query("thread.detail", { threadId, afterSequence: 0, limit: 100 });
    sequence = Math.max(
      ...(detail.body as { payload: { messages: { sequence: number }[] } }).payload.messages.map(
        (message) => message.sequence,
      ),
    );
    const contentRef = await service.upload("restore-drill-memory", "Andy 每周三晚上打羽毛球");
    const remembered = await device(
      "gateway",
      {
        gateway: "v2",
        type: "memory.create",
        messageId: "restore-drill-memory",
        idempotencyKey: "restore-drill-memory",
        dataClassification: "private",
        risk: "low",
        payload: { contentRef, category: "other", subCategory: null, pinned: false },
      },
      true,
    );
    expect(remembered.status, remembered.raw).toBe(200);
  } finally {
    chatReply = undefined;
    await service.stop();
  }
  const probe = createServer();
  await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", resolve));
  const { port } = probe.address() as { port: number };
  await new Promise((resolve) => probe.close(resolve));
  const configuration = JSON.parse(await readFile(configurationPath, "utf8"));
  configuration.http.listenPort = port;
  await writeFile(configurationPath, JSON.stringify(configuration), { mode: 0o600 });
  await cp(secretDirectory, path.join(stateRoot, "secrets"), { recursive: true });
  const { stdout } = await promisify(execFile)(
    process.execPath,
    [
      path.join(repositoryRoot, "scripts/operations/backup/start-and-read.mjs"),
      runtimePrefix,
      configurationPath,
    ],
    { env: { ...process.env, NODE_PATH: "", NODE_OPTIONS: "" }, timeout: 120_000 },
  );
  expect(JSON.parse(stdout.replace("READ_BACK ", ""))).toMatchObject({
    newestMessageSequence: sequence,
    newestMessageCharacters: expect.any(Number),
    memories: 1,
    memoryCharacters: "Andy 每周三晚上打羽毛球".length,
    attachments: 1,
    attachmentBytes: file.length,
    attachmentSha256: createHash("sha256").update(file).digest("hex"),
  });
  expect(stdout).not.toContain("羽毛球");
}, 240_000);
