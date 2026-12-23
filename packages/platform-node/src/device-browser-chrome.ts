import { createHash, randomBytes } from "node:crypto";
import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import type { PairedDeviceScope } from "@himawari-agent/application";
import { type WebSocket, WebSocketServer } from "ws";
import type { DeviceBrowserLive, DeviceBrowserLiveMessage } from "./device-browser-live.js";
import { closeSocketsWithService } from "./service-closing-sockets.js";

export const DEVICE_BROWSER_CHROME_SOCKET_PATH = "/api/device/v1/browser/chrome/socket";
export const DEVICE_BROWSER_CHROME_PROTOCOL = "himawari.chrome.v1";
export const DEVICE_BROWSER_CHROME_TOKEN_PREFIX = "token.";
export const DEVICE_BROWSER_CHROME_TOKEN_SECONDS = 60;
export const DEVICE_BROWSER_CHROME_MESSAGE_BYTES = 16 * 1024 * 1024;
const TOKEN_BYTES = 32;
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/u;

export interface DeviceBrowserChromeIdentity extends PairedDeviceScope {
  readonly deviceId: string;
}

export interface DeviceBrowserChromeToken {
  readonly token: string;
  readonly expiresAt: string;
}

export class DeviceBrowserChromeTokens {
  readonly #now: () => number;
  readonly #issued = new Map<
    string,
    { readonly identity: DeviceBrowserChromeIdentity; readonly expiresAt: number }
  >();

  constructor(now: () => number = Date.now) {
    this.#now = now;
  }

  issue(identity: DeviceBrowserChromeIdentity): DeviceBrowserChromeToken {
    this.#forgetExpired();
    const token = randomBytes(TOKEN_BYTES).toString("base64url");
    const expiresAt = this.#now() + DEVICE_BROWSER_CHROME_TOKEN_SECONDS * 1000;
    this.#issued.set(digest(token), { identity, expiresAt });
    return { token, expiresAt: new Date(expiresAt).toISOString() };
  }

  redeem(token: string): DeviceBrowserChromeIdentity | null {
    if (!TOKEN_PATTERN.test(token)) return null;
    const key = digest(token);
    const issued = this.#issued.get(key);
    this.#issued.delete(key);
    if (!issued || issued.expiresAt <= this.#now()) return null;
    return issued.identity;
  }

  #forgetExpired(): void {
    const now = this.#now();
    for (const [key, issued] of this.#issued) if (issued.expiresAt <= now) this.#issued.delete(key);
  }
}

function digest(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export interface DeviceBrowserChromeOptions {
  readonly tokens: DeviceBrowserChromeTokens;
  readonly open: (identity: DeviceBrowserChromeIdentity) => DeviceBrowserLive;
}

export function chromeSocketToken(header: string | undefined): string | null {
  if (!header) return null;
  const offered = header.split(",").map((value) => value.trim());
  if (!offered.includes(DEVICE_BROWSER_CHROME_PROTOCOL)) return null;
  const tokens = offered.filter((value) => value.startsWith(DEVICE_BROWSER_CHROME_TOKEN_PREFIX));
  if (tokens.length !== 1) return null;
  return (tokens[0] as string).slice(DEVICE_BROWSER_CHROME_TOKEN_PREFIX.length);
}

function connect(socket: WebSocket, chrome: DeviceBrowserLive) {
  chrome.onMessage((message) => {
    if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(message));
  });
  chrome.onClose(() => {
    if (socket.readyState === socket.OPEN || socket.readyState === socket.CONNECTING)
      socket.close(1000);
  });
  socket.on("message", (data, binary) => {
    if (binary) {
      socket.close(1003);
      return;
    }
    let message: unknown;
    try {
      message = JSON.parse(data.toString());
    } catch {
      socket.close(1007);
      return;
    }
    if (!message || typeof message !== "object" || Array.isArray(message)) {
      socket.close(1007);
      return;
    }
    chrome.send(message as DeviceBrowserLiveMessage);
  });
  socket.on("close", () => chrome.close());
  socket.on("error", () => chrome.close());
}

export function deviceBrowserChromeUpgrade(
  options: DeviceBrowserChromeOptions,
  closing: AbortSignal,
) {
  const sockets = new WebSocketServer({
    noServer: true,
    maxPayload: DEVICE_BROWSER_CHROME_MESSAGE_BYTES,
    perMessageDeflate: false,
    handleProtocols: () => DEVICE_BROWSER_CHROME_PROTOCOL,
  });
  closeSocketsWithService(sockets, closing);
  return (request: IncomingMessage, socket: Duplex, head: Buffer): number | null => {
    if (request.method !== "GET") return 404;
    const raw = request.headers["sec-websocket-protocol"];
    const token = chromeSocketToken(typeof raw === "string" ? raw : undefined);
    if (token === null) return 400;
    const identity = options.tokens.redeem(token);
    if (!identity) return 401;
    const chrome = options.open(identity);
    sockets.handleUpgrade(request, socket, head, (connection) => connect(connection, chrome));
    return null;
  };
}
