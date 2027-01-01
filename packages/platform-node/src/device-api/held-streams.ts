import type { Readable } from "node:stream";
import type { FastifyRequest } from "fastify";
import type { DeviceStreamDiagnostic } from "../paired-device-service.js";
import { DEVICE_API_PREFIX, type DeviceApiRouteOptions, rawQuery } from "./ports.js";

interface HeldDeviceStream {
  readonly path: string;
  readonly stream: Readable;
  readonly connection: NodeJS.EventEmitter & { destroy(): unknown };
  readonly openedAt: number;
}

export type HeldDeviceStreams = Map<string, HeldDeviceStream[]>;

const REOPEN_NUMBERS = ["lastConnected", "lastStatus", "lastError", "offline", "attempts"] as const;
const DROP_REASON = /^[A-Za-z]{1,24}$/;
const REPORTED_NUMBER = /^-?\d{1,9}$/;

function reopenReport(query: string): Partial<DeviceStreamDiagnostic> {
  const params = new URLSearchParams(query);
  const lastDrop = params.get("lastDrop");
  if (lastDrop === null || !DROP_REASON.test(lastDrop)) return {};
  const report: Record<string, string | number> = { lastDrop };
  for (const key of REOPEN_NUMBERS) {
    const value = params.get(key);
    if (value !== null && REPORTED_NUMBER.test(value)) report[key] = Number(value);
  }
  return report;
}

function holdDeviceStream(
  held: HeldDeviceStreams,
  deviceId: string,
  path: string,
  stream: Readable,
  maximum: number,
  connection: NodeJS.EventEmitter & { destroy(): unknown },
  report: (diagnostic: DeviceStreamDiagnostic) => void,
): void {
  const open = held.get(deviceId) ?? [];
  const entry: HeldDeviceStream = { path, stream, connection, openedAt: Date.now() };
  const heldSeconds = (since: number) => Math.round((Date.now() - since) / 1000);
  while (open.length >= maximum) {
    const oldest = open.shift();
    if (!oldest) break;
    report({
      event: "device.stream_replaced",
      deviceId,
      path,
      heldSeconds: heldSeconds(oldest.openedAt),
    });
    oldest.stream.destroy();
    oldest.connection.destroy();
  }
  open.push(entry);
  held.set(deviceId, open);
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    report({
      event: "device.stream_closed",
      deviceId,
      path,
      heldSeconds: heldSeconds(entry.openedAt),
    });
    const remaining = (held.get(deviceId) ?? []).filter((other) => other !== entry);
    if (remaining.length > 0) held.set(deviceId, remaining);
    else held.delete(deviceId);
  };
  stream.once("close", release);
  stream.once("error", release);
  connection.once("close", () => {
    release();
    stream.destroy();
  });
}

function reconnectFrame(reasonCode: string): string {
  return `event: device.reconnect\ndata: ${JSON.stringify({ reasonCode })}\n\n`;
}

export async function* boundedStream(
  source: AsyncGenerator<string>,
  maximumMilliseconds: number,
  handover?: AbortSignal,
): AsyncGenerator<string> {
  const deadline = Date.now() + maximumMilliseconds;
  const iterator = source[Symbol.asyncIterator]();
  try {
    while (true) {
      if (handover?.aborted) {
        yield reconnectFrame("SERVICE_HANDOVER");
        return;
      }
      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        yield reconnectFrame("CONNECTION_MAX_LIFETIME");
        return;
      }
      let timer: ReturnType<typeof setTimeout> | undefined;
      let onHandover: (() => void) | undefined;
      const next = await Promise.race([
        iterator.next(),
        new Promise<"deadline">((resolve) => {
          timer = setTimeout(() => resolve("deadline"), remaining);
        }),
        new Promise<"handover">((resolve) => {
          onHandover = () => resolve("handover");
          handover?.addEventListener("abort", onHandover, { once: true });
        }),
      ]);
      if (timer) clearTimeout(timer);
      if (onHandover) handover?.removeEventListener("abort", onHandover);
      if (next === "deadline" || next === "handover") continue;
      if (next.done) return;
      yield next.value;
    }
  } finally {
    void iterator.return?.(undefined).catch(() => undefined);
  }
}

export type HoldStream = (
  request: FastifyRequest,
  deviceId: string,
  stream: Readable,
  maximum: number,
  connection: NodeJS.EventEmitter & { destroy(): unknown },
) => void;

export function streamHolder(
  options: Pick<DeviceApiRouteOptions, "devices">,
  heldStreams: HeldDeviceStreams,
): HoldStream {
  return (request, deviceId, stream, maximum, connection) => {
    const path = request.url.slice(DEVICE_API_PREFIX.length + 1).split("?")[0] ?? "";
    options.devices.reportStream({
      event: "device.stream_opened",
      deviceId,
      path,
      ...reopenReport(rawQuery(request)),
    });
    holdDeviceStream(heldStreams, deviceId, path, stream, maximum, connection, (diagnostic) =>
      options.devices.reportStream(diagnostic),
    );
  };
}
