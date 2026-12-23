import type { Socket } from "node:net";

export function eachLine(socket: Socket, take: (line: string) => void): void {
  let buffer = "";
  socket.setEncoding("utf8");
  socket.on("data", (chunk: string) => {
    buffer += chunk;
    for (let end = buffer.indexOf("\n"); end >= 0; end = buffer.indexOf("\n")) {
      const line = buffer.slice(0, end);
      buffer = buffer.slice(end + 1);
      try {
        take(line);
      } catch {
        socket.destroy();
        return;
      }
    }
  });
}
