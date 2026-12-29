import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BrowserWarmth } from "../../apps/agent-service/src/browser-warmth.js";
import { UserComputerClient } from "../../packages/runtime-sandbox/src/user-computer/client.ts";
import { EgressReviewDesk } from "../../packages/runtime-sandbox/src/user-computer/egress-review.ts";
import { serveUserComputers } from "../../packages/runtime-sandbox/src/user-computer/protocol.ts";

const cleanups: (() => unknown)[] = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function computersOn(socketPath: string, warmed: () => number) {
  const desk = new EgressReviewDesk(1_000);
  const server = await serveUserComputers(
    {
      reviewEgress: desk.attach.bind(desk),
      exec: async () => {
        const exitCode = warmed();
        return {
          exitCode,
          stdout: new Uint8Array(),
          stderr: new Uint8Array(),
          truncated: false,
        };
      },
    } as never,
    socketPath,
  );
  let closed: Promise<unknown> | null = null;
  const close = () => {
    closed ??= new Promise((resolve) => server.close(resolve));
    desk.close();
    return closed;
  };
  cleanups.push(close);
  return { close };
}

describe("[I-261225-jhdr] the browser is warm again after every release", () => {
  it("[I-261225-jhdr] warms the new browser once the computers come back, even though the old one refused", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "browser-warmth-"));
    cleanups.push(() => rm(directory, { recursive: true, force: true }));
    const socketPath = path.join(directory, "computers.sock");
    const oldBrowser = vi.fn(() => 1);
    const newBrowser = vi.fn(() => 0);
    const onFailure = vi.fn();
    const client = new UserComputerClient(socketPath);
    const warmth = new BrowserWarmth({
      warm: async () => {
        const { exitCode } = await client.exec({
          ownerId: "owner",
          command: ["warm"],
          timeoutMs: 5_000,
          maxOutputBytes: 100,
        } as never);
        if (exitCode !== 0) throw new Error("BROWSER_INPUT_INVALID");
      },
      onFailure,
    });
    const stop = new AbortController();
    cleanups.push(() => stop.abort());

    const before = await computersOn(socketPath, oldBrowser);
    client.reviewEgress(
      "owner",
      async () => ({ action: "allow" }),
      stop.signal,
      undefined,
      () => warmth.computersConnected(),
    );
    warmth.serviceStarted();
    await vi.waitFor(() => expect(onFailure).toHaveBeenCalled(), { timeout: 5_000 });
    expect(newBrowser).not.toHaveBeenCalled();

    await before.close();
    await computersOn(socketPath, newBrowser);
    await vi.waitFor(() => expect(newBrowser).toHaveBeenCalled(), { timeout: 10_000 });
  });

  it("[I-261225-jhdr] does not touch the browser before the service has started", async () => {
    const warm = vi.fn(async () => undefined);
    const warmth = new BrowserWarmth({ warm, onFailure: vi.fn() });
    warmth.computersConnected();
    expect(warm).not.toHaveBeenCalled();
    warmth.serviceStarted();
    expect(warm).toHaveBeenCalledTimes(1);
  });
});
