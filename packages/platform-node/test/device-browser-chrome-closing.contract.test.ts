import { createServer } from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import {
  DEVICE_BROWSER_CHROME_PROTOCOL,
  DEVICE_BROWSER_CHROME_SOCKET_PATH,
  DEVICE_BROWSER_CHROME_TOKEN_PREFIX,
  DeviceBrowserChromeTokens,
} from "../src/device-browser-chrome.js";
import { attachDeviceBrowserLive } from "../src/device-browser-live.js";

const HOST = "agent.example.test";
const IDENTITY = { ownerId: "owner-01", agentId: "agent-01", deviceId: "device-01" } as const;
const closers: (() => void)[] = [];

afterEach(() => {
  for (const close of closers.splice(0)) close();
});

async function openGateway() {
  const server = createServer();
  const closing = new AbortController();
  const tokens = new DeviceBrowserChromeTokens();
  const ended: string[] = [];
  attachDeviceBrowserLive(server, {
    publicOrigin: new URL(`https://${HOST}`),
    closing: closing.signal,
    devices: {
      authenticate: async () => {
        throw new Error("unused");
      },
    },
    chrome: {
      tokens,
      open: ({ deviceId }) => ({
        send: () => undefined,
        onMessage: () => undefined,
        onClose: () => undefined,
        close: () => ended.push(deviceId),
      }),
    },
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  closers.push(() => {
    server.closeAllConnections();
    server.close();
  });
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("no port");
  const connect = () =>
    new WebSocket(
      `ws://127.0.0.1:${address.port}${DEVICE_BROWSER_CHROME_SOCKET_PATH}`,
      [
        DEVICE_BROWSER_CHROME_PROTOCOL,
        `${DEVICE_BROWSER_CHROME_TOKEN_PREFIX}${tokens.issue(IDENTITY as never).token}`,
      ],
      { headers: { host: HOST } },
    );
  return { closing, connect, ended };
}

describe("the Mac Chrome connection while the service leaves", () => {
  it("[I-261223-a0mi] tells the extension that the service restarts, so it connects again", async () => {
    const { closing, connect, ended } = await openGateway();
    const socket = connect();
    closers.push(() => socket.terminate());
    await new Promise<void>((resolve, reject) => {
      socket.once("open", () => resolve());
      socket.once("error", reject);
    });
    const code = new Promise<number>((resolve) => socket.once("close", resolve));
    closing.abort();
    expect(await code).toBe(1012);
    await expect.poll(() => ended).toEqual([IDENTITY.deviceId]);
  });

  it("[I-261223-a0mi] takes no new connection once the service is leaving", async () => {
    const { closing, connect } = await openGateway();
    closing.abort();
    const socket = connect();
    closers.push(() => socket.terminate());
    const status = await new Promise<number | undefined>((resolve) => {
      socket.on("error", () => undefined);
      socket.once("open", () => resolve(101));
      socket.once("unexpected-response", (_request, response) => resolve(response.statusCode));
    });
    expect(status).toBe(503);
  });
});
