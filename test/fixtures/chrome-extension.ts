import { createHash } from "node:crypto";
import { appendFileSync } from "node:fs";
import { chmod, cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { type BrowserContext, chromium, type Worker } from "@playwright/test";
import { chromiumExecutable } from "./browser-tool-harness.ts";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
export const CHROME_EXTENSION_SOURCE = path.join(ROOT, "clients", "chrome-extension");
export const CHROME_PAGE_SCRIPTS = path.join(
  ROOT,
  "packages",
  "runtime-sandbox",
  "computer-image",
  "browser-page-scripts.mjs",
);
export const CHROME_NATIVE_HOST = "win.siyi.himawari.chrome";

export function chromeExtensionId(manifest: { readonly key: string }): string {
  return createHash("sha256")
    .update(Buffer.from(manifest.key, "base64"))
    .digest("hex")
    .slice(0, 32)
    .replace(/[0-9a-f]/g, (digit) => String.fromCharCode(97 + Number.parseInt(digit, 16)));
}

export async function assembleChromeExtension(into: string): Promise<string> {
  await cp(CHROME_EXTENSION_SOURCE, into, { recursive: true });
  await cp(CHROME_PAGE_SCRIPTS, path.join(into, path.basename(CHROME_PAGE_SCRIPTS)));
  const manifest = JSON.parse(await readFile(path.join(into, "manifest.json"), "utf8")) as {
    key: string;
  };
  return chromeExtensionId(manifest);
}

const HOST_PROGRAM = `import { appendFileSync } from "node:fs";
import { request } from "node:http";
const [, , tokenUrl, steps] = process.argv;
const step = (name) => appendFileSync(steps, name + " " + Math.floor(Date.now() / 1000) + "\\n");
step("host-program");
let buffer = Buffer.alloc(0);
process.stdin.on("data", (chunk) => {
  buffer = Buffer.concat([buffer, chunk]);
  if (buffer.length < 4) return;
  const size = buffer.readUInt32LE(0);
  if (buffer.length < 4 + size) return;
  process.stdin.pause();
  step("host-asked");
  request(tokenUrl, { method: "POST" }, (response) => {
    let body = "";
    response.setEncoding("utf8");
    response.on("data", (part) => { body += part; });
    response.on("end", () => {
      step("host-answered-" + response.statusCode);
      const answer = Buffer.from(body, "utf8");
      const header = Buffer.alloc(4);
      header.writeUInt32LE(answer.length, 0);
      process.stdout.write(Buffer.concat([header, answer]), () => process.exit(0));
    });
  }).end();
});
`;

export interface MacChrome {
  readonly context: BrowserContext;
  readonly extensionId: string;
  readonly worker: Worker;
  readonly hostCalls: () => number;
  steps(): Promise<string>;
  tabs(): Promise<readonly { url: string; grouped: boolean }[]>;
  close(): Promise<void>;
}

export async function launchMacChrome(options: {
  readonly origin: string;
  readonly token: () => Promise<string>;
  readonly pageProxy: string;
}): Promise<MacChrome> {
  const root = await mkdtemp(path.join(tmpdir(), "himawari-mac-chrome-"));
  const extension = path.join(root, "extension");
  const profile = path.join(root, "profile");
  const steps = path.join(root, "steps.log");
  const launchedAt = Math.floor(Date.now() / 1000);
  const step = (name: string) =>
    appendFileSync(steps, `${name} ${Math.floor(Date.now() / 1000)}\n`);
  const extensionId = await assembleChromeExtension(extension);
  let calls = 0;
  const tokens: Server = createServer((request, response) => {
    if (request.method !== "POST") {
      response.writeHead(405).end();
      return;
    }
    calls += 1;
    options
      .token()
      .then((token) => {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({ origin: options.origin, token }));
      })
      .catch((error: unknown) => {
        response.writeHead(500).end(String(error));
      });
  });
  await new Promise<void>((resolve) => tokens.listen(0, "127.0.0.1", resolve));
  const address = tokens.address();
  const tokenUrl = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}/`;
  const program = path.join(root, "host.mjs");
  await writeFile(program, HOST_PROGRAM);
  const launcher = path.join(root, "host.sh");
  await writeFile(
    launcher,
    `#!/bin/sh\necho "host-shell $(date +%s)" >> "${steps}"\nexec "${process.execPath}" "${program}" "${tokenUrl}" "${steps}"\n`,
  );
  await chmod(launcher, 0o755);
  await mkdir(path.join(profile, "NativeMessagingHosts"), { recursive: true });
  await writeFile(
    path.join(profile, "NativeMessagingHosts", `${CHROME_NATIVE_HOST}.json`),
    JSON.stringify({
      name: CHROME_NATIVE_HOST,
      description: "Himawari",
      path: launcher,
      type: "stdio",
      allowed_origins: [`chrome-extension://${extensionId}/`],
    }),
  );
  const executable = chromiumExecutable();
  const context = await chromium.launchPersistentContext(profile, {
    executablePath: executable,
    headless: false,
    viewport: { width: 1000, height: 700 },
    args: [
      "--headless=new",
      `--disable-extensions-except=${extension}`,
      `--load-extension=${extension}`,
      "--ignore-certificate-errors",
      `--proxy-server=${options.pageProxy}`,
    ],
  });
  step("chrome-open");
  const worker =
    context.serviceWorkers().find((entry) => entry.url().includes(extensionId)) ??
    (await context.waitForEvent("serviceworker", {
      predicate: (entry) => entry.url().includes(extensionId),
      timeout: 30_000,
    }));
  step("extension-running");
  return {
    context,
    extensionId,
    worker,
    hostCalls: () => calls,
    steps: async () =>
      (await readFile(steps, "utf8"))
        .trim()
        .split("\n")
        .map((line) => {
          const [name, at] = line.split(" ");
          return `${name}+${Number(at) - launchedAt}s`;
        })
        .join(" "),
    tabs: () =>
      worker.evaluate(async () => {
        const api = (
          globalThis as unknown as {
            chrome: {
              tabs: {
                query(
                  filter: object,
                ): Promise<{ url?: string; pendingUrl?: string; groupId: number }[]>;
              };
            };
          }
        ).chrome;
        const all = await api.tabs.query({});
        return all.map((tab) => ({
          url: tab.url ?? tab.pendingUrl ?? "",
          grouped: tab.groupId !== -1,
        }));
      }),
    close: async () => {
      await context.close().catch(() => undefined);
      await new Promise<void>((resolve) => tokens.close(() => resolve()));
      await rm(root, { recursive: true, force: true });
    },
  };
}
