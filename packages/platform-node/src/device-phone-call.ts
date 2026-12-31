import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import type {
  GatewayAuthenticationContext,
  PhoneCallScreen,
  PhoneCallWatcher,
  PhoneSoundFrom,
} from "@himawari-agent/application";
import { WebSocketServer } from "ws";
import { socketsOfService } from "./service-closing-sockets.js";
import { dropWhenSilent } from "./socket-heartbeat.js";

export const DEVICE_PHONE_CALL_PATH =
  /^\/api\/device\/v1\/phone\/calls\/([A-Za-z0-9][A-Za-z0-9._:-]{0,127})\/live$/u;
export const DEVICE_PHONE_NOTE_LIMIT = 300;
const MOST_BYTES_FROM_PHONE = 64 * 1024;
const HEARTBEAT_MS = 4_000;
const BAD_MESSAGE = 1007;
const SOUND_FROM: Readonly<Record<PhoneSoundFrom, number>> = { shop: 0, himawari: 1 };

export interface DevicePhoneCallRequest {
  readonly authentication: GatewayAuthenticationContext;
  readonly callId: string;
}

export interface DevicePhoneCallPort {
  watching(request: DevicePhoneCallRequest): (watcher: PhoneCallWatcher) => PhoneCallScreen;
}

function understood(screen: PhoneCallScreen, text: string): boolean {
  let message: Readonly<Record<string, unknown>>;
  try {
    message = Object(JSON.parse(text)) as typeof message;
  } catch {
    return false;
  }
  const { type, on, note } = message as { type?: unknown; on?: unknown; note?: unknown };
  if (type === "listen" && typeof on === "boolean") screen.listen(on);
  else if (type === "take_over" && typeof on === "boolean") screen.takeOver(on);
  else if (type === "write" && typeof note === "string" && note.trim())
    screen.write(note.replace(/\s+/gu, " ").trim().slice(0, DEVICE_PHONE_NOTE_LIMIT));
  else return false;
  return true;
}

export function devicePhoneCallUpgrade(
  phone: DevicePhoneCallPort,
  closing: AbortSignal,
  heartbeatMs = HEARTBEAT_MS,
) {
  const sockets = new WebSocketServer({
    noServer: true,
    maxPayload: MOST_BYTES_FROM_PHONE,
    perMessageDeflate: false,
  });
  const upgrade = socketsOfService(sockets, closing);
  return (
    request: IncomingMessage,
    socket: Duplex,
    head: Buffer,
    watched: DevicePhoneCallRequest,
  ): void => {
    const watch = phone.watching(watched);
    upgrade(request, socket, head, (connection) => {
      dropWhenSilent(connection, heartbeatMs);
      connection.on("error", () => connection.terminate());
      const send = (frame: string | Uint8Array) => {
        if (connection.readyState === connection.OPEN) connection.send(frame);
      };
      const screen = watch({
        changed: (call) => send(JSON.stringify({ type: "call", call })),
        sound: (from, pcm) => send(Buffer.concat([Buffer.of(SOUND_FROM[from]), pcm])),
        hush: () => send(JSON.stringify({ type: "hush" })),
      });
      connection.on("message", (data: Buffer, binary) => {
        if (binary) screen.ownerSound(data);
        else if (!understood(screen, data.toString())) connection.close(BAD_MESSAGE);
      });
      connection.once("close", () => screen.close());
    });
  };
}
