#!/usr/bin/env node
import { spawn } from "node:child_process";
import { mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const LOCAL_ADDRESSES = "localhost,127.0.0.1,::1";

function proxyOf(environment) {
  const raw = environment["HTTPS_PROXY"] || environment["HTTP_PROXY"];
  if (!raw) return undefined;
  const url = new URL(raw);
  const [username, password] = [url.username, url.password].map((part) => decodeURIComponent(part));
  return { server: `${url.protocol}//${url.host}`, username, password, bypass: LOCAL_ADDRESSES };
}

export function browserConfig(environment) {
  const proxy = proxyOf(environment);
  return {
    browser: {
      browserName: "chromium",
      isolated: true,
      launchOptions: {
        headless: true,
        chromiumSandbox: false,
        executablePath: environment["HIMAWARI_BROWSER_EXECUTABLE"],
        args: ["--disable-dev-shm-usage"],
        ...(proxy ? { proxy } : {}),
      },
    },
    outputDir: path.join(tmpdir(), "browser"),
  };
}

function main() {
  const folder = mkdtempSync(path.join(tmpdir(), "browser-config-"));
  const config = path.join(folder, "config.json");
  writeFileSync(config, JSON.stringify(browserConfig(process.env)), { mode: 0o600 });
  const server = path.join(
    path.dirname(realpathSync(fileURLToPath(import.meta.url))),
    "node_modules/@playwright/mcp/cli.js",
  );
  const child = spawn(process.execPath, [server, "--config", config], { stdio: "inherit" });
  for (const signal of ["SIGTERM", "SIGINT"]) process.on(signal, () => child.kill(signal));
  child.on("exit", (code) => process.exit(code ?? 1));
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) main();
