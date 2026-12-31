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
const PLAN_KEY = "plan-key-for-this-test";
const SHORT_REST_MS = 300;
const RESTED_TURNS = 6;
const EFFORTS = ["medium", "low", "minimal", "none"];
const THINKING_TURNS = EFFORTS.length * 3;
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
        at: performance.now(),
        key: request.headers.authorization,
        headers: request.headers,
        body: JSON.parse(Buffer.concat(parts).toString("utf8")),
        url: request.url,
      });
      answer(response);
    });
  });
  servers.push(server);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { asked, address: `http://127.0.0.1:${server.address().port}/v1` };
}

function machine(gateway, plan) {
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
    HIMAWARI_OPS_PLAN_ADDRESS: plan,
    HIMAWARI_OPS_REST_MS: String(SHORT_REST_MS),
  };
}

async function run(environment) {
  const child = spawn(
    "bash",
    [path.join(repository, "scripts/operations/production-ops.sh"), "first-word-probe"],
    { env: environment, stdio: ["pipe", "pipe", "pipe"] },
  );
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (chunk) => {
    stdout += chunk;
  });
  child.stderr.on("data", (chunk) => {
    stderr += chunk;
  });
  child.stdin.on("error", () => {});
  child.stdin.end(`${PLAN_KEY}\n`);
  const status = await new Promise((resolve) => child.on("close", resolve));
  return { stdout, stderr, status };
}

const lines = (stdout, name) =>
  stdout
    .split("\n")
    .filter((line) => line.startsWith(`OPS_MODEL ${name} `))
    .map((line) => JSON.parse(line.slice(`OPS_MODEL ${name} `.length)));

const gapsBetween = (asked) => asked.slice(1).map(({ at }, index) => at - asked[index].at);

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

describe("[ADR-0428] 在生产机上量通话的第一个字慢在哪一段", () => {
  it("经中转和直接问各问一遍长短两段历史，报出每段的毫秒数，不打印钥匙和答话", async () => {
    const gateway = await modelService(answers);
    const plan = await modelService(answers);
    const { stdout, stderr, status } = await run(machine(gateway.address, plan.address));
    expect(stderr).toBe("");
    expect(status, stdout).toBe(0);
    const each = dataset.lines.length * dataset.historyCharacters.length;
    for (const [service, key, model, session] of [
      [gateway, GATEWAY_KEY, "plan/chosen", "x-magpie-session"],
      [plan, PLAN_KEY, "chosen", "x-opencode-session"],
    ]) {
      expect(service.asked).toHaveLength(
        service === gateway ? each + RESTED_TURNS + THINKING_TURNS : each,
      );
      for (const one of service.asked) {
        expect(one.url).toBe("/v1/chat/completions");
        expect(one.key).toBe(`Bearer ${key}`);
        expect(one.body).toMatchObject({ model, stream: true });
      }
      const talks = service.asked.map(({ headers }) => headers[session]);
      expect(talks).not.toContain(undefined);
      expect(new Set(talks).size).toBe(dataset.historyCharacters.length);
      expect(service.asked[1].body.messages.slice(-2)).toEqual([
        { role: "assistant", content: "星期六。" },
        { role: "user", content: dataset.lines[1].says },
      ]);
    }
    const restedTurns = gapsBetween(gateway.asked.slice(each - 1, each + RESTED_TURNS));
    expect(lines(stdout, "first_word_rested").map(({ restedMs }) => restedMs)).toEqual(
      restedTurns.map((_, turn) => (turn % 2 === 0 ? 0 : SHORT_REST_MS)),
    );
    for (const [turn, waited] of restedTurns.entries())
      if (turn % 2 === 1) expect(waited).toBeGreaterThanOrEqual(SHORT_REST_MS);
    expect(lines(stdout, "first_word_rested_middle")).toEqual(
      [0, SHORT_REST_MS].map((restedMs) => ({
        restedMs,
        headersMs: expect.any(Number),
        firstTextMs: expect.any(Number),
      })),
    );
    expect(gateway.asked.slice(-THINKING_TURNS).map(({ body }) => body.reasoning_effort)).toEqual([
      ...EFFORTS,
      ...EFFORTS,
      ...EFFORTS,
    ]);
    expect(lines(stdout, "first_word_thinking_middle")).toEqual(
      EFFORTS.map((effort) => ({
        effort,
        answered: 3,
        firstTextMs: expect.any(Number),
        doneMs: expect.any(Number),
        output: 12,
      })),
    );
    expect(lines(stdout, "first_word_connect")).toEqual([
      { connectMs: Array.from({ length: 5 }, () => expect.any(Number)) },
    ]);
    expect(lines(stdout, "first_word")).toHaveLength(each * 2);
    for (const one of lines(stdout, "first_word"))
      expect(one).toMatchObject({
        status: 200,
        sentMs: expect.any(Number),
        headersMs: expect.any(Number),
        firstTextMs: expect.any(Number),
        doneMs: expect.any(Number),
        input: 900,
        cached: 800,
        output: 12,
      });
    expect(lines(stdout, "first_word_middle").map(({ way }) => way)).toEqual([
      "gateway",
      "straight",
      "gateway",
      "straight",
    ]);
    for (const hidden of [GATEWAY_KEY, PLAN_KEY, "星期"]) expect(stdout).not.toContain(hidden);
  });

  it("反向：直接问被拒绝，照实说是哪条路、怎么答的，这次算没成", async () => {
    const gateway = await modelService(answers);
    const plan = await modelService((response) => response.writeHead(429).end("quota used up"));
    const { stdout, stderr, status } = await run(machine(gateway.address, plan.address));
    expect(status).toBe(70);
    expect(lines(stdout, "first_word").filter(({ error }) => error)).toEqual(
      dataset.historyCharacters.map((characters) => ({
        way: "straight",
        characters,
        line: dataset.lines[0].id,
        status: 429,
        headersMs: expect.any(Number),
        error: "quota used up",
      })),
    );
    expect(stderr).toContain("OPS_REFUSED FIRST_WORD_UNANSWERED");
  });
});
