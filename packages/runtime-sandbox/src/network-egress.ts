import { randomBytes, timingSafeEqual } from "node:crypto";
import { lookup } from "node:dns/promises";
import {
  createServer,
  request as httpRequest,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import { connect, type Socket } from "node:net";
import { isPublicEgressAddress } from "./public-egress-address.ts";

const PROXY_CHALLENGE = 'Basic realm="himawari-egress"';
export const NETWORK_EGRESS_CLIENT_LIMIT = 1024;

const hopHeaders = new Set([
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "proxy-connection",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
]);
function endToEnd(headers: IncomingMessage["headers"]) {
  const excluded = new Set([
    ...hopHeaders,
    ...(headers.connection ?? "")
      .toLowerCase()
      .split(",")
      .map((entry) => entry.trim()),
  ]);
  return Object.fromEntries(Object.entries(headers).filter(([name]) => !excluded.has(name)));
}

export interface EgressRelay {
  readonly host: string;
  handle(request: IncomingMessage, response: ServerResponse): void;
}

export async function openNetworkEgress(
  allowedDomains: readonly string[] | ((target: string) => boolean),
  assertCurrent: () => Promise<void>,
  listen: { readonly host: string; readonly port: number; readonly token: string } = {
    host: "127.0.0.1",
    port: 0,
    token: randomBytes(32).toString("hex"),
  },
  relay: EgressRelay | null = null,
) {
  if (typeof assertCurrent !== "function") throw new Error("EGRESS_AUTHORITY_REQUIRED");
  if (!/^[a-f0-9]{64}$/.test(listen.token)) throw new Error("EGRESS_TOKEN_INVALID");
  const listed = typeof allowedDomains === "function" ? null : new Set(allowedDomains);
  const allows = (target: string) =>
    listed ? listed.has(target) : (allowedDomains as (target: string) => boolean)(target);
  const token = listen.token;
  const expectedAuth = Buffer.from(`Basic ${Buffer.from(`job:${token}`).toString("base64")}`);
  const sockets = new Set<Socket>();
  const quietestFirst = new Set<Socket>();
  let stopped = false;
  let deniedTargets = 0;
  let deniedAddresses = 0;
  let connected = 0;
  function authenticated(req: IncomingMessage): boolean {
    const actual = Buffer.from(req.headers["proxy-authorization"] ?? "");
    return actual.length === expectedAuth.length && timingSafeEqual(actual, expectedAuth);
  }
  function track(socket: Socket) {
    sockets.add(socket);
    socket.on("error", () => {});
    socket.once("close", () => sockets.delete(socket));
    if (stopped) socket.destroy();
    return socket;
  }
  function admit(client: Socket) {
    const [quietest] = quietestFirst;
    if (quietest && quietestFirst.size >= NETWORK_EGRESS_CLIENT_LIMIT) {
      quietestFirst.delete(quietest);
      quietest.destroy();
    }
    quietestFirst.add(track(client));
    client.once("close", () => quietestFirst.delete(client));
  }
  function active(client: Socket) {
    if (quietestFirst.delete(client)) quietestFirst.add(client);
  }
  async function resolve(host: string, port: number, client: Socket) {
    if (stopped || client.destroyed) throw new Error("stopped");
    if (!allows(`${host}:${port}`)) {
      deniedTargets++;
      throw new Error("denied");
    }
    await assertCurrent();
    if (stopped || client.destroyed) throw new Error("stopped");
    const addresses = await lookup(host, { all: true, verbatim: true });
    if (stopped || client.destroyed) throw new Error("stopped");
    const selected = addresses[0];
    if (!selected || addresses.some((entry) => !isPublicEgressAddress(entry.address))) {
      deniedAddresses++;
      throw new Error("denied");
    }
    await assertCurrent();
    if (stopped || client.destroyed) throw new Error("stopped");
    return selected;
  }
  const relayServer = relay
    ? createServer({ maxHeaderSize: 16384, requestTimeout: 0 }, (req, res) =>
        relay.handle(req, res),
      )
    : null;
  relayServer?.on("clientError", (_error, socket) => socket.destroy());
  relayServer?.on("upgrade", (_req, socket) => socket.destroy());
  const relays = (host: string, port: number) => relay?.host === host && port === 80;
  const server = createServer(
    { maxHeaderSize: 16384, requestTimeout: 10000, headersTimeout: 10000 },
    (req, res) => {
      active(req.socket);
      if (!authenticated(req)) {
        res.writeHead(407, { "Proxy-Authenticate": PROXY_CHALLENGE });
        res.end();
        return;
      }
      const direct = URL.parse(req.url ?? "");
      if (
        relay &&
        direct?.protocol === "http:" &&
        relays(direct.hostname, Number(direct.port || 80))
      ) {
        req.url = `${direct.pathname}${direct.search}`;
        relay.handle(req, res);
        return;
      }
      const timer = setTimeout(() => req.socket.destroy(), 10000);
      res.once("close", () => clearTimeout(timer));
      void (async () => {
        const url = new URL(req.url ?? "");
        if (url.protocol !== "http:" || url.username || url.password || url.hash)
          throw new Error("denied");
        const host = url.hostname;
        const port = Number(url.port || 80);
        const address = await resolve(host, port, req.socket);
        const upstream = httpRequest(
          {
            host: address.address,
            family: address.family,
            port,
            method: req.method,
            path: `${url.pathname}${url.search}`,
            agent: false,
            headers: { ...endToEnd(req.headers), host: url.host },
          },
          (response) => {
            clearTimeout(timer);
            res.writeHead(response.statusCode ?? 502, endToEnd(response.headers));
            response.on("error", () => res.destroy());
            response.pipe(res);
          },
        );
        upstream.on("socket", (socket) => {
          track(socket);
          socket.once("connect", () => connected++);
        });
        upstream.on("error", () => {
          if (!res.headersSent) res.writeHead(502);
          res.end();
        });
        req.once("aborted", () => upstream.destroy());
        res.once("close", () => upstream.destroy());
        req.pipe(upstream);
      })().catch(() => {
        if (!res.headersSent) res.writeHead(403, { "X-Himawari-Egress-Error": "target-denied" });
        res.end();
      });
    },
  );
  server.on("connection", admit);
  server.on("connect", (req, clientStream, head) => {
    const client = clientStream as Socket;
    if (!authenticated(req)) {
      client.end(
        `HTTP/1.1 407 Proxy Authentication Required\r\nProxy-Authenticate: ${PROXY_CHALLENGE}\r\nConnection: close\r\n\r\n`,
      );
      return;
    }
    const timer = setTimeout(() => client.destroy(), 10000);
    client.once("close", () => clearTimeout(timer));
    void (async () => {
      const match = /^([a-z0-9.-]+):([1-9][0-9]{0,4})$/.exec(req.url ?? "");
      if (!match || Number(match[2]) > 65535) throw new Error("denied");
      const host = match[1];
      if (!host) throw new Error("denied");
      const port = Number(match[2]);
      if (relayServer && relays(host, port)) {
        clearTimeout(timer);
        client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
        if (head.length) client.unshift(head);
        relayServer.emit("connection", client);
        return;
      }
      const address = await resolve(host, port, client);
      const upstream = track(
        connect({ host: address.address, port, family: address.family, allowHalfOpen: true }),
      );
      client.once("close", () => upstream.destroy());
      upstream.once("error", () => client.destroy());
      upstream.once("close", () => client.destroy());
      upstream.once("connect", () => {
        connected++;
        clearTimeout(timer);
        if (stopped || client.destroyed) {
          upstream.destroy();
          return;
        }
        client.allowHalfOpen = true;
        client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
        if (head.length) upstream.write(head);
        client.pipe(upstream);
        upstream.pipe(client);
        client.on("data", () => active(client));
        upstream.on("data", () => active(client));
      });
    })().catch(() =>
      client.end(
        "HTTP/1.1 403 Forbidden\r\nX-Himawari-Egress-Error: target-denied\r\nConnection: close\r\n\r\n",
      ),
    );
  });
  server.on("upgrade", (_req, socket) => socket.destroy());
  server.on("clientError", (_error, socket) => socket.destroy());
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(listen.port, listen.host, () => {
      server.removeListener("error", reject);
      resolve();
    });
  });
  server.on("error", () => {
    void close();
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("EGRESS_BIND_FAILED");
  let checking = false;
  const authorityTimer = setInterval(() => {
    if (stopped || checking || sockets.size === 0) return;
    checking = true;
    void assertCurrent()
      .catch(() => close())
      .finally(() => {
        checking = false;
      });
  }, 250);
  let closing: Promise<void> | undefined;
  function close(): Promise<void> {
    if (closing) return closing;
    stopped = true;
    clearInterval(authorityTimer);
    const draining = [...sockets].map(
      (socket) =>
        new Promise<void>((resolve) => {
          socket.once("close", () => resolve());
          socket.destroy();
        }),
    );
    closing = Promise.all([
      new Promise<void>((resolve) => server.close(() => resolve())),
      ...draining,
    ]).then(() => {});
    return closing;
  }
  const url = `http://job:${token}@${listen.host}:${address.port}`;
  return Object.freeze({
    parentProxy: Object.freeze({ http: url, https: url, noProxy: "" }),
    close,
    observation: () => ({
      deniedTargets,
      deniedAddresses,
      connected,
      closed: stopped && sockets.size === 0,
    }),
  });
}
