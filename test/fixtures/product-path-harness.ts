import { type ChildProcessWithoutNullStreams, spawn, spawnSync } from "node:child_process";
import {
  appendFile,
  chmod,
  copyFile,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import {
  createServer as createHttpServer,
  type Server as HttpServer,
  type IncomingMessage,
  request as requestHttp,
  type ServerResponse,
} from "node:http";
import { createServer as createHttpsServer, type Server as HttpsServer } from "node:https";
import { hostname } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createAgentId, createDeploymentId, createOwnerId } from "@himawari-agent/domain";
import {
  applyMigrations,
  loadBundledMigrations,
  openQualifiedDatabase,
  SqliteProductStateRepository,
} from "@himawari-agent/persistence-sqlite";
import {
  EnvelopePayloadProtector,
  initializeStateRoot,
  RestrictedSecretFileSource,
  writeAuthorityFile,
} from "@himawari-agent/platform-node";
import { testTemporaryRoot } from "@himawari-agent/testing/temporary-root";
import {
  ProductionSubthreads,
  type ProductionSubthreadsOptions,
} from "../../apps/agent-service/src/production-subthreads.ts";
import type { TaskTreeSummary } from "../../apps/agent-service/src/production-task-tree-summary.ts";
import {
  buildProductPathConfiguration,
  type ProductPathPrimaryModel,
} from "./product-path-configuration.ts";
import { ACCEPTANCE_SELECTABLE_MODELS } from "./release-acceptance-models.ts";

export const repositoryRoot = fileURLToPath(new URL("../../", import.meta.url));
export const publicHost = "agent.example.test";
export const publicOrigin = `https://${publicHost}`;
const defaultOwnerId = "owner-product-path";
const agentId = "agent-product-path";
const deploymentId = "deployment-product-path";
const hostId = "product-path-host";
const workerInstanceId = `execution-worker:${deploymentId}`;
const grantId = "directory:product-path-workspace";
const authority = { deploymentId, authorityEpoch: 1, fencingToken: 1 };

export type ModelRequest = {
  readonly path: string;
  readonly model: string | undefined;
  readonly body: Record<string, unknown>;
};

export type ModelReply =
  | { readonly kind: "text"; readonly text: string; readonly delayMs?: number }
  | {
      readonly kind: "tool";
      readonly name: string;
      readonly arguments: Record<string, unknown>;
      readonly streamMs?: number;
    }
  | {
      readonly kind: "tools";
      readonly calls: readonly {
        readonly name: string;
        readonly arguments: Record<string, unknown>;
      }[];
    }
  | { readonly kind: "http-error"; readonly status: number }
  | { readonly kind: "drop" };

export type ModelScript = (request: {
  readonly lastUserText: string;
  readonly toolResults: readonly string[];
  readonly hasTools: boolean;
}) => ModelReply;

function runOpenSsl(arguments_: readonly string[]): void {
  const result = spawnSync("openssl", arguments_, { encoding: "utf8" });
  if (result.status !== 0) throw new Error(`openssl failed: ${result.stderr || result.stdout}`);
}

async function createCertificates(root: string) {
  const ca = { key: path.join(root, "ca-key.pem"), cert: path.join(root, "ca.pem") };
  runOpenSsl([
    "req",
    "-x509",
    "-newkey",
    "rsa:2048",
    "-nodes",
    "-keyout",
    ca.key,
    "-out",
    ca.cert,
    "-days",
    "1",
    "-subj",
    "/CN=Himawari product path test CA",
    "-addext",
    "basicConstraints=critical,CA:TRUE",
    "-addext",
    "keyUsage=critical,keyCertSign,cRLSign",
  ]);
  const leaf = (name: string, altName: string) => {
    const key = path.join(root, `${name}-key.pem`);
    const csr = path.join(root, `${name}.csr`);
    const cert = path.join(root, `${name}.pem`);
    const extensions = path.join(root, `${name}.ext`);
    runOpenSsl([
      "req",
      "-newkey",
      "rsa:2048",
      "-nodes",
      "-keyout",
      key,
      "-out",
      csr,
      "-subj",
      `/CN=${name}`,
    ]);
    return { key, csr, cert, extensions, altName };
  };
  const provider = leaf("provider", "IP:127.0.0.1");
  const front = leaf("front", `DNS:${publicHost}`);
  for (const item of [provider, front]) {
    await writeFile(
      item.extensions,
      `subjectAltName=${item.altName}\nextendedKeyUsage=serverAuth\n`,
    );
    runOpenSsl([
      "x509",
      "-req",
      "-in",
      item.csr,
      "-CA",
      ca.cert,
      "-CAkey",
      ca.key,
      "-CAcreateserial",
      "-out",
      item.cert,
      "-days",
      "1",
      "-sha256",
      "-extfile",
      item.extensions,
    ]);
    await chmod(item.key, 0o600);
  }
  await chmod(ca.key, 0o600);
  const trusted = path.join(root, "trusted.pem");
  const inherited = process.env["NODE_EXTRA_CA_CERTS"];
  await writeFile(
    trusted,
    Buffer.concat([
      await readFile(ca.cert),
      Buffer.from("\n"),
      inherited ? await readFile(inherited).catch(() => Buffer.alloc(0)) : Buffer.alloc(0),
    ]),
  );
  return { ca: ca.cert, trusted, provider, front };
}

async function listen(server: HttpsServer | HttpServer): Promise<number> {
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen({ host: "127.0.0.1", port: 0 }, () => resolve());
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("PORT_UNAVAILABLE");
  return address.port;
}

async function close(server: HttpsServer | HttpServer | undefined): Promise<void> {
  if (!server?.listening) return;
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
}

function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content))
    return content
      .map((part) =>
        part && typeof part === "object" && typeof (part as { text?: unknown }).text === "string"
          ? (part as { text: string }).text
          : "",
      )
      .join("");
  return "";
}

function sse(response: import("node:http").ServerResponse, chunks: readonly object[]): void {
  response.writeHead(200, { "content-type": "text/event-stream" });
  for (const chunk of chunks) response.write(`data: ${JSON.stringify(chunk)}\n\n`);
  response.end("data: [DONE]\n\n");
}

function run(command: string, args: readonly string[], env: NodeJS.ProcessEnv, cwd: string) {
  const result = spawnSync(command, args, { cwd, env, encoding: "utf8", timeout: 180_000 });
  if (result.status !== 0)
    throw new Error(
      `${path.basename(command)} ${args[0] ?? ""} failed: ${result.stderr || result.stdout || result.error?.message}`,
    );
  return result.stdout;
}

export interface ProductPathInstallation {
  readonly ownerId: string;
  readonly origin: string;
  readonly frontPort: number;
  readonly workspace: string;
  readonly stateRoot: string;
  readonly databasePath: string;
  readonly logDirectory: string;
  readonly modelRequests: ModelRequest[];
  setModelScript(script: ModelScript): void;
  setEmbeddingAvailable(available: boolean): void;
  delayNextEmbedding(milliseconds: number): void;
  readonly toolStreamStartedAt: number | null;
  setRunDeadline(milliseconds: number): Promise<void>;
  setCodingApproval(approval: "workspace_auto" | "ask"): Promise<void>;
  start(): Promise<void>;
  stop(): Promise<void>;
  diagnose(runId: string): unknown;
  running(): boolean;
  taskTreeSummary(runId: string): Promise<TaskTreeSummary | undefined>;
  readonly certificateAuthority: string;
  issueSetupCode(): Promise<string>;
  close(): Promise<void>;
}

export function productPathTemporaryPrefix(): string {
  const parent = testTemporaryRoot();
  if (process.env["HIMAWARI_TEST_TEMP_ROOT"] === undefined) return "/tmp/hma-pp-";
  const prefix = path.join(parent, "pp-");
  const installation = `${prefix}XXXXXX`;
  const sockets = [path.join(installation, "state/runtime/execution-admission.sock")];
  const maximumBytes = process.platform === "darwin" ? 103 : 107;
  for (const socket of sockets) {
    const bytes = Buffer.byteLength(socket);
    if (bytes > maximumBytes)
      throw new Error(
        `HIMAWARI_TEST_TEMP_ROOT socket path requires ${bytes} bytes; limit ${maximumBytes}: ${socket}`,
      );
  }
  return prefix;
}

const STARTUP_FAILURE_LOG_LIMIT = 5 * 1024 * 1024;

async function readFileOrEmpty(file: string): Promise<Buffer> {
  try {
    return await readFile(file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return Buffer.alloc(0);
    throw error;
  }
}

async function writeBoundedLog(destination: string, bytes: Buffer): Promise<void> {
  if (bytes.byteLength > STARTUP_FAILURE_LOG_LIMIT) {
    await writeFile(destination, bytes.subarray(bytes.byteLength - STARTUP_FAILURE_LOG_LIMIT));
    await writeFile(
      `${destination}.truncated.txt`,
      `已截断：原文件 ${bytes.byteLength} 字节，只保留最后 ${STARTUP_FAILURE_LOG_LIMIT} 字节。\n`,
    );
    return;
  }
  await writeFile(destination, bytes);
}

async function saveStartupFailureLogs(input: {
  readonly evidenceDirectory: string;
  readonly logDirectory: string;
  readonly label: string;
}): Promise<void> {
  await mkdir(input.evidenceDirectory, { recursive: true });
  const names = await readdir(input.logDirectory);
  const joinNumbered = async (prefix: string) => {
    const selected = names
      .filter((name) => name.startsWith(`${prefix}-`) && name.endsWith(".log"))
      .sort((left, right) => {
        const leftGeneration = Number(left.slice(prefix.length + 1, -".log".length));
        const rightGeneration = Number(right.slice(prefix.length + 1, -".log".length));
        return leftGeneration - rightGeneration;
      });
    const parts: Buffer[] = [];
    for (const name of selected) {
      const generation = name.slice(prefix.length + 1, -".log".length);
      parts.push(Buffer.from(`--- generation ${generation} ---\n`));
      const body = await readFileOrEmpty(path.join(input.logDirectory, name));
      parts.push(body);
      if (body.byteLength > 0 && body[body.byteLength - 1] !== 10) parts.push(Buffer.from("\n"));
    }
    return Buffer.concat(parts);
  };
  await writeBoundedLog(
    path.join(input.evidenceDirectory, `${input.label}.worker-stderr.txt`),
    await joinNumbered("worker-stderr"),
  );
}

export function assertLoopbackMagpieUrl(value: string): void {
  const url = new URL(value);
  if (
    url.protocol !== "http:" ||
    url.hostname !== "127.0.0.1" ||
    url.port === "" ||
    url.username !== "" ||
    url.password !== "" ||
    url.search !== "" ||
    url.hash !== "" ||
    url.pathname !== "/v1"
  )
    throw new Error("REAL_MAGPIE_MUST_BE_LOOPBACK");
}

export async function installProductPath(options: {
  readonly artifact: string;
  readonly context: string;
  readonly logDirectory: string;
  readonly sourceRoot?: string;
  readonly approval?: "workspace_auto" | "ask";
  readonly webSearch?: boolean;
  readonly selectableModels?: boolean;
  readonly realMagpie?: {
    readonly url: string;
    readonly keyFile: string;
    readonly model?: ProductPathPrimaryModel;
  };
  readonly userComputers?: { readonly socketPath: string };
}): Promise<ProductPathInstallation> {
  if (options.realMagpie) assertLoopbackMagpieUrl(options.realMagpie.url);
  const testRoot = await realpath(await mkdtemp(productPathTemporaryPrefix()));
  const ownerId = options.userComputers
    ? `${defaultOwnerId}-${path.basename(testRoot).replace(/[^a-zA-Z0-9]/gu, "")}`
    : defaultOwnerId;
  const stateRoot = path.join(testRoot, "state");
  const runtimePrefix = path.join(testRoot, "prefix");
  const secretDirectory = path.join(testRoot, "secrets");
  const workspace = path.join(testRoot, "workspace");
  const configurationPath = path.join(testRoot, "configuration.json");
  await mkdir(options.logDirectory, { recursive: true });
  for (const directory of [stateRoot, secretDirectory, workspace])
    await mkdir(directory, { recursive: true, mode: 0o700 });
  const recordHostIdentity = async (phase: string, generation: number) => {
    const encoded = await readFile(
      path.join(stateRoot, ".himawari-state-root.lock", "owner.json"),
      "utf8",
    ).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return null;
      throw error;
    });
    const owner = encoded === null ? null : (JSON.parse(encoded) as Record<string, unknown>);
    await appendFile(
      path.join(options.logDirectory, "host-identity.jsonl"),
      `${JSON.stringify({
        at: new Date().toISOString(),
        phase,
        generation,
        testRoot,
        observerPid: process.pid,
        hostname: hostname(),
        lock: owner === null ? null : { host: owner["host"], pid: owner["pid"] },
      })}\n`,
    );
  };
  await recordHostIdentity("installation-before", 0);
  const certificates = await createCertificates(testRoot);

  let modelScript: ModelScript = () => ({ kind: "text", text: "默认回答" });
  let embeddingAvailable = true;
  let nextEmbeddingDelayMs = 0;
  let toolStreamStartedAt: number | null = null;
  const modelRequests: ModelRequest[] = [];
  let providerPort = 0;
  let appPort = 0;
  const handleProvider = (request: IncomingMessage, response: ServerResponse) => {
    const requestPath = request.url ?? "/";
    const received: Buffer[] = [];
    request.on("data", (chunk: Buffer | string) => {
      received.push(typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk);
    });
    request.on("end", () => {
      const raw = Buffer.concat(received).toString("utf8");
      const body = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
      modelRequests.push({
        path: requestPath,
        model: typeof body["model"] === "string" ? body["model"] : undefined,
        body,
      });
      if (requestPath === "/v1/embeddings") {
        if (!embeddingAvailable) {
          request.socket.destroy();
          return;
        }
        const delayMs = nextEmbeddingDelayMs;
        nextEmbeddingDelayMs = 0;
        const answer = () => {
          if (response.destroyed) return;
          response.writeHead(200, { "content-type": "application/json" });
          response.end(
            JSON.stringify({
              object: "list",
              model: body["model"],
              data: [
                {
                  object: "embedding",
                  index: 0,
                  embedding: Array(Number(body["dimensions"])).fill(0.1),
                },
              ],
              usage: { prompt_tokens: 8, total_tokens: 8 },
              providerMetadata: {
                gateway: {
                  generationId: `embedding-${modelRequests.length}`,
                  routing: { finalProvider: "deepinfra" },
                  cost: "0",
                },
              },
            }),
          );
        };
        if (delayMs > 0) setTimeout(answer, delayMs);
        else answer();
        return;
      }
      if (requestPath !== "/v1/chat/completions") {
        response.writeHead(404);
        response.end();
        return;
      }
      const messages = Array.isArray(body["messages"])
        ? (body["messages"] as Array<{ role?: string; content?: unknown }>)
        : [];
      const lastUser = [...messages].reverse().find((message) => message.role === "user");
      const lastUserIndex = lastUser ? messages.lastIndexOf(lastUser) : -1;
      const reply = modelScript({
        lastUserText: textOf(lastUser?.content),
        toolResults: messages
          .slice(lastUserIndex + 1)
          .filter((message) => message.role === "tool")
          .map((message) => textOf(message.content)),
        hasTools: Array.isArray(body["tools"]) && body["tools"].length > 0,
      });
      const base = {
        id: `completion-${modelRequests.length}`,
        object: "chat.completion.chunk",
        created: Math.floor(Date.now() / 1000),
        model: body["model"],
      };
      const usage = { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15, cost: 0 };
      const provider_metadata = {
        gateway: {
          generationId: `generation-${modelRequests.length}`,
          routing: { finalProvider: "morph" },
          cost: "0",
        },
      };
      if (reply.kind === "drop") {
        request.socket.destroy();
        return;
      }
      if (reply.kind === "http-error") {
        response.writeHead(reply.status, { "content-type": "application/json" });
        response.end(
          JSON.stringify({ error: { message: "scripted failure", code: reply.status } }),
        );
        return;
      }
      if (reply.kind === "tool" && reply.streamMs) {
        const id = `call-${modelRequests.length}-0`;
        const argumentsText = JSON.stringify(reply.arguments);
        const pieces = 40;
        const size = Math.ceil(argumentsText.length / pieces);
        const chunk = (delta: object, finish: string | null, extra: object = {}) =>
          `data: ${JSON.stringify({ ...base, choices: [{ index: 0, delta, finish_reason: finish }], ...extra })}\n\n`;
        response.writeHead(200, { "content-type": "text/event-stream" });
        response.write(
          chunk(
            {
              role: "assistant",
              tool_calls: [
                { index: 0, id, type: "function", function: { name: reply.name, arguments: "" } },
              ],
            },
            null,
          ),
        );
        toolStreamStartedAt = Date.now();
        let sent = 0;
        const timer = setInterval(() => {
          if (response.destroyed) return clearInterval(timer);
          const piece = argumentsText.slice(sent * size, (sent + 1) * size);
          sent += 1;
          if (piece)
            response.write(
              chunk({ tool_calls: [{ index: 0, function: { arguments: piece } }] }, null),
            );
          if (sent < pieces) return;
          clearInterval(timer);
          response.write(chunk({ provider_metadata }, "tool_calls", { usage }));
          response.end("data: [DONE]\n\n");
        }, reply.streamMs / pieces);
        return;
      }
      if (reply.kind === "tool" || reply.kind === "tools") {
        const calls = reply.kind === "tool" ? [reply] : reply.calls;
        sse(response, [
          {
            ...base,
            choices: [
              {
                index: 0,
                delta: {
                  role: "assistant",
                  tool_calls: calls.map((call, index) => ({
                    index,
                    id: `call-${modelRequests.length}-${index}`,
                    type: "function",
                    function: { name: call.name, arguments: JSON.stringify(call.arguments) },
                  })),
                },
                finish_reason: null,
              },
            ],
          },
          {
            ...base,
            choices: [{ index: 0, delta: { provider_metadata }, finish_reason: "tool_calls" }],
            usage,
          },
        ]);
        return;
      }
      const finish = () =>
        sse(response, [
          {
            ...base,
            choices: [
              {
                index: 0,
                delta: { role: "assistant", content: reply.text },
                finish_reason: null,
              },
            ],
          },
          {
            ...base,
            choices: [{ index: 0, delta: { provider_metadata }, finish_reason: "stop" }],
            usage,
          },
        ]);
      if (reply.delayMs) setTimeout(finish, reply.delayMs);
      else finish();
    });
  };
  const provider = createHttpsServer(
    {
      cert: await readFile(certificates.provider.cert),
      key: await readFile(certificates.provider.key),
    },
    handleProvider,
  );
  providerPort = await listen(provider);
  const catalog = options.selectableModels
    ? createHttpServer((request, response) => {
        if (!(request.method === "GET" && request.url === "/v1/models")) {
          handleProvider(request, response);
          return;
        }
        const listed = (id: string, label: string) => ({
          id,
          object: "model",
          type: "model",
          display_name: label,
          magpie_label: label,
          context_window: 32768,
          context_length: 32768,
          max_input_tokens: 32768,
          max_output_tokens: 2048,
          modalities: { input: ["text"], output: ["text"] },
          reasoning: false,
          tool_call: true,
        });
        response.writeHead(200, { "content-type": "application/json" });
        response.end(
          JSON.stringify({
            object: "list",
            data: [
              listed("deepseek/deepseek-v4.1-flash", "Product path primary"),
              ...ACCEPTANCE_SELECTABLE_MODELS.map((entry) => listed(entry.model, entry.name)),
            ],
          }),
        );
      })
    : undefined;
  const catalogPort = catalog ? await listen(catalog) : 0;
  const magpieUrl = options.realMagpie
    ? options.realMagpie.url
    : catalog
      ? `http://127.0.0.1:${catalogPort}/v1`
      : undefined;

  const front = createHttpsServer(
    { cert: await readFile(certificates.front.cert), key: await readFile(certificates.front.key) },
    (request, response) => {
      const upstream = requestHttp(
        {
          host: "127.0.0.1",
          port: appPort,
          method: request.method,
          path: request.url,
          headers: request.headers,
        },
        (answer) => {
          response.writeHead(answer.statusCode ?? 502, answer.headers);
          answer.on("close", () => {
            if (!answer.complete) response.destroy();
          });
          answer.pipe(response);
        },
      );
      upstream.on("error", () => {
        if (!response.headersSent) response.writeHead(502);
        response.end();
      });
      response.on("close", () => upstream.destroy());
      request.pipe(upstream);
    },
  );
  const frontPort = await listen(front);
  const writeListenerPorts = () =>
    writeFile(
      path.join(options.logDirectory, "listener-ports.json"),
      JSON.stringify({ appPort, providerPort, frontPort }),
    );

  const installEnv = { ...process.env, NODE_PATH: "", NODE_OPTIONS: "" };
  if (options.sourceRoot) {
    run(
      process.execPath,
      [
        path.join(repositoryRoot, "test/fixtures/product-path-install.mjs"),
        runtimePrefix,
        options.artifact,
        options.context,
        options.sourceRoot,
      ],
      {
        ...installEnv,
        GIT_DIR: path.join(repositoryRoot, ".git"),
        GIT_WORK_TREE: options.sourceRoot,
      },
      testRoot,
    );
  } else {
    run(
      process.execPath,
      [
        path.join(repositoryRoot, "scripts/install-node-runtime.mjs"),
        "--prefix",
        runtimePrefix,
        "--artifact",
        options.artifact,
        "--context",
        options.context,
      ],
      installEnv,
      testRoot,
    );
  }
  const runtimeRoot = path.join(runtimePrefix, "lib/himawari-agent");

  const layout = await initializeStateRoot(stateRoot);
  const databasePath = path.join(layout.data, "product.sqlite");
  const database = openQualifiedDatabase(databasePath);
  applyMigrations(database, await loadBundledMigrations());
  database.prepare("INSERT INTO owners (id, revision) VALUES (?, 0)").run(ownerId);
  database
    .prepare("INSERT INTO agents (id, owner_id, revision) VALUES (?, ?, 0)")
    .run(agentId, ownerId);
  database
    .prepare(
      "INSERT INTO deployments (id, owner_id, agent_id, revision, status, authority_epoch, fencing_token) VALUES (?, ?, ?, 0, 'active', ?, ?)",
    )
    .run(deploymentId, ownerId, agentId, authority.authorityEpoch, authority.fencingToken);
  database.close();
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
  const tokenPath = path.join(layout.runtime, "worker-token.json");
  await writeFile(
    tokenPath,
    JSON.stringify({
      tokenRef: "worker-process-token",
      tokenValue: "0123456789abcdef0123456789abcdef",
    }),
    { mode: 0o600 },
  );
  for (const [name, value] of [
    ["payload-kek.v1", "22".repeat(32)],
    ["identity-csrf.v1", "11".repeat(32)],
    [
      "vercel-ai-gateway-api-key.v1",
      options.realMagpie
        ? (await readFile(options.realMagpie.keyFile, "utf8")).trim()
        : "local-provider-fixture",
    ],
  ] as const)
    await writeFile(path.join(secretDirectory, name), value, { mode: 0o600 });

  const configuration = buildProductPathConfiguration({
    deploymentId,
    ownerId,
    agentId,
    stateRoot,
    runtimeDirectory: layout.runtime,
    publicOrigin,
    hostId,
    workerInstanceId,
    grantId,
    approval: options.approval,
    webSearch: options.webSearch,
    modelCatalogUrl: magpieUrl,
    primaryModel: options.realMagpie?.model,
    userComputers: options.userComputers,
  });
  await writeFile(configurationPath, JSON.stringify(configuration), { mode: 0o600 });

  const cli = path.join(runtimePrefix, "bin/himawari");
  run(
    cli,
    [
      "workspace",
      "grant",
      "--config",
      configurationPath,
      "--directory",
      workspace,
      "--host-id",
      hostId,
      "--id",
      grantId,
      "--expires-at",
      new Date(Date.now() + 86_400_000).toISOString(),
      "--confirm",
      workspace,
    ],
    installEnv,
    testRoot,
  );

  const serviceEnv = {
    ...process.env,
    NODE_PATH: "",
    NODE_OPTIONS: "",
    NODE_EXTRA_CA_CERTS: certificates.trusted,
    HIMAWARI_TEST_RUNTIME_ROOT: runtimeRoot,
    HIMAWARI_TEST_CONFIGURATION: configurationPath,
    HIMAWARI_TEST_SECRET_DIRECTORY: secretDirectory,
    HIMAWARI_TEST_MODEL_URL: `https://127.0.0.1:${providerPort}/v1`,
    ...(magpieUrl ? { HIMAWARI_TEST_MAGPIE_URL: magpieUrl } : {}),
  };
  const serviceArgs = [
    "--config",
    configurationPath,
    "--worker-token-file",
    tokenPath,
    "--profile",
    "production",
  ];
  let processes:
    | { main: ChildProcessWithoutNullStreams; worker: ChildProcessWithoutNullStreams }
    | undefined;
  let generation = 0;
  const { createWriteStream } = await import("node:fs");
  const streams: Array<ReturnType<typeof createWriteStream>> = [];
  const waitStreams = async () => {
    await Promise.all(
      streams.map(
        (stream) =>
          new Promise<void>((resolve) => {
            if (stream.closed) {
              resolve();
              return;
            }
            const timer = setTimeout(() => {
              if (stream.closed) {
                resolve();
                return;
              }
              stream.end(() => resolve());
            }, 1000);
            stream.once("close", () => {
              clearTimeout(timer);
              resolve();
            });
          }),
      ),
    );
  };
  const alive = (child: ChildProcessWithoutNullStreams) =>
    child.exitCode === null && child.signalCode === null;
  const exited = (child: ChildProcessWithoutNullStreams, timeoutMs: number) =>
    alive(child)
      ? new Promise<boolean>((resolve) => {
          const timer = setTimeout(() => resolve(false), timeoutMs);
          child.once("exit", () => {
            clearTimeout(timer);
            resolve(true);
          });
        })
      : Promise.resolve(true);
  const terminate = async (child: ChildProcessWithoutNullStreams) => {
    if (!alive(child)) return;
    child.kill("SIGTERM");
    if (!(await exited(child, 15_000))) {
      child.kill("SIGKILL");
      await exited(child, 5_000);
    }
  };
  const logTo = (name: string, child: ChildProcessWithoutNullStreams) => {
    const stream = createWriteStream(path.join(options.logDirectory, `${name}-${generation}.log`), {
      flags: "a",
    });
    streams.push(stream);
    child.stdout.pipe(stream);
    child.stderr.pipe(stream);
    if (name === "worker") {
      const errStream = createWriteStream(
        path.join(options.logDirectory, `worker-stderr-${generation}.log`),
        { flags: "a" },
      );
      streams.push(errStream);
      child.stderr.pipe(errStream);
    }
  };

  const startServices = async () => {
    if (processes) throw new Error("PRODUCT_PATH_ALREADY_RUNNING");
    generation += 1;
    await writeFile(path.join(options.logDirectory, `worker-stderr-${generation}.log`), "", {
      flag: "a",
    });
    const main = spawn(
      process.execPath,
      [
        "--no-global-search-paths",
        path.join(repositoryRoot, "test/fixtures/production-service-main-child.mjs"),
        ...serviceArgs,
      ],
      { cwd: testRoot, stdio: ["pipe", "pipe", "pipe"], env: serviceEnv },
    );
    const worker = spawn(
      process.execPath,
      [
        "--no-global-search-paths",
        path.join(runtimeRoot, "node_modules/@himawari-agent/execution-worker/dist/main.js"),
        ...serviceArgs,
      ],
      {
        cwd: testRoot,
        stdio: ["pipe", "pipe", "pipe"],
        env: serviceEnv,
      },
    );
    processes = { main, worker };
    logTo("agent", main);
    logTo("worker", worker);
    await new Promise<void>((resolve, reject) => {
      let output = "";
      const timer = setTimeout(() => reject(new Error("PRODUCT_PATH_READY_TIMEOUT")), 60_000);
      main.stdout.on("data", (chunk: Buffer) => {
        output += chunk.toString("utf8");
        const line = output
          .split("\n")
          .find((candidate) => candidate.startsWith("HIMAWARI_PRODUCTION_HTTP_READY "));
        if (line) {
          clearTimeout(timer);
          const ready = JSON.parse(line.slice("HIMAWARI_PRODUCTION_HTTP_READY ".length));
          const port = new URL(ready.address).port;
          if (!port) reject(new Error("PRODUCT_PATH_READY_PORT_MISSING"));
          else {
            appPort = Number(port);
            resolve();
          }
        }
      });
      main.once("exit", (code, signal) => {
        clearTimeout(timer);
        reject(new Error(`PRODUCT_PATH_MAIN_EXITED:${code ?? signal}`));
      });
    });
    await writeListenerPorts();
  };
  const start = async () => {
    const nextGeneration = generation + 1;
    await recordHostIdentity("start-before", nextGeneration);
    try {
      await startServices();
      await recordHostIdentity("start-ready", nextGeneration);
    } catch (error) {
      await recordHostIdentity("start-failed", nextGeneration);
      throw error;
    }
  };
  const stop = async () => {
    const current = processes;
    processes = undefined;
    if (!current) return;
    await terminate(current.main);
    await terminate(current.worker);
  };

  await recordHostIdentity("installation-after", 0);
  return {
    ownerId,
    origin: publicOrigin,
    frontPort,
    workspace,
    stateRoot,
    databasePath,
    logDirectory: options.logDirectory,
    modelRequests,
    setModelScript: (script) => {
      modelScript = script;
    },
    setEmbeddingAvailable: (available) => {
      embeddingAvailable = available;
    },
    delayNextEmbedding: (milliseconds) => {
      nextEmbeddingDelayMs = milliseconds;
    },
    get toolStreamStartedAt() {
      return toolStreamStartedAt;
    },
    setRunDeadline: async (milliseconds) => {
      if (processes || !Number.isSafeInteger(milliseconds) || milliseconds < 1000)
        throw new Error("PRODUCT_PATH_DEADLINE_CONFIGURATION_INVALID");
      configuration.deadlines.runMs = milliseconds;
      await writeFile(configurationPath, JSON.stringify(configuration), { mode: 0o600 });
    },
    setCodingApproval: async (approval) => {
      if (processes || (approval !== "workspace_auto" && approval !== "ask"))
        throw new Error("PRODUCT_PATH_APPROVAL_CONFIGURATION_INVALID");
      configuration.runPolicy.coding.approval = approval;
      await writeFile(configurationPath, JSON.stringify(configuration), { mode: 0o600 });
    },
    start,
    stop,
    diagnose: (runId) =>
      JSON.parse(
        run(
          path.join(runtimePrefix, "bin/himawari"),
          [
            "diagnose",
            "run",
            "--config",
            configurationPath,
            "--secret-dir",
            secretDirectory,
            "--run",
            runId,
          ],
          serviceEnv,
          testRoot,
        ),
      ),
    running: () => (processes ? alive(processes.main) : false),
    taskTreeSummary: async (runId) => {
      if (processes) throw new Error("PRODUCT_PATH_SUMMARY_NEEDS_STOPPED_SERVICE");
      const repository = await SqliteProductStateRepository.open({
        stateRoot,
        databasePath,
        minimumFreeBytes: 0,
        now: () => new Date().toISOString(),
      });
      try {
        const subthreads = new ProductionSubthreads({
          ownerId: createOwnerId(ownerId),
          agentId: createAgentId(agentId),
          store: repository.subthreads(),
          traces: repository.traceStore(),
          payloads: repository.payloadStore(createOwnerId(ownerId), createAgentId(agentId)),
          protector: new EnvelopePayloadProtector({
            keys: new RestrictedSecretFileSource(secretDirectory),
            activeKey: { keyRef: "payload-kek", kekVersion: "v1", dekVersion: "dek-v1" },
          }),
          clock: { now: () => new Date().toISOString() },
        } as unknown as ProductionSubthreadsOptions);
        return await subthreads.taskTreeSummary(runId);
      } finally {
        await repository.close();
      }
    },
    certificateAuthority: certificates.ca,
    issueSetupCode: async () => {
      const issued = JSON.parse(
        run(cli, ["sign-in", "setup-code", "--config", configurationPath], serviceEnv, testRoot),
      ) as { setupCode?: unknown };
      if (typeof issued.setupCode !== "string") throw new Error("PRODUCT_PATH_SETUP_CODE_MISSING");
      return issued.setupCode;
    },
    close: async () => {
      await stop();
      await waitStreams();
      const evidenceDirectory =
        process.env["HIMAWARI_PRODUCT_PATH_EVIDENCE"] ?? options.logDirectory;
      const logLabel = [
        path.basename(path.dirname(options.logDirectory)),
        path.basename(options.logDirectory),
      ].join("-");
      await saveStartupFailureLogs({
        evidenceDirectory,
        logDirectory: options.logDirectory,
        label: logLabel,
      });
      for (const suffix of ["", "-wal", "-shm"])
        await copyFile(
          `${databasePath}${suffix}`,
          path.join(options.logDirectory, `product.sqlite${suffix}`),
        ).catch(() => undefined);
      await close(front);
      await close(provider);
      await close(catalog);
      if (process.env["HIMAWARI_PRODUCT_PATH_KEEP_ROOT"] === "1")
        await writeFile(path.join(options.logDirectory, "kept-root.txt"), `${testRoot}\n`);
      else await rm(testRoot, { recursive: true, force: true, maxRetries: 5 });
    },
  };
}
