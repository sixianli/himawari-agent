import { spawn, spawnSync } from "node:child_process";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import type { Duplex } from "node:stream";
import { afterEach, describe, expect, it } from "vitest";
import { signInWithPasskey } from "../fixtures/device-api-harness.ts";
import { recordedVoiceCall } from "../fixtures/recorded-voice-front.ts";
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

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}

describe("[ADR-0365] the iPhone's side of a voice call against the real device server", () => {
  it("talks, shows both sides' words, comes back after a lost connection, and leaves the last words behind", async () => {
    if (!swiftAvailable) return;
    const play = recordedVoiceCall("t02");
    const s = await voiceCallServer({ play, port: await freePort() });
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
          said: play.said.map(({ from, to, phone }) => ({
            from: Math.round(from * 1000),
            to: Math.round(to * 1000),
            text: phone,
          })),
        };
      },
      "/messages": async () => ({ messages: await s.messages() }),
      "/answer": async (input) => {
        await s.answer(String(input["text"]));
        return {};
      },
      "/drop": async () => {
        for (const socket of phones) socket.destroy();
        phones.clear();
        return {};
      },
    };
    const control = createServer((request, response) => {
      const run = paths[request.url ?? ""];
      if (!run) return reply(response, 404, {});
      body(request)
        .then(run)
        .then((value) => reply(response, 200, value))
        .catch((error: unknown) => reply(response, 500, { error: String(error) }));
    });
    await new Promise<void>((resolve) => control.listen(0, "127.0.0.1", resolve));
    try {
      const child = spawn(
        "swift",
        ["test", "--package-path", packagePath, "--filter", "VoiceCallServerTests"],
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
      expect(output).toMatch(/VoiceCallServerTests/u);
      expect(output).not.toMatch(/skipped/u);
      expect(s.host.tickets).toHaveLength(1);
      expect(s.failures).toEqual([]);
    } finally {
      await new Promise<void>((resolve) => control.close(() => resolve()));
    }
  }, 600_000);
});
