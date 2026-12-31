import { timingSafeEqual } from "node:crypto";
import { lookup as resolveName } from "node:dns";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import { createServer } from "node:http";
import { isIP, type LookupFunction, type Socket } from "node:net";
import type { Duplex } from "node:stream";
import { brotliDecompressSync, constants, gunzipSync, inflateSync } from "node:zlib";
import { createHttpProxyServer } from "@anthropic-ai/sandbox-runtime/dist/sandbox/http-proxy.js";
import type { MitmCA } from "@anthropic-ai/sandbox-runtime/dist/sandbox/mitm-ca.js";
import type {
  FilterRequestCallback,
  RequestDecision,
} from "@anthropic-ai/sandbox-runtime/dist/sandbox/request-filter.js";
import { ResolvedAddressDeniedError } from "@anthropic-ai/sandbox-runtime/dist/sandbox/resolved-address-guard.js";
import { isPublicEgressAddress } from "../public-egress-address.ts";
import type { EgressReview, EgressSubmission } from "./egress-review.ts";
import type { EgressRecorder } from "./egress-traffic.ts";
import { GITHUB_REVIEWED_BYTES, type GithubAccessOf, githubDecision } from "./github-egress.ts";
import type { ProjectLine } from "./project-line.ts";

const PROXY_USER = "srt";
const REQUEST_HEAD_BYTES = 64 * 1024;
const REVIEWED_BODY_BYTES = 16 * 1024;
const OPENED = Object.freeze({
  finishFlush: constants.Z_SYNC_FLUSH,
  maxOutputLength: 32 * 1024 * 1024,
});
const LOOKING_ONLY = new Set(["GET", "HEAD", "OPTIONS"]);
const LEADS_INSIDE =
  "这个网站的名字在这台机器上指到了内网地址，按规定不连，没有送出去。不是对方网站坏了，等或者重试都没有用；做完能做的，在结果里写明连不上哪个网站。";
const PROXY_CHALLENGE = 'Basic realm="himawari-egress"';

const REFUSAL = Object.freeze({
  LEAVES_SOMETHING_BEHIND:
    "这一步会在对方网站留下东西（发布、注册、下单、付款、删除之类），没有送出去。先别换办法重试；做完能做的，在结果里写明要在哪个网站做什么，由主对话问用户。",
  NOT_JUDGED: "没能判断这一步会不会在对方网站留下东西，没有送出去。可以过一会儿再试一次。",
  BODY_NOT_SHOWN: "查看类的请求不能带内容，没有送出去。",
});

export interface EgressRelay {
  readonly host: string;
  handle(request: IncomingMessage, response: ServerResponse): void;
}

export interface ReviewedEgressOptions {
  readonly host: string;
  readonly port: number;
  readonly token: string;
  readonly line: ProjectLine;
  readonly authority: MitmCA;
  readonly allows: (target: string) => boolean;
  readonly review: EgressReview;
  readonly traffic: EgressRecorder;
  readonly github?: GithubAccessOf;
  readonly relay: EgressRelay | null;
  readonly lookup?: LookupFunction;
  readonly upstreamAuthorities?: string;
}

export interface ReviewedEgress {
  readonly proxyUrl: string;
  close(): Promise<void>;
}

export const publicAddressesOnly: LookupFunction = (hostname, options, callback) => {
  resolveName(hostname, { ...options, all: true }, (error, addresses) => {
    if (error) {
      callback(error, "", 0);
      return;
    }
    const first = addresses[0];
    if (!first || addresses.some(({ address }) => !isPublicEgressAddress(address))) {
      const found = addresses.map(({ address }) => address);
      callback(new ResolvedAddressDeniedError(hostname, LEADS_INSIDE, found), "", 0);
      return;
    }
    if (options.all) callback(null, addresses);
    else callback(null, first.address, first.family);
  });
};

async function firstBytes(
  body: ReadableStream<Uint8Array> | null,
  limit: number,
): Promise<{ readonly bytes: Buffer; readonly truncated: boolean }> {
  if (!body) return { bytes: Buffer.alloc(0), truncated: false };
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return { bytes: Buffer.concat(chunks), truncated: false };
    chunks.push(value);
    size += value.byteLength;
    if (size <= limit) continue;
    void reader.cancel().catch(() => undefined);
    return { bytes: Buffer.concat(chunks).subarray(0, limit), truncated: true };
  }
}

function readable(bytes: Buffer, truncated: boolean): string | undefined {
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes, { stream: truncated });
    return text.includes("\0") ? undefined : text;
  } catch {
    return undefined;
  }
}

const DECODERS: Readonly<Record<string, (bytes: Buffer) => Buffer>> = Object.freeze({
  gzip: (bytes) => gunzipSync(bytes, OPENED),
  "x-gzip": (bytes) => gunzipSync(bytes, OPENED),
  deflate: (bytes) => inflateSync(bytes, OPENED),
  br: (bytes) =>
    brotliDecompressSync(bytes, {
      ...OPENED,
      finishFlush: constants.BROTLI_OPERATION_FLUSH,
    }),
});

function uncompressed(bytes: Buffer, encoding: string | null): Buffer {
  const open = DECODERS[encoding?.trim().toLowerCase() ?? ""];
  if (!open || bytes.length === 0) return bytes;
  try {
    return open(bytes);
  } catch {
    return bytes;
  }
}

export async function submissionOf(
  line: ProjectLine,
  request: Request,
  url: string,
): Promise<EgressSubmission> {
  const start = await firstBytes(request.body, REVIEWED_BODY_BYTES);
  const opened = uncompressed(start.bytes, request.headers.get("content-encoding"));
  const bytes = opened.subarray(0, REVIEWED_BODY_BYTES);
  const truncated = start.truncated || opened.length > bytes.length;
  const text = readable(bytes, truncated);
  return {
    line,
    method: request.method,
    url,
    contentType: request.headers.get("content-type"),
    body: text ?? bytes.toString("latin1").replace(/[^\x20-\x7e]+/gu, " "),
    bodyIsText: text !== undefined,
    bodyTruncated: truncated,
  };
}

async function openingOf(request: Request) {
  const start = await firstBytes(request.body, GITHUB_REVIEWED_BYTES);
  const opened = uncompressed(start.bytes, request.headers.get("content-encoding"));
  return { bytes: opened, complete: !start.truncated };
}

const siteName = (host: string, port: number) =>
  `${host.toLowerCase().replace(/\.$/u, "")}${port === 443 || port === 80 ? "" : `:${port}`}`;

function reviewed({
  line,
  review,
  traffic,
  github,
}: Pick<ReviewedEgressOptions, "line" | "review" | "traffic" | "github">): FilterRequestCallback {
  return async (request, info) => {
    if (!info?.target || !info.scheme || info.requestTarget === undefined)
      return { action: "deny", status: 403, mark: "NOT_JUDGED", reason: REFUSAL.NOT_JUDGED };
    const { host, port } = info.target;
    const site = siteName(host, port);
    const looking = LOOKING_ONLY.has(request.method);
    const allow = (submitted: boolean): RequestDecision => {
      traffic.visited({ host: site, submitted });
      return { action: "allow" };
    };
    const blocked = (reason: keyof typeof REFUSAL) =>
      traffic.blocked({
        host: site,
        method: request.method,
        path: info.requestTarget?.split("?", 1)[0] ?? null,
        reason,
      });
    const refuse = (reason: keyof typeof REFUSAL): RequestDecision => {
      blocked(reason);
      return { action: "deny", status: 403, mark: reason, reason: REFUSAL[reason] };
    };
    if (looking && (await info.unshownBody?.())) return refuse("BODY_NOT_SHOWN");
    if (github && info.scheme === "https") {
      const decision = await githubDecision(
        line,
        github,
        {
          method: request.method,
          host,
          path: info.requestTarget,
          authorization: request.headers.get("authorization"),
          opening: () => openingOf(request),
        },
        request.signal,
      );
      if (decision?.action === "allow") traffic.visited({ host: site, submitted: !looking });
      else if (decision?.mark === "NOT_REACHED") blocked("NOT_JUDGED");
      if (decision) return decision;
    }
    if (looking) return allow(false);
    const standard = port === (info.scheme === "https" ? 443 : 80);
    const url = `${info.scheme}://${host}${standard ? "" : `:${port}`}${info.requestTarget}`;
    const verdict = await review(await submissionOf(line, request, url), request.signal);
    return verdict.action === "allow" ? allow(true) : refuse(verdict.reason);
  };
}

type RequestListener = (request: IncomingMessage, response: ServerResponse) => void;
type ConnectListener = (request: IncomingMessage, socket: Duplex, head: Buffer) => void;

function carriesToken(token: string): (request: IncomingMessage) => boolean {
  const expected = Buffer.from(`Basic ${Buffer.from(`${PROXY_USER}:${token}`).toString("base64")}`);
  return (request) => {
    const actual = Buffer.from(request.headers["proxy-authorization"] ?? "");
    return actual.length === expected.length && timingSafeEqual(actual, expected);
  };
}

function connectInFront(
  server: Server,
  handle: (request: IncomingMessage, socket: Duplex, head: Buffer) => boolean,
) {
  const others = server.listeners("connect") as ConnectListener[];
  server.removeAllListeners("connect");
  server.on("connect", (request, socket, head) => {
    if (handle(request, socket, head)) return;
    for (const other of others) other.call(server, request, socket, head);
  });
}

function askForToken(server: Server, authenticated: (request: IncomingMessage) => boolean) {
  connectInFront(server, (request, socket) => {
    if (authenticated(request)) return false;
    socket.on("error", () => socket.destroy());
    socket.end(
      `HTTP/1.1 407 Proxy Authentication Required\r\nProxy-Authenticate: ${PROXY_CHALLENGE}\r\nConnection: close\r\n\r\n`,
    );
    return true;
  });
}

function relayInFront(
  server: Server,
  relay: EgressRelay,
  authenticated: (request: IncomingMessage) => boolean,
  sockets: Set<Duplex>,
) {
  const inner = createServer({ requestTimeout: 0 }, (request, response) =>
    relay.handle(request, response),
  );
  inner.on("clientError", (_error, socket) => socket.destroy());
  inner.on("upgrade", (_request, socket) => socket.destroy());
  const others = server.listeners("request") as RequestListener[];
  server.removeAllListeners("request");
  server.on("request", (request, response) => {
    const url = URL.parse(request.url ?? "");
    if (url?.protocol !== "http:" || url.hostname !== relay.host || (url.port || "80") !== "80") {
      for (const handle of others) handle.call(server, request, response);
      return;
    }
    if (!authenticated(request)) {
      response.writeHead(407, { "Proxy-Authenticate": PROXY_CHALLENGE });
      response.end();
      return;
    }
    request.url = `${url.pathname}${url.search}`;
    relay.handle(request, response);
  });
  connectInFront(server, (request, socket, head) => {
    if (request.url !== `${relay.host}:80`) return false;
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
    socket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
    if (head.length > 0) socket.unshift(head);
    inner.emit("connection", socket);
    return true;
  });
}

export async function openReviewedEgress(options: ReviewedEgressOptions): Promise<ReviewedEgress> {
  if (!/^[a-f0-9]{64}$/u.test(options.token)) throw new Error("EGRESS_TOKEN_INVALID");
  const server = createHttpProxyServer({
    filter: (port, host) => {
      if (!options.allows(`${host.toLowerCase().replace(/\.$/u, "")}:${port}`)) {
        options.traffic.blocked({
          host: siteName(host, port),
          method: null,
          path: null,
          reason: "SITE_NOT_ALLOWED",
        });
        return false;
      }
      return isIP(host) === 0 || isPublicEgressAddress(host);
    },
    mitmCA: options.authority,
    refuseOpaqueTunnels: true,
    requireHostMatch: true,
    requireAsciiHost: true,
    foldHopByHop: true,
    requestTargetAsSpelled: true,
    maxHeaderSize: REQUEST_HEAD_BYTES,
    denyHeader: "X-Himawari-Egress-Error",
    proxyAuthToken: options.token,
    filterRequest: reviewed(options),
    lookupFor: () => options.lookup ?? publicAddressesOnly,
    ...(options.upstreamAuthorities ? { tlsTerminateUpstreamCA: options.upstreamAuthorities } : {}),
  });
  const sockets = new Set<Duplex>();
  const authenticated = carriesToken(options.token);
  if (options.relay) relayInFront(server, options.relay, authenticated, sockets);
  askForToken(server, authenticated);
  server.on("connection", (socket: Socket) => {
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(options.port, options.host, () => {
      server.removeListener("error", reject);
      resolve();
    });
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("EGRESS_BIND_FAILED");
  let closing: Promise<void> | undefined;
  return Object.freeze({
    proxyUrl: `http://${PROXY_USER}:${options.token}@${options.host}:${address.port}`,
    close: () => {
      closing ??= new Promise<void>((resolve) => {
        server.close(() => resolve());
        for (const socket of sockets) socket.destroy();
      });
      return closing;
    },
  });
}
