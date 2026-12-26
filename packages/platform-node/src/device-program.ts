import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import { pipeline } from "node:stream";
import type { GatewayAuthenticationContext } from "@himawari-agent/application";
import { createWebSocketStream, type WebSocket, WebSocketServer } from "ws";
import { socketsOfService } from "./service-closing-sockets.js";

export const DEVICE_PROGRAM_CONNECTION_PATH =
  /^\/api\/device\/v1\/threads\/([A-Za-z0-9][A-Za-z0-9._:-]{0,127})\/program\/connection$/u;
export const DEVICE_PROGRAM_MESSAGE_BYTES = 1024 * 1024;
const PORT_QUERY = /^port=([1-9][0-9]{0,4})$/u;
const VERSION_QUERY = /^version=([1-9][0-9]{0,5})$/u;
const LARGEST_PORT = 65_535;
const HEARTBEAT_MS = 30_000;

export interface DeviceProgramRequest {
  readonly authentication: GatewayAuthenticationContext;
  readonly threadId: string;
}

export interface DeviceProgramVersionRequest extends DeviceProgramRequest {
  readonly version: number | null;
}

export type DeviceProgramState = "ready" | "starting" | "stopped" | "failed";

export interface DeviceProgram {
  readonly name: string;
  readonly url: string;
  readonly state: DeviceProgramState;
  readonly log?: string;
}

export interface DeviceProgramView {
  readonly state: "none" | "unreadable" | "checking" | "waiting" | "known";
  readonly programs: readonly DeviceProgram[];
}

export interface DeviceProgramPort {
  look(request: DeviceProgramVersionRequest): Promise<DeviceProgramView>;
  open(request: DeviceProgramVersionRequest): Promise<DeviceProgramView>;
  connect(request: DeviceProgramRequest & { readonly port: number }): Promise<Duplex>;
}

export class DeviceProgramNotRunning extends Error {
  readonly statusCode = 409;
  constructor() {
    super("DEVICE_PROGRAM_NOT_RUNNING");
  }
}

export function readProgramVersion(rawQuery: string): number | null | undefined {
  if (rawQuery === "") return null;
  const version = VERSION_QUERY.exec(rawQuery)?.[1];
  return version === undefined ? undefined : Number(version);
}

export function readProgramPort(rawQuery: string): number | null {
  const port = Number(PORT_QUERY.exec(rawQuery)?.[1] ?? 0);
  return port > 0 && port <= LARGEST_PORT ? port : null;
}

function keepAlive(socket: WebSocket, everyMs: number): void {
  let answered = true;
  const timer = setInterval(() => {
    if (!answered) {
      socket.terminate();
      return;
    }
    answered = false;
    socket.ping();
  }, everyMs);
  socket.on("pong", () => {
    answered = true;
  });
  socket.on("close", () => clearInterval(timer));
}

export function deviceProgramConnections(closing: AbortSignal, heartbeatMs = HEARTBEAT_MS) {
  const sockets = new WebSocketServer({
    noServer: true,
    maxPayload: DEVICE_PROGRAM_MESSAGE_BYTES,
    perMessageDeflate: false,
  });
  const upgrade = socketsOfService(sockets, closing);
  return (request: IncomingMessage, socket: Duplex, head: Buffer, program: Duplex): void =>
    upgrade(request, socket, head, (connection) => {
      keepAlive(connection, heartbeatMs);
      const device = createWebSocketStream(connection, { allowHalfOpen: false });
      pipeline(device, program, device, () => {
        device.destroy();
        program.destroy();
      });
    });
}
