import { createHmac } from "node:crypto";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";

export const LINE_CHANNEL_ID = "2001234567";
export const LINE_CHANNEL_SECRET = "a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1";
export const LINE_OWNER = "U0000000000000000000000000000beef";

export interface LineSent {
  readonly way: "reply" | "push";
  readonly to: string;
  readonly texts: readonly string[];
}

async function body(request: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString("utf8");
}

export class LinePlatform {
  readonly #server: Server;
  readonly sent: LineSent[] = [];
  readonly left: string[] = [];
  readonly contents = new Map<string, { readonly bytes: Buffer; readonly type: string }>();
  readonly processing = new Set<string>();
  readonly #usedReplyTokens = new Set<string>();
  readonly #expiredReplyTokens = new Set<string>();
  readonly #retryKeys = new Set<string>();
  quota = { limit: 200, used: 0 };
  endpoint: string | null = null;
  webhookOn = true;
  loading = 0;
  failPushes = 0;
  tokensIssued = 0;
  accepted = true;

  private constructor() {
    this.#server = createServer((request, response) => {
      void this.#answer(request).then(({ status, json, bytes, type }) => {
        response.statusCode = status;
        response.setHeader("content-type", type ?? "application/json");
        response.end(bytes ?? JSON.stringify(json ?? {}));
      });
    });
  }

  static async start(): Promise<LinePlatform> {
    const platform = new LinePlatform();
    await new Promise<void>((resolve) => platform.#server.listen(0, "127.0.0.1", () => resolve()));
    return platform;
  }

  get url(): string {
    return `http://127.0.0.1:${(this.#server.address() as AddressInfo).port}`;
  }

  async close(): Promise<void> {
    this.#server.closeAllConnections();
    await new Promise<void>((resolve) => this.#server.close(() => resolve()));
  }

  expire(replyToken: string): void {
    this.#expiredReplyTokens.add(replyToken);
  }

  signed(events: readonly unknown[], secret = LINE_CHANNEL_SECRET) {
    const payload = JSON.stringify({ destination: "Ubot", events });
    return {
      payload,
      headers: {
        "content-type": "application/json",
        "x-line-signature": createHmac("sha256", secret).update(payload).digest("base64"),
      },
    };
  }

  async #answer(request: IncomingMessage): Promise<{
    readonly status: number;
    readonly json?: unknown;
    readonly bytes?: Buffer;
    readonly type?: string;
  }> {
    const text = await body(request);
    const path = request.url ?? "";
    if (path === "/oauth2/v3/token") {
      const form = new URLSearchParams(text);
      if (
        form.get("client_id") !== LINE_CHANNEL_ID ||
        form.get("client_secret") !== LINE_CHANNEL_SECRET
      )
        return { status: 400, json: { error: "invalid_client" } };
      this.tokensIssued += 1;
      return {
        status: 200,
        json: { access_token: `token-${this.tokensIssued}`, expires_in: 900, token_type: "Bearer" },
      };
    }
    if (!this.accepted || request.headers.authorization !== `Bearer token-${this.tokensIssued}`)
      return { status: 401 };
    if (path === "/v2/bot/info") return { status: 200, json: { basicId: "@himawari" } };
    if (path === "/v2/bot/channel/webhook/endpoint") {
      if (request.method === "PUT") {
        this.endpoint = (JSON.parse(text) as { endpoint: string }).endpoint;
        return { status: 200 };
      }
      return { status: 200, json: { endpoint: this.endpoint, active: this.webhookOn } };
    }
    if (path === "/v2/bot/message/quota")
      return { status: 200, json: { type: "limited", value: this.quota.limit } };
    if (path === "/v2/bot/message/quota/consumption")
      return { status: 200, json: { totalUsage: this.quota.used } };
    if (path === "/v2/bot/chat/loading/start") {
      this.loading += 1;
      return { status: 202 };
    }
    if (path === "/v2/bot/message/reply") return this.#reply(text);
    if (path === "/v2/bot/message/push") return this.#push(request, text);
    const leaving = /^\/v2\/bot\/(group|room)\/([^/]+)\/leave$/u.exec(path);
    if (leaving) {
      this.left.push(`${leaving[1]}/${leaving[2]}`);
      return { status: 200 };
    }
    const content = /^\/v2\/bot\/message\/([^/]+)\/content(\/transcoding)?$/u.exec(path);
    if (content) return this.#content(content[1] ?? "", content[2] !== undefined);
    return { status: 404 };
  }

  #reply(text: string) {
    const asked = JSON.parse(text) as { replyToken: string; messages: { text: string }[] };
    if (
      this.#usedReplyTokens.has(asked.replyToken) ||
      this.#expiredReplyTokens.has(asked.replyToken)
    )
      return { status: 400, json: { message: "Invalid reply token" } };
    this.#usedReplyTokens.add(asked.replyToken);
    this.sent.push({
      way: "reply",
      to: asked.replyToken,
      texts: asked.messages.map((message) => message.text),
    });
    return { status: 200 };
  }

  #push(request: IncomingMessage, text: string) {
    if (this.failPushes > 0) {
      this.failPushes -= 1;
      return { status: 500 };
    }
    if (this.quota.used >= this.quota.limit) return { status: 429 };
    const key = String(request.headers["x-line-retry-key"]);
    if (this.#retryKeys.has(key)) return { status: 409 };
    this.#retryKeys.add(key);
    const asked = JSON.parse(text) as { to: string; messages: { text: string }[] };
    this.quota = { ...this.quota, used: this.quota.used + 1 };
    this.sent.push({
      way: "push",
      to: asked.to,
      texts: asked.messages.map((message) => message.text),
    });
    return { status: 200 };
  }

  #content(id: string, transcoding: boolean) {
    const found = this.contents.get(id);
    if (transcoding)
      return {
        status: 200,
        json: { status: this.processing.has(id) ? "processing" : "succeeded" },
      };
    return found ? { status: 200, bytes: found.bytes, type: found.type } : { status: 404 };
  }
}
