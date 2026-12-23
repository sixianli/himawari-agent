import { execFileSync, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { Server as SocketServer } from "node:net";
import path from "node:path";
import { testTemporaryRoot } from "@himawari-agent/testing/temporary-root";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { serveUserComputers } from "../../packages/runtime-sandbox/src/user-computer/protocol.ts";
import { chromiumEnv, PROGRAM } from "../fixtures/browser-tool-harness.ts";

const MARGIN_MS = 120_000;
const COMPARE = path.resolve(import.meta.dirname, "../../scripts/operations/browser-compare.mjs");
const LIMITS = {
  maxOutputBytes: 8_388_608,
  maxTextChars: 20_000,
  stepImageQuality: 30,
  navigationTimeoutMs: 15_000,
  actionTimeoutMs: 3_000,
  settleMs: 300,
  slowAfterMs: 5_000,
  reopenAfterMs: 2_000,
  giveUpAfterMs: 4_000,
};

let directory = "";
let pages: Server;
let computers: SocketServer;
let environment: Record<string, string> = {};
const agents = new Map<string, Set<string>>();

async function program(file: string, body: string) {
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, `#!/bin/sh\n${body}\n`);
  await chmod(file, 0o755);
}

beforeAll(async () => {
  directory = await mkdtemp(path.join(testTemporaryRoot(), "browser-compare-"));
  const chromium = chromiumEnv() as Record<string, string>;
  const real = chromium["HIMAWARI_BROWSER_EXECUTABLE"] ?? "";
  await program(path.join(directory, "bin/himawari-browser"), `exec node ${PROGRAM} "$@"`);
  await program(
    path.join(directory, "package/opt/google/chrome/chrome"),
    `[ "$1" = --version ] && { echo "Genuine 1.2.3"; exit; }\nexec ${real || "chromium"} "$@" --user-agent=genuine`,
  );
  await mkdir(path.join(directory, "package/DEBIAN"), { recursive: true });
  await writeFile(
    path.join(directory, "package/DEBIAN/control"),
    "Package: genuine\nVersion: 1\nArchitecture: all\nMaintainer: test\nDescription: test\n",
  );
  execFileSync("dpkg-deb", ["-b", path.join(directory, "package"), path.join(directory, "it.deb")]);
  await mkdir(path.join(directory, "home"));
  pages = createServer((request, response) => {
    const { hostname } = new URL(request.url ?? "/", "http://none.invalid");
    const known = agents.get(hostname) ?? new Set();
    known.add(request.headers["user-agent"] === "genuine" ? "genuine" : "other");
    agents.set(hostname, known);
    const only = hostname === "picky.invalid" && request.headers["user-agent"] !== "genuine";
    response.writeHead(only ? 403 : 200, { "content-type": "text/html" });
    response.end(`<!doctype html><title>${hostname}</title><p>words</p>`);
  });
  await new Promise<void>((resolve) => pages.listen(0, "127.0.0.1", resolve));
  const address = pages.address();
  const proxy = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
  environment = {
    ...chromium,
    PATH: `${path.join(directory, "bin")}:${process.env["PATH"]}`,
    HOME: path.join(directory, "home"),
    HTTP_PROXY: proxy,
    HTTPS_PROXY: proxy,
  };
  computers = await serveUserComputers(
    {
      exec: ({ argv, stdin }: { argv: readonly string[]; stdin: Uint8Array }) =>
        new Promise((resolve) => {
          const child = spawn(argv[0] ?? "", argv.slice(1), { env: environment });
          const stdout: Buffer[] = [];
          child.stdout.on("data", (chunk: Buffer) => stdout.push(chunk));
          child.once("close", (code) =>
            resolve({
              exitCode: code ?? -1,
              stdout: Buffer.concat(stdout),
              stderr: Buffer.alloc(0),
              truncated: false,
            }),
          );
          child.stdin.on("error", () => undefined);
          child.stdin.end(stdin);
        }),
    } as never,
    path.join(directory, "computers.sock"),
  );
  await writeFile(path.join(directory, "limits.json"), JSON.stringify(LIMITS));
  await writeFile(
    path.join(directory, "last.json"),
    JSON.stringify({
      sites: [
        { url: "http://open.invalid/", source: "used" },
        { url: "http://picky.invalid/", source: "popular" },
      ],
    }),
  );
}, MARGIN_MS);

afterAll(async () => {
  await new Promise((resolve) => computers.close(resolve));
  pages.closeAllConnections();
  await new Promise((resolve) => pages.close(resolve));
  await rm(directory, { recursive: true, force: true });
}, MARGIN_MS);

const compare = (chromePackage: string) =>
  new Promise<{ status: number | null; output: string }>((resolve) => {
    const child = spawn(
      process.execPath,
      [
        COMPARE,
        ...["limits.json", "computers.sock", "last.json"].map((name) => path.join(directory, name)),
      ],
      { env: { PATH: process.env["PATH"] ?? "", HIMAWARI_OPS_CHROME_PACKAGE: chromePackage } },
    );
    let output = "";
    child.stdout.on("data", (chunk) => {
      output += chunk;
    });
    child.once("close", (status) => resolve({ status, output }));
  });

describe("comparing genuine Chrome with the installed browser", () => {
  it(
    "[ADR-0392] opens the same sites in both, says which answered, and leaves nothing behind",
    async () => {
      const { status, output } = await compare(`file://${path.join(directory, "it.deb")}`);
      expect(output).toContain("OPS_COMPARE_CHROME Genuine 1.2.3");
      expect(output).toMatch(
        /popular-2 .*"chromium":\{"phase":"refused".*"chrome":\{"phase":"shown"/u,
      );
      expect(output).toMatch(
        /RESULT \{"chromium":\{"sites":2,"shown":1.*"chrome":\{"sites":2,"shown":2/u,
      );
      expect(output).not.toContain(".invalid");
      expect(status).toBe(0);
      expect(agents.get("open.invalid")).toEqual(new Set(["genuine", "other"]));
      expect(existsSync(path.join(directory, "home/browser-compare"))).toBe(false);
    },
    MARGIN_MS,
  );

  it(
    "[ADR-0392][reverse] says it could not compare when genuine Chrome is not there",
    async () => {
      const { status, output } = await compare(`file://${path.join(directory, "none.deb")}`);
      expect(output).toContain("OPS_COMPARE_FAILED");
      expect(output).not.toContain("OPS_COMPARE_RESULT");
      expect(status).toBe(1);
    },
    MARGIN_MS,
  );
});
