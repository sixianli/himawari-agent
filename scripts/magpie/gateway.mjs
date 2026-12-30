#!/usr/bin/env node
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import http from "node:http";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  cacheRead,
  cacheWrite,
  explicitCacheDirectory,
  nextRetryDelay,
  parseRetryAfter,
  processBudget,
  retryableStatus,
} from "../ci/verified-download.mjs";

const GATEWAY_LOCK_PATH = join(dirname(fileURLToPath(import.meta.url)), "gateway-lock.json");
const GATEWAY_FEED_URL = "https://usemagpie.ai/api/latest";
const GATEWAY_PLATFORMS = ["linux-amd64", "linux-arm64", "darwin-amd64", "darwin-arm64"];
const GATEWAY_KEPT_ENV = [
  "PATH",
  "LANG",
  "LC_ALL",
  "LC_CTYPE",
  "TERM",
  "TMPDIR",
  "TZ",
  "HTTPS_PROXY",
  "https_proxy",
  "HTTP_PROXY",
  "http_proxy",
  "NO_PROXY",
  "no_proxy",
  "NODE_EXTRA_CA_CERTS",
  "SSL_CERT_FILE",
  "SSL_CERT_DIR",
];

function readGatewayLock() {
  return JSON.parse(readFileSync(GATEWAY_LOCK_PATH, "utf8"));
}

export function platformKey(platform = process.platform, arch = process.arch) {
  const os = { linux: "linux", darwin: "darwin" }[platform];
  const cpu = { x64: "amd64", arm64: "arm64" }[arch];
  if (!os || !cpu) throw new Error(`GATEWAY_PLATFORM_UNSUPPORTED ${platform}-${arch}`);
  return `${os}-${cpu}`;
}

function sha256File(path) {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

function sleepSync(milliseconds) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, milliseconds);
}

const transientCurlExits = new Set([5, 6, 7, 18, 28, 35, 52, 55, 56]);

function curlDownload(url, target) {
  for (let attempt = 1; ; attempt += 1) {
    const result = spawnSync(
      "curl",
      ["-sSL", "--max-time", "300", "-D", "-", "-o", target, "-w", "%{http_code}", url],
      { encoding: "utf8", timeout: 330000 },
    );
    if (result.error?.code === "ENOENT" || result.error?.code === "EACCES")
      throw new Error(`GATEWAY_DOWNLOAD_FAILED ${url} (${result.error.message})`);
    const status = Number((result.stdout ?? "").trim().slice(-3));
    if (result.status === 0 && status >= 200 && status < 300) return;
    const network = result.status !== 0;
    const retryable =
      status >= 400 ? retryableStatus(status) : network && transientCurlExits.has(result.status);
    const reason = network
      ? `${(result.stderr ?? result.error?.message ?? "").trim() || `curl 退出码 ${result.status}`}${status ? ` (HTTP ${status})` : ""}`
      : `HTTP ${status}`;
    const header = /^retry-after:\s*(.+)$/im.exec(result.stdout ?? "");
    const delay = retryable
      ? nextRetryDelay(attempt, processBudget.waitedMs, {
          retryAfterMs: parseRetryAfter(header?.[1]),
        })
      : null;
    rmSync(target, { force: true });
    if (delay === null)
      throw new Error(`GATEWAY_DOWNLOAD_FAILED ${url} 第 ${attempt} 次 (${reason})`);
    console.error(
      `GATEWAY_DOWNLOAD_RETRY ${url} 第 ${attempt} 次 (${reason})，${Math.round(delay / 1000)} 秒后重试`,
    );
    processBudget.waitedMs += delay;
    sleepSync(delay);
  }
}

export function installGateway() {
  const lock = readGatewayLock();
  const asset = lock.magpie.assets[platformKey()];
  const digest = createHash("sha256").update(JSON.stringify(lock)).digest("hex").slice(0, 12);
  const prefix = join(homedir(), ".cache", `himawari-magpie-${lock.magpie.version}-${digest}`);
  const cacheDirectory = explicitCacheDirectory();
  mkdirSync(prefix, { recursive: true });
  const binary = join(prefix, "magpie");
  if (!existsSync(binary) || sha256File(binary) !== asset.sha256) {
    rmSync(binary, { force: true });
    const partial = `${binary}.download`;
    rmSync(partial, { force: true });
    const cached = cacheRead(cacheDirectory, asset.sha256);
    if (cached) writeFileSync(partial, cached, { flag: "wx" });
    else curlDownload(asset.url, partial);
    const got = sha256File(partial);
    if (got !== asset.sha256) {
      rmSync(partial, { force: true });
      throw new Error(`GATEWAY_INTEGRITY_MISMATCH magpie expected=${asset.sha256} got=${got}`);
    }
    if (!cached) cacheWrite(cacheDirectory, asset.sha256, readFileSync(partial));
    chmodSync(partial, 0o555);
    renameSync(partial, binary);
  }
  const cacheDir = join(prefix, "cache");
  mkdirSync(cacheDir, { recursive: true });
  return { binary, binarySha256: asset.sha256, cacheDir, version: lock.magpie.version };
}

function gatewayEnv({ root, cacheDir, port }) {
  const kept = Object.fromEntries(
    GATEWAY_KEPT_ENV.filter((name) => process.env[name] !== undefined).map((name) => [
      name,
      process.env[name],
    ]),
  );
  return {
    ...kept,
    HOME: join(root, "home"),
    XDG_CONFIG_HOME: join(root, "config"),
    XDG_DATA_HOME: join(root, "data"),
    XDG_STATE_HOME: join(root, "state"),
    XDG_CACHE_HOME: cacheDir,
    DO_NOT_TRACK: "1",
    MAGPIE_NO_STATS: "1",
    NODE_USE_ENV_PROXY: "1",
    MAGPIE_ADDR: `127.0.0.1:${port}`,
  };
}

export function magpie(binary, args, env) {
  const result = spawnSync(binary, args, {
    env,
    encoding: "utf8",
    input: "",
    timeout: 180000,
    maxBuffer: 1 << 26,
  });
  if (result.status !== 0) {
    const text = `${result.stdout ?? ""}${result.stderr ?? ""}`
      .trim()
      .split("\n")
      .slice(-3)
      .join(" | ");
    throw new Error(`GATEWAY_COMMAND_FAILED magpie ${args.join(" ")}: ${text}`);
  }
  return result.stdout;
}

function freePort() {
  return new Promise((resolvePort, reject) => {
    const server = http.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolvePort(port));
    });
  });
}

function modelsStatus(port) {
  return new Promise((resolveGet) => {
    const request = http.get(
      `http://127.0.0.1:${port}/v1/models`,
      { timeout: 2000 },
      (response) => {
        response.resume();
        resolveGet(response.statusCode);
      },
    );
    request.on("timeout", () => request.destroy());
    request.on("error", () => resolveGet(0));
  });
}

async function waitForGateway(port, child, failed, timeoutMs = 60000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (child.exitCode !== null || failed()) return false;
    if ((await modelsStatus(port)) === 200) return true;
    await new Promise((resolveWait) => setTimeout(resolveWait, 250));
  }
  return false;
}

const runningGateways = new Set();

function killGateway(child) {
  runningGateways.delete(child);
  try {
    process.kill(-child.pid, "SIGKILL");
  } catch {}
}

export function stopAllGateways() {
  for (const child of [...runningGateways]) killGateway(child);
}

export async function startGateway({ install, root }) {
  for (const dir of ["home", "config", "data", "state"])
    mkdirSync(join(root, dir), { recursive: true });
  const port = await freePort();
  const env = gatewayEnv({ root, cacheDir: install.cacheDir, port });
  let child = null;
  const stop = () => {
    if (!child) return;
    killGateway(child);
    child = null;
  };
  const serve = async () => {
    child = spawn(install.binary, ["serve"], {
      env,
      stdio: ["ignore", "ignore", "pipe"],
      detached: true,
    });
    runningGateways.add(child);
    let stderr = "";
    let spawnError = null;
    child.on("error", (error) => {
      spawnError = error.message;
    });
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk) => {
      stderr = `${stderr}${chunk}`.slice(-4000);
    });
    if (!(await waitForGateway(port, child, () => spawnError !== null))) {
      stop();
      throw new Error(
        `GATEWAY_START_FAILED ${spawnError ?? stderr.trim().split("\n").slice(-2).join(" | ")}`,
      );
    }
  };
  return { port, env, baseURL: `http://127.0.0.1:${port}/v1`, serve, stop };
}

function upgrade() {
  const feed = spawnSync("curl", ["-fsSL", GATEWAY_FEED_URL], {
    encoding: "utf8",
    timeout: 300000,
  });
  if (feed.status !== 0)
    throw new Error(`GATEWAY_FEED_FAILED ${(feed.stderr ?? feed.error?.message ?? "").trim()}`);
  const release = JSON.parse(feed.stdout);
  if (!/^\d+\.\d+\.\d+$/.test(release?.version ?? ""))
    throw new Error("GATEWAY_FEED_INCOMPLETE version");
  const assets = {};
  for (const key of GATEWAY_PLATFORMS) {
    const asset = release?.assets?.[`magpie-cli-${key}`];
    if (!asset?.url || !/^[0-9a-f]{64}$/.test(asset.sha256 ?? ""))
      throw new Error(`GATEWAY_FEED_INCOMPLETE magpie-cli-${key}`);
    assets[key] = { url: asset.url, sha256: asset.sha256 };
  }
  writeFileSync(
    GATEWAY_LOCK_PATH,
    `${JSON.stringify({ magpie: { version: release.version, assets } }, null, 2)}\n`,
  );
  console.log(`GATEWAY_LOCK magpie=${release.version}`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    if (process.argv[2] !== "upgrade") throw new Error("usage: gateway.mjs upgrade");
    upgrade();
  } catch (error) {
    console.error(error.message);
    process.exitCode = 2;
  }
}
