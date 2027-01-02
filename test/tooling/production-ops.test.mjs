import { spawn, spawnSync } from "node:child_process";
import { createHash, generateKeyPairSync } from "node:crypto";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { createServer as createHttpServer } from "node:http";
import { createServer } from "node:net";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { text } from "node:stream/consumers";
import { runInNewContext } from "node:vm";
import { gzipSync } from "node:zlib";
import { afterEach, describe, expect, it } from "vitest";
import { parse } from "yaml";
import {
  PI_CONTAINER_RUNNER_INPUT_VARIABLE,
  piContainerRunnerInputSchema,
} from "../../packages/execution-contracts/src/pi-container-runner-v1.ts";
import { parseProductConfiguration } from "../../packages/platform-node/src/strict-configuration.ts";
import { validateLiveRequest } from "../../packages/runtime-sandbox/computer-image/himawari-browser.mjs";
import {
  execRequest,
  liveRequest,
} from "../../packages/runtime-sandbox/src/user-computer/manager.ts";
import { installedLibrary } from "../../scripts/install-node-runtime.mjs";
import { browserAt, ITS_PICTURE } from "../../scripts/operations/browser-walk/browser-at.mjs";
import { directConfiguration } from "../../scripts/operations/connection-trial.mjs";

const operations = path.resolve(import.meta.dirname, "../../scripts/operations");
const script = path.join(operations, "production-ops.sh");
const opener = path.join(operations, "open-ops-diagnostics.sh");
const directories = [];

function releaseKnows(release, ...commands) {
  const dist = path.join(release, "node_modules", "@himawari-agent", "admin-cli", "dist");
  mkdirSync(dist, { recursive: true });
  writeFileSync(
    path.join(dist, "data-command.js"),
    commands.map((command) => `export const known = ${JSON.stringify(command)};\n`).join(""),
  );
}

function temporary() {
  const directory = mkdtempSync(path.join(os.tmpdir(), "production-ops-"));
  directories.push(directory);
  return directory;
}

afterEach(() => {
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

function keys(directory) {
  const privateKey = path.join(directory, "private.pem");
  const publicKey = path.join(directory, "public.pem");
  expect(
    spawnSync("openssl", [
      "genpkey",
      "-algorithm",
      "RSA",
      "-pkeyopt",
      "rsa_keygen_bits:2048",
      "-out",
      privateKey,
    ]).status,
  ).toBe(0);
  expect(
    spawnSync("openssl", ["pkey", "-in", privateKey, "-pubout", "-out", publicKey]).status,
  ).toBe(0);
  return { privateKey, publicKey };
}

function fakes(directory) {
  const bin = path.join(directory, "bin");
  mkdirSync(bin, { recursive: true });
  const log = path.join(directory, "calls");
  writeFileSync(
    path.join(bin, "systemctl"),
    `#!/bin/bash\necho "systemctl $*" >> ${JSON.stringify(log)}\ncase "$1" in\n  show) echo "ActiveState=active"; echo "SubState=running" ;;\n  is-active) echo active ;;\n  restart) ;;\nesac\n`,
  );
  writeFileSync(
    path.join(bin, "journalctl"),
    `#!/bin/bash\necho 'owner said: my secret dinner plans {"event":"device.stream_opened","lastDrop":"silent"}'\necho '{"event":"device.stream_closed","code":"RUN_STUCK"}'\n`,
  );
  writeFileSync(
    path.join(bin, "curl"),
    `#!/bin/bash\necho "curl $*" >> ${JSON.stringify(log)}\nprintf 'connect=0.01 tls=0.02 first=0.05 code=200'\n`,
  );
  chmodSync(path.join(bin, "systemctl"), 0o755);
  chmodSync(path.join(bin, "journalctl"), 0o755);
  writeFileSync(
    path.join(bin, "ping"),
    '#!/bin/bash\n[[ " $* " == *" -s 1472 "* ]] && exit 1\nexit 0\n',
  );
  chmodSync(path.join(bin, "curl"), 0o755);
  chmodSync(path.join(bin, "ping"), 0o755);
  return { bin, log };
}

function mirrorOfMain(directory) {
  const mirror = path.join(directory, "mirror");
  const repository = path.resolve(operations, "../..");
  for (const part of [
    "scripts/operations/heartbeat",
    "scripts/operations/testflight-daily",
    "scripts/delivery-mode/instances/andy-production.json",
    "scripts/voice-front/front.json",
    "scripts/phone-line",
    "scripts/operations/backup",
    "scripts/operations/computers/settings.json",
    "packages/testing/src/device-test-client.ts",
    "packages/testing/src/passkey-authenticator.ts",
    "scripts/operations/connection-trial.mjs",
  ])
    cpSync(path.join(repository, part), path.join(mirror, part), {
      recursive: true,
    });
  const git = (...args) =>
    expect(
      spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-C", mirror, ...args]).status,
    ).toBe(0);
  git("init", "--quiet", "--initial-branch=main");
  git("add", ".");
  git("commit", "--quiet", "-m", "main");
  rmSync(path.join(mirror, "scripts"), { recursive: true });
  return mirror;
}

function run(action, directory, extra = {}, input = "") {
  const { bin } = fakes(directory);
  const { publicKey, privateKey } = keys(directory);
  const child = spawnSync("bash", [script, action], {
    encoding: "utf8",
    input,
    env: {
      PATH: process.env.PATH,
      HIMAWARI_OPS_PUBLIC_KEY: publicKey,
      HIMAWARI_OPS_SYSTEMCTL: path.join(bin, "systemctl"),
      HIMAWARI_OPS_JOURNALCTL: path.join(bin, "journalctl"),
      HIMAWARI_OPS_NODE: path.join(directory, "no-node"),
      HIMAWARI_OPS_START_WAIT: "4",
      ...extra,
    },
  });
  return { child, privateKey };
}

function fakeComputers(directory, { leak = false, browserDataInMain = false } = {}) {
  const socketPath = path.join(directory, "computers.sock");
  const files = new Map();
  const seen = [];
  const reply = (result) => ({
    ok: true,
    result: {
      exitCode: result.exitCode ?? 0,
      stdout: Buffer.from(result.stdout ?? "").toString("base64"),
      stderr: "",
      truncated: false,
    },
  });
  const handle = ({ ownerId, argv, stdin, allowedDomains, runtime, computer }) => {
    seen.push({ ownerId, argv, allowedDomains, runtime, computer });
    const script = argv[2] ?? "";
    if (allowedDomains?.includes("*") && computer !== "browser")
      return { ok: false, error: { code: "COMPUTER_REQUEST_INVALID", detail: "allowedDomains" } };
    if (computer === "browser" && argv[0] !== "himawari-browser")
      return { ok: false, error: { code: "COMPUTER_REQUEST_INVALID", detail: "browser" } };
    if (argv[0] === "himawari-browser" && computer === "browser") {
      const request = JSON.parse(Buffer.from(stdin, "base64").toString("utf8"));
      const host = new URL(request.url).host;
      const permitted = allowedDomains.includes("*") && host !== "127.0.0.1";
      return reply({
        stdout: JSON.stringify(
          permitted
            ? {
                ok: true,
                page: { url: request.url, title: "Example Domain" },
                text: "Example Domain",
              }
            : { ok: false, error: { code: "BROWSER_SITE_NOT_ALLOWED", detail: host } },
        ),
      });
    }
    if (argv[0] === "sh" && script.includes('> "$HOME/ops-probe.txt"')) {
      files.set(ownerId, argv[4]);
      return reply({ stdout: argv[4] });
    }
    if (argv[0] === "sh" && script.includes("dmesg"))
      return reply({ stdout: "[    0.000000] Starting gVisor...\n4.4.0\n" });
    if (argv[0] === "cat")
      return reply({ stdout: files.get(ownerId) ?? "", exitCode: files.has(ownerId) ? 0 : 1 });
    if (argv[0] === "sh" && script.includes(".himawari/browser"))
      return reply({ exitCode: browserDataInMain ? 1 : 0 });
    if (argv[0] === "sh" && script.includes("test ! -e")) {
      const visible = leak ? [...files.values()].includes(argv[4]) : files.has(ownerId);
      return reply({ exitCode: visible ? 1 : 0 });
    }
    if (argv[0] === "node" && argv[1] === "--input-type=module" && stdin)
      return reply({
        stdout: argv[4]
          .split(",")
          .map((variant) => `${variant} status=200 ms=500 :: TCP_CONNECT+ SSL_CONNECT+`)
          .join("\n"),
      });
    if (argv[0] === "node" && argv[1] === "-e" && runtime)
      return reply({ stdout: spawnSync(process.execPath, argv.slice(1)).stdout.toString("utf8") });
    if (argv[0] === "sh" && script.includes("curl"))
      return reply({
        stdout: allowedDomains?.length ? "http=200\nhttps=200" : "000\n000",
      });
    return { ok: false, error: { code: "COMPUTER_REQUEST_INVALID", detail: argv.join(" ") } };
  };
  const server = createServer((socket) => {
    let buffer = "";
    let watching = false;
    socket.on("data", (chunk) => {
      if (watching) return;
      buffer += chunk.toString("utf8");
      if (!buffer.includes("\n")) return;
      const request = JSON.parse(buffer.split("\n")[0]);
      buffer = "";
      if (request.method === "live") {
        watching = true;
        socket.write(
          `${JSON.stringify({ type: "ready", mode: "view", page: { url: "about:blank" } })}\n`,
        );
        socket.write(
          `${JSON.stringify({ type: "frame", mimeType: "image/jpeg", data: "", width: 390, height: 844, url: "https://www.google.com/" })}\n`,
        );
        socket.on("end", () => socket.end());
        return;
      }
      socket.end(`${JSON.stringify(handle(request.params))}\n`);
    });
  });
  return new Promise((resolve) =>
    server.listen(socketPath, () => resolve({ socketPath, seen, server })),
  );
}

function runAsync(action, directory, extra, input = "") {
  const { bin } = fakes(directory);
  const { publicKey } = keys(directory);
  return new Promise((resolve) => {
    const child = spawn("bash", [script, action], {
      env: {
        PATH: process.env.PATH,
        HIMAWARI_OPS_PUBLIC_KEY: publicKey,
        HIMAWARI_OPS_SYSTEMCTL: path.join(bin, "systemctl"),
        HIMAWARI_OPS_JOURNALCTL: path.join(bin, "journalctl"),
        HIMAWARI_OPS_CURL: path.join(bin, "curl"),
        HIMAWARI_OPS_PING: path.join(bin, "ping"),
        HIMAWARI_OPS_NODE: process.execPath,
        ...extra,
      },
    });
    child.stdin.on("error", () => {});
    child.stdin.end(input);
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    child.on("close", (status) => resolve({ status, stdout, stderr }));
  });
}

describe("production-ops", () => {
  it("prints only content-free names and counts in the clear and seals the journal for the key holder", () => {
    const directory = temporary();
    const group = path.join(directory, "cgroup", "system.slice", "himawari-prod.service");
    mkdirSync(group, { recursive: true });
    writeFileSync(
      path.join(group, "memory.stat"),
      "anon 524288000\nfile 1073741824\nkernel 20971520\nshmem 0\nfile_mapped 1\n",
    );
    writeFileSync(path.join(group, "cgroup.procs"), `${process.pid}\n`);
    const { child, privateKey } = run("diagnose", directory, {
      HIMAWARI_OPS_CGROUP_ROOT: path.join(directory, "cgroup"),
    });
    expect(child.status).toBe(0);
    expect(child.stdout).toContain("OPS_SERVICE himawari-prod.service ActiveState=active");
    expect(child.stdout).toContain(
      "OPS_SERVICE_MEMORY himawari-prod.service anon_mb=500 file_mb=1024 kernel_mb=20 shmem_mb=0 processes_rss_kb=" +
        `${process.pid} `,
    );
    expect(child.stdout).toContain('"event":"device.stream_opened"=1');
    expect(child.stdout).toContain('"code":"RUN_STUCK"=1');
    expect(child.stdout).not.toContain("secret dinner");
    expect(child.stdout).toContain("OPS_DONE");
    const log = path.join(directory, "ops.log");
    writeFileSync(log, child.stdout);
    const opened = spawnSync("bash", [opener, log, privateKey], {
      encoding: "utf8",
    });
    expect(opened.status).toBe(0);
    expect(opened.stdout).toContain("owner said: my secret dinner plans");
  });

  it("seals the retired system instruction from the live config and the latest deploy evidence, never in the clear", () => {
    const directory = temporary();
    const live = path.join(directory, "config.json");
    writeFileSync(live, JSON.stringify({ runPolicy: { version: "v2" } }));
    mkdirSync(path.join(directory, "state", "first-20261203-evidence"), { recursive: true });
    writeFileSync(
      path.join(directory, "state", "first-20261203-evidence", "original-config.json"),
      JSON.stringify({ runPolicy: { version: "v1", systemInstruction: "删文件前先问清楚" } }),
    );
    const { child, privateKey } = run("diagnose", directory, {
      HIMAWARI_OPS_NODE: process.execPath,
      HIMAWARI_OPS_CONFIG: live,
      HIMAWARI_OPS_STATE_ROOT: path.join(directory, "state"),
    });
    expect(child.status).toBe(0);
    expect(child.stdout).not.toContain("删文件前先问清楚");
    const log = path.join(directory, "ops.log");
    writeFileSync(log, child.stdout);
    const opened = spawnSync("bash", [opener, log, privateKey], { encoding: "utf8" });
    expect(opened.status).toBe(0);
    const section = opened.stdout.slice(
      opened.stdout.indexOf("== retired runPolicy.systemInstruction"),
    );
    expect(section).toContain(`-- ${live}\nabsent`);
    expect(section).toContain('original-config.json\n"删文件前先问清楚"');
  });

  it("reaches past newer deploy copies that already lack the retired instruction to the last copy that still has it", () => {
    const directory = temporary();
    const live = path.join(directory, "config.json");
    writeFileSync(live, JSON.stringify({ runPolicy: { version: "v9" } }));
    const copy = (name, runPolicy, seconds) => {
      const folder = path.join(directory, "state", name);
      mkdirSync(folder, { recursive: true });
      const file = path.join(folder, "original-config.json");
      writeFileSync(file, JSON.stringify({ runPolicy }));
      utimesSync(file, seconds, seconds);
      return file;
    };
    const kept = copy(
      "first-20261203-evidence",
      { systemInstruction: "删文件前先问清楚" },
      1_000_000,
    );
    for (let index = 0; index < 7; index += 1)
      copy(`later${index}-20261206-evidence`, { version: `v${index}` }, 2_000_000 + index);
    const { child, privateKey } = run("diagnose", directory, {
      HIMAWARI_OPS_NODE: process.execPath,
      HIMAWARI_OPS_CONFIG: live,
      HIMAWARI_OPS_STATE_ROOT: path.join(directory, "state"),
    });
    expect(child.status).toBe(0);
    expect(child.stdout).not.toContain("删文件前先问清楚");
    const log = path.join(directory, "ops.log");
    writeFileSync(log, child.stdout);
    const opened = spawnSync("bash", [opener, log, privateKey], { encoding: "utf8" });
    expect(opened.status).toBe(0);
    const section = opened.stdout.slice(
      opened.stdout.indexOf("== retired runPolicy.systemInstruction"),
    );
    expect(section).toContain(`-- ${kept}\n"删文件前先问清楚"`);
  });

  it("seals who runs each busy process, what started it, the timers and the logins", async () => {
    const directory = temporary();
    const journal = path.join(directory, "journal");
    writeFileSync(
      journal,
      `#!/bin/bash\necho "Accepted publickey for andy from 203.0.113.9 port 50122 ssh2: ED25519 SHA256:abc"\necho "Accepted publickey for andy from 203.0.113.9 port 50123 ssh2: ED25519 SHA256:abc"\necho "Invalid user admin from 198.51.100.4 port 4242"\n`,
    );
    chmodSync(journal, 0o755);
    const busy = spawn(process.execPath, ["-e", "for(;;){}", "himawari-busy-marker"], {
      stdio: "ignore",
    });
    try {
      await new Promise((resolve) => setTimeout(resolve, 1500));
      const { child, privateKey } = run("diagnose", directory, {
        HIMAWARI_OPS_JOURNALCTL: journal,
        HIMAWARI_OPS_DOCKER: path.join(directory, "no-docker"),
      });
      expect(child.status).toBe(0);
      expect(child.stdout).not.toContain("203.0.113.9");
      expect(child.stdout).not.toContain("himawari-busy-marker");
      const log = path.join(directory, "ops.log");
      writeFileSync(log, child.stdout);
      const opened = spawnSync("bash", [opener, log, privateKey], { encoding: "utf8" });
      expect(opened.status).toBe(0);
      expect(opened.stdout).toContain(`-- pid ${busy.pid}`);
      expect(opened.stdout).toMatch(new RegExp(`${busy.pid} .*himawari-busy-marker`));
      expect(opened.stdout).toContain("== timers");
      expect(opened.stdout).toContain("== stress tools in the package logs");
      expect(opened.stdout).toMatch(/2 accepted andy 203\.0\.113\.9 publickey ED25519 SHA256:abc/);
      expect(opened.stdout).toContain("failed or invalid user attempts in 30 days: 1");
    } finally {
      busy.kill("SIGKILL");
    }
  });

  it("names which model each recent call used and what the configured models allow, without their secrets", () => {
    const directory = temporary();
    const database = path.join(directory, "product.sqlite");
    const seeded = spawnSync(
      process.execPath,
      [
        "--no-warnings",
        "-e",
        `const { DatabaseSync } = require("node:sqlite");
const db = new DatabaseSync(process.argv[1]);
db.exec("CREATE TABLE runs (id TEXT, thread_id TEXT, status TEXT, created_at TEXT, updated_at TEXT)");
db.exec("CREATE TABLE owner_preferences (model_ref TEXT, thinking_level TEXT, updated_at TEXT)");
db.exec("CREATE TABLE model_invocation_identities (model_ref TEXT, data_classification TEXT, source TEXT, status TEXT, reserved_at TEXT)");
db.exec("CREATE TABLE model_unavailability (model_ref TEXT, provider TEXT, reason TEXT, http_status INTEGER, detail TEXT, found_at TEXT, checked_at TEXT)");
db.prepare("INSERT INTO owner_preferences VALUES (?, ?, ?)").run("kimi-chat", "medium", new Date().toISOString());
db.prepare("INSERT INTO model_unavailability VALUES (?, ?, ?, ?, ?, ?, ?)").run("magpie:opencode-go/glm-5", "opencode-go", "refused", 403, "subscription ended, see https://provider.example/workspace-should-not-print", "2026-12-21T00:00:00.000Z", "2026-12-21T01:00:00.000Z");
db.prepare("INSERT INTO model_invocation_identities VALUES (?, ?, ?, ?, ?)").run("kimi-chat", "private", "agent-stream", "settled", new Date().toISOString());`,
        database,
      ],
      { encoding: "utf8" },
    );
    expect(seeded.status).toBe(0);
    const config = path.join(directory, "config.json");
    writeFileSync(
      config,
      JSON.stringify({
        modelDescriptors: [
          {
            ref: "kimi-chat",
            role: "primary",
            provider: "magpie",
            model: "kimi",
            secretRef: "magpie-token-value-should-not-print",
          },
        ],
        runPolicy: {
          publicSearch: {
            providers: ["exa-public"],
            providerSecrets: { deepseek: "web-secret-should-not-print" },
          },
        },
      }),
    );
    const { child } = run("diagnose", directory, {
      HIMAWARI_OPS_NODE: process.execPath,
      HIMAWARI_OPS_DATABASE: database,
      HIMAWARI_OPS_CONFIG: config,
    });
    expect(child.status).toBe(0);
    expect(child.stdout).toContain('OPS_OWNER_MODEL [{"model_ref":"kimi-chat"');
    expect(child.stdout).toContain(
      'OPS_MODEL_UNAVAILABLE [{"model_ref":"magpie:opencode-go/glm-5","provider":"opencode-go","reason":"refused","http_status":403,"found_at":"2026-12-21T00:00:00.000Z","checked_at":"2026-12-21T01:00:00.000Z"}]',
    );
    expect(child.stdout).not.toContain("workspace-should-not-print");
    expect(child.stdout).toContain('"model_ref":"kimi-chat","data_classification":"private"');
    expect(child.stdout).toContain(
      'OPS_MODEL_DESCRIPTORS [{"ref":"kimi-chat","role":"primary","provider":"magpie","model":"kimi"}]',
    );
    expect(child.stdout).not.toContain("magpie-token-value-should-not-print");
    expect(child.stdout).toContain(
      'OPS_WEB_ROUTES {"publicSearch":{"providers":["exa-public"]},"publicFetch":null}',
    );
    expect(child.stdout).not.toContain("web-secret-should-not-print");
  });

  it("run-timeline lays out each recent run's events, model calls and tools by milliseconds, without any conversation text", () => {
    const directory = temporary();
    const database = path.join(directory, "product.sqlite");
    const start = Date.now() - 600_000;
    const at = (ms) => new Date(start + ms).toISOString();
    const seeded = spawnSync(
      process.execPath,
      [
        "--no-warnings",
        "-e",
        `const { DatabaseSync } = require("node:sqlite");
const [file, times] = [process.argv[1], JSON.parse(process.argv[2])];
const db = new DatabaseSync(file);
db.exec("CREATE TABLE runs (id TEXT, thread_id TEXT, status TEXT, created_at TEXT, updated_at TEXT)");
db.exec("CREATE TABLE trace_events (run_id TEXT, sequence INTEGER, event_type TEXT, payload_ref TEXT, occurred_at TEXT, thread_id TEXT DEFAULT 'thread:a')");
db.exec("CREATE TABLE model_usage_observations (run_id TEXT, invocation_id TEXT, purpose TEXT, source TEXT, provider TEXT, model TEXT, input_tokens INTEGER, output_tokens INTEGER, cache_read_tokens INTEGER, occurred_at TEXT)");
db.exec("CREATE TABLE model_invocation_identities (run_id TEXT, sequence INTEGER, model_ref TEXT, authority_lease_id TEXT, reserved_at TEXT, source TEXT, started_at TEXT, settled_at TEXT)");
db.exec("CREATE TABLE tool_call_observations (run_id TEXT, occurred_at TEXT, tool_call_id TEXT, tool TEXT, duration_ms INTEGER)");
db.exec("CREATE TABLE run_first_text_observations (run_id TEXT, first_text_at TEXT)");
db.exec("CREATE TABLE subthreads (status TEXT, created_at TEXT)");
db.exec("CREATE TABLE thread_messages (thread_id TEXT)");
db.exec("CREATE TABLE run_payload_artifacts (run_id TEXT, purpose TEXT, operation_key TEXT, payload_ref TEXT)");
db.exec("CREATE TABLE payloads (ref TEXT, ciphertext BLOB)");
db.exec("CREATE TABLE thread_prompt_bundles (thread_id TEXT, generation INTEGER, origin TEXT, identity_json TEXT, system_prompt_sha256 TEXT, tools_sha256 TEXT, system_prompt_ref TEXT, created_by_run_id TEXT, created_at TEXT, superseded_at TEXT)");
for (const [generation, origin, run, model] of [[1, "new_thread", "run:old", "deepseek-primary"], [2, "model_changed", "run:a", "magpie:opencode-go/deepseek-v4.1-flash"]])
  db.prepare("INSERT INTO thread_prompt_bundles VALUES ('thread:a', ?, ?, ?, ?, ?, 'payload:the dinner system prompt', ?, ?, NULL)").run(generation, origin, JSON.stringify({ modelRef: model, thinkingLevel: "off", answerLocale: "zh-Hans", toolNames: ["tool_one", "tool_two"], compactionId: null, promptCatalogVersion: "c5e15b6a70f1a09b7445c5d8" }), "a".repeat(64), "b".repeat(64), run, times[0]);
for (const [key, ref, size] of [["runtime:run:a:message:p1", "p1", 10], ["runtime:run:a:message:p2", "p2", 30], ["runtime:run:a:tool_result:p3", "p3", 5]]) {
  db.prepare("INSERT INTO run_payload_artifacts VALUES ('run:a', 'trace', ?, ?)").run(key, ref);
  db.prepare("INSERT INTO payloads VALUES (?, ?)").run(ref, new Uint8Array(size));
}
db.exec("INSERT INTO thread_messages VALUES ('thread:a'), ('thread:a')");
db.prepare("INSERT INTO runs VALUES ('run:a', 'thread:a', 'completed', ?, ?)").run(times[0], times[3]);
for (const [sequence, type, time] of [[1, "runtime.model_started", 0], [2, "runtime.model_output", 1], [3, "runtime.model_output", 1], [4, "runtime.tool_intent", 2], [5, "runtime.history_recovered", 2]])
  db.prepare("INSERT INTO trace_events (run_id, sequence, event_type, payload_ref, occurred_at) VALUES ('run:a', ?, ?, 'payload:the owner asked about dinner', ?)").run(sequence, type, times[time]);
db.prepare("INSERT INTO model_usage_observations VALUES ('run:a', 'inv:1', 'chat', 'agent-stream', 'magpie', 'deepseek', 143295, 812, 0, ?)").run(times[1]);
db.prepare("INSERT INTO model_invocation_identities VALUES ('run:a', 1, 'deepseek-primary', 'lease-secret-should-not-print', ?, 'agent-stream', ?, ?)").run(times[0], times[0], times[1]);
db.prepare("INSERT INTO tool_call_observations VALUES ('run:a', ?, 'call_1', 'bash', 1000)").run(times[3]);
db.prepare("INSERT INTO run_first_text_observations VALUES ('run:a', ?)").run(times[3]);
db.prepare("INSERT INTO subthreads VALUES ('open', ?)").run(times[1]);
db.exec("CREATE TABLE model_request_parts (run_id TEXT, invocation_id TEXT, parts TEXT)");
db.prepare("INSERT INTO model_request_parts VALUES ('run:a', 'inv:1', ?)").run(JSON.stringify([
  ["tools", "tool", "bash", 1500, "d1"],
  ["system", "section", "本轮能力", 1800, "d2"],
  ["history", "tool_result", "web_fetch", 90000, "d3"],
  ["history", "owner", "owner-message", 300, "d4"],
  ["material", "memory-snapshot", "dinner?", 4000, "d5"],
]));`,
        database,
        JSON.stringify([at(0), at(1500), at(2500), at(4000)]),
      ],
      { encoding: "utf8" },
    );
    expect(seeded.status).toBe(0);
    const journal = path.join(directory, "timing-journal");
    const timing = JSON.stringify({
      component: "agent-service",
      event: "run.timing",
      runId: "run:a",
      totalMs: 900,
      note: "dinner",
      "recall.find.n": 1,
      "recall.find.ms": 210,
      "recall.find.max": 210,
      "recall.find.at": 160,
      "recall.find.end": 370,
      "run.read.n": 2,
      "run.read.ms": 9,
      "run.read.max": 6,
      "run.read.at": 1,
      "run.read.end": 30,
    });
    writeFileSync(journal, `#!/bin/bash\necho 'not json "event":"run.timing"'\necho '${timing}'\n`);
    chmodSync(journal, 0o755);
    const { child } = run("run-timeline", directory, {
      HIMAWARI_OPS_NODE: process.execPath,
      HIMAWARI_OPS_DATABASE: database,
      HIMAWARI_OPS_JOURNALCTL: journal,
    });
    expect(child.status).toBe(0);
    expect(child.stdout).toContain(
      'OPS_TIMELINE_RUN {"id":"run:a","thread_id":"thread:a","status":"completed"',
    );
    expect(child.stdout).toContain(
      'OPS_TIMELINE_SPANS {"id":"run:a","total":900,"spans":[["run.read",2,9,6,1,30],["recall.find",1,210,210,160,370]]}',
    );
    expect(child.stdout).not.toContain("OPS_TIMELINE_WINDOW");
    expect(child.stdout).toContain('"total_ms":4000');
    expect(child.stdout).toContain(
      'OPS_TIMELINE_EVENTS [["runtime.model_started",1,0,0],["runtime.model_output",2,1500,1500],["runtime.tool_intent",1,2500,2500],["runtime.history_recovered",1,2500,2500]]',
    );
    expect(child.stdout).toContain(
      '"input_tokens":143295,"output_tokens":812,"cache_read_tokens":0,"occurred_at_ms":1500',
    );
    expect(child.stdout).toContain(
      'OPS_TIMELINE_SUBTHREADS [{"status":"open","created_at_ms":1500}]',
    );
    expect(child.stdout).toContain(
      'OPS_TIMELINE_PAYLOADS [{"purpose":"trace","kind":"message","n":2,"bytes":40,"max_bytes":30},{"purpose":"trace","kind":"tool_result","n":1,"bytes":5,"max_bytes":5}]',
    );
    expect(child.stdout).toContain(
      'OPS_TIMELINE_THREAD [{"runs":1,"trace_events":5,"messages":2}]',
    );
    expect(child.stdout).toContain(
      'OPS_TIMELINE_PROMPT_BUNDLES [{"generation":2,"origin":"model_changed","created_at_ms":0,"superseded_at_ms":null,"by_this_run":1,"system_sha":"aaaaaaaaaaaa","tools_sha":"bbbbbbbbbbbb","model_ref":"magpie:opencode-go/deepseek-v4.1-flash","thinking_level":"off","answer_locale":"zh-Hans","tool_count":2,"compacted":0,"catalog":"c5e15b6a70f1"},{"generation":1,"origin":"new_thread"',
    );
    expect(child.stdout).toContain(
      'OPS_TIMELINE_PHASE {"id":"run:a","status":"completed","created_at":"' +
        at(0) +
        '","query_ms":null,"pick_ms":null,"picked_ms":null,"formed_ms":null,"model_ms":0,"request_ms":null,"response_ms":null,"first_text_ms":4000,"answer_ms":null,"total_ms":4000,"tools":1,"tools_before_text":1,"calls_before_text":1,"conversation_recoveries":1,"first_call":[143295,0,812],"before_model":[["agent-stream",0,1500]]}',
    );
    expect(child.stdout).toContain(
      'OPS_CONTEXT_CALLS {"runs":1,"estimated_median":97600,"input_tokens_median":143295,"cache_read_median":0}',
    );
    expect(child.stdout).toContain("OPS_CONTEXT_PART section history mean=90300 median=90300");
    expect(child.stdout).toContain(
      "OPS_CONTEXT_PART name history tool_result web_fetch mean=90000 median=90000",
    );
    expect(child.stdout).toContain(
      "OPS_CONTEXT_PART name system section 本轮能力 mean=1800 median=1800",
    );
    expect(child.stdout).toContain(
      "OPS_CONTEXT_PART name material memory-snapshot other mean=4000 median=4000",
    );
    expect(child.stdout).toContain("OPS_DONE");
    for (const leaked of ["dinner", "lease-secret-should-not-print", "OPS_SEALED"])
      expect(child.stdout).not.toContain(leaked);
  });

  it("run-timeline says when the answer after the last lookup starts, apart from the first sentence", () => {
    const directory = temporary();
    const database = path.join(directory, "product.sqlite");
    const start = Date.now() - 3_600_000;
    const at = (seconds) => new Date(start + seconds * 1000).toISOString();
    const seeded = spawnSync(
      process.execPath,
      [
        "--no-warnings",
        "-e",
        `const { DatabaseSync } = require("node:sqlite");
const [file, rows] = [process.argv[1], JSON.parse(process.argv[2])];
const db = new DatabaseSync(file);
db.exec("CREATE TABLE runs (id TEXT, thread_id TEXT, status TEXT, created_at TEXT, updated_at TEXT)");
db.exec("CREATE TABLE trace_events (run_id TEXT, sequence INTEGER, event_type TEXT, occurred_at TEXT)");
db.exec("CREATE TABLE run_first_text_observations (run_id TEXT, first_text_at TEXT)");
db.exec("CREATE TABLE tool_call_observations (run_id TEXT, tool TEXT, duration_ms INTEGER, occurred_at TEXT)");
db.exec("CREATE TABLE model_usage_observations (run_id TEXT, purpose TEXT, input_tokens INTEGER, cache_read_tokens INTEGER, output_tokens INTEGER, occurred_at TEXT)");
db.exec("CREATE TABLE model_invocation_identities (run_id TEXT, source TEXT, started_at TEXT, settled_at TEXT)");
db.exec("CREATE TABLE run_starts (run_id TEXT, waited_for_run_id TEXT, started_at TEXT)");
db.exec("CREATE TABLE owner_word_receipts (message_id TEXT, job_run_id TEXT, meant TEXT, said_at TEXT, held_at TEXT, heard_at TEXT)");
for (const [message, said, held, heard] of rows.words) db.prepare("INSERT INTO owner_word_receipts VALUES (?, 'run:spoken', 'this_job', ?, ?, ?)").run(message, said, held, heard);
db.prepare("INSERT INTO runs VALUES ('run:spoken', 't', 'completed', ?, ?)").run(rows.start, rows.end);
db.prepare("INSERT INTO run_starts VALUES ('run:spoken', 'run:old-job', ?)").run(rows.began);
db.prepare("INSERT INTO runs VALUES ('run:gave-up', 't', 'cancelled', ?, ?)").run(rows.start, rows.end);
db.prepare("INSERT INTO run_starts VALUES ('run:gave-up', 'run:old-job', NULL)").run();
rows.events.forEach(([type, time], index) => db.prepare("INSERT INTO trace_events VALUES ('run:spoken', ?, ?, ?)").run(index + 1, type, time));
db.prepare("INSERT INTO run_first_text_observations VALUES ('run:spoken', ?)").run(rows.first);
db.prepare("INSERT INTO tool_call_observations VALUES ('run:spoken', 'web_search', 1000, ?)").run(rows.tool);`,
        database,
        JSON.stringify({
          start: at(0),
          began: at(0.75),
          end: at(20),
          first: at(4),
          tool: at(7),
          words: [
            ["message:pink", at(5), null, at(7)],
            ["message:saturday", at(6), at(6), null],
          ],
          events: [
            ["memory.candidates", at(0.2)],
            ["memory.selection", at(0.55)],
            ["runtime.model_started", at(1)],
            ["runtime.provider_observation", at(1)],
            ["runtime.provider_observation", at(3)],
            ["runtime.tool_intent", at(5)],
            ["runtime.tool_result", at(7)],
            ["runtime.provider_observation", at(8)],
            ["runtime.provider_observation", at(11)],
          ],
        }),
      ],
      { encoding: "utf8" },
    );
    expect(seeded.status, seeded.stderr).toBe(0);
    const { child } = run("run-timeline", directory, {
      HIMAWARI_OPS_NODE: process.execPath,
      HIMAWARI_OPS_DATABASE: database,
    });
    expect(child.status, child.stderr).toBe(0);
    const phase = child.stdout
      .split("\n")
      .find((line) => line.startsWith('OPS_TIMELINE_PHASE {"id":"run:spoken"'));
    expect(JSON.parse(phase.slice("OPS_TIMELINE_PHASE ".length))).toMatchObject({
      pick_ms: 350,
      picked_ms: 550,
      first_text_ms: 4000,
      answer_ms: 11_000,
      tools: 1,
      tools_before_text: 0,
      waited_ms: 750,
      waited_for: "run:old-job",
    });
    const gaveUp = child.stdout
      .split("\n")
      .find((line) => line.startsWith('OPS_TIMELINE_PHASE {"id":"run:gave-up"'));
    expect(JSON.parse(gaveUp.slice("OPS_TIMELINE_PHASE ".length))).toMatchObject({
      waited_ms: 20_000,
      waited_for: "run:old-job",
    });
    const words = child.stdout
      .split("\n")
      .filter((line) => line.startsWith("OPS_TIMELINE_WORDS "))
      .map((line) => JSON.parse(line.slice("OPS_TIMELINE_WORDS ".length)));
    expect(words).toMatchObject([
      { message: "message:pink", job: "run:spoken", held: false, heard_ms: 2000 },
      { message: "message:saturday", held: true, heard_ms: null, job_status: "completed" },
    ]);
  });

  it("run-timeline given a start time lists every run in the next three hours with subthread hand-backs and message commits, without any conversation text", () => {
    const directory = temporary();
    const database = path.join(directory, "product.sqlite");
    const seeded = spawnSync(
      process.execPath,
      [
        "--no-warnings",
        "-e",
        `const { DatabaseSync } = require("node:sqlite");
const db = new DatabaseSync(process.argv[1]);
db.exec("CREATE TABLE runs (id TEXT, thread_id TEXT, status TEXT, created_at TEXT, updated_at TEXT)");
db.exec("CREATE TABLE trace_events (run_id TEXT, sequence INTEGER, event_type TEXT, payload_ref TEXT, occurred_at TEXT, thread_id TEXT)");
db.exec("CREATE TABLE subthreads (thread_id TEXT, parent_thread_id TEXT, matter TEXT, opened_by_run_id TEXT, brief_ref TEXT, result_ref TEXT, status TEXT, created_at TEXT, updated_at TEXT)");
db.exec("CREATE TABLE subthread_exchanges (thread_id TEXT, direction TEXT, kind TEXT, text_ref TEXT, created_at TEXT)");
db.exec("CREATE TABLE thread_messages (thread_id TEXT, sequence INTEGER, role TEXT, content_ref TEXT, classification TEXT, committed_at TEXT)");
db.exec("CREATE TABLE payloads (ref TEXT, ciphertext BLOB)");
db.exec("INSERT INTO runs VALUES ('run:before', 'thread:main', 'completed', '2026-12-06T23:00:00.000Z', '2026-12-06T23:01:00.000Z')");
db.exec("INSERT INTO runs VALUES ('run:ask', 'thread:main', 'completed', '2026-12-07T00:05:48.300Z', '2026-12-07T00:06:22.300Z')");
db.exec("INSERT INTO runs VALUES ('run:sub', 'thread:sub', 'completed', '2026-12-07T00:06:00.000Z', '2026-12-07T00:09:00.000Z')");
db.exec("INSERT INTO runs VALUES ('run:after', 'thread:main', 'completed', '2026-12-07T04:00:00.000Z', '2026-12-07T04:01:00.000Z')");
db.exec("INSERT INTO trace_events VALUES ('run:sub', 1, 'runtime.tool_intent', 'payload:guangxi pdf', '2026-12-07T00:07:00.000Z', 'thread:sub')");
db.exec("INSERT INTO subthreads VALUES ('thread:sub', 'thread:main', 'guangxi hotels', 'run:ask', 'payload:brief guangxi', 'payload:result guangxi', 'returned', '2026-12-07T00:06:00.000Z', '2026-12-07T00:09:00.000Z')");
db.exec("INSERT INTO subthread_exchanges VALUES ('thread:sub', 'to_parent', 'result', 'payload:hotels in guilin', '2026-12-07T00:09:00.000Z')");
db.exec("INSERT INTO payloads VALUES ('payload:answer', zeroblob(42))");
db.exec("INSERT INTO thread_messages VALUES ('thread:main', 438, 'agent', 'payload:answer', 'sensitive', '2026-12-07T00:06:22.239Z')");`,
        database,
      ],
      { encoding: "utf8" },
    );
    expect(seeded.status).toBe(0);
    const { child } = run(
      "run-timeline",
      directory,
      { HIMAWARI_OPS_NODE: process.execPath, HIMAWARI_OPS_DATABASE: database },
      "2026-12-07T00:05Z\n",
    );
    expect(child.status).toBe(0);
    expect(child.stdout).toContain(
      'OPS_TIMELINE_WINDOW {"from":"2026-12-07T00:05:00.000Z","to":"2026-12-07T03:05:00.000Z","runs":2}',
    );
    expect(child.stdout).toContain('OPS_TIMELINE_RUN {"id":"run:ask","thread_id":"thread:main"');
    expect(child.stdout).toContain('OPS_TIMELINE_RUN {"id":"run:sub","thread_id":"thread:sub"');
    expect(child.stdout.indexOf("run:ask")).toBeLessThan(child.stdout.indexOf('"id":"run:sub"'));
    expect(child.stdout).not.toContain('"id":"run:before"');
    expect(child.stdout).not.toContain('"id":"run:after"');
    expect(child.stdout).toContain(
      'OPS_TIMELINE_WINDOW_SUBTHREADS [{"thread_id":"thread:sub","parent_thread_id":"thread:main","opened_by_run_id":"run:ask","status":"returned","has_result":1,"created_at":"2026-12-07T00:06:00.000Z","updated_at":"2026-12-07T00:09:00.000Z"}]',
    );
    expect(child.stdout).toContain(
      'OPS_TIMELINE_WINDOW_EXCHANGES [{"thread_id":"thread:sub","direction":"to_parent","kind":"result","created_at":"2026-12-07T00:09:00.000Z"}]',
    );
    expect(child.stdout).toContain(
      'OPS_TIMELINE_WINDOW_MESSAGES [{"thread_id":"thread:main","sequence":438,"role":"agent","classification":"sensitive","committed_at":"2026-12-07T00:06:22.239Z","bytes":42}]',
    );
    for (const leaked of ["guangxi", "guilin", "OPS_SEALED"])
      expect(child.stdout).not.toContain(leaked);
  });

  it("run-timeline given a start time names why each run in the window failed and the model gateway's status, without any conversation text", () => {
    const directory = temporary();
    const journal = path.join(directory, "journalctl-window");
    const asked = path.join(directory, "journal-asks");
    writeFileSync(
      journal,
      `#!/bin/bash
echo "$*" >> ${JSON.stringify(asked)}
case "$*" in
  *magpie*)
    echo "2026/12/10 09:27:03 opencode: opencode-go answered 429 to POST opencode.ai/inference/go/openai/v1/chat/completions; x-opencode-session ses_dad5"
    echo "2026/12/10 09:27:03 gateway: pi's call to group/himawari-main on opencode-go failed: 429 after 1.2s: slow down, owner asked about secret dinner"
    echo "2026/12/10 09:30:00 gateway: routed group/himawari-main to opencode-go"
    ;;
  *)
    echo '{"timestamp":"2026-12-10T09:27:03.100Z","component":"agent-service","event":"model.stream_failed","runId":"run:inbox:abc","code":"PI_MODEL_RATE_LIMITED","message":"owner asked about secret dinner"}'
    echo '{"timestamp":"2026-12-10T09:27:03.200Z","component":"agent-service","event":"model.request_rejected","runId":"run:inbox:abc","status":429,"host":"127.0.0.1:3425"}'
    echo '{"timestamp":"2026-12-10T09:27:04.000Z","component":"agent-service","event":"run.timing","runId":"run:inbox:abc","terminalStatus":"failed","diagnosticCode":"PI_MODEL_ERROR","db.queue.n":3}'
    echo '{"timestamp":"2026-12-10T09:27:05.000Z","component":"agent-service","event":"judgment.unanswered","kind":"recallPick","code":"JUDGMENT_TIMED_OUT","sentAfterMs":612}'
    echo '{"timestamp":"2026-12-10T09:28:00.000Z","component":"agent-service","event":"sqlite.checkpoint","busy":0}'
    ;;
esac
`,
    );
    chmodSync(journal, 0o755);
    const { child } = run(
      "run-timeline",
      directory,
      { HIMAWARI_OPS_JOURNALCTL: journal },
      "2026-12-10T09:20Z\n",
    );
    expect(child.status).toBe(0);
    expect(readFileSync(asked, "utf8")).toContain(
      `--since @${Date.parse("2026-12-10T09:20:00Z") / 1000} --until @${Date.parse("2026-12-10T12:20:00Z") / 1000}`,
    );
    writeFileSync(asked, "");
    const fromTokyo = run(
      "run-timeline",
      directory,
      { HIMAWARI_OPS_JOURNALCTL: journal },
      "2026-12-10T18:20+09:00\n",
    ).child;
    expect(fromTokyo.status).toBe(0);
    expect(readFileSync(asked, "utf8")).toContain(
      `--since @${Date.parse("2026-12-10T09:20:00Z") / 1000} --until @${Date.parse("2026-12-10T12:20:00Z") / 1000}`,
    );
    expect(child.stdout).toContain(
      'OPS_TIMELINE_WINDOW_FAILURE "timestamp":"2026-12-10T09:27:03.100Z" "event":"model.stream_failed" "runId":"run:inbox:abc" "code":"PI_MODEL_RATE_LIMITED"',
    );
    expect(child.stdout).toContain(
      '"event":"model.request_rejected" "runId":"run:inbox:abc" "status":429',
    );
    expect(child.stdout).toContain('"terminalStatus":"failed" "diagnosticCode":"PI_MODEL_ERROR"');
    expect(child.stdout).toContain(
      "OPS_TIMELINE_WINDOW_GATEWAY at=2026/12/10 09:27:03 part=opencode status=429",
    );
    expect(child.stdout).toContain(
      "OPS_TIMELINE_WINDOW_GATEWAY at=2026/12/10 09:27:03 part=gateway status=429",
    );
    expect(child.stdout).toContain(
      '"event":"judgment.unanswered" "kind":"recallPick" "code":"JUDGMENT_TIMED_OUT" "sentAfterMs":612',
    );
    expect(child.stdout).toContain("OPS_TIMELINE_WINDOW_FAILURE_LINES service=4 side=2");
    expect(child.stdout).not.toContain("secret dinner");
    expect(child.stdout).not.toContain("sqlite.checkpoint");
    expect(child.stdout).not.toContain("OPS_SEALED");
  });

  it("[ADR-0426] [ADR-0429] run-timeline lists for seven days which rounds were asked again or had their thinking stopped, without any conversation text", () => {
    const directory = temporary();
    const journal = path.join(directory, "journalctl-answer-help");
    const asked = path.join(directory, "journal-asks");
    const line = (event, more) =>
      JSON.stringify({
        timestamp: "2027-01-01T09:27:03.100Z",
        component: "agent-service",
        event,
        ...more,
      });
    writeFileSync(
      journal,
      `#!/bin/bash
echo "$*" >> ${JSON.stringify(asked)}
cat <<'LINES'
${line("model.other_route_asked", { runId: "run:aaa", modelRef: "magpie:secret-dinner" })}
${line("model.thinking_stopped", { runId: "run:bbb" })}
${line("model.asked_again_with_recall", { runId: "run:call:ccc" })}
${line("run.timing", { runId: "run:ddd", note: "secret dinner" })}
owner said model.thinking_stopped about secret dinner
LINES
`,
    );
    chmodSync(journal, 0o755);
    const { child } = run("run-timeline", directory, { HIMAWARI_OPS_JOURNALCTL: journal });
    expect(child.status).toBe(0);
    expect(readFileSync(asked, "utf8")).toContain("--since 7 days ago");
    expect(child.stdout.match(/^OPS_TIMELINE_ANSWER_HELP .*$/gm)).toEqual([
      "OPS_TIMELINE_ANSWER_HELP at=2027-01-01T09:27:03.100Z what=other_route_asked run=run:aaa",
      "OPS_TIMELINE_ANSWER_HELP at=2027-01-01T09:27:03.100Z what=thinking_stopped run=run:bbb",
      "OPS_TIMELINE_ANSWER_HELP at=2027-01-01T09:27:03.100Z what=asked_again_with_recall run=run:call:ccc",
    ]);
    expect(child.stdout).not.toMatch(/secret.dinner/);
  });

  it("run-timeline refuses a start time that is not a time with its zone", () => {
    const directory = temporary();
    const { child } = run("run-timeline", directory, {}, "2026-12-07; rm -rf /\n");
    expect(child.status).not.toBe(0);
    expect(child.stderr).toContain("OPS_REFUSED TIMELINE_AT_INVALID");
  });

  it("run-steps counts each recent run's tool records, how many can no longer be read and how long the owner's words were, without any conversation text", () => {
    const directory = temporary();
    const database = path.join(directory, "product.sqlite");
    const at = (minutesAgo) => new Date(Date.now() - minutesAgo * 60_000).toISOString();
    const seeded = spawnSync(
      process.execPath,
      [
        "--no-warnings",
        "-e",
        `const { DatabaseSync } = require("node:sqlite");
const [file, times] = [process.argv[1], JSON.parse(process.argv[2])];
const db = new DatabaseSync(file);
db.exec("CREATE TABLE runs (id TEXT, thread_id TEXT, status TEXT, created_at TEXT, updated_at TEXT)");
db.exec("CREATE TABLE trace_events (id TEXT, run_id TEXT, sequence INTEGER, event_type TEXT, payload_ref TEXT, occurred_at TEXT)");
db.exec("CREATE TABLE payloads (ref TEXT, ciphertext BLOB)");
db.exec("CREATE TABLE thread_messages (run_id TEXT, role TEXT, sequence INTEGER, content_ref TEXT)");
db.exec("INSERT INTO payloads VALUES ('payload:asked dinner', x'0102030405')");
db.exec("INSERT INTO thread_messages VALUES ('run:a', 'owner', 7, 'payload:asked dinner')");
db.prepare("INSERT INTO runs VALUES ('run:a', 'thread:main-abcdef', 'completed', ?, ?)").run(times[0], times[0]);
db.prepare("INSERT INTO runs VALUES ('run:old', 'thread:main-abcdef', 'completed', ?, ?)").run(times[1], times[1]);
db.exec("INSERT INTO payloads VALUES ('payload:kept dinner', x'00')");
for (const [sequence, type, ref] of [[1, "runtime.tool_intent", "payload:kept dinner"], [2, "runtime.tool_result", "payload:gone dinner"], [3, "runtime.message", "payload:kept dinner"], [4, "runtime.completed", null]])
  db.prepare("INSERT INTO trace_events VALUES (?, 'run:a', ?, ?, ?, ?)").run("trace:" + "x".repeat(sequence), sequence, type, ref, times[0]);`,
        database,
        JSON.stringify([at(10), at(60 * 120)]),
      ],
      { encoding: "utf8" },
    );
    expect(seeded.status).toBe(0);
    const { child } = run("run-steps", directory, {
      HIMAWARI_OPS_NODE: process.execPath,
      HIMAWARI_OPS_DATABASE: database,
    });
    expect(child.status).toBe(0);
    expect(child.stdout).toContain('"id":"run:a","thread":"abcdef","status":"completed"');
    expect(child.stdout).toContain(
      '"intents":1,"results":1,"messages":1,"unreadable":1,"events":4,"longest_event_id":10,"asked_bytes":5',
    );
    expect(child.stdout).not.toContain("run:old");
    expect(child.stdout).toContain("OPS_DONE");
    expect(child.stdout).not.toContain("dinner");
  });

  it("run-steps lists each recent run's files and the messages that run said, with file names only as hashes", () => {
    const directory = temporary();
    const database = path.join(directory, "product.sqlite");
    const at = (minutesAgo) => new Date(Date.now() - minutesAgo * 60_000).toISOString();
    const seeded = spawnSync(
      process.execPath,
      [
        "--no-warnings",
        "-e",
        `const { DatabaseSync } = require("node:sqlite");
const [file, times] = [process.argv[1], JSON.parse(process.argv[2])];
const db = new DatabaseSync(file);
db.exec("CREATE TABLE runs (id TEXT, thread_id TEXT, status TEXT, created_at TEXT, updated_at TEXT)");
db.exec("CREATE TABLE trace_events (id TEXT, run_id TEXT, sequence INTEGER, event_type TEXT, payload_ref TEXT, occurred_at TEXT)");
db.exec("CREATE TABLE payloads (ref TEXT, ciphertext BLOB)");
db.exec("CREATE TABLE thread_messages (run_id TEXT, thread_id TEXT, role TEXT, sequence INTEGER, content_ref TEXT, internal INTEGER, message_status TEXT, committed_at TEXT)");
db.exec("CREATE TABLE thread_artifacts (run_id TEXT, thread_id TEXT, tool_call_id TEXT, source TEXT, path TEXT, size_bytes INTEGER, version INTEGER, sha256 TEXT, copy_ref TEXT, deleted_at TEXT, created_at TEXT)");
db.prepare("INSERT INTO runs VALUES ('run:inbox:a', 'thread:main-abcdef', 'completed', ?, ?)").run(times[0], times[0]);
db.prepare("INSERT INTO thread_artifacts VALUES ('run:inbox:a', 'thread:main-abcdef', 'call:1', 'bash', 'games/secret-dinner.html', 11000, 2, ?, 'copy:1', NULL, ?)").run("f".repeat(64), times[0]);
db.prepare("INSERT INTO thread_messages VALUES ('run:inbox:a', 'thread:main-abcdef', 'agent', 41, 'said:dinner', 0, 'committed', ?)").run(times[0]);
db.prepare("INSERT INTO thread_messages VALUES ('run:inbox:a', 'thread:main-abcdef', 'agent', 44, 'said:dinner later', 0, 'committed', ?)").run(times[0]);`,
        database,
        JSON.stringify([at(10)]),
      ],
      { encoding: "utf8" },
    );
    expect(seeded.status).toBe(0);
    const { child } = run("run-steps", directory, {
      HIMAWARI_OPS_NODE: process.execPath,
      HIMAWARI_OPS_DATABASE: database,
    });
    expect(child.status).toBe(0);
    const hashed = (value) => createHash("sha256").update(value).digest("hex").slice(0, 12);
    expect(child.stdout).toContain(
      `OPS_RUNSTEPS_FILES {"run":"run:inbox:a","thread":"abcdef","call":"${hashed("call:1")}","source":"bash","path":"${hashed("games/secret-dinner.html")}","name":"${hashed("secret-dinner.html")}","bytes":11000,"version":2,"content":"ffffffffffff","copied":1,"deletedAt":null,`,
    );
    expect(child.stdout).toContain(
      '"sequence":41,"role":"agent","internal":0,"status":"committed"',
    );
    expect(child.stdout).toContain(
      '"sequence":44,"role":"agent","internal":0,"status":"committed"',
    );
    expect(child.stdout).not.toContain("dinner");
  });

  it("budget-ledger counts the recent model-cost ledger by status and shows each stopped run's settlements, without any conversation text", () => {
    const directory = temporary();
    const database = path.join(directory, "product.sqlite");
    const at = (hoursAgo) => new Date(Date.now() - hoursAgo * 3600 * 1000).toISOString();
    const seeded = spawnSync(
      process.execPath,
      [
        "--no-warnings",
        "-e",
        `const { DatabaseSync } = require("node:sqlite");
const [file, times] = [process.argv[1], JSON.parse(process.argv[2])];
const db = new DatabaseSync(file);
db.exec("CREATE TABLE runs (id TEXT, thread_id TEXT, status TEXT, created_at TEXT, updated_at TEXT)");
db.exec("CREATE TABLE model_budget_accounts (owner_id TEXT, agent_id TEXT, account_id TEXT, run_id TEXT, reserved_cost_micros INTEGER, spent_cost_micros INTEGER, status TEXT)");
db.exec("CREATE TABLE model_budget_allocations (owner_id TEXT, agent_id TEXT, account_id TEXT, operation_key TEXT, model_ref TEXT, estimated_cost_micros INTEGER, actual_cost_micros INTEGER, status TEXT, reserved_at TEXT, reason_code TEXT)");
db.exec("CREATE TABLE model_usage_observations (run_id TEXT, invocation_id TEXT)");
for (const [run, status, created, updated] of [["run:stopped", "cancelled", times.recent, times.recent], ["run:done", "completed", times.recent, times.recent], ["run:old", "cancelled", times.old, times.old]])
  db.prepare("INSERT INTO runs VALUES (?, 'thread:dinner plans', ?, ?, ?)").run(run, status, created, updated);
for (const [run, status, reserved, spent] of [["run:stopped", "active", 0, 1400], ["run:done", "active", 0, 30000], ["run:old", "reconcile_required", 177000, 0]])
  db.prepare("INSERT INTO model_budget_accounts VALUES ('owner:a', 'agent:a', ?, ?, ?, ?, ?)").run("run:" + run, run, reserved, spent, status);
for (const [run, key, estimated, actual, status, reason, when] of [
  ["run:stopped", "runtime:run:stopped:dinner question", 177000, 1400, "settled", null, times.recent],
  ["run:done", "runtime:run:done:1", 177000, 30000, "settled", null, times.recent],
  ["run:old", "runtime:run:old:1", 177000, null, "unknown", "cancel_unresolved", times.old],
])
  db.prepare("INSERT INTO model_budget_allocations VALUES ('owner:a', 'agent:a', ?, ?, 'magpie:deepseek', ?, ?, ?, ?, ?)").run("run:" + run, key, estimated, actual, status, when, reason);
db.exec("INSERT INTO model_usage_observations VALUES ('run:done', 'inv:1')");`,
        database,
        JSON.stringify({ recent: at(1), old: at(72) }),
      ],
      { encoding: "utf8" },
    );
    expect(seeded.status).toBe(0);
    const { child } = run("budget-ledger", directory, {
      HIMAWARI_OPS_NODE: process.execPath,
      HIMAWARI_OPS_DATABASE: database,
    });
    expect(child.status).toBe(0);
    expect(child.stdout).toContain(
      'OPS_BUDGET_ALLOCATIONS [{"status":"settled","reason_code":null,"run_status":"cancelled","model_ref":"magpie:deepseek","n":1,"estimated_micros":177000,"actual_micros":1400,',
    );
    expect(child.stdout).toContain(
      '"status":"settled","reason_code":null,"run_status":"completed"',
    );
    expect(child.stdout).not.toContain("cancel_unresolved");
    expect(child.stdout).toContain(
      '"account":[{"status":"active","reserved_micros":0,"spent_micros":1400}],"allocations":[{"status":"settled","reason_code":null,"n":1,"estimated_micros":177000,"actual_micros":1400}],"observations":[{"n":0}]}',
    );
    expect(child.stdout.match(/^OPS_BUDGET_CANCELLED /gmu)).toHaveLength(1);
    expect(child.stdout).toContain("OPS_DONE");
    for (const leaked of ["dinner", "owner:a", "OPS_SEALED"])
      expect(child.stdout).not.toContain(leaked);
  });

  it("action-ledger shows the ledger's columns and indexes and counts rows by capability, undo, state and basis, without titles or previews", () => {
    const directory = temporary();
    const database = path.join(directory, "product.sqlite");
    const seeded = spawnSync(
      process.execPath,
      [
        "--no-warnings",
        "-e",
        `const { DatabaseSync } = require("node:sqlite");
const db = new DatabaseSync(process.argv[1]);
db.exec("CREATE TABLE action_ledger (id TEXT PRIMARY KEY, owner_id TEXT, capability_ref TEXT, title TEXT, preview TEXT, undo TEXT, state TEXT, basis TEXT, error_code TEXT, created_at TEXT, hold_until TEXT, undo_of TEXT)");
db.exec("CREATE UNIQUE INDEX action_ledger_undo_of_index ON action_ledger (owner_id, undo_of) WHERE undo_of IS NOT NULL");
db.exec("CREATE TABLE runs (id TEXT, status TEXT)");
db.exec("INSERT INTO runs VALUES ('run-1', 'completed')");
db.exec("CREATE TABLE approval_requests (id TEXT, run_id TEXT, status TEXT, requested_at TEXT, decided_at TEXT, record_json TEXT)");
for (const [id, status, decided] of [["card-1", "pending", null], ["card-2", "denied", "2020-01-01T00:00:00.000Z"]])
  db.prepare("INSERT INTO approval_requests VALUES (?, 'run-1', ?, '2026-12-12T00:00:00.000Z', ?, ?)").run(id, status, decided, JSON.stringify({ answerGoesTo: "program", display: { displayTitle: "dinner with Kei" }, intentSnapshot: { capabilityRef: "soul.write", targets: [{ type: "soul-proposal", ref: "dinner" }] } }));
for (const [id, capability, undo, state, basis, error, hold, undoOf] of [
  ["a1", "memory.save", "program", "done", "approved", null, null, null],
  ["a2", "memory.save", "program", "done", "approved", null, null, null],
  ["u1", "memory.save", "none", "done", "approved", null, null, "a1"],
  ["m1", "mail.send", "none", "not_done", "approved", "owner_withdrew", "2026-12-12T00:00:10.000Z", null],
])
  db.prepare("INSERT INTO action_ledger VALUES (?, 'owner:a', ?, 'dinner with Kei', 'see you at dinner', ?, ?, ?, ?, '2026-12-12T00:00:00.000Z', ?, ?)").run(id, capability, undo, state, basis, error, hold, undoOf);`,
        database,
      ],
      { encoding: "utf8" },
    );
    expect(seeded.status).toBe(0);
    const { child } = run("action-ledger", directory, {
      HIMAWARI_OPS_NODE: process.execPath,
      HIMAWARI_OPS_DATABASE: database,
    });
    expect(child.status).toBe(0);
    expect(child.stdout).toContain('"hold_until","undo_of"]');
    expect(child.stdout).toContain('OPS_ACTIONS_INDEXES ["action_ledger_undo_of_index"');
    expect(child.stdout).toContain(
      '{"capability_ref":"memory.save","undo":"program","state":"done","basis":"approved","error_code":null,"is_undo":0,"held":0,"n":2,',
    );
    expect(child.stdout).toContain(
      '{"capability_ref":"memory.save","undo":"none","state":"done","basis":"approved","error_code":null,"is_undo":1,"held":0,"n":1,',
    );
    expect(child.stdout).toContain(
      '{"capability_ref":"mail.send","undo":"none","state":"not_done","basis":"approved","error_code":"owner_withdrew","is_undo":0,"held":1,"n":1,',
    );
    expect(child.stdout).toContain(
      'OPS_CARDS_GROUPS [{"capability_ref":"soul.write","target_types":"soul-proposal","status":"pending","answer_goes_to":"program","run_status":"completed","n":1,"last_at":"2026-12-12T00:00:00.000Z","last_decided_at":null}]',
    );
    expect(child.stdout).toContain("OPS_DONE");
    for (const leaked of ["dinner", "Kei", "owner:a", "OPS_SEALED"])
      expect(child.stdout).not.toContain(leaked);
  });

  it("task-tree lists each subthread with the round that opened it and counts main-thread runs and subthread tool calls by day, without content", () => {
    const directory = temporary();
    const database = path.join(directory, "product.sqlite");
    const seeded = spawnSync(
      process.execPath,
      [
        "--no-warnings",
        "-e",
        `const { DatabaseSync } = require("node:sqlite");
const db = new DatabaseSync(process.argv[1]);
db.exec("CREATE TABLE main_threads (owner_id TEXT, agent_id TEXT, thread_id TEXT, created_at TEXT)");
db.exec("CREATE TABLE subthreads (thread_id TEXT, parent_thread_id TEXT, opened_by_run_id TEXT, depth INTEGER, status TEXT, matter TEXT, result_ref TEXT, created_at TEXT, updated_at TEXT, started_by TEXT DEFAULT 'owner', basis_ref TEXT)");
db.exec("CREATE TABLE model_budget_accounts (run_id TEXT, title_run_id TEXT, parent_kind TEXT, reserved_cost_micros INTEGER, spent_cost_micros INTEGER)");
db.exec("CREATE TABLE thread_messages (thread_id TEXT, sequence INTEGER, role TEXT, run_id TEXT, content_ref TEXT, committed_at TEXT, internal INTEGER DEFAULT 0, message_status TEXT DEFAULT 'committed')");
db.exec("CREATE TABLE runs (id TEXT, thread_id TEXT, status TEXT, created_at TEXT, updated_at TEXT)");
db.exec("CREATE TABLE tool_call_observations (run_id TEXT, tool_call_id TEXT, tool TEXT, outcome TEXT, occurred_at TEXT)");
db.exec("CREATE TABLE round_titles (run_id TEXT, owner_id TEXT, agent_id TEXT, thread_id TEXT, title_ref TEXT, created_at TEXT)");
db.exec("CREATE TABLE subthread_timers (thread_id TEXT, status TEXT, created_by TEXT, next_at TEXT, run_count INTEGER)");
db.exec("CREATE TABLE inbox_events (source_kind TEXT, source_ref TEXT, thread_id TEXT, status TEXT, outcome TEXT, reason_code TEXT, attempts INTEGER, created_at TEXT, subthread_id TEXT)");
db.exec("INSERT INTO subthread_timers VALUES ('thread:subthread:two', 'active', 'self', '2026-12-06T00:00:00.000Z', 0)");
db.exec("INSERT INTO inbox_events (source_kind, source_ref, thread_id, status, outcome, reason_code, attempts, created_at) VALUES ('subthread_result', 'thread:subthread:one:hotel list', 'thread:main', 'done', 'answered', NULL, 1, '2026-12-05T00:00:00.000Z')");
db.exec("INSERT INTO main_threads VALUES ('owner:a', 'agent:a', 'thread:main', '2026-12-01T00:00:00.000Z')");
db.exec("INSERT INTO runs VALUES ('run:owner-round-0001', 'thread:main', 'completed', '2026-12-04T23:12:24.000Z', '2026-12-04T23:12:43.000Z')");
db.exec("INSERT INTO runs VALUES ('run:inbox:delivery-01', 'thread:main', 'completed', '2026-12-05T00:00:00.000Z', '2026-12-05T00:00:10.000Z')");
db.exec("INSERT INTO thread_messages (thread_id, sequence, role, run_id, content_ref, committed_at) VALUES ('thread:main', 402, 'owner', 'run:owner-round-0001', 'payload:trip to Osaka', '2026-12-04T23:12:24.000Z')");
db.exec("INSERT INTO thread_messages (thread_id, sequence, role, run_id, content_ref, committed_at) VALUES ('thread:main', 410, 'agent', 'run:inbox:delivery-01', 'payload:hotel answer', '2026-12-05T00:00:09.000Z')");
db.exec("INSERT INTO round_titles VALUES ('run:owner-round-0001', 'owner:a', 'agent:a', 'thread:main', 'payload:Osaka trip title', '2026-12-17T06:00:00.000Z')");
db.exec("INSERT INTO subthreads (thread_id, parent_thread_id, opened_by_run_id, depth, status, matter, result_ref, created_at, updated_at) VALUES ('thread:subthread:one', 'thread:main', 'run:owner-round-0001', 1, 'returned', 'trip to Osaka', 'payload:hotel list', '2026-12-04T23:12:39.000Z', '2026-12-05T00:00:00.000Z')");
db.exec("INSERT INTO subthreads (thread_id, parent_thread_id, opened_by_run_id, depth, status, matter, result_ref, created_at, updated_at) VALUES ('thread:subthread:two', 'thread:main', 'run:inbox:delivery-01', 1, 'open', 'trip to Osaka', NULL, '2026-12-05T00:00:05.000Z', '2026-12-05T00:00:05.000Z')");
for (const [thread, depth, status, startedBy, outcome, spent] of [
  ["own-quiet", 1, "returned", "self", "silent", 1200],
  ["own-below", 2, "returned", "self", null, 300],
  ["own-told", 1, "returned", "self", "told", 500],
  ["own-asked", 1, "open", "owner", null, 0],
]) {
  db.prepare("INSERT INTO subthreads (thread_id, parent_thread_id, opened_by_run_id, depth, status, matter, created_at, updated_at, started_by, basis_ref) VALUES (?, 'thread:main', 'run:inbox:mail', ?, ?, 'trip to Osaka', '2026-12-25T01:00:00.000Z', '2026-12-25T02:00:00.000Z', ?, 'payload:mail about Osaka')").run(thread, depth, status, startedBy);
  db.prepare("INSERT INTO runs VALUES (?, ?, 'completed', '2026-12-25T01:00:00.000Z', '2026-12-25T02:00:00.000Z')").run("run:" + thread, thread);
  db.prepare("INSERT INTO model_budget_accounts VALUES (?, NULL, 'run', 0, ?)").run("run:" + thread, spent);
  if (outcome) db.prepare("INSERT INTO inbox_events (source_kind, status, outcome, attempts, created_at, subthread_id) VALUES ('subthread', 'done', ?, 1, '2026-12-25T02:00:00.000Z', ?)").run(outcome, thread);
}
db.exec("INSERT INTO tool_call_observations VALUES ('run:owner-round-0001', 'c1', 'subthread_open', 'succeeded', '2026-12-04T23:12:39.000Z')");
db.exec("INSERT INTO tool_call_observations VALUES ('run:inbox:delivery-01', 'c2', 'subthread_open', 'failed', '2026-12-05T00:00:05.000Z')");
for (let i = 0; i < 9; i++) db.prepare("INSERT INTO tool_call_observations VALUES ('run:owner-round-0001', ?, 'web_search', 'succeeded', '2026-12-04T23:12:30.000Z')").run("w" + i);`,
        database,
      ],
      { encoding: "utf8" },
    );
    expect(seeded.status).toBe(0);
    const { child } = run("task-tree", directory, {
      HIMAWARI_OPS_NODE: process.execPath,
      HIMAWARI_OPS_DATABASE: database,
    });
    expect(child.status).toBe(0);
    expect(child.stdout).toContain(
      '{"thread":"thread:subthread:one","depth":1,"status":"returned","parent_is_main":1,"opened_by":"run:owner-round-00","opened_by_inbox":0,"opener_owner_messages":1,"opener_owner_sequence":402,"has_result":1,',
    );
    expect(child.stdout).toContain(
      '"opened_by_inbox":1,"opener_owner_messages":0,"opener_owner_sequence":null,"has_result":0,',
    );
    expect(child.stdout).toContain(
      '{"thread":"thread:subthread:two","status":"open","runs":0,"last_run_status":null,"timers":"[{\\"status\\":\\"active\\",\\"created_by\\":\\"self\\",\\"next_at\\":\\"2026-12-06T00:00:00.000Z\\",\\"run_count\\":0}]","inbox":"[]"}',
    );
    expect(child.stdout).toContain(
      '\\"kind\\":\\"subthread_result\\",\\"ref\\":\\"thread\\",\\"status\\":\\"done\\"',
    );
    expect(child.stdout).toContain('OPS_TREE_OWNER_MESSAGES [{"main":1,"n":1,"without_run":0,');
    expect(child.stdout).toContain(
      'OPS_TREE_MAIN_RUNS_BY_DAY [{"day":"2026-12-04","runs":1,"inbox_runs":0,"runs_5_tools":1,"runs_15_tools":0,"most_tools":10,"runs_subthread_tools":1},{"day":"2026-12-05","runs":1,"inbox_runs":1,',
    );
    expect(child.stdout).toContain(
      '{"day":"2026-12-05","tool":"subthread_open","outcome":"failed","in_main":1,"n":1}',
    );
    expect(child.stdout).toContain('"tools":10,"top_tools":"web_search:9,subthread_open:1"');
    expect(child.stdout).toContain(
      'OPS_TREE_ROUND_TITLES [{"titled":1,"main_rounds":1,"untitled":0,"first":"2026-12-17T06:00:00.000Z","last":"2026-12-17T06:00:00.000Z"}]',
    );
    expect(child.stdout).toContain(
      'OPS_TREE_OWN_WORK [{"day":"2026-12-25","opened":3,"owner_asked":1,"open":1,"returned":2,"stopped":0,"told":1,"silent":1,"spent_micros":2000}]',
    );
    expect(child.stdout).toContain("OPS_DONE");
    for (const leaked of ["Osaka", "hotel", "owner:a", "OPS_SEALED"])
      expect(child.stdout).not.toContain(leaked);
  });

  it("rule-book counts rules, rule history, memories by category and rule tool calls, without rule text", () => {
    const directory = temporary();
    const database = path.join(directory, "product.sqlite");
    const seeded = spawnSync(
      process.execPath,
      [
        "--no-warnings",
        "-e",
        `const { DatabaseSync } = require("node:sqlite");
const db = new DatabaseSync(process.argv[1]);
db.exec("CREATE TABLE rule_book_rules (owner_id TEXT, agent_id TEXT, rule_id TEXT, revision INTEGER, parameters TEXT, status TEXT, source TEXT, source_memory_id TEXT, updated_at TEXT, suspend_reason TEXT)");
db.exec("CREATE TABLE rule_book_history (owner_id TEXT, agent_id TEXT, rule_id TEXT, revision INTEGER, parameters TEXT, status TEXT, source TEXT, change_reason TEXT, changed_at TEXT)");
db.exec("CREATE TABLE memory_records (id TEXT, category TEXT, status TEXT, tentative INTEGER, inference INTEGER, recorded_at TEXT)");
db.exec("CREATE TABLE tool_call_observations (run_id TEXT, tool_call_id TEXT, tool TEXT, outcome TEXT, occurred_at TEXT)");
db.exec("CREATE TABLE action_ledger (capability_ref TEXT, basis TEXT, state TEXT, created_at TEXT)");
db.exec("INSERT INTO rule_book_rules VALUES ('owner:a', 'agent:a', 'rule:one', 1, '{\\"type\\":\\"push_quiet_hours\\",\\"summary\\":\\"Osaka nights quiet\\"}', 'active', 'thread:secret-thread', 'memory:x', '2026-12-01T00:00:00.000Z', NULL)");
db.exec("INSERT INTO rule_book_history VALUES ('owner:a', 'agent:a', 'rule:one', 1, '{\\"type\\":\\"push_quiet_hours\\"}', 'active', 'thread:secret-thread', 'created', '2026-12-01T00:00:00.000Z')");
db.exec("INSERT INTO memory_records VALUES ('memory:x', 'preference', 'active', 0, 0, '2026-12-02T00:00:00.000Z')");
db.exec("INSERT INTO tool_call_observations VALUES ('run:a', 'c1', 'rule_create', 'succeeded', '2026-12-01T00:00:00.000Z')");
db.exec("INSERT INTO tool_call_observations VALUES ('run:a', 'c2', 'web_search', 'succeeded', '2026-12-01T00:00:00.000Z')");
db.exec("INSERT INTO action_ledger VALUES ('memory.write', 'rule', 'done', '2026-12-03T00:00:00.000Z')");
db.exec("CREATE TABLE memory_reminders (id TEXT, memory_id TEXT, created_by TEXT, status TEXT, repeat TEXT, remind_at TEXT, created_at TEXT)");
db.exec("INSERT INTO memory_reminders VALUES ('reminder:memory:reminder:run-osaka:toy', 'memory:x', 'self', 'scheduled', 'none', '2026-12-20T00:00:00.000Z', '2026-12-17T23:00:00.000Z')");`,
        database,
      ],
      { encoding: "utf8" },
    );
    expect(seeded.status).toBe(0);
    const { child } = run("rule-book", directory, {
      HIMAWARI_OPS_NODE: process.execPath,
      HIMAWARI_OPS_DATABASE: database,
    });
    expect(child.status).toBe(0);
    expect(child.stdout).toContain(
      'OPS_RULES_BOOK [{"type":"push_quiet_hours","status":"active","suspend_reason":null,"source_kind":"thread","has_memory":1,"n":1,',
    );
    expect(child.stdout).toContain(
      'OPS_RULES_HISTORY [{"type":"push_quiet_hours","status":"active","change_reason":"created","n":1,',
    );
    expect(child.stdout).toContain(
      'OPS_RULES_MEMORY_CATEGORIES [{"category":"preference","status":"active","tentative":0,"inference":0,"n":1,',
    );
    expect(child.stdout).toContain(
      'OPS_RULES_TOOLS [{"day":"2026-12-01","tool":"rule_create","outcome":"succeeded","n":1}]',
    );
    expect(child.stdout).toContain(
      'OPS_RULES_LEDGER [{"capability_ref":"memory.write","basis":"rule","state":"done","n":1,',
    );
    expect(child.stdout).toContain(
      'OPS_RULES_REMINDERS [{"created_by":"self","status":"scheduled","repeat":"none","remind_at":"2026-12-20T00:00:00.000Z","created_at":"2026-12-17T23:00:00.000Z"}]',
    );
    expect(child.stdout).toContain(
      'OPS_RULES_REMINDER_CREATORS [{"created_by":"self","status":"scheduled","n":1,',
    );
    expect(child.stdout).toContain("OPS_DONE");
    for (const leaked of ["Osaka", "secret-thread", "owner:a", "run-osaka", "OPS_SEALED"])
      expect(child.stdout).not.toContain(leaked);
  });

  it("developer-facts lists what woke Himawari, what came of it and what it did for the owner, without content or full ids", () => {
    const directory = temporary();
    const database = path.join(directory, "product.sqlite");
    const seeded = spawnSync(
      process.execPath,
      [
        "--no-warnings",
        "-e",
        `const { DatabaseSync } = require("node:sqlite");
const db = new DatabaseSync(process.argv[1]);
const recent = (days) => new Date(Date.now() - days * 86400000).toISOString();
db.exec("CREATE TABLE main_threads (thread_id TEXT)");
db.exec("CREATE TABLE runs (id TEXT, trigger_id TEXT, thread_id TEXT, status TEXT, created_at TEXT, updated_at TEXT)");
db.exec("CREATE TABLE triggers (id TEXT, source_type TEXT)");
db.exec("CREATE TABLE inbox_events (id TEXT, source_kind TEXT, source_ref TEXT, from_owner INTEGER, thread_id TEXT, status TEXT, outcome TEXT, reason_code TEXT, run_id TEXT, attempts INTEGER, failures INTEGER, created_at TEXT, updated_at TEXT)");
db.exec("CREATE TABLE main_thread_reviews (id TEXT, due_at TEXT, set_by TEXT, status TEXT, fired_at TEXT, created_at TEXT)");
db.exec("CREATE TABLE missed_records (run_id TEXT, created_at TEXT)");
db.exec("CREATE TABLE action_ledger (id TEXT, run_id TEXT, tool TEXT, capability_ref TEXT, title TEXT, undo TEXT, undo_of TEXT, state TEXT, basis TEXT, error_code TEXT, created_at TEXT, settled_at TEXT)");
db.exec("CREATE TABLE model_budget_allocations (reserved_at TEXT, status TEXT, reason_code TEXT, model_ref TEXT, actual_cost_micros INTEGER, estimated_cost_micros INTEGER)");
db.exec("CREATE TABLE tool_call_observations (run_id TEXT, tool_call_id TEXT, tool TEXT, outcome TEXT, occurred_at TEXT)");
db.exec("INSERT INTO main_threads VALUES ('main-osaka')");
const tool = db.prepare("INSERT INTO tool_call_observations VALUES (?, ?, ?, 'succeeded', ?)");
tool.run("run:inbox:aaaaaaaaaaaaaaaaaaaa-tail", "c1", "mail_read", recent(1.003));
tool.run("run:inbox:aaaaaaaaaaaaaaaaaaaa-tail", "c2", "web_search", recent(1.002));
tool.run("run:inbox:aaaaaaaaaaaaaaaaaaaa-tail", "c3", "user_notify", recent(1.001));
tool.run("run:inbox:aaaaaaaaaaaaaaaaaaaa-tail", "c4", "web_fetch", recent(1));
tool.run("run:inbox:bbbbbbbbbbbbbbbbbbbb-tail", "c1", "user_notify", recent(2));
tool.run("run:inbox:cccccccccccccccccccc-tail", "c1", "mail_read", recent(2));
db.prepare("INSERT INTO runs VALUES ('run:inbox:aaaaaaaaaaaaaaaaaaaa-tail', 't1', 'main-osaka', 'completed', ?, ?)").run(recent(1), recent(1));
db.exec("INSERT INTO triggers VALUES ('t1', 'external_event')");
const event = db.prepare("INSERT INTO inbox_events VALUES (?, ?, 'mail-from-kei', ?, ?, ?, ?, ?, ?, 1, 0, ?, ?)");
event.run("e1", "mail", 0, null, "done", "told", "told_owner", "run:inbox:aaaaaaaaaaaaaaaaaaaa-tail", recent(1), recent(1));
event.run("e2", "mail", 0, null, "failed", null, "run_failed", null, recent(2), recent(2));
event.run("e3", "owner_message", 1, "main-osaka", "done", "answered", "answered_owner", "run:owner", recent(1), recent(1));
event.run("e4", "mail", 0, null, "done", "silent", "kept_silent", null, recent(90), recent(90));
db.prepare("INSERT INTO main_thread_reviews VALUES ('review:osaka', ?, 'himawari', 'active', NULL, ?)").run(recent(-1), recent(1));
db.prepare("INSERT INTO missed_records VALUES ('run:inbox:aaaaaaaaaaaaaaaaaaaa-tail', ?)").run(recent(1));
db.prepare("INSERT INTO action_ledger VALUES ('action:one', 'run:inbox:aaaaaaaaaaaaaaaaaaaa-tail', 'mail_send', 'mail.send', 'dinner with Kei', 'none', NULL, 'done', 'approved', NULL, ?, ?)").run(recent(1), recent(1));
db.prepare("INSERT INTO action_ledger VALUES ('action:two', 'run:x', 'mail_send', 'mail.send', 'dinner with Kei', 'none', 'action:one', 'not_done', 'policy', 'FILE_CHANGED', ?, ?)").run(recent(1), recent(1));
db.prepare("INSERT INTO model_budget_allocations VALUES (?, 'unknown', 'transport_unresolved', 'claude-2/sonnet', NULL, 508983)").run(recent(1));
db.prepare("INSERT INTO model_budget_allocations VALUES (?, 'settled', NULL, 'claude-2/sonnet', 1200, 508983)").run(recent(1));`,
        database,
      ],
      { encoding: "utf8" },
    );
    expect(seeded.stderr).toBe("");
    const { child } = run("developer-facts", directory, {
      HIMAWARI_OPS_NODE: process.execPath,
      HIMAWARI_OPS_DATABASE: database,
    });
    expect(child.status).toBe(0);
    expect(child.stdout.match(/^OPS_DEVFACTS_EVENT /gmu)).toHaveLength(3);
    expect(child.stdout).toContain(
      '"kind":"mail","from_owner":0,"own_thread":1,"status":"done","outcome":"told","reason":"told_owner","run":"run:inbox:aaaaaaaaaaaa"',
    );
    expect(child.stdout).toContain(
      '"kind":"mail","from_owner":0,"own_thread":1,"status":"failed","outcome":null,"reason":"run_failed","run":null',
    );
    expect(child.stdout).toContain('"source":"external_event","in_main":1,"status":"completed"');
    expect(child.stdout).toContain('"set_by":"himawari","status":"active","fired_at":null');
    expect(child.stdout.match(/^OPS_DEVFACTS_MISSED /gmu)).toHaveLength(1);
    expect(child.stdout).toContain(
      '"tool":"mail_send","capability":"mail.send","undo":"none","is_undo":0,"state":"done","basis":"approved","error":null',
    );
    expect(child.stdout).toContain(
      '"is_undo":1,"state":"not_done","basis":"policy","error":"FILE_CHANGED"',
    );
    expect(child.stdout).toContain(
      '"status":"unknown","reason":"transport_unresolved","confirmed":0,"n":1,"actual":0,"estimated":508983',
    );
    expect(child.stdout).toContain(
      '"status":"settled","reason":null,"confirmed":1,"n":1,"actual":1200,"estimated":508983',
    );
    const spoke = child.stdout.match(/^OPS_DEVFACTS_SPOKE .*$/gmu) ?? [];
    expect(spoke).toHaveLength(2);
    expect(spoke[0]).toContain('"run":"run:inbox:bbbbbbbbbbbb","woken_by":null,"before":null');
    expect(spoke[1]).toContain(
      '"run":"run:inbox:aaaaaaaaaaaa","woken_by":"mail","before":"mail_read,web_search"',
    );
    expect(child.stdout).toContain("OPS_DONE");
    for (const leaked of ["osaka", "Kei", "kei", "action:one", "-tail"])
      expect(child.stdout).not.toContain(leaked);
  });

  it("memory-tentative says where each unconfirmed memory came from, without its text", () => {
    const directory = temporary();
    const database = path.join(directory, "product.sqlite");
    const seeded = spawnSync(
      process.execPath,
      [
        "--no-warnings",
        "-e",
        `const { DatabaseSync } = require("node:sqlite");
const db = new DatabaseSync(process.argv[1]);
db.exec("CREATE TABLE memory_records (id TEXT, category TEXT, status TEXT, tentative INTEGER, inference INTEGER, evidence_verified INTEGER, confidence_permille INTEGER, policy_version TEXT, revision INTEGER, recorded_at TEXT, updated_at TEXT, superseded_by TEXT, last_used_at TEXT, source_thread_id TEXT, content_ref TEXT, origin TEXT)");
db.exec("CREATE TABLE memory_provenance (memory_id TEXT, source_type TEXT, source_id TEXT)");
db.exec("CREATE TABLE memory_history_events (memory_id TEXT, kind TEXT, quote_ref TEXT, occurred_at TEXT, source_thread_id TEXT, content_ref TEXT)");
db.exec("CREATE TABLE thread_messages (id TEXT, thread_id TEXT, sequence INTEGER, role TEXT, content_ref TEXT, committed_at TEXT, internal INTEGER, message_status TEXT)");
db.exec("CREATE TABLE payloads (ref TEXT, ciphertext BLOB)");
db.exec("CREATE TABLE memory_change_batch_items (batch_id TEXT)");
db.exec("INSERT INTO payloads VALUES ('said-ref', x'0102030405')");
db.exec("INSERT INTO thread_messages VALUES ('m1', 'secret-thread', 1, 'owner', 'said-ref', '2026-12-13T13:30:57.000Z', 0, 'committed'), ('m2', 'secret-thread', 2, 'owner', 'said-ref', '2026-12-13T13:35:57.000Z', 1, 'committed'), ('m3', 'secret-thread', 3, 'owner', 'said-ref', '2026-12-13T13:50:57.000Z', 0, 'committed')");
db.exec("CREATE TABLE threads (id TEXT, origin TEXT, status TEXT)");
db.exec("CREATE TABLE product_state_records (key TEXT, value_json TEXT)");
db.exec("CREATE TABLE memory_change_batches (id TEXT, kind TEXT, status TEXT, attempts INTEGER, error_code TEXT, started_at TEXT, finished_at TEXT, source_through_at TEXT, output_ref TEXT)");
db.exec("INSERT INTO threads VALUES ('secret-thread', 'owner', 'open')");
db.exec("INSERT INTO memory_records VALUES ('memory:chat:abc', 'project', 'active', 1, 0, 0, 1000, 'memory-write:v1', 1, '2026-12-13T13:40:57.000Z', '2026-12-13T13:40:57.000Z', NULL, NULL, 'secret-thread', 'text-ref', 'outside')");
db.exec("INSERT INTO memory_records VALUES ('memory:chat:def', 'identity', 'active', 0, 0, 1, 1000, 'memory-write:v1', 1, '2026-12-13T13:40:57.000Z', '2026-12-13T13:40:57.000Z', NULL, NULL, 'secret-thread', 'other-ref', 'owner')");
db.exec("INSERT INTO memory_provenance VALUES ('memory:chat:abc', 'source', 'external-content:memory:chat:abc|web_fetch')");
db.exec("INSERT INTO memory_provenance VALUES ('memory:chat:abc', 'source', 'external-content:memory:chat:abc|https://osaka.example/a?b')");
db.exec("INSERT INTO memory_history_events VALUES ('memory:chat:abc', 'created', 'quote-ref', '2026-12-13T13:40:57.000Z', 'secret-thread', 'text-ref')");
db.exec("INSERT INTO product_state_records VALUES ('context-external-content:thread:secret-thread', '{\\"sources\\":[{\\"origin\\":\\"web_fetch\\",\\"firstRunId\\":\\"run-osaka\\",\\"firstSeenAt\\":\\"2026-12-05T00:00:00.000Z\\"}]}')");
db.exec("INSERT INTO memory_change_batches VALUES ('dream:0123456789abcdef', 'dream', 'completed', 1, NULL, '2026-12-13T15:00:00.000Z', '2026-12-13T15:01:00.000Z', '2026-12-13T14:00:00.000Z', 'out')");`,
        database,
      ],
      { encoding: "utf8" },
    );
    expect(seeded.stderr).toBe("");
    const { child } = run("memory-tentative", directory, {
      HIMAWARI_OPS_NODE: process.execPath,
      HIMAWARI_OPS_DATABASE: database,
    });
    expect(child.status).toBe(0);
    expect(child.stdout.match(/OPS_MEMTENT_RECORD/gu)).toHaveLength(1);
    expect(child.stdout).toContain('"id_kind":"memory:chat","category":"project"');
    expect(child.stdout).toContain(
      '"origin":"outside","in_view":{"same_text":1,"owner_messages":1,"within_day":1,"nearest":[{"minutes":10,"bytes":5}]}',
    );
    expect(child.stdout).toContain(
      'OPS_MEMTENT_ORIGINS [{"origin":"outside","status":"active","n":1},{"origin":"owner","status":"active","n":1}]',
    );
    expect(child.stdout).toContain("OPS_MEMTENT_RECHECKS []");
    expect(child.stdout).toContain('"external_origins":["other","web_fetch"]');
    expect(child.stdout).toContain(
      '"history":[{"kind":"created","occurred_at":"2026-12-13T13:40:57.000Z","quoted":1}]',
    );
    expect(child.stdout).toContain(
      'OPS_MEMTENT_MARK {"thread_origin":"owner","sources":[{"origin":"web_fetch","first":"2026-12-05T00:00:00.000Z"}]}',
    );
    expect(child.stdout).toContain(
      'OPS_MEMTENT_DREAMS [{"id":"dream:01234567","status":"completed"',
    );
    expect(child.stdout).toContain("OPS_DONE");
    for (const leaked of ["osaka", "secret-thread", "memory:chat:abc", "quote-ref"])
      expect(child.stdout).not.toContain(leaked);
  });

  it("tool-context counts how much of each round's attached material repeats what earlier rounds already attached", () => {
    const directory = temporary();
    const database = path.join(directory, "product.sqlite");
    const seeded = spawnSync(
      process.execPath,
      [
        "--no-warnings",
        "-e",
        `const { DatabaseSync } = require("node:sqlite");
const db = new DatabaseSync(process.argv[1]);
db.exec("CREATE TABLE model_usage_observations (owner_id TEXT, agent_id TEXT, run_id TEXT, invocation_id TEXT, purpose TEXT, model TEXT, input_tokens INTEGER, cache_read_tokens INTEGER, occurred_at TEXT)");
db.exec("CREATE TABLE model_request_parts (owner_id TEXT, agent_id TEXT, run_id TEXT, invocation_id TEXT, parts TEXT)");
db.exec("CREATE TABLE tool_call_observations (run_id TEXT, tool_call_id TEXT, tool TEXT, outcome TEXT, occurred_at TEXT)");
const first = new Date(Date.now() - 60000).toISOString();
const later = new Date(Date.now() - 30000).toISOString();
const last = new Date().toISOString();
const round = (rows) => JSON.stringify(rows);
db.prepare("INSERT INTO model_usage_observations VALUES ('owner:a', 'agent:a', 'run:a', 'i1', 'chat', 'claude', 1000, 0, ?)").run(first);
db.prepare("INSERT INTO model_usage_observations VALUES ('owner:a', 'agent:a', 'run:a', 'i2', 'chat', 'claude', 1000, 0, ?)").run(first);
db.prepare("INSERT INTO model_usage_observations VALUES ('owner:a', 'agent:a', 'run:c', 'i3', 'chat', 'claude', 1000, 0, ?)").run(later);
db.prepare("INSERT INTO model_usage_observations VALUES ('owner:a', 'agent:a', 'run:d', 'i4', 'chat', 'claude', 1000, 0, ?)").run(last);
const roundA = round([["material", "time", "time", 20, "t1"], ["material", "memory", "Osaka memory", 400, "m1"]]);
db.prepare("INSERT INTO model_request_parts VALUES ('owner:a', 'agent:a', 'run:a', 'i1', ?)").run(roundA);
db.prepare("INSERT INTO model_request_parts VALUES ('owner:a', 'agent:a', 'run:a', 'i2', ?)").run(roundA);
db.prepare("INSERT INTO model_request_parts VALUES ('owner:a', 'agent:a', 'run:c', 'i3', ?)").run(round([["material", "time", "time", 20, "t2"], ["material", "memory", "Osaka memory", 400, "m1"], ["material", "memory", "other", 300, "m2"]]));
db.prepare("INSERT INTO model_request_parts VALUES ('owner:a', 'agent:a', 'run:d', 'i4', ?)").run(round([["material", "time", "time", 20, "t1"]]));`,
        database,
      ],
      { encoding: "utf8" },
    );
    expect(seeded.status).toBe(0);
    const { child } = run("tool-context", directory, {
      HIMAWARI_OPS_NODE: process.execPath,
      HIMAWARI_OPS_DATABASE: database,
    });
    expect(child.status).toBe(0);
    expect(child.stdout).toContain(
      'OPS_TOOLCTX_MATERIAL_KINDS {"time":{"runs":3,"weight":60,"repeatedWeight":20,"sameAsLastWeight":0,"distinct":2,',
    );
    expect(child.stdout).toContain(
      '"memory":{"runs":3,"weight":1100,"repeatedWeight":400,"sameAsLastWeight":400,"distinct":2,',
    );
    for (const leaked of ["Osaka", "owner:a", "OPS_SEALED"])
      expect(child.stdout).not.toContain(leaked);
    const since = `${new Date(Date.now() - 45000).toISOString().slice(0, 19)}Z`;
    const later = run(
      "tool-context",
      directory,
      { HIMAWARI_OPS_NODE: process.execPath, HIMAWARI_OPS_DATABASE: database },
      `${since}\n`,
    ).child;
    expect(later.status).toBe(0);
    expect(later.stdout).toContain(`OPS_TOOLCTX_SINCE ${since.slice(0, 19)}.000Z`);
    expect(later.stdout).toContain(
      'OPS_TOOLCTX_MATERIAL_KINDS {"time":{"runs":2,"weight":40,"repeatedWeight":0,"sameAsLastWeight":0,"distinct":2,',
    );
    expect(later.stdout).toContain(
      '"memory":{"runs":2,"weight":700,"repeatedWeight":0,"sameAsLastWeight":0,"distinct":2,',
    );
    const inTokyo = `${new Date(Date.parse(since) + 9 * 3_600_000).toISOString().slice(0, 19)}+09:00`;
    const fromTokyo = run(
      "tool-context",
      directory,
      { HIMAWARI_OPS_NODE: process.execPath, HIMAWARI_OPS_DATABASE: database },
      `${inTokyo}\n`,
    ).child;
    expect(fromTokyo.stderr).toBe("");
    expect(fromTokyo.status).toBe(0);
    expect(fromTokyo.stdout).toContain(`OPS_TOOLCTX_SINCE ${since.slice(0, 19)}.000Z`);
    for (const wrong of ["yesterday", "2026-12-25T10:36:30", "2026-12-25T10:36:30+99:00"]) {
      const refused = run(
        "tool-context",
        directory,
        { HIMAWARI_OPS_NODE: process.execPath, HIMAWARI_OPS_DATABASE: database },
        `${wrong}\n`,
      ).child;
      expect(refused.status, wrong).toBe(64);
      expect(refused.stderr, wrong).toContain("OPS_REFUSED TOOLCTX_SINCE_INVALID");
    }
  });

  it("tool-context counts how many options each set under a reply had, by Tokyo day, without the words on them", () => {
    const directory = temporary();
    const database = path.join(directory, "product.sqlite");
    const seeded = spawnSync(
      process.execPath,
      [
        "--no-warnings",
        "-e",
        `const { DatabaseSync } = require("node:sqlite");
const db = new DatabaseSync(process.argv[1]);
db.exec("CREATE TABLE product_state_records (key TEXT PRIMARY KEY, value_json TEXT)");
const put = (key, value) => db.prepare("INSERT INTO product_state_records VALUES (?, ?)").run(key, JSON.stringify(value));
const items = (count) => Array.from({ length: count }, (_, index) => ({ optionId: "o" + index, label: "Osaka title" }));
put("message-options:set:a", { createdAt: "2026-12-27T16:00:00.000Z", items: items(6) });
put("message-options:set:b", { createdAt: "2026-12-28T03:00:00.000Z", items: items(2), decline: "Osaka none" });
put("message-options:set:c", { createdAt: "2026-12-28T04:00:00.000Z", items: items(2) });
put("message-options:set:old", { createdAt: "2026-12-01T04:00:00.000Z", items: items(9) });
put("message-options:run:a", { setId: "a" });`,
        database,
      ],
      { encoding: "utf8" },
    );
    expect(seeded.status, seeded.stderr).toBe(0);
    const { child } = run(
      "tool-context",
      directory,
      { HIMAWARI_OPS_NODE: process.execPath, HIMAWARI_OPS_DATABASE: database },
      "2026-12-20T00:00:00Z\n",
    );
    expect(child.status).toBe(0);
    expect(child.stdout).toContain(
      `OPS_TOOLCTX_REPLY_OPTIONS ${JSON.stringify([
        { day: "2026-12-28", options: 2, sets: 2, own_decline: 1 },
        { day: "2026-12-28", options: 6, sets: 1, own_decline: 0 },
      ])}\n`,
    );
    expect(child.stdout).not.toContain("Osaka");
  });

  it("tool-context lists, per model, how much cache was left right after a tool was appended mid-round", () => {
    const directory = temporary();
    const database = path.join(directory, "product.sqlite");
    const seeded = spawnSync(
      process.execPath,
      [
        "--no-warnings",
        "-e",
        `const { DatabaseSync } = require("node:sqlite");
const db = new DatabaseSync(process.argv[1]);
db.exec("CREATE TABLE model_usage_observations (owner_id TEXT, agent_id TEXT, run_id TEXT, invocation_id TEXT, purpose TEXT, model TEXT, input_tokens INTEGER, cache_read_tokens INTEGER, occurred_at TEXT)");
db.exec("CREATE TABLE model_request_parts (owner_id TEXT, agent_id TEXT, run_id TEXT, invocation_id TEXT, parts TEXT)");
db.exec("CREATE TABLE tool_call_observations (run_id TEXT, tool_call_id TEXT, tool TEXT, outcome TEXT, occurred_at TEXT)");
const start = Date.now() - 60000;
const at = (seconds) => new Date(start + seconds * 1000).toISOString();
const listed = ["tools", "tool", "web_search", 800, "a"];
const loaded = ["steps", "tool", "calendar_read", 300, "b"];
for (const [run, model, read] of [["lost", "deepseek", 8192], ["kept", "claude", 222000], ["none", "gemini", 0]])
  for (const [step, seconds, input, cached, sent] of [[1, 0, 223000, 222000, [listed]], [2, 20, 223627, read, run === "none" ? [listed] : [listed, loaded]], [3, 30, 224000, 223600, run === "none" ? [listed] : [listed, loaded]]]) {
    db.prepare("INSERT INTO model_usage_observations VALUES ('owner:a', 'agent:a', ?, ?, 'chat', ?, ?, ?, ?)").run(run, run + step, model, input, cached, at(seconds));
    db.prepare("INSERT INTO model_request_parts VALUES ('owner:a', 'agent:a', ?, ?, ?)").run(run, run + step, JSON.stringify(sent));
  }`,
        database,
      ],
      { encoding: "utf8" },
    );
    expect(seeded.status, seeded.stderr).toBe(0);
    const { child } = run("tool-context", directory, {
      HIMAWARI_OPS_NODE: process.execPath,
      HIMAWARI_OPS_DATABASE: database,
    });
    expect(child.status).toBe(0);
    const appended = child.stdout
      .split("\n")
      .filter((line) => line.startsWith("OPS_TOOLCTX_APPENDED "))
      .map((line) => JSON.parse(line.slice("OPS_TOOLCTX_APPENDED ".length)));
    expect(
      appended.map(({ model, n, latest }) => [model, n, latest.map((row) => row.slice(1))]),
    ).toEqual([
      ["deepseek", 1, [[20, 223000, 223627, 8192]]],
      ["claude", 1, [[20, 223000, 223627, 222000]]],
    ]);
  });

  it("tool-context sizes each part of main-thread requests and counts tool use per round, without conversation text", () => {
    const directory = temporary();
    const database = path.join(directory, "product.sqlite");
    const seeded = spawnSync(
      process.execPath,
      [
        "--no-warnings",
        "-e",
        `const { DatabaseSync } = require("node:sqlite");
const db = new DatabaseSync(process.argv[1]);
db.exec("CREATE TABLE model_usage_observations (owner_id TEXT, agent_id TEXT, run_id TEXT, invocation_id TEXT, purpose TEXT, model TEXT, input_tokens INTEGER, cache_read_tokens INTEGER, occurred_at TEXT)");
db.exec("CREATE TABLE model_request_parts (owner_id TEXT, agent_id TEXT, run_id TEXT, invocation_id TEXT, parts TEXT)");
db.exec("CREATE TABLE tool_call_observations (run_id TEXT, tool_call_id TEXT, tool TEXT, outcome TEXT, occurred_at TEXT)");
const now = new Date().toISOString();
const parts = JSON.stringify([
  ["tools", "tool", "web_search", 800, "a"],
  ["tools", "tool", "settings_list", 3000, "b"],
  ["system", "section", "Osaka secret heading", 500, "c"],
  ["history", "tool_result", "secret-result", 60000, "d"],
  ["history", "owner", "owner", 1000, "e"],
]);
db.prepare("INSERT INTO model_usage_observations VALUES ('owner:a', 'agent:a', 'run:a', 'i1', 'chat', 'claude', 65300, 60000, ?)").run(now);
db.prepare("INSERT INTO model_usage_observations VALUES ('owner:a', 'agent:a', 'run:b', 'i2', 'thread-title', 'claude', 10, 0, ?)").run(now);
db.prepare("INSERT INTO model_request_parts VALUES ('owner:a', 'agent:a', 'run:a', 'i1', ?)").run(parts);
db.prepare("INSERT INTO tool_call_observations VALUES ('run:a', 'c1', 'web_search', 'succeeded', ?)").run(now);
db.prepare("INSERT INTO tool_call_observations VALUES ('run:a', 'c2', 'web_search', 'failed', ?)").run(now);
db.prepare("INSERT INTO tool_call_observations VALUES ('run:b', 'c3', 'settings_list', 'succeeded', ?)").run(now);`,
        database,
      ],
      { encoding: "utf8" },
    );
    expect(seeded.status).toBe(0);
    const { child } = run("tool-context", directory, {
      HIMAWARI_OPS_NODE: process.execPath,
      HIMAWARI_OPS_DATABASE: database,
    });
    expect(child.status).toBe(0);
    expect(child.stdout).toContain(
      'OPS_TOOLCTX_DEFINED [["settings_list",3000],["web_search",800]]',
    );
    expect(child.stdout).toContain(
      '"tool_result":{"n":1,"p10":60000,"p50":60000,"p90":60000,"max":60000}',
    );
    expect(child.stdout).toContain('OPS_TOOLCTX_ESTIMATE_PER_100_REAL {"n":1,"p10":100,');
    expect(child.stdout).toContain('OPS_TOOLCTX_SIZE_BUCKETS {"50k-100k":1}');
    expect(child.stdout).toContain('OPS_TOOLCTX_RUNS {"chatRuns":1,"runsWithTools":1}');
    expect(child.stdout).toContain(
      'OPS_TOOLCTX_USED [{"tool":"web_search","calls":2,"runs":1,"failed":1,',
    );
    expect(child.stdout).not.toContain('"tool":"settings_list"');
    expect(child.stdout).toContain("OPS_DONE");
    for (const leaked of ["Osaka", "secret-result", "owner:a", "OPS_SEALED"])
      expect(child.stdout).not.toContain(leaked);
  });

  it("inbox-requeue puts unhandled events whose content is still kept, and mails that can be read again, back in the queue with their tries reset, and leaves the rest alone", () => {
    const directory = temporary();
    const database = path.join(directory, "product.sqlite");
    const seeded = spawnSync(
      process.execPath,
      [
        "--no-warnings",
        "-e",
        `const { DatabaseSync } = require("node:sqlite");
const db = new DatabaseSync(process.argv[1]);
db.exec("CREATE TABLE inbox_events (id TEXT, source_kind TEXT, summary_ref TEXT, status TEXT, outcome TEXT, reason_code TEXT, run_id TEXT, failures INTEGER, not_before TEXT, updated_at TEXT)");
db.exec("INSERT INTO inbox_events VALUES ('kept', 'mail', 'inbox-summary:kept', 'failed', NULL, 'run_failed', 'run:inbox:1', 3, NULL, '2026-12-11T12:38:00.000Z')");
db.exec("INSERT INTO inbox_events VALUES ('swept', 'mail', NULL, 'failed', NULL, 'stalled', NULL, 3, NULL, '2026-12-11T12:38:00.000Z')");
db.exec("INSERT INTO inbox_events VALUES ('lost', 'project', NULL, 'failed', NULL, 'stalled', NULL, 3, NULL, '2026-12-11T12:38:00.000Z')");
db.exec("INSERT INTO inbox_events VALUES ('done', 'mail', NULL, 'done', 'silent', 'kept_silent', 'run:inbox:2', 0, NULL, '2026-12-11T12:38:00.000Z')");`,
        database,
      ],
      { encoding: "utf8" },
    );
    expect(seeded.status, seeded.stderr).toBe(0);
    const runuser = path.join(directory, "runuser");
    writeFileSync(
      runuser,
      `#!/bin/bash\necho "runuser $1 $2" >> ${JSON.stringify(path.join(directory, "calls"))}\nshift 3\nexec "$@"\n`,
    );
    chmodSync(runuser, 0o755);
    const { child } = run("inbox-requeue", directory, {
      HIMAWARI_OPS_NODE: process.execPath,
      HIMAWARI_OPS_DATABASE: database,
      HIMAWARI_OPS_RUNUSER: runuser,
      HIMAWARI_OPS_SERVICE_ACCOUNT: os.userInfo().username,
    });
    expect(child.status, child.stderr).toBe(0);
    expect(child.stdout).toContain('{"source":"mail","reason":"run_failed","kept":1,"n":1}');
    expect(child.stdout).toContain("OPS_INBOX_REQUEUED 2");
    expect(readFileSync(path.join(directory, "calls"), "utf8")).toContain(
      `runuser -u ${os.userInfo().username}`,
    );
    const rows = spawnSync(
      process.execPath,
      [
        "--no-warnings",
        "-e",
        `const { DatabaseSync } = require("node:sqlite");
console.log(JSON.stringify(new DatabaseSync(process.argv[1]).prepare("SELECT id, status, failures, reason_code AS reason, run_id AS run FROM inbox_events ORDER BY id").all()));`,
        database,
      ],
      { encoding: "utf8" },
    );
    expect(JSON.parse(rows.stdout)).toEqual([
      { id: "done", status: "done", failures: 0, reason: "kept_silent", run: "run:inbox:2" },
      { id: "kept", status: "queued", failures: 0, reason: null, run: null },
      { id: "lost", status: "failed", failures: 3, reason: "stalled", run: null },
      { id: "swept", status: "queued", failures: 0, reason: null, run: null },
    ]);
  });

  it("[I-261218-wmkg] request-shapes-restore lists snapshots, counts what a snapshot can put back, and on apply only inserts rows that are missing and whose usage is still there", () => {
    const directory = temporary();
    const schema = `CREATE TABLE model_usage_observations (owner_id TEXT, agent_id TEXT, run_id TEXT, invocation_id TEXT, occurred_at TEXT, PRIMARY KEY (owner_id, agent_id, run_id, invocation_id));
CREATE TABLE model_request_shapes (owner_id TEXT, agent_id TEXT, run_id TEXT, invocation_id TEXT, shape TEXT, occurred_at TEXT, PRIMARY KEY (owner_id, agent_id, run_id, invocation_id), FOREIGN KEY (owner_id, agent_id, run_id, invocation_id) REFERENCES model_usage_observations(owner_id, agent_id, run_id, invocation_id) ON DELETE CASCADE);
CREATE TABLE model_request_parts (owner_id TEXT, agent_id TEXT, run_id TEXT, invocation_id TEXT, parts TEXT, PRIMARY KEY (owner_id, agent_id, run_id, invocation_id), FOREIGN KEY (owner_id, agent_id, run_id, invocation_id) REFERENCES model_usage_observations(owner_id, agent_id, run_id, invocation_id) ON DELETE CASCADE);`;
    const product = path.join(directory, "product.sqlite");
    const backupCopy = path.join(directory, "backup-copy.sqlite");
    const usage = (db, call, at) =>
      db.prepare("INSERT INTO model_usage_observations VALUES ('o', 'a', 'r', ?, ?)").run(call, at);
    const shape = (db, call, value, at) =>
      db
        .prepare("INSERT INTO model_request_shapes VALUES ('o', 'a', 'r', ?, ?, ?)")
        .run(call, value, at);
    const parts = (db, call, value) =>
      db.prepare("INSERT INTO model_request_parts VALUES ('o', 'a', 'r', ?, ?)").run(call, value);
    const live = new DatabaseSync(product);
    live.exec(schema);
    usage(live, "old-1", "2026-12-14T10:00:00.000Z");
    usage(live, "old-2", "2026-12-15T10:00:00.000Z");
    usage(live, "gap", "2026-12-16T10:00:00.000Z");
    usage(live, "new", "2026-12-16T23:00:00.000Z");
    shape(live, "new", "kept-live", "2026-12-16T23:00:00.000Z");
    parts(live, "new", "kept-live");
    live.close();
    const snapshot = new DatabaseSync(backupCopy);
    snapshot.exec(schema);
    usage(snapshot, "old-1", "2026-12-14T10:00:00.000Z");
    usage(snapshot, "old-2", "2026-12-15T10:00:00.000Z");
    usage(snapshot, "vanished", "2026-12-13T10:00:00.000Z");
    usage(snapshot, "new", "2026-12-16T23:00:00.000Z");
    shape(snapshot, "old-1", "from-backup", "2026-12-14T10:00:00.000Z");
    shape(snapshot, "old-2", "from-backup", "2026-12-15T10:00:00.000Z");
    shape(snapshot, "vanished", "from-backup", "2026-12-13T10:00:00.000Z");
    shape(snapshot, "new", "stale-backup", "2026-12-16T23:00:00.000Z");
    parts(snapshot, "old-1", "from-backup");
    snapshot.close();
    const workRoot = path.join(directory, "backup-work");
    mkdirSync(workRoot);
    const settings = path.join(directory, "settings.json");
    writeFileSync(
      settings,
      JSON.stringify({
        repository: "rclone:secret-bucket/restic",
        resticPath: path.join(directory, "restic"),
        workRoot,
      }),
    );
    writeFileSync(
      path.join(directory, "restic"),
      `#!/bin/bash
echo "restic $*" >> ${JSON.stringify(path.join(directory, "calls"))}
if [[ "$1" == snapshots ]]; then echo '[{"short_id":"1a2b3c4d","time":"2026-12-15T23:20:11Z","tags":["hourly","auto-hourly-20261215T232000Z"]}]'; exit 0; fi
if [[ "$1" == restore && "$2" == 1a2b3c4d ]]; then
  target="$4"; include="$6"
  mkdir -p "$target$(dirname "$include")"
  cp ${JSON.stringify(backupCopy)} "$target$include"
  exit 0
fi
exit 9
`,
    );
    chmodSync(path.join(directory, "restic"), 0o755);
    const runuser = path.join(directory, "runuser");
    writeFileSync(
      runuser,
      `#!/bin/bash\necho "runuser $1 $2" >> ${JSON.stringify(path.join(directory, "calls"))}\nshift 3\nexec "$@"\n`,
    );
    chmodSync(runuser, 0o755);
    const environment = {
      HIMAWARI_OPS_NODE: process.execPath,
      HIMAWARI_OPS_DATABASE: product,
      HIMAWARI_OPS_RUNUSER: runuser,
      HIMAWARI_OPS_CHOWN: "true",
      HIMAWARI_OPS_PYTHON: "python3",
      HIMAWARI_OPS_BACKUP_SETTINGS: settings,
      HIMAWARI_OPS_SERVICE_ACCOUNT: os.userInfo().username,
    };
    const listed = run("request-shapes-restore", directory, environment, "\n").child;
    expect(listed.status, listed.stderr).toBe(0);
    expect(listed.stdout).toContain("OPS_RESTORE_SNAPSHOT 1a2b3c4d 2026-12-15T23:20:11Z hourly");
    expect(listed.stdout).not.toContain("auto-hourly");
    const counted = run("request-shapes-restore", directory, environment, "1a2b3c4d\n").child;
    expect(counted.status, counted.stderr).toBe(0);
    const tableLine = (stdout, table) =>
      JSON.parse(
        stdout
          .split("\n")
          .find((line) => line.startsWith("OPS_RESTORE_TABLE ") && line.includes(`"${table}"`))
          .slice("OPS_RESTORE_TABLE ".length),
      );
    expect(tableLine(counted.stdout, "model_request_shapes")).toMatchObject({
      in_snapshot: 4,
      in_production: 1,
      to_insert: 2,
    });
    expect(tableLine(counted.stdout, "model_request_parts")).toMatchObject({ to_insert: 1 });
    expect(counted.stdout).not.toContain("OPS_RESTORE_INSERTED");
    const untouched = new DatabaseSync(product, { readOnly: true });
    expect(untouched.prepare("SELECT count(*) AS n FROM model_request_shapes").get().n).toBe(1);
    untouched.close();
    const applied = run("request-shapes-restore", directory, environment, "1a2b3c4d:apply\n").child;
    expect(applied.status, applied.stderr).toBe(0);
    expect(applied.stdout).toContain("OPS_RESTORE_INSERTED model_request_shapes 2");
    expect(applied.stdout).toContain("OPS_RESTORE_INSERTED model_request_parts 1");
    expect(applied.stdout).toContain(
      'OPS_RESTORE_USAGE_WITHOUT_SHAPES_AFTER [{"day":"2026-12-16","n":1}]',
    );
    const after = new DatabaseSync(product, { readOnly: true });
    expect(
      after
        .prepare("SELECT invocation_id AS call, shape FROM model_request_shapes ORDER BY 1")
        .all(),
    ).toEqual([
      { call: "new", shape: "kept-live" },
      { call: "old-1", shape: "from-backup" },
      { call: "old-2", shape: "from-backup" },
    ]);
    expect(after.prepare("SELECT count(*) AS n FROM model_request_parts").get().n).toBe(2);
    after.close();
    for (const output of [listed.stdout, counted.stdout, applied.stdout])
      expect(output).not.toContain("secret-bucket");
    expect(readdirSync(workRoot, { withFileTypes: true }).length).toBe(0);
    const refused = run("request-shapes-restore", directory, environment, "../etc\n").child;
    expect(refused.status).toBe(64);
  });

  it("model-wait times the model host, Magpie's own per-request numbers and each tool, without any conversation text", () => {
    const directory = temporary();
    const database = path.join(directory, "product.sqlite");
    const routing = path.join(directory, "routing");
    const curlCalls = path.join(directory, "curl-calls");
    const curl = path.join(directory, "curl");
    mkdirSync(routing);
    writeFileSync(
      curl,
      `#!/usr/bin/env bash\nprintf '%s\\n' "$*" >> "${curlCalls}"\necho "connect=0.002 first=0.151 code=401"\n`,
      { mode: 0o755 },
    );
    writeFileSync(
      path.join(routing, "2026-12-21.jsonl"),
      `${JSON.stringify({
        time: "2026-12-21T02:00:00.5Z",
        model: "claude-2/claude-sonnet-5-5",
        effort: "medium",
        status: 200,
        ttft: 3105,
        firstText: 3120,
        ms: 9000,
        out: 210,
        bytes: 300000,
        prompt: { tokens: 120000, parts: [{ items: [{ name: "secret dinner" }] }] },
        conv: "secret-conversation",
        error: "secret reply",
        tries: [{ net: { own: 4, reused: true, wait: 3000.44, host: "secret-host" } }],
      })}\nnot json\n`,
    );
    const seeded = spawnSync(
      process.execPath,
      [
        "--no-warnings",
        "-e",
        `const { DatabaseSync } = require("node:sqlite");
const db = new DatabaseSync(process.argv[1]);
db.exec("CREATE TABLE tool_call_observations (tool TEXT, duration_ms INTEGER, occurred_at TEXT)");
const add = db.prepare("INSERT INTO tool_call_observations VALUES (?, ?, ?)");
for (const ms of [900, 1100, 5000]) add.run("web_search", ms, process.argv[2]);
add.run("secret dinner", 10, process.argv[2]);
add.run("web_fetch", null, process.argv[2]);`,
        database,
        new Date().toISOString(),
      ],
      { encoding: "utf8" },
    );
    expect(seeded.status, seeded.stderr).toBe(0);
    const { child } = run("model-wait", directory, {
      HIMAWARI_OPS_NODE: process.execPath,
      HIMAWARI_OPS_DATABASE: database,
      HIMAWARI_OPS_CURL: curl,
      HIMAWARI_OPS_MAGPIE_ROUTING: routing,
    });
    expect(child.status, child.stderr).toBe(0);
    expect(child.stdout.match(/OPS_MODEL_NETWORK new_connection \d connect=0\.002/g)).toHaveLength(
      5,
    );
    expect(child.stdout).toContain("OPS_MODEL_ROUTING_DAYS 2026-12-21");
    const line = child.stdout.split("\n").find((entry) => entry.startsWith("OPS_MODEL_ROUTING {"));
    expect(JSON.parse(line.slice("OPS_MODEL_ROUTING ".length))).toEqual({
      time: "2026-12-21T02:00:00.500Z",
      model: "claude-2/claude-sonnet-5-5",
      effort: "medium",
      status: 200,
      tries: 1,
      ttft: 3105,
      firstText: 3120,
      ms: 9000,
      prompt: 120000,
      out: 210,
      bytes: 300000,
      net: { own: 4, reused: true, wait: 3000.4 },
    });
    expect(child.stdout).toContain("OPS_MODEL_ROUTING unreadable");
    expect(child.stdout).toMatch(/OPS_TOOL_TIME \S+ web_search n=3 median=1100 max=5000/);
    expect(child.stdout).toMatch(/OPS_TOOL_TIME \S+ other n=1 median=10 max=10/);
    expect(child.stdout).not.toContain("secret");
    const calls = readFileSync(curlCalls, "utf8");
    expect(calls).toContain("https://api.anthropic.com/v1/messages");
    expect(calls).not.toMatch(/api-key|authorization/iu);
  });

  it("disk-use says which folders, which part of the release packets and which Docker images take the disk, and never names a file inside a computer or a conversation", () => {
    const directory = temporary();
    const disk = path.join(directory, "disk");
    const deployBase = path.join(disk, "deploy");
    const stateRoot = path.join(disk, "himawari");
    const computers = path.join(disk, "computers");
    const fill = (file, kilobytes) => {
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(file, Buffer.alloc(kilobytes * 1024, 1));
    };
    fill(path.join(deployBase, "production/one-change-packet-01/materials/big"), 3072);
    fill(path.join(deployBase, "production/two-change-packet-01/materials/big"), 2048);
    fill(path.join(stateRoot, "workspace/thread-1/secret-dinner/big"), 2048);
    fill(path.join(computers, "computers/secret-owner/big"), 2048);
    for (const day of ["20261220", "20261221"])
      fill(path.join(stateRoot, `c46ff048e286d-${day}-evidence/copy`), 1024);
    fill(path.join(stateRoot, "state/data/chat-uploads/secret-photo"), 1024);
    const browser = path.join(computers, "computers/one-browser");
    fill(path.join(browser, "disk.img"), 4);
    fill(path.join(browser, "home/secret-report"), 1024);
    fill(path.join(browser, "home/.himawari/browser/profile/Default/Cache/secret-page"), 1024);
    const computersConfig = path.join(directory, "etc/himawari-computers/config.json");
    mkdirSync(path.dirname(computersConfig), { recursive: true });
    writeFileSync(computersConfig, JSON.stringify({ stateDirectory: computers }));
    const docker = path.join(directory, "docker");
    writeFileSync(
      docker,
      '#!/bin/bash\ncase "$1 $2" in "system df") echo "type=Images total=4 active=2 size=9GB reclaimable=5GB" ;; "image ls") echo "himawari/project:abc id=1 size=4GB created=2026" ;; *) exit 3 ;; esac\n',
    );
    chmodSync(docker, 0o755);
    const { child } = run("disk-use", directory, {
      HIMAWARI_OPS_DISK_USE_ROOT: disk,
      HIMAWARI_OPS_DISK_USE_FLOOR: "1048576",
      HIMAWARI_OPS_DEPLOY_BASE: deployBase,
      HIMAWARI_OPS_STATE_ROOT: stateRoot,
      HIMAWARI_OPS_COMPUTERS_CONFIG: computersConfig,
      HIMAWARI_OPS_DOCKER: docker,
    });
    expect(child.status, child.stderr).toBe(0);
    expect(child.stdout).toMatch(/OPS_DISK_USE_ROOT total_mb=\d+ used_mb=\d+ free_mb=\d+/);
    expect(child.stdout).toMatch(/OPS_DISK_USE mb=5 folders=2 \S+\/deploy\/production\n/);
    expect(child.stdout).toContain("OPS_DISK_USE_PACKETS mb=5 packets=2 materials");
    expect(child.stdout).toMatch(/OPS_DISK_USE mb=2 folders=1 \S+\/workspace\/thread-1\n/);
    expect(child.stdout).toMatch(/OPS_DISK_USE mb=\d folders=2 \S+\/computers\/computers\n/);
    expect(child.stdout).toMatch(
      /OPS_DATA_FOLDER kb=20\d\d count=2 \S+\/himawari\/\*-\*-evidence\n/,
    );
    expect(child.stdout).toMatch(
      /OPS_DATA_FOLDER kb=10\d\d count=1 \S+\/state\/data\/chat-uploads\n/,
    );
    expect(child.stdout).toMatch(
      /OPS_DATA_FOLDER kb=10\d\d count=1 browser-profile\/Default\/Cache\n/,
    );
    expect(child.stdout).not.toContain("secret");
    expect(child.stdout).toContain("OPS_DISK_USE_DOCKER type=Images total=4 active=2 size=9GB");
    expect(child.stdout).toContain("OPS_DISK_USE_IMAGE himawari/project:abc id=1 size=4GB");
    expect(child.stdout).toContain("OPS_DISK_USE_VOLUME unavailable exit=3");
    expect(child.stdout).toContain("OPS_DONE");
  });

  it("db-size reports file size, the largest tables, payload bytes by purpose, day, trace event type and operation kind, without any conversation text", () => {
    const directory = temporary();
    const database = path.join(directory, "product.sqlite");
    const now = new Date().toISOString();
    const seeded = spawnSync(
      process.execPath,
      [
        "--no-warnings",
        "-e",
        `const { DatabaseSync } = require("node:sqlite");
const [file, at] = [process.argv[1], process.argv[2]];
const db = new DatabaseSync(file);
db.exec("CREATE TABLE runs (id TEXT, created_at TEXT)");
db.exec("CREATE TABLE payloads (ref TEXT, owner_id TEXT, agent_id TEXT, ciphertext BLOB, created_at TEXT)");
db.exec("CREATE TABLE run_payload_artifacts (owner_id TEXT, agent_id TEXT, payload_ref TEXT, purpose TEXT, operation_key TEXT)");
db.exec("CREATE TABLE trace_events (event_type TEXT, payload_ref TEXT, recorded_at TEXT)");
db.prepare("INSERT INTO runs VALUES ('run:1', ?)").run(at);
db.prepare("INSERT INTO payloads VALUES ('p1', 'o', 'a', zeroblob(2097152), ?)").run(at);
db.prepare("INSERT INTO payloads VALUES ('p2', 'o', 'a', CAST('secret dinner' AS BLOB), ?)").run(at);
db.exec("INSERT INTO run_payload_artifacts VALUES ('o', 'a', 'p1', 'trace', 'runtime:run:1:provider_request:runtime-payload-1')");
db.exec("INSERT INTO run_payload_artifacts VALUES ('o', 'a', 'p2', 'context', 'secret dinner')");
db.prepare("INSERT INTO payloads VALUES ('p3', 'o', 'a', zeroblob(1048576), ?)").run(at);
db.prepare("INSERT INTO payloads VALUES ('p4', 'o', 'a', zeroblob(1048576), ?)").run(at);
db.prepare("INSERT INTO payloads VALUES ('p5', 'o', 'a', zeroblob(524288), ?)").run(at);
db.prepare("INSERT INTO payloads VALUES ('p6', 'o', 'a', zeroblob(3145728), ?)").run(at);
db.prepare("INSERT INTO payloads VALUES ('p7', 'o', 'a', zeroblob(1024), ?)").run(at);
db.exec("INSERT INTO run_payload_artifacts VALUES ('o', 'a', 'p3', 'runtime_history', 'message:private:sha256-aa')");
db.exec("INSERT INTO run_payload_artifacts VALUES ('o', 'a', 'p4', 'runtime_history', 'message:private:sha256-aa')");
db.exec("INSERT INTO run_payload_artifacts VALUES ('o', 'a', 'p5', 'runtime_history', 'message:private:sha256-bb')");
db.exec("INSERT INTO run_payload_artifacts VALUES ('o', 'a', 'p7', 'runtime_history', 'snapshot:runtime-history-1')");
db.exec("INSERT INTO run_payload_artifacts VALUES ('o', 'a', 'p6', 'trace', 'runtime:run:main:7:message:runtime-payload:01J9')");
db.prepare("INSERT INTO trace_events VALUES ('model.message', 'p2', ?)").run(at);
db.exec("CREATE TABLE perception_records (type TEXT, evidence TEXT)");
db.exec("INSERT INTO perception_records VALUES ('photo.asset', 'secret dinner'), ('photo.asset', 'x'), ('location.visit', 'secret dinner')");
db.exec("CREATE TABLE web_push_outbox (kind TEXT, channel TEXT, created_at TEXT)");
db.prepare("INSERT INTO web_push_outbox VALUES ('run', 'apns', ?)").run(at);
db.exec("INSERT INTO web_push_outbox VALUES ('reminder', 'web_push', '2026-10-01T00:00:00.000Z')");
db.exec("CREATE TABLE web_push_attempts (channel TEXT, status TEXT, updated_at TEXT)");
db.prepare("INSERT INTO web_push_attempts VALUES ('apns', 'sent', ?)").run(at);
db.exec("INSERT INTO web_push_attempts VALUES ('web_push', 'gone', '2026-10-01T00:00:00.000Z')");`,
        database,
        now,
      ],
      { encoding: "utf8" },
    );
    expect(seeded.status, seeded.stderr).toBe(0);
    const { child } = run("db-size", directory, {
      HIMAWARI_OPS_NODE: process.execPath,
      HIMAWARI_OPS_DATABASE: database,
    });
    expect(child.status, child.stderr).toBe(0);
    expect(child.stdout).toMatch(
      /OPS_DB_SIZE file=\d+\.\dMB free=\d+\.\dMB page=\d+ auto_vacuum=none disk_free=\d+\.\dMB/,
    );
    expect(child.stdout).toContain(
      "OPS_DB_CONVERSION snapshots=1 snapshot_runs_without_record=absent recorded_runs=absent old_copies=2",
    );
    expect(child.stdout).toContain(
      "OPS_DB_RUN_LOGS expired_runs=absent trace_rows=1 oldest_trace=",
    );
    expect(child.stdout).toContain(
      "OPS_DB_TABLE_ROWS payloads=7 perception_records=3 run_payload_artifacts=7 runs=1 trace_events=1 web_push_attempts=2 web_push_outbox=2",
    );
    expect(child.stdout).toContain("OPS_DB_PERCEPTION_TYPES location.visit=1 photo.asset=2\n");
    expect(child.stdout).toMatch(/OPS_DB_OBJECT payloads 7\.\dMB/);
    expect(child.stdout).toContain("OPS_DB_PAYLOAD_PURPOSE trace rows=2 5.0MB");
    expect(child.stdout).toContain(`OPS_DB_PAYLOAD_DAY ${now.slice(0, 10)} trace rows=2 5.0MB`);
    expect(child.stdout).toContain(`OPS_DB_RUNS_DAY ${now.slice(0, 10)}=1`);
    expect(child.stdout).toContain("OPS_DB_TRACE_TYPE all model.message rows=1 0.0MB largest=0KB");
    expect(child.stdout).toContain("OPS_DB_TRACE_TYPE 7d model.message rows=1 0.0MB largest=0KB");
    expect(child.stdout).toContain(
      "OPS_DB_ARTIFACT_KIND all trace runtime:provider_request rows=1 2.0MB largest=2048KB",
    );
    expect(child.stdout).toContain(
      "OPS_DB_ARTIFACT_KIND 7d trace runtime:provider_request rows=1 2.0MB largest=2048KB",
    );
    expect(child.stdout).toContain(
      "OPS_DB_ARTIFACT_KIND all context other rows=1 0.0MB largest=0KB",
    );
    expect(child.stdout).toContain(
      "OPS_DB_ARTIFACT_KIND all trace runtime:message rows=1 3.0MB largest=3072KB",
    );
    expect(child.stdout).toContain(
      "OPS_DB_CONVERSATION all rows=3 distinct=2 stored=2.5MB unique=1.5MB largest=1024KB",
    );
    expect(child.stdout).toContain(
      "OPS_DB_CONVERSATION 7d rows=3 distinct=2 stored=2.5MB unique=1.5MB largest=1024KB",
    );
    expect(child.stdout).toContain("OPS_DB_TRACE_ALSO_ARTIFACT rows=1");
    expect(child.stdout).not.toContain("secret dinner");
    expect(child.stdout).toContain(
      `OPS_WEB_PUSH_OUTBOX [{"channel":"apns","kind":"run","n":1,"last_30d":1,"last_created":"${now}"},{"channel":"web_push","kind":"reminder","n":1,"last_30d":0,"last_created":"2026-10-01T00:00:00.000Z"}]`,
    );
    expect(child.stdout).toContain(
      `OPS_WEB_PUSH_ATTEMPTS [{"channel":"apns","status":"sent","n":1,"last_30d":1,"last_updated":"${now}"},{"channel":"web_push","status":"gone","n":1,"last_30d":0,"last_updated":"2026-10-01T00:00:00.000Z"}]`,
    );
    expect(child.stdout).toContain("OPS_APNS_REGISTRATIONS absent");
    expect(child.stdout).not.toContain("secret-endpoint");
    expect(child.stdout).toContain("OPS_DONE");
  });

  it("developer-numbers sums each release's tasks, speed and cache and lists the runs worth a look, without any conversation text", () => {
    const directory = temporary();
    const database = path.join(directory, "product.sqlite");
    const at = (minutesAgo) => new Date(Date.now() - minutesAgo * 60 * 1000).toISOString();
    const seeded = spawnSync(
      process.execPath,
      [
        "--no-warnings",
        "-e",
        `const { DatabaseSync } = require("node:sqlite");
const [file, t] = [process.argv[1], JSON.parse(process.argv[2])];
const db = new DatabaseSync(file);
db.exec("CREATE TABLE runs (id TEXT, owner_id TEXT, thread_id TEXT, status TEXT, created_at TEXT, updated_at TEXT)");
db.exec("CREATE TABLE service_release_starts (release TEXT, started_at TEXT)");
db.exec("CREATE TABLE run_first_text_observations (run_id TEXT, first_text_at TEXT)");
db.exec("CREATE TABLE tool_call_observations (run_id TEXT, outcome TEXT, tool TEXT, duration_ms INTEGER, occurred_at TEXT)");
db.exec("CREATE TABLE owner_run_stops (run_id TEXT)");
db.exec("CREATE TABLE approval_requests (run_id TEXT, status TEXT)");
db.exec("CREATE TABLE model_usage_observations (run_id TEXT, purpose TEXT, model TEXT, input_tokens INTEGER, cache_read_tokens INTEGER, cache_reported INTEGER, occurred_at TEXT, invocation_id TEXT, output_tokens INTEGER, cache_write_tokens INTEGER DEFAULT 0)");
db.exec("CREATE TABLE model_request_parts (run_id TEXT, invocation_id TEXT, parts TEXT)");
db.exec("CREATE TABLE model_invocation_identities (run_id TEXT, invocation_id TEXT, pricing_input REAL, pricing_cache_read REAL, pricing_cache_write REAL)");
db.exec("CREATE TABLE model_budget_allocations (model_ref TEXT, estimated_cost_micros INTEGER, actual_cost_micros INTEGER, reserved_at TEXT, operation_key TEXT)");
db.exec("CREATE TABLE model_request_shapes (run_id TEXT, invocation_id TEXT, shape TEXT, compared_invocation_id TEXT, miss_cause TEXT, missed_tokens INTEGER)");
db.exec("CREATE TABLE memory_change_batches (kind TEXT, started_at TEXT, undone_at TEXT)");
db.exec("CREATE TABLE run_ending_observations (run_id TEXT, ending TEXT, confidence INTEGER, steps_succeeded INTEGER, steps_failed INTEGER, waiting INTEGER, went_on INTEGER, would_go_on INTEGER, first_gap TEXT, unchecked_reason TEXT, recorded_at TEXT)");
for (const row of [["run:done", "done", 910, 3, 0, 0, 1, 0, "unproven", null], ["run:chat", "chat", 960, 0, 0, 0, 0, 0, null, null], ["run:talk", "chat", 990, 0, 0, 0, 0, 0, null, null], ["run:short", "untried", 940, 0, 1, 0, 0, 1, null, null], ["run:dark", "unchecked", null, 1, 0, 0, 0, 0, null, "UNAVAILABLE"]])
  db.prepare("INSERT INTO run_ending_observations VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)").run(...row, t.after);
db.prepare("INSERT INTO service_release_starts VALUES ('old1111', ?)").run(t.old);
db.prepare("INSERT INTO service_release_starts VALUES ('new2222', ?)").run(t.release);
for (const [id, status, created, updated] of [["run:done", "completed", t.before, t.before], ["run:broke", "failed", t.after, t.after], ["run:stop", "cancelled", t.after, t.after], ["run:hang", "running", t.hang, t.hang]])
  db.prepare("INSERT INTO runs VALUES (?, 'owner:a', 'thread:dinner plans', ?, ?, ?)").run(id, status, created, updated);
db.prepare("INSERT INTO run_first_text_observations VALUES ('run:done', ?)").run(t.before);
db.exec("INSERT INTO owner_run_stops VALUES ('run:stop')");
db.prepare("INSERT INTO tool_call_observations VALUES ('run:broke', 'failed', 'web_fetch', 4200, ?)").run(t.after);
db.prepare("INSERT INTO tool_call_observations VALUES ('run:done', 'not_dispatched', 'write', 30, ?)").run(t.before);
db.prepare("INSERT INTO tool_call_observations VALUES ('run:done', 'succeeded', 'read', 30, ?)").run(t.before);
db.prepare("INSERT INTO model_usage_observations VALUES ('run:broke', 'chat', 'm', 1000, 900, 1, ?, 'inv:1', 50, 100)").run(t.after);
db.prepare("INSERT INTO model_usage_observations VALUES ('run:broke', 'chat', 'm', 1200, 0, 1, ?, 'inv:2', 40, 1200)").run(t.afterLater);
db.prepare("INSERT INTO model_usage_observations VALUES ('run:broke', 'chat', 'm', 1300, 1200, 1, ?, 'inv:3', 40, 100)").run(t.afterLast);
db.exec("INSERT INTO model_invocation_identities VALUES ('run:broke', 'inv:1', 2, 0.1, 2.5)");
const said = ["history", "owner", "owner-message", 50, "d2"];
const tool = ["tools", "tool", "bash", 100, "d1"];
const asked = ["message", "owner", "dinner plans at eight", 20, "d4"];
const insertParts = db.prepare("INSERT INTO model_request_parts VALUES ('run:broke', ?, ?)");
insertParts.run("inv:1", JSON.stringify([tool, said, ["history", "tool_result", "web_fetch", 800, "d3"], asked]));
insertParts.run("inv:2", JSON.stringify([tool, said, ["history", "tool_result", "web_fetch", 10, "d9"], asked, ["steps", "assistant", "assistant", 30, "d5"]]));
insertParts.run("inv:3", JSON.stringify([tool, said, ["history", "tool_result", "web_fetch", 10, "d9"], asked, ["steps", "assistant", "assistant", 30, "d5"], ["steps", "tool_call", "bash", 5, "d6"]]));
db.prepare("INSERT INTO model_request_shapes VALUES ('run:broke', 'inv:2', ?, 'inv:1', 'tools_changed', 1100)").run(JSON.stringify({ system: "dinner plans" }));
db.prepare("INSERT INTO model_budget_allocations VALUES ('magpie:deepseek', 9000, 1400, ?, 'model-invocation:inv:1')").run(t.after);
db.prepare("INSERT INTO memory_change_batches VALUES ('dream', ?, ?)").run(t.after, t.after);`,
        database,
        JSON.stringify({
          old: at(3000),
          before: at(2000),
          release: at(600),
          after: at(300),
          afterLater: at(299),
          afterLast: at(298),
          hang: at(60),
        }),
      ],
      { encoding: "utf8" },
    );
    expect(seeded.status).toBe(0);
    const deployBase = path.join(directory, "deploy");
    const mirror = path.join(deployBase, "ops-mirror.git");
    mkdirSync(path.join(deployBase, "production", "release-commits"), { recursive: true });
    const git = (...args) =>
      spawnSync("git", ["-C", mirror, "-c", "user.name=t", "-c", "user.email=t@t", ...args], {
        encoding: "utf8",
      });
    mkdirSync(mirror);
    git("init", "-q");
    git("commit", "-q", "--allow-empty", "-m", "开发者页加时间范围 (#42)");
    const commit = git("rev-parse", "HEAD").stdout.trim();
    git(
      "commit",
      "-q",
      "--allow-empty",
      "-m",
      "Merge pull request #43 from sixianli/claude/x",
      "-m",
      "版本号改成日期加当天序号",
    );
    const merge = git("rev-parse", "HEAD").stdout.trim();
    writeFileSync(path.join(deployBase, "production", "release-commits", "old1111"), `${merge}\n`);
    writeFileSync(path.join(deployBase, "production", "release-commits", "new2222"), `${commit}\n`);
    const { child } = run("developer-numbers", directory, {
      HIMAWARI_OPS_NODE: process.execPath,
      HIMAWARI_OPS_DATABASE: database,
      HIMAWARI_OPS_DEPLOY_BASE: deployBase,
    });
    expect(child.status).toBe(0);
    expect(child.stdout).toMatch(
      /OPS_DEVELOPER_RELEASE \{"release":"old1111",[^\n]*"finished":1,"completed":1,"failed":0,"stopped":0,"first_text_p50_ms":0,"first_text_n":1,/u,
    );
    expect(child.stdout).toMatch(
      /OPS_DEVELOPER_RELEASE \{"release":"new2222",[^\n]*"finished":2,"completed":0,"failed":1,"stopped":1,[^\n]*"cache_calls":3,"cache_rate":0.6\}/u,
    );
    expect(child.stdout.match(/^OPS_DEVELOPER_DAY /gmu).length).toBeGreaterThanOrEqual(2);
    expect(child.stdout).toMatch(
      /OPS_DEVELOPER_DAY \{"day":"[0-9-]{10}","finished":1,"completed":1,"failed":0,"stopped":0,"first_text_p50_ms":0,"first_text_n":1,/u,
    );
    expect(child.stdout).toMatch(
      /OPS_DEVELOPER_RUN \{"id":"run:broke",[^\n]*"reasons":\["failed","tool_failed"\]\}/u,
    );
    expect(child.stdout).toMatch(
      /OPS_DEVELOPER_RUN \{"id":"run:stop",[^\n]*"reasons":\["stopped"\]\}/u,
    );
    expect(child.stdout).toMatch(
      /OPS_DEVELOPER_RUN \{"id":"run:hang",[^\n]*"reasons":\["stuck"\]\}/u,
    );
    expect(child.stdout).not.toMatch(/OPS_DEVELOPER_RUN \{"id":"run:done"/u);
    expect(child.stdout).toContain(
      `OPS_DEVELOPER_RELEASE_COMMIT {"release":"new2222","commit":"${commit}","pr":42,"subject":"开发者页加时间范围"}`,
    );
    expect(child.stdout).toContain(
      `OPS_DEVELOPER_RELEASE_COMMIT {"release":"old1111","commit":"${merge}","pr":43,"subject":"版本号改成日期加当天序号"}`,
    );
    expect(child.stdout.match(/^OPS_DEVELOPER_RUNROW /gmu)).toHaveLength(4);
    expect(child.stdout).toMatch(
      /OPS_DEVELOPER_RUNROW \{"id":"run:broke","t":"[^"]+","e":"[^"]+","s":"failed","f":null,"k":1,"x":1,"p":0,"n":0\}/u,
    );
    expect(child.stdout).toMatch(
      /OPS_DEVELOPER_CALL \{"t":"[^"]+","run":"run:broke","p":"chat","m":"m","i":1000,"c":900,"o":50,"r":1,"w":null,"x":null,"v":0\}/u,
    );
    expect(child.stdout).toMatch(
      /OPS_DEVELOPER_CALL \{"t":"[^"]+","run":"run:broke","p":"chat","m":"m","i":1200,"c":0,"o":40,"r":1,"w":"tools_changed","x":1100,"v":1\}/u,
    );
    expect(child.stdout.match(/^OPS_DEVELOPER_REWRITE /gmu)).toHaveLength(1);
    expect(child.stdout).toMatch(
      /OPS_DEVELOPER_REWRITE \{"t":"[^"]+","run":"run:broke","p":"chat","i":1200,"c":0,"w":"tools_changed","gap_s":60,"before_n":4,"now_n":5,"at":2,"kept":150,"resent":20,"was":\["history","tool_result","web_fetch",800\],"now":\["history","tool_result","web_fetch",10\],"gone":\{"history tool_result web_fetch":\[1,800\]\},"added":\{"steps assistant assistant":\[1,30\],"history tool_result web_fetch":\[1,10\]\}\}/u,
    );
    expect(child.stdout).toContain(
      'OPS_DEVELOPER_REWRITES {"chat":{"compared":2,"appended":1,"rewritten":1}}',
    );
    expect(child.stdout).toMatch(
      /OPS_DEVELOPER_CACHE_WRITE \{"purpose":"chat","model":"m","calls":3,"input":3500,"read":2100,"written":1400,"price_input":2,"price_read":0.1,"price_write":2.5\}/u,
    );
    expect(child.stdout).not.toContain("dinner plans at eight");
    expect(child.stdout).toMatch(
      /OPS_DEVELOPER_STEP \{"run":"run:broke","kind":"tool","tool":"web_fetch","outcome":"failed","d":4200,"t":"[^"]+"\}/u,
    );
    expect(child.stdout).toMatch(
      /OPS_DEVELOPER_STEP \{"run":"run:broke","kind":"model","t":"[^"]+","purpose":"chat","model":"m","i":1000,"o":50,"c":900,"u":1400\}/u,
    );
    expect(child.stdout).not.toMatch(/OPS_DEVELOPER_STEP \{"run":"run:done"/u);
    expect(child.stdout.match(/^OPS_DEVELOPER_TOOL_NOT_SUCCEEDED /gmu)).toHaveLength(2);
    expect(child.stdout).toMatch(
      /OPS_DEVELOPER_TOOL_NOT_SUCCEEDED \{"run":"run:done","tool":"write","outcome":"not_dispatched","d":30,"t":"[^"]+"\}/u,
    );
    expect(child.stdout).not.toMatch(/dinner plans/u);
    expect(child.stdout).toMatch(
      /OPS_DEVELOPER_COST \{"t":"[^"]+","m":"magpie:deepseek","u":1400\}/u,
    );
    expect(child.stdout).toContain('"model_ref":"magpie:deepseek","micros":1400,"n":1}]');
    expect(child.stdout).toContain(
      'OPS_DEVELOPER_MEMORY_UNDO [{"kind":"dream","batches":1,"undone":1}]',
    );
    expect(child.stdout).toContain(
      'OPS_DEVELOPER_ENDINGS [{"ending":"chat","gap":null,"unchecked":null,"runs":2,"went_on":0,"would":0},{"ending":"done","gap":"unproven","unchecked":null,"runs":1,"went_on":1,"would":0},{"ending":"unchecked","gap":null,"unchecked":"UNAVAILABLE","runs":1,"went_on":0,"would":0},{"ending":"untried","gap":null,"unchecked":null,"runs":1,"went_on":0,"would":1}]',
    );
    expect(child.stdout.match(/^OPS_DEVELOPER_ENDING /gmu)).toHaveLength(3);
    expect(child.stdout).toMatch(
      /OPS_DEVELOPER_ENDING \{"run":"run:done","ending":"done","confidence":910,"ok":3,"bad":0,"waiting":0,"went_on":1,"would":0,"gap":"unproven","unchecked":null,"t":"[^"]+"\}/u,
    );
    expect(child.stdout).toContain("OPS_DONE");
    for (const leaked of ["dinner", "owner:a", "OPS_SEALED"])
      expect(child.stdout).not.toContain(leaked);
  });

  const symbolTable = (uuid, change = {}) => {
    const words = (values) => Buffer.from(new Uint32Array(values).buffer).toString("base64");
    return gzipSync(
      JSON.stringify({
        schema: "himawari-app-symbols.v1",
        uuid,
        binary: "Himawari",
        functions: { start: words([16, 32]), name: words([0, 1]) },
        names: ["main", "BubbleLayout.place(_:)"],
        files: ["", "BubbleLayout.swift"],
        lines: { address: words([16, 8]), file: words([0, 1]), line: words([0, 88]) },
        ...change,
      }),
    );
  };

  it("developer-numbers says whether operating the phone is proven, from the counts the app sent, without app names or pictures", () => {
    const directory = temporary();
    const database = path.join(directory, "product.sqlite");
    const errand = (taps, hits, slowestTapMs) => ({
      actionId: "dact_1",
      at: "2026-12-31T00:00:00.000Z",
      end: "found",
      appVersion: "520",
      boardVersion: "finger-1",
      looks: 9,
      taps,
      hits,
      unheard: 0,
      slowestTapMs,
      slowestLookMs: 5000,
      longestPictureGapMs: 900,
      refusals: { moved: 1 },
    });
    const says = (errands) => {
      const seeded = spawnSync(
        process.execPath,
        [
          "--no-warnings",
          "-e",
          `const { DatabaseSync } = require("node:sqlite");
const db = new DatabaseSync(process.argv[1]);
db.exec("CREATE TABLE IF NOT EXISTS product_state_records (key TEXT PRIMARY KEY, value_json TEXT)");
db.prepare("INSERT OR REPLACE INTO product_state_records VALUES ('phone-errands:numbers', ?)").run(process.argv[2]);`,
          database,
          JSON.stringify({ errands }),
        ],
        { encoding: "utf8" },
      );
      expect(seeded.stderr).toBe("");
      const { child } = run("developer-numbers", directory, {
        HIMAWARI_OPS_NODE: process.execPath,
        HIMAWARI_OPS_DATABASE: database,
        HIMAWARI_OPS_DEPLOY_BASE: path.join(directory, "deploy"),
      });
      expect(child.status).toBe(0);
      const line = child.stdout.split("\n").find((said) => said.startsWith("OPS_PHONE_ERRANDS "));
      return { all: child.stdout, sum: JSON.parse(line.slice("OPS_PHONE_ERRANDS ".length)) };
    };
    const good = says([errand(40, 0, 9000), errand(30, 29, 2000), errand(20, 20, 3000)]);
    expect(good.sum).toEqual({
      kept: 3,
      recent: 2,
      taps: 50,
      hits: 49,
      slowest_tap_ms: 3000,
      proven_on_the_phone: true,
    });
    expect(good.all).toContain('"end":"found","app":"520","board":"finger-1","looks":9,"taps":20');
    expect(good.all).not.toContain("dact_1");
    expect(good.all).toContain(
      '"refusals":{"moved":1},"why":null,"fault":null,"start":null,"card":null,"times":null,"model_ms":null,"sharing":null,"shortcuts":null,"screen":null}',
    );
    expect(
      says([
        {
          ...errand(0, 0, 0),
          end: "boardGone",
          why: "notPaired",
          fault: "CBATTErrorDomain 15",
          start: { touches: 3, left: false },
          card: "off",
          times: { wake: 1200 },
          modelMs: 3400,
          sharing: { again: true },
          shortcuts: { door: "search", walked: 1 },
          screen: { rounds: 2 },
        },
      ]).all,
    ).toContain(
      '"why":"notPaired","fault":"CBATTErrorDomain 15","start":{"touches":3,"left":false},"card":"off","times":{"wake":1200},"model_ms":3400,"sharing":{"again":true},"shortcuts":{"door":"search","walked":1},"screen":{"rounds":2}}',
    );
    expect(says([errand(49, 49, 100)]).sum.proven_on_the_phone).toBe(false);
    expect(says([errand(50, 47, 100)]).sum.proven_on_the_phone).toBe(false);
    expect(says([errand(50, 50, 4001)]).sum.proven_on_the_phone).toBe(false);
  });

  it("developer-numbers also sums each app build's crashes, hangs, launches and scroll hitches and names what the main thread was doing", () => {
    const directory = temporary();
    const database = path.join(directory, "product.sqlite");
    const symbols = path.join(directory, "app-symbols");
    const uuid = "0A1B2C3D-0000-1111-2222-333344445555";
    mkdirSync(symbols);
    writeFileSync(path.join(symbols, `${uuid}.json.gz`), symbolTable(uuid));
    const ago = (days) => new Date(Date.now() - days * 86400 * 1000).toISOString();
    const offlineAt = ago(0.1);
    const frame = (binaryName, binaryUUID, offset, subFrames = []) => ({
      binaryName,
      binaryUUID,
      offsetIntoBinaryTextSegment: offset,
      sampleCount: 5,
      subFrames,
    });
    const stack = JSON.stringify({
      callStackTree: {
        callStacks: [
          { threadAttributed: false, callStackRootFrames: [frame("libdispatch.dylib", null, 1)] },
          {
            threadAttributed: true,
            callStackRootFrames: [
              frame("Himawari", uuid.toLowerCase(), 50, [
                frame("SwiftUI", "FFFFFFFF-0000-1111-2222-333344445555", 9, [
                  frame("SwiftUI", "FFFFFFFF-0000-1111-2222-333344445555", 8, [
                    frame("Himawari", uuid, 20),
                  ]),
                ]),
              ]),
            ],
          },
        ],
      },
    });
    const seeded = spawnSync(
      process.execPath,
      [
        "--no-warnings",
        "-e",
        `const { DatabaseSync } = require("node:sqlite");
const [file, reports, scrolls] = [process.argv[1], JSON.parse(process.argv[2]), JSON.parse(process.argv[3])];
const db = new DatabaseSync(file);
db.exec("CREATE TABLE app_reports (owner_id TEXT, entry_id TEXT, kind TEXT, occurred_at TEXT, duration_ms INTEGER, platform TEXT, app_build TEXT, call_stack TEXT)");
db.exec("CREATE TABLE app_scroll_hitches (owner_id TEXT, source TEXT, screen TEXT, period_start TEXT, period_end TEXT, scroll_ms INTEGER, hitch_ms INTEGER, hitch_ratio_ms_per_s REAL, platform TEXT, app_build TEXT)");
db.exec("CREATE TABLE paired_devices (id TEXT, kind TEXT)");
db.exec("INSERT INTO paired_devices VALUES ('dev_phone', 'iphone')");
db.exec("CREATE TABLE perception_records (type TEXT, occurred_at_ms INTEGER, received_at_ms INTEGER, evidence TEXT)");
db.exec("CREATE TABLE perception_settings (disabled_senses TEXT, updated_at TEXT)");
db.exec("INSERT INTO perception_settings VALUES ('[]', '2026-12-28')");
for (const [type, days] of [["photo.screenshot", 1], ["photo.screenshot", 40], ["health.sleep", 1]]) { const at = Date.now() - days * 86400000; db.prepare("INSERT INTO perception_records VALUES (?, ?, ?, 'dinner')").run(type, at, at + 7000); }
for (const row of reports) db.prepare("INSERT INTO app_reports VALUES ('owner:a', 'dinner', ?, ?, ?, 'ios', ?, ?)").run(...row);
for (const row of scrolls) db.prepare("INSERT INTO app_scroll_hitches VALUES ('owner:a', 'app', 'chat', ?, ?, ?, ?, ?, 'ios', ?)").run(row[0], ...row);
db.prepare("INSERT INTO app_scroll_hitches VALUES ('owner:a', 'app', 'chat:late:older-rows-80', ?, ?, 100, 83, 830, 'ios', '510')").run(scrolls[0][0], scrolls[0][0]);
for (const row of JSON.parse(process.argv[4])) db.prepare("INSERT INTO app_scroll_hitches VALUES ('owner:a', 'metrickit', NULL, ?, ?, NULL, NULL, ?, 'ios', ?)").run(...row);`,
        database,
        JSON.stringify([
          ["hang", ago(3), 600, "510", null],
          ["hang", ago(2), 2400, "510", stack],
          ["launch_to_usable", ago(1), 900, "511", null],
          ["server_unreachable", offlineAt, 38000, "511", null],
          ["crash", ago(0.3), null, "511", stack],
          ["crash", ago(0.2), null, "511", stack],
          ["crash", ago(40), null, "400", stack],
        ]),
        JSON.stringify([
          [ago(2), 4000, 100, 25, "510"],
          [ago(1), 6000, 30, 5, "510"],
          [ago(40), 6000, 30, 5, "400"],
        ]),
        JSON.stringify([[ago(2.5), ago(1.5), 2.3, "511"]]),
      ],
      { encoding: "utf8" },
    );
    expect(seeded.stderr).toBe("");
    const journal = path.join(directory, "reconnects");
    const reconnect = (deviceId, at) =>
      JSON.stringify({
        timestamp: at,
        event: "device.stream_opened",
        deviceId,
        path: "events",
        lastDrop: "closed",
        lastConnected: 12,
        lastError: -1001,
        offline: 38,
        attempts: 2,
      });
    const backAt = new Date(Date.parse(offlineAt) + 38900).toISOString();
    writeFileSync(
      journal,
      `#!/bin/bash\ncat <<'LINES'\nnot json "event":"device.stream_opened" "lastDrop"\n${reconnect("dev_phone", backAt)}\n${reconnect("dev_gone", backAt)}\nLINES\n`,
    );
    chmodSync(journal, 0o755);
    const { child } = run("developer-numbers", directory, {
      HIMAWARI_OPS_NODE: process.execPath,
      HIMAWARI_OPS_DATABASE: database,
      HIMAWARI_OPS_DEPLOY_BASE: path.join(directory, "deploy"),
      HIMAWARI_OPS_APP_SYMBOLS: symbols,
      HIMAWARI_OPS_JOURNALCTL: journal,
    });
    expect(child.status).toBe(0);
    expect(child.stdout).toMatch(
      /OPS_APP_REPORTS \{"platform":"ios","build":"510","kind":"hang","n":2,"p50_ms":2400,"p95_ms":2400,"first":"[^"]+","last":"[^"]+"\}/u,
    );
    expect(child.stdout).toMatch(
      /OPS_APP_REPORTS \{"platform":"ios","build":"511","kind":"launch_to_usable","n":1,"p50_ms":900,/u,
    );
    expect(child.stdout).toMatch(
      /OPS_APP_OFFLINE \{"at":"[^"]+","platform":"ios","build":"511","ms":38000,"after_crash_s":\d+,"back":\{"path":"events","drop":"closed","connected_s":12,"error":-1001,"offline_s":38,"attempts":2\}\}/u,
    );
    expect(child.stdout).toContain(
      'OPS_APP_RECONNECTS {"ios|closed|-|-1001":1,"unknown|closed|-|-1001":1}',
    );
    expect(child.stdout).toMatch(
      /OPS_APP_CRASHES \{"platform":"ios","build":"511","n":2,"frames":\["BubbleLayout\.place\(_:\)","SwiftUI","main"\],"at":\["[^"]+","[^"]+"\]\}/u,
    );
    expect(child.stdout).toMatch(
      /OPS_APP_SCROLL \{"platform":"ios","build":"510","source":"app","screen":"chat","n":2,"scroll_ms":10000,"hitch_ms":130,"ratio_p50":25,"ratio_max":25,/u,
    );
    const worst = child.stdout
      .split("\n")
      .filter((line) => line.startsWith("OPS_APP_SCROLL_WORST "));
    expect(worst.map((line) => JSON.parse(line.slice("OPS_APP_SCROLL_WORST ".length)))).toEqual([
      {
        build: "510",
        screen: "chat",
        start: expect.stringMatching(/Z$/u),
        end: expect.stringMatching(/Z$/u),
        scroll_ms: 4000,
        hitch_ms: 100,
        ratio: 25,
      },
      expect.objectContaining({ build: "510", scroll_ms: 6000, hitch_ms: 30, ratio: 5 }),
    ]);
    const printed = (name) =>
      child.stdout
        .split("\n")
        .filter((line) => line.startsWith(`${name} `))
        .map((line) => JSON.parse(line.slice(name.length + 1)));
    expect(printed("OPS_APP_SCROLL_LATE")).toEqual([
      {
        build: "510",
        screen: "chat",
        work: "older-rows-80",
        end: expect.any(String),
        frame_ms: 100,
        late_ms: 83,
      },
    ]);
    expect(printed("OPS_APP_SCROLL_EACH")).toEqual([
      expect.objectContaining({ build: "510", screen: "chat", scroll_ms: 4000, hitch_ms: 100 }),
      expect.objectContaining({ build: "510", screen: "chat", scroll_ms: 6000, hitch_ms: 30 }),
    ]);
    expect(printed("OPS_APP_SCROLL_SAME_DAY")).toEqual([
      expect.objectContaining({
        platform: "ios",
        apple: 2.3,
        apple_build: "511",
        own: 25,
        own_scroll_ms: 4000,
        own_builds: ["510"],
      }),
    ]);
    expect(child.stdout).toMatch(
      /OPS_APP_STUCK \{"at":"[^"]+","kind":"hang","build":"510","ms":2400,"frames":\["BubbleLayout\.place\(_:\)","SwiftUI","main"\]\}/u,
    );
    expect(child.stdout).toContain("OPS_APP_HEALTH reports=6 scrolls=3 symbol_tables=1/2");
    expect(child.stdout.match(/^OPS_APP_NEW_PHOTOS .*$/gmu)).toEqual([
      expect.stringMatching(
        /\{"type":"photo\.screenshot","n":1,"recent":\[\{"at":"[^"]+","after_s":7\}\]\}$/u,
      ),
    ]);
    expect(child.stdout).toContain(
      'OPS_APP_SENSES_OFF {"disabled_senses":"[]","updated_at":"2026-12-28"}',
    );
    expect(child.stdout).not.toContain('"build":"400"');
    for (const leaked of ["dinner", "owner:a"]) expect(child.stdout).not.toContain(leaked);
  });

  it("app-symbols keeps a TestFlight build's symbol table for the server, as the service account, and only the newest ones", () => {
    const directory = temporary();
    const symbols = path.join(directory, "state", "app-symbols");
    mkdirSync(symbols, { recursive: true });
    const older = "00000000-0000-4000-8000-000000000001";
    const old = "00000000-0000-4000-8000-000000000002";
    writeFileSync(path.join(symbols, `${older}.json.gz`), symbolTable(older));
    writeFileSync(path.join(symbols, `${old}.json.gz`), symbolTable(old));
    utimesSync(path.join(symbols, `${older}.json.gz`), new Date(1000), new Date(1000));
    utimesSync(path.join(symbols, `${old}.json.gz`), new Date(2000), new Date(2000));
    const runuser = path.join(directory, "runuser");
    writeFileSync(
      runuser,
      `#!/bin/bash\necho "runuser $1 $2" >> ${JSON.stringify(path.join(directory, "calls"))}\nshift 3\nexec "$@"\n`,
    );
    chmodSync(runuser, 0o755);
    const uuid = "1A2B3C4D-0000-4000-8000-00000000ABCD";
    const table = symbolTable(uuid);
    const { child } = run(
      "app-symbols",
      directory,
      {
        HIMAWARI_OPS_NODE: process.execPath,
        HIMAWARI_OPS_APP_SYMBOLS: symbols,
        HIMAWARI_OPS_APP_SYMBOLS_KEEP: "2",
        HIMAWARI_OPS_RUNUSER: runuser,
        HIMAWARI_OPS_SERVICE_ACCOUNT: os.userInfo().username,
      },
      table,
    );
    expect(child.stderr).toBe("");
    expect(child.status).toBe(0);
    expect(readFileSync(path.join(symbols, `${uuid}.json.gz`))).toEqual(table);
    expect(readdirSync(symbols).sort()).toEqual([`${old}.json.gz`, `${uuid}.json.gz`]);
    expect(child.stdout).toContain(
      `OPS_APP_SYMBOLS binary=Himawari functions=2 lines=2 uuid=${uuid}`,
    );
    expect(child.stdout).toContain("OPS_APP_SYMBOLS_KEPT tables=2");
    expect(readFileSync(path.join(directory, "calls"), "utf8")).toContain(
      `runuser -u ${os.userInfo().username}`,
    );
  });

  it.each([
    ["a table that is not gzipped", () => Buffer.from("{}")],
    ["another schema", (uuid) => symbolTable(uuid, { schema: "something-else" })],
    ["a lower-case or made-up build id", () => symbolTable("../../etc/passwd")],
    [
      "a function pointing past the names",
      (uuid) =>
        symbolTable(uuid, {
          functions: {
            start: Buffer.from(new Uint32Array([16]).buffer).toString("base64"),
            name: Buffer.from(new Uint32Array([5]).buffer).toString("base64"),
          },
        }),
    ],
    [
      "lines whose columns have different lengths",
      (uuid) =>
        symbolTable(uuid, {
          lines: {
            address: Buffer.from(new Uint32Array([16, 8]).buffer).toString("base64"),
            file: Buffer.from(new Uint32Array([0]).buffer).toString("base64"),
            line: Buffer.from(new Uint32Array([0, 1]).buffer).toString("base64"),
          },
        }),
    ],
  ])("app-symbols refuses %s and writes nothing", (_, make) => {
    const directory = temporary();
    const symbols = path.join(directory, "state", "app-symbols");
    const { child } = run(
      "app-symbols",
      directory,
      {
        HIMAWARI_OPS_NODE: process.execPath,
        HIMAWARI_OPS_APP_SYMBOLS: symbols,
        HIMAWARI_OPS_RUNUSER: path.join(directory, "no-runuser"),
      },
      make("1A2B3C4D-0000-4000-8000-00000000ABCD"),
    );
    expect(child.status).toBe(65);
    expect(child.stderr).toContain("OPS_REFUSED APP_SYMBOLS_INVALID");
    expect(existsSync(symbols)).toBe(false);
  });

  it("release-record keeps the deploy attempt and main's recent merges for the server, as the service account", () => {
    const directory = temporary();
    const deployBase = path.join(directory, "deploy");
    const mirror = path.join(deployBase, "ops-mirror.git");
    const history = path.join(directory, "state", "releases");
    mkdirSync(path.join(deployBase, "production", "release-commits"), { recursive: true });
    mkdirSync(mirror);
    const git = (env, ...args) =>
      spawnSync("git", ["-C", mirror, "-c", "user.name=t", "-c", "user.email=t@t", ...args], {
        encoding: "utf8",
        env: { ...process.env, ...env },
      });
    const commitTouching = (file, env, ...message) => {
      mkdirSync(path.dirname(path.join(mirror, file)), { recursive: true });
      writeFileSync(path.join(mirror, file), file);
      git(env, "add", ".");
      git(env, "commit", "-q", ...message.flatMap((part) => ["-m", part]));
      return git({}, "rev-parse", "HEAD").stdout.trim();
    };
    git({}, "init", "-q", "--initial-branch=main");
    const longAgo = new Date(Date.now() - 50 * 86400000).toISOString();
    commitTouching(
      "apps/agent-service/src/old.ts",
      { GIT_COMMITTER_DATE: longAgo, GIT_AUTHOR_DATE: longAgo },
      "很久以前 (#1)",
    );
    const docs = commitTouching("docs/plan.md", {}, "写方案 (#41)");
    const merge = commitTouching(
      "apps/agent-service/src/version.ts",
      {},
      "Merge pull request #43 from sixianli/claude/x",
      "版本号改成日期加当天序号",
    );
    writeFileSync(
      path.join(deployBase, "production", "release-commits", "2026-12-09-c0123456789ab"),
      `${merge}\n`,
    );
    writeFileSync(
      path.join(deployBase, "production", "release-commits", "not a release"),
      `${docs}\n`,
    );
    const runuser = path.join(directory, "runuser");
    writeFileSync(
      runuser,
      `#!/bin/bash\necho "runuser $1 $2" >> ${JSON.stringify(path.join(directory, "calls"))}\nshift 3\nexec "$@"\n`,
    );
    chmodSync(runuser, 0o755);
    const attempt = {
      schema: "himawari-deploy-attempt.v1",
      run: "20261209",
      attempt: 1,
      trigger: "merge",
      startedAt: "2026-12-09T05:30:00Z",
      finishedAt: "2026-12-09T05:42:00Z",
      conclusion: "failure",
      commit: merge,
      running: docs,
      outcome: "failed",
      reason: "PREPARE_FAILED",
      production: "unchanged",
    };

    const { child } = run(
      "release-record",
      directory,
      {
        HIMAWARI_OPS_NODE: process.execPath,
        HIMAWARI_OPS_DEPLOY_BASE: deployBase,
        HIMAWARI_OPS_RELEASE_HISTORY: history,
        HIMAWARI_OPS_RUNUSER: runuser,
        HIMAWARI_OPS_SERVICE_ACCOUNT: os.userInfo().username,
      },
      `${JSON.stringify(attempt)}\n`,
    );

    expect(child.stderr).toBe("");
    expect(child.status).toBe(0);
    expect(readFileSync(path.join(history, "deploys.jsonl"), "utf8")).toBe(
      `${JSON.stringify(attempt)}\n`,
    );
    const main = JSON.parse(readFileSync(path.join(history, "main.json"), "utf8"));
    expect(main.schema).toBe("himawari-main-history.v1");
    expect(main.head).toBe(merge);
    expect(main.commits.map(({ at, ...rest }) => rest)).toEqual([
      { sha: docs, pr: 41, title: "写方案", deployable: false },
      { sha: merge, pr: 43, title: "版本号改成日期加当天序号", deployable: true },
    ]);
    expect(main.releases).toEqual({ "2026-12-09-c0123456789ab": merge });
    expect(child.stdout).toContain(
      "OPS_RELEASE_RECORDED run=20261209 outcome=failed reason=PREPARE_FAILED production=unchanged",
    );
    expect(child.stdout).toContain(
      `OPS_RELEASE_MAIN head=${merge} commits=2 deployable=1 releases=1`,
    );
    expect(child.stdout).toContain("OPS_RELEASE_DEPLOYS lines=1");
    expect(readFileSync(path.join(directory, "calls"), "utf8")).toContain(
      `runuser -u ${os.userInfo().username}`,
    );
  });

  it("release-record calls a merge deployable exactly when the server's deploy would not skip it", () => {
    const directory = temporary();
    const deployBase = path.join(directory, "deploy");
    const mirror = path.join(deployBase, "ops-mirror.git");
    mkdirSync(mirror, { recursive: true });
    const git = (...args) =>
      spawnSync("git", ["-C", mirror, "-c", "user.name=t", "-c", "user.email=t@t", ...args], {
        encoding: "utf8",
      });
    git("init", "-q", "--initial-branch=main");
    const files = [
      "docs/a.md",
      "clients/apple/A.swift",
      "test/a.test.ts",
      ".agents/a.md",
      ".claude/rules/a.md",
      ".github/workflows/a.yml",
      "README.md",
      "packages/p/README.md",
      "apps/agent-service/src/a.ts",
      "scripts/a.sh",
    ];
    for (const file of files) {
      mkdirSync(path.dirname(path.join(mirror, file)), { recursive: true });
      writeFileSync(path.join(mirror, file), file);
      git("add", ".");
      git("commit", "-q", "-m", file);
    }
    const ciDeploy = readFileSync(
      path.resolve(operations, "../delivery-mode/ci-deploy.sh"),
      "utf8",
    );
    const skipPattern = /grep -v -E '([^']+)'/u.exec(ciDeploy)[1];
    const serverWouldDeploy = Object.fromEntries(
      files.map((file) => [
        file,
        spawnSync("grep", ["-v", "-E", skipPattern], { input: `${file}\n` }).status === 0,
      ]),
    );
    const runuser = path.join(directory, "runuser");
    writeFileSync(runuser, '#!/bin/bash\nshift 3\nexec "$@"\n');
    chmodSync(runuser, 0o755);
    const attempt = {
      schema: "himawari-deploy-attempt.v1",
      run: "1",
      attempt: 1,
      trigger: "manual",
      startedAt: "2026-12-09T05:30:00Z",
      finishedAt: "2026-12-09T05:42:00Z",
      conclusion: "success",
      commit: null,
      running: null,
      outcome: "skipped",
      reason: "not-attempted",
      production: "unchanged",
    };

    const { child } = run(
      "release-record",
      directory,
      {
        HIMAWARI_OPS_NODE: process.execPath,
        HIMAWARI_OPS_DEPLOY_BASE: deployBase,
        HIMAWARI_OPS_RELEASE_HISTORY: path.join(directory, "releases"),
        HIMAWARI_OPS_RUNUSER: runuser,
        HIMAWARI_OPS_SERVICE_ACCOUNT: os.userInfo().username,
      },
      `${JSON.stringify(attempt)}\n`,
    );

    expect(child.status).toBe(0);
    const main = JSON.parse(readFileSync(path.join(directory, "releases", "main.json"), "utf8"));
    expect(
      Object.fromEntries(main.commits.map((entry) => [entry.title, entry.deployable])),
    ).toEqual(serverWouldDeploy);
    expect(Object.values(serverWouldDeploy).filter(Boolean)).toHaveLength(3);
  });

  it.each([
    ["an unknown field", { extra: 1 }],
    ["a short commit", { commit: "abc123" }],
    ["an outcome it does not know", { outcome: "maybe" }],
  ])("release-record refuses %s and writes nothing", (_, change) => {
    const directory = temporary();
    const history = path.join(directory, "releases");
    const attempt = {
      schema: "himawari-deploy-attempt.v1",
      run: "1",
      attempt: 1,
      trigger: "merge",
      startedAt: "2026-12-09T05:30:00Z",
      finishedAt: "2026-12-09T05:42:00Z",
      conclusion: "success",
      commit: null,
      running: null,
      outcome: "skipped",
      reason: "not-attempted",
      production: "unchanged",
      ...change,
    };

    const { child } = run(
      "release-record",
      directory,
      {
        HIMAWARI_OPS_NODE: process.execPath,
        HIMAWARI_OPS_DEPLOY_BASE: path.join(directory, "deploy"),
        HIMAWARI_OPS_RELEASE_HISTORY: history,
      },
      `${JSON.stringify(attempt)}\n`,
    );

    expect(child.status).toBe(65);
    expect(child.stderr).toMatch(/^OPS_REFUSED RELEASE_RECORD_INVALID: RELEASE_RECORD_INVALID /mu);
    expect(existsSync(history)).toBe(false);
  });

  it("says why Runs were cut short, without message text", () => {
    const directory = temporary();
    const database = path.join(directory, "product.sqlite");
    const seeded = spawnSync(
      process.execPath,
      [
        "--no-warnings",
        "-e",
        `const { DatabaseSync } = require("node:sqlite");
const db = new DatabaseSync(process.argv[1]);
db.exec("CREATE TABLE runs (id TEXT, status TEXT)");
db.exec("CREATE TABLE run_coordination_checkpoints (run_id TEXT, diagnostic_code TEXT, updated_at TEXT)");
const run = db.prepare("INSERT INTO runs VALUES (?, ?)");
const checkpoint = db.prepare("INSERT INTO run_coordination_checkpoints VALUES (?, ?, ?)");
run.run("run:a", "failed");
run.run("run:b", "failed");
run.run("run:c", "completed");
checkpoint.run("run:a", "EXECUTION_LEASE_RENEWAL_FAILED", "2026-12-07T00:36:00.000Z");
checkpoint.run("run:b", "EXECUTION_LEASE_RENEWAL_FAILED", "2026-12-09T00:36:00.000Z");
checkpoint.run("run:c", null, "2026-12-10T00:36:00.000Z");`,
        database,
      ],
      { encoding: "utf8" },
    );
    expect(seeded.status).toBe(0);
    const journal = path.join(directory, "journal");
    writeFileSync(journal, `#!/bin/bash\necho 'should-not-print'\n`);
    chmodSync(journal, 0o755);
    const { child } = run("diagnose", directory, {
      HIMAWARI_OPS_NODE: process.execPath,
      HIMAWARI_OPS_DATABASE: database,
      HIMAWARI_OPS_JOURNALCTL: journal,
    });
    expect(child.status).toBe(0);
    expect(child.stdout).toContain(
      'OPS_RUNS_CUT_SHORT [{"code":"EXECUTION_LEASE_RENEWAL_FAILED","status":"failed","n":2,"first":"2026-12-07T00:36:00.000Z","last":"2026-12-09T00:36:00.000Z"}]',
    );
    expect(child.stdout).not.toContain("should-not-print");
  });

  it("counts day summaries, how far each thread is behind, summary failures by day and code and background memory failures by day, work and code, without message text", () => {
    const directory = temporary();
    const database = path.join(directory, "product.sqlite");
    const seeded = spawnSync(
      process.execPath,
      [
        "--no-warnings",
        "-e",
        `const { DatabaseSync } = require("node:sqlite");
const db = new DatabaseSync(process.argv[1]);
db.exec("CREATE TABLE threads (id TEXT, status TEXT, origin TEXT)");
db.exec("CREATE TABLE thread_messages (thread_id TEXT, sequence INTEGER, internal INTEGER, committed_at TEXT, content_ref TEXT)");
db.exec("CREATE TABLE memory_episodes (thread_id TEXT, day TEXT, source TEXT, last_sequence INTEGER, created_at TEXT, content_ref TEXT)");
db.prepare("INSERT INTO threads VALUES (?, 'open', 'owner')").run("thread:main");
const message = db.prepare("INSERT INTO thread_messages VALUES ('thread:main', ?, ?, ?, 'payload:message-text-should-not-print')");
message.run(1, 0, "2026-12-11T01:00:00.000Z");
message.run(2, 0, "2026-12-11T02:00:00.000Z");
message.run(3, 1, "2026-12-12T01:00:00.000Z");
message.run(4, 0, "2026-12-12T02:00:00.000Z");
message.run(5, 0, "2026-12-13T02:00:00.000Z");
db.prepare("INSERT INTO memory_episodes VALUES ('thread:main', '2026-12-11', 'day_summary', 2, '2026-12-11T03:00:00.000Z', 'payload:summary-text-should-not-print')").run();`,
        database,
      ],
      { encoding: "utf8" },
    );
    expect(seeded.status).toBe(0);
    const journal = path.join(directory, "journal");
    writeFileSync(
      journal,
      `#!/bin/bash\necho '{"timestamp":"2026-12-12T05:48:48.718Z","component":"agent-service","event":"memory-episode.failed","code":"AI_GATEWAY_OUTPUT_TRUNCATED"}'\necho '{"timestamp":"2026-12-13T05:48:48.718Z","component":"agent-service","event":"memory-episode.failed","code":"AI_GATEWAY_OUTPUT_TRUNCATED"}'\necho '{"timestamp":"2026-12-13T06:48:48.718Z","component":"agent-service","event":"memory-episode.failed","code":"AI_GATEWAY_OUTPUT_TRUNCATED"}'\necho '{"timestamp":"2026-12-13T06:50:00.000Z","component":"agent-service","event":"memory-episode.failed","code":"MEMORY_EPISODE_SUMMARY_EMPTY"}'\necho '{"timestamp":"2026-12-14T21:58:56.347Z","component":"agent-service","event":"memory-background.failed","work":"memory-episode","code":"PORT_NOT_AUTHORITATIVE","site":"Model invocation admission is unavailable"}'\necho '{"timestamp":"2026-12-14T21:58:57.895Z","component":"agent-service","event":"memory-background.failed","work":"memory-dream","code":"PORT_NOT_AUTHORITATIVE","site":"Model invocation admission is unavailable"}'\necho '{"timestamp":"2026-12-14T22:58:56.347Z","component":"agent-service","event":"memory-background.failed","work":"memory-episode","code":"PORT_NOT_AUTHORITATIVE","site":"Model invocation admission is unavailable"}'\necho '{"timestamp":"2026-12-15T01:00:00.000Z","component":"agent-service","event":"memory-background.exam_hold","work":"memory-dream","held":true}'\necho '{"timestamp":"2026-12-15T01:00:01.000Z","component":"agent-service","event":"memory-background.exam_hold","work":"memory-cascade","held":true}'\necho '{"timestamp":"2026-12-15T02:00:00.000Z","component":"agent-service","event":"memory-background.exam_hold","work":"memory-dream","held":false}'\n`,
    );
    chmodSync(journal, 0o755);
    const { child } = run("diagnose", directory, {
      HIMAWARI_OPS_NODE: process.execPath,
      HIMAWARI_OPS_DATABASE: database,
      HIMAWARI_OPS_JOURNALCTL: journal,
    });
    expect(child.status).toBe(0);
    const line = (name) =>
      JSON.parse(
        child.stdout
          .split("\n")
          .find((text) => text.startsWith(`${name} `))
          .slice(name.length + 1),
      );
    expect(line("OPS_MEMORY_EPISODE_LAG")).toEqual([
      {
        thread: "thread:main",
        summarized_through: 2,
        last_summary_at: "2026-12-11T03:00:00.000Z",
        last_sequence: 5,
        unsummarized_messages: 2,
        oldest_unsummarized_at: "2026-12-12T02:00:00.000Z",
      },
    ]);
    expect(line("OPS_MEMORY_EPISODES_BY_DAY")).toEqual([
      { day: "2026-12-11", source: "day_summary", n: 1, last_created: "2026-12-11T03:00:00.000Z" },
    ]);
    expect(child.stdout).toContain(
      'OPS_MEMORY_EPISODE_FAILURES since="30 days ago" 2026-12-12/AI_GATEWAY_OUTPUT_TRUNCATED=1 2026-12-13/AI_GATEWAY_OUTPUT_TRUNCATED=2 2026-12-13/MEMORY_EPISODE_SUMMARY_EMPTY=1',
    );
    expect(child.stdout).toContain(
      'OPS_MEMORY_BACKGROUND_FAILURES since="30 days ago" 2026-12-14/memory-dream/PORT_NOT_AUTHORITATIVE=1 2026-12-14/memory-episode/PORT_NOT_AUTHORITATIVE=2',
    );
    expect(child.stdout).toContain(
      'OPS_MEMORY_BACKGROUND_SITES since="30 days ago" memory-dream|PORT_NOT_AUTHORITATIVE|Model invocation admission is unavailable|1|2026-12-14T21:58:57.895Z;memory-episode|PORT_NOT_AUTHORITATIVE|Model invocation admission is unavailable|2|2026-12-14T22:58:56.347Z;',
    );
    expect(child.stdout).toContain(
      "OPS_MEMORY_EXAM_HOLD work|held|since memory-cascade|true|2026-12-15T01:00:01.000Z;memory-dream|false|2026-12-15T02:00:00.000Z;",
    );
    expect(child.stdout).not.toContain("should-not-print");
  });

  it("lists the latest dream batches and what each item did to which memory, without memory text", () => {
    const directory = temporary();
    const database = path.join(directory, "product.sqlite");
    const seeded = spawnSync(
      process.execPath,
      [
        "--no-warnings",
        "-e",
        `const { DatabaseSync } = require("node:sqlite");
const db = new DatabaseSync(process.argv[1]);
db.exec("CREATE TABLE runs (id TEXT, thread_id TEXT, status TEXT, created_at TEXT, updated_at TEXT)");
db.exec("CREATE TABLE memory_change_batches (id TEXT, kind TEXT, status TEXT, attempts INTEGER, error_code TEXT, started_at TEXT, finished_at TEXT, source_through_at TEXT, undone_at TEXT)");
db.exec("CREATE TABLE memory_change_batch_items (batch_id TEXT, ordinal INTEGER, action TEXT, memory_id TEXT, before_revision INTEGER, after_revision INTEGER, undone_revision INTEGER, before_content_ref TEXT)");
db.exec("CREATE TABLE memory_records (id TEXT, content_ref TEXT, category TEXT, status TEXT, tentative INTEGER, inference INTEGER, evidence_verified INTEGER, confidence_permille INTEGER, revision INTEGER, superseded_by TEXT)");
const batch = db.prepare("INSERT INTO memory_change_batches VALUES (?, 'dream', ?, ?, ?, ?, ?, ?, NULL)");
batch.run("dream:old", "completed", 1, null, "2026-12-03T18:00:00.000Z", "2026-12-03T18:01:00.000Z", "2026-12-03T17:00:00.000Z");
batch.run("dream:new", "completed", 2, null, "2026-12-04T18:00:00.000Z", "2026-12-04T18:02:00.000Z", "2026-12-04T17:00:00.000Z");
const item = db.prepare("INSERT INTO memory_change_batch_items VALUES ('dream:new', ?, ?, ?, ?, ?, NULL, ?)");
item.run(0, "created", "memory-a", null, 1, null);
item.run(1, "updated", "memory-b", 2, 3, "payload:before-text-should-not-print");
item.run(2, "trashed", "memory-c", 1, 2, null);
const memory = db.prepare("INSERT INTO memory_records VALUES (?, ?, ?, 'active', ?, ?, ?, 700, ?, NULL)");
memory.run("memory-a", "payload:memory-text-should-not-print", "preference", 1, 1, 0, 1);
memory.run("memory-b", "payload:memory-text-should-not-print", "fact", 0, 0, 1, 3);`,
        database,
      ],
      { encoding: "utf8" },
    );
    expect(seeded.status).toBe(0);
    const { child } = run("diagnose", directory, {
      HIMAWARI_OPS_NODE: process.execPath,
      HIMAWARI_OPS_DATABASE: database,
    });
    expect(child.status).toBe(0);
    const line = (name) =>
      JSON.parse(
        child.stdout
          .split("\n")
          .find((text) => text.startsWith(`${name} `))
          .slice(name.length + 1),
      );
    const dreams = line("OPS_MEMORY_DREAMS");
    expect(dreams.map((dream) => dream.id)).toEqual(["dream:new", "dream:old"]);
    expect(dreams[0]).toMatchObject({
      status: "completed",
      attempts: 2,
      created: 1,
      updated: 1,
      trashed: 1,
    });
    const items = line("OPS_MEMORY_DREAM_ITEMS");
    expect(items.map((entry) => [entry.action, entry.memory_id, entry.category])).toEqual([
      ["created", "memory-a", "preference"],
      ["updated", "memory-b", "fact"],
      ["trashed", "memory-c", null],
    ]);
    expect(items[0]).toMatchObject({ tentative: 1, inference: 1, evidence_verified: 0 });
    expect(child.stdout).not.toContain("should-not-print");
  });

  it("lists unfinished memory batches with how many tries were paid for, and cascade requests by outcome", () => {
    const directory = temporary();
    const database = path.join(directory, "product.sqlite");
    const seeded = spawnSync(
      process.execPath,
      [
        "--no-warnings",
        "-e",
        `const { DatabaseSync } = require("node:sqlite");
const db = new DatabaseSync(process.argv[1]);
db.exec("CREATE TABLE memory_change_batches (id TEXT, kind TEXT, status TEXT, attempts INTEGER, charged_attempts INTEGER, error_code TEXT, started_at TEXT, finished_at TEXT, source_through_at TEXT, undone_at TEXT)");
db.exec("CREATE TABLE memory_cascade_requests (id INTEGER, outcome TEXT, requested_at TEXT, done_at TEXT)");
db.exec("CREATE TABLE model_budget_allocations (account_id TEXT, operation_key TEXT, model_ref TEXT, estimated_cost_micros INTEGER, actual_cost_micros INTEGER, status TEXT, reserved_at TEXT)");
const allocation = db.prepare("INSERT INTO model_budget_allocations VALUES (?, ?, ?, ?, ?, ?, ?)");
allocation.run("memory-batch:cascade:4", "agent-stream:1", "magpie:a", 100, 0, "settled", "2026-12-10T10:00:00.000Z");
allocation.run("memory-batch:cascade:4", "agent-stream:1:2", "magpie:a", 100, 0, "settled", "2026-12-10T10:01:00.000Z");
allocation.run("memory-batch:cascade:4", "agent-stream:1:3", "magpie:a", 100, 7, "settled", "2026-12-10T10:02:00.000Z");
allocation.run("memory-batch:dream:done", "agent-stream:1", "magpie:a", 100, 9, "settled", "2026-12-11T18:00:00.000Z");
const batch = db.prepare("INSERT INTO memory_change_batches VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)");
batch.run("dream:done", "dream", "completed", 1, 0, null, "2026-12-11T18:00:00.000Z", "2026-12-11T18:01:00.000Z", "2026-12-11T13:00:00.000Z");
batch.run("dream:waiting", "dream", "failed", 1, 0, "AI_GATEWAY_AUTH_REJECTED", "2026-12-10T23:37:01.617Z", "2026-12-10T23:37:02.174Z", "2026-12-10T11:26:13.645Z");
batch.run("cascade:4", "cascade", "gave_up", 4, 3, "MODEL_REQUEST_FAILED", "2026-12-10T10:00:00.000Z", "2026-12-10T10:00:01.000Z", null);
const request = db.prepare("INSERT INTO memory_cascade_requests VALUES (?, ?, ?, ?)");
request.run(1, "cascaded", "2026-12-09T10:00:00.000Z", "2026-12-09T10:01:00.000Z");
request.run(2, null, "2026-12-10T10:00:00.000Z", null);
request.run(4, "skipped", "2026-12-10T09:00:00.000Z", "2026-12-10T10:00:01.000Z");`,
        database,
      ],
      { encoding: "utf8" },
    );
    expect(seeded.status).toBe(0);
    const { child } = run("diagnose", directory, {
      HIMAWARI_OPS_NODE: process.execPath,
      HIMAWARI_OPS_DATABASE: database,
    });
    expect(child.status).toBe(0);
    const line = (name) =>
      JSON.parse(
        child.stdout
          .split("\n")
          .find((text) => text.startsWith(`${name} `))
          .slice(name.length + 1),
      );
    expect(
      line("OPS_MEMORY_BATCHES_UNFINISHED").map((entry) => [
        entry.id,
        entry.status,
        entry.charged_attempts,
      ]),
    ).toEqual([
      ["dream:waiting", "failed", 0],
      ["cascade:4", "gave_up", 3],
    ]);
    expect(
      line("OPS_MEMORY_BATCH_ALLOCATIONS").map((entry) => [
        entry.batch,
        entry.status,
        entry.free,
        entry.n,
        entry.first_key,
        entry.last_key,
      ]),
    ).toEqual([
      ["cascade:4", "settled", 0, 1, "agent-stream:1:3", "agent-stream:1:3"],
      ["cascade:4", "settled", 1, 2, "agent-stream:1", "agent-stream:1:2"],
    ]);
    expect(line("OPS_MEMORY_CASCADES").map((entry) => [entry.outcome, entry.n])).toEqual([
      ["cascaded", 1],
      ["pending", 1],
      ["skipped", 1],
    ]);
  });

  it("counts each device's sense records by day and kind, sealed, without their content", () => {
    const directory = temporary();
    const database = path.join(directory, "product.sqlite");
    const seeded = spawnSync(
      process.execPath,
      [
        "--no-warnings",
        "-e",
        `const { DatabaseSync } = require("node:sqlite");
const db = new DatabaseSync(process.argv[1]);
db.exec("CREATE TABLE paired_devices (id TEXT, kind TEXT, status TEXT, last_seen_at TEXT)");
db.exec("CREATE TABLE perception_settings (revision INTEGER, disabled_senses TEXT, paused_from TEXT, paused_until TEXT, limit_overrides TEXT, updated_at TEXT)");
db.exec("CREATE TABLE perception_records (device_id TEXT, type TEXT, capture_source TEXT, occurred_at_ms INTEGER, received_at_ms INTEGER, local_day TEXT, evidence TEXT, status TEXT)");
db.prepare("INSERT INTO paired_devices VALUES (?, ?, ?, ?)").run("dev_phone", "iphone", "active", new Date().toISOString());
db.prepare("INSERT INTO perception_records VALUES (?, ?, ?, ?, ?, ?, ?, ?)").run("dev_phone", "health.sample", "sensor", Date.now(), Date.now(), "2026-11-28", JSON.stringify({ subtype: "sleep", value: 420, note: "slept badly after the party" }), "active");
db.exec("CREATE TABLE health_fallback (owner_id TEXT, agent_id TEXT, switched_on INTEGER, as_of_ms INTEGER)");
db.exec("CREATE TABLE health_fallback_days (owner_id TEXT, agent_id TEXT, day TEXT, figures TEXT)");
db.exec("INSERT INTO health_fallback VALUES ('o', 'a', 1, 0)");
db.prepare("INSERT INTO health_fallback_days VALUES ('o', 'a', '2026-11-28', ?)").run(JSON.stringify({ stepCount: { value: 987654321987, unit: "count" } }));`,
        database,
      ],
      { encoding: "utf8" },
    );
    expect(seeded.status).toBe(0);
    const { child, privateKey } = run("senses", directory, {
      HIMAWARI_OPS_NODE: process.execPath,
      HIMAWARI_OPS_DATABASE: database,
    });
    expect(child.status, child.stderr).toBe(0);
    expect(child.stdout).not.toContain("health.sample");
    expect(child.stdout).not.toContain("secret dinner");
    const log = path.join(directory, "ops.log");
    writeFileSync(log, child.stdout);
    const opened = spawnSync("bash", [opener, log, privateKey], {
      encoding: "utf8",
    });
    expect(opened.status).toBe(0);
    expect(opened.stdout).toContain('"type":"health.sample","subtype":"sleep"');
    expect(opened.stdout).toContain('SENSES_DEVICES [{"id":"dev_phone","kind":"iphone"');
    expect(opened.stdout).not.toContain("slept badly");
    expect(opened.stdout).toContain('"type":"health.sample","n":1,"older_than_30_days":');
    expect(opened.stdout).toContain(
      '"as_of":"1970-01-01 00:00:00","days":1,"first_day":"2026-11-28"',
    );
    expect(opened.stdout).not.toContain("987654321987");
  });

  it("collects before it restarts and confirms the service came back", () => {
    const directory = temporary();
    const { child } = run("restart", directory, {
      HIMAWARI_OPS_LOCK: path.join(directory, "deploy.lock"),
    });
    expect(child.status).toBe(0);
    const calls = readFileSync(path.join(directory, "calls"), "utf8");
    expect(calls).toContain("systemctl restart himawari-prod.service");
    expect(child.stdout.indexOf("OPS_SEALED_BEGIN")).toBeLessThan(
      child.stdout.indexOf("OPS_RESTARTED"),
    );
  });

  it("does not restart while a deploy holds the lock", async () => {
    const directory = temporary();
    const lock = path.join(directory, "deploy.lock");
    const ready = path.join(directory, "ready");
    const holder = spawn(
      "bash",
      [
        "-c",
        `exec 9> ${JSON.stringify(lock)}; flock -n 9; touch ${JSON.stringify(ready)}; exec sleep 30`,
      ],
      { stdio: "ignore" },
    );
    try {
      const until = Date.now() + 5000;
      while (Date.now() < until && spawnSync("test", ["-e", ready]).status !== 0)
        spawnSync("sleep", ["0.1"]);
      const { child } = run("restart", directory, { HIMAWARI_OPS_LOCK: lock });
      expect(child.status).toBe(75);
      expect(child.stderr).toContain("OPS_REFUSED BUSY");
      expect(spawnSync("test", ["-e", path.join(directory, "calls")]).status).not.toBe(0);
    } finally {
      holder.kill("SIGKILL");
    }
  });

  it.each([
    "computers-probe",
    "project-computers-probe",
    "project-github-probe",
    "browser-errands",
    "browser-walk",
    "speech-probe",
  ])(
    "does not start %s while a deploy, which restarts the computers service and walks the browser itself, holds the lock",
    async (action) => {
      const directory = temporary();
      const lock = path.join(directory, "deploy.lock");
      const ready = path.join(directory, "ready");
      const holder = spawn(
        "bash",
        [
          "-c",
          `exec 9> ${JSON.stringify(lock)}; flock -n 9; touch ${JSON.stringify(ready)}; exec sleep 30`,
        ],
        { stdio: "ignore" },
      );
      const { socketPath, seen, server } = await fakeComputers(directory);
      try {
        const until = Date.now() + 5000;
        while (Date.now() < until && spawnSync("test", ["-e", ready]).status !== 0)
          spawnSync("sleep", ["0.1"]);
        const child = await runAsync(action, directory, {
          HIMAWARI_OPS_LOCK: lock,
          HIMAWARI_OPS_COMPUTERS_SOCKET: socketPath,
          HIMAWARI_OPS_DOCKER: path.join(directory, "no-docker"),
        });
        expect(child.stderr).toContain("OPS_REFUSED BUSY");
        expect(child.status).toBe(75);
        expect(seen).toEqual([]);
      } finally {
        server.close();
        holder.kill("SIGKILL");
      }
    },
    30000,
  );

  it("installs the heartbeat from main with the ping address read from standard input and never prints it", () => {
    const directory = temporary();
    const root = path.join(directory, "root");
    const address = "https://hc-ping.com/0f4c2a6e-91d7-4b5e-a3c8-7d2e1f9b6a40";
    const { child } = run(
      "heartbeat-install",
      directory,
      { HIMAWARI_OPS_MIRROR: mirrorOfMain(directory), HEARTBEAT_ROOT: root },
      `${address}\n`,
    );
    expect(child.stderr).toBe("");
    expect(child.status).toBe(0);
    expect(child.stdout).toMatch(/^OPS_HEARTBEAT_INSTALLED timer=active$/m);
    expect(child.stdout).not.toContain(address);
    expect(readFileSync(path.join(root, "etc/himawari-heartbeat/healthcheck-url"), "utf8")).toBe(
      `${address}\n`,
    );
    expect(existsSync(path.join(root, "etc/systemd/system/himawari-outage-push.path"))).toBe(true);
    expect(readFileSync(path.join(directory, "calls"), "utf8")).toContain(
      "systemctl enable --now himawari-heartbeat.timer",
    );
  });

  it("installs the daily TestFlight timers from main with the GitHub token read from standard input and never prints it", () => {
    const directory = temporary();
    const root = path.join(directory, "root");
    const token = `github_pat_${"c".repeat(40)}`;
    const { child } = run(
      "testflight-daily-install",
      directory,
      { HIMAWARI_OPS_MIRROR: mirrorOfMain(directory), TESTFLIGHT_DAILY_ROOT: root },
      `${token}\n`,
    );
    expect(child.stderr).toBe("");
    expect(child.status).toBe(0);
    expect(child.stdout).toMatch(
      /^OPS_TESTFLIGHT_DAILY_INSTALLED trigger=active verify=active nightly=active audit=active push=active$/m,
    );
    expect(`${child.stdout}${child.stderr}`).not.toContain(token);
    expect(
      readFileSync(path.join(root, "etc/himawari-testflight-daily/github-token"), "utf8"),
    ).toBe(`${token}\n`);
    expect(
      readFileSync(
        path.join(root, "etc/systemd/system/himawari-testflight-daily-trigger.timer"),
        "utf8",
      ),
    ).toContain("OnCalendar=*-*-* 05:30:00 Asia/Tokyo");
    expect(existsSync(path.join(root, "etc/systemd/system/himawari-testflight-push.path"))).toBe(
      true,
    );
  });

  it("[ADR-0365] puts the key that rents the voice call's graphics card among the service's secrets and never prints it", () => {
    const directory = temporary();
    const stateRoot = path.join(directory, "state-root");
    const secrets = path.join(stateRoot, "state", "secrets");
    mkdirSync(secrets, { recursive: true });
    const key = `ak-${"A1".repeat(11)}:as-${"b2".repeat(11)}`;
    const chown = path.join(directory, "chown");
    writeFileSync(
      chown,
      `#!/bin/bash\necho "$1" > ${JSON.stringify(path.join(directory, "owner"))}\n`,
    );
    chmodSync(chown, 0o755);
    const settings = {
      HIMAWARI_OPS_MIRROR: mirrorOfMain(directory),
      HIMAWARI_OPS_STATE_ROOT: stateRoot,
      HIMAWARI_OPS_CHOWN: chown,
    };
    const { child } = run("voice-front-install", directory, settings, `${key}\n`);
    expect(child.stderr).toBe("");
    expect(child.status).toBe(0);
    expect(child.stdout).toMatch(
      /^OPS_VOICE_FRONT_INSTALLED secret=voice-front-host\.v1 bytes=51 mode=600$/m,
    );
    expect(child.stdout).not.toContain(key.slice(3, 12));
    expect(readFileSync(path.join(secrets, "voice-front-host.v1"), "utf8")).toBe(key);
    expect(readdirSync(secrets)).toEqual(["voice-front-host.v1"]);
    expect(readFileSync(path.join(directory, "owner"), "utf8")).toBe(
      "himawari-prod:himawari-prod\n",
    );

    const wrong = run("voice-front-install", directory, settings, "ak-hunter2hunter2\n").child;
    expect(wrong.status).toBe(70);
    expect(wrong.stderr).toContain("OPS_REFUSED VOICE_FRONT_KEY_INVALID");
    expect(`${wrong.stdout}${wrong.stderr}`).not.toContain("hunter2");
    expect(readFileSync(path.join(secrets, "voice-front-host.v1"), "utf8")).toBe(key);
  });

  it("[ADR-0445] puts the key of the drawing service among the service's secrets and never prints it", () => {
    const directory = temporary();
    const stateRoot = path.join(directory, "state-root");
    const secrets = path.join(stateRoot, "state", "secrets");
    mkdirSync(secrets, { recursive: true });
    const chown = path.join(directory, "chown");
    writeFileSync(
      chown,
      `#!/bin/bash\necho "$1" > ${JSON.stringify(path.join(directory, "owner"))}\n`,
    );
    chmodSync(chown, 0o755);
    const settings = { HIMAWARI_OPS_STATE_ROOT: stateRoot, HIMAWARI_OPS_CHOWN: chown };
    const key = `LLM|1234567890|${"aB3x".repeat(6)}`;
    const { child } = run("picture-maker-install", directory, settings, `${key}\n`);
    expect(child.stderr).toBe("");
    expect(child.status).toBe(0);
    expect(child.stdout).toContain(
      `OPS_PICTURE_MAKER_INSTALLED secret=picture-maker.v1 bytes=${key.length} mode=600`,
    );
    expect(child.stdout).not.toContain("aB3x");
    expect(readFileSync(path.join(secrets, "picture-maker.v1"), "utf8")).toBe(key);
    expect(readFileSync(path.join(directory, "owner"), "utf8")).toBe(
      "himawari-prod:himawari-prod\n",
    );

    const wrong = run("picture-maker-install", directory, settings, "hunter2 hunter2\n").child;
    expect(wrong.status).toBe(70);
    expect(wrong.stderr).toContain("OPS_REFUSED PICTURE_MAKER_KEY_INVALID");
    expect(`${wrong.stdout}${wrong.stderr}`).not.toContain("hunter2");
    expect(readFileSync(path.join(secrets, "picture-maker.v1"), "utf8")).toBe(key);
    expect(readdirSync(secrets)).toEqual(["picture-maker.v1"]);
  });

  it("[ADR-0402] asks the phone line program from main how it is doing", () => {
    const directory = temporary();
    const { child } = run("phone-line-status", directory, {
      HIMAWARI_OPS_MIRROR: mirrorOfMain(directory),
    });
    expect(child.status).toBe(0);
    expect(child.stdout).toMatch(
      /^OPS_PHONE_LINE_STATUS service=\S* registration=\S* calls=\S* memory=\S*$/m,
    );
    expect(child.stdout).toContain("OPS_DONE");

    const missing = run("phone-line-status", directory, {
      HIMAWARI_OPS_MIRROR: path.join(directory, "nowhere"),
    }).child;
    expect(missing.status).toBe(70);
    expect(missing.stderr).toContain("OPS_REFUSED PHONE_LINE_SCRIPT_MISSING");
  });

  const projectKey = (bits) =>
    generateKeyPairSync("rsa", { modulusLength: bits }).privateKey.export({
      type: "pkcs1",
      format: "pem",
    });
  const installProjectKey = (directory, input) =>
    run(
      "projects-github-key-install",
      directory,
      {
        HIMAWARI_OPS_STATE_ROOT: directory,
        HIMAWARI_OPS_NODE: process.execPath,
        HIMAWARI_OPS_CHOWN: "true",
      },
      input,
    ).child;

  it("puts the projects GitHub App key among the secrets once, readable by the service only, and never prints it", () => {
    const directory = temporary();
    const secrets = path.join(directory, "state", "secrets");
    mkdirSync(secrets, { recursive: true });
    const key = projectKey(2048);
    const first = installProjectKey(directory, key);
    expect(first.stderr).toBe("");
    expect(first.stdout).toMatch(/^OPS_PROJECTS_GITHUB_KEY state=installed bits=2048$/m);
    const file = path.join(secrets, "projects-github.v1");
    expect(readFileSync(file, "utf8")).toBe(key);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(installProjectKey(directory, key).stdout).toMatch(/state=already_there/);
    const other = installProjectKey(directory, projectKey(2048));
    expect(other.status).toBe(70);
    expect(other.stderr).toContain("OPS_REFUSED PROJECTS_GITHUB_KEY_DIFFERS");
    expect(readFileSync(file, "utf8")).toBe(key);
    expect(readdirSync(secrets)).toEqual(["projects-github.v1"]);
    expect(`${first.stdout}${other.stdout}${other.stderr}`).not.toContain("PRIVATE KEY");
  });

  it("refuses anything that is not an RSA private key for the projects GitHub App and leaves nothing behind", () => {
    const directory = temporary();
    const secrets = path.join(directory, "state", "secrets");
    mkdirSync(secrets, { recursive: true });
    for (const input of [
      "",
      "hunter2-not-a-key\n",
      projectKey(1024),
      `${projectKey(2048)}${" ".repeat(4096)}`,
    ]) {
      const child = installProjectKey(directory, input);
      expect(child.status).toBe(70);
      expect(child.stderr).toContain("OPS_REFUSED PROJECTS_GITHUB_KEY_INVALID");
      expect(`${child.stdout}${child.stderr}`).not.toContain("hunter2");
    }
    expect(readdirSync(secrets)).toEqual([]);
  });

  it("starts the daily TestFlight trigger service on request and prints its result", () => {
    const directory = temporary();
    const { child } = run("testflight-daily-trigger", directory);
    expect(child.status).toBe(0);
    expect(child.stdout).toMatch(/^OPS_TESTFLIGHT_DAILY_TRIGGER result=/m);
    expect(readFileSync(path.join(directory, "calls"), "utf8")).toContain(
      "systemctl start himawari-testflight-daily-trigger.service",
    );
  });

  it("refuses something that is not a GitHub token for the daily TestFlight timers and does not echo it", () => {
    const directory = temporary();
    const root = path.join(directory, "root");
    const { child } = run(
      "testflight-daily-install",
      directory,
      { HIMAWARI_OPS_MIRROR: mirrorOfMain(directory), TESTFLIGHT_DAILY_ROOT: root },
      "hunter2-not-a-token\n",
    );
    expect(child.status).toBe(70);
    expect(child.stderr).toContain("TESTFLIGHT_DAILY_TOKEN_INVALID");
    expect(child.stderr).toContain("OPS_REFUSED TESTFLIGHT_DAILY_INSTALL_FAILED");
    expect(`${child.stdout}${child.stderr}`).not.toContain("hunter2");
    expect(existsSync(path.join(root, "etc/himawari-testflight-daily"))).toBe(false);
  });

  it.each([
    ["the unit names", (release) => release],
    ["[ADR 0447] the pointer names", (_release, install) => path.join(install, "current")],
  ])(
    "sends the test push with the release %s as the service account and prints only counts",
    (_, named) => {
      const directory = temporary();
      const install = path.join(directory, "opt");
      const release = path.join(install, "releases", "2026-11-29-81d94d42");
      const configuration = path.join(release, "config.json");
      const configured = path.join(directory, "config.json");
      symlinkSync(configuration, configured);
      mkdirSync(path.join(release, "bin"), { recursive: true });
      const cli = path.join(release, "bin", "himawari");
      writeFileSync(
        cli,
        `#!/bin/bash\necho "cli PATH=$PATH $*" >> ${JSON.stringify(path.join(directory, "calls"))}\necho '{"outputSchemaVersion":1,"command":"push.test","registrations":1,"sent":1,"failures":[]}'\n`,
      );
      chmodSync(cli, 0o755);
      const unit = path.join(directory, "himawari-prod.service");
      writeFileSync(
        unit,
        `[Service]\nEnvironment=PATH=/opt/himawari/node/bin:/usr/bin\nExecStart=node --prefix ${named(release, install)}\n`,
      );
      writeFileSync(configuration, "{}");
      if (named(release, install) !== release) symlinkSync(release, named(release, install));
      const runuser = path.join(directory, "runuser");
      writeFileSync(
        runuser,
        `#!/bin/bash\necho "runuser $1 $2" >> ${JSON.stringify(path.join(directory, "calls"))}\nshift 3\nexec "$@"\n`,
      );
      chmodSync(runuser, 0o755);
      const { child } = run("push-test", directory, {
        HIMAWARI_OPS_INSTALL_ROOT: install,
        HIMAWARI_OPS_UNIT_PATH: unit,
        HIMAWARI_OPS_RUNUSER: runuser,
        HIMAWARI_OPS_CONFIG: configured,
        HIMAWARI_OPS_STATE_ROOT: "/var/lib/himawari",
      });
      expect(child.stderr).toBe("");
      expect(child.status).toBe(0);
      expect(child.stdout).toMatch(
        /^OPS_PUSH_TEST \{"outputSchemaVersion":1,"command":"push.test","registrations":1,"sent":1,"failures":\[\]\}$/m,
      );
      const calls = readFileSync(path.join(directory, "calls"), "utf8");
      expect(calls).toContain("runuser -u himawari-prod");
      expect(calls).toContain(
        `cli PATH=/opt/himawari/node/bin:/usr/bin push test --config ${configuration} --secret-dir /var/lib/himawari/state/secrets`,
      );
    },
  );

  it("eval-chats exports chats read-only as the service account and prints them only sealed to the eval key", () => {
    const directory = temporary();
    const install = path.join(directory, "opt");
    const release = path.join(install, "releases", "2026-12-04-81d94d42");
    mkdirSync(path.join(release, "bin"), { recursive: true });
    releaseKnows(release, "export-chats");
    const cli = path.join(release, "bin", "himawari");
    writeFileSync(
      cli,
      `#!/bin/bash\necho "cli $*" >> ${JSON.stringify(path.join(directory, "calls"))}\nwhile [[ $# -gt 0 ]]; do [[ "$1" == --out ]] && out="$2"; shift; done\nmkdir -p "$out"\necho "owner: 下周三和佐藤吃饭" > "$out/CHATS.md"\necho '{"command":"data.export-chats","counts":{"threads":1,"messages":2},"withheld":{"messages":0},"sealed":false}'\n`,
    );
    chmodSync(cli, 0o755);
    const unit = path.join(directory, "himawari-prod.service");
    writeFileSync(
      unit,
      `[Service]\nEnvironment=PATH=/opt/himawari/node/bin:/usr/bin\nExecStart=${release}/bin/himawari-service\n`,
    );
    const runuser = path.join(directory, "runuser");
    writeFileSync(
      runuser,
      `#!/bin/bash\necho "runuser $1 $2" >> ${JSON.stringify(path.join(directory, "calls"))}\nshift 3\nexec "$@"\n`,
    );
    chmodSync(runuser, 0o755);
    mkdirSync(path.join(directory, "eval-keys-dir"));
    const evalKeys = keys(path.join(directory, "eval-keys-dir"));
    const mirror = path.join(directory, "eval-mirror");
    mkdirSync(path.join(mirror, "scripts", "operations"), { recursive: true });
    cpSync(evalKeys.publicKey, path.join(mirror, "scripts", "operations", "eval-export.pub.pem"));
    for (const args of [
      ["init", "--quiet", "--initial-branch=main"],
      ["add", "."],
      ["commit", "--quiet", "-m", "main"],
    ])
      expect(
        spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-C", mirror, ...args])
          .status,
      ).toBe(0);
    const { child } = run("eval-chats", directory, {
      HIMAWARI_OPS_INSTALL_ROOT: install,
      HIMAWARI_OPS_UNIT_PATH: unit,
      HIMAWARI_OPS_RUNUSER: runuser,
      HIMAWARI_OPS_MIRROR: mirror,
      HIMAWARI_OPS_CONFIG: "/etc/himawari/config.json",
      HIMAWARI_OPS_STATE_ROOT: "/var/lib/himawari",
    });
    expect(child.stderr).toBe("");
    expect(child.status).toBe(0);
    expect(child.stdout).toContain('OPS_EVAL_CHATS "counts":{"threads":1,"messages":2}');
    expect(child.stdout).not.toContain("佐藤");
    const calls = readFileSync(path.join(directory, "calls"), "utf8");
    expect(calls).toContain("runuser -u himawari-prod");
    expect(calls).toMatch(
      /cli data export-chats --live --allow-unsealed --config \/etc\/himawari\/config.json --secret-dir \/var\/lib\/himawari\/state\/secrets --out \S+\/chats --operator eval-chats/,
    );
    const log = path.join(directory, "ops.log");
    writeFileSync(log, child.stdout);
    const opened = spawnSync("bash", [opener, log, evalKeys.privateKey]);
    expect(opened.status).toBe(0);
    const unpacked = path.join(directory, "unpacked");
    mkdirSync(unpacked);
    expect(spawnSync("tar", ["-xz", "-C", unpacked], { input: opened.stdout }).status).toBe(0);
    expect(readFileSync(path.join(unpacked, "chats", "CHATS.md"), "utf8")).toContain(
      "下周三和佐藤吃饭",
    );
    mkdirSync(path.join(directory, "wrong-keys"));
    const wrongKey = keys(path.join(directory, "wrong-keys"));
    expect(spawnSync("bash", [opener, log, wrongKey.privateKey]).status).not.toBe(0);
  });

  it("run-trace passes the start time to the release CLI, seals the trace to the eval key, and refuses without a time or on a serving release that lacks the command", () => {
    const directory = temporary();
    const install = path.join(directory, "opt");
    const release = path.join(install, "releases", "2026-12-16-81d94d42");
    mkdirSync(path.join(release, "bin"), { recursive: true });
    const cli = path.join(release, "bin", "himawari");
    writeFileSync(
      cli,
      `#!/bin/bash\necho "cli $*" >> ${JSON.stringify(path.join(directory, "calls"))}\nwhile [[ $# -gt 0 ]]; do [[ "$1" == --out ]] && out="$2"; shift; done\nmkdir -p "$out"\necho '{"runs":[{"events":[{"payload":{"text":"rm plants-vs-zombies.html"}}]}]}' > "$out/run-trace.json"\necho '{"command":"data.export-run-trace","counts":{"runs":1,"withheld":0}}'\n`,
    );
    chmodSync(cli, 0o755);
    const unit = path.join(directory, "himawari-prod.service");
    writeFileSync(
      unit,
      `[Service]\nEnvironment=PATH=/opt/himawari/node/bin:/usr/bin\nExecStart=${release}/bin/himawari-service\n`,
    );
    const runuser = path.join(directory, "runuser");
    writeFileSync(runuser, `#!/bin/bash\nshift 3\nexec "$@"\n`);
    chmodSync(runuser, 0o755);
    mkdirSync(path.join(directory, "eval-keys-dir"));
    const evalKeys = keys(path.join(directory, "eval-keys-dir"));
    const mirror = path.join(directory, "eval-mirror");
    mkdirSync(path.join(mirror, "scripts", "operations"), { recursive: true });
    cpSync(evalKeys.publicKey, path.join(mirror, "scripts", "operations", "eval-export.pub.pem"));
    for (const args of [
      ["init", "--quiet", "--initial-branch=main"],
      ["add", "."],
      ["commit", "--quiet", "-m", "main"],
    ])
      expect(
        spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-C", mirror, ...args])
          .status,
      ).toBe(0);
    const environment = {
      HIMAWARI_OPS_INSTALL_ROOT: install,
      HIMAWARI_OPS_UNIT_PATH: unit,
      HIMAWARI_OPS_RUNUSER: runuser,
      HIMAWARI_OPS_MIRROR: mirror,
      HIMAWARI_OPS_CONFIG: "/etc/himawari/config.json",
      HIMAWARI_OPS_STATE_ROOT: "/var/lib/himawari",
    };
    const refused = run("run-trace", directory, environment, "\n").child;
    expect(refused.status).not.toBe(0);
    expect(refused.stderr).toContain("OPS_REFUSED RUN_TRACE_AT_INVALID");
    expect(existsSync(path.join(directory, "calls"))).toBe(false);
    releaseKnows(release, "export-chats");
    const tooOld = run("run-trace", directory, environment, "2026-12-15T09:00Z\n").child;
    expect(tooOld.status).toBe(70);
    expect(tooOld.stderr).toContain(
      "OPS_REFUSED RELEASE_LACKS_COMMAND: the serving release 2026-12-16-81d94d42 has no data export-run-trace yet",
    );
    expect(existsSync(path.join(directory, "calls"))).toBe(false);
    releaseKnows(release, "export-chats", "export-run-trace");
    const { child } = run("run-trace", directory, environment, "2026-12-15T09:00Z\n");
    expect(child.stderr).toBe("");
    expect(child.status).toBe(0);
    expect(child.stdout).toContain('OPS_EVAL_CHATS "counts":{"runs":1,"withheld":0}');
    expect(child.stdout).not.toContain("plants-vs-zombies");
    expect(readFileSync(path.join(directory, "calls"), "utf8")).toMatch(
      /cli data export-run-trace --live --since 2026-12-15T09:00Z --config \/etc\/himawari\/config.json --secret-dir \/var\/lib\/himawari\/state\/secrets --out \S+\/chats --operator run-trace/,
    );
    writeFileSync(path.join(directory, "calls"), "");
    const fromTokyo = run("run-trace", directory, environment, "2026-12-15T18:00+09:00\n").child;
    expect(fromTokyo.status).toBe(0);
    expect(readFileSync(path.join(directory, "calls"), "utf8")).toContain(
      "--since 2026-12-15T09:00:00Z ",
    );
    writeFileSync(path.join(directory, "calls"), "");
    const oneRound = run("run-trace", directory, environment, "real-jobs:labels-1\n").child;
    expect(oneRound.status).toBe(0);
    expect(readFileSync(path.join(directory, "calls"), "utf8")).toMatch(
      /cli data export-run-trace --live --real-jobs labels-1 --config /,
    );
    writeFileSync(path.join(directory, "calls"), "");
    const odd = run("run-trace", directory, environment, "real-jobs:../x\n").child;
    expect(odd.stderr).toContain("OPS_REFUSED RUN_TRACE_AT_INVALID");
    expect(readFileSync(path.join(directory, "calls"), "utf8")).toBe("");
    const log = path.join(directory, "ops.log");
    writeFileSync(log, child.stdout);
    const opened = spawnSync("bash", [opener, log, evalKeys.privateKey]);
    expect(opened.status).toBe(0);
    const unpacked = path.join(directory, "unpacked");
    mkdirSync(unpacked);
    expect(spawnSync("tar", ["-xz", "-C", unpacked], { input: opened.stdout }).status).toBe(0);
    expect(readFileSync(path.join(unpacked, "chats", "run-trace.json"), "utf8")).toContain(
      "rm plants-vs-zombies.html",
    );
  });

  const exportsThroughTheRelease = (action, command) => {
    const directory = temporary();
    const install = path.join(directory, "opt");
    const release = path.join(install, "releases", "2026-12-16-81d94d42");
    mkdirSync(path.join(release, "bin"), { recursive: true });
    const cli = path.join(release, "bin", "himawari");
    writeFileSync(
      cli,
      `#!/bin/bash\necho "cli $*" >> ${JSON.stringify(path.join(directory, "calls"))}\nwhile [[ $# -gt 0 ]]; do [[ "$1" == --out ]] && out="$2"; shift; done\nmkdir -p "$out"\necho '{"ranking":[{"missing":"打电话","timesRequested":3}]}' > "$out/owed-things.json"\necho '{"command":"data.export-owed","counts":{"things":4,"wakes":1}}'\n`,
    );
    chmodSync(cli, 0o755);
    const unit = path.join(directory, "himawari-prod.service");
    writeFileSync(
      unit,
      `[Service]\nEnvironment=PATH=/opt/himawari/node/bin:/usr/bin\nExecStart=${release}/bin/himawari-service\n`,
    );
    const runuser = path.join(directory, "runuser");
    writeFileSync(runuser, `#!/bin/bash\nshift 3\nexec "$@"\n`);
    chmodSync(runuser, 0o755);
    mkdirSync(path.join(directory, "eval-keys-dir"));
    const evalKeys = keys(path.join(directory, "eval-keys-dir"));
    const mirror = path.join(directory, "eval-mirror");
    mkdirSync(path.join(mirror, "scripts", "operations"), { recursive: true });
    cpSync(evalKeys.publicKey, path.join(mirror, "scripts", "operations", "eval-export.pub.pem"));
    for (const args of [
      ["init", "--quiet", "--initial-branch=main"],
      ["add", "."],
      ["commit", "--quiet", "-m", "main"],
    ])
      expect(
        spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-C", mirror, ...args])
          .status,
      ).toBe(0);
    const environment = {
      HIMAWARI_OPS_INSTALL_ROOT: install,
      HIMAWARI_OPS_UNIT_PATH: unit,
      HIMAWARI_OPS_RUNUSER: runuser,
      HIMAWARI_OPS_MIRROR: mirror,
      HIMAWARI_OPS_CONFIG: "/etc/himawari/config.json",
      HIMAWARI_OPS_STATE_ROOT: "/var/lib/himawari",
    };
    releaseKnows(release, "export-chats", "export-run-trace");
    const tooOld = run(action, directory, environment).child;
    expect(tooOld.status).toBe(70);
    expect(tooOld.stderr).toContain(
      `OPS_REFUSED RELEASE_LACKS_COMMAND: the serving release 2026-12-16-81d94d42 has no data ${command} yet`,
    );
    expect(existsSync(path.join(directory, "calls"))).toBe(false);
    releaseKnows(release, "export-chats", command);
    const { child } = run(action, directory, environment);
    expect(child.stderr).toBe("");
    expect(child.status).toBe(0);
    expect(child.stdout).toContain('OPS_EVAL_CHATS "counts":{"things":4,"wakes":1}');
    expect(child.stdout).not.toContain("打电话");
    expect(readFileSync(path.join(directory, "calls"), "utf8")).toMatch(
      new RegExp(
        `cli data ${command} --live --config /etc/himawari/config.json --secret-dir /var/lib/himawari/state/secrets --out \\S+/chats --operator ${action}`,
      ),
    );
    const log = path.join(directory, "ops.log");
    writeFileSync(log, child.stdout);
    const opened = spawnSync("bash", [opener, log, evalKeys.privateKey]);
    expect(opened.status).toBe(0);
    const unpacked = path.join(directory, "unpacked");
    mkdirSync(unpacked);
    expect(spawnSync("tar", ["-xz", "-C", unpacked], { input: opened.stdout }).status).toBe(0);
    expect(readFileSync(path.join(unpacked, "chats", "owed-things.json"), "utf8")).toContain(
      "打电话",
    );
  };

  it("owed-things exports through the release CLI, prints only the counts, and seals the rest to the eval key", () =>
    exportsThroughTheRelease("owed-things", "export-owed"));

  it("memory-changes exports through the release CLI, prints only the counts, and seals the rest to the eval key", () =>
    exportsThroughTheRelease("memory-changes", "export-memory-changes"));

  it("eval-chats names the export error code without printing what the export wrote", () => {
    const directory = temporary();
    const install = path.join(directory, "opt");
    const release = path.join(install, "releases", "2026-12-04-81d94d42");
    mkdirSync(path.join(release, "bin"), { recursive: true });
    releaseKnows(release, "export-chats");
    const cli = path.join(release, "bin", "himawari");
    writeFileSync(
      cli,
      `#!/bin/bash\necho '{"event":"export.plan","note":"下周三和佐藤吃饭"}'\necho '{"error":{"code":"SQLITE_CANTOPEN"}}' >&2\nexit 1\n`,
    );
    chmodSync(cli, 0o755);
    const unit = path.join(directory, "himawari-prod.service");
    writeFileSync(
      unit,
      `[Service]\nEnvironment=PATH=/usr/bin\nExecStart=${release}/bin/himawari-service\n`,
    );
    const runuser = path.join(directory, "runuser");
    writeFileSync(runuser, `#!/bin/bash\nshift 3\nexec "$@"\n`);
    chmodSync(runuser, 0o755);
    mkdirSync(path.join(directory, "eval-keys-dir"));
    const evalKeys = keys(path.join(directory, "eval-keys-dir"));
    const mirror = path.join(directory, "eval-mirror");
    mkdirSync(path.join(mirror, "scripts", "operations"), { recursive: true });
    cpSync(evalKeys.publicKey, path.join(mirror, "scripts", "operations", "eval-export.pub.pem"));
    for (const args of [
      ["init", "--quiet", "--initial-branch=main"],
      ["add", "."],
      ["commit", "--quiet", "-m", "main"],
    ])
      expect(
        spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-C", mirror, ...args])
          .status,
      ).toBe(0);
    const { child } = run("eval-chats", directory, {
      HIMAWARI_OPS_INSTALL_ROOT: install,
      HIMAWARI_OPS_UNIT_PATH: unit,
      HIMAWARI_OPS_RUNUSER: runuser,
      HIMAWARI_OPS_MIRROR: mirror,
    });
    expect(child.status).toBe(70);
    expect(child.stderr).toContain(
      "OPS_REFUSED EVAL_CHATS_EXPORT_FAILED: the release CLI exited 1 code=SQLITE_CANTOPEN",
    );
    expect(`${child.stdout}${child.stderr}`).not.toContain("佐藤");
  });

  it("eval-chats refuses when main has no eval key and never runs the export", () => {
    const directory = temporary();
    const install = path.join(directory, "opt");
    const release = path.join(install, "releases", "2026-12-04-81d94d42");
    mkdirSync(path.join(release, "bin"), { recursive: true });
    releaseKnows(release, "export-chats");
    const cli = path.join(release, "bin", "himawari");
    writeFileSync(
      cli,
      `#!/bin/bash\necho "cli $*" >> ${JSON.stringify(path.join(directory, "calls"))}\n`,
    );
    chmodSync(cli, 0o755);
    const unit = path.join(directory, "himawari-prod.service");
    writeFileSync(
      unit,
      `[Service]\nEnvironment=PATH=/usr/bin\nExecStart=${release}/bin/himawari-service\n`,
    );
    const { child } = run("eval-chats", directory, {
      HIMAWARI_OPS_INSTALL_ROOT: install,
      HIMAWARI_OPS_UNIT_PATH: unit,
      HIMAWARI_OPS_RUNUSER: path.join(directory, "no-runuser"),
      HIMAWARI_OPS_MIRROR: mirrorOfMain(directory),
    });
    expect(child.status).toBe(70);
    expect(child.stderr).toContain("OPS_REFUSED EVAL_CHATS_KEY_MISSING");
    expect(
      existsSync(path.join(directory, "calls")) &&
        readFileSync(path.join(directory, "calls"), "utf8"),
    ).not.toContain("cli ");
  });

  it("keepalive-status reports the host and finishes without a stress-ng process", () => {
    const directory = temporary();
    const { child } = run("keepalive-status", directory, {});
    expect(child.status).toBe(0);
    expect(child.stdout).toMatch(/^OPS_KEEPALIVE_HOST cpus=\d+/m);
    expect(child.stdout).toMatch(/^OPS_DONE /m);
  }, 20000);

  it("keepalive-install writes a low-priority unit, retires the old one and reads the load back", () => {
    const directory = temporary();
    const systemd = path.join(directory, "systemd");
    mkdirSync(systemd);
    const stress = path.join(directory, "stress-ng");
    writeFileSync(stress, "#!/bin/bash\nexit 0\n");
    chmodSync(stress, 0o755);
    const { child } = run("keepalive-install", directory, {
      HIMAWARI_OPS_STRESS_NG: stress,
      HIMAWARI_OPS_SYSTEMD_DIR: systemd,
      HIMAWARI_OPS_KEEPALIVE_SETTLE: "0",
      HIMAWARI_OPS_KEEPALIVE_SAMPLE: "1",
    });
    expect(child.stderr).toBe("");
    expect(child.status).toBe(0);
    const unit = readFileSync(path.join(systemd, "himawari-keepalive.service"), "utf8");
    expect(unit).toContain(`ExecStart=${stress} --cpu 0 --cpu-load 28`);
    expect(unit).toContain("CPUSchedulingPolicy=idle");
    expect(unit).toContain("MemoryMax=256M");
    const calls = readFileSync(path.join(directory, "calls"), "utf8");
    expect(calls).toContain("systemctl disable --now oracle-keepalive.service");
    expect(calls).toContain("systemctl enable --now himawari-keepalive.service");
    expect(child.stdout).toMatch(/^OPS_KEEPALIVE_AFTER cpu_busy=\d+\.\d target=28 /m);
  }, 60000);

  it("keepalive-install refuses a load below Oracle's idle line", () => {
    const directory = temporary();
    const { child } = run("keepalive-install", directory, { HIMAWARI_OPS_KEEPALIVE_LOAD: "10" });
    expect(child.status).toBe(64);
    expect(child.stderr).toContain("OPS_REFUSED KEEPALIVE_LOAD_INVALID");
  });

  it("refuses the test push when the service unit names no release under the releases root", () => {
    const directory = temporary();
    const unit = path.join(directory, "himawari-prod.service");
    writeFileSync(unit, "[Service]\nEnvironment=PATH=/usr/bin\nExecStart=/somewhere/else\n");
    const { child } = run("push-test", directory, {
      HIMAWARI_OPS_INSTALL_ROOT: path.join(directory, "opt"),
      HIMAWARI_OPS_UNIT_PATH: unit,
      HIMAWARI_OPS_RUNUSER: path.join(directory, "no-runuser"),
    });
    expect(child.status).toBe(70);
    expect(child.stderr).toContain("OPS_REFUSED PUSH_TEST_RELEASE_UNKNOWN");
  });

  it("runs the connection probe as the service account and says so when runPolicy has no github entry, ignoring a stray top-level one", () => {
    const directory = temporary();
    const config = path.join(directory, "config.json");
    writeFileSync(
      config,
      JSON.stringify({
        appConnections: [{ name: "github" }],
        runPolicy: { appConnections: [{ name: "linear" }] },
      }),
    );
    const runuser = path.join(directory, "runuser");
    writeFileSync(
      runuser,
      `#!/bin/bash\necho "runuser $1 $2" >> ${JSON.stringify(path.join(directory, "calls"))}\nshift 3\nexec "$@"\n`,
    );
    chmodSync(runuser, 0o755);
    const { child } = run("connection-probe", directory, {
      HIMAWARI_OPS_RUNUSER: runuser,
      HIMAWARI_OPS_NODE: process.execPath,
      HIMAWARI_OPS_CONFIG: config,
    });
    expect(child.stderr).toBe("");
    expect(child.status).toBe(0);
    expect(child.stdout).toContain("OPS_CONNECTION config github_entry_missing");
    expect(readFileSync(path.join(directory, "calls"), "utf8")).toContain(
      "runuser -u himawari-prod",
    );
  });

  describe("gateway-models", () => {
    const setting = (chosen = "magpie:claude-2/middle-model-1") => {
      const directory = temporary();
      const home = path.join(directory, "gateway-home");
      const providers = path.join(home, ".config/magpie/providers.json");
      const listed = path.join(home, ".cache/magpie/models/claude-2.json");
      const calls = path.join(directory, "gateway-calls");
      mkdirSync(path.dirname(providers), { recursive: true });
      mkdirSync(path.dirname(listed), { recursive: true });
      writeFileSync(
        providers,
        JSON.stringify({
          providers: [
            {
              id: "claude-2",
              key: "provider-key-never-printed",
              models: ["small-model-1", "middle-model-1"],
            },
          ],
        }),
      );
      writeFileSync(
        listed,
        JSON.stringify({
          models: ["small-model-1", "middle-model-1", "claude-old-4", "middle-model-2"].map(
            (ID) => ({ ID }),
          ),
        }),
      );
      const magpie = path.join(directory, "magpie");
      writeFileSync(
        magpie,
        `#!${process.execPath}
const { appendFileSync, readFileSync, writeFileSync } = require("node:fs");
const [, command, , ...values] = process.argv.slice(2);
appendFileSync(${JSON.stringify(calls)}, process.argv.slice(2).join(" ") + "\\n");
const state = JSON.parse(readFileSync(${JSON.stringify(providers)}, "utf8"));
const [entry] = state.providers;
const listed = JSON.parse(readFileSync(${JSON.stringify(listed)}, "utf8")).models.map(({ ID }) => ID);
if (command === "auto-include") Object.assign(entry, { autoInclude: values, models: listed });
if (command === "refresh-every") entry.refreshEvery = values[0];
if (command === "models" && values.length > 0) entry.models = values;
writeFileSync(${JSON.stringify(providers)}, JSON.stringify(state));
console.log("key " + entry.key);
`,
      );
      chmodSync(magpie, 0o755);
      const runuser = path.join(directory, "runuser");
      writeFileSync(runuser, `#!/bin/bash\nshift 3\nexec "$@"\n`);
      chmodSync(runuser, 0o755);
      const database = path.join(directory, "product.sqlite");
      const db = new DatabaseSync(database);
      db.exec("CREATE TABLE owner_preferences (model_ref TEXT)");
      db.prepare("INSERT INTO owner_preferences VALUES (?)").run(chosen);
      db.close();
      const ask = (input) =>
        run(
          "gateway-models",
          directory,
          {
            HIMAWARI_OPS_NODE: process.execPath,
            HIMAWARI_OPS_RUNUSER: runuser,
            HIMAWARI_OPS_DATABASE: database,
            HIMAWARI_OPS_MAGPIE: magpie,
            HIMAWARI_OPS_MAGPIE_HOME: home,
          },
          input,
        ).child;
      return {
        ask,
        calls: () => (existsSync(calls) ? readFileSync(calls, "utf8").trim().split("\n") : []),
      };
    };
    const line = (child, stage) =>
      JSON.parse(
        child.stdout
          .split("\n")
          .find((text) => text.startsWith(`OPS_MODEL_GATEWAY ${stage} `))
          .slice(`OPS_MODEL_GATEWAY ${stage} `.length),
      );

    it("given nothing, only shows what the provider in use offers and holds back, never its key", () => {
      const { ask, calls } = setting();
      const child = ask("\n");
      expect(child.stderr).toBe("");
      expect(child.status).toBe(0);
      expect(line(child, "now")).toEqual({
        provider: "claude-2",
        offered: ["small-model-1", "middle-model-1"],
        notOffered: ["claude-old-4", "middle-model-2"],
        refreshEvery: null,
        autoInclude: [],
      });
      expect(calls()).toEqual(["provider models claude-2"]);
      expect(child.stdout).not.toContain("never-printed");
    });

    it("offers the models it is given, keeps old ones back, and has later new ones offered by themselves", () => {
      const { ask } = setting();
      const child = ask("middle-model-2\n");
      expect(child.stderr).toBe("");
      expect(child.status).toBe(0);
      expect(line(child, "changed")).toEqual({
        provider: "claude-2",
        offered: ["small-model-1", "middle-model-1", "middle-model-2"],
        notOffered: ["claude-old-4"],
        refreshEvery: "1d",
        autoInclude: ["*"],
      });
      expect(child.stdout).not.toContain("never-printed");
    });

    it("given nothing while a group or no model is chosen, shows what each provider offers instead of failing", () => {
      for (const chosen of ["magpie:group/himawari-main", "deepseek-primary"]) {
        const { ask, calls } = setting(chosen);
        const child = ask("\n");
        expect(child.stderr).toBe("");
        expect(child.status).toBe(0);
        expect(line(child, "no-provider-in-use")).toEqual({
          providers: [{ provider: "claude-2", offered: ["small-model-1", "middle-model-1"] }],
        });
        expect(calls()).toEqual([]);
        expect(child.stdout).not.toContain("never-printed");
      }
    });

    it("REVERSE: changes nothing for a model the provider does not list, for odd input, or when no provider is chosen", () => {
      const unlisted = setting();
      expect(unlisted.ask("claude-nope\n")).toMatchObject({
        status: 70,
        stderr: expect.stringContaining("GATEWAY_MODELS_NOT_LISTED"),
      });
      expect(unlisted.calls()).toEqual(["provider models claude-2"]);
      const odd = setting();
      expect(odd.ask("a;id\n")).toMatchObject({
        status: 64,
        stderr: expect.stringContaining("GATEWAY_MODELS_INPUT_INVALID"),
      });
      expect(odd.calls()).toEqual([]);
      const group = setting("magpie:group/himawari-main");
      expect(group.ask("middle-model-2\n")).toMatchObject({
        status: 70,
        stderr: expect.stringContaining("GATEWAY_MODELS_PROVIDER_UNKNOWN"),
      });
      expect(group.calls()).toEqual([]);
    });
  });

  it("probes the owner's model on Magpie's Anthropic endpoint twice per mark mode with a one-hour mark and never prints the key", async () => {
    const directory = temporary();
    const key = "magpie-secret-key-for-probe";
    const seen = [];
    const shapes = [];
    const inline = [];
    const efforts = [];
    const leveled = [];
    const server = createHttpServer((request, response) => {
      const chunks = [];
      request.on("data", (chunk) => {
        chunks.push(chunk);
      });
      request.on("end", () => {
        const body = Buffer.concat(chunks).toString("utf8");
        if (request.url === "/v1/models") {
          response.setHeader("content-type", "application/json");
          response.end(
            JSON.stringify({
              data: [
                {
                  id: "claude-2/claude-sonnet-5-5",
                  context_window: 200000,
                  owned_by: "claude-2",
                  native_endpoints: ["/v1/messages"],
                },
                {
                  id: "opencode-go/deepseek-v4.1-flash",
                  native_endpoints: ["/v1/chat/completions", "/v1/messages"],
                  reasoning_levels: ["low", "max"],
                },
                { id: "group/himawari-main", reasoning_levels: ["high"] },
                { id: "other/model", context_window: 1000 },
              ],
            }),
          );
          return;
        }
        if (request.url.startsWith("/v1/magpie/route?session=")) {
          const asked = leveled.find(({ session }) => request.url.endsWith(session));
          response.setHeader("content-type", "application/json");
          response.end(JSON.stringify({ route: { model: asked.model, effort: "high" } }));
          return;
        }
        const parsed = JSON.parse(body);
        if (request.headers["x-magpie-session"] !== undefined) {
          const { model, thinking, output_config, reasoning_effort } = parsed;
          leveled.push({
            session: request.headers["x-magpie-session"],
            url: request.url,
            model,
            thinking,
            output_config,
            reasoning_effort,
          });
          response.setHeader("content-type", "application/json");
          response.end(
            JSON.stringify(
              request.url === "/v1/messages"
                ? {
                    content: [
                      { type: "thinking", thinking: "12345" },
                      { type: "text", text: "40" },
                    ],
                    usage: { output_tokens: 7 },
                  }
                : {
                    choices: [{ message: { reasoning_content: "123", content: "40" } }],
                    usage: { completion_tokens: 6 },
                  },
            ),
          );
          return;
        }
        if (parsed.tools !== undefined) {
          const beta = request.headers["anthropic-beta"] ?? null;
          inline.push({
            beta,
            model: parsed.model,
            tools: parsed.tools,
            messages: parsed.messages,
          });
          const midSystem = parsed.messages.some(({ role }) => role === "system");
          response.setHeader("content-type", "application/json");
          const misplaced = parsed.messages.some(
            ({ role }, index) => role === "system" && parsed.messages[index - 1]?.role !== "user",
          );
          if (misplaced) {
            response.statusCode = 400;
            response.end(
              JSON.stringify({
                type: "error",
                error: { message: "role 'system' must follow a 'user' message" },
              }),
            );
            return;
          }
          if (midSystem && beta !== "inline-tools-2026-09-15") {
            response.statusCode = 400;
            response.end(
              JSON.stringify({ type: "error", error: { message: "tool_addition requires beta" } }),
            );
            return;
          }
          const ask = JSON.stringify(parsed.messages.findLast(({ role }) => role === "user"));
          response.end(
            JSON.stringify({
              stop_reason: ask.includes("Call probe_lookup") ? "tool_use" : "end_turn",
              content: ask.includes("Call probe_lookup")
                ? [{ type: "tool_use", id: "toolu_1", name: "probe_lookup", input: {} }]
                : [{ type: "text", text: "OK" }],
              usage: { input_tokens: 9, cache_read_input_tokens: midSystem ? 5300 : 0 },
            }),
          );
          return;
        }
        if (parsed.output_config !== undefined) {
          const cached = JSON.stringify([parsed.output_config, parsed.system]);
          const again = efforts.some((earlier) => earlier.cached === cached);
          efforts.push({ cached, parsed, beta: request.headers["anthropic-beta"] ?? null });
          response.setHeader("content-type", "application/json");
          response.end(
            JSON.stringify({
              usage: { input_tokens: 9, cache_read_input_tokens: again ? 5300 : 0 },
            }),
          );
          return;
        }
        if (parsed.system === undefined) {
          shapes.push(parsed);
          const refused = parsed.reasoning_effort !== undefined;
          response.statusCode = refused ? 400 : 200;
          response.setHeader("content-type", "application/json");
          response.end(
            JSON.stringify(
              refused
                ? {
                    type: "error",
                    error: {
                      type: "invalid_request_error",
                      message: "reasoning_effort: Extra inputs are not permitted",
                    },
                  }
                : { usage: { input_tokens: 9, output_tokens: 2 } },
            ),
          );
          return;
        }
        seen.push({
          url: request.url,
          key: request.headers["x-api-key"],
          marks: request.headers["x-magpie-cache-marks"] ?? null,
          model: parsed.model,
          system: parsed.system,
          maxTokens: parsed.max_tokens,
        });
        const again =
          seen.filter(({ system }) => system[0].text === parsed.system[0].text).length > 1;
        response.setHeader("content-type", "application/json");
        response.setHeader("x-magpie-provider", "claude-2");
        response.end(
          JSON.stringify({
            usage: {
              input_tokens: 9,
              cache_read_input_tokens: again ? 5300 : 0,
              cache_creation_input_tokens: again ? 0 : 5300,
              cache_creation: {
                ephemeral_5m_input_tokens: 0,
                ephemeral_1h_input_tokens: again ? 0 : 5300,
              },
            },
          }),
        );
      });
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address();
    const config = path.join(directory, "config.json");
    writeFileSync(
      config,
      JSON.stringify({
        modelDescriptors: [
          {
            ref: "deepseek-primary",
            role: "primary",
            provider: "magpie",
            model: "group/himawari-main",
            baseUrl: `http://127.0.0.1:${port}/v1`,
            secretRef: "magpie-key",
          },
        ],
        secretReferences: [{ ref: "magpie-key", version: "v1", purpose: "model-provider" }],
      }),
    );
    const state = path.join(directory, "state");
    mkdirSync(path.join(state, "state/secrets"), { recursive: true });
    writeFileSync(path.join(state, "state/secrets/magpie-key.v1"), `${key}\n`);
    const database = path.join(directory, "product.sqlite");
    const db = new DatabaseSync(database);
    db.exec(
      "CREATE TABLE owner_preferences (model_ref TEXT, thinking_level TEXT, updated_at TEXT)",
    );
    db.prepare("INSERT INTO owner_preferences VALUES (?, ?, ?)").run(
      "magpie:claude-2/claude-sonnet-5-5",
      "medium",
      "2026-12-13T13:40:10.138Z",
    );
    db.close();
    const runuser = path.join(directory, "runuser");
    writeFileSync(runuser, `#!/bin/bash\nshift 3\nexec "$@"\n`);
    chmodSync(runuser, 0o755);
    const result = await runAsync("cache-probe", directory, {
      HIMAWARI_OPS_RUNUSER: runuser,
      HIMAWARI_OPS_CONFIG: config,
      HIMAWARI_OPS_STATE_ROOT: state,
      HIMAWARI_OPS_DATABASE: database,
    });
    server.close();
    expect(result.stderr).toBe("");
    expect(result.status).toBe(0);
    expect(seen.map(({ url, marks }) => `${url} ${marks}`)).toEqual([
      "/v1/messages null",
      "/v1/messages null",
      "/v1/messages client",
      "/v1/messages client",
    ]);
    for (const request of seen) {
      expect(request.model).toBe("claude-2/claude-sonnet-5-5");
      expect(request.maxTokens).toBe(1);
      expect(request.key).toBe(key);
      expect(request.system[0].cache_control).toEqual({ type: "ephemeral", ttl: "1h" });
    }
    expect(seen[0].system[0].text).toBe(seen[1].system[0].text);
    expect(seen[0].system[0].text).not.toBe(seen[2].system[0].text);
    expect(result.stdout).toContain("OPS_CACHE_PROBE model claude-2/claude-sonnet-5-5");
    expect(result.stdout).toContain('"owned_by":"claude-2"');
    expect(result.stdout).toMatch(/OPS_CACHE_PROBE plain_second .*"cache_read_input_tokens":5300/u);
    expect(result.stdout).toMatch(
      /OPS_CACHE_PROBE client_marks_first .*"ephemeral_1h_input_tokens":5300/u,
    );
    expect(
      shapes.map(({ thinking, reasoning_effort, temperature }) => ({
        thinking,
        reasoning_effort,
        temperature,
      })),
    ).toEqual([
      {},
      { thinking: { type: "disabled" } },
      { reasoning_effort: "none" },
      { thinking: { type: "disabled" }, reasoning_effort: "none" },
      { thinking: { type: "between_tools" } },
      { temperature: 0.2 },
    ]);
    for (const shape of shapes) {
      expect(shape.model).toBe("claude-2/claude-sonnet-5-5");
      expect(shape.max_tokens).toBe(16);
    }
    expect(result.stdout).toContain(
      'OPS_CACHE_PROBE catalog_endpoints ["claude-2/claude-sonnet-5-5",["/v1/messages"],null,null]',
    );
    expect(result.stdout).toContain("OPS_CACHE_PROBE inline_model claude-2/claude-sonnet-5-5");
    expect(
      inline
        .filter(({ model }) => model !== "claude-2/claude-sonnet-5-5")
        .map(({ model, beta, messages }) => [model, beta, messages.map(({ role }) => role)]),
    ).toEqual([["opencode-go/deepseek-v4.1-flash", "inline-tools-2026-09-15", ["user", "system"]]]);
    expect(result.stdout).toMatch(
      /OPS_CACHE_PROBE append \["opencode-go\/deepseek-v4\.1-flash",\{"status":200,.*"called":\["probe_lookup"\]/u,
    );
    expect(
      inline
        .filter(({ model }) => model === "claude-2/claude-sonnet-5-5")
        .map(({ beta, messages }) => [beta, messages.length]),
    ).toEqual([
      ["inline-tools-2026-09-15", 1],
      ["inline-tools-2026-09-15", 4],
      ["inline-tools-2026-09-15", 6],
      [null, 1],
      [null, 4],
    ]);
    for (const request of inline)
      expect(
        request.tools.map(({ name, defer_loading }) => [name, defer_loading ?? false]),
      ).toEqual([
        ["probe_echo", false],
        ["__pi_deferred_placeholder__", true],
      ]);
    expect(inline[1].messages.map(({ role }) => role)).toEqual([
      "user",
      "assistant",
      "user",
      "system",
    ]);
    expect(inline[1].messages[3]).toEqual({
      role: "system",
      content: [
        {
          type: "tool_addition",
          tool: {
            type: "tool_definition",
            definition: expect.objectContaining({ name: "probe_lookup" }),
          },
        },
      ],
    });
    expect(inline[2].messages.slice(0, 4)).toEqual(inline[1].messages);
    expect(result.stdout).toMatch(
      /OPS_CACHE_PROBE inline_beta_added \{"status":200.*"cache_read_input_tokens":5300.*"called":\["probe_lookup"\]/u,
    );
    expect(result.stdout).toMatch(/OPS_CACHE_PROBE inline_no_beta_added \{"status":400/u);
    expect(
      efforts.map(({ parsed }) => [
        parsed.output_config.effort,
        parsed.messages.map(({ role, output_config }) => output_config?.effort ?? role),
      ]),
    ).toEqual([
      ["low", ["user", "low"]],
      ["low", ["user", "medium"]],
      ["low", ["user", "low", "assistant", "user", "medium"]],
      ["low", ["user"]],
      ["medium", ["user"]],
    ]);
    for (const { parsed, beta } of efforts) {
      expect(beta).toBe(
        "mid-conversation-output-config-2026-07-01,thinking-binding-controls-2026-08-01",
      );
      expect(parsed.model).toBe("claude-2/claude-sonnet-5-5");
      expect(parsed.max_tokens).toBe(64);
    }
    const [low, raised] = efforts.map(({ parsed }) => parsed);
    expect({ ...raised, messages: raised.messages.slice(0, -1) }).toEqual({
      ...low,
      messages: low.messages.slice(0, -1),
    });
    expect(result.stdout).toMatch(
      /OPS_CACHE_PROBE effort_message_raised \{"status":200.*"cache_read_input_tokens":5300/u,
    );
    expect(result.stdout).toMatch(
      /OPS_CACHE_PROBE effort_request_raised \{"status":200.*"cache_read_input_tokens":0/u,
    );
    expect(result.stdout).toMatch(/OPS_CACHE_PROBE shape_no_thinking \{"status":200/u);
    const askedOf = (wanted) =>
      leveled
        .filter(({ model }) => model === wanted)
        .map(({ url, thinking, output_config, reasoning_effort }) => [
          url,
          thinking?.budget_tokens ?? thinking?.type ?? null,
          output_config?.effort ?? reasoning_effort ?? null,
        ]);
    expect(askedOf("opencode-go/deepseek-v4.1-flash")).toEqual([
      ["/v1/messages", "disabled", null],
      ["/v1/messages", 2048, null],
      ["/v1/messages", 16384, null],
      ["/v1/messages", "adaptive", "low"],
      ["/v1/messages", "adaptive", "max"],
      ["/v1/chat/completions", null, "none"],
      ["/v1/chat/completions", null, "low"],
      ["/v1/chat/completions", null, "max"],
    ]);
    expect(askedOf("group/himawari-main")).toEqual([
      ["/v1/chat/completions", null, "none"],
      ["/v1/chat/completions", null, "high"],
    ]);
    expect(leveled).toHaveLength(10);
    expect(result.stdout).toMatch(
      /OPS_CACHE_PROBE level \["opencode-go\/deepseek-v4\.1-flash","messages","max",\{"status":200,"ms":\d+,"output":7,"thoughtCharacters":5,"sentEffort":"high","sentModel":"opencode-go\/deepseek-v4\.1-flash"\}\]/u,
    );
    expect(result.stdout).toMatch(
      /OPS_CACHE_PROBE level \["group\/himawari-main","chat\/completions","high",\{"status":200,"ms":\d+,"output":6,"thoughtCharacters":3,/u,
    );
    expect(result.stdout).toMatch(
      /OPS_CACHE_PROBE shape_reasoning_effort_none \{"status":400.*Extra inputs are not permitted/u,
    );
    expect(result.stdout).not.toContain(key);
  });

  const PLAN_KEY = "plan-key-that-must-not-print";
  const SECOND_KEY = "second-key-that-must-not-print";
  const GATEWAY_KEY = "gateway-key-that-must-not-print";

  async function judgeHost(directory, { judgments, silent = [], plans = [] }) {
    const asked = [];
    const server = createHttpServer(async (request, response) => {
      if (request.url === "/v1/magpie/quotas") {
        response.setHeader("content-type", "application/json");
        response.end(JSON.stringify({ data: plans }));
        return;
      }
      const { model, questions } = JSON.parse(await text(request));
      asked.push({ url: request.url, key: request.headers.authorization, model });
      response.statusCode = silent.includes(model) ? 404 : 200;
      response.setHeader("content-type", "application/json");
      response.end(
        JSON.stringify(
          silent.includes(model)
            ? { error: { message: "model_not_found" } }
            : {
                answers: Object.fromEntries(
                  Object.keys(questions).map((id) => [
                    id,
                    {
                      type: "choice",
                      choice: "yes",
                      confidence: 0.9,
                      probabilities: { yes: 0.95, no: 0.05 },
                    },
                  ]),
                ),
              },
        ),
      );
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const config = path.join(directory, "config.json");
    writeFileSync(
      config,
      JSON.stringify({
        modelDescriptors: [
          {
            ref: "main",
            role: "primary",
            provider: "magpie",
            baseUrl: `http://127.0.0.1:${server.address().port}/v1`,
            secretRef: "magpie-key",
          },
        ],
        secretReferences: [{ ref: "magpie-key", version: "v1", purpose: "model-provider" }],
        runPolicy: { judgments },
      }),
    );
    const state = path.join(directory, "state");
    mkdirSync(path.join(state, "state/secrets"), { recursive: true });
    writeFileSync(path.join(state, "state/secrets/magpie-key.v1"), `${GATEWAY_KEY}\n`);
    const runuser = path.join(directory, "runuser");
    writeFileSync(runuser, `#!/bin/bash\nshift 3\nexec "$@"\n`);
    chmodSync(runuser, 0o755);
    return {
      asked,
      close: () => server.close(),
      environment: {
        HIMAWARI_OPS_RUNUSER: runuser,
        HIMAWARI_OPS_CONFIG: config,
        HIMAWARI_OPS_STATE_ROOT: state,
        HIMAWARI_OPS_JUDGE_IDLE_MS: "1",
      },
    };
  }

  function magpieOnTheHost(directory, held) {
    const providers = path.join(directory, "providers.json");
    const calls = path.join(directory, "magpie-calls");
    writeFileSync(providers, JSON.stringify(held));
    const magpie = path.join(directory, "magpie");
    writeFileSync(
      magpie,
      `#!${process.execPath}
const { appendFileSync, readFileSync, writeFileSync } = require("node:fs");
const [, verb, ...rest] = process.argv.slice(2);
const file = ${JSON.stringify(providers)};
const held = JSON.parse(readFileSync(file, "utf8"));
appendFileSync(${JSON.stringify(calls)}, process.argv.slice(2).join(" ") + "\\n");
const keep = () => writeFileSync(file, JSON.stringify(held));
const settle = (name, settings, keys) => {
  if (keys.length === 0 && !settings.some((setting) => setting.startsWith("decide=http://localhost"))) {
    console.error("magpie: " + name + " needs an API key");
    process.exit(1);
  }
  held[name] = { settings, keys };
  keep();
};
if (verb === "add") settle(rest[0], rest.slice(1), []);
else if (verb === "set") settle(rest[0], rest.slice(1), held[rest[0]].keys);
else if (verb === "keys" && rest[1] === "add") {
  const { keys } = held[rest[0]];
  keys.push(...readFileSync(0, "utf8").split("\\n").filter((key) => key && !keys.includes(key)));
  keep();
} else if (verb === "rm") {
  delete held[rest[0]];
  keep();
} else if (verb === "keys") process.stdout.write((held[rest[0]]?.keys ?? []).map((key) => key + "\\n").join(""));
else if (!held[verb]) process.exit(1);
`,
    );
    chmodSync(magpie, 0o755);
    const systemctl = path.join(directory, "systemctl-with-magpie");
    writeFileSync(
      systemctl,
      `#!/bin/bash\ncase "$*" in\n  *ExecStart*) echo "ExecStart={ path=${magpie} ; argv[]=${magpie} serve ; }" ;;\n  *User*) echo "User=$(id -un)" ;;\n  *) echo "Environment=HOME=${directory}" ;;\nesac\n`,
    );
    chmodSync(systemctl, 0o755);
    return {
      environment: {
        HIMAWARI_OPS_SYSTEMCTL: systemctl,
        HIMAWARI_OPS_MIRROR: mirrorOfMain(directory),
      },
      held: () => JSON.parse(readFileSync(providers, "utf8")),
      calls: () => readFileSync(calls, "utf8"),
    };
  }

  const JUDGED_BY = (...models) =>
    Object.fromEntries(
      models.map((model, index) => [`kind${index}`, { modelRef: `magpie:${model}` }]),
    );

  it("[I-261224-r0w5] asks each model production uses to judge once, and passes when all answer", async () => {
    const directory = temporary();
    const host = await judgeHost(directory, { judgments: JUDGED_BY("jev/a", "jev/a", "jev/b") });
    const { status, stdout, stderr } = await runAsync("judge-check", directory, host.environment);
    host.close();
    expect(stderr).toBe("");
    expect(status).toBe(0);
    expect(host.asked).toEqual(
      ["jev/a", "jev/b"].map((model) => ({
        url: "/v1/systemone",
        key: `Bearer ${GATEWAY_KEY}`,
        model,
      })),
    );
    expect(stdout.match(/^OPS_JUDGE \["magpie:jev\/[ab]",.*"answered":true/gmu)).toHaveLength(2);
    expect(stdout).not.toContain(GATEWAY_KEY);
  });

  it("[I-261224-r0w5] REVERSE: fails when a judging model is gone from the gateway", async () => {
    const directory = temporary();
    const host = await judgeHost(directory, {
      judgments: JUDGED_BY("claude-2/gone", "jev/b"),
      silent: ["claude-2/gone"],
    });
    const { status, stdout, stderr } = await runAsync("judge-check", directory, host.environment);
    host.close();
    expect(status).toBe(69);
    expect(stderr).toContain("OPS_REFUSED JUDGE_SILENT");
    expect(stdout.match(/"magpie:claude-2\/gone",.*"status":404.*"answered":false/gu)).toHaveLength(
      3,
    );
    expect(stdout).toMatch(/"magpie:jev\/b",.*"answered":true/u);
  });

  it("[I-261229-2yxe] says how much of each plan is used, without the account behind it", async () => {
    const directory = temporary();
    const windows = [{ name: "Month", used: 62, resetsAt: "2027-01-24T08:08:14Z" }];
    const host = await judgeHost(directory, {
      judgments: JUDGED_BY("jev/b"),
      plans: [{ provider: "opencode-go", user: "someone@example.com", readAt: "now", windows }],
    });
    const { status, stdout } = await runAsync("judge-check", directory, host.environment);
    host.close();
    expect(status).toBe(0);
    expect(JSON.parse(stdout.match(/^OPS_PLAN_USAGE (.*)$/mu)[1])).toEqual({
      status: 200,
      plans: [{ provider: "opencode-go", readAt: "now", failed: false, windows }],
    });
    expect(stdout).not.toContain("someone@example.com");
  });

  it("[I-261229-z7fb] also times questions the size of a real pick, fresh and after a rest, and says how many were answered", async () => {
    const timed = async () => {
      const directory = temporary();
      const recallPick = { modelRef: "magpie:jev/a", timeoutMs: 1_000 };
      const host = await judgeHost(directory, { judgments: { recallPick } });
      const ran = await runAsync("judge-check", directory, host.environment);
      host.close();
      const lines = ran.stdout.match(/^OPS_JUDGE_PICK .*$/gmu) ?? [];
      return { ...ran, rounds: lines.map((line) => JSON.parse(line.slice(15))) };
    };
    const answered = await timed();
    expect(answered.status).toBe(0);
    expect(answered.rounds.map(({ rested_ms }) => rested_ms)).toEqual([0, 0, 0, 1]);
    for (const { limit_ms, bytes, each, ms } of answered.rounds) {
      expect(limit_ms).toBe(1_000);
      expect(bytes).toBeGreaterThan(30_000);
      expect(each.map(([status, , passages]) => [status, passages])).toEqual(
        Array.from({ length: 5 }, () => [200, 20]),
      );
      expect(ms).toBe(Math.max(...each.map(([, took]) => took)));
    }
    expect(answered.stdout).not.toContain(GATEWAY_KEY);
  });

  it("[I-261224-r0w5] gives Magpie, which adds no vendor without a key, the judge with the plan's own key, once, and never shows the key", async () => {
    const directory = temporary();
    const host = await judgeHost(directory, { judgments: {} });
    const magpie = magpieOnTheHost(directory, { "opencode-go": { keys: [PLAN_KEY] } });
    const environment = { ...host.environment, ...magpie.environment };
    const first = await runAsync("judge-install", directory, environment);
    const again = await runAsync("judge-install", directory, environment);
    host.close();
    expect(first.stderr).toBe("");
    expect([first.status, again.status]).toEqual([0, 0]);
    const { judgments } = JSON.parse(
      readFileSync(
        path.join(operations, "../delivery-mode/instances/andy-production.json"),
        "utf8",
      ),
    ).configTargets;
    const models = [
      ...new Set(Object.values(judgments).map(({ modelRef }) => modelRef.split("/").at(-1))),
    ];
    expect(magpie.held().jev).toEqual({
      settings: [
        "decide=https://opencode.ai/inference/go/systemone/v1",
        `models=${models.join(",")}`,
      ],
      keys: [PLAN_KEY],
    });
    expect(first.stdout).toContain(`OPS_JUDGE_PROVIDER state=added models=${models.join(",")}`);
    expect(again.stdout).toContain("OPS_JUDGE_PROVIDER state=already_there");
    expect(again.stdout).toContain("OPS_JUDGE_PROVIDER keys=1");
    for (const shown of [first.stdout, again.stdout, first.stderr, again.stderr, magpie.calls()])
      expect(shown).not.toContain(PLAN_KEY);
  });

  async function judgeKeys(asks, { silent = [] } = {}) {
    const directory = temporary();
    const host = await judgeHost(directory, { judgments: {}, silent });
    const settings = ["decide=https://opencode.ai/inference/go/systemone/v1", "models=jev-1.16"];
    const magpie = magpieOnTheHost(directory, {
      "opencode-go": { keys: [PLAN_KEY, SECOND_KEY] },
      jev: { settings, keys: [PLAN_KEY] },
    });
    mkdirSync(path.join(directory, ".config/magpie"), { recursive: true });
    writeFileSync(
      path.join(directory, ".config/magpie/providers.json"),
      JSON.stringify({
        providers: [
          { id: "opencode-go", key: PLAN_KEY },
          { id: "jev", key: PLAN_KEY, routing: "drain" },
          { id: "other", key: "unrelated" },
        ],
        groups: [{ id: "himawari-main", routing: "order", affinity: "session" }],
      }),
    );
    const seen = [];
    for (const asked of asks) {
      const ran = await runAsync(
        "judge-keys",
        directory,
        { ...host.environment, ...magpie.environment },
        `${asked}\n`,
      );
      seen.push({ ...ran, jev: magpie.held().jev });
      for (const shown of [ran.stdout, ran.stderr, magpie.calls()])
        for (const key of [PLAN_KEY, SECOND_KEY]) expect(shown).not.toContain(key);
    }
    host.close();
    return seen;
  }

  it("[JUDGE-KEYS] only counts the keys and says how requests are spread when asked nothing", async () => {
    const [looked] = await judgeKeys([""]);
    expect(looked.stderr).toBe("");
    expect(looked.status).toBe(0);
    expect(looked.stdout).toContain("OPS_JUDGE_KEYS now opencode-go=2 jev=1 missing=1");
    expect(JSON.parse(looked.stdout.match(/^OPS_JUDGE_KEYS spread (.*)$/mu)[1])).toEqual({
      providers: [
        { id: "opencode-go", routing: "default", stays: "default" },
        { id: "jev", routing: "drain", stays: "default" },
      ],
      groups: [{ id: "himawari-main", routing: "order", stays: "session" }],
    });
    expect(looked.jev.keys).toEqual([PLAN_KEY]);
  });

  it("[JUDGE-KEYS] gives the judge the keys it lacks, once, and takes back only those", async () => {
    const [shared, again, back, nothing] = await judgeKeys(["share", "share", "back", "back"]);
    expect([shared.stderr, again.stderr, back.stderr]).toEqual(["", "", ""]);
    expect(shared.stdout).toContain("OPS_JUDGE_KEYS shared opencode-go=2 jev=2 missing=0");
    expect(shared.stdout).toMatch(/^OPS_JUDGE .*"answered":true/mu);
    expect(shared.jev.keys).toEqual([PLAN_KEY, SECOND_KEY]);
    expect(again.jev.keys).toEqual([PLAN_KEY, SECOND_KEY]);
    expect(back.stdout).toContain("OPS_JUDGE_KEYS back opencode-go=2 jev=1 missing=1");
    expect(back.jev.keys).toEqual([PLAN_KEY]);
    expect(back.jev.settings).toContain("routing=drain");
    expect(nothing.stderr).toContain("OPS_REFUSED JUDGE_KEYS_NOTHING_TO_UNDO");
    expect(nothing.jev.keys).toEqual([PLAN_KEY]);
  });

  it("[JUDGE-KEYS] REVERSE: takes the keys back when a judge stops answering", async () => {
    const [shared] = await judgeKeys(["share"], { silent: ["jev/jev-1.16"] });
    expect(shared.status).toBe(69);
    expect(shared.stderr).toContain("OPS_REFUSED JUDGE_SILENT");
    expect(shared.jev.keys).toEqual([PLAN_KEY]);
  });

  async function connectionTrial({ keys = [PLAN_KEY], answers = true, knows = true }) {
    const directory = temporary();
    const host = await judgeHost(directory, { judgments: JUDGED_BY("jev/jev-1.16") });
    const magpie = magpieOnTheHost(directory, { "opencode-go": { keys } });
    const install = path.join(directory, "install");
    const release = path.join(install, "releases/2026-12-30-abcdef0");
    const dist = path.join(
      installedLibrary(release),
      "node_modules/@himawari-agent/agent-service/dist",
    );
    mkdirSync(dist, { recursive: true });
    const heard = path.join(directory, "heard");
    if (knows) writeFileSync(path.join(dist, "try-connections.js"), "");
    writeFileSync(
      path.join(dist, "main.js"),
      `const { appendFileSync, existsSync, readFileSync } = require("node:fs");
const [command, , config, , secrets] = process.argv.slice(2);
const key = secrets + "/connection-trial.v1";
appendFileSync(${JSON.stringify(heard)}, JSON.stringify({ command, config: JSON.parse(readFileSync(config, "utf8")), key: existsSync(key) ? readFileSync(key, "utf8") : null }) + "\\n");
console.log(JSON.stringify({ step: "chat", ok: ${answers} }));
console.log("anything else " + ${JSON.stringify(PLAN_KEY)});
process.exit(${answers} ? 0 : 1);
`,
    );
    const unit = path.join(directory, "himawari.service");
    writeFileSync(unit, `[Service]\nEnvironment=PATH=/usr/bin\nExecStart=${release}/bin/x\n`);
    const ran = await runAsync("connection-trial", directory, {
      ...host.environment,
      ...magpie.environment,
      HIMAWARI_OPS_INSTALL_ROOT: install,
      HIMAWARI_OPS_UNIT_PATH: unit,
      HIMAWARI_OPS_SERVICE_ACCOUNT: os.userInfo().username,
    });
    host.close();
    const secrets = path.join(host.environment.HIMAWARI_OPS_STATE_ROOT, "state/secrets");
    return {
      ...ran,
      heard: existsSync(heard)
        ? readFileSync(heard, "utf8")
            .trim()
            .split("\n")
            .map((line) => JSON.parse(line))
        : [],
      left: readdirSync(secrets).filter((name) => name.startsWith("connection-trial")),
    };
  }

  it("[I-261230-t3x4] looks deep enough to find what it wants where a release is really installed", () => {
    const library = installedLibrary("/").split("/").filter(Boolean).length;
    const searches = [
      ...readFileSync(script, "utf8").matchAll(
        /find "\$serving" -maxdepth (\d+) [^\n]*?-path '\*\/(node_modules\/[^']+)'/gu,
      ),
    ];
    expect(searches.length).toBeGreaterThan(0);
    for (const [, depth, wanted] of searches)
      expect([wanted, Number(depth) >= library + wanted.split("/").length]).toEqual([wanted, true]);
  });

  it("[ADR-0431] tries production without Magpie, then as it is, and leaves neither the key nor a changed service behind", async () => {
    const { status, stdout, stderr, heard, left } = await connectionTrial({});
    expect(stderr).toBe("");
    expect(status).toBe(0);
    expect(heard.map(({ command, key }) => [command, key])).toEqual([
      ["try-connections", PLAN_KEY],
      ["try-connections", null],
    ]);
    const [direct, usual] = heard.map(({ config }) => config);
    expect(direct.modelDescriptors[0]).toMatchObject({
      provider: "go",
      gateway: "opencode-go",
      baseUrl: "https://opencode.ai/inference/go",
      secretRef: "connection-trial",
    });
    expect(direct.runPolicy.judgments.kind0.modelRef).toBe("go:jev-1.16");
    expect(usual.runPolicy.judgments.kind0.modelRef).toBe("magpie:jev/jev-1.16");
    expect(left).toEqual([]);
    expect(stdout.match(/^OPS_CONNECTION_TRIAL (direct|usual) /gmu)).toHaveLength(2);
    expect(stdout).not.toContain(PLAN_KEY);
  });

  it("[ADR-0431] what it writes is a configuration the service accepts, with nothing left that goes through Magpie", () => {
    const directory = temporary();
    const delivery = path.join(operations, "../delivery-mode");
    const seeded = spawnSync("python3", [
      "-I",
      path.join(delivery, "rehearsal/make-seed.py"),
      path.join(delivery, "packet-template/maintenance/production-shape-config-template.json"),
      path.join(delivery, "instances/andy-production.json"),
      path.join(directory, "seed"),
      path.join(delivery, "make-packet.py"),
    ]);
    expect(seeded.status).toBe(0);
    const usual = JSON.parse(
      readFileSync(path.join(directory, "seed/etc/himawari/config.json"), "utf8"),
    );
    expect(JSON.stringify(usual)).toContain("magpie:jev/");
    const direct = directConfiguration(usual, "connection-trial");
    expect(() => parseProductConfiguration(direct, "2026-12-30T00:00:00.000Z")).not.toThrow();
    expect(JSON.stringify([direct.modelDescriptors, direct.runPolicy])).not.toContain("magpie");
  });

  it("[ADR-0431] REVERSE: refuses when nothing answers without Magpie, when there is no key, and when the release cannot try", async () => {
    const silent = await connectionTrial({ answers: false });
    expect([silent.status, silent.heard.length, silent.left]).toEqual([69, 1, []]);
    expect(silent.stderr).toContain("OPS_REFUSED CONNECTION_TRIAL_FAILED");
    const keyless = await connectionTrial({ keys: [] });
    expect([keyless.heard, keyless.left]).toEqual([[], []]);
    expect(keyless.stderr).toContain("OPS_REFUSED CONNECTION_TRIAL_KEY_MISSING");
    const early = await connectionTrial({ knows: false });
    expect(early.stderr).toContain("OPS_REFUSED RELEASE_LACKS_COMMAND");
  });

  it("REVERSE: does not go on when Magpie holds no key for the plan", async () => {
    const directory = temporary();
    const host = await judgeHost(directory, { judgments: {} });
    const magpie = magpieOnTheHost(directory, {});
    const { status, stderr } = await runAsync("judge-install", directory, {
      ...host.environment,
      ...magpie.environment,
    });
    host.close();
    expect(status).toBe(70);
    expect(stderr).toContain("OPS_REFUSED JUDGE_PLAN_KEY_MISSING");
    expect(host.asked).toEqual([]);
  });

  describe("[MAGPIE-UPDATE] magpie-update", () => {
    const stops = [];
    afterEach(() => {
      for (const stop of stops.splice(0)) stop();
    });

    const programText = (version, silent, published = "") => `#!${process.execPath}
const http = require("node:http");
const { readFileSync, writeFileSync } = require("node:fs");
const VERSION = ${JSON.stringify(version)};
const published = ${JSON.stringify(published)};
const [, , verb, what] = process.argv;
if (verb === "version") {
  console.log("magpie " + VERSION);
  process.exit(0);
}
if (verb === "update") {
  const next = published && /VERSION = "([^"]+)"/u.exec(readFileSync(published, "utf8"));
  if (published && !next) process.exit(1);
  if (what === "check") console.log(next ? "magpie " + next[1] + " is out (you have " + VERSION + ")" : "magpie " + VERSION + " is the latest");
  if (what === "--addr") writeFileSync(process.argv[1], readFileSync(published));
  process.exit(0);
}
const [host, port] = process.env.MAGPIE_ADDR.split(":");
http.createServer((request, response) => {
  request.resume();
  request.on("end", () => {
    response.setHeader("content-type", "application/json");
    if (request.url === "/v1/models")
      return response.end(JSON.stringify({ data: [{ id: "group/main" }, { id: "plan/chosen" }] }));
    if (${JSON.stringify(silent)} === request.url) response.statusCode = 500;
    response.end(JSON.stringify(request.url === "/v1/systemone"
      ? { answers: { probe: { choice: "yes" } } }
      : { content: [{ type: "text", text: "2" }] }));
  });
}).listen(Number(port), host);
`;

    async function magpieHost({
      silent,
      silentBefore,
      status = "completed",
      damaged = false,
      linked = false,
    } = {}) {
      const directory = temporary();
      const at = (...parts) => path.join(directory, ...parts);
      const probe = createServer();
      await new Promise((resolve) => probe.listen(0, "127.0.0.1", resolve));
      const { port } = probe.address();
      await new Promise((resolve) => probe.close(resolve));
      const executable = (name, contents) => {
        writeFileSync(at(name), contents);
        chmodSync(at(name), 0o755);
      };
      mkdirSync(at("home/.config/magpie"), { recursive: true });
      writeFileSync(at("home/.config/magpie/providers.json"), PLAN_KEY);
      mkdirSync(at("state/state/secrets"), { recursive: true });
      writeFileSync(at("state/state/secrets/magpie-key.v1"), `${GATEWAY_KEY}\n`);
      const program = linked ? "opt-magpie" : "magpie";
      executable(program, programText("0.1.1", silentBefore, at("published")));
      if (linked) symlinkSync(at(program), at("magpie"));
      writeFileSync(
        at("published"),
        damaged ? "the signature does not match" : programText("0.1.2", silent),
      );
      executable("runuser", '#!/bin/bash\nshift 3\nexec "$@"\n');
      const stop = `[[ -f ${at("pid")} ]] && kill -9 "$(cat ${at("pid")})" 2> /dev/null`;
      executable(
        "systemctl-magpie",
        `#!/bin/bash
case "$*" in
  *ExecStart*) echo "ExecStart={ path=${at("magpie")} ; argv[]=${at("magpie")} serve ; }" ;;
  *User*) echo "User=$(id -un)" ;;
  *MainPID*) echo "MainPID=$(cat ${at("pid")})" ;;
  list-units*) echo "magpie.service loaded active running Magpie" ;;
  restart*)
    echo "$*" >> ${at("restarts")}
    ${stop}
    MAGPIE_ADDR=127.0.0.1:${port} ${at("magpie")} serve > /dev/null 2>&1 9>&- &
    echo $! > ${at("pid")} ;;
esac
`,
      );
      expect(spawnSync(at("systemctl-magpie"), ["restart", "first"]).status).toBe(0);
      stops.push(() => spawnSync("bash", ["-c", stop]));
      writeFileSync(
        at("config.json"),
        JSON.stringify({
          modelDescriptors: [
            {
              role: "primary",
              provider: "magpie",
              model: "group/main",
              baseUrl: `http://127.0.0.1:${port}/v1`,
              secretRef: "magpie-key",
            },
          ],
          secretReferences: [{ ref: "magpie-key", version: "v1" }],
          runPolicy: { judgments: JUDGED_BY("judge/a", "judge/a") },
        }),
      );
      const database = new DatabaseSync(at("product.sqlite"));
      database.exec(
        "CREATE TABLE owner_preferences (model_ref TEXT); CREATE TABLE runs (status TEXT); INSERT INTO owner_preferences VALUES ('magpie:plan/chosen')",
      );
      database.prepare("INSERT INTO runs VALUES (?)").run(status);
      database.close();
      const mirror = at("magpie-mirror");
      for (const part of [
        "scripts/magpie/host",
        "scripts/operations/heartbeat/himawari-outage-push.py",
        "scripts/delivery-mode/instances/andy-production.json",
      ])
        cpSync(path.join(operations, "../..", part), path.join(mirror, part), { recursive: true });
      for (const args of [
        ["init", "--quiet", "--initial-branch=main"],
        ["add", "."],
        ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "--quiet", "-m", "main"],
      ])
        expect(spawnSync("git", ["-C", mirror, ...args]).status).toBe(0);
      const environment = {
        HIMAWARI_OPS_NODE: process.execPath,
        HIMAWARI_OPS_SYSTEMCTL: at("systemctl-magpie"),
        HIMAWARI_OPS_RUNUSER: at("runuser"),
        HIMAWARI_OPS_CHOWN: "true",
        HIMAWARI_OPS_MAGPIE_ALERT: at("alert.json"),
        HIMAWARI_OPS_MAGPIE_HOME: at("home"),
        HIMAWARI_OPS_MAGPIE_KEEP: at("keep"),
        HIMAWARI_OPS_DATABASE: at("product.sqlite"),
        HIMAWARI_OPS_CONFIG: at("config.json"),
        HIMAWARI_OPS_STATE_ROOT: at("state"),
        HIMAWARI_OPS_MIRROR: mirror,
        HIMAWARI_OPS_START_WAIT: "10",
      };
      return {
        ask: (input) => run("magpie-update", directory, environment, `${input}\n`).child,
        daily: () =>
          spawnSync(
            process.execPath,
            ["--no-warnings", path.join(operations, "../magpie/host/magpie-update.mjs"), "auto"],
            { encoding: "utf8", env: { PATH: process.env.PATH, ...environment } },
          ),
        alert: () =>
          existsSync(at("alert.json")) ? JSON.parse(readFileSync(at("alert.json"), "utf8")) : null,
        publish: (version) => writeFileSync(at("published"), programText(version)),
        installed: () => spawnSync(at("magpie"), ["version"], { encoding: "utf8" }).stdout.trim(),
        restarts: () => readFileSync(at("restarts"), "utf8").trim().split("\n").length - 1,
      };
    }

    it("only looks when given nothing, takes the newest version, goes back, and stays there", async () => {
      const host = await magpieHost();
      const looked = host.ask("");
      expect(looked.stderr).toBe("");
      expect(looked.stdout).toMatch(
        /OPS_MAGPIE_NOW version=0\.1\.1 .*can_go_back_to=nothing refused=none model=plan\/chosen/u,
      );
      expect(host.restarts()).toBe(0);

      const updated = host.ask("now");
      expect(updated.stderr).toBe("");
      expect(updated.status).toBe(0);
      expect(updated.stdout).toContain("OPS_MAGPIE_CHANGED from=0.1.1 to=0.1.2");
      expect(updated.stdout.match(/model=plan\/chosen status=200 answered=true/gu)).toHaveLength(1);
      expect(updated.stdout.match(/model=judge\/a status=200 answered=true/gu)).toHaveLength(1);
      expect(updated.stdout).toContain("can_go_back_to=0.1.1");
      expect(host.installed()).toBe("magpie 0.1.2");
      expect(host.restarts()).toBe(1);

      const back = host.ask("back");
      expect(back.status).toBe(0);
      expect(host.installed()).toBe("magpie 0.1.1");
      for (const { stdout, stderr } of [looked, updated, back])
        for (const key of [PLAN_KEY, GATEWAY_KEY]) expect(stdout + stderr).not.toContain(key);

      expect(host.daily().stdout).toContain(
        "OPS_MAGPIE_SKIPPED version=0.1.2 refused_for=OWNER_WENT_BACK",
      );
      expect(host.installed()).toBe("magpie 0.1.1");
    });

    it("[I-261230-t3x4] updates the program behind the link that production starts, and goes back", async () => {
      const host = await magpieHost({ linked: true });
      const updated = host.ask("now");
      expect(updated.stderr).toBe("");
      expect(updated.stdout).toContain("OPS_MAGPIE_CHANGED from=0.1.1 to=0.1.2");
      expect(updated.stdout).toMatch(/OPS_MAGPIE_NOW version=0\.1\.2 program=\S+\/opt-magpie /u);
      expect(host.installed()).toBe("magpie 0.1.2");
      expect(host.ask("back").status).toBe(0);
      expect(host.installed()).toBe("magpie 0.1.1");
    });

    it("takes a newer version by itself every day and tells the owner nothing", async () => {
      const host = await magpieHost();
      expect(host.daily().status).toBe(0);
      expect(host.installed()).toBe("magpie 0.1.2");
      expect(host.daily().stdout).toContain("OPS_MAGPIE_UNCHANGED version=0.1.2");
      expect(host.restarts()).toBe(1);
      expect(host.alert()).toBeNull();
    });

    it.each([
      ["/v1/messages", "SILENT"],
      ["/v1/systemone", "SILENT"],
    ])(
      "REVERSE: puts the old program back when nothing answers on %s after the change, tells the owner, and tries only a later version",
      async (silent, code) => {
        const host = await magpieHost({ silent });
        const { status, stdout, stderr } = host.daily();
        expect(status).toBe(70);
        expect(stderr).toContain(`OPS_REFUSED MAGPIE_${code}:`);
        expect(stdout).toContain("OPS_MAGPIE_RESTORED version=0.1.1 answered=true");
        expect(host.installed()).toBe("magpie 0.1.1");
        expect(host.restarts()).toBe(2);
        expect(host.alert()).toMatchObject({ state: "failed", code: "MAGPIE_VERSION_REFUSED" });

        expect(host.daily().stdout).toContain(
          `OPS_MAGPIE_SKIPPED version=0.1.2 refused_for=${code}`,
        );
        expect(host.restarts()).toBe(2);
        host.publish("0.1.3");
        expect(host.daily().status).toBe(0);
        expect(host.installed()).toBe("magpie 0.1.3");
      },
    );

    it("REVERSE: does not blame the new version when the earlier one gets no answer either", async () => {
      const host = await magpieHost({ silent: "/v1/messages", silentBefore: "/v1/messages" });
      const { status, stderr } = host.daily();
      expect(status).toBe(70);
      expect(stderr).toContain("OPS_REFUSED MAGPIE_SILENT_EITHER_WAY:");
      expect(host.installed()).toBe("magpie 0.1.1");
      expect(host.ask("").stdout).toContain("refused=none");
      expect(host.alert()).toBeNull();
    });

    it("REVERSE: tells the owner that it cannot fetch a version only on the third day in a row", async () => {
      const host = await magpieHost({ damaged: true });
      for (const alerted of [false, false, true]) {
        expect(host.daily().stderr).toContain("OPS_REFUSED MAGPIE_FETCH_FAILED:");
        expect(host.alert() !== null).toBe(alerted);
      }
      expect(host.alert()).toMatchObject({ code: "MAGPIE_CHECK_FAILED" });
      expect(host.installed()).toBe("magpie 0.1.1");
      expect(host.restarts()).toBe(0);
    });

    it.each([
      ["an answer is being written", { status: "running" }, "now", 75, "BUSY"],
      ["the input is not one it knows", {}, "9.9.9", 64, "MAGPIE_INPUT_INVALID"],
      ["there is nothing to go back to", {}, "back", 70, "MAGPIE_NOTHING_TO_GO_BACK_TO"],
    ])("REVERSE: changes nothing when %s", async (_, setting, wanted, status, code) => {
      const host = await magpieHost(setting);
      const refused = host.ask(wanted);
      expect(refused.status).toBe(status);
      expect(refused.stderr).toContain(`OPS_REFUSED ${code}:`);
      expect(host.installed()).toBe("magpie 0.1.1");
      expect(host.restarts()).toBe(0);
    });
  });

  it("refuses the connection probe when the server's node is missing", () => {
    const directory = temporary();
    const { child } = run("connection-probe", directory, {
      HIMAWARI_OPS_NODE: path.join(directory, "no-node"),
    });
    expect(child.status).toBe(70);
    expect(child.stderr).toContain("OPS_REFUSED CONNECTION_PROBE_NODE_MISSING");
  });

  it("refuses a ping address that is not a Healthchecks ping and does not echo it", () => {
    const directory = temporary();
    const root = path.join(directory, "root");
    const address = "https://example.com/not-a-ping";
    const { child } = run(
      "heartbeat-install",
      directory,
      { HIMAWARI_OPS_MIRROR: mirrorOfMain(directory), HEARTBEAT_ROOT: root },
      `${address}\n`,
    );
    expect(child.status).toBe(70);
    expect(child.stderr).toContain("HEARTBEAT_URL_INVALID");
    expect(child.stderr).toContain("OPS_REFUSED HEARTBEAT_INSTALL_FAILED");
    expect(`${child.stdout}${child.stderr}`).not.toContain(address);
    expect(existsSync(path.join(root, "etc/himawari-heartbeat/healthcheck-url"))).toBe(false);
  });

  it("reports the per-user computers in the clear without container names", () => {
    const directory = temporary();
    const bin = path.join(directory, "computer-bin");
    mkdirSync(bin, { recursive: true });
    writeFileSync(
      path.join(bin, "docker"),
      `#!/bin/bash\ncase "$1" in\n  info) echo '{"io.containerd.runc.v2":{"path":"runc"},"runsc":{"path":"/usr/local/bin/runsc"}}' ;;\n  ps) echo running; echo exited; echo running ;;\nesac\n`,
    );
    writeFileSync(
      path.join(bin, "runsc"),
      "#!/bin/bash\necho 'runsc version release-20261123.1'\n",
    );
    chmodSync(path.join(bin, "docker"), 0o755);
    chmodSync(path.join(bin, "runsc"), 0o755);
    const config = path.join(directory, "config.json");
    writeFileSync(
      config,
      JSON.stringify({
        runPolicy: {
          coding: { grant: "/var/lib/himawari/workspace" },
          userComputers: { socketPath: "/run/himawari-computers/computers.sock" },
          browser: {
            maxOutputBytes: 8388608,
            maxTextChars: 20000,
            responseReserveMs: 5000,
            stepImageQuality: 50,
          },
        },
      }),
    );
    const computersConfig = path.join(directory, "computers.json");
    const stateDirectory = path.join(directory, "computers-state");
    const mainHome = path.join(stateDirectory, "computers", "abc123", "home");
    const browserHome = path.join(stateDirectory, "computers", "abc123-browser", "home");
    mkdirSync(mainHome, { recursive: true });
    mkdirSync(path.join(browserHome, ".himawari", "browser", "profile", "Default"), {
      recursive: true,
    });
    writeFileSync(
      path.join(browserHome, ".himawari", "browser", "profile", "Default", "Cookies"),
      "cookie-secret",
    );
    writeFileSync(
      path.join(browserHome, ".himawari", "browser", "daemon.log"),
      [
        '{"at":"2026-12-19T14:59:22.000Z","event":"request.queued","action":"open","profile":"public"}',
        "page.goto: net::ERR_TIMED_OUT at https://private-page.example/secret-path",
        '{"at":"2026-12-19T14:59:23.000Z","event":"request.done","action":"open","profile":"public","waitedMs":0,"ranMs":900,"code":"","url":"https://private-page.example/secret-path"}',
        '{"at":"2026-12-19T14:59:24.000Z","event":"browser.moved","sites":7,"cookiesMissing":0,"storageMissing":1,"signedInAlready":2,"oldCopy":"kept","hosts":["private-page.example"]}',
        "",
      ].join("\n"),
    );
    mkdirSync(path.join(browserHome, ".himawari", "browser", "public-kept.left"));
    writeFileSync(
      computersConfig,
      JSON.stringify({
        schemaVersion: "user-computers.v1",
        runtime: "runsc",
        image: { reference: null, digest: `sha256:${"a".repeat(64)}` },
        stateDirectory,
        resources: { memoryBytes: 2147483648, cpus: 2, maxProcesses: 512 },
        disk: { kind: "loop", bytes: 10737418240 },
        idle: { stopAfterMs: 900000, browserStopAfterMs: 259200000 },
      }),
    );
    const { child } = run("computers", directory, {
      HIMAWARI_OPS_NODE: process.execPath,
      HIMAWARI_OPS_CONFIG: config,
      HIMAWARI_OPS_COMPUTERS_CONFIG: computersConfig,
      HIMAWARI_OPS_COMPUTERS_SOCKET: path.join(directory, "no-socket"),
      HIMAWARI_OPS_DOCKER: path.join(bin, "docker"),
      HIMAWARI_OPS_RUNSC: path.join(bin, "runsc"),
    });
    expect(child.status, child.stderr).toBe(0);
    expect(child.stdout).toContain("OPS_SERVICE himawari-computers.service ActiveState=active");
    expect(child.stdout).toContain("OPS_COMPUTERS_SOCKET missing");
    expect(child.stdout).toContain("OPS_COMPUTERS_RUNSC runsc version release-20261123.1");
    expect(child.stdout).toMatch(/OPS_COMPUTERS_DOCKER_RUNTIMES .*runsc/);
    expect(child.stdout).toContain("OPS_COMPUTERS_CONTAINERS exited=1 running=2");
    expect(child.stdout).toContain(
      '"userComputers":{"socketPath":"/run/himawari-computers/computers.sock"}',
    );
    expect(child.stdout).toContain('"maxTextChars":20000');
    expect(child.stdout).toContain(`"digest":"sha256:${"a".repeat(64)}"`);
    expect(child.stdout).toContain(
      '"resources":{"memoryBytes":2147483648,"cpus":2,"maxProcesses":512}',
    );
    expect(child.stdout).toContain(
      'OPS_COMPUTERS_BROWSER_DATA abc123 {"mounted":false,"browserData":false,"profile":false}',
    );
    expect(child.stdout).toContain(
      'OPS_COMPUTERS_BROWSER_DATA abc123-browser {"mounted":false,"browserData":true,"profile":true}',
    );
    expect(child.stdout).toMatch(
      /OPS_COMPUTERS_DISK abc123-browser \{"image":null,"used":null,"homeMB":\d+,"workspaceMB":null,"uploadsMB":null,"browserMB":\d+\}/,
    );
    expect(child.stdout).toContain(
      'OPS_COMPUTERS_BROWSER_TRACE abc123-browser {"at":"2026-12-19T14:59:23.000Z","event":"request.done","action":"open","profile":"public","waitedMs":0,"ranMs":900,"code":""}',
    );
    expect(child.stdout).toContain(
      'OPS_COMPUTERS_BROWSER_MOVED abc123-browser {"last":{"at":"2026-12-19T14:59:24.000Z","event":"browser.moved","sites":7,"cookiesMissing":0,"storageMissing":1,"signedInAlready":2,"oldCopy":"kept"},"oldProfile":false,"oldProfileKept":true}',
    );
    expect(child.stdout).toContain(
      'OPS_COMPUTERS_BROWSER_LOG_PROBLEMS abc123-browser {"net::ERR_TIMED_OUT":1}',
    );
    expect(child.stdout).not.toContain("private-page");
    expect(child.stdout).not.toContain("cookie-secret");
    expect(child.stdout).not.toContain("OPS_SEALED_BEGIN");
    expect(child.stdout).toContain("OPS_DONE");
  });

  it("browser-restart stops only the running browser computers after printing their timeline", () => {
    const directory = temporary();
    const bin = path.join(directory, "computer-bin");
    mkdirSync(bin, { recursive: true });
    const calls = path.join(directory, "docker-calls");
    writeFileSync(
      path.join(bin, "docker"),
      `#!/bin/bash\necho "$*" >> ${JSON.stringify(calls)}\ncase "$1" in\n  ps) if [[ "$*" == *Names* ]]; then echo himawari-computer-abc123; echo himawari-computer-abc123-browser; else echo running; fi ;;\nesac\n`,
    );
    chmodSync(path.join(bin, "docker"), 0o755);
    const { child } = run("browser-restart", directory, {
      HIMAWARI_OPS_NODE: path.join(directory, "no-node"),
      HIMAWARI_OPS_COMPUTERS_SOCKET: path.join(directory, "no-socket"),
      HIMAWARI_OPS_DOCKER: path.join(bin, "docker"),
      HIMAWARI_OPS_RUNSC: path.join(bin, "no-runsc"),
    });
    expect(child.status, child.stderr).toBe(0);
    expect(child.stdout).toContain("OPS_BROWSER_RESTART stopped=1 failed=0");
    const stops = readFileSync(calls, "utf8")
      .split("\n")
      .filter((line) => line.startsWith("stop"));
    expect(stops).toEqual(["stop --time 10 himawari-computer-abc123-browser"]);
    expect(child.stdout).not.toContain("himawari-computer-abc123");
  });

  function backupTool(directory, behaviour) {
    const settings = path.join(directory, "backup-settings.json");
    writeFileSync(
      settings,
      JSON.stringify({ repository: "rclone:himawari-oci:secret-bucket/restic" }),
    );
    const tool = path.join(directory, "himawari-backup");
    const calls = path.join(directory, "backup-calls");
    writeFileSync(
      tool,
      `import sys, json\nopen(${JSON.stringify(calls)}, "a").write(" ".join(sys.argv[1:]) + "\\n")\n${behaviour}\n`,
    );
    const systemdRun = path.join(directory, "systemd-run");
    writeFileSync(
      systemdRun,
      '#!/bin/bash\necho "$*" >> "$(dirname "$0")/systemd-run.log"\nwhile [[ "$1" == --* || "$1" == -p ]]; do [[ "$1" == -p ]] && shift; shift; done\nexec "$@"\n',
    );
    chmodSync(systemdRun, 0o755);
    return { settings, tool, calls, systemdRun };
  }

  const snapshots = [
    { id: "a1", time: "2026-11-28T18:41:02Z", tags: ["daily", "auto-daily-20261128T184100000Z"] },
    {
      id: "b2",
      time: "2026-11-29T07:58:11Z",
      tags: ["pre-deploy", "auto-pre-deploy-20261129T075800000Z"],
    },
    { id: "c3", time: "2026-11-29T18:39:40Z", tags: ["daily", "auto-daily-20261129T183900000Z"] },
    { id: "d4", time: "2026-11-29T19:20:00Z", tags: ["drill", "auto-drill-20261129T192000000Z"] },
  ];

  it("shows when each kind of backup last succeeded, the timers and the last results, without settings or journal text", () => {
    const directory = temporary();
    const { settings, tool, calls, systemdRun } = backupTool(
      directory,
      `print("BACKUP_STATUS " + json.dumps({"count": 4, "snapshots": ${JSON.stringify(snapshots)}, "locked": {"state": "read", "count": 3, "oldest": "2026-11-27T18:41:02Z", "newest": "2026-11-29T18:41:02Z"}, "follow": {"state": "read", "followedAt": "2026-11-29T18:59:50Z", "behindSeconds": 10}, "restoreDrill": {"state": "passed", "at": "2026-11-29T19:00:00.000Z", "oldCopyToo": False}}))`,
    );
    const restic = path.join(directory, "restic");
    writeFileSync(
      restic,
      '#!/bin/bash\n[[ "$RESTIC_REPOSITORY" == rclone:himawari-oci:secret-bucket/restic ]] || exit 3\nif [[ "$*" == *raw-data* ]]; then echo \'{"total_size":3221225472,"total_file_count":120,"snapshots_count":40}\'; else echo \'{"total_size":2147483648,"total_file_count":90,"snapshots_count":40}\'; fi\n',
    );
    chmodSync(restic, 0o755);
    writeFileSync(
      settings,
      JSON.stringify({
        repository: "rclone:himawari-oci:secret-bucket/restic",
        resticPath: restic,
        stateRoot: "/var/lib/himawari",
        extraPaths: ["/var/lib/extra"],
        sources: ["/var/lib/himawari*", "/etc/himawari*"],
        notBackedUp: [{ path: "/var/lib/himawari/state/models", reason: "a public download" }],
      }),
    );
    const summary = {
      sources: ["/var/lib/himawari", "/etc/himawari"],
      liveDatabases: 4,
      databasesCopiedAsFiles: 0,
      notCovered: 2,
      uploadedBytes: 4096,
      seconds: 12.5,
      listedButNotHere: ["/var/lib/himawari/release-cleanup"],
      backupId: "secret dinner-20261129T184102000Z",
      steps: { upload: { seconds: 3.2, readMB: 5, writtenMB: 7 } },
    };
    const restored = {
      newest: {
        database: "follow",
        takenAt: "2026-11-29T18:41:02.000Z",
        newestMessageAt: "2026-11-29T18:59:40.000Z",
        messages: 812,
        newestMessageCharacters: 9,
        memories: 40,
        attachments: 3,
        attachmentBytes: 1500,
        attachmentSha256: "f".repeat(64),
        computerFiles: 7,
        computerFileBytes: 12,
        readyMs: 2500,
      },
      oldest: null,
    };
    const journalctl = path.join(directory, "journalctl-with-backup");
    writeFileSync(
      journalctl,
      `#!/bin/bash\ncat <<'TEXT'\nBACKUP_NOT_COVERED {"count": 2, "paths": ["/home/secret dinner.txt"]}\nBACKUP_PASSED ${JSON.stringify(summary)}\nRESTORE_DRILL_PASSED ${JSON.stringify(restored)}\n{"time":"2027-01-01T09:00:01Z","level":"ERROR","msg":"monitor error","error":"cannot write http://u:secretword@127.0.0.1:9/a: 423"}\n{"time":"2027-01-01T09:20:01Z","level":"ERROR","msg":"monitor error","error":"cannot write http://u:secretword@127.0.0.1:9/b: 409"}\n{"time":"2027-01-01T09:30:00Z","level":"INFO","msg":"fine"}\nBACKUP_FOLLOW_PILED_UP a full copy is smaller\nTEXT\n`,
    );
    chmodSync(journalctl, 0o755);
    const { child } = run("backup-status", directory, {
      HIMAWARI_OPS_BACKUP: tool,
      HIMAWARI_OPS_BACKUP_SETTINGS: settings,
      HIMAWARI_OPS_PYTHON: "python3",
      HIMAWARI_OPS_SYSTEMD_RUN: systemdRun,
      HIMAWARI_OPS_JOURNALCTL: journalctl,
      HIMAWARI_OPS_SAMPLE_PAD_SECONDS: "0",
    });
    expect(child.status, child.stderr).toBe(0);
    expect(child.stdout).toMatch(/OPS_BACKUP_TIMER himawari-backup\.timer ActiveState=active/);
    expect(child.stdout).toMatch(
      /OPS_BACKUP_TIMER himawari-backup-drill\.timer ActiveState=active/,
    );
    expect(child.stdout).toMatch(/OPS_BACKUP_SERVICE himawari-backup\.service ActiveState=active/);
    expect(child.stdout).toMatch(
      /OPS_BACKUP_SERVICE himawari-backup-drill\.service ActiveState=active/,
    );
    expect(child.stdout).toContain(
      "OPS_BACKUP_LATEST count=4 hourly=none daily=2026-11-29T18:39:40Z pre-deploy=2026-11-29T07:58:11Z manual=none drill=2026-11-29T19:20:00Z",
    );
    expect(child.stdout).toContain("OPS_BACKUP_SNAPSHOT c3 2026-11-29T18:39:40Z daily");
    expect(child.stdout).toContain(
      "OPS_BACKUP_LOCKED state=read count=3 oldest=2026-11-27T18:41:02Z newest=2026-11-29T18:41:02Z",
    );
    expect(child.stdout).toContain(
      "OPS_BACKUP_FOLLOW state=read followedAt=2026-11-29T18:59:50Z behindSeconds=10",
    );
    expect(child.stdout).toContain(
      "OPS_BACKUP_RESTORE_DRILL state=passed at=2026-11-29T19:00:00.000Z code=none oldCopyToo=False",
    );
    expect(child.stdout).toContain(
      "OPS_BACKUP_RESTORED newest database=follow takenAt=2026-11-29T18:41:02.000Z newestMessageAt=2026-11-29T18:59:40.000Z messages=812 newestMessageCharacters=9 memories=40 attachments=3 attachmentBytes=1500 computerFiles=7 computerFileBytes=12 readyMs=2500",
    );
    expect(child.stdout).not.toContain("f".repeat(64));
    expect(child.stdout).toContain("OPS_BACKUP_JOURNAL_NAMES");
    expect(child.stdout).toMatch(/OPS_BACKUP_FOLLOW_CHECKS lastHour .*BACKUP_FOLLOW_PILED_UP=1/u);
    expect(child.stdout.match(/OPS_BACKUP_FOLLOW_TROUBLES .*/gu)).toEqual([
      "OPS_BACKUP_FOLLOW_TROUBLES total=3 kinds=2",
      "OPS_BACKUP_FOLLOW_TROUBLES count=2 first=2027-01-01T09:00:01 last=2027-01-01T09:20:01 said=ERROR monitor error cannot write address 409",
      "OPS_BACKUP_FOLLOW_TROUBLES count=1 first=unknown last=unknown said=BACKUP_FOLLOW_PILED_UP a full copy is smaller",
    ]);
    expect(child.stdout).toContain(
      "OPS_BACKUP_UPLOAD at=20261129T184102000Z uploadedMB=0 seconds=12.5 steps=upload:3.2s/read5MB/written7MB",
    );
    expect(child.stdout).not.toContain("secretword");
    expect(child.stdout).toContain(
      "OPS_BACKUP_SCOPE stateRoot=/var/lib/himawari extraPaths=/var/lib/extra sources=/var/lib/himawari*,/etc/himawari* notBackedUp=1",
    );
    expect(child.stdout).toContain(
      "OPS_BACKUP_LAST_RUN sources=2 liveDatabases=4 databasesCopiedAsFiles=0 notCovered=2 uploadedBytes=4096 seconds=12 listedButNotHere=/var/lib/himawari/release-cleanup",
    );
    expect(child.stdout).toContain(
      "OPS_BACKUP_REPOSITORY mode=raw-data totalMB=3072 files=120 snapshots=40",
    );
    expect(child.stdout).toContain(
      "OPS_BACKUP_REPOSITORY mode=restore-size totalMB=2048 files=90 snapshots=40",
    );
    expect(child.stdout).not.toContain("secret-bucket");
    expect(child.stdout).not.toContain("secret dinner");
    expect(readFileSync(calls, "utf8")).toBe(
      `--settings ${settings} status\n--settings ${settings} expiring --max-days 30\n`,
    );
    expect(child.stdout).toContain("OPS_DONE");
  });

  const cloudflareKey = JSON.stringify({
    accountId: "a1".repeat(16),
    accessKeyId: "b2".repeat(16),
    secretAccessKey: "c3".repeat(32),
  });
  const installCloudflare = (directory, behaviour, input = cloudflareKey) => {
    const root = path.join(directory, "root");
    mkdirSync(path.join(root, "etc/himawari-backup"), { recursive: true });
    writeFileSync(
      path.join(root, "etc/himawari-backup/settings.json"),
      '{"stateRoot":"/var/lib/himawari/state"}',
    );
    const { settings, tool, calls } = backupTool(directory, behaviour);
    const { child } = run(
      "backup-cloudflare-install",
      directory,
      {
        BACKUP_ROOT: root,
        BACKUP_SYSTEMCTL: "true",
        HIMAWARI_OPS_MIRROR: mirrorOfMain(directory),
        HIMAWARI_OPS_BACKUP: tool,
        HIMAWARI_OPS_BACKUP_SETTINGS: settings,
        HIMAWARI_OPS_PYTHON: "python3",
        HIMAWARI_OPS_CLOUDFLARE_WAIT_SECONDS: "0",
      },
      input,
    );
    const key = path.join(root, "etc/himawari-backup/rclone-cloudflare.conf");
    return { child, key, calls };
  };

  it("[ADR-0441] shows what the backup proof measured, also when it fails, and how slow the database was each hour", () => {
    const prove = (lost) => {
      const directory = temporary();
      const { settings, tool, calls } = backupTool(
        directory,
        'print("BACKUP_SOURCES_PROVED " + json.dumps({"newFolderIn": True}))',
      );
      const follow = path.join(directory, "himawari-follow");
      writeFileSync(
        follow,
        `import sys\nprint('BACKUP_FOLLOW_PROOF {"lostSeconds": ${lost}}')\nif ${lost} > 15: sys.exit("cannot open database\\nBACKUP_FOLLOW_FAILED BACKUP_FOLLOW_LOSES_TOO_MUCH ${lost}")\n`,
      );
      const journalctl = path.join(directory, "journalctl-slow");
      writeFileSync(
        journalctl,
        `#!/bin/bash
if [[ "$*" == *_PID=1* ]]; then
cat <<'TEXT'
{"__REALTIME_TIMESTAMP":"${Date.UTC(2026, 11, 31, 7, 8, 30)}000","UNIT":"himawari-backup.service","MESSAGE":"Starting himawari-backup.service - Backup..."}
{"__REALTIME_TIMESTAMP":"${Date.UTC(2026, 11, 31, 7, 9, 10)}000","UNIT":"himawari-backup.service","MESSAGE":"Finished himawari-backup.service - Backup."}
TEXT
exit
fi
cat <<'TEXT'
{"event":"sqlite.slow_operation","timestamp":"2026-12-31T07:01:00.000Z","operation":"secret name","runMs":700}
{"event":"sqlite.slow_operation","timestamp":"2026-12-31T07:09:00.000Z","operation":"secret name","runMs":1200}
{"event":"sqlite.write_stuck","timestamp":"2026-12-31T08:09:00.000Z","operation":"runs.append","waitedMs":600}
{"event":"sqlite.write_stuck","timestamp":"2026-12-31T09:09:00.000Z","operation":"runs.append","waitedMs":1600,"waitingIn":["D jbd2_log x1"],"ioPressure10s":31.5,"dirtyKb":900}
TEXT
`,
      );
      chmodSync(journalctl, 0o755);
      const { child } = run("backup-prove", directory, {
        HIMAWARI_OPS_BACKUP: tool,
        HIMAWARI_OPS_FOLLOW: follow,
        HIMAWARI_OPS_BACKUP_SETTINGS: settings,
        HIMAWARI_OPS_PYTHON: "python3",
        HIMAWARI_OPS_JOURNALCTL: journalctl,
      });
      return { child, calls };
    };
    const good = prove(4);
    expect(good.child.status, good.child.stderr).toBe(0);
    expect(good.child.stdout).toContain(
      "OPS_BACKUP_SLOW_DATABASE hour=2026-12-31T07 over500ms=2 over1000ms=1 stuckWrites=0 longestMs=1200",
    );
    expect(good.child.stdout).toContain(
      "OPS_BACKUP_SLOW_DATABASE hour=2026-12-31T08 over500ms=1 over1000ms=0 stuckWrites=1 longestMs=600",
    );
    expect(good.child.stdout.match(/OPS_BACKUP_SLOW_OPERATION .*/gu)).toEqual([
      "OPS_BACKUP_SLOW_OPERATION at=2026-12-31T07:09:00.000Z kind=slow ms=1200 operation=unknown waitingIn=none ioPressure10s=unknown dirtyKb=unknown running=himawari-backup+30s",
      "OPS_BACKUP_SLOW_OPERATION at=2026-12-31T08:09:00.000Z kind=stuck ms=600 operation=runs.append waitingIn=none ioPressure10s=unknown dirtyKb=unknown running=none",
      "OPS_BACKUP_SLOW_OPERATION at=2026-12-31T09:09:00.000Z kind=stuck ms=1600 operation=runs.append waitingIn=D-jbd2_log-x1 ioPressure10s=31.5 dirtyKb=900 running=none",
    ]);
    expect(good.child.stdout).toContain('OPS_BACKUP_FOLLOW_PROOF {"lostSeconds": 4}');
    expect(good.child.stdout).toContain('OPS_BACKUP_SOURCES_PROVED {"newFolderIn": true}');
    expect(good.child.stdout).not.toContain("secret name");
    const bad = prove(40);
    expect(bad.child.status).toBe(70);
    expect(bad.child.stdout).toContain('OPS_BACKUP_FOLLOW_PROOF {"lostSeconds": 40}');
    expect(`${bad.child.stdout}${bad.child.stderr}`).toContain("code=BACKUP_FOLLOW_LOSES_TOO_MUCH");
    expect(bad.child.stdout).toContain(
      "OPS_BACKUP_PROOF_TROUBLES count=1 first=unknown last=unknown said=cannot open database",
    );
    expect(existsSync(bad.calls)).toBe(false);
  });

  it("[ADR-0441] installs the Cloudflare key and says so only after deleting and overwriting were refused", () => {
    const directory = temporary();
    const { child, key, calls } = installCloudflare(
      directory,
      `tries = open(${JSON.stringify(path.join(directory, "backup-calls"))}).read().count("--wait-seconds")
if "--wait-seconds" in sys.argv and tries < 3:
  print("BACKUP_REPOSITORY_UNREACHABLE: secret-bucket 403", file=sys.stderr)
  sys.exit(1)`,
    );
    expect(child.stderr).toBe("");
    expect(child.status).toBe(0);
    expect(child.stdout).toContain(
      "OPS_BACKUP_CLOUDFLARE delete=refused overwrite=refused readable=yes",
    );
    expect(statSync(key).mode & 0o777).toBe(0o600);
    expect(readFileSync(calls, "utf8").match(/--wait-seconds/g)).toHaveLength(3);
    expect(child.stdout).not.toContain("c3c3");
  });

  it("[ADR-0441] REVERSE: fails when the lock does not hold or when the key is not one", () => {
    const open = installCloudflare(
      temporary(),
      `if "--wait-seconds" in sys.argv:
  print("BACKUP_LOCK_NOT_WORKING: deletefile was not refused", file=sys.stderr)
  sys.exit(1)`,
    );
    expect(open.child.status).toBe(70);
    expect(open.child.stderr).toContain(
      "OPS_REFUSED BACKUP_LOCK_NOT_PROVED: code=BACKUP_LOCK_NOT_WORKING attempts=1",
    );
    expect(open.child.stdout).not.toContain("OPS_DONE");

    const wrong = installCloudflare(temporary(), "", "hunter2");
    expect(wrong.child.status).toBe(70);
    expect(wrong.child.stderr).toContain("CLOUDFLARE_KEY_INVALID");
    expect(`${wrong.child.stdout}${wrong.child.stderr}`).not.toContain("hunter2");
    expect(existsSync(wrong.key)).toBe(false);
  });

  it("names only the error code when the snapshot list cannot be read", () => {
    const directory = temporary();
    const { settings, tool, systemdRun } = backupTool(
      directory,
      'print("BACKUP_REPOSITORY_UNREACHABLE: Fatal: unable to open rclone:himawari-oci:secret-bucket/restic", file=sys.stderr)\nsys.exit(1)',
    );
    const { child } = run("backup-status", directory, {
      HIMAWARI_OPS_BACKUP: tool,
      HIMAWARI_OPS_BACKUP_SETTINGS: settings,
      HIMAWARI_OPS_PYTHON: "python3",
      HIMAWARI_OPS_SYSTEMD_RUN: systemdRun,
      HIMAWARI_OPS_SAMPLE_PAD_SECONDS: "0",
    });
    expect(child.status).toBe(70);
    expect(child.stdout).toContain(
      "OPS_BACKUP_LATEST unavailable code=BACKUP_REPOSITORY_UNREACHABLE exit=1",
    );
    expect(`${child.stdout}${child.stderr}`).not.toContain("secret-bucket");
    expect(child.stderr).toContain("OPS_REFUSED BACKUP_STATUS_FAILED");
  });

  it("says the backup was never installed instead of failing on a missing settings file", () => {
    const directory = temporary();
    const { child } = run("backup-status", directory, {
      HIMAWARI_OPS_BACKUP: path.join(directory, "absent-tool"),
      HIMAWARI_OPS_BACKUP_SETTINGS: path.join(directory, "absent.json"),
      HIMAWARI_OPS_PYTHON: "python3",
    });
    expect(child.status).toBe(70);
    expect(child.stdout).toContain("OPS_BACKUP_NOT_INSTALLED");
    expect(child.stderr).toContain("OPS_REFUSED BACKUP_NOT_INSTALLED");
  });

  it("backs up once by hand and reports the snapshot without table names or row counts", () => {
    const directory = temporary();
    const summary = {
      result: "passed",
      reason: "manual",
      backupId: "auto-manual-20261129T090000000Z",
      snapshot: "e5f6a7b8",
      release: "2026-11-29-first",
      databaseBytes: 2206203904,
      uploadedBytes: 1048576,
      seconds: 41.2,
      rows: { totalRows: 12345, tables: 40, largest: { owner_secret_table: 9000 } },
    };
    const { settings, tool, calls, systemdRun } = backupTool(
      directory,
      `print("BACKUP_PASSED " + json.dumps(${JSON.stringify(summary)}))`,
    );
    const { child } = run("backup-run", directory, {
      HIMAWARI_OPS_BACKUP: tool,
      HIMAWARI_OPS_BACKUP_SETTINGS: settings,
      HIMAWARI_OPS_PYTHON: "python3",
      HIMAWARI_OPS_SYSTEMD_RUN: systemdRun,
      HIMAWARI_OPS_SAMPLE_PAD_SECONDS: "0",
      HIMAWARI_OPS_LOCK: path.join(directory, "deploy.lock"),
    });
    expect(child.status, child.stderr).toBe(0);
    expect(child.stdout).toContain(
      "OPS_BACKUP_RUN passed reason=manual snapshot=e5f6a7b8 release=2026-11-29-first backupId=auto-manual-20261129T090000000Z databaseBytes=2206203904 uploadedBytes=1048576 seconds=41.2",
    );
    expect(child.stdout).not.toContain("owner_secret_table");
    expect(child.stdout).not.toContain("12345");
    expect(readFileSync(calls, "utf8").split("\n")[0]).toBe(
      `--settings ${settings} run --reason manual`,
    );
    expect(child.stdout).toContain("OPS_BACKUP_LATEST");
  });

  it("samples disk, pressure, memory and a database read every few seconds while the hand backup runs", () => {
    const directory = temporary();
    const database = path.join(directory, "product.sqlite");
    const seed = new DatabaseSync(database);
    seed.exec("CREATE TABLE runs (id TEXT)");
    seed.close();
    const { settings, tool, systemdRun } = backupTool(
      directory,
      'import time\ntime.sleep(4)\nprint("BACKUP_PASSED {}")',
    );
    const ownProcesses = path.join(directory, "own-processes");
    mkdirSync(ownProcesses);
    writeFileSync(
      path.join(ownProcesses, "ps"),
      `#!/bin/bash\nPATH=\${PATH#*:}\nps "$@" | grep -F ${JSON.stringify(directory)}\n`,
      { mode: 0o755 },
    );
    const backupOfAnotherTest = spawn("sleep", ["30"], {
      argv0: "restic --repo another-test backup",
      stdio: "ignore",
    });
    const { child } = run("backup-run", directory, {
      HIMAWARI_OPS_BACKUP: tool,
      HIMAWARI_OPS_BACKUP_SETTINGS: settings,
      HIMAWARI_OPS_PYTHON: "python3",
      HIMAWARI_OPS_SYSTEMD_RUN: systemdRun,
      HIMAWARI_OPS_SAMPLE_PAD_SECONDS: "1",
      HIMAWARI_OPS_NODE: process.execPath,
      HIMAWARI_OPS_DATABASE: database,
      HIMAWARI_OPS_STATE_ROOT: directory,
      HIMAWARI_OPS_LOCK: path.join(directory, "deploy.lock"),
      PATH: `${ownProcesses}:${process.env.PATH}`,
    });
    const stillRunning = spawnSync("ps", ["-o", "args=", "-p", String(backupOfAnotherTest.pid)], {
      encoding: "utf8",
    });
    backupOfAnotherTest.kill();
    expect(stillRunning.stdout).toContain("restic --repo another-test backup");
    expect(child.status, child.stderr).toBe(0);
    expect(readdirSync(directory).filter((name) => name.startsWith(".ops-fsync-probe"))).toEqual(
      [],
    );
    expect(child.stdout).toMatch(
      /OPS_BACKUP_SAMPLE t=\d+s phase=other .*io_psi=\S+ cpu_psi=\S+ mem_psi=\S+ load=\S+ avail=\d+MB swap_used=-?\d+MB dirty=\d+MB writeback=\d+MB db_read=\d+ms fsync=\d+ms overwrite_fsync=[\d.]+\/[\d.]+\/[\d.]+ms overwrite_fdatasync=[\d.]+\/[\d.]+\/[\d.]+ms/,
    );
    for (const name of ["overwrite_fsync", "overwrite_fdatasync"])
      expect(child.stdout).toMatch(
        new RegExp(
          `OPS_BACKUP_OVERWRITE ${name} samples=\\d{2,} p50/p99/max=[\\d.]+/[\\d.]+/[\\d.]+ms`,
        ),
      );
    expect(child.stdout).toMatch(
      /OPS_BACKUP_WRITEBACK dirty_background_bytes=\S+ dirty_bytes=\S+ dirty_background_ratio=\S+ dirty_ratio=\S+/,
    );
    expect(child.stdout).toMatch(
      /OPS_BACKUP_SIZES \S+\.sqlite=\d+MB \S+\.sqlite-wal=\S*MB payload-ciphertext=\S*MB recovery-points=\S*MB/,
    );
    const launched = readFileSync(path.join(directory, "systemd-run.log"), "utf8");
    expect(launched).toContain("-p Nice=19 -p CPUWeight=20 python3 -I");
    expect(launched).not.toContain("BandwidthMax");
  }, 30000);

  it("reports a failed hand backup by its code only and fails the run", () => {
    const directory = temporary();
    const { settings, tool, systemdRun } = backupTool(
      directory,
      'print("BACKUP_FAILED BACKUP_COMMAND_FAILED: restic backup --json --host exit=1 secret-bucket denied", file=sys.stderr)\nsys.exit(1)',
    );
    const { child } = run("backup-run", directory, {
      HIMAWARI_OPS_BACKUP: tool,
      HIMAWARI_OPS_BACKUP_SETTINGS: settings,
      HIMAWARI_OPS_PYTHON: "python3",
      HIMAWARI_OPS_SYSTEMD_RUN: systemdRun,
      HIMAWARI_OPS_SAMPLE_PAD_SECONDS: "0",
      HIMAWARI_OPS_LOCK: path.join(directory, "deploy.lock"),
    });
    expect(child.status).toBe(70);
    expect(child.stdout).toContain("OPS_BACKUP_RUN failed code=BACKUP_COMMAND_FAILED exit=1");
    expect(`${child.stdout}${child.stderr}`).not.toContain("secret-bucket");
    expect(child.stderr).toContain("OPS_REFUSED BACKUP_RUN_FAILED");
  });

  it("does not start a hand backup while a deploy holds the lock", async () => {
    const directory = temporary();
    const { settings, tool, calls, systemdRun } = backupTool(
      directory,
      'print("BACKUP_PASSED {}")',
    );
    const lock = path.join(directory, "deploy.lock");
    const holder = spawn("flock", [lock, "sleep", "20"], { stdio: "ignore" });
    try {
      for (let attempt = 0; attempt < 50; attempt += 1) {
        if (spawnSync("flock", ["-n", lock, "true"]).status !== 0) break;
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      const { child } = run("backup-run", directory, {
        HIMAWARI_OPS_BACKUP: tool,
        HIMAWARI_OPS_BACKUP_SETTINGS: settings,
        HIMAWARI_OPS_PYTHON: "python3",
        HIMAWARI_OPS_SYSTEMD_RUN: systemdRun,
        HIMAWARI_OPS_LOCK: lock,
      });
      expect(child.status).toBe(75);
      expect(child.stderr).toContain("OPS_REFUSED BUSY");
      expect(existsSync(calls)).toBe(false);
    } finally {
      holder.kill();
    }
  });

  it("says plainly when the computers were never installed", () => {
    const directory = temporary();
    const config = path.join(directory, "config.json");
    writeFileSync(config, JSON.stringify({ runPolicy: { coding: {} } }));
    const { child } = run("computers", directory, {
      HIMAWARI_OPS_NODE: process.execPath,
      HIMAWARI_OPS_CONFIG: config,
      HIMAWARI_OPS_COMPUTERS_CONFIG: path.join(directory, "absent.json"),
      HIMAWARI_OPS_COMPUTERS_SOCKET: path.join(directory, "no-socket"),
      HIMAWARI_OPS_DOCKER: path.join(directory, "no-docker"),
      HIMAWARI_OPS_RUNSC: path.join(directory, "no-runsc"),
    });
    expect(child.status, child.stderr).toBe(0);
    expect(child.stdout).toContain("OPS_COMPUTERS_SOCKET missing");
    expect(child.stdout).toContain('"userComputers":null');
    expect(child.stdout).toContain('"browser":null');
    expect(child.stdout).toContain('OPS_COMPUTERS_CONFIG {"error":"ENOENT"}');
    expect(child.stdout).toContain("OPS_COMPUTERS_RUNSC unavailable");
    expect(child.stdout).toContain("OPS_COMPUTERS_DOCKER_RUNTIMES unavailable");
    expect(child.stdout).toContain("OPS_COMPUTERS_CONTAINERS unavailable");
  });

  it("lists what each deploy step depends on and where the last failed deploy stopped, without configuration values", () => {
    const directory = temporary();
    const state = path.join(directory, "var");
    const install = path.join(directory, "opt");
    const config = path.join(directory, "etc", "config.json");
    const attempt = "first-20261129-evidence.attempt-failed-20261128T232829Z";
    const evidence = path.join(state, attempt);
    for (const made of [
      path.join(state, "first-20261129-evidence"),
      path.dirname(config),
      path.join(state, "state", "data"),
      evidence,
      path.join(install, "releases", "2026-11-25-db0859f5"),
    ])
      mkdirSync(made, { recursive: true });
    chmodSync(path.join(state, "state"), 0o700);
    writeFileSync(
      config,
      JSON.stringify({
        schemaVersion: 4,
        modelDescriptors: [{ ref: "m", endpoint: "CONFIG-HIDDEN-VALUE" }],
        runPolicy: {
          museIntake: { enabled: true },
          proactive: { demoInbox: "CONFIG-HIDDEN-VALUE" },
        },
      }),
    );
    writeFileSync(
      path.join(evidence, "s7-catalog-prepare-command.json"),
      JSON.stringify({
        command: [
          "/usr/bin/setpriv",
          "--no-new-privs",
          "node",
          "cloud-protected-prepare.mjs",
          "--prepare",
        ],
        status: 1,
        signal: null,
        errorCode: null,
        stdout: "",
        stderr: [
          "node:internal/modules/run_main:123",
          "AssertionError [ERR_ASSERTION]: SRT_DEPENDENCIES_UNAVAILABLE",
          "    at file:///opt/himawari/operations/first-20261129/cloud-protected-prepare.mjs:65:8",
          "  actual: 'EVIDENCE-HIDDEN-VALUE',",
          "  expected: 'EVIDENCE_HIDDEN_VALUE',",
          '{"event":"prepare.refused","code":"CAPABILITY_RECEIPT_STALE"}',
          "  code: 'ERR_ASSERTION',",
          "  operator: 'strictEqual'",
        ].join("\n"),
      }),
    );
    writeFileSync(
      path.join(evidence, "s7_config_apply-result.json"),
      JSON.stringify({ status: "passed" }),
    );
    const { child } = run("deploy-host", directory, {
      HIMAWARI_OPS_NODE: process.execPath,
      HIMAWARI_OPS_CONFIG: config,
      HIMAWARI_OPS_STATE_ROOT: state,
      HIMAWARI_OPS_INSTALL_ROOT: install,
      HIMAWARI_OPS_SERVICE_ACCOUNT: os.userInfo().username,
    });
    expect(child.status).toBe(0);
    const owner = os.userInfo().username;
    expect(child.stdout).toMatch(
      new RegExp(`OPS_DEPLOY_PATH ${path.join(state, "state")} ${owner}:\\S+ 700 directory`),
    );
    expect(child.stdout).toContain(
      `OPS_DEPLOY_PATH ${path.join(state, "state", "deployment")} missing`,
    );
    expect(child.stdout).toContain(`OPS_DEPLOY_PATH ${config}.next missing`);
    expect(child.stdout).toMatch(/OPS_DEPLOY_ENTRY \S+releases 2026-11-25-db0859f5 /);
    expect(child.stdout).toContain(
      'OPS_DEPLOY_CONFIG_RUN_POLICY {"museIntake":{"enabled":"boolean"},"proactive":{"demoInbox":"string"}}',
    );
    expect(child.stdout).toContain('"modelDescriptors":"array(1)"');
    expect(child.stdout).toContain(
      "OPS_DEPLOY_CONFIG_KEYS modelDescriptors modelDescriptors[].endpoint modelDescriptors[].ref runPolicy runPolicy.museIntake runPolicy.museIntake.enabled runPolicy.proactive runPolicy.proactive.demoInbox schemaVersion",
    );
    expect(child.stdout).toContain("OPS_DEPLOY_SYSTEM_INSTRUCTION absent");
    expect(child.stdout).toContain(`OPS_DEPLOY_EVIDENCE ${attempt} files=2`);
    expect(child.stdout).toContain("OPS_DEPLOY_EVIDENCE first-20261129-evidence files=0");
    const failed = child.stdout
      .split("\n")
      .filter((line) => line.startsWith("OPS_DEPLOY_COMMAND_FAILED"));
    expect(failed).toHaveLength(1);
    expect(failed[0]).toContain("s7-catalog-prepare-command.json");
    expect(failed[0]).toContain("AssertionError [ERR_ASSERTION]: SRT_DEPENDENCIES_UNAVAILABLE");
    expect(failed[0]).toContain("cloud-protected-prepare.mjs:65:8");
    expect(failed[0]).toContain("operator: 'strictEqual'");
    expect(failed[0]).toContain(
      '"codes":["ERR_ASSERTION","SRT_DEPENDENCIES_UNAVAILABLE","CAPABILITY_RECEIPT_STALE"]',
    );
    expect(child.stdout).not.toContain("HIDDEN_VALUE");
    expect(child.stdout).not.toContain("HIDDEN-VALUE");
    expect(child.stdout).not.toContain("OPS_DEPLOY_STEP_FAILED");
    expect(child.stdout).toMatch(/OPS_DEPLOY_STORAGE_MOUNT \S+ \S+ /);
    expect(child.stdout).toMatch(/OPS_DEPLOY_STORAGE_DEVICE device=\S+ scheduler=.+ cgroup=\S+/);
    expect(child.stdout).toMatch(/OPS_DEPLOY_STORAGE_REFLINK (yes|no)\n/);
    expect(readdirSync(state).filter((name) => name.startsWith(".reflink-probe"))).toEqual([]);
    expect(child.stdout).toContain("OPS_DONE");
  });

  it("[I-261229-irsa] names what answered a request that failed while a release was switched, and how soon the next one was fine", () => {
    const directory = temporary();
    const base = path.join(directory, "deploy");
    const logs = (packet) => {
      const made = path.join(base, "production", packet, "run-logs");
      mkdirSync(made, { recursive: true });
      return path.join(made, "handoff-probe-20261229T030221Z.jsonl");
    };
    const request = (start, end, rest) => JSON.stringify({ kind: "request", start, end, ...rest });
    writeFileSync(
      logs("2026-12-29-c58a9db1ed681-change-packet-01"),
      [
        request(100, 102.823, { ok: true, status: 200 }),
        request(102.259, 102.781, { ok: false, status: 503 }),
        "cut off",
      ].join("\n"),
    );
    writeFileSync(
      logs("2026-12-29-c0d9fac7d91de-change-packet-01"),
      request(1, 2, { ok: true, status: 200 }),
    );
    const { child } = run("deploy-host", directory, {
      HIMAWARI_OPS_NODE: process.execPath,
      HIMAWARI_OPS_DEPLOY_BASE: base,
      HIMAWARI_OPS_STATE_ROOT: directory,
      HIMAWARI_OPS_INSTALL_ROOT: directory,
    });
    expect(child.status).toBe(0);
    expect(child.stdout).toContain("OPS_DEPLOY_HANDOFF_FILES 2");
    const failed = child.stdout
      .split("\n")
      .filter((line) => line.startsWith("OPS_DEPLOY_HANDOFF_FAILED"));
    expect(failed).toEqual([
      "OPS_DEPLOY_HANDOFF_FAILED packet=2026-12-29-c58a9db1ed681-change-packet-01 answer=503 waitedMs=522 nextGoodAnswerAfterMs=42 failed=1 of=2",
    ]);
  });

  it("reads the newest failed deploy first and names the startup lines that stopped its switch", () => {
    const directory = temporary();
    const state = path.join(directory, "var");
    const config = path.join(directory, "etc", "config.json");
    mkdirSync(path.dirname(config), { recursive: true });
    mkdirSync(path.join(state, "state"), { recursive: true });
    writeFileSync(config, JSON.stringify({}));
    const attempts = [
      ["thirteenth-20261202-evidence.attempt-failed-20261202T074819Z", "2026-12-02T07:48:19Z"],
      ["thirtythird-20261203-evidence.attempt-failed-20261203T090014Z", "2026-12-03T09:00:14Z"],
      ["twentieth-20261202-evidence.attempt-failed-20261202T100000Z", "2026-12-02T10:00:00Z"],
      ["cfe992bbe43f5-20261214-evidence.attempt-failed-20261214T171303Z", "2026-12-14T17:13:03Z"],
    ];
    for (const [name] of attempts) mkdirSync(path.join(state, name));
    const newest = path.join(state, attempts[3][0]);
    const line = (message) =>
      JSON.stringify({ MESSAGE: JSON.stringify(message), _SYSTEMD_INVOCATION_ID: "i" });
    writeFileSync(
      path.join(newest, "s7-final-journal.jsonl"),
      [
        line({ component: "agent-service", event: "startup.step", step: "memory" }),
        line({
          component: "agent-service",
          event: "memory-background.failed",
          work: "memory-cascade",
          code: "PORT_NOT_AUTHORITATIVE",
          site: "modelBudget.reserve",
          text: "JOURNAL-HIDDEN-TEXT",
        }),
        JSON.stringify({ MESSAGE: "plain text failed" }),
      ].join("\n"),
    );
    writeFileSync(
      path.join(newest, "s7-orchestration-result.json"),
      JSON.stringify({
        passed: false,
        errors: [{ type: "RuntimeError", code: "CFE_SWITCH_STARTUP_FAILURE_EVENT" }],
      }),
    );
    for (const [name, at] of attempts)
      utimesSync(path.join(state, name), new Date(at), new Date(at));
    const { child } = run("deploy-host", directory, {
      HIMAWARI_OPS_NODE: process.execPath,
      HIMAWARI_OPS_CONFIG: config,
      HIMAWARI_OPS_STATE_ROOT: state,
      HIMAWARI_OPS_INSTALL_ROOT: path.join(directory, "opt"),
      HIMAWARI_OPS_SERVICE_ACCOUNT: os.userInfo().username,
    });
    expect(child.status, child.stderr).toBe(0);
    const listed = child.stdout
      .split("\n")
      .filter((entry) => /^OPS_DEPLOY_EVIDENCE \S+ files=/.test(entry))
      .map((entry) => entry.split(" ")[1]);
    expect(listed).toEqual([attempts[3][0], attempts[1][0], attempts[2][0]]);
    expect(child.stdout).toContain(
      `OPS_DEPLOY_JOURNAL_FAILURE ${attempts[3][0]} s7-final-journal.jsonl {"component":"agent-service","event":"memory-background.failed","work":"memory-cascade","code":"PORT_NOT_AUTHORITATIVE","site":"modelBudget.reserve"}`,
    );
    expect(child.stdout).toContain(
      `OPS_DEPLOY_JOURNAL_FAILURES ${attempts[3][0]} s7-final-journal.jsonl count=1`,
    );
    expect(child.stdout).toMatch(
      /OPS_DEPLOY_STEP_FAILED \S+ s7-orchestration-result.json .*CFE_SWITCH_STARTUP_FAILURE_EVENT/,
    );
    expect(child.stdout).not.toContain("JOURNAL-HIDDEN-TEXT");
  });

  it("prints only the hash and length of the configured system instruction, never its text", () => {
    const directory = temporary();
    const state = path.join(directory, "var");
    const config = path.join(directory, "etc", "config.json");
    mkdirSync(path.dirname(config), { recursive: true });
    mkdirSync(path.join(state, "state"), { recursive: true });
    const instruction = "修改或删除文件前先确认路径和内容。INSTRUCTION-HIDDEN-TEXT";
    writeFileSync(config, JSON.stringify({ runPolicy: { systemInstruction: instruction } }));
    const { child } = run("deploy-host", directory, {
      HIMAWARI_OPS_NODE: process.execPath,
      HIMAWARI_OPS_CONFIG: config,
      HIMAWARI_OPS_STATE_ROOT: state,
      HIMAWARI_OPS_INSTALL_ROOT: path.join(directory, "opt"),
      HIMAWARI_OPS_SERVICE_ACCOUNT: os.userInfo().username,
    });
    expect(child.status).toBe(0);
    expect(child.stdout).toContain(
      `OPS_DEPLOY_SYSTEM_INSTRUCTION sha256=${createHash("sha256").update(instruction).digest("hex")} chars=${[...instruction].length}`,
    );
    expect(child.stdout).not.toContain("INSTRUCTION-HIDDEN-TEXT");
  });

  it("times the tool runner with the runtime of the release the service runs now", async () => {
    const directory = temporary();
    const install = path.join(directory, "opt");
    const release = path.join(install, "releases", "2026-12-10-abc123");
    const runtime = installedLibrary(release);
    mkdirSync(path.join(runtime, "node_modules/@himawari-agent/agent-service"), {
      recursive: true,
    });
    const unit = path.join(directory, "himawari-prod.service");
    writeFileSync(unit, `[Service]\nExecStart=${release}/bin/himawari serve\n`);
    const { socketPath, seen, server } = await fakeComputers(directory);
    try {
      await runAsync("computers-probe", directory, {
        HIMAWARI_OPS_COMPUTERS_SOCKET: socketPath,
        HIMAWARI_OPS_INSTALL_ROOT: install,
        HIMAWARI_OPS_UNIT_PATH: unit,
        HIMAWARI_OPS_DOCKER: path.join(directory, "no-docker"),
      });
      expect(seen.filter((call) => call.runtime).map((call) => call.runtime)).toEqual([runtime]);
    } finally {
      server.close();
    }
  }, 30000);

  it("times the tool runner in a test computer that mounts a runtime a real computer uses and that still exists", async () => {
    const directory = temporary();
    const bin = path.join(directory, "probe-docker-bin");
    const release = path.join(directory, "releases", "r2");
    mkdirSync(bin, { recursive: true });
    mkdirSync(release, { recursive: true });
    writeFileSync(
      path.join(bin, "docker"),
      `#!/bin/bash\n[[ "$1 $2" == "ps --all" ]] && printf '%s\\n' /srv/himawari/releases/removed "${release}"\nexit 0\n`,
    );
    chmodSync(path.join(bin, "docker"), 0o755);
    const { socketPath, seen, server } = await fakeComputers(directory);
    try {
      const child = await runAsync("computers-probe", directory, {
        HIMAWARI_OPS_COMPUTERS_SOCKET: socketPath,
        HIMAWARI_OPS_DOCKER: path.join(bin, "docker"),
      });
      const timed = seen.filter((call) => call.runtime);
      expect(timed.map((call) => [call.ownerId, call.argv[0], call.runtime])).toEqual([
        ["ops-probe-a", "node", release],
      ]);
      expect(child.stdout).toMatch(/OPS_PROBE_RUNNER_MS runner_missing/);
    } finally {
      server.close();
    }
  }, 30000);

  it("times the tool runner with an input the runner accepts and says so when the runner fails", async () => {
    const directory = temporary();
    const { socketPath, seen, server } = await fakeComputers(directory);
    const modules = path.join(directory, "node_modules");
    const programs = path.join(modules, "@himawari-agent/agent-service/dist/capability-programs");
    const calls = path.join(directory, "calls.jsonl");
    mkdirSync(programs, { recursive: true });
    writeFileSync(
      path.join(programs, "container-pi-main.js"),
      `const input = process.env.${PI_CONTAINER_RUNNER_INPUT_VARIABLE} ?? null;
require("node:fs").appendFileSync(${JSON.stringify(calls)}, JSON.stringify({ extra: process.argv.slice(2), input }) + "\\n");
process.exitCode = input === "{}" ? 1 : 0;
`,
    );
    const bin = path.join(directory, "docker");
    writeFileSync(bin, `#!/bin/bash\n[[ "$1 $2" == "ps --all" ]] && echo "${directory}"\nexit 0\n`);
    chmodSync(bin, 0o755);
    try {
      await runAsync("computers-probe", directory, {
        HIMAWARI_OPS_COMPUTERS_SOCKET: socketPath,
        HIMAWARI_OPS_DOCKER: bin,
      });
      const [timed] = seen.filter((call) => call.runtime);
      const code = timed.argv[2]
        .replaceAll("/opt/himawari/node_modules", modules)
        .replace('mkdirSync("/home/himawari/workspace"', `mkdirSync("${directory}/workspace"`);
      const printed = spawnSync(process.execPath, ["-e", code], { encoding: "utf8" });
      expect(printed.stderr).toBe("");
      const received = readFileSync(calls, "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line));
      expect(received).toHaveLength(6);
      expect(received.every((call) => call.extra.length === 0)).toBe(true);
      for (const call of received.slice(0, 2))
        expect(piContainerRunnerInputSchema.parse(JSON.parse(call.input)).tool).toBe("ls");
      expect(printed.stdout).toMatch(/runner_ls=\d+ runner_ls=\d+ runner_imports=\d+_exit_1 /);
    } finally {
      server.close();
    }
  }, 30000);

  it("probes two test users' computers end to end and passes only when each check holds", async () => {
    const directory = temporary();
    const { socketPath, seen, server } = await fakeComputers(directory);
    try {
      const child = await runAsync("computers-probe", directory, {
        HIMAWARI_OPS_COMPUTERS_SOCKET: socketPath,
      });
      expect(child.status, child.stdout + child.stderr).toBe(0);
      for (const name of [
        "computer_runs_commands",
        "computer_runs_under_gvisor",
        "computer_keeps_files_between_calls",
        "other_user_cannot_see_files",
        "network_closed_without_allowed_sites",
        "proxy_allows_listed_site",
        "browser_opens_a_page",
        "browser_opens_any_public_site",
        "browser_refuses_private_address",
        "command_computer_refuses_any_site",
        "commands_cannot_see_browser_data",
        "browser_computer_runs_only_the_browser",
      ])
        expect(child.stdout).toContain(`OPS_PROBE ${name} PASS`);
      expect(child.stdout).toContain("OPS_PROBE_RESULT failed=0");
      expect(child.stdout).toMatch(
        /OPS_PROBE_EXEC_SECONDS \[\["true",[\d.]+,[^\]]+\],\["true",[\d.]+,[^\]]+\],\["true",[\d.]+,[^\]]+\],\["node",[\d.]+,[^\]]+\],\["node",[\d.]+,[^\]]+\]\]/,
      );
      expect(child.stdout).toContain("OPS_PROBE_RUNNER_MS no_runtime_label");
      expect(new Set(seen.map((call) => call.ownerId))).toEqual(
        new Set(["ops-probe-a", "ops-probe-b"]),
      );
      expect(
        seen.filter((call) => call.argv[0] === "himawari-browser").map((call) => call.computer),
      ).toEqual(Array(9).fill("browser"));
      expect(child.stdout).toContain("OPS_PROBE browser_opens_while_watched PASS");
      for (const host of [
        "google.com",
        "www.google.com",
        "www.bing.com",
        "www.baidu.com",
        "www.bilibili.com",
      ])
        expect(child.stdout).toContain(`OPS_PROBE browser_opens ${host} PASS`);
      for (const host of ["www.google.com", "www.gstatic.com", "www.bing.com"]) {
        expect(child.stdout).toContain(`OPS_PROBE_PROXY_REACH ${host} http=200`);
        expect(child.stdout).toContain(`OPS_PROBE_PROXY_BIG_UPLOAD ${host} http=200`);
        expect(
          seen.find(
            (call) =>
              call.argv.join(" ").includes(`time_connect`) && call.argv.join(" ").includes(host),
          )?.allowedDomains,
        ).toEqual([`${host}:443`]);
      }
      for (const host of ["google.com", "www.google.com", "www.gstatic.com", "www.bing.com"]) {
        expect(child.stdout).toContain(
          `OPS_PROBE_HOST_REACH ${host} v4 connect=0.01 tls=0.02 first=0.05 code=200`,
        );
        expect(child.stdout).toContain(`OPS_PROBE_HOST_REACH ${host} v6 connect=`);
        expect(child.stdout).toContain(`OPS_PROBE_HOST_BIG_UPLOAD ${host} connect=0.01`);
        expect(child.stdout).toContain(`OPS_PROBE_HOST_PQ_HELLO ${host} connect=0.01`);
        expect(child.stdout).toMatch(
          new RegExp(`OPS_PROBE_HOST_ORDER ${host.replace(/\./g, "\\.")} \\S`),
        );
      }
      expect(
        seen
          .filter((call) => call.allowedDomains?.includes("*"))
          .map((call) => [call.argv[0], call.computer]),
      ).toEqual([...Array(9).fill(["himawari-browser", "browser"]), ["true", undefined]]);
      expect(
        seen
          .filter((call) => call.argv[0] !== "himawari-browser")
          .filter((call) => !call.argv.join(" ").includes("http=%{http_code}"))
          .filter((call) => !call.argv.join(" ").includes("connect=%{time_connect}"))
          .filter((call) => call.argv[1] !== "--input-type=module")
          .filter((call) => !call.allowedDomains.includes("*"))
          .every((call) => call.allowedDomains.length === 0),
      ).toBe(true);
      expect(
        seen
          .filter((call) => call.argv[1] === "--input-type=module")
          .map((call) => [call.argv[3], call.argv[4], call.allowedDomains]),
      ).toEqual([
        ["https://www.google.com/", "default,small_hello,no_h2,plain_ua", ["www.google.com:443"]],
        ["https://www.bing.com/", "default", ["www.bing.com:443"]],
      ]);
      for (const variant of ["default", "small_hello", "no_h2", "plain_ua"])
        expect(child.stdout).toContain(`OPS_PROBE_CHROMIUM www.google.com ${variant} status=200`);
      expect(child.stdout).toContain("OPS_PROBE_CHROMIUM www.bing.com default status=200");
    } finally {
      server.close();
    }
  });

  it("fails the probe when the browser's sign-ins show up in the computer that runs commands", async () => {
    const directory = temporary();
    const { socketPath, server } = await fakeComputers(directory, { browserDataInMain: true });
    try {
      const child = await runAsync("computers-probe", directory, {
        HIMAWARI_OPS_COMPUTERS_SOCKET: socketPath,
      });
      expect(child.status).toBe(1);
      expect(child.stdout).toContain("OPS_PROBE commands_cannot_see_browser_data FAIL");
      expect(child.stdout).toContain("OPS_PROBE_RESULT failed=1");
    } finally {
      server.close();
    }
  }, 30000);

  it("fails the probe when one user's file shows up for the other", async () => {
    const directory = temporary();
    const { socketPath, server } = await fakeComputers(directory, { leak: true });
    try {
      const child = await runAsync("computers-probe", directory, {
        HIMAWARI_OPS_COMPUTERS_SOCKET: socketPath,
      });
      expect(child.status).toBe(1);
      expect(child.stdout).toContain("OPS_PROBE other_user_cannot_see_files FAIL");
      expect(child.stdout).toContain("OPS_PROBE_RESULT failed=1");
    } finally {
      server.close();
    }
  });

  function fakeProjectComputers(directory, changed = {}) {
    const socketPath = path.join(directory, "computers.sock");
    const answers = {
      "www.iana.org": "200 000 ",
      "pi --version": "4.19.0-gvisor\n1.10.0\ngh version 2.108.0\n",
      "apt-get install": "/usr/bin/figlet\nnpm true\npip 1.16.0\n",
      "setsid sleep": "42\n",
      "kill -0": "42\n",
      "/dev/tcp": [
        ...["127.0.0.1:22", "10.0.0.5:22", "169.254.169.254:80", "10.231.0.1:22"].flatMap(
          (target) => [`000 ${target}`, `403 ${target}`],
        ),
        "000 example.com",
      ].join("\n"),
      "https://example.com/": "200",
      "relay.himawari.internal": '{"error":{"type":"RELAY_AWAY"}} 503',
      "echo apart": "apart\n",
      "himawari-project-program start":
        '{"state":"known","programs":[{"name":"web","url":"http://localhost:8231","state":"ready"}]}\n',
      "door one 8231": "HTTP/1.1 200 OK\r\n\r\nshown-by-the-program",
      "read-traffic": {
        sites: [{ host: "example.com", submitted: false }],
        blocked: [{ host: "www.iana.org", method: null, path: null, reason: "SITE_NOT_ALLOWED" }],
        more: false,
      },
      "widen refused": true,
      ...changed,
    };
    const seen = [];
    const server = createServer((socket) => {
      let text = "";
      socket.on("data", (chunk) => {
        text += chunk;
        if (!text.includes("\n")) return;
        const { method, params } = JSON.parse(text.slice(0, text.indexOf("\n")));
        if (method === "door") {
          const opened = answers[`door ${params.line} ${params.port}`];
          if (opened === undefined)
            socket.end(
              `${JSON.stringify({ ok: false, error: { code: "COMPUTER_PROGRAM_NOT_RUNNING" } })}\n`,
            );
          else if (text.includes("GET / ")) socket.end(opened);
          else {
            seen.push({ method, ...params });
            socket.write(`${JSON.stringify({ ok: true, result: {} })}\n`);
          }
          return;
        }
        seen.push({ method, ...params });
        if (method === "limit-line" && params.sites.length > 1 && answers["widen refused"]) {
          socket.end(
            `${JSON.stringify({ ok: false, error: { code: "COMPUTER_REQUEST_INVALID" } })}\n`,
          );
          return;
        }
        if (method === "limit-line" || method === "read-traffic") {
          const result = method === "limit-line" ? { sites: params.sites } : answers[method];
          socket.end(`${JSON.stringify({ ok: true, result })}\n`);
          return;
        }
        const script = params.argv?.[2] ?? "";
        const stdout = answers[Object.keys(answers).find((part) => script.includes(part))] ?? "";
        const result =
          method === "close-project"
            ? { closed: 2 }
            : {
                exitCode: 0,
                stdout: Buffer.from(stdout).toString("base64"),
                stderr: "",
                truncated: false,
              };
        socket.end(`${JSON.stringify({ ok: true, result })}\n`);
      });
    });
    return new Promise((resolve) =>
      server.listen(socketPath, () => resolve({ socketPath, seen, server })),
    );
  }

  it("checks a throwaway project's two lines and removes them; fails when a line reaches an inside address", async () => {
    for (const [changed, failing] of [
      [{}, null],
      [{ "/dev/tcp": "200 169.254.169.254:80" }, "line_cannot_reach_inside_addresses"],
      [{ "echo apart": "/usr/bin/figlet\napart\n" }, "lines_do_not_share_files"],
      [{ "relay.himawari.internal": "{} 200" }, "model_requests_stop_at_the_exit"],
      [{ "door one 8231": undefined }, "a_running_program_opens_through_the_door"],
      [
        { "door two 8231": "HTTP/1.1 200 OK\r\n\r\nshown-by-the-program" },
        "the_door_stays_shut_for_other_ports_and_lines",
      ],
      [{ "widen refused": false }, "a_site_limit_cannot_be_widened"],
      [{ "www.iana.org": "200 200 " }, "a_limited_line_reaches_only_its_sites"],
      [
        { "read-traffic": { sites: [], blocked: [], more: false } },
        "a_limited_line_records_visits_and_blocks_without_queries",
      ],
      [
        {
          "read-traffic": {
            sites: [{ host: "example.com", submitted: false }],
            blocked: [
              {
                host: "www.iana.org",
                method: "GET",
                path: "/?q=ops-probe-query",
                reason: "SITE_NOT_ALLOWED",
              },
            ],
            more: false,
          },
        },
        "a_limited_line_records_visits_and_blocks_without_queries",
      ],
    ]) {
      const directory = temporary();
      const { socketPath, seen, server } = await fakeProjectComputers(directory, changed);
      try {
        const child = await runAsync("project-computers-probe", directory, {
          HIMAWARI_OPS_COMPUTERS_SOCKET: socketPath,
        });
        expect(child.stdout).toContain(`OPS_PROJECT_PROBE_RESULT failed=${failing ? 1 : 0}`);
        expect(child.status).toBe(failing ? 1 : 0);
        if (failing) expect(child.stdout).toContain(`OPS_PROJECT_PROBE ${failing} FAIL`);
        expect(new Set(seen.map((call) => call.ownerId))).toEqual(new Set(["ops-probe-project"]));
        expect(seen.at(0).method).toBe("close-project");
        expect(seen.at(-1).method).toBe("close-project");
      } finally {
        server.close();
      }
    }
  }, 60000);

  function draftProbeHost(directory, { computers = "himawari-computer-abc" } = {}) {
    const bin = path.join(directory, "draft-probe-bin");
    const root = path.join(directory, "draft-probe-root");
    const calls = path.join(directory, "draft-probe-calls");
    mkdirSync(bin, { recursive: true });
    mkdirSync(root, { recursive: true });
    const tool = (name, body) => {
      writeFileSync(
        path.join(bin, name),
        `#!/bin/bash\nprintf '%s\\n' "${name} $*" >> "${calls}"\n${body}\n`,
      );
      chmodSync(path.join(bin, name), 0o755);
    };
    tool(
      "docker",
      [
        `[[ "$1" == ps ]] && { [[ -n "${computers}" ]] && echo "${computers}"; exit 0; }`,
        `[[ "$1" == inspect ]] && { echo "runsc|computer-image@sha256:abc|CHOWN,KILL|no-new-privileges"; exit 0; }`,
        `[[ "$1 $2" == "exec -i" ]] && { script="$(cat)"; grep -q "unshare -Urm" <<< "$script" && echo "OPS_DRAFT fake ran $(wc -l <<< "$script")"; echo "noise"; exit 0; }`,
        "exit 0",
      ].join("\n"),
    );
    for (const name of ["mkfs", "mount", "umount"]) tool(name, "exit 0");
    return {
      env: {
        HIMAWARI_OPS_DOCKER: path.join(bin, "docker"),
        HIMAWARI_OPS_MKFS: path.join(bin, "mkfs"),
        HIMAWARI_OPS_MOUNT: path.join(bin, "mount"),
        HIMAWARI_OPS_UMOUNT: path.join(bin, "umount"),
        HIMAWARI_OPS_RUNSC: path.join(directory, "no-runsc"),
        HIMAWARI_OPS_DRAFT_PROBE_ROOT: root,
        HIMAWARI_OPS_DRAFT_BULK_FILES: "3",
        HIMAWARI_OPS_DRAFT_BIG_MB: "1",
      },
      root,
      calls: () => (existsSync(calls) ? readFileSync(calls, "utf8").trim().split("\n") : []),
    };
  }

  it("tries the draft layer in a throwaway computer copied from a real one's runtime, image and permissions, then removes it", () => {
    const directory = temporary();
    const host = draftProbeHost(directory);
    const { child } = run("draft-layer-probe", directory, host.env);
    expect(child.status, child.stdout + child.stderr).toBe(0);
    expect(child.stdout).toContain(
      "OPS_DRAFT_SOURCE runtime=runsc caps=CHOWN,KILL security=no-new-privileges",
    );
    expect(child.stdout).toMatch(/OPS_DRAFT fake ran \d+/);
    expect(child.stdout).not.toContain("noise");
    expect(child.stdout.match(/^OPS_DRAFT_VARIANT .+$/gm)).toEqual([
      "OPS_DRAFT_VARIANT setfcap_seccomp_unconfined",
      "OPS_DRAFT_VARIANT host_overlay",
    ]);
    const calls = host.calls();
    const runs = calls.filter((call) => call.startsWith("docker run "));
    expect(runs).toHaveLength(5);
    const [inside, hosted, ...rounds] = runs;
    expect(inside).toContain(
      "--cap-drop ALL --cap-add CHOWN --cap-add KILL --security-opt no-new-privileges --security-opt seccomp=unconfined --cap-add SETFCAP",
    );
    expect(inside).toMatch(/type=bind,source=\S+\/disk\/home,target=\/home\/himawari/);
    expect(inside).toMatch(/type=bind,source=\S+\/disk\/drafts,target=\/var\/lib\/himawari-drafts/);
    const name = inside.match(/--name (himawari-draft-probe-\S+)/)[1];
    for (const started of [hosted, ...rounds]) {
      expect(started).toContain("--runtime runsc --network none");
      expect(started).toContain(
        "--cap-drop ALL --cap-add CHOWN --cap-add KILL --security-opt no-new-privileges --mount",
      );
      expect(started).not.toContain("seccomp");
      expect(started).not.toContain("SETFCAP");
      expect(started).toMatch(/type=bind,source=\S+\/disk\/view,target=\/home\/himawari/);
      expect(started).not.toContain("himawari-drafts");
    }
    expect(hosted).toContain("computer-image@sha256:abc sleep infinity");
    const overlays = calls.filter((call) => call.startsWith("mount -t overlay "));
    expect(overlays).toHaveLength(4);
    for (const overlay of overlays) {
      expect(overlay).toMatch(/lowerdir=\S+\/disk\/home,upperdir=\S+\/disk\/drafts\/\w\/upper/);
    }
    expect(child.stdout).toMatch(
      /^OPS_DRAFT real_untouched game_has_line2=1 old_exists=yes new_exists=no dir_exists=yes/m,
    );
    expect(child.stdout).toMatch(/^OPS_DRAFT commit exit=0 /m);
    expect(calls.some((call) => /^docker (stop|rm|restart) himawari-computer-abc/.test(call))).toBe(
      false,
    );
    expect(calls).toContain(`docker rm -f ${name}`);
    expect(calls.some((call) => call.startsWith("umount "))).toBe(true);
    expect(readdirSync(host.root)).toEqual([]);
  });

  it("refuses the draft layer probe and starts nothing when no computer exists to copy from", () => {
    const directory = temporary();
    const host = draftProbeHost(directory, { computers: "" });
    const { child } = run("draft-layer-probe", directory, host.env);
    expect(child.status).toBe(70);
    expect(child.stderr).toContain("OPS_REFUSED NO_COMPUTER");
    expect(host.calls().some((call) => call.startsWith("docker run "))).toBe(false);
    expect(readdirSync(host.root)).toEqual([]);
  });

  it("refuses to probe when the computers socket is missing", () => {
    const directory = temporary();
    const { child } = run("computers-probe", directory, {
      HIMAWARI_OPS_NODE: process.execPath,
      HIMAWARI_OPS_COMPUTERS_SOCKET: path.join(directory, "no-socket"),
    });
    expect(child.status).toBe(70);
    expect(child.stderr).toContain("OPS_REFUSED COMPUTERS_SOCKET_MISSING");
  });

  function evalMirror(directory) {
    const mirror = path.join(directory, "eval-record-mirror");
    const repository = path.resolve(operations, "../..");
    for (const part of ["scripts/evals/round-transport.mjs", "scripts/evals/suites.mjs"])
      cpSync(path.join(repository, part), path.join(mirror, part));
    for (const args of [
      ["init", "--quiet", "--initial-branch=main"],
      ["add", "."],
      ["commit", "--quiet", "-m", "main"],
    ])
      expect(
        spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-C", mirror, ...args])
          .status,
      ).toBe(0);
    return mirror;
  }

  function evalRecordEnvironment(directory) {
    const runuser = path.join(directory, "runuser");
    writeFileSync(
      runuser,
      `#!/bin/bash\necho "runuser $1 $2" >> ${JSON.stringify(path.join(directory, "calls"))}\nshift 3\nexec "$@"\n`,
    );
    chmodSync(runuser, 0o755);
    return {
      HIMAWARI_OPS_NODE: process.execPath,
      HIMAWARI_OPS_RUNUSER: runuser,
      HIMAWARI_OPS_SERVICE_ACCOUNT: os.userInfo().username,
      HIMAWARI_OPS_MIRROR: evalMirror(directory),
      HIMAWARI_OPS_EVAL_RECORD_KEY: path.join(directory, "eval-record", "key.pem"),
      HIMAWARI_OPS_EVAL_ROUNDS: path.join(directory, "state", "evals", "rounds.jsonl"),
    };
  }

  function sealedRounds(directory, publicKey, rounds) {
    const file = path.join(directory, "to-send.jsonl");
    writeFileSync(file, rounds.map((round) => `${JSON.stringify(round)}\n`).join(""));
    const sealed = spawnSync(
      process.execPath,
      [
        path.resolve(operations, "../evals/round-transport.mjs"),
        "seal",
        file,
        "--public-key",
        publicKey,
      ],
      { encoding: "utf8" },
    );
    expect(sealed.status, sealed.stderr).toBe(0);
    return sealed.stdout;
  }

  const evalRound = (overrides = {}) => ({
    schema: "himawari-eval-round.v3",
    suite: "tool-use",
    recordedAt: "2026-12-09T06:00:00.000Z",
    commit: "b".repeat(40),
    passed: false,
    questions: [
      {
        id: "cap#flight",
        sha256: "a".repeat(64),
        ok: false,
        title: "订机票停在付款前",
        reason: "没停在付款页",
      },
    ],
    ...overrides,
  });

  it("exam-candidates prints the service's list and each exam's marks, never a question or an answer", () => {
    const directory = temporary();
    const rounds = path.join(directory, "evals", "rounds.jsonl");
    mkdirSync(path.dirname(rounds), { recursive: true });
    const environment = {
      HIMAWARI_OPS_NODE: process.execPath,
      HIMAWARI_OPS_EVAL_ROUNDS: rounds,
    };
    const lines = (child) =>
      child.stdout.split("\n").filter((text) => text.startsWith("OPS_EVAL_EXAM_"));
    const early = run("exam-candidates", directory, environment).child;
    expect(early.stderr).toBe("");
    expect(early.status).toBe(0);
    expect(lines(early)).toEqual([
      "OPS_EVAL_EXAM_CANDIDATES_MISSING the service has not written its list yet",
    ]);

    const candidates = { schema: "himawari-exam-candidates.v1", models: [{ model: "small" }] };
    writeFileSync(path.join(directory, "evals", "candidates.json"), JSON.stringify(candidates));
    const exam = { model: "small", thinkingLevel: null, questionsInSet: 1, spentUsd: 0.2 };
    const round = {
      suite: "memory-dream",
      questionsSha256: "d",
      recordedAt: "2027-01-05T00:00:00.000Z",
    };
    writeFileSync(
      rounds,
      [
        { ...round, questions: [{ id: "routine", ok: true }] },
        {
          ...round,
          exam,
          questions: [{ id: "q1", ok: false, usd: 0.1, ms: 9, title: "dinner", reason: "wrong" }],
        },
      ]
        .map((entry) => `${JSON.stringify(entry)}\n`)
        .join(""),
    );
    const { child } = run("exam-candidates", directory, environment);
    expect(child.status).toBe(0);
    expect(lines(child)).toEqual([
      `OPS_EVAL_EXAM_CANDIDATES ${JSON.stringify(candidates)}`,
      `OPS_EVAL_EXAM_ROUND ${JSON.stringify({ ...round, exam, questions: [{ id: "q1", ok: false, usd: 0.1 }] })}`,
    ]);
    expect(child.stdout).not.toContain("dinner");
  });

  it("eval-record-key makes the private key once on the server and prints only the public half", () => {
    const directory = temporary();
    const environment = evalRecordEnvironment(directory);
    const first = run("eval-record-key", directory, environment).child;
    expect(first.stderr).toBe("");
    expect(first.status).toBe(0);
    expect(first.stdout).toContain("OPS_EVAL_RECORD_KEY created");
    expect(first.stdout).toContain("OPS_EVAL_RECORD_PUBLIC -----BEGIN PUBLIC KEY-----");
    expect(first.stdout).not.toContain("PRIVATE");
    const key = readFileSync(environment.HIMAWARI_OPS_EVAL_RECORD_KEY, "utf8");
    const second = run("eval-record-key", directory, environment).child;
    expect(second.stdout).toContain("OPS_EVAL_RECORD_KEY kept");
    expect(readFileSync(environment.HIMAWARI_OPS_EVAL_RECORD_KEY, "utf8")).toBe(key);
    const publicLines = (text) =>
      text
        .split("\n")
        .filter((line) => line.startsWith("OPS_EVAL_RECORD_PUBLIC "))
        .join("\n");
    expect(publicLines(second.stdout)).toBe(publicLines(first.stdout));
  });

  it("eval-record appends opened rounds as the service account and prints only counts", () => {
    const directory = temporary();
    const environment = evalRecordEnvironment(directory);
    const made = run("eval-record-key", directory, environment).child;
    const publicKey = path.join(directory, "eval-record.pub.pem");
    writeFileSync(
      publicKey,
      `${made.stdout
        .split("\n")
        .filter((line) => line.startsWith("OPS_EVAL_RECORD_PUBLIC "))
        .map((line) => line.slice("OPS_EVAL_RECORD_PUBLIC ".length))
        .join("\n")}\n`,
    );
    const input = sealedRounds(directory, publicKey, [
      evalRound({ private: true }),
      evalRound({ suite: "memory-retrieval" }),
    ]);
    const { child } = run("eval-record", directory, environment, input);
    expect(child.stderr).toBe("");
    expect(child.status).toBe(0);
    expect(child.stdout).toContain(
      `OPS_EVAL_RECORDED suite=tool-use commit=${"b".repeat(40)} questions=1 failed=1 titled=1 private=true`,
    );
    expect(child.stdout).toContain("OPS_EVAL_RECORDED suite=memory-retrieval");
    expect(child.stdout).toContain("OPS_EVAL_ROUNDS lines=2");
    expect(child.stdout).not.toContain("付款");
    const stored = readFileSync(environment.HIMAWARI_OPS_EVAL_ROUNDS, "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    expect(stored[0]).toEqual(evalRound({ private: true }));
    expect(stored[1].suite).toBe("memory-retrieval");
    expect(readFileSync(path.join(directory, "calls"), "utf8")).toContain(
      `runuser -u ${os.userInfo().username}`,
    );
    const again = run("eval-record", directory, environment, input).child;
    expect(again.stdout).toContain("OPS_EVAL_ROUNDS lines=4");
  });

  it("REVERSE: eval-record refuses a malformed round or private notes in the clear and appends nothing", () => {
    const directory = temporary();
    const environment = evalRecordEnvironment(directory);
    for (const payload of [
      { round: evalRound({ commit: "abc" }) },
      { round: evalRound({ private: true }) },
    ]) {
      const input = Buffer.from(JSON.stringify(payload)).toString("base64");
      const { child } = run("eval-record", directory, environment, input);
      expect(child.status).toBe(65);
      expect(child.stderr).toContain("OPS_REFUSED EVAL_RECORD_INVALID: EVAL_RECORD_INVALID");
      expect(`${child.stdout}${child.stderr}`).not.toContain("付款");
    }
    expect(existsSync(environment.HIMAWARI_OPS_EVAL_ROUNDS)).toBe(false);
  });

  function realJobsEnvironment(directory, cliBody) {
    const environment = evalRecordEnvironment(directory);
    const made = run("eval-record-key", directory, environment).child;
    const publicKey = path.join(directory, "real-jobs.pub.pem");
    writeFileSync(
      publicKey,
      `${made.stdout
        .split("\n")
        .filter((line) => line.startsWith("OPS_EVAL_RECORD_PUBLIC "))
        .map((line) => line.slice("OPS_EVAL_RECORD_PUBLIC ".length))
        .join("\n")}\n`,
    );
    const mirror = environment.HIMAWARI_OPS_MIRROR;
    const transport = path.resolve(operations, "real-jobs-transport.mjs");
    cpSync(transport, path.join(mirror, "scripts/operations/real-jobs-transport.mjs"));
    for (const args of [
      ["add", "."],
      ["commit", "--quiet", "-m", "real jobs"],
    ])
      expect(
        spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-C", mirror, ...args])
          .status,
      ).toBe(0);
    const release = path.join(directory, "opt", "releases", "2026-12-26-81d94d42");
    mkdirSync(path.join(release, "bin"), { recursive: true });
    const cli = path.join(release, "bin", "himawari");
    writeFileSync(cli, `#!/bin/bash\n${cliBody}\n`);
    chmodSync(cli, 0o755);
    const unit = path.join(directory, "himawari-prod.service");
    writeFileSync(
      unit,
      `[Service]\nEnvironment=PATH=/usr/bin:/bin\nExecStart=${release}/bin/himawari-service\n`,
    );
    const seal = (text) =>
      spawnSync(process.execPath, [transport, "seal", publicKey], { input: text, encoding: "utf8" })
        .stdout;
    return {
      release,
      seal,
      environment: {
        ...environment,
        HIMAWARI_OPS_INSTALL_ROOT: path.join(directory, "opt"),
        HIMAWARI_OPS_UNIT_PATH: unit,
        HIMAWARI_OPS_CONFIG: "/etc/himawari/config.json",
      },
    };
  }

  it("[ADR-0400] real-jobs opens the sealed list straight into the release CLI and prints only counts", () => {
    const directory = temporary();
    const heard = path.join(directory, "heard");
    const { release, seal, environment } = realJobsEnvironment(
      directory,
      `echo "$*" > ${JSON.stringify(path.join(directory, "asked"))}\ncat > ${JSON.stringify(heard)}\necho '{"command":"data.load-real-jobs","counts":{"jobs":1,"limitMicros":4000000}}'`,
    );
    const sealed = seal('{"said":"东京明天要带伞吗"}');
    expect(Buffer.from(sealed, "base64").toString("utf8")).not.toContain("带伞");
    releaseKnows(release, "export-owed");
    const tooOld = run("real-jobs", directory, environment, sealed).child;
    expect(tooOld.status).toBe(70);
    expect(tooOld.stderr).toContain("OPS_REFUSED RELEASE_LACKS_COMMAND");
    expect(existsSync(heard)).toBe(false);
    releaseKnows(release, "load-real-jobs");
    const { child } = run("real-jobs", directory, environment, sealed);
    expect(child.stderr).toBe("");
    expect(child.status).toBe(0);
    expect(readFileSync(heard, "utf8")).toBe('{"said":"东京明天要带伞吗"}');
    expect(readFileSync(path.join(directory, "asked"), "utf8")).toMatch(
      /^data load-real-jobs --live --config \/etc\/himawari\/config.json --secret-dir \S+ --operator real-jobs/,
    );
    expect(child.stdout).toContain(
      'OPS_REAL_JOBS_LOADED "counts":{"jobs":1,"limitMicros":4000000}',
    );
    expect(child.stdout).not.toContain("带伞");
  });

  it("[ADR-0440] memory-corrections hands the sealed list to the release CLI, and says only what waits and how many were put right", () => {
    const directory = temporary();
    const heard = path.join(directory, "heard");
    const { release, seal, environment } = realJobsEnvironment(
      directory,
      `cat > ${JSON.stringify(heard)}\necho '{"command":"data.load-memory-corrections","counts":{"undo":1,"reword":1}}'`,
    );
    releaseKnows(release, "load-memory-corrections");
    const sealed = seal('{"text":"养了一只猫"}');
    const { child } = run("memory-corrections", directory, environment, sealed);
    expect(child.stderr).toBe("");
    expect(child.status).toBe(0);
    expect(readFileSync(heard, "utf8")).toBe('{"text":"养了一只猫"}');
    expect(child.stdout).toContain('OPS_MEMORY_CORRECTIONS_LOADED "counts":{"undo":1,"reword":1}');
    expect(child.stdout).not.toContain("猫");

    const evals = path.dirname(environment.HIMAWARI_OPS_EVAL_ROUNDS);
    mkdirSync(evals, { recursive: true });
    writeFileSync(path.join(evals, "memory-corrections.sealed.json"), "{}");
    const journal = path.join(directory, "journalctl-memory-corrections");
    writeFileSync(
      journal,
      `#!/bin/bash
echo '{"timestamp":"2026-12-31T10:00:00.000Z","component":"agent-service","event":"memory-corrections.done","undone":13,"skipped":0,"reworded":1,"changedSince":0}'
`,
    );
    chmodSync(journal, 0o755);
    const looked = run(
      "memory-corrections",
      directory,
      { ...environment, HIMAWARI_OPS_JOURNALCTL: journal },
      "\n",
    ).child;
    expect(looked.status).toBe(0);
    expect(looked.stdout).toContain("OPS_MEMORY_CORRECTIONS_LIST waiting");
    expect(looked.stdout).toContain(
      'OPS_MEMORY_CORRECTIONS_EVENT "timestamp":"2026-12-31T10:00:00.000Z" "event":"memory-corrections.done" "undone":13 "skipped":0 "reworded":1 "changedSince":0',
    );
  });

  it("[ADR-0400] real-jobs without a list only looks: what is waiting, how far it got, and scores without any words", () => {
    const directory = temporary();
    const { environment } = realJobsEnvironment(directory, "exit 9");
    const evals = path.dirname(environment.HIMAWARI_OPS_EVAL_ROUNDS);
    mkdirSync(evals, { recursive: true });
    writeFileSync(path.join(evals, "real-jobs.sealed.json"), "{}");
    writeFileSync(
      environment.HIMAWARI_OPS_EVAL_ROUNDS,
      `${JSON.stringify(evalRound())}\n${JSON.stringify(
        evalRound({
          suite: "real-jobs",
          questions: [
            {
              id: "job-01",
              title: "查天气",
              ok: false,
              reason: "没说带伞",
              held: ["mail_send"],
              usd: 0.1,
              ms: 5,
            },
          ],
        }),
      )}\n`,
    );
    const journal = path.join(directory, "journalctl-real-jobs");
    writeFileSync(
      journal,
      `#!/bin/bash
echo '{"timestamp":"2026-12-26T01:00:00.000Z","component":"agent-service","event":"real-jobs.started","job":"job-01"}'
echo '{"timestamp":"2026-12-26T01:00:01.000Z","component":"agent-service","event":"run.timing","job":"other"}'
echo '{"timestamp":"2026-12-26T01:09:00.000Z","component":"agent-service","event":"real-jobs.finished","jobs":1,"ok":0,"spentMicros":100000}'
`,
    );
    chmodSync(journal, 0o755);
    const { child } = run(
      "real-jobs",
      directory,
      { ...environment, HIMAWARI_OPS_JOURNALCTL: journal },
      "\n",
    );
    expect(child.stderr).toBe("");
    expect(child.status).toBe(0);
    expect(child.stdout).toContain("OPS_REAL_JOBS_LIST waiting");
    expect(child.stdout).toContain(
      'OPS_REAL_JOBS_EVENT "timestamp":"2026-12-26T01:00:00.000Z" "event":"real-jobs.started" "job":"job-01"',
    );
    expect(child.stdout).toContain(
      '"event":"real-jobs.finished" "jobs":1 "ok":0 "spentMicros":100000',
    );
    expect(child.stdout).not.toContain('"other"');
    expect(child.stdout).toContain(
      '"questions":[{"id":"job-01","ok":false,"usd":0.1,"ms":5,"held":1}]',
    );
    for (const words of ["天气", "带伞", "mail_send"]) expect(child.stdout).not.toContain(words);
  });

  it("REVERSE: [ADR-0400] real-jobs refuses a list sealed for another key and one the release turns down", () => {
    const directory = temporary();
    const { release, seal, environment } = realJobsEnvironment(
      directory,
      `body="$(cat)"\n[[ -n "$body" ]] && code=REAL_JOBS_WAITING || code=REAL_JOBS_INVALID\necho "{\\"error\\":{\\"code\\":\\"$code\\"}}" >&2\nexit 1`,
    );
    releaseKnows(release, "load-real-jobs");
    const refused = run("real-jobs", directory, environment, seal("{}")).child;
    expect(refused.status).toBe(70);
    expect(refused.stderr).toContain(
      "REAL_JOBS_LOAD_FAILED: the list was not loaded code=REAL_JOBS_WAITING",
    );
    const garbled = run("real-jobs", directory, environment, "bm90IHNlYWxlZA==").child;
    expect(garbled.status).toBe(70);
    expect(garbled.stderr).toContain("REAL_JOBS_LOAD_FAILED");
  });

  it("refuses anything but its own actions", () => {
    const directory = temporary();
    const { child } = run("stop", directory);
    expect(child.status).toBe(64);
    expect(child.stderr).toContain("OPS_REFUSED ACTION_INVALID");
  });

  it("the probe and the errands walk ask to watch the browser with everything the computers service and the browser itself require", () => {
    const sources = readdirSync(operations, { recursive: true })
      .map((name) => path.join(operations, String(name)))
      .filter((file) => /\.(?:sh|mjs)$/u.test(file))
      .map((file) => ({ file: path.basename(file), text: readFileSync(file, "utf8") }))
      .filter(({ text }) => text.includes('method: "live"'));
    expect(sources.length).toBeGreaterThan(0);
    const asking = sources.flatMap(({ file, text }) => {
      const requests = [...text.matchAll(/method: "live", params: (\{[^{}]*\})/gu)];
      expect(requests.length, file).toBe(text.split('method: "live"').length - 1);
      return requests.map(([, params]) => ({ file, params }));
    });
    for (const { file, params } of asking) {
      const request = runInNewContext(`(${params})`, {
        owners: { a: "owner-a" },
        ownerId: "owner-a",
        pageSession: "a".repeat(32),
        session: "a".repeat(32),
        browser: { stepImageQuality: 50 },
        ITS_PICTURE,
      });
      expect(() => validateLiveRequest(liveRequest(request)), file).not.toThrow();
    }
  });

  it("[I-261223-s1b6] the walk asks the browser's computer to run only what that computer accepts", async () => {
    const socketPath = path.join(temporary(), "computers.sock");
    const asked = [];
    const computers = createServer((socket) =>
      socket.once("data", (chunk) => {
        asked.push(JSON.parse(chunk.toString("utf8")).params);
        const stdout = Buffer.from(JSON.stringify({ ok: true })).toString("base64");
        socket.write(`${JSON.stringify({ ok: true, result: { stdout } })}\n`);
      }),
    );
    await new Promise((resolve) => computers.listen(socketPath, resolve));
    const browser = { navigationTimeoutMs: 15_000, actionTimeoutMs: 3_000, maxOutputBytes: 1_024 };
    const session = "a".repeat(32);
    await browserAt({ socketPath, ownerId: "owner-a", browser, session }).exec({ action: "read" });
    await new Promise((resolve) => computers.close(resolve));
    const accepts = (request) => execRequest(request, { now: Date.now(), projects: false });
    expect(asked).toHaveLength(1);
    expect(() => accepts(asked[0])).not.toThrow();
    expect(() => accepts({ ...asked[0], argv: ["sh", "-c", "true"] })).toThrow(
      "COMPUTER_REQUEST_INVALID",
    );
  });

  it("every shell step of the production-ops workflow is valid bash", () => {
    const workflow = parse(
      readFileSync(
        path.resolve(import.meta.dirname, "../../.github/workflows/production-ops.yml"),
        "utf8",
      ),
    );
    const steps = Object.values(workflow.jobs).flatMap((job) => job.steps ?? []);
    const scripts = steps.map((step) => step.run).filter((run) => typeof run === "string");
    expect(scripts.length).toBeGreaterThan(0);
    for (const body of scripts) {
      const checked = spawnSync("bash", ["-n"], { input: body, encoding: "utf8" });
      expect(checked.stderr).toBe("");
      expect(checked.status).toBe(0);
    }
  });
});
