import type { WebSocket } from "ws";

export function dropWhenSilent(socket: WebSocket, everyMs: number): void {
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
  }, everyMs);
  socket.on("close", () => clearInterval(timer));
  socket.on("error", () => socket.terminate());
}
