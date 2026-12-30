import { spawn, spawnSync } from "node:child_process";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import type { Duplex } from "node:stream";
import { afterEach, describe, expect, it } from "vitest";
import { ownPort } from "../../packages/runtime-sandbox/test/own-port.ts";
import { signInWithPasskey } from "../fixtures/device-api-harness.ts";
import { closeVoiceCallServers, voiceCallServer } from "../fixtures/voice-call-server.ts";

afterEach(closeVoiceCallServers);

const swiftAvailable = spawnSync("swift", ["--version"]).status === 0;
const packagePath =
  process.env["HIMAWARI_APPLE_PACKAGE"] ?? path.resolve(import.meta.dirname, "../../clients/apple");

async function body(request: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk as Buffer);
  const text = Buffer.concat(chunks).toString("utf8");
  return text === "" ? {} : (JSON.parse(text) as Record<string, unknown>);
}

function reply(response: ServerResponse, status: number, value: unknown) {
  response.writeHead(status, { "content-type": "application/json" });
  response.end(JSON.stringify(value));
}

async function theIphoneCalls(
  s: Awaited<ReturnType<typeof voiceCallServer>>,
  run: string,
  said: readonly { readonly from: number; readonly to: number; readonly text: string }[],
): Promise<void> {
  const phones = new Set<Duplex>();
  s.h.app.server.prependListener("upgrade", (request: IncomingMessage, socket: Duplex) => {
    if (request.url?.includes("/voice?call=")) phones.add(socket);
  });
  const paths: Record<string, (input: Record<string, unknown>) => Promise<unknown>> = {
    "/pair": async (input) => {
      const device = await signInWithPasskey(s.h, {
        kind: "iphone",
        name: "Swift client",
        releaseChannel: "direct",
        devicePublicKey: input["devicePublicKey"],
        confirmPublicKey: input["confirmPublicKey"],
      });
      return {
        deviceId: device.id,
        origin: s.h.origin,
        threadId: s.threadId,
        now: s.h.clock.now(),
        said,
      };
    },
    "/messages": async () => ({ messages: await s.messages() }),
    "/answer": async (input) => {
      await s.answer(String(input["text"]));
      return {};
    },
    "/hang-up": async () => {
      s.liveCalls.hangUp(String((await s.messages()).at(-1)?.runId));
      return {};
    },
    "/drop": async () => {
      for (const socket of phones) socket.destroy();
      phones.clear();
      return {};
    },
  };
  const control = createServer((request, response) => {
    const answer = paths[request.url ?? ""];
    if (!answer) return reply(response, 404, {});
    body(request)
      .then(answer)
      .then((value) => reply(response, 200, value))
      .catch((error: unknown) => reply(response, 500, { error: String(error) }));
  });
  await new Promise<void>((resolve) => control.listen(0, "127.0.0.1", resolve));
  try {
    const child = spawn(
      "swift",
      ["test", "--package-path", packagePath, "--filter", `VoiceCallServerTests/${run}`],
      {
        env: {
          ...process.env,
          HIMAWARI_VOICE_CONTROL: `http://127.0.0.1:${(control.address() as AddressInfo).port}`,
        },
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    let output = "";
    for (const stream of [child.stdout, child.stderr])
      stream.on("data", (chunk) => {
        output += String(chunk);
      });
    const code = await new Promise<number | null>((resolve) => child.on("close", resolve));
    expect(code, output.slice(-6000)).toBe(0);
    expect(output).toContain(`${run}() passed`);
    expect(output).not.toMatch(/skipped/u);
  } finally {
    await new Promise<void>((resolve) => control.close(() => resolve()));
  }
}

describe("[ADR-0428] the iPhone's side of a voice call against the real device server", () => {
  it("talks, reads the answer aloud, comes back after a lost connection, and leaves the last words behind", async () => {
    if (!swiftAvailable) return;
    const s = await voiceCallServer({ port: await ownPort() });
    await theIphoneCalls(s, "aWholeCall", [{ from: 0, to: 900, text: "明天几点开会" }]);
    expect(s.failures).toEqual([]);
  }, 600_000);

  it("[ADR-0428-D7] ends the call without a word when Himawari hangs up", async () => {
    if (!swiftAvailable) return;
    const s = await voiceCallServer({ port: await ownPort() });
    await theIphoneCalls(s, "aCallHimawariEnds", [{ from: 0, to: 900, text: "好吧你退下" }]);
    expect(s.failures).toEqual([]);
  }, 600_000);
});
