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
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

const repository = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const probe = "scripts/operations/cloud-voice-probe.mjs";
const KEY = "magpie-key-for-this-test";
const VENDOR_KEY = "vendor-key-for-this-test";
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

async function voiceService(answer) {
  const asked = [];
  const server = createServer((request, response) => {
    const parts = [];
    request.on("data", (part) => parts.push(part));
    request.on("end", () => {
      asked.push({
        url: request.url,
        key: request.headers.authorization,
        body: JSON.parse(Buffer.concat(parts).toString("utf8")),
      });
      answer(response, asked.at(-1).body);
    });
  });
  servers.push(server);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { asked, baseUrl: `http://127.0.0.1:${server.address().port}/v1` };
}

function machine(baseUrl, { withSpeech, connected = true }) {
  const directory = mkdtempSync(path.join(tmpdir(), "cloud-voice-"));
  directories.push(directory);
  const mirror = path.join(directory, "mirror");
  mkdirSync(path.join(mirror, path.dirname(probe)), { recursive: true });
  copyFileSync(path.join(repository, probe), path.join(mirror, probe));
  git(mirror, "init", "-q", "-b", "main");
  git(mirror, "add", ".");
  git(mirror, "commit", "-q", "-m", "main");
  const secrets = path.join(directory, "data/state/secrets");
  mkdirSync(secrets, { recursive: true });
  writeFileSync(path.join(secrets, "gateway-key.v1"), `${KEY}\n`);
  const config = path.join(directory, "config.json");
  writeFileSync(
    config,
    JSON.stringify({
      modelDescriptors: [
        { ref: "main", role: "primary", provider: "magpie", baseUrl, secretRef: "gateway-key" },
      ],
      secretReferences: [{ ref: "gateway-key", version: "v1", purpose: "model-provider" }],
      ...(withSpeech
        ? {
            speech: {
              adapter: "dashscope-qwen-tts",
              magpieModelRef: "main",
              provider: "voices",
              model: "voice-model",
              voice: "Someone",
              languageType: "Chinese",
            },
          }
        : {}),
    }),
  );
  const runuser = path.join(directory, "runuser");
  writeFileSync(runuser, '#!/bin/bash\nshift 3\nexec "$@"\n');
  chmodSync(runuser, 0o755);
  const systemctl = path.join(directory, "systemctl");
  writeFileSync(
    systemctl,
    `#!/bin/bash\ncase "$*" in\n*ExecStart*) echo "ExecStart={ path=/bin/true ; }" ;;\n*"-p User"*) echo "User=root" ;;\n*Environment*) echo "Environment=XDG_CONFIG_HOME=${directory}" ;;\nesac\n`,
  );
  chmodSync(systemctl, 0o755);
  mkdirSync(path.join(directory, "magpie"));
  writeFileSync(
    path.join(directory, "magpie/providers.json"),
    JSON.stringify({
      providers: [
        ...(connected
          ? [
              {
                id: "voices",
                preset: "voices",
                chat: "https://voices.example/v1",
                key: VENDOR_KEY,
                fast: true,
              },
            ]
          : []),
        { id: "plan", chat: "https://plan.example/v1", keys: [VENDOR_KEY, VENDOR_KEY] },
      ],
    }),
  );
  const publicKey = path.join(directory, "public.pem");
  writeFileSync(publicKey, "public\n");
  return {
    ...process.env,
    HIMAWARI_OPS_PUBLIC_KEY: publicKey,
    HIMAWARI_OPS_RUNUSER: runuser,
    HIMAWARI_OPS_SYSTEMCTL: systemctl,
    HIMAWARI_OPS_NODE: process.execPath,
    HIMAWARI_OPS_MIRROR: mirror,
    HIMAWARI_OPS_CONFIG: config,
    HIMAWARI_OPS_STATE_ROOT: path.join(directory, "data"),
  };
}

async function run(environment) {
  const child = spawn(
    "bash",
    [path.join(repository, "scripts/operations/production-ops.sh"), "cloud-voice-probe"],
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
    .filter((line) => line.startsWith(`OPS_SPEECH ${name} `))
    .map((line) => JSON.parse(line.slice(`OPS_SPEECH ${name} `.length)));

function speaks(response) {
  const sound = Buffer.alloc(24_000);
  for (let index = 0; index < sound.length; index += 2) sound.writeInt16LE(16_384, index);
  const event = (data) => `id:1\nevent:result\ndata:${JSON.stringify(data)}\n\n`;
  response.writeHead(200, { "content-type": "text/event-stream" });
  for (const half of [sound.subarray(0, 12_000), sound.subarray(12_000)])
    response.write(event({ output: { audio: { data: half.toString("base64") } } }));
  response.end(event({ output: { audio: { data: "", url: "https://example.invalid/all.wav" } } }));
}

describe("[ADR-0439] 在生产机上量云端声音多久出第一声", () => {
  it("照正在用的配置念完编好的句子，报出第一声和声音长短，不打印钥匙", async () => {
    const { asked, baseUrl } = await voiceService(speaks);
    const { stdout, stderr, status } = await run(machine(baseUrl, { withSpeech: true }));
    expect(stderr).toBe("");
    expect(status, stdout).toBe(0);
    const serving = asked.filter(({ body }) => body.model === "voice-model");
    const newcomers = asked.filter(({ body }) => body.model !== "voice-model");
    expect(serving.length).toBeGreaterThanOrEqual(10);
    expect(newcomers).toHaveLength(serving.length * 2);
    for (const { key } of asked) expect(key).toBe(`Bearer ${KEY}`);
    for (const { url, body } of newcomers) {
      expect(url).toBe("/v1/magpie/native/voices/api/v1/services/audio/tts/SpeechSynthesizer");
      expect(body.input).toMatchObject({ format: "pcm", sample_rate: 24_000 });
    }
    for (const { url, body } of serving) {
      expect(url).toBe(
        "/v1/magpie/native/voices/api/v1/services/aigc/multimodal-generation/generation",
      );
      expect(body).toMatchObject({
        model: "voice-model",
        input: { voice: "Someone", language_type: "Chinese" },
      });
    }
    expect(lines(stdout, "cloud_sentence")).toHaveLength(asked.length);
    for (const sentence of lines(stdout, "cloud_sentence"))
      expect(sentence).toMatchObject({
        status: 200,
        firstMs: expect.any(Number),
        seconds: 0.5,
        pieces: 2,
        header: false,
        loudest: 0.5,
      });
    expect(lines(stdout, "cloud_first_sound")).toEqual(
      Array.from({ length: 3 }, () => ({
        sentences: serving.length,
        medianMs: expect.any(Number),
        ninetiethMs: expect.any(Number),
      })),
    );
    expect(stdout).not.toContain(KEY);
  });

  it("新来的声音念不了，照样报出现在这个的成绩，这次算成", async () => {
    const { baseUrl } = await voiceService((response, body) =>
      body.model === "voice-model"
        ? speaks(response)
        : response.writeHead(400).end('{"code":"ModelNotFound"}'),
    );
    const { stdout, status } = await run(machine(baseUrl, { withSpeech: true }));
    expect(status).toBe(0);
    expect(lines(stdout, "cloud_first_sound").map(({ sentences }) => sentences)).toEqual([
      10, 0, 0,
    ]);
    expect(stdout).toContain("ModelNotFound");
  });

  it("正在用的声音被服务方拒绝，写出它怎么答的，照样去量新来的，这次算成", async () => {
    const { asked, baseUrl } = await voiceService((response, body) =>
      body.model === "voice-model"
        ? response.writeHead(403).end('{"code":"AllocationQuota.FreeTierOnly"}')
        : speaks(response),
    );
    const { stdout, stderr, status } = await run(machine(baseUrl, { withSpeech: true }));
    expect(status, stderr).toBe(0);
    expect(asked.filter(({ body }) => body.model === "voice-model")).toHaveLength(1);
    expect(lines(stdout, "cloud_sentence")[0]).toMatchObject({
      status: 403,
      error: expect.stringContaining("AllocationQuota.FreeTierOnly"),
    });
    expect(lines(stdout, "cloud_first_sound").map(({ sentences }) => sentences)).toEqual([
      0, 10, 10,
    ]);
  });

  it("反向：服务方答应了却没有声音，这次算没成", async () => {
    const { baseUrl } = await voiceService((response) =>
      response.writeHead(200, { "content-type": "text/event-stream" }).end(),
    );
    const { stderr, status } = await run(machine(baseUrl, { withSpeech: true }));
    expect(status).toBe(70);
    expect(stderr).toContain("OPS_REFUSED CLOUD_VOICE_SILENT");
  });

  it("中转里没接这一家，列出接了哪几家、不打印钥匙，也不去念", async () => {
    const { asked, baseUrl } = await voiceService(speaks);
    const { stdout, stderr, status } = await run(
      machine(baseUrl, { withSpeech: true, connected: false }),
    );
    expect(status, stderr).toBe(0);
    expect(asked).toEqual([]);
    expect(lines(stdout, "gateway_provider")).toEqual([
      { id: "plan", preset: null, host: "plan.example", keys: 2, flags: [] },
    ]);
    expect(lines(stdout, "gateway_lacks")).toEqual([{ provider: "voices" }]);
    expect(stdout + stderr).not.toContain(VENDOR_KEY);
  });

  it("反向：没配声音就直说，不去问", async () => {
    const { asked, baseUrl } = await voiceService(speaks);
    const { stderr, status } = await run(machine(baseUrl, { withSpeech: false }));
    expect(status).toBe(70);
    expect(stderr).toContain("OPS_REFUSED CLOUD_VOICE_NOT_CONFIGURED");
    expect(asked).toEqual([]);
  });

  it("工作流里能选它", () => {
    expect(
      readFileSync(path.join(repository, ".github/workflows/production-ops.yml"), "utf8"),
    ).toMatch(/^ {10}- cloud-voice-probe$/mu);
  });
});
