import { createServer, request as send } from "node:http";
import { connect } from "node:net";

const LOOPBACK = "127.0.0.1";
const HTTP_PORT = 80;
const REPEATABLE = new Set(["GET", "HEAD", "OPTIONS"]);
const TIMED_OUT = 408;
const UNREACHED = "HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n";

function hostOf(url) {
  try {
    return new URL(url).host;
  } catch {
    return null;
  }
}

function wayTo({ server, username, password = "" }) {
  const { hostname, port } = new URL(server);
  return {
    upstream: { host: hostname, port: Number(port) || HTTP_PORT },
    authorization: username
      ? `Basic ${Buffer.from(`${username}:${password}`).toString("base64")}`
      : null,
  };
}

class OneLine {
  #line = null;
  #broken = false;
  #waiting = new Set();
  #take;
  #leave;

  constructor() {
    this.taken = new Promise((resolve) => {
      this.#take = resolve;
    });
    this.left = new Promise((resolve) => {
      this.#leave = resolve;
    });
  }

  get line() {
    return this.#line;
  }

  get broken() {
    return this.#broken;
  }

  use(socket) {
    this.#take();
    this.#line = socket;
    socket.once("close", () => this.break());
  }

  sent() {
    this.#take();
  }

  wait(resume) {
    this.#waiting.add(resume);
    return () => this.#waiting.delete(resume);
  }

  break() {
    if (this.#broken) return;
    this.#broken = true;
    this.#take();
    this.#resume();
  }

  leave() {
    this.#take();
    this.#leave();
    this.#resume();
  }

  #resume() {
    const waiting = [...this.#waiting];
    this.#waiting.clear();
    for (const resume of waiting) resume();
  }
}

const NO_LINE = { taken: Promise.resolve(), cut: () => undefined, release: () => undefined };

export const noLine = () => NO_LINE;

export async function openWayOut() {
  let way = null;
  const sockets = new Set();
  const reaches = new Map();
  const kept = new Map();
  const spoken = new Map();
  const sealed = new Set();
  let keptSince = 0;
  let words = 0;

  const cut = (host) =>
    [...sockets]
      .filter((socket) => reaches.get(socket) === host)
      .map(
        (socket) =>
          new Promise((resolve) => {
            socket.once("close", resolve);
            socket.destroy();
          }),
      );

  function lost(host) {
    kept.get(host)?.break();
    if (kept.size > 0) sealed.add(host);
  }

  function hungUp(client) {
    const host = reaches.get(client);
    if (kept.size === 0 || sealed.has(host) || !(spoken.get(client) > keptSince)) return;
    lost(host);
    for (const other of sockets)
      if (other !== client && reaches.get(other) === host) other.destroy();
  }

  const relay = createServer({ requestTimeout: 0 }, (incoming, answer) => {
    const { socket } = incoming;
    const host = hostOf(incoming.url);
    reaches.set(socket, host);
    const once = !REPEATABLE.has(incoming.method);
    const one = once ? kept.get(host) : null;
    if (one?.broken || (once && sealed.has(host))) {
      socket.destroy();
      return;
    }
    if (!way) {
      answer.writeHead(502, { Connection: "close" });
      answer.end();
      return;
    }
    one?.sent();
    const onward = send({
      ...way.upstream,
      agent: false,
      method: incoming.method,
      path: incoming.url,
      headers: [
        ...incoming.rawHeaders,
        ...(way.authorization ? ["Proxy-Authorization", way.authorization] : []),
      ],
    });
    onward.on("response", (response) => {
      if (once && response.statusCode === TIMED_OUT) lost(host);
      answer.writeHead(response.statusCode, response.statusMessage, response.rawHeaders);
      response.on("error", () => answer.destroy());
      response.pipe(answer);
    });
    onward.on("error", () => {
      if (once && !answer.headersSent) lost(host);
      answer.destroy();
    });
    incoming.on("error", () => onward.destroy());
    answer.on("close", () => onward.destroy());
    incoming.pipe(onward);
  });

  relay.on("connection", (socket) => {
    sockets.add(socket);
    socket.on("close", () => {
      sockets.delete(socket);
      reaches.delete(socket);
      spoken.delete(socket);
    });
  });

  function tunnel(incoming, client, head) {
    if (client.destroyed) return;
    const one = kept.get(hostOf(`https://${incoming.url}`));
    if (!way || one?.broken || sealed.has(reaches.get(client))) {
      client.end(UNREACHED);
      return;
    }
    if (one?.line) {
      const forget = one.wait(() => {
        client.off("close", forget);
        tunnel(incoming, client, head);
      });
      client.once("close", forget);
      return;
    }
    one?.use(client);
    const { upstream, authorization } = way;
    let reached = false;
    const onward = connect({ ...upstream, allowHalfOpen: true, noDelay: true }, () => {
      reached = true;
      onward.write(
        `CONNECT ${incoming.url} HTTP/1.1\r\nHost: ${incoming.url}\r\n${authorization ? `Proxy-Authorization: ${authorization}\r\n` : ""}\r\n`,
      );
      onward.write(head);
      onward.once("end", () => hungUp(client));
      client.on("data", () => {
        words += 1;
        spoken.set(client, words);
      });
      onward.pipe(client);
      client.pipe(onward);
    });
    onward.on("error", () => {
      if (reached) hungUp(client);
      if (reached) client.destroy();
      else client.end(UNREACHED);
    });
    onward.on("close", () => {
      if (reached) client.destroy();
    });
    client.on("error", () => onward.destroy());
    client.on("close", () => onward.destroy());
  }

  relay.on("connect", (incoming, client, head) => {
    reaches.set(client, hostOf(`https://${incoming.url}`));
    client.on("error", () => client.destroy());
    tunnel(incoming, client, head);
  });

  await new Promise((resolve, reject) => {
    relay.once("error", reject);
    relay.listen(0, LOOPBACK, resolve);
  });
  return {
    server: `http://${LOOPBACK}:${relay.address().port}`,
    oneLine: async (host) => {
      while (kept.has(host)) await kept.get(host).left;
      const one = new OneLine();
      if (kept.size === 0) keptSince = words;
      kept.set(host, one);
      await Promise.all(cut(host));
      return {
        taken: one.taken,
        cut: () => {
          one.break();
          cut(host);
        },
        release: () => {
          if (kept.get(host) === one) kept.delete(host);
          if (kept.size === 0) sealed.clear();
          one.leave();
        },
      };
    },
    leadTo: (proxy) => {
      way = wayTo(proxy);
    },
    close: async () => {
      const closed = new Promise((resolve) => relay.close(resolve));
      for (const socket of sockets) socket.destroy();
      await closed;
    },
  };
}
