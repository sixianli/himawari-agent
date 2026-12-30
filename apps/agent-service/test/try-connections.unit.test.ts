import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { type ConnectionTry, runTryConnections } from "../src/try-connections.js";

const TEMPLATE = fileURLToPath(
  new URL(
    "../../../scripts/delivery-mode/packet-template/maintenance/production-shape-config-template.json",
    import.meta.url,
  ),
);
const KEY = ["go", "fixture", "key"].join("-");
const FLASH = "deepseek-v4.1-flash";
const cleanups: (() => void)[] = [];

afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

async function openCodeGo(judges: boolean) {
  const paths: string[] = [];
  const server: Server = createServer(async (request, response) => {
    for await (const _chunk of request);
    paths.push(`${request.method} ${request.url}`);
    const json = (body: unknown, status = 200) => {
      response.writeHead(status, { "content-type": "application/json" });
      response.end(JSON.stringify(body));
    };
    if (request.headers.authorization !== `Bearer ${KEY}`) return json({}, 401);
    if (request.url === "/v1/models") return json({ data: [{ id: FLASH }, { id: "glm-5.3" }] });
    if (request.url === "/v1/usage")
      return json({ usage: { rolling: { percent: 1 }, weekly: { percent: 91 }, monthly: {} } });
    if (request.url === "/systemone/v1/systemone")
      return judges
        ? json({
            model: "jev-1.16",
            answers: {
              judgment: {
                type: "choice",
                choice: "yes",
                confidence: 0.9,
                probabilities: { yes: 0.99, no: 0.01 },
              },
            },
            usage: { input_tokens: 9, output_tokens: 1 },
          })
        : json({ error: { message: "no" } }, 403);
    response.writeHead(200, { "content-type": "text/event-stream" });
    for (const [delta, finish_reason] of [
      [{ role: "assistant", content: "pong" }, null],
      [{}, "stop"],
    ])
      response.write(
        `data: ${JSON.stringify({ id: "a", model: FLASH, choices: [{ index: 0, delta, finish_reason }] })}\n\n`,
      );
    response.end("data: [DONE]\n\n");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  cleanups.push(() => server.close());
  return { root: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, paths };
}

async function tryDirect(judges: boolean) {
  const service = await openCodeGo(judges);
  const directory = mkdtempSync(path.join(tmpdir(), "try-connections-"));
  cleanups.push(() => rmSync(directory, { recursive: true, force: true }));
  chmodSync(directory, 0o700);
  const config = JSON.parse(readFileSync(TEMPLATE, "utf8"));
  const [primary, embedding] = config.modelDescriptors;
  config.modelDescriptors = [
    {
      ...primary,
      provider: "go",
      gateway: "opencode-go",
      model: FLASH,
      baseUrl: service.root,
      secretRef: "go-key",
    },
    embedding,
  ];
  delete config.modelDescriptors[0].providerRouting;
  config.secretReferences.push({
    ...config.secretReferences.find(({ ref }: { ref: string }) => ref === primary.secretRef),
    ref: "go-key",
    version: "v1",
  });
  config.runPolicy.judgments = {
    memoryEvidence: { modelRef: "go:jev-1.16", minConfidence: 800, timeoutMs: 5_000 },
  };
  const file = path.join(directory, "config.json");
  writeFileSync(file, JSON.stringify(config));
  writeFileSync(path.join(directory, "go-key.v1"), KEY, { mode: 0o600 });
  const payload = config.secretReferences.find(
    ({ purpose }: { purpose: string }) => purpose === "payload-encryption",
  );
  writeFileSync(
    path.join(directory, `${payload.ref}.${payload.version}`),
    Buffer.alloc(32, 7).toString("base64"),
    { mode: 0o600 },
  );
  const lines: string[] = [];
  const code = await runTryConnections(["--config", file, "--secret-dir", directory], {
    write: (text) => lines.push(text),
  });
  return { code, tries: lines.map((line) => JSON.parse(line) as ConnectionTry), lines, service };
}

describe("[ADR-0431] trying the connections of a configuration before using it", () => {
  it("lists the models, chats once, judges once and reads the usage straight at OpenCode Go, and prints no key and no words", async () => {
    const { code, tries, lines, service } = await tryDirect(true);
    expect(tries).toMatchObject([
      { step: "models", ok: true },
      { step: "chat", connection: "go", model: FLASH, ok: true },
      { step: "judgment", model: "go:jev-1.16", ok: true },
      { step: "usage", ok: true, count: 1 },
    ]);
    expect(code).toBe(0);
    expect(service.paths).toEqual([
      "GET /v1/models",
      "POST /openai/v1/chat/completions",
      "POST /systemone/v1/systemone",
      "GET /v1/usage",
    ]);
    expect(lines.join("")).not.toMatch(new RegExp(`${KEY}|pong`, "u"));
  });

  it("reverse: a judgment that is refused fails the try and says why", async () => {
    const { code, tries } = await tryDirect(false);
    expect(code).toBe(1);
    expect(tries.filter(({ ok }) => !ok)).toMatchObject([{ step: "judgment", code: "REFUSED" }]);
  });
});
