import type { IncomingMessage, Server } from "node:http";
import type { Duplex } from "node:stream";
import {
  ApplicationPortError,
  type GatewayAuthenticationContext,
  PORT_ERROR_CODES,
} from "@himawari-agent/application";
import { type WebSocket, WebSocketServer } from "ws";
import {
  DEVICE_BROWSER_CHROME_SOCKET_PATH,
  type DeviceBrowserChromeOptions,
  deviceBrowserChromeUpgrade,
} from "./device-browser-chrome.js";
import {
  DEVICE_PHONE_CALL_PATH,
  type DevicePhoneCallPort,
  devicePhoneCallUpgrade,
} from "./device-phone-call.js";
import {
  DEVICE_PROGRAM_CONNECTION_PATH,
  type DeviceProgramPort,
  deviceProgramConnections,
  readProgramPort,
} from "./device-program.js";
import { DeviceSignatureError } from "./device-request-signature.js";
import {
  DEVICE_VOICE_CALL_PATH,
  type DeviceVoiceCallOptions,
  deviceVoiceCallUpgrade,
  readVoiceCallQuery,
  VOICE_FRONT_SOCKET_PATH,
  voiceFrontUpgrade,
} from "./device-voice-call.js";
import type { PairedDeviceService } from "./paired-device-service.js";
import { socketsOfService } from "./service-closing-sockets.js";
import { dropWhenSilent } from "./socket-heartbeat.js";
import type { VoiceFrontLines } from "./voice-front-lines.js";

export const DEVICE_BROWSER_LIVE_PATH =
  /^\/api\/device\/v1\/threads\/([A-Za-z0-9][A-Za-z0-9._:-]{0,127})\/browser\/live$/u;
export const DEVICE_BROWSER_LIVE_MESSAGE_BYTES = 64 * 1024;
const LIVE_QUERY_KEYS = ["maxHeight", "maxWidth", "quality"] as const;
const LIVE_CARD_KEY = "card";
const LIVE_IGNORED_KEY = "browser";
const LIVE_CARD = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/u;
const LIVE_PING_MS = 5_000;
const LIVE_SIZE = { minimum: 64, maximum: 4096 } as const;

export type DeviceBrowserLiveMessage = Readonly<Record<string, unknown>>;

export interface DeviceBrowserLive {
  send(message: DeviceBrowserLiveMessage): void;
  onMessage(listener: (message: DeviceBrowserLiveMessage) => void): void;
  onClose(listener: () => void): void;
  close(): void;
}

export interface DeviceBrowserLiveRequest {
  readonly authentication: GatewayAuthenticationContext;
  readonly threadId: string;
  readonly card?: string;
  readonly maxWidth: number;
  readonly maxHeight: number;
  readonly quality: number;
}

export interface DeviceBrowserLiveOptions {
  readonly publicOrigin: URL;
  readonly closing: AbortSignal;
  readonly heartbeatMs?: number;
  readonly devices: Pick<PairedDeviceService, "authenticate">;
  readonly open?: (request: DeviceBrowserLiveRequest) => Promise<DeviceBrowserLive>;
  readonly chrome?: DeviceBrowserChromeOptions;
  readonly voice?: DeviceVoiceCallOptions;
  readonly voiceFronts?: VoiceFrontLines;
  readonly program?: Pick<DeviceProgramPort, "connect">;
  readonly phone?: DevicePhoneCallPort;
}

class LiveRefused extends Error {
  readonly statusCode: number;
  constructor(statusCode: number) {
    super(`DEVICE_BROWSER_LIVE_${statusCode}`);
    this.statusCode = statusCode;
  }
}

const STATUS_TEXT: Record<number, string> = {
  400: "Bad Request",
  401: "Unauthorized",
  403: "Forbidden",
  404: "Not Found",
  409: "Conflict",
  500: "Internal Server Error",
  503: "Service Unavailable",
};

function whole(text: string | undefined, minimum: number, maximum: number): number {
  if (text === undefined || !/^[1-9][0-9]{0,3}$/u.test(text)) throw new LiveRefused(400);
  const value = Number(text);
  if (value < minimum || value > maximum) throw new LiveRefused(400);
  return value;
}

export function readBrowserLiveQuery(rawQuery: string) {
  const parameters = new URLSearchParams(rawQuery);
  const card = parameters.get(LIVE_CARD_KEY);
  if (card !== null && !LIVE_CARD.test(card)) throw new LiveRefused(400);
  const keys = [...parameters.keys()]
    .filter((key) => key !== LIVE_CARD_KEY && key !== LIVE_IGNORED_KEY)
    .sort();
  if (
    parameters.getAll(LIVE_CARD_KEY).length > 1 ||
    keys.length !== LIVE_QUERY_KEYS.length ||
    keys.some((key, index) => key !== LIVE_QUERY_KEYS[index])
  )
    throw new LiveRefused(400);
  return {
    ...(card === null ? {} : { card }),
    maxWidth: whole(parameters.get("maxWidth") ?? undefined, LIVE_SIZE.minimum, LIVE_SIZE.maximum),
    maxHeight: whole(
      parameters.get("maxHeight") ?? undefined,
      LIVE_SIZE.minimum,
      LIVE_SIZE.maximum,
    ),
    quality: whole(parameters.get("quality") ?? undefined, 1, 100),
  };
}

function statusOf(error: unknown): number {
  if (error instanceof LiveRefused) return error.statusCode;
  if (error instanceof DeviceSignatureError) return 401;
  if (error instanceof ApplicationPortError && error.code === PORT_ERROR_CODES.NOT_FOUND)
    return 404;
  const code = (error as { statusCode?: unknown } | null)?.statusCode;
  return typeof code === "number" && code >= 400 && code < 500 ? code : 500;
}

function refuse(socket: Duplex, statusCode: number) {
  if (socket.destroyed) return;
  socket.end(
    `HTTP/1.1 ${statusCode} ${STATUS_TEXT[statusCode] ?? "Error"}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`,
  );
}

function header(request: IncomingMessage, name: string): string | undefined {
  const value = request.headers[name];
  return typeof value === "string" ? value : undefined;
}

function bridge(socket: WebSocket, live: DeviceBrowserLive) {
  live.onMessage((message) => {
    if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(message));
  });
  live.onClose(() => {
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
    live.send(message as DeviceBrowserLiveMessage);
  });
  socket.on("close", () => live.close());
  socket.on("error", () => live.close());
}

export function attachDeviceBrowserLive(server: Server, options: DeviceBrowserLiveOptions): void {
  const sockets = new WebSocketServer({
    noServer: true,
    maxPayload: DEVICE_BROWSER_LIVE_MESSAGE_BYTES,
    perMessageDeflate: false,
  });
  const upgrade = socketsOfService(sockets, options.closing);
  const chrome = options.chrome
    ? deviceBrowserChromeUpgrade(options.chrome, options.closing)
    : null;
  const joinCall = options.voice ? deviceVoiceCallUpgrade(options.voice, options.closing) : null;
  const joinFront = options.voiceFronts ? voiceFrontUpgrade(options.voiceFronts) : null;
  const connectProgram = deviceProgramConnections(options.closing);
  const { program } = options;
  const watchPhoneCall = options.phone
    ? devicePhoneCallUpgrade(options.phone, options.closing)
    : null;
  const authenticated = (request: IncomingMessage, path: string, rawQuery: string) =>
    options.devices.authenticate({
      request: {
        method: "GET",
        authority: options.publicOrigin.host,
        path,
        rawQuery,
        signatureInput: header(request, "signature-input"),
        signature: header(request, "signature"),
        contentDigest: header(request, "content-digest"),
        contentType: header(request, "content-type"),
        body: new Uint8Array(),
      },
      expectedAuthority: options.publicOrigin.host,
    });
  server.on("upgrade", (request: IncomingMessage, socket: Duplex, head: Buffer) => {
    socket.on("error", () => undefined);
    void (async () => {
      const url = request.url ?? "";
      const index = url.indexOf("?");
      const path = index < 0 ? url : url.slice(0, index);
      const rawQuery = index < 0 ? "" : url.slice(index + 1);
      try {
        if (options.closing.aborted) throw new LiveRefused(503);
        const authority = header(request, "host") ?? "";
        if (authority !== options.publicOrigin.host) throw new LiveRefused(403);
        if (path === DEVICE_BROWSER_CHROME_SOCKET_PATH && chrome) {
          if (rawQuery !== "") throw new LiveRefused(400);
          const refused = chrome(request, socket, head);
          if (refused !== null) throw new LiveRefused(refused);
          return;
        }
        if (path === VOICE_FRONT_SOCKET_PATH && joinFront) {
          if (rawQuery !== "") throw new LiveRefused(400);
          if (!joinFront(request, socket, head)) throw new LiveRefused(401);
          return;
        }
        const calledThreadId = DEVICE_VOICE_CALL_PATH.exec(path)?.[1];
        if (calledThreadId && request.method === "GET" && joinCall) {
          const asked = readVoiceCallQuery(rawQuery);
          if (!asked) throw new LiveRefused(400);
          const { authentication, device } = await authenticated(request, path, rawQuery);
          await joinCall(request, socket, head, {
            authentication,
            deviceId: device.id,
            threadId: calledThreadId,
            ...asked,
          });
          return;
        }
        const programThread = DEVICE_PROGRAM_CONNECTION_PATH.exec(path)?.[1];
        if (programThread && request.method === "GET" && program) {
          const port = readProgramPort(rawQuery);
          if (port === null) throw new LiveRefused(400);
          const { authentication } = await authenticated(request, path, rawQuery);
          const connected = await program.connect({
            authentication,
            threadId: programThread,
            port,
          });
          if (socket.destroyed || options.closing.aborted) {
            connected.destroy();
            throw new LiveRefused(503);
          }
          connectProgram(request, socket, head, connected);
          return;
        }
        const callId = DEVICE_PHONE_CALL_PATH.exec(path)?.[1];
        if (callId && request.method === "GET" && watchPhoneCall) {
          if (rawQuery !== "") throw new LiveRefused(400);
          const { authentication } = await authenticated(request, path, rawQuery);
          if (socket.destroyed || options.closing.aborted) throw new LiveRefused(503);
          watchPhoneCall(request, socket, head, { authentication, callId });
          return;
        }
        const threadId = DEVICE_BROWSER_LIVE_PATH.exec(path)?.[1];
        if (!threadId || request.method !== "GET" || !options.open) throw new LiveRefused(404);
        const query = readBrowserLiveQuery(rawQuery);
        const { authentication } = await authenticated(request, path, rawQuery);
        const live = await options.open({
          authentication,
          threadId,
          ...query,
        });
        if (socket.destroyed || options.closing.aborted) {
          live.close();
          throw new LiveRefused(503);
        }
        upgrade(request, socket, head, (connection) => {
          bridge(connection, live);
          dropWhenSilent(connection, options.heartbeatMs ?? LIVE_PING_MS);
        });
      } catch (error) {
        refuse(socket, statusOf(error));
      }
    })();
  });
}
