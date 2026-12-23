import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { WebSocket, WebSocketServer } from "ws";
import { frontDoor } from "../fixtures/front-door.ts";
import { siteCertificate } from "../fixtures/sign-in-site.ts";

const HOST = "agent.example.test";
const closing: (() => void)[] = [];

afterEach(() => {
  for (const close of closing.splice(0)) close();
});

async function listening(server: ReturnType<typeof createServer>) {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  closing.push(() => {
    server.closeAllConnections();
    server.close();
  });
  return (server.address() as AddressInfo).port;
}

describe("the front door that acceptance and evaluation runs put before Himawari", () => {
  it("carries a live connection both ways, like the one the phone watches the browser over, to wherever Himawari listens now", async () => {
    const { key, cert } = await siteCertificate(HOST);
    const app = createServer();
    const sockets = new WebSocketServer({ server: app, path: "/live" });
    sockets.on("connection", (socket, request) => {
      socket.send(`hello ${request.headers.host} ${request.headers["x-signed"]}`);
      socket.on("message", (data) => socket.send(`heard ${String(data)}`));
    });
    let appPort = 0;
    const front = frontDoor({ key, cert, appPort: () => appPort });
    const port = await listening(front);
    appPort = await listening(app);
    const live = (path: string) =>
      new WebSocket(`wss://${HOST}:${port}${path}`, {
        ca: cert,
        family: 4,
        lookup: (_hostname, _options, found) => found(null, "127.0.0.1", 4),
        headers: { host: HOST, "x-signed": "yes" },
      });
    const heard: string[] = [];
    await new Promise<void>((resolve, reject) => {
      const socket = live("/live");
      socket.on("error", reject);
      socket.on("message", (data) => {
        heard.push(String(data));
        if (heard.length === 1) socket.send("tap");
        else {
          socket.close();
          resolve();
        }
      });
    });
    expect(heard).toEqual([`hello ${HOST} yes`, "heard tap"]);
    const refused = await new Promise<string>((resolve) => {
      live("/elsewhere").on("error", (error) => resolve(error.message));
    });
    expect(refused).toBe("Unexpected server response: 400");
  });
});
