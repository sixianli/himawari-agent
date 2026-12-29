import { createServer } from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import { attachDeviceBrowserLive } from "../src/device-browser-live.js";

const HOST = "agent.example.test";
const HEARTBEAT_MS = 40;
const closers: (() => void)[] = [];

afterEach(() => {
  for (const close of closers.splice(0)) close();
});

async function watchBrowser(autoPong: boolean) {
  const server = createServer();
  let closed = false;
  attachDeviceBrowserLive(server, {
    publicOrigin: new URL(`https://${HOST}`),
    closing: new AbortController().signal,
    heartbeatMs: HEARTBEAT_MS,
    devices: { authenticate: async () => ({ authentication: {} }) as never },
    open: async () => ({
      send: () => undefined,
      onMessage: () => undefined,
      onClose: () => undefined,
      close: () => {
        closed = true;
      },
    }),
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  closers.push(() => {
    server.closeAllConnections();
    server.close();
  });
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("no port");
  const socket = new WebSocket(
    `ws://127.0.0.1:${address.port}/api/device/v1/threads/line-01/browser/live?maxHeight=480&maxWidth=640&quality=50`,
    { headers: { host: HOST }, autoPong },
  );
  socket.on("error", () => undefined);
  closers.push(() => socket.terminate());
  await new Promise<void>((resolve) => socket.once("open", () => resolve()));
  return { closed: () => closed };
}

describe("[I-261228-mjnl] a phone that went away without saying so", () => {
  it("lets go of the browser once the phone no longer answers", async () => {
    const watching = await watchBrowser(false);
    await expect.poll(watching.closed, { timeout: 2_000 }).toBe(true);
  });

  it("REVERSE: keeps showing the browser to a phone that is only quiet", async () => {
    const watching = await watchBrowser(true);
    await new Promise((resolve) => setTimeout(resolve, HEARTBEAT_MS * 6));
    expect(watching.closed()).toBe(false);
  });
});
