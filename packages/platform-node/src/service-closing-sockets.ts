import type { WebSocketServer } from "ws";

const SERVICE_RESTART = 1012;

export function closeSocketsWithService(sockets: WebSocketServer, closing: AbortSignal): void {
  closing.addEventListener(
    "abort",
    () => {
      for (const socket of sockets.clients) socket.close(SERVICE_RESTART);
    },
    { once: true },
  );
}
