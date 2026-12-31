import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, existsSync } from "node:fs";
import { chmod, cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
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

const TRACE_SECONDS = 75;
const TRACED =
  "toplevel,toplevel.flow,startup,browser,navigation,loading,ServiceWorker,extensions,base,ipc,mojom";
const HOST_FIRST_RUN = "first-run";
const run = promisify(execFile);

async function shown(program: string, args: readonly string[]): Promise<string> {
  const { stdout } = await run(program, [...args], { timeout: 60_000, maxBuffer: 2 ** 26 }).catch(
    (error: { stdout?: string }) => ({ stdout: error.stdout ?? "" }),
  );
  return stdout;
}

async function howSoon(name: string, ask: () => Promise<unknown>): Promise<string> {
  const askedAt = Date.now();
  const answer = await Promise.race([
    ask().then(
      () => "answered",
      (error: unknown) => String(error).slice(0, 200),
    ),
    new Promise<string>((resolve) => setTimeout(resolve, 10_000, "silent")),
  ]);
  return `${name}=${answer}+${Date.now() - askedAt}ms`;
}

async function lookedAt(browser: string | undefined, evidence: string): Promise<void> {
  if (!browser || process.platform !== "darwin") return;
  const top = await shown("top", ["-l", "2", "-n", "15", "-o", "cpu"]);
  await writeFile(`${evidence}-top.txt`, top);
  await shown("/usr/bin/sample", [browser, "2", "-mayDie", "-file", `${evidence}-sample.txt`]);
  const spindump = `${evidence}-spindump.txt`;
  await shown("sudo", [
    "-n",
    "/usr/sbin/spindump",
    browser,
    "2",
    "50",
    "-onlyTarget",
    "-file",
    spindump,
  ]);
  await shown("sudo", ["-n", "chmod", "a+r", spindump]);
}

type ExtensionWorld = {
  chrome: {
    runtime: {
      sendNativeMessage(to: string, message: object): Promise<unknown>;
      getPlatformInfo(): Promise<unknown>;
    };
    storage: { session: { get(key: string): Promise<unknown> } };
  };
};

const EXTENSION_QUESTIONS = {
  script: async () => 1,
  platform: async () => (globalThis as unknown as ExtensionWorld).chrome.runtime.getPlatformInfo(),
  storage: async () =>
    (globalThis as unknown as ExtensionWorld).chrome.storage.session.get("himawari"),
  host: async (to: string) =>
    (globalThis as unknown as ExtensionWorld).chrome.runtime.sendNativeMessage(to, {
      type: "token",
    }),
};

export interface MacChrome {
  readonly context: BrowserContext;
  readonly extensionId: string;
  readonly worker: Worker;
  readonly hostCalls: () => number;
  steps(): Promise<string>;
  heldUpBy(evidence: string): Promise<string>;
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
  const chromeLog = path.join(root, "chrome.log");
  const chromeTrace = path.join(root, "chrome-trace.json");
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
    `#!/bin/sh\n[ "$1" = ${HOST_FIRST_RUN} ] && exit 0\necho "host-shell $(date +%s)" >> "${steps}"\nexec "${process.execPath}" "${program}" "${tokenUrl}" "${steps}"\n`,
  );
  await chmod(launcher, 0o755);
  await run(launcher, [HOST_FIRST_RUN]);
  step("host-first-run");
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
      "--enable-logging",
      `--log-file=${chromeLog}`,
      "--vmodule=*native_messag*=2,*native_process*=2,*service_worker*=1",
      `--trace-startup=${TRACED}`,
      `--trace-startup-file=${chromeTrace}`,
      `--trace-startup-duration=${TRACE_SECONDS}`,
      "--trace-startup-format=json",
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
    heldUpBy: async (evidence) => {
      const processes = (await shown("ps", ["-Ao", "pid,ppid,state,etime,time,command"]))
        .split("\n")
        .filter((line) => line.includes(root));
      await writeFile(`${evidence}-processes.txt`, processes.join("\n"));
      const browser = processes
        .find((line) => line.includes(profile) && !line.includes("--type="))
        ?.trim()
        .split(/\s+/u)[0];
      const looked = lookedAt(browser, evidence);
      const [page] = context.pages();
      const answered = await Promise.all([
        howSoon(
          "browser",
          async () => page && (await context.newCDPSession(page)).send("Browser.getVersion"),
        ),
        howSoon("page", async () => page?.evaluate(() => 1)),
        ...Object.entries(EXTENSION_QUESTIONS).map(([name, ask]) =>
          howSoon(name, () => worker.evaluate(ask, CHROME_NATIVE_HOST)),
        ),
      ]);
      await looked;
      const traceDue = (launchedAt + TRACE_SECONDS + 20) * 1000;
      while (Date.now() < traceDue && !existsSync(chromeTrace))
        await new Promise((resolve) => setTimeout(resolve, 500));
      await new Promise((resolve) => setTimeout(resolve, 3_000));
      await cp(chromeLog, `${evidence}-chrome.log`).catch(() => undefined);
      await cp(chromeTrace, `${evidence}-trace.json`).catch(() => undefined);
      return answered.join(" ");
    },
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
