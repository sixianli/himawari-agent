import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type RequestListener, type Server } from "node:http";
import path from "node:path";
import { testTemporaryRoot } from "@himawari-agent/testing/temporary-root";
import { chromiumEnv, PROGRAM } from "./browser-tool-harness.ts";

export const WATCH = {
  profile: "owner",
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
          `no matching message in ${JSON.stringify(this.messages.map((m) => m.type))}`,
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

  close(): Promise<void> {
    return new Promise((resolve) => {
      this.child.once("close", () => resolve());
      this.child.stdin.end();
    });
  }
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

  environment() {
    return {
      PATH: process.env["PATH"] ?? "",
      HOME: this.#home,
      HTTP_PROXY: this.#proxy,
      HTTPS_PROXY: this.#proxy,
      ...chromiumEnv(),
    };
  }

  watch(first: Record<string, unknown> = WATCH) {
    return new Live(this.environment(), first);
  }

  act(request: Record<string, unknown>): Promise<Record<string, unknown>> {
    return new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [PROGRAM], {
        env: this.environment(),
        stdio: ["pipe", "pipe", "pipe"],
      });
      const chunks: Buffer[] = [];
      child.stdout.on("data", (chunk: Buffer) => chunks.push(chunk));
      child.once("error", reject);
      child.once("close", () => resolve(JSON.parse(Buffer.concat(chunks).toString("utf8"))));
      const timeoutMs = typeof request["timeoutMs"] === "number" ? request["timeoutMs"] : 30_000;
      child.stdin.end(
        JSON.stringify({
          profile: "owner",
          timeoutMs,
          navigationTimeoutMs: timeoutMs,
          actionTimeoutMs: Math.min(timeoutMs, 5_000),
          settleMs: Math.min(timeoutMs, 200),
          maxTextChars: 2000,
          ...request,
        }),
      );
    });
  }

  async titleBecomes(expected: string): Promise<string> {
    const deadline = Date.now() + 15_000;
    let title = "";
    while (Date.now() < deadline) {
      const status = (await this.act({ action: "status" })) as { page?: { title?: string } };
      title = status.page?.title ?? "";
      if (title === expected) return title;
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    return title;
  }
}
