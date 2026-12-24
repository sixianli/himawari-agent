import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import type { WebSocket, WebSocketServer } from "ws";

const SERVICE_RESTART = 1012;

export type ServiceSocketUpgrade = (
  request: IncomingMessage,
  carrier: Duplex,
  head: Buffer,
  open: (socket: WebSocket) => void,
) => void;

export function socketsOfService(
  sockets: WebSocketServer,
  closing: AbortSignal,
): ServiceSocketUpgrade {
  const carriers = new Map<WebSocket, Duplex>();
  closing.addEventListener(
    "abort",
    () => {
      for (const [socket, carrier] of carriers) {
        socket.close(SERVICE_RESTART);
        carrier.end(() => carrier.destroy());
      }
    },
    { once: true },
  );
  return (request, carrier, head, open) =>
    sockets.handleUpgrade(request, carrier, head, (socket) => {
      carriers.set(socket, carrier);
      socket.once("close", () => carriers.delete(socket));
      open(socket);
    });
}
