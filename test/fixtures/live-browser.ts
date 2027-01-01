import { type ChildProcessWithoutNullStreams, execFileSync, spawn } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer, type RequestListener, type Server } from "node:http";
import path from "node:path";
import { testTemporaryRoot } from "@himawari-agent/testing/temporary-root";
import { chromiumEnv, PROGRAM } from "./browser-tool-harness.ts";

export const WATCH = {
  maxWidth: 640,
  maxHeight: 480,
  quality: 50,
  controlLimitMs: 600_000,
  controlWarnMs: 0,
  maxFileBytes: 1_000_000,
};

export type LiveMessage = {
  readonly type: string;
  readonly mode?: string;
  readonly reason?: string;
  readonly secondsLeft?: number;
  readonly data?: string;
  readonly mimeType?: string;
  readonly url?: string;
  readonly width?: number;
  readonly height?: number;
  readonly editable?: boolean;
  readonly box?: { x: number; y: number; width: number; height: number };
  readonly id?: string;
  readonly kind?: string;
  readonly host?: string;
  readonly message?: string;
  readonly value?: string;
  readonly min?: string;
  readonly max?: string;
  readonly accept?: string;
  readonly multiple?: boolean;
  readonly maxBytes?: number;
  readonly failed?: boolean;
  readonly state?: {
    readonly phase: string;
    readonly site?: string;
    readonly attempt?: number;
    readonly ms?: number;
    readonly slowMs?: number;
    readonly driver?: string | null;
    readonly url?: string;
    readonly why?: string;
    readonly loading?: { readonly site: string; readonly ms: number };
  };
  readonly options?: readonly {
    readonly value: string;
    readonly label: string;
    readonly group?: string;
    readonly disabled: boolean;
    readonly selected: boolean;
  }[];
};

export class Live {
  readonly child: ChildProcessWithoutNullStreams;
  readonly messages: LiveMessage[] = [];
  #buffer = "";
  #waiters: (() => void)[] = [];

  constructor(environment: NodeJS.ProcessEnv, first: Record<string, unknown>) {
    this.child = spawn(process.execPath, [PROGRAM, "live"], {
      env: environment,
      stdio: ["pipe", "pipe", "pipe"],
    });
    this.child.stdin.on("error", () => {});
    this.child.stdout.setEncoding("utf8");
    this.child.stdout.on("data", (chunk: string) => {
      this.#buffer += chunk;
      for (;;) {
        const end = this.#buffer.indexOf("\n");
        if (end < 0) break;
        this.messages.push(JSON.parse(this.#buffer.slice(0, end)) as LiveMessage);
        this.#buffer = this.#buffer.slice(end + 1);
      }
      for (const waiter of this.#waiters.splice(0)) waiter();
    });
    this.send(first);
  }

  send(message: Record<string, unknown>) {
    this.child.stdin.write(`${JSON.stringify(message)}\n`);
  }

  async next(match: (message: LiveMessage) => boolean): Promise<LiveMessage> {
    const deadline = Date.now() + 30_000;
    for (;;) {
      const index = this.messages.findIndex(match);
      if (index >= 0) return this.messages.splice(index, 1)[0] as LiveMessage;
      if (Date.now() > deadline)
        throw new Error(
          `no matching message in ${JSON.stringify(this.messages.map((m) => [m.type, m.reason ?? m.state?.phase]))}`,
        );
      await new Promise<void>((resolve) => {
        this.#waiters.push(resolve);
        setTimeout(resolve, 500);
      });
    }
  }

  async frame(): Promise<LiveMessage> {
    const frame = await this.next((message) => message.type === "frame");
    this.send({ type: "ack" });
    return frame;
  }

  forget() {
    for (const { type } of this.messages.splice(0))
      if (type === "frame") this.send({ type: "ack" });
  }

  async frameOf(url: string): Promise<LiveMessage> {
    for (;;) {
      const frame = await this.frame();
      if (frame.url === url) return frame;
    }
  }

  async picturesUntilStill(stillMs = 1_000): Promise<LiveMessage[]> {
    const pictures: LiveMessage[] = [];
    let lastAt = Date.now();
    while (Date.now() - lastAt < stillMs) {
      const index = this.messages.findIndex((message) => message.type === "frame");
      if (index < 0) {
        await new Promise((resolve) => setTimeout(resolve, 20));
        continue;
      }
      pictures.push(this.messages.splice(index, 1)[0] as LiveMessage);
      this.send({ type: "ack" });
      lastAt = Date.now();
    }
    return pictures;
  }

  close(): Promise<void> {
    if (this.child.exitCode !== null) return Promise.resolve();
    return new Promise((resolve) => {
      this.child.once("close", () => resolve());
      this.child.stdin.end();
    });
  }
}

export function withLimits(request: Record<string, unknown>): Record<string, unknown> {
  const timeoutMs = typeof request["timeoutMs"] === "number" ? request["timeoutMs"] : 30_000;
  return {
    timeoutMs,
    navigationTimeoutMs: timeoutMs,
    actionTimeoutMs: Math.min(timeoutMs, 5_000),
    settleMs: Math.min(timeoutMs, 200),
    slowAfterMs: timeoutMs,
    reopenAfterMs: timeoutMs,
    giveUpAfterMs: timeoutMs * 2,
    maxTextChars: 2000,
    ...request,
  };
}

export function descendantsOf(
  processes: readonly { readonly pid: string; readonly parent: string }[],
  root: string,
): string[] {
  return processes.flatMap(({ pid, parent }) =>
    parent === root ? [pid, ...descendantsOf(processes, pid)] : [],
  );
}

export class LiveBrowser {
  #home = "";
  #pages: Server | null = null;
  #proxy = "";

  async start(pages: RequestListener) {
    this.#home = await mkdtemp(path.join(testTemporaryRoot(), "browser-live-"));
    const server = createServer(pages);
    this.#pages = server;
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    this.#proxy = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
  }

  async stop() {
    await new Promise<void>((resolve) => {
      const child = spawn(process.execPath, [PROGRAM, "stop"], { env: this.environment() });
      child.once("close", () => resolve());
    });
    this.#pages?.closeAllConnections();
    await new Promise<void>((resolve) => {
      if (this.#pages) this.#pages.close(() => resolve());
      else resolve();
    });
    if (this.#home) await rm(this.#home, { recursive: true, force: true });
  }

  get home() {
    return this.#home;
  }

  log(): Promise<string> {
    return readFile(path.join(this.#home, ".himawari", "browser", "daemon.log"), "utf8");
  }

  freeze() {
    this.#signal("browser", "SIGSTOP");
  }

  kill(part: "browser" | "renderer") {
    this.#signal(part, "SIGKILL");
  }

  stutter(stoppedMs: number, runningMs: number): () => void {
    const pages = this.#processes("renderer");
    const tell = (signal: NodeJS.Signals) => {
      for (const pid of pages) process.kill(pid, signal);
    };
    let timer: NodeJS.Timeout;
    const run = () => {
      tell("SIGCONT");
      timer = setTimeout(stop, runningMs);
    };
    const stop = () => {
      tell("SIGSTOP");
      timer = setTimeout(run, stoppedMs);
    };
    stop();
    return () => {
      clearTimeout(timer);
      tell("SIGCONT");
    };
  }

  #signal(part: "browser" | "renderer", signal: NodeJS.Signals) {
    const found = this.#processes(part);
    if (found.length === 0) throw new Error(`no ${part} process to send ${signal}`);
    for (const pid of found) process.kill(pid, signal);
  }

  #processes(part: "browser" | "renderer"): number[] {
    const processes = execFileSync("ps", ["-eo", "pid=,ppid=,args="], { encoding: "utf8" })
      .split("\n")
      .map((line) => /^\s*(\d+)\s+(\d+)\s+(.*)$/u.exec(line))
      .flatMap((found) =>
        found ? [{ pid: found[1] ?? "", parent: found[2] ?? "", args: found[3] ?? "" }] : [],
      );
    const main = processes.find(
      ({ args }) => args.includes(`--user-data-dir=${this.#home}`) && !args.includes("--type="),
    );
    const family = new Set(main ? descendantsOf(processes, main.pid) : []);
    return processes
      .filter(({ pid, args }) =>
        part === "browser"
          ? pid === main?.pid
          : family.has(pid) && args.includes("--type=renderer"),
      )
      .map(({ pid }) => Number(pid));
  }

  environment(proxyPassword?: string) {
    const proxy = proxyPassword
      ? this.#proxy.replace("http://", `http://job:${proxyPassword}@`)
      : this.#proxy;
    return {
      PATH: process.env["PATH"] ?? "",
      HOME: this.#home,
      HTTP_PROXY: proxy,
      HTTPS_PROXY: proxy,
      ...chromiumEnv(),
    };
  }

  watch(first: Record<string, unknown> = WATCH) {
    return new Live(this.environment(), first);
  }

  act(request: Record<string, unknown>, proxyPassword?: string): Promise<Record<string, unknown>> {
    return new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [PROGRAM], {
        env: this.environment(proxyPassword),
        stdio: ["pipe", "pipe", "pipe"],
      });
      const chunks: Buffer[] = [];
      child.stdout.on("data", (chunk: Buffer) => chunks.push(chunk));
      child.once("error", reject);
      child.once("close", () => resolve(JSON.parse(Buffer.concat(chunks).toString("utf8"))));
      child.stdin.on("error", () => {});
      child.stdin.end(JSON.stringify(withLimits(request)));
    });
  }

  async titleBecomes(expected: string, session?: string): Promise<string> {
    const deadline = Date.now() + 15_000;
    let title = "";
    while (Date.now() < deadline) {
      const status = (await this.act({
        action: "status",
        ...(session ? { session } : {}),
      })) as { page?: { title?: string } };
      title = status.page?.title ?? "";
      if (title === expected) return title;
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    return title;
  }
}
