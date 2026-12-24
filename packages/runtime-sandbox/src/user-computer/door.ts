import { connect, type Socket } from "node:net";
import type { Duplex } from "node:stream";
import { PROJECT_DOOR_PORT, UserComputerError } from "./types.ts";

const LINE_FEED = 0x0a;
const OPENED = "+";

export function readFirstLine(socket: Socket, limit: number): Promise<string> {
  return new Promise((resolve, reject) => {
    let received = Buffer.alloc(0);
    const finish = (settle: () => void) => {
      socket.pause();
      socket.off("data", onData);
      socket.off("close", onClose);
      socket.off("error", onError);
      settle();
    };
    const onData = (chunk: Buffer) => {
      received = Buffer.concat([received, chunk]);
      const end = received.indexOf(LINE_FEED);
      if (end < 0 && received.length <= limit) return;
      finish(() => {
        if (end < 0) {
          reject(new Error("COMPUTER_MESSAGE_TOO_LARGE"));
          return;
        }
        if (end + 1 < received.length) socket.unshift(received.subarray(end + 1));
        resolve(received.subarray(0, end).toString("utf8"));
      });
    };
    const onClose = () => finish(() => reject(new Error("COMPUTER_CONNECTION_CLOSED")));
    const onError = (error: Error) => finish(() => reject(error));
    socket.on("data", onData);
    socket.on("close", onClose);
    socket.on("error", onError);
  });
}

export async function connectToProgram(
  address: string,
  port: number,
  waitMs: number,
  doorPort = PROJECT_DOOR_PORT,
): Promise<Socket> {
  const socket = connect({ host: address, port: doorPort });
  const timer = setTimeout(() => socket.destroy(), waitMs);
  try {
    socket.write(`${port}\n`);
    if ((await readFirstLine(socket, OPENED.length + 1)) !== OPENED) throw new Error("REFUSED");
    socket.on("error", () => socket.destroy());
    return socket;
  } catch {
    socket.on("error", () => undefined);
    socket.destroy();
    throw new UserComputerError("COMPUTER_PROGRAM_NOT_RUNNING", String(port));
  } finally {
    clearTimeout(timer);
  }
}

export function join(one: Duplex, other: Duplex): Promise<void> {
  return new Promise((resolve) => {
    let open = 2;
    const over = (peer: Duplex) => () => {
      peer.end();
      open -= 1;
      if (open === 0) resolve();
    };
    one.once("close", over(other));
    other.once("close", over(one));
    one.on("error", () => one.destroy());
    other.on("error", () => other.destroy());
    one.pipe(other);
    other.pipe(one);
  });
}
