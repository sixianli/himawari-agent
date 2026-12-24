import { createServer } from "node:http";
import { PassThrough } from "node:stream";
import { afterEach, describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import { attachDeviceBrowserLive } from "../src/device-browser-live.js";

const HOST = "agent.example.test";
const closers: (() => void)[] = [];

afterEach(() => {
  for (const close of closers.splice(0)) close();
});

async function openGateway(connecting: Promise<void> = Promise.resolve()) {
  const server = createServer();
  const closing = new AbortController();
  const programs: PassThrough[] = [];
  attachDeviceBrowserLive(server, {
    publicOrigin: new URL(`https://${HOST}`),
    closing: closing.signal,
    devices: { authenticate: async () => ({ authentication: {} }) as never },
    program: {
      connect: async () => {
        const program = new PassThrough();
        programs.push(program);
        await connecting;
        return program;
      },
    },
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  closers.push(() => {
    server.closeAllConnections();
    server.close();
  });
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("no port");
  const socket = new WebSocket(
    `ws://127.0.0.1:${address.port}/api/device/v1/threads/line-01/program/connection?port=5173`,
    { headers: { host: HOST } },
  );
  closers.push(() => socket.terminate());
  return { closing, programs, socket };
}

describe("a project program opened on the phone while the service leaves", () => {
  it("tells the phone that the service restarts and lets go of the program", async () => {
    const { closing, programs, socket } = await openGateway();
    await new Promise<void>((resolve, reject) => {
      socket.once("open", () => resolve());
      socket.once("error", reject);
    });
    const code = new Promise<number>((resolve) => socket.once("close", resolve));
    closing.abort();
    expect(await code).toBe(1012);
    await expect.poll(() => programs.map((program) => program.destroyed)).toEqual([true]);
  });

  it("REVERSE: does not open a program that only answered after the service began to leave", async () => {
    let answer: () => void = () => undefined;
    const { closing, programs, socket } = await openGateway(
      new Promise<void>((resolve) => {
        answer = resolve;
      }),
    );
    const status = new Promise<number | undefined>((resolve) => {
      socket.on("error", () => undefined);
      socket.once("open", () => resolve(101));
      socket.once("unexpected-response", (_request, response) => resolve(response.statusCode));
    });
    await expect.poll(() => programs.length).toBe(1);
    closing.abort();
    answer();
    expect(await status).toBe(503);
    expect(programs[0]?.destroyed).toBe(true);
  });
});
