import { createServer } from "node:net";
import { describe, expect, it } from "vitest";
import { ownPort } from "./own-port.ts";

const ASKED_AT_ONCE = 600;

const listen = (port: number) =>
  new Promise<void>((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => server.close(() => resolve()));
  });

describe("测试自己占住的端口", () => {
  it("同时要很多个也不重，都在系统随手分配的范围外面，拿到以后照样能监听", async () => {
    const ports = await Promise.all(Array.from({ length: ASKED_AT_ONCE }, () => ownPort()));
    expect(new Set(ports).size).toBe(ASKED_AT_ONCE);
    expect(Math.max(...ports)).toBeLessThan(32_768);
    await listen(ports[0] as number);
  });
});
