import { spawn, spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

const repository = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const probe = "scripts/operations/first-word-probe.mjs";
const questions = "test/fixtures/call-first-word-eval/dataset.json";
const dataset = JSON.parse(readFileSync(path.join(repository, questions), "utf8"));
const GATEWAY_KEY = "gateway-key-for-this-test";
const CANDIDATES = [
  { provider: "plan", model: "quick", thinkingLevels: ["off", "low"], cost: { input: 0.1 } },
  { provider: "plan", model: "never-thinks", thinkingLevels: [], cost: { input: 0.1 } },
  { provider: "plan", model: "dear", thinkingLevels: ["low"], cost: { input: 90 } },
  { provider: "plan", model: "short", thinkingLevels: ["low"], cost: { input: 0.1 }, room: 1_000 },
  {
    provider: "plan",
    model: "chosen",
    thinkingLevels: ["low", "medium"],
    mainThinkingLevel: "medium",
    cost: { input: 90 },
  },
  { provider: "per-token", model: "quick", thinkingLevels: ["low"], cost: { input: 0.1 } },
  { provider: null, model: "a-group", thinkingLevels: ["low"], cost: { input: 0.1 } },
].map(({ room = 1_000_000, ...one }) => ({ ...one, contextWindow: room }));
const directories = [];
const servers = [];

afterEach(async () => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true });
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});

function git(directory, ...words) {
  const { status, stderr } = spawnSync(
    "git",
    ["-c", "user.name=test", "-c", "user.email=test@example.invalid", ...words],
    { cwd: directory, encoding: "utf8" },
  );
  if (status !== 0) throw new Error(stderr);
}

async function modelService(answer) {
  const asked = [];
  const server = createServer((request, response) => {
    const parts = [];
    request.on("data", (part) => parts.push(part));
    request.on("end", () => {
      asked.push({
        key: request.headers.authorization,
        headers: request.headers,
        body: JSON.parse(Buffer.concat(parts).toString("utf8")),
        url: request.url,
      });
      answer(response, asked.at(-1).body);
    });
  });
  servers.push(server);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { asked, address: `http://127.0.0.1:${server.address().port}/v1` };
}

function machine(gateway, candidates = CANDIDATES) {
  const directory = mkdtempSync(path.join(tmpdir(), "first-word-"));
  directories.push(directory);
  const mirror = path.join(directory, "mirror");
  for (const file of [probe, questions]) {
    mkdirSync(path.join(mirror, path.dirname(file)), { recursive: true });
    copyFileSync(path.join(repository, file), path.join(mirror, file));
  }
  git(mirror, "init", "-q", "-b", "main");
  git(mirror, "add", ".");
  git(mirror, "commit", "-q", "-m", "main");
  const secrets = path.join(directory, "data/state/secrets");
  mkdirSync(secrets, { recursive: true });
  writeFileSync(path.join(secrets, "gateway-key.v1"), `${GATEWAY_KEY}\n`);
  const evals = path.join(directory, "data/state/evals");
  mkdirSync(evals, { recursive: true });
  writeFileSync(path.join(evals, "candidates.json"), JSON.stringify({ models: candidates }));
  const config = path.join(directory, "config.json");
  writeFileSync(
    config,
    JSON.stringify({
      modelDescriptors: [
        {
          role: "primary",
          provider: "magpie",
          model: "plan/first",
          baseUrl: gateway,
          secretRef: "gateway-key",
        },
      ],
      secretReferences: [{ ref: "gateway-key", version: "v1", purpose: "model-provider" }],
    }),
  );
  const database = path.join(directory, "product.sqlite");
  const product = new DatabaseSync(database);
  product.exec("CREATE TABLE owner_preferences (model_ref TEXT)");
  product.exec("INSERT INTO owner_preferences VALUES ('magpie:plan/chosen')");
  product.close();
  const runuser = path.join(directory, "runuser");
  writeFileSync(runuser, '#!/bin/bash\nshift 3\nexec "$@"\n');
  chmodSync(runuser, 0o755);
  const publicKey = path.join(directory, "public.pem");
  writeFileSync(publicKey, "public\n");
  return {
    ...process.env,
    HIMAWARI_OPS_PUBLIC_KEY: publicKey,
    HIMAWARI_OPS_RUNUSER: runuser,
    HIMAWARI_OPS_NODE: process.execPath,
    HIMAWARI_OPS_MIRROR: mirror,
    HIMAWARI_OPS_CONFIG: config,
    HIMAWARI_OPS_DATABASE: database,
    HIMAWARI_OPS_STATE_ROOT: path.join(directory, "data"),
  };
}

async function run(environment) {
  const child = spawn(
    "bash",
    [path.join(repository, "scripts/operations/production-ops.sh"), "first-word-probe"],
    { env: environment, stdio: ["ignore", "pipe", "pipe"] },
  );
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (chunk) => {
    stdout += chunk;
  });
  child.stderr.on("data", (chunk) => {
    stderr += chunk;
  });
  const status = await new Promise((resolve) => child.on("close", resolve));
  return { stdout, stderr, status };
}

const lines = (stdout, name) =>
  stdout
    .split("\n")
    .filter((line) => line.startsWith(`OPS_MODEL ${name} `))
    .map((line) => JSON.parse(line.slice(`OPS_MODEL ${name} `.length)));

function answers(response) {
  const event = (data) => `data: ${JSON.stringify(data)}\n\n`;
  response.writeHead(200, { "content-type": "text/event-stream" });
  response.write(event({ choices: [{ delta: { content: "星期" } }] }));
  response.write(event({ choices: [{ delta: { content: "六。" } }] }));
  response.write(
    event({
      choices: [],
      usage: {
        prompt_tokens: 900,
        completion_tokens: 12,
        prompt_tokens_details: { cached_tokens: 800 },
      },
    }),
  );
  response.end("data: [DONE]\n\n");
}

describe("[ADR-0428] 在生产机上比套餐里哪个型号先开口", () => {
  const eachLine = dataset.lines.length;

  it("只在聊天用的那份套餐里，和聊天在用的型号轮流问同样的话，不打印钥匙和答话", async () => {
    const gateway = await modelService(answers);
    const { stdout, stderr, status } = await run(machine(gateway.address));
    expect(stderr).toBe("");
    expect(status, stdout).toBe(0);
    const inTurn = [
      ["plan/chosen", "medium"],
      ["plan/quick", "low"],
      ["plan/never-thinks", undefined],
    ];
    expect(gateway.asked.map(({ body }) => [body.model, body.reasoning_effort])).toEqual(
      dataset.lines.flatMap(() => inTurn),
    );
    for (const { url, key, body } of gateway.asked) {
      expect(url).toBe("/v1/chat/completions");
      expect(key).toBe(`Bearer ${GATEWAY_KEY}`);
      expect(body.stream).toBe(true);
    }
    const talks = gateway.asked.map(({ headers }) => headers["x-magpie-session"]);
    expect(talks).not.toContain(undefined);
    expect(new Set(talks).size).toBe(inTurn.length);
    for (const { body } of gateway.asked.slice(inTurn.length, inTurn.length * 2))
      expect(body.messages.slice(-2)).toEqual([
        { role: "assistant", content: "星期六。" },
        { role: "user", content: dataset.lines[1].says },
      ]);
    expect(lines(stdout, "first_word_models")).toEqual([
      { listed: CANDIDATES.length, asked: ["chosen", "quick", "never-thinks"] },
    ]);
    const warm = (value) => Array(eachLine - 1).fill(value);
    expect(lines(stdout, "first_word_model")).toEqual(
      [
        { model: "chosen", answering: true, effort: "medium" },
        { model: "quick", effort: "low" },
        { model: "never-thinks", effort: null },
      ].map((one) => ({
        ...one,
        firstTextMs: expect.any(Number),
        each: warm(expect.any(Number)),
        coldMs: expect.any(Number),
        doneMs: expect.any(Number),
        input: 900,
        cached: warm(800),
        output: warm(12),
      })),
    );
    for (const hidden of [GATEWAY_KEY, "星期"]) expect(stdout).not.toContain(hidden);
  });

  it("反向：别的型号答不了，写出理由、不再问它，其余的照比", async () => {
    const gateway = await modelService((response, { model }) =>
      model === "plan/quick" ? response.writeHead(429).end("not this one") : answers(response),
    );
    const { stdout, status } = await run(machine(gateway.address));
    expect(status, stdout).toBe(0);
    expect(gateway.asked.filter(({ body }) => body.model === "plan/quick")).toHaveLength(1);
    const told = lines(stdout, "first_word_model");
    expect(told.map(({ model, each }) => [model, each.length])).toEqual([
      ["chosen", eachLine - 1],
      ["quick", 0],
      ["never-thinks", eachLine - 1],
    ]);
    expect(told[1]).toMatchObject({
      firstTextMs: null,
      refused: { status: 429, error: "not this one" },
    });
  });

  it("反向：聊天在用的型号答不了，一个都不再问，这次算没成", async () => {
    const gateway = await modelService((response) => response.writeHead(429).end("quota used up"));
    const { stdout, stderr, status } = await run(machine(gateway.address));
    expect(status).toBe(70);
    expect(gateway.asked).toHaveLength(1);
    expect(lines(stdout, "first_word_model")[0]).toMatchObject({
      model: "chosen",
      refused: { status: 429, error: "quota used up" },
    });
    expect(stderr).toContain("OPS_REFUSED FIRST_WORD_UNANSWERED");
  });

  it("反向：名单里没有聊天在用的型号，没有可比的底，不问", async () => {
    const gateway = await modelService(answers);
    const { stderr, status } = await run(
      machine(
        gateway.address,
        CANDIDATES.filter(({ model }) => model !== "chosen"),
      ),
    );
    expect(status).toBe(70);
    expect(gateway.asked).toHaveLength(0);
    expect(stderr).toContain("OPS_REFUSED FIRST_WORD_CHOSEN_UNLISTED");
  });
});
