import { spawn, spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  cpSync,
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
import {
  CHAT_CALL_RULES,
  CHAT_CALL_SIGHT_RULES,
  CHAT_LIVE_PICTURE,
} from "@himawari-agent/prompt-catalog";
import { afterEach, describe, expect, it } from "vitest";

const repository = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const probe = "scripts/operations/first-word-probe.mjs";
const questions = "test/fixtures/call-first-word-eval/dataset.json";
const sharedWithSight = [
  "scripts/operations/gateway-talk.mjs",
  "scripts/operations/sight-probe.mjs",
  "test/fixtures/live-view-eval/dataset.json",
];
const photos = "test/fixtures/live-view-eval/photos";
const dataset = JSON.parse(readFileSync(path.join(repository, questions), "utf8"));
const GATEWAY_KEY = "gateway-key-for-this-test";
const PLAN_KEY = "plan-key-for-this-test";
const LINES_PER_MODEL = 4;
const CANDIDATES = [
  { provider: "plan", model: "quick", thinkingLevels: ["off", "low"], cost: { input: 0.1 } },
  { provider: "plan", model: "never-thinks", thinkingLevels: [], cost: { input: 0.1 } },
  { provider: "plan", model: "dear", thinkingLevels: ["low"], cost: { input: 90 } },
  { provider: "plan", model: "short", thinkingLevels: ["low"], cost: { input: 0.1 }, room: 1_000 },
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

function machine(gateway, plan, voiceCall = {}) {
  const directory = mkdtempSync(path.join(tmpdir(), "first-word-"));
  directories.push(directory);
  const mirror = path.join(directory, "mirror");
  for (const file of [probe, questions, ...sharedWithSight]) {
    mkdirSync(path.join(mirror, path.dirname(file)), { recursive: true });
    copyFileSync(path.join(repository, file), path.join(mirror, file));
  }
  mkdirSync(path.join(mirror, photos), { recursive: true });
  for (const photo of ["read-12.jpg", "think-16.jpg", "unclear-01.jpg"])
    cpSync(path.join(repository, photos, photo), path.join(mirror, photos, photo));
  git(mirror, "init", "-q", "-b", "main");
  git(mirror, "add", ".");
  git(mirror, "commit", "-q", "-m", "main");
  const secrets = path.join(directory, "data/state/secrets");
  mkdirSync(secrets, { recursive: true });
  writeFileSync(path.join(secrets, "gateway-key.v1"), `${GATEWAY_KEY}\n`);
  const evals = path.join(directory, "data/state/evals");
  mkdirSync(evals, { recursive: true });
  writeFileSync(path.join(evals, "candidates.json"), JSON.stringify({ models: CANDIDATES }));
  const config = path.join(directory, "config.json");
  writeFileSync(
    config,
    JSON.stringify({
      voiceCall,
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
  const install = path.join(directory, "install");
  const release = path.join(install, "releases/2026-12-31-abc123");
  const catalog = path.join(release, "node_modules/@himawari-agent/prompt-catalog/dist");
  mkdirSync(catalog, { recursive: true });
  writeFileSync(path.join(catalog, "../package.json"), JSON.stringify({ type: "module" }));
  writeFileSync(
    path.join(catalog, "index.js"),
    Object.entries({ CHAT_CALL_RULES, CHAT_CALL_SIGHT_RULES, CHAT_LIVE_PICTURE })
      .map(([name, { text }]) => `export const ${name} = ${JSON.stringify({ text })};`)
      .join("\n"),
  );
  const unit = path.join(directory, "himawari.service");
  writeFileSync(unit, `ExecStart=${release}/bin\n`);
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
    HIMAWARI_OPS_INSTALL_ROOT: install,
    HIMAWARI_OPS_UNIT_PATH: unit,
    HIMAWARI_OPS_CONFIG: config,
    HIMAWARI_OPS_DATABASE: database,
    HIMAWARI_OPS_STATE_ROOT: path.join(directory, "data"),
    HIMAWARI_OPS_PLAN_ADDRESS: plan,
  };
}

async function run(environment, action = "first-word-probe") {
  const child = spawn(
    "bash",
    [path.join(repository, "scripts/operations/production-ops.sh"), action],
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
      const talk = service.asked.slice(0, each);
      expect(talk).toHaveLength(each);
      for (const one of talk) {
        expect(one.url).toBe("/v1/chat/completions");
        expect(one.key).toBe(`Bearer ${key}`);
        expect(one.body).toMatchObject({ model, stream: true });
      }
      const talks = talk.map(({ headers }) => headers[session]);
      expect(talks).not.toContain(undefined);
      expect(new Set(talks).size).toBe(dataset.historyCharacters.length);
      expect(service.asked[1].body.messages.slice(-2)).toEqual([
        { role: "assistant", content: "星期六。" },
        { role: "user", content: dataset.lines[1].says },
      ]);
    }
    expect(plan.asked).toHaveLength(each);
    const compared = gateway.asked.slice(each).map(({ body }) => body);
    expect(compared.map(({ model, reasoning_effort }) => [model, reasoning_effort])).toEqual([
      ...Array(LINES_PER_MODEL).fill(["plan/quick", "low"]),
      ...Array(LINES_PER_MODEL).fill(["plan/never-thinks", undefined]),
    ]);
    expect(lines(stdout, "first_word_models")).toEqual([
      { listed: CANDIDATES.length, asked: ["quick", "never-thinks"] },
    ]);
    expect(lines(stdout, "first_word_model")).toEqual(
      [
        ["quick", "low"],
        ["never-thinks", null],
      ].map(([model, effort]) => ({
        model,
        effort,
        firstTextMs: expect.any(Number),
        each: Array(LINES_PER_MODEL - 1).fill(expect.any(Number)),
        coldMs: expect.any(Number),
        input: 900,
        cached: Array(LINES_PER_MODEL - 1).fill(800),
        output: Array(LINES_PER_MODEL - 1).fill(12),
      })),
    );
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

  it("反向：名单里有的型号答不了，写出理由接着比下一个；额度用完就不再问别的", async () => {
    const plan = await modelService(answers);
    for (const [status, compared] of [
      [400, ["quick", "never-thinks"]],
      [429, ["quick"]],
    ]) {
      const gateway = await modelService((response, { model }) =>
        model === "plan/quick" ? response.writeHead(status).end("not this one") : answers(response),
      );
      const result = await run(machine(gateway.address, plan.address));
      expect(result.status, result.stdout).toBe(0);
      const told = lines(result.stdout, "first_word_model");
      expect(told.map(({ model }) => model)).toEqual(compared);
      expect(told[0]).toMatchObject({
        firstTextMs: null,
        refused: { status, error: "not this one" },
      });
    }
  });
});

describe("[ADR-0401] 在生产机上验看画面：该看见的看见，没给图的不带图", () => {
  const view = { keepSeconds: 5, keepPictures: 4 };
  const pictured = ({ body }) => Array.isArray(body.messages.at(-1).content);

  it("用正在跑的规矩和模型各问一句，照片和规矩一起到，没给照片的那句什么图都不带", async () => {
    const gateway = await modelService(answers);
    const { stdout, stderr, status } = await run(
      machine(gateway.address, gateway.address, { view }),
      "sight-probe",
    );
    expect(stderr).toBe("");
    expect(status, stdout).toBe(0);
    expect(lines(stdout, "sight_probe")).toEqual([{ model: "plan/chosen", view }]);
    const [seen, food, unclear, unseen] = gateway.asked;
    for (const one of [seen, food, unclear]) {
      const [words, picture] = one.body.messages.at(-1).content;
      expect(words.text).toContain(CHAT_LIVE_PICTURE.text);
      expect(picture.image_url.url).toMatch(/^data:image\/jpeg;base64,/u);
      expect(one.body.messages[0].content).toContain(CHAT_CALL_SIGHT_RULES.text);
    }
    expect(pictured(unseen)).toBe(false);
    expect(unseen.body.messages[0].content).toBe(CHAT_CALL_RULES.text);
    expect(lines(stdout, "sight_answer").map(({ id, shown, words }) => [id, shown, words])).toEqual(
      [
        ["read-12", true, "星期六。"],
        ["think-16", true, "星期六。"],
        ["unclear-01", true, "星期六。"],
        ["read-12", false, "星期六。"],
      ],
    );
    expect(gateway.asked.slice(5).map(pictured)).toEqual([true, true, true, false, false, false]);
    expect(lines(stdout, "sight_speed_middle")).toEqual(
      [true, false].map((shown) => ({ shown, firstTextMs: expect.any(Number) })),
    );
    expect(stdout).not.toContain(GATEWAY_KEY);
  });

  it("反向：没打开看画面就不问，照实说关着；有一句没答上来就算没成", async () => {
    const gateway = await modelService(answers);
    const off = await run(machine(gateway.address, gateway.address), "sight-probe");
    expect(off.status).toBe(70);
    expect(off.stderr).toContain("SIGHT_PROBE_OFF");
    expect(gateway.asked).toEqual([]);
    const refusing = await modelService((response) => response.writeHead(400).end("no pictures"));
    const failed = await run(machine(refusing.address, refusing.address, { view }), "sight-probe");
    expect(failed.status).toBe(70);
    expect(failed.stderr).toContain("OPS_REFUSED SIGHT_PROBE_UNANSWERED");
  });
});
