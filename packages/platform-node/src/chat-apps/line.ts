import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import type {
  ChatAppAccount,
  ChatAppAdapter,
  ChatAppAttachment,
  ChatAppEvent,
  ChatAppFile,
  ChatAppSendOutcome,
} from "@himawari-agent/application";

type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

const API = "https://api.line.me";
const DATA_API = "https://api-data.line.me";
const TOKEN_LIFETIME_MARGIN_MS = 60_000;
const REPLY_WITHIN_MS = 60_000;
const TEXT_CHARACTERS = 5_000;
const MESSAGES_PER_REQUEST = 5;
const LOADING_SECONDS = 60;
const REQUEST_MS = 15_000;
const DOWNLOAD_MS = 120_000;
const CHANNEL_ID = /^\d{5,20}$/u;
const CHANNEL_SECRET = /^[0-9a-f]{32}$/iu;

export interface LineChatAppOptions {
  readonly fetch?: Fetch;
  readonly now?: () => number;
  readonly apiUrl?: string;
  readonly dataApiUrl?: string;
}

class LineRequestError extends Error {
  readonly status: number;
  constructor(status: number) {
    super("LINE_REQUEST_FAILED");
    this.name = "LineRequestError";
    this.status = status;
  }
}

function record(value: unknown): Readonly<Record<string, unknown>> {
  return value !== null && typeof value === "object"
    ? (value as Readonly<Record<string, unknown>>)
    : {};
}

function text(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function count(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}

function retryKey(key: string): string {
  const hex = createHash("sha256").update(key).digest("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

function tokenKey(account: ChatAppAccount): string {
  return createHash("sha256")
    .update(`${account["channelId"] ?? ""}\u0000${account["channelSecret"] ?? ""}`)
    .digest("hex");
}

function refusedCredentials(status: number): boolean {
  return status === 400 || status === 401 || status === 403;
}

const ATTACHMENT_KINDS: Readonly<Record<string, ChatAppAttachment["kind"]>> = {
  image: "image",
  audio: "voice",
  video: "video",
  file: "file",
};

function messageEvent(
  event: Readonly<Record<string, unknown>>,
  senderId: string,
): ChatAppEvent | null {
  const message = record(event["message"]);
  const externalId = text(message["id"]);
  if (!externalId) return null;
  const base = {
    type: "message" as const,
    externalId,
    senderId,
    replyHandle: text(event["replyToken"]) ?? null,
  };
  const kind = text(message["type"]) ?? "";
  if (kind === "text") return { ...base, text: text(message["text"]) ?? "", attachments: [] };
  if (kind === "location") {
    const parts = [text(message["title"]), text(message["address"])].filter(Boolean);
    const latitude = message["latitude"];
    const longitude = message["longitude"];
    if (typeof latitude === "number" && typeof longitude === "number")
      parts.push(`${latitude}, ${longitude}`);
    return { ...base, text: `[位置] ${parts.join("，")}`, attachments: [] };
  }
  if (kind === "sticker") {
    const said = text(message["text"]);
    const keywords = Array.isArray(message["keywords"])
      ? message["keywords"].filter((word): word is string => typeof word === "string").slice(0, 5)
      : [];
    const meaning = said ?? keywords.join("、");
    return { ...base, text: meaning ? `[贴图] ${meaning}` : "[贴图]", attachments: [] };
  }
  const attachmentKind = ATTACHMENT_KINDS[kind];
  if (!attachmentKind) return { ...base, text: "[这种内容还收不了]", attachments: [] };
  const duration = count(message["duration"]);
  const provider = record(message["contentProvider"]);
  if (provider["type"] === "external")
    return {
      ...base,
      text: text(provider["originalContentUrl"]) ?? "[这种内容还收不了]",
      attachments: [],
    };
  return {
    ...base,
    text: "",
    attachments: [
      {
        kind: attachmentKind,
        name: text(message["fileName"]) ?? null,
        bytes: count(message["fileSize"]),
        seconds: duration === null ? null : Math.round(duration / 1000),
        locator: externalId,
      },
    ],
  };
}

function chatAppEvent(value: unknown): ChatAppEvent | null {
  const event = record(value);
  if (event["mode"] !== undefined && event["mode"] !== "active") return null;
  const source = record(event["source"]);
  const place = text(source["type"]);
  if (place === "group" || place === "room") {
    const id = text(source["groupId"]) ?? text(source["roomId"]);
    return id ? { type: "added_to_group", group: `${place}/${id}` } : null;
  }
  const senderId = text(source["userId"]);
  if (place !== "user" || !senderId) return null;
  if (event["type"] === "message") return messageEvent(event, senderId);
  if (event["type"] === "unsend") {
    const externalId = text(record(event["unsend"])["messageId"]);
    return externalId ? { type: "withdrawn", externalId, senderId } : null;
  }
  return null;
}

export class LineChatApp implements ChatAppAdapter {
  readonly name = "line";
  readonly title = "LINE";
  readonly website = "https://line.me/";
  readonly setupUrl = "https://entry.line.biz/form/entry/unverified";
  readonly fields = [
    { name: "channelId", title: "Channel ID", secret: false },
    { name: "channelSecret", title: "Channel secret", secret: true },
  ];
  readonly replyWithinMs = REPLY_WITHIN_MS;
  readonly partCharacters = TEXT_CHARACTERS;
  readonly partsPerSend = MESSAGES_PER_REQUEST;
  readonly workingShownForMs = LOADING_SECONDS * 1000;
  readonly #fetch: Fetch;
  readonly #now: () => number;
  readonly #api: string;
  readonly #dataApi: string;
  readonly #tokens = new Map<string, { readonly token: string; readonly until: number }>();

  constructor(options: LineChatAppOptions = {}) {
    this.#fetch = options.fetch ?? ((url, init) => fetch(url, init));
    this.#now = options.now ?? Date.now;
    this.#api = options.apiUrl ?? API;
    this.#dataApi = options.dataApiUrl ?? DATA_API;
  }

  async #token(account: ChatAppAccount, signal: AbortSignal): Promise<string> {
    const channelId = account["channelId"] ?? "";
    const secret = account["channelSecret"] ?? "";
    const key = tokenKey(account);
    const held = this.#tokens.get(key);
    if (held && held.until > this.#now()) return held.token;
    const response = await this.#fetch(`${this.#api}/oauth2/v3/token`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "client_credentials",
        client_id: channelId,
        client_secret: secret,
      }).toString(),
      redirect: "error",
      signal: AbortSignal.any([signal, AbortSignal.timeout(REQUEST_MS)]),
    });
    const body = record(await response.json().catch(() => undefined));
    const token = text(body["access_token"]);
    const lifetime = count(body["expires_in"]);
    if (!response.ok || !token || lifetime === null) throw new LineRequestError(response.status);
    this.#tokens.set(key, {
      token,
      until: this.#now() + Math.max(0, lifetime * 1000 - TOKEN_LIFETIME_MARGIN_MS),
    });
    return token;
  }

  async #call(
    account: ChatAppAccount,
    method: "GET" | "POST" | "PUT",
    path: string,
    signal: AbortSignal,
    body?: unknown,
    headers: Readonly<Record<string, string>> = {},
  ): Promise<{ readonly status: number; readonly body: Readonly<Record<string, unknown>> }> {
    const attempt = async () =>
      this.#fetch(`${this.#api}${path}`, {
        method,
        headers: {
          authorization: `Bearer ${await this.#token(account, signal)}`,
          ...(body === undefined ? {} : { "content-type": "application/json" }),
          ...headers,
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        redirect: "error",
        signal: AbortSignal.any([signal, AbortSignal.timeout(REQUEST_MS)]),
      });
    let response = await attempt();
    if (response.status === 401) {
      this.#tokens.delete(tokenKey(account));
      response = await attempt();
    }
    return {
      status: response.status,
      body: record(await response.json().catch(() => undefined)),
    };
  }

  async connect(input: Parameters<ChatAppAdapter["connect"]>[0]) {
    const channelId = input.fields["channelId"]?.trim() ?? "";
    const channelSecret = input.fields["channelSecret"]?.trim() ?? "";
    if (!CHANNEL_ID.test(channelId) || !CHANNEL_SECRET.test(channelSecret))
      return { kind: "refused_credentials" as const };
    const credentials: ChatAppAccount = { channelId, channelSecret };
    try {
      const info = await this.#call(credentials, "GET", "/v2/bot/info", input.signal);
      const basicId = text(info.body["basicId"]);
      if (info.status !== 200 || !basicId) throw new LineRequestError(info.status);
      const endpoint = await this.#call(
        credentials,
        "PUT",
        "/v2/bot/channel/webhook/endpoint",
        input.signal,
        { endpoint: input.receiveUrl },
      );
      if (endpoint.status !== 200) throw new LineRequestError(endpoint.status);
      return { kind: "ready_for_owner" as const, account: { ...credentials, basicId } };
    } catch (error) {
      return error instanceof LineRequestError && refusedCredentials(error.status)
        ? { kind: "refused_credentials" as const }
        : { kind: "unreachable" as const };
    }
  }

  async receiving(input: { readonly account: ChatAppAccount; readonly signal: AbortSignal }) {
    const endpoint = await this.#call(
      input.account,
      "GET",
      "/v2/bot/channel/webhook/endpoint",
      input.signal,
    );
    if (endpoint.status !== 200) throw new LineRequestError(endpoint.status);
    return endpoint.body["active"] === true;
  }

  accept(input: {
    readonly account: ChatAppAccount;
    readonly header: (name: string) => string | undefined;
    readonly body: Uint8Array;
  }): readonly ChatAppEvent[] | null {
    const secret = input.account["channelSecret"];
    const signature = input.header("x-line-signature");
    if (!secret || !signature) return null;
    const expected = createHmac("sha256", secret).update(input.body).digest();
    const given = Buffer.from(signature, "base64");
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
    let parsed: unknown;
    try {
      parsed = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(input.body));
    } catch {
      return null;
    }
    const events = record(parsed)["events"];
    return Array.isArray(events)
      ? events.map(chatAppEvent).filter((event): event is ChatAppEvent => event !== null)
      : [];
  }

  openChatUrl(account: ChatAppAccount, message: string | null): string | null {
    const basicId = account["basicId"];
    if (!basicId) return null;
    const chat = `https://line.me/R/oaMessage/${encodeURIComponent(basicId)}/`;
    return message === null ? chat : `${chat}?${encodeURIComponent(message)}`;
  }

  async download(
    input: Parameters<ChatAppAdapter["download"]>[0],
  ): Promise<ChatAppFile | "not_ready" | "gone" | "too_large"> {
    const { account, attachment, maximumBytes, signal } = input;
    const id = encodeURIComponent(attachment.locator);
    const token = await this.#token(account, signal);
    const get = (path: string) =>
      this.#fetch(`${this.#dataApi}${path}`, {
        headers: { authorization: `Bearer ${token}` },
        redirect: "error",
        signal: AbortSignal.any([signal, AbortSignal.timeout(DOWNLOAD_MS)]),
      });
    if (attachment.kind === "voice" || attachment.kind === "video") {
      const transcoding = await get(`/v2/bot/message/${id}/content/transcoding`);
      const status = record(await transcoding.json().catch(() => undefined))["status"];
      if (status === "processing") return "not_ready";
      if (status === "failed") return "gone";
    }
    const response = await get(`/v2/bot/message/${id}/content`);
    if (response.status === 202) return "not_ready";
    if (response.status === 404 || response.status === 410) return "gone";
    if (!response.ok || !response.body) throw new LineRequestError(response.status);
    const chunks: Uint8Array[] = [];
    let received = 0;
    for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
      received += chunk.byteLength;
      if (received > maximumBytes) return "too_large";
      chunks.push(chunk);
    }
    return {
      bytes: new Uint8Array(Buffer.concat(chunks)),
      mediaType:
        response.headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase() ??
        "application/octet-stream",
    };
  }

  async send(input: Parameters<ChatAppAdapter["send"]>[0]): Promise<ChatAppSendOutcome> {
    const messages = input.parts.map((part) => ({ type: "text", text: part }));
    try {
      if (input.replyHandle !== null) {
        const reply = await this.#call(
          input.account,
          "POST",
          "/v2/bot/message/reply",
          input.signal,
          { replyToken: input.replyHandle, messages },
        );
        if (reply.status === 200) return { kind: "sent" };
        return reply.status === 400 ? { kind: "reply_expired" } : this.#failure(reply.status);
      }
      const push = await this.#call(
        input.account,
        "POST",
        "/v2/bot/message/push",
        input.signal,
        { to: input.to, messages },
        { "x-line-retry-key": retryKey(input.key) },
      );
      if (push.status === 200 || push.status === 409) return { kind: "sent" };
      if (push.status === 429) {
        const quota = await this.quota(input).catch(() => null);
        return quota && quota.limit !== null && quota.used >= quota.limit
          ? { kind: "out_of_quota" }
          : { kind: "retry" };
      }
      return this.#failure(push.status);
    } catch (error) {
      if (error instanceof LineRequestError) return this.#failure(error.status);
      return { kind: "retry" };
    }
  }

  #failure(status: number): ChatAppSendOutcome {
    if (status === 401 || status === 403) return { kind: "signed_out" };
    if (status === 429 || status >= 500) return { kind: "retry" };
    return { kind: "refused", reasonCode: `http_${status}` };
  }

  async working(input: {
    readonly account: ChatAppAccount;
    readonly to: string;
    readonly signal: AbortSignal;
  }): Promise<void> {
    await this.#call(input.account, "POST", "/v2/bot/chat/loading/start", input.signal, {
      chatId: input.to,
      loadingSeconds: LOADING_SECONDS,
    });
  }

  async quota(input: { readonly account: ChatAppAccount; readonly signal: AbortSignal }) {
    const [allowed, consumed] = await Promise.all([
      this.#call(input.account, "GET", "/v2/bot/message/quota", input.signal),
      this.#call(input.account, "GET", "/v2/bot/message/quota/consumption", input.signal),
    ]);
    const used = count(consumed.body["totalUsage"]);
    if (allowed.status !== 200 || consumed.status !== 200 || used === null) return null;
    if (allowed.body["type"] === "none") return { limit: null, used };
    const limit = count(allowed.body["value"]);
    return limit === null ? null : { limit, used };
  }

  async leave(input: {
    readonly account: ChatAppAccount;
    readonly group: string;
    readonly signal: AbortSignal;
  }): Promise<void> {
    const [place, id] = input.group.split("/", 2);
    if ((place !== "group" && place !== "room") || !id) return;
    await this.#call(
      input.account,
      "POST",
      `/v2/bot/${place}/${encodeURIComponent(id)}/leave`,
      input.signal,
    );
  }
}
