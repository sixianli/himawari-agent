import { createServer, request } from "node:http";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openWayOut } from "../../packages/runtime-sandbox/computer-image/browser-proxy.mjs";

const SITE = "http://shop.example.com/cart";
const SECURE_SITE = "shop.example.com:443";

const basic = (pair) => `Basic ${Buffer.from(pair).toString("base64")}`;

let way;
let opened;

const listening = (server) =>
  new Promise((resolve) => {
    opened.push(server);
    server.listen(0, "127.0.0.1", () => resolve(`http://127.0.0.1:${server.address().port}`));
  });

async function outlet(name) {
  const passed = [];
  const server = createServer((incoming, answer) => {
    passed.push({ to: incoming.url, as: incoming.headers["proxy-authorization"] });
    answer.end(name);
  });
  server.on("connect", (incoming, socket) => {
    passed.push({ to: incoming.url, as: incoming.headers["proxy-authorization"] });
    socket.end("HTTP/1.1 200 Connection Established\r\n\r\n");
  });
  return { server: await listening(server), passed };
}

function through(options) {
  const { hostname, port } = new URL(way.server);
  return new Promise((resolve, reject) => {
    const asked = request({ hostname, port, agent: false, ...options });
    asked.on("error", reject);
    asked.on("connect", (response, socket) => {
      socket.destroy();
      resolve({ status: response.statusCode });
    });
    asked.on("response", async (response) => {
      let body = "";
      for await (const part of response) body += part;
      resolve({ status: response.statusCode, body });
    });
    asked.end();
  });
}

const read = () => through({ path: SITE });
const readSecure = () => through({ method: "CONNECT", path: SECURE_SITE });

beforeEach(async () => {
  opened = [];
  way = await openWayOut();
});

afterEach(async () => {
  await way.close();
  for (const server of opened) await new Promise((resolve) => server.close(resolve));
});

describe("[ADR-0392] the way out of a browser that stays open", () => {
  it("lets nothing out before it is told which outlet to use", async () => {
    expect(await read()).toEqual({ status: 502, body: "" });
    expect((await readSecure()).status).toBe(502);
  });

  it("moves to another outlet, with that outlet's password, without the browser starting again", async () => {
    const first = await outlet("first");
    const second = await outlet("second");
    way.leadTo({ server: first.server, username: "one", password: "1" });
    expect(await read()).toEqual({ status: 200, body: "first" });
    way.leadTo({ server: second.server, username: "two", password: "2" });
    expect(await read()).toEqual({ status: 200, body: "second" });
    expect((await readSecure()).status).toBe(200);
    expect(first.passed).toEqual([{ to: SITE, as: basic("one:1") }]);
    expect(second.passed).toEqual([
      { to: SITE, as: basic("two:2") },
      { to: SECURE_SITE, as: basic("two:2") },
    ]);
  });

  it("sends no password to an outlet that has none", async () => {
    const open = await outlet("open");
    way.leadTo({ server: open.server });
    expect((await read()).body).toBe("open");
    expect((await readSecure()).status).toBe(200);
    expect(open.passed.map(({ as }) => as)).toEqual([undefined, undefined]);
  });
});
