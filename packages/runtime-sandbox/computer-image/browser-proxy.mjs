import { createServer, request as send } from "node:http";
import { connect } from "node:net";

const LOOPBACK = "127.0.0.1";
const HTTP_PORT = 80;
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

export async function openWayOut() {
  let way = null;
  const sockets = new Set();
  const reaches = new Map();
  const answering = new Set();

  const relay = createServer({ requestTimeout: 0 }, (incoming, answer) => {
    const { socket } = incoming;
    reaches.set(socket, hostOf(incoming.url));
    answering.add(socket);
    answer.on("close", () => answering.delete(socket));
    if (!way) {
      answer.writeHead(502, { Connection: "close" });
      answer.end();
      return;
    }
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
      answer.writeHead(response.statusCode, response.statusMessage, response.rawHeaders);
      response.on("error", () => answer.destroy());
      response.pipe(answer);
    });
    onward.on("error", () => answer.destroy());
    incoming.on("error", () => onward.destroy());
    answer.on("close", () => onward.destroy());
    incoming.pipe(onward);
  });

  relay.on("connection", (socket) => {
    sockets.add(socket);
    socket.on("close", () => {
      sockets.delete(socket);
      reaches.delete(socket);
      answering.delete(socket);
    });
  });

  relay.on("connect", (incoming, client, head) => {
    reaches.set(client, hostOf(`https://${incoming.url}`));
    client.on("error", () => client.destroy());
    if (!way) {
      client.end(UNREACHED);
      return;
    }
    const { upstream, authorization } = way;
    let reached = false;
    const onward = connect({ ...upstream, allowHalfOpen: true, noDelay: true }, () => {
      reached = true;
      onward.write(
        `CONNECT ${incoming.url} HTTP/1.1\r\nHost: ${incoming.url}\r\n${authorization ? `Proxy-Authorization: ${authorization}\r\n` : ""}\r\n`,
      );
      onward.write(head);
      onward.pipe(client);
      client.pipe(onward);
    });
    onward.on("error", () => {
      if (reached) client.destroy();
      else client.end(UNREACHED);
    });
    onward.on("close", () => {
      if (reached) client.destroy();
    });
    client.on("error", () => onward.destroy());
    client.on("close", () => onward.destroy());
  });

  await new Promise((resolve, reject) => {
    relay.once("error", reject);
    relay.listen(0, LOOPBACK, resolve);
  });
  return {
    server: `http://${LOOPBACK}:${relay.address().port}`,
    renew: async (host) => {
      const idle = [...sockets].filter(
        (socket) => !answering.has(socket) && (reaches.get(socket) ?? host) === host,
      );
      await Promise.all(
        idle.map(
          (socket) =>
            new Promise((resolve) => {
              socket.once("close", resolve);
              socket.destroy();
            }),
        ),
      );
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
