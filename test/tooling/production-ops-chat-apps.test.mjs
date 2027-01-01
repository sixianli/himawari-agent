import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import ts from "typescript";
import { afterEach, describe, expect, it } from "vitest";

const repository = path.resolve(import.meta.dirname, "../..");
const fixture = path.join(repository, "test/fixtures/speech");
const directories = [];
const servers = [];

afterEach(() => {
  for (const server of servers.splice(0)) server.close();
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

function temporary() {
  const directory = mkdtempSync(path.join(os.tmpdir(), "production-ops-chat-apps-"));
  directories.push(directory);
  writeFileSync(path.join(directory, "public.pem"), "public");
  return directory;
}

async function run(action, directory, extra) {
  const child = spawn(
    "bash",
    [path.join(repository, "scripts/operations/production-ops.sh"), action],
    {
      stdio: ["ignore", "pipe", "pipe"],
      env: {
        PATH: process.env.PATH,
        HIMAWARI_OPS_PUBLIC_KEY: path.join(directory, "public.pem"),
        HIMAWARI_OPS_NODE: process.execPath,
        ...extra,
      },
    },
  );
  const said = { stdout: "", stderr: "" };
  for (const name of ["stdout", "stderr"])
    child[name].on("data", (chunk) => {
      said[name] += chunk;
    });
  const status = await new Promise((resolve) => child.once("close", resolve));
  return { ...said, status };
}

function wav(hertz) {
  const rate = 16_000;
  const samples = rate * 3;
  const bytes = Buffer.alloc(44 + samples * 2);
  bytes.write("RIFF", 0);
  bytes.writeUInt32LE(36 + samples * 2, 4);
  bytes.write("WAVEfmt ", 8);
  bytes.writeUInt32LE(16, 16);
  bytes.writeUInt16LE(1, 20);
  bytes.writeUInt16LE(1, 22);
  bytes.writeUInt32LE(rate, 24);
  bytes.writeUInt32LE(rate * 2, 28);
  bytes.writeUInt16LE(2, 32);
  bytes.writeUInt16LE(16, 34);
  bytes.write("data", 36);
  bytes.writeUInt32LE(samples * 2, 40);
  for (let index = 0; index < samples; index += 1)
    bytes.writeInt16LE(
      Math.round(16_000 * Math.sin((2 * Math.PI * hertz * index) / rate)),
      44 + 2 * index,
    );
  return bytes;
}

async function modelSource() {
  const names = ["model.int8.onnx", "tokens.txt"];
  const served = new Map([
    ...names.map((name) => [`/${name}`, readFileSync(path.join(fixture, name))]),
    ["/test_wavs/zh.wav", wav(300)],
    ["/test_wavs/ja.wav", wav(3_000)],
    ["/test_wavs/en.wav", wav(300)],
  ]);
  const server = createServer((request, response) => {
    const bytes = served.get(request.url);
    response.writeHead(bytes ? 200 : 404).end(bytes);
  });
  servers.push(server);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    name: "tones",
    baseUrl: `http://127.0.0.1:${server.address().port}`,
    files: Object.fromEntries(
      names.map((name) => {
        const bytes = served.get(`/${name}`);
        return [
          name,
          { sha256: createHash("sha256").update(bytes).digest("hex"), bytes: bytes.length },
        ];
      }),
    ),
  };
}

function installedRelease(directory, { withSpeech }) {
  const install = path.join(directory, "opt");
  const release = path.join(install, "releases", "2026-12-24-abc123def");
  const modules = path.join(release, "node_modules");
  const packageRoot = path.join(modules, "@himawari-agent", "platform-node");
  const speech = path.join(packageRoot, "dist", "speech");
  mkdirSync(withSpeech ? speech : packageRoot, { recursive: true });
  writeFileSync(path.join(packageRoot, "package.json"), '{"type":"module"}');
  if (withSpeech) {
    const source = path.join(repository, "packages/platform-node/src/speech");
    for (const name of readdirSync(source))
      writeFileSync(
        path.join(speech, name.replace(/\.ts$/u, ".js")),
        ts.transpileModule(readFileSync(path.join(source, name), "utf8"), {
          compilerOptions: {
            module: ts.ModuleKind.ESNext,
            target: ts.ScriptTarget.ES2024,
            rewriteRelativeImportExtensions: true,
          },
        }).outputText,
      );
    mkdirSync(path.join(modules, "@moq"));
    symlinkSync(path.join(repository, "node_modules/@moq/libav"), path.join(modules, "@moq/libav"));
    symlinkSync(
      path.join(repository, "node_modules/onnxruntime-node"),
      path.join(modules, "onnxruntime-node"),
    );
  }
  const unit = path.join(directory, "himawari-prod.service");
  writeFileSync(unit, `[Service]\nExecStart=node --prefix ${release} --config x\n`);
  return { install, unit };
}

function mirrorOfMain(directory) {
  const mirror = path.join(directory, "mirror");
  for (const file of [
    "scripts/operations/speech-probe.mjs",
    "test/fixtures/speech/low-then-high.m4a",
  ])
    cpSync(path.join(repository, file), path.join(mirror, file));
  const git = (...args) =>
    expect(
      spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-C", mirror, ...args]).status,
    ).toBe(0);
  git("init", "--quiet", "--initial-branch=main");
  git("add", ".");
  git("commit", "--quiet", "-m", "main");
  return mirror;
}

function speechEnvironment(directory, release) {
  const runuser = path.join(directory, "runuser");
  writeFileSync(
    runuser,
    `#!/bin/bash\necho "runuser $1 $2" >> ${JSON.stringify(path.join(directory, "calls"))}\nshift 3\nexec "$@"\n`,
  );
  chmodSync(runuser, 0o755);
  mkdirSync(path.join(directory, "data", "state"), { recursive: true });
  return {
    HIMAWARI_OPS_INSTALL_ROOT: release.install,
    HIMAWARI_OPS_UNIT_PATH: release.unit,
    HIMAWARI_OPS_RUNUSER: runuser,
    HIMAWARI_OPS_STATE_ROOT: path.join(directory, "data"),
    HIMAWARI_OPS_MIRROR: mirrorOfMain(directory),
  };
}

const lines = (stdout, name) =>
  stdout
    .split("\n")
    .filter((line) => line.startsWith(`OPS_SPEECH ${name} `))
    .map((line) => JSON.parse(line.slice(`OPS_SPEECH ${name} `.length)));

describe("[ADR-0388] 上线后在生产机上读回聊天软件和语音转文字", () => {
  it("speech-probe 用正在跑的版本、以服务自己的账号转样音，报出毫秒数、内存和转出来的字", async () => {
    const directory = temporary();
    const environment = speechEnvironment(
      directory,
      installedRelease(directory, { withSpeech: true }),
    );
    const { stdout, stderr, status } = await run("speech-probe", directory, {
      ...environment,
      HIMAWARI_OPS_SPEECH_SOURCE: JSON.stringify(await modelSource()),
    });
    expect(stderr).toBe("");
    expect(status, stdout).toBe(0);
    for (const name of ["first_message", "next_message", "model_load"])
      expect(lines(stdout, name)).toEqual([{ ms: expect.any(Number) }]);
    expect(lines(stdout, "clip")).toEqual([
      { name: "zh.wav", seconds: 3, ms: expect.any(Number), text: "低" },
      { name: "ja.wav", seconds: 3, ms: expect.any(Number), text: "高" },
      { name: "en.wav", seconds: 3, ms: expect.any(Number), text: "低" },
      { name: "all_joined", seconds: 9, ms: expect.any(Number), text: expect.any(String) },
    ]);
    expect(lines(stdout, "memory")[0].peak_mb).toBeGreaterThan(0);
    expect(readFileSync(path.join(directory, "calls"), "utf8")).toBe("runuser -u himawari-prod\n");
    expect(existsSync(path.join(directory, "data/state/models/tones/model.int8.onnx"))).toBe(true);
  });

  it("正在跑的版本里没有语音转文字时，speech-probe 直说，不下载也不运行", async () => {
    const directory = temporary();
    const environment = speechEnvironment(
      directory,
      installedRelease(directory, { withSpeech: false }),
    );
    const { stderr, status } = await run("speech-probe", directory, environment);
    expect(status).toBe(70);
    expect(stderr).toContain("OPS_REFUSED SPEECH_PROBE_NOT_IN_RELEASE");
    expect(existsSync(path.join(directory, "calls"))).toBe(false);
  });

  it("chat-apps 只数条数和送达结果，不印出消息编号和内容编号", async () => {
    const directory = temporary();
    const file = path.join(directory, "product.sqlite");
    const database = new DatabaseSync(file);
    database.exec(`
      CREATE TABLE chat_app_connections (app TEXT, status TEXT, state_ref TEXT, connected_at TEXT, updated_at TEXT);
      CREATE TABLE chat_app_messages (app TEXT, external_id TEXT, status TEXT, content_ref TEXT, received_at TEXT);
      CREATE TABLE chat_app_turns (run_id TEXT, app TEXT);
      CREATE TABLE chat_app_deliveries (run_id TEXT, kind TEXT, subject TEXT, state TEXT, reason_code TEXT, updated_at TEXT);
      INSERT INTO chat_app_connections VALUES ('line', 'connected', 'secret-state', '2026-12-25T00:00:00.000Z', '2026-12-25T00:00:00.000Z');
      INSERT INTO chat_app_messages VALUES
        ('line', 'secret-1', 'answered', 'secret-content', '2026-12-25T01:00:00.000Z'),
        ('line', 'secret-2', 'answered', NULL, '2026-12-25T02:00:00.000Z'),
        ('line', 'secret-3', 'answered', NULL, '2026-12-26T02:00:00.000Z');
      INSERT INTO chat_app_turns VALUES ('secret-run', 'line');
      INSERT INTO chat_app_deliveries VALUES ('secret-run', 'answer', 'secret-subject', 'sent', NULL, '2026-12-25T01:00:09.000Z');
    `);
    database.close();
    const { stdout, status } = await run("chat-apps", directory, {
      HIMAWARI_OPS_DATABASE: file,
    });
    expect(status).toBe(0);
    expect(stdout).toContain(
      'OPS_CHAT_APPS received_by_utc_day {"app":"line","day":"2026-12-25","status":"answered","messages":2}',
    );
    expect(stdout).toContain(
      'OPS_CHAT_APPS received_by_utc_day {"app":"line","day":"2026-12-26","status":"answered","messages":1}',
    );
    expect(stdout).toContain(
      'OPS_CHAT_APPS deliveries {"app":"line","kind":"answer","state":"sent","reason_code":null,"n":1,"last_at":"2026-12-25T01:00:09.000Z"}',
    );
    expect(stdout).not.toContain("secret");
  });

  it("库里还没有聊天软件的表时，chat-apps 报错误原文，不说成 0 条", async () => {
    const directory = temporary();
    const file = path.join(directory, "product.sqlite");
    new DatabaseSync(file).close();
    const { stdout } = await run("chat-apps", directory, { HIMAWARI_OPS_DATABASE: file });
    expect(stdout).toContain(
      "OPS_CHAT_APPS received_by_utc_day ERROR no such table: chat_app_messages",
    );
    expect(stdout).not.toContain("rows=0");
  });

  it("[ADR-0450] app-tools 只列工具名、应用的标注和判断，不印出别的状态记录", async () => {
    const directory = temporary();
    const file = path.join(directory, "product.sqlite");
    const database = new DatabaseSync(file);
    database.exec("CREATE TABLE product_state_records (key TEXT, value_json TEXT)");
    const insert = database.prepare("INSERT INTO product_state_records VALUES (?, ?)");
    for (const [key, value] of [
      [
        "app-tool-reading:1",
        {
          app: "trips",
          tool: "find",
          label: "nothing",
          reading: "look",
          confidence: 970,
          x: "secret",
        },
      ],
      ["app-tools-listed:trips", { app: "trips", labels: { find: "nothing" }, x: "secret" }],
      ["app-tool-agreed:1", { app: "trips", tool: "query" }],
      ["app-tool-words:1", { app: "trips", tool: "book", words: { action: { zh: "订一张票" } } }],
      ["app-thing-names:trips", { ref: "secret" }],
      ["something-else:1", { app: "secret" }],
    ])
      insert.run(key, JSON.stringify(value));
    database.close();
    const { stdout, status } = await run("app-tools", directory, { HIMAWARI_OPS_DATABASE: file });
    expect(status).toBe(0);
    expect(stdout).toContain(
      'OPS_APP_TOOLS read {"app":"trips","label":"nothing","reading":"look","tool":"find","confidence":970}',
    );
    expect(stdout).toContain('OPS_APP_TOOLS listed {"app":"trips","labels":{"find":"nothing"}}');
    expect(stdout).toContain('OPS_APP_TOOLS agreed {"app":"trips","tool":"query"}');
    expect(stdout).toContain(
      'OPS_APP_TOOLS words {"app":"trips","tool":"book","words":{"action":{"zh":"订一张票"}}}',
    );
    expect(stdout).not.toContain("secret");
  });
});
