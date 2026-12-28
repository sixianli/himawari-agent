import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import type {
  GatewayAuthenticationContext,
  VoicePhone,
  VoicePhoneMessage,
} from "@himawari-agent/application";
import {
  parseVoicePhoneFrame,
  VOICE_CALL_ID_PATTERN,
  type VoicePhoneFrame,
} from "@himawari-agent/gateway-contracts";
import { type RawData, type WebSocket, WebSocketServer } from "ws";
import type { VoiceFrontLines } from "./voice-front-lines.js";

export const DEVICE_VOICE_CALL_PATH =
  /^\/api\/device\/v1\/threads\/([A-Za-z0-9][A-Za-z0-9._:-]{0,127})\/voice$/u;
export const VOICE_FRONT_SOCKET_PATH = "/api/device/v1/voice/front";
const PHONE_FRAME_BYTES = 256 * 1024;
const FRONT_FRAME_BYTES = 1024 * 1024;
const PING_MS = 5_000;
const LET_GO_MS = 2_000;
const CLOSED_NORMALLY = 1000;
const CLOSED_BAD_DATA = 1007;

export interface DeviceVoiceCallRequest {
  readonly authentication: GatewayAuthenticationContext;
  readonly deviceId: string;
  readonly threadId: string;
  readonly callId: string;
}

export interface DeviceVoiceCallLine {
  joined(phone: VoicePhone): void;
  sound(sound: Uint8Array): void;
  received(frame: VoicePhoneFrame): void;
  left(): void;
}

export interface DeviceVoiceCallOptions {
  readonly open: (request: DeviceVoiceCallRequest) => Promise<DeviceVoiceCallLine>;
  readonly fronts: VoiceFrontLines;
  readonly close: () => Promise<void>;
}

export function readVoiceCallQuery(rawQuery: string): string | null {
  const parameters = new URLSearchParams(rawQuery);
  const callId = parameters.get("call") ?? "";
  return parameters.size === 1 && VOICE_CALL_ID_PATTERN.test(callId) ? callId : null;
}

function bytes(data: RawData): Uint8Array {
  if (Array.isArray(data)) return Buffer.concat(data);
  return data instanceof ArrayBuffer ? new Uint8Array(data) : data;
}

function hangUp(socket: WebSocket, code: number): void {
  if (socket.readyState === socket.CLOSED) return;
  socket.close(code);
  const timer = setTimeout(() => socket.terminate(), LET_GO_MS);
  socket.once("close", () => clearTimeout(timer));
}

function dropWhenSilent(socket: WebSocket): void {
  let answered = true;
  socket.on("pong", () => {
    answered = true;
  });
  const timer = setInterval(() => {
    if (!answered) {
      socket.terminate();
      return;
    }
    answered = false;
    socket.ping();
  }, PING_MS);
  socket.on("close", () => clearInterval(timer));
  socket.on("error", () => socket.terminate());
}

function joinPhone(socket: WebSocket, line: DeviceVoiceCallLine): void {
  dropWhenSilent(socket);
  const open = () => socket.readyState === socket.OPEN;
  socket.on("message", (data, binary) => {
    if (binary) {
      const sound = bytes(data);
      if (sound.byteLength % 2 === 0) line.sound(sound);
      else hangUp(socket, CLOSED_BAD_DATA);
      return;
    }
    let frame: VoicePhoneFrame;
    try {
      frame = parseVoicePhoneFrame(data.toString());
    } catch {
      hangUp(socket, CLOSED_BAD_DATA);
      return;
    }
    line.received(frame);
  });
  socket.on("close", () => line.left());
  line.joined({
    send: (message: VoicePhoneMessage) => {
      if (!open()) return;
      socket.send(JSON.stringify(message));
      if (message.type === "ended") hangUp(socket, CLOSED_NORMALLY);
    },
    play: (sound) => {
      if (open()) socket.send(sound);
    },
    leave: () => hangUp(socket, CLOSED_NORMALLY),
  });
}

export interface DeviceVoiceCallUpgrades {
  phone(
    request: IncomingMessage,
    socket: Duplex,
    head: Buffer,
    asked: DeviceVoiceCallRequest,
  ): Promise<void>;
  front(request: IncomingMessage, socket: Duplex, head: Buffer): boolean;
}

export function deviceVoiceCallUpgrades(
  options: DeviceVoiceCallOptions,
  closing: AbortSignal,
): DeviceVoiceCallUpgrades {
  closing.addEventListener("abort", () => void options.close(), { once: true });
  const phones = new WebSocketServer({
    noServer: true,
    maxPayload: PHONE_FRAME_BYTES,
    perMessageDeflate: false,
  });
  const fronts = new WebSocketServer({
    noServer: true,
    maxPayload: FRONT_FRAME_BYTES,
    perMessageDeflate: false,
  });
  return {
    async phone(request, socket, head, asked) {
      const line = await options.open(asked);
      if (socket.destroyed) {
        line.left();
        return;
      }
      phones.handleUpgrade(request, socket, head, (connection) => joinPhone(connection, line));
    },
    front(request, socket, head) {
      const line = options.fronts.claim(request.headers.authorization);
      if (!line) return false;
      fronts.handleUpgrade(request, socket, head, (connection) => {
        dropWhenSilent(connection);
        connection.on("message", (data, binary) =>
          line.received(binary ? bytes(data) : data.toString()),
        );
        connection.on("close", () => line.disconnected());
        line.connected({
          send: (frame) => {
            if (connection.readyState === connection.OPEN) connection.send(frame);
          },
          close: () => hangUp(connection, CLOSED_NORMALLY),
        });
      });
      return true;
    },
  };
}
