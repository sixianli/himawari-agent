import { Agent, createServer, request } from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import { openProxyWithoutPassword } from "../../packages/runtime-sandbox/computer-image/browser-proxy.mjs";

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
  const relay = await openProxyWithoutPassword({
    server: `http://127.0.0.1:${upstream.address().port}`,
    username: "job",
    password: "secret",
  });
  opened.push(relay.close);
  return relay;
}

function oneLine(relay) {
  const agent = new Agent({ keepAlive: true, maxSockets: 1 });
  opened.push(async () => agent.destroy());
  const { port } = new URL(relay.server);
  let line;
  const ask = (host) =>
    new Promise((resolve, reject) => {
      const asking = request(
        { agent, host: "127.0.0.1", port, path: `http://${host}/`, headers: { host } },
        (response) => {
          response.resume();
          response.on("error", reject);
        },
      );
      asking.on("error", reject);
      asking.on("socket", (socket) => {
        line = socket;
      });
      asking.on("close", () => resolve(asking.reusedSocket));
      asking.end();
    });
  const hangUp = () => new Promise((resolve) => line.once("close", resolve));
  return { ask, hangUp };
}

describe("[ADR-0398] a payment never goes out on a line that was used before", () => {
  it("closes the shop's idle lines, so the next request opens a new one", async () => {
    const relay = await relayTo((_, answer) => answer.end("ok"));
    const { ask, hangUp } = oneLine(relay);
    await ask(SHOP);
    expect(await ask(SHOP)).toBe(true);
    const heard = hangUp();
    await relay.renew(SHOP);
    await heard;
    expect(await ask(SHOP)).toBe(false);
  });

  it("leaves another site's line alone", async () => {
    const relay = await relayTo((_, answer) => answer.end("ok"));
    const { ask } = oneLine(relay);
    await ask("other.example");
    await relay.renew(SHOP);
    expect(await ask("other.example")).toBe(true);
  });

  it("does not cut off an answer that is still coming", async () => {
    let finish;
    const asked = new Promise((resolve) => {
      finish = resolve;
    });
    let answering;
    const relay = await relayTo((_, answer) => {
      answering = answer;
      answer.write("half");
      finish();
    });
    const answered = oneLine(relay).ask(SHOP);
    await asked;
    await relay.renew(SHOP);
    answering.end("rest");
    expect(await answered).toBe(false);
  });
});
