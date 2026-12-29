import { EventEmitter, once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { Agent, createServer, request } from "node:http";
import net from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { BrowserPlace } from "../../packages/runtime-sandbox/computer-image/browser-place.mjs";
import { openWayOut } from "../../packages/runtime-sandbox/computer-image/browser-proxy.mjs";

const SHOP = "mame.example";
const opened = [];

afterEach(async () => {
  for (const close of opened.splice(0).reverse()) await close();
});

async function relayTo(answerWith) {
  const upstream = createServer({ keepAliveTimeout: 0 }, answerWith);
  await new Promise((resolve) => upstream.listen(0, "127.0.0.1", resolve));
  opened.push(
    () =>
      new Promise((resolve) => {
        upstream.close(resolve);
        upstream.closeAllConnections();
      }),
  );
  const relay = await openWayOut();
  relay.leadTo({
    server: `http://127.0.0.1:${upstream.address().port}`,
    username: "job",
    password: "secret",
  });
  opened.push(relay.close);
  return relay;
}

async function placeGoingOutThrough(relay) {
  const folder = await mkdtemp(path.join(tmpdir(), "browser-proxy-"));
  opened.push(() => rm(folder, { recursive: true, force: true }));
  return new BrowserPlace({
    directory: path.join(folder, "profile"),
    file: path.join(folder, "kept.json"),
    launch: async () => ({ context: new EventEmitter(), shapes: {}, ...relay }),
  });
}

function visitorOf(relay) {
  const agent = new Agent({ keepAlive: true, maxSockets: 1 });
  opened.push(async () => agent.destroy());
  const { port } = new URL(relay.server);
  const ask = (host, method = "GET") =>
    new Promise((resolve, reject) => {
      const asking = request(
        { agent, method, host: "127.0.0.1", port, path: `http://${host}/`, headers: { host } },
        (response) => {
          response.resume();
          response.on("error", reject);
          response.on("end", () => resolve(response.statusCode));
        },
      );
      asking.on("error", reject);
      asking.end();
    });
  return { ask };
}

async function shopThat(repliesTo) {
  const seen = [];
  const shop = net.createServer((socket) => {
    socket.on("error", () => socket.destroy());
    socket.on("data", (data) => {
      seen.push(String(data));
      repliesTo(socket, String(data));
    });
  });
  await new Promise((resolve) => shop.listen(0, "127.0.0.1", resolve));
  const way = createServer();
  way.on("connect", (_, client) => {
    const onward = net.connect(shop.address().port, "127.0.0.1", () => {
      client.write("HTTP/1.1 200 OK\r\n\r\n");
      onward.pipe(client);
      client.pipe(onward);
    });
    client.on("error", () => onward.destroy());
    client.on("close", () => onward.destroy());
    onward.on("close", () => client.destroy());
  });
  await new Promise((resolve) => way.listen(0, "127.0.0.1", resolve));
  const relay = await openWayOut();
  relay.leadTo({ server: `http://127.0.0.1:${way.address().port}` });
  const lines = [];
  opened.push(async () => {
    for (const line of lines) line.destroy();
    await relay.close();
    await Promise.all([shop, way].map((server) => new Promise((done) => server.close(done))));
  });
  const { port } = new URL(relay.server);
  const line = async (host) => {
    const socket = net.connect(port, "127.0.0.1");
    lines.push(socket);
    socket.on("error", () => socket.destroy());
    await once(socket, "connect");
    const closed = new Promise((resolve) => socket.once("close", resolve));
    return {
      closed,
      say: (text) => socket.write(text),
      hear: async () => String((await once(socket, "data"))[0]),
      open: () => socket.write(`CONNECT ${host}:443 HTTP/1.1\r\nHost: ${host}:443\r\n\r\n`),
    };
  };
  const openLine = async (host) => {
    const opening = await line(host);
    const heard = opening.hear();
    opening.open();
    return { ...opening, answer: await heard };
  };
  return { relay, seen, line, openLine };
}

const OPEN = /^HTTP\/1.1 200/u;
const REFUSED = /^HTTP\/1.1 502/u;
const echo = (socket, data) => socket.write(data);

describe("[ADR-0398] a payment has one line to the shop and no other", () => {
  it("closes every line the shop had, and leaves another site's line alone", async () => {
    const { relay, openLine } = await shopThat(echo);
    const old = await openLine(SHOP);
    const other = await openLine("other.example");
    await relay.oneLine(SHOP);
    await old.closed;
    const heard = other.hear();
    other.say("still here");
    expect(await heard).toBe("still here");
  });

  it("counts a line that was opened before but only now says it goes to the shop", async () => {
    const { relay, line } = await shopThat((socket) => socket.destroy());
    const first = await line(SHOP);
    const second = await line(SHOP);
    await relay.oneLine(SHOP);
    const opened = first.hear();
    first.open();
    expect(await opened).toMatch(OPEN);
    const refused = second.hear();
    second.open();
    first.say("order");
    expect(await refused).toMatch(REFUSED);
  });

  it("opens no line for the browser that is open in the computer once the shop hung up", async () => {
    const { relay, seen, openLine } = await shopThat((socket) => socket.destroy());
    const place = await placeGoingOutThrough(relay);
    await place.start({ locale: "ja-JP", timeZone: "Asia/Tokyo" });
    const held = await place.oneLine(SHOP);
    const paying = await openLine(SHOP);
    await held.taken;
    paying.say("order");
    await paying.closed;
    expect((await openLine(SHOP)).answer).toMatch(REFUSED);
    expect(seen).toEqual(["order"]);
    held.release();
    expect((await openLine(SHOP)).answer).toMatch(OPEN);
  });

  it("lets the others wait and go on once the shop has answered", async () => {
    const { relay, line, openLine } = await shopThat(echo);
    const held = await relay.oneLine(SHOP);
    await openLine(SHOP);
    const waiting = await line(SHOP);
    const heard = waiting.hear();
    waiting.open();
    held.release();
    expect(await heard).toMatch(OPEN);
  });

  it("gives a second payment to the same shop its turn after the first", async () => {
    const { relay } = await shopThat(echo);
    const turns = [];
    const first = await relay.oneLine(SHOP);
    const second = relay.oneLine(SHOP).then((held) => {
      turns.push("second");
      return held;
    });
    await relay.oneLine("other.example");
    turns.push("first is over");
    first.release();
    await second;
    expect(turns).toEqual(["first is over", "second"]);
  });

  it("does not pass an order on again in the open, but still shows the shop's pages", async () => {
    const orders = [];
    const relay = await relayTo((incoming, answer) => {
      if (incoming.method !== "POST") {
        answer.end("page");
        return;
      }
      orders.push(incoming.url);
      incoming.socket.destroy();
    });
    const { ask } = visitorOf(relay);
    await relay.oneLine(SHOP);
    await expect(ask(SHOP, "POST")).rejects.toMatchObject({ code: "ECONNRESET" });
    await expect(ask(SHOP, "POST")).rejects.toMatchObject({ code: "ECONNRESET" });
    expect(await ask(SHOP)).toBe(200);
    expect(orders).toHaveLength(1);
  });
});
