import { chmod, rename, rm } from "node:fs/promises";
import {
  createServer,
  type IncomingHttpHeaders,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import { Readable } from "node:stream";
import type { ReadableStream as NodeReadableStream } from "node:stream/web";
import {
  type ModelEgressExchange,
  ModelEgressRefusedError,
} from "@himawari-agent/application/runtime-port";
import { type ProviderResponse, readProviderResponse } from "@himawari-agent/runtime-pi";
import {
  decodeProjectLine,
  PROJECT_LINE_HEADER,
  type ProjectLine,
} from "@himawari-agent/runtime-sandbox/computers";
import { ProjectModelEstimates } from "./production-project-model-estimate.js";
import {
  ProjectModelStreamRestorer,
  restoreModelAnswer,
} from "./production-project-model-restoration.js";

export type ProjectModelEndpoint = "messages" | "chat/completions";

export interface ProjectModelUsage {
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cacheReadTokens: number;
  readonly cacheWriteTokens: number;
}

export type ProjectModelOutcome =
  | {
      readonly kind: "used";
      readonly usage: ProjectModelUsage;
      readonly complete: boolean;
    }
  | { readonly kind: "refused"; readonly httpStatus: number }
  | { readonly kind: "unreached" }
  | { readonly kind: "estimated"; readonly usage: ProjectModelUsage };

export type ProjectModelAdmission =
  | {
      readonly allowed: true;
      readonly model: string;
      readonly baseUrl: string;
      readonly secret: string;
      readonly signal: AbortSignal;
      answered(response: ProviderResponse): void;
      settle(outcome: ProjectModelOutcome): Promise<void>;
    }
  | {
      readonly allowed: false;
      readonly httpStatus: number;
      readonly code: string;
      readonly message: string;
    };

export interface ProjectModelRelayOptions {
  admit(line: ProjectLine, endpoint: ProjectModelEndpoint): Promise<ProjectModelAdmission>;
  exchange(line: ProjectLine): ModelEgressExchange;
  readonly maximumRequestBytes: number;
  readonly silentMs?: number;
  readonly fetch?: typeof fetch;
  readonly onFailure?: (error: unknown) => void;
}

const ENDPOINTS: Readonly<Record<string, ProjectModelEndpoint>> = Object.freeze({
  "/v1/messages": "messages",
  "/v1/chat/completions": "chat/completions",
});
const FORWARDED_REQUEST_HEADERS = [
  "accept",
  "anthropic-beta",
  "anthropic-version",
  "session_id",
  "x-client-request-id",
  "x-session-affinity",
] as const;
const FORWARDED_RESPONSE_HEADERS = ["content-type", "retry-after"] as const;
const HIDDEN_KEY = "[key]";
const MODEL_SILENT_MS = 5 * 60_000;
const HEARTBEAT_LINE = /^(?::|event:|data:\s*\{\s*"type"\s*:\s*"ping"|$)/u;

export class ProjectModelSilentError extends Error {
  readonly code = "PROJECT_MODEL_SILENT";
  constructor() {
    super("PROJECT_MODEL_SILENT");
    this.name = "ProjectModelSilentError";
  }
}

type Fields = Record<string, unknown>;

const fields = (value: unknown): Fields | undefined =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Fields)
    : undefined;

const tokens = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isFinite(value) && value >= 0 ? Math.floor(value) : undefined;

export class ProjectModelUsageReader {
  readonly #endpoint: ProjectModelEndpoint;
  readonly #decoder = new TextDecoder();
  #pending = "";
  #input: number | undefined;
  #output: number | undefined;
  #cacheRead = 0;
  #cacheWrite = 0;

  constructor(endpoint: ProjectModelEndpoint) {
    this.#endpoint = endpoint;
  }

  push(chunk: Uint8Array): { readonly said: boolean } {
    this.#pending += this.#decoder.decode(chunk, { stream: true });
    const lines = this.#pending.split(/\r?\n/u);
    this.#pending = lines.pop() ?? "";
    for (const line of lines) this.#line(line);
    return { said: lines.some((line) => !HEARTBEAT_LINE.test(line.trim())) };
  }

  finish(): ProjectModelUsage | null {
    this.#line(this.#pending);
    this.#pending = "";
    if (this.#input === undefined || this.#output === undefined) return null;
    return Object.freeze({
      inputTokens: this.#input,
      outputTokens: this.#output,
      cacheReadTokens: this.#cacheRead,
      cacheWriteTokens: this.#cacheWrite,
    });
  }

  #line(line: string): void {
    const text = line.startsWith("data:") ? line.slice(5).trim() : line.trim();
    if (!text.startsWith("{") || !text.includes('"usage"')) return;
    let body: Fields | undefined;
    try {
      body = fields(JSON.parse(text));
    } catch {
      return;
    }
    const usage = fields(body?.["usage"]) ?? fields(fields(body?.["message"])?.["usage"]);
    if (!usage) return;
    if (this.#endpoint === "messages") {
      this.#input = tokens(usage["input_tokens"]) ?? this.#input;
      this.#output = tokens(usage["output_tokens"]) ?? this.#output;
      this.#cacheRead = tokens(usage["cache_read_input_tokens"]) ?? this.#cacheRead;
      this.#cacheWrite = tokens(usage["cache_creation_input_tokens"]) ?? this.#cacheWrite;
      return;
    }
    const prompt = tokens(usage["prompt_tokens"]);
    const details = fields(usage["prompt_tokens_details"]);
    const cached = tokens(details?.["cached_tokens"]) ?? 0;
    const written = tokens(details?.["cache_write_tokens"]) ?? 0;
    if (prompt !== undefined) {
      this.#cacheRead = cached;
      this.#cacheWrite = written;
      this.#input = Math.max(0, prompt - cached - written);
    }
    this.#output = tokens(usage["completion_tokens"]) ?? this.#output;
  }
}

async function readBody(request: IncomingMessage, limit: number): Promise<string | null> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > limit) return null;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

function refuse(response: ServerResponse, status: number, code: string, message: string): void {
  if (response.headersSent) {
    response.destroy();
    return;
  }
  response.writeHead(status, { "content-type": "application/json" });
  response.end(JSON.stringify({ type: "error", error: { type: code, code, message } }));
}

function upstreamHeaders(
  incoming: IncomingHttpHeaders,
  endpoint: ProjectModelEndpoint,
  secret: string,
): Record<string, string> {
  const headers: Record<string, string> = { "content-type": "application/json" };
  for (const name of FORWARDED_REQUEST_HEADERS) {
    const value = incoming[name];
    if (typeof value === "string") headers[name] = value;
  }
  if (endpoint === "messages") headers["x-api-key"] = secret;
  else headers["authorization"] = `Bearer ${secret}`;
  return headers;
}

export function createProjectModelRelay(options: ProjectModelRelayOptions) {
  const send = options.fetch ?? fetch;
  const failed = options.onFailure ?? (() => undefined);
  const estimates = new ProjectModelEstimates();

  async function relay(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const line = decodeProjectLine(request.headers[PROJECT_LINE_HEADER]);
    if (!line) return refuse(response, 401, "PROJECT_LINE_REQUIRED", "没有写明是哪条线的请求");
    const endpoint = ENDPOINTS[(request.url ?? "").split("?")[0] ?? ""];
    if (!endpoint || request.method !== "POST")
      return refuse(response, 404, "PROJECT_MODEL_ENDPOINT_UNKNOWN", "只转发模型请求");
    const text = await readBody(request, options.maximumRequestBytes);
    if (text === null) return refuse(response, 413, "PROJECT_MODEL_REQUEST_TOO_LARGE", "请求太大");
    let body: Fields | undefined;
    try {
      body = fields(JSON.parse(text));
    } catch {
      body = undefined;
    }
    if (!body) return refuse(response, 400, "PROJECT_MODEL_REQUEST_INVALID", "请求不是 JSON");
    const admission = await options.admit(line, endpoint);
    if (!admission.allowed)
      return refuse(response, admission.httpStatus, admission.code, admission.message);
    let settled = false;
    const settle = async (outcome: ProjectModelOutcome) => {
      if (settled) return;
      settled = true;
      await admission.settle(outcome).catch(failed);
    };
    if (body["model"] !== admission.model) {
      await settle({ kind: "refused", httpStatus: 403 });
      return refuse(response, 403, "PROJECT_MODEL_NOT_ALLOWED", `这条线只能用 ${admission.model}`);
    }
    const asking = new AbortController();
    let answering: Readable | undefined;
    let stopped = false;
    const breakOff = (reason: Error) => {
      asking.abort(reason);
      answering?.destroy(reason);
    };
    const stop = () => {
      stopped = true;
      breakOff(new Error("PROJECT_MODEL_STOPPED"));
    };
    response.once("close", stop);
    admission.signal.addEventListener("abort", stop, { once: true });
    if (admission.signal.aborted) stop();
    const sent: Fields =
      endpoint === "chat/completions" && body["stream"] === true
        ? {
            ...body,
            stream_options: { ...fields(body["stream_options"]), include_usage: true },
          }
        : body;
    const exchange = options.exchange(line);
    const masked = exchange.wrapFetch(
      (input: string, init?: RequestInit): Promise<Response> => send(input, init),
    );
    const requestText = JSON.stringify(sent);
    const asked = {
      messages: Array.isArray(body["messages"]) ? body["messages"] : [],
      sentBytes: Buffer.byteLength(requestText),
    };
    const speaker = `${line.ownerId}:${line.project}:${line.line}`;
    const estimated = (answerBytes: number): ProjectModelOutcome => ({
      kind: "estimated",
      usage: estimates.usage(speaker, asked, answerBytes),
    });
    const address = `${admission.baseUrl.replace(/\/$/u, "")}/${endpoint}`;
    const silence = setTimeout(
      () => breakOff(new ProjectModelSilentError()),
      options.silentMs ?? MODEL_SILENT_MS,
    );
    silence.unref();
    response.once("close", () => clearTimeout(silence));
    let upstream: Response;
    try {
      upstream = await masked(address, {
        method: "POST",
        headers: upstreamHeaders(request.headers, endpoint, admission.secret),
        body: requestText,
        redirect: "error",
        signal: asking.signal,
      });
    } catch (error) {
      if (error instanceof ModelEgressRefusedError) {
        await settle({ kind: "refused", httpStatus: 422 });
        failed(error);
        return refuse(
          response,
          422,
          "PROJECT_MODEL_REQUEST_WITHHELD",
          "请求里有遮不掉的密码或密钥，没有发给模型",
        );
      }
      await settle(stopped ? estimated(0) : { kind: "unreached" });
      if (!stopped) failed(error);
      return refuse(response, 502, "PROJECT_MODEL_UNREACHABLE", "连不上模型服务，稍后重试");
    }
    const headers: Record<string, string> = {};
    for (const name of FORWARDED_RESPONSE_HEADERS) {
      const value = upstream.headers.get(name);
      if (value) headers[name] = value;
    }
    if (!upstream.ok || !upstream.body) {
      const detail = (await upstream.text().catch(() => "")).replaceAll(
        admission.secret,
        HIDDEN_KEY,
      );
      admission.answered(
        await readProviderResponse(
          address,
          new Response(detail || null, { status: upstream.status, headers: upstream.headers }),
        ),
      );
      await settle(upstream.ok ? estimated(0) : { kind: "refused", httpStatus: upstream.status });
      response.writeHead(upstream.ok ? 502 : upstream.status, headers);
      response.end(detail);
      return;
    }
    admission.answered(await readProviderResponse(address, upstream));
    response.writeHead(upstream.status, headers);
    const usage = new ProjectModelUsageReader(endpoint);
    const restorer =
      exchange.table.size === 0
        ? null
        : sent["stream"] === true
          ? new ProjectModelStreamRestorer(exchange)
          : "whole";
    const whole: Uint8Array[] = [];
    let answerBytes = 0;
    let complete = false;
    answering = Readable.fromWeb(upstream.body as NodeReadableStream<Uint8Array>);
    if (asking.signal.aborted) answering.destroy(asking.signal.reason as Error);
    try {
      for await (const chunk of answering as AsyncIterable<Uint8Array>) {
        if (usage.push(chunk).said) silence.refresh();
        answerBytes += chunk.length;
        if (restorer === "whole") {
          whole.push(chunk);
          continue;
        }
        const visible = restorer ? restorer.push(chunk) : chunk;
        if (visible.length > 0 && !response.write(visible))
          await new Promise<void>((resolve) => {
            const go = () => {
              response.off("drain", go);
              response.off("close", go);
              resolve();
            };
            response.once("drain", go);
            response.once("close", go);
          });
      }
      complete = !stopped;
    } catch (error) {
      if (!stopped) failed(error);
      response.destroy();
    }
    const used = usage.finish();
    if (used && complete) estimates.learn(speaker, asked, used, answerBytes);
    if (!used) await settle(estimated(answerBytes));
    else
      await settle({
        kind: "used",
        usage: complete
          ? used
          : {
              ...used,
              outputTokens: Math.max(
                used.outputTokens,
                estimates.outputTokens(speaker, answerBytes),
              ),
            },
        complete,
      });
    if (restorer === "whole")
      response.end(restoreModelAnswer(Buffer.concat(whole).toString("utf8"), exchange));
    else response.end(restorer?.finish());
  }

  return (request: IncomingMessage, response: ServerResponse): void => {
    relay(request, response).catch((error: unknown) => {
      failed(error);
      refuse(response, 500, "PROJECT_MODEL_RELAY_FAILED", "转发模型请求出错");
    });
  };
}

export async function serveProjectModelRelay(
  options: ProjectModelRelayOptions,
  socketPath: string,
): Promise<{ close(): Promise<void> }> {
  const server = createServer(createProjectModelRelay(options));
  const opening = `${socketPath}.${process.pid}`;
  await rm(opening, { force: true });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(opening, () => {
      server.off("error", reject);
      resolve();
    });
  });
  await chmod(opening, 0o600);
  await rename(opening, socketPath);
  return {
    close: () =>
      new Promise((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}
