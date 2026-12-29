import { randomInt } from "node:crypto";
import { createSocket } from "node:dgram";
import { createServer } from "node:net";

const LOOPBACK = "127.0.0.1";
const BELOW_WHAT_THE_SYSTEM_HANDS_OUT = Object.freeze({ from: 20_000, to: 32_768 });
const TRIES = 200;

const claim = (port: number) =>
  new Promise<boolean>((resolve) => {
    const kept = createSocket("udp4");
    kept.once("error", () => {
      kept.close();
      resolve(false);
    });
    kept.bind({ port, address: LOOPBACK, exclusive: true }, () => {
      kept.unref();
      resolve(true);
    });
  });

const nobodyListens = (port: number) =>
  new Promise<boolean>((resolve) => {
    const server = createServer();
    server.once("error", () => resolve(false));
    server.listen(port, LOOPBACK, () => server.close(() => resolve(true)));
  });

export async function ownPort(): Promise<number> {
  const { from, to } = BELOW_WHAT_THE_SYSTEM_HANDS_OUT;
  for (let tried = 0; tried < TRIES; tried += 1) {
    const port = randomInt(from, to);
    if ((await claim(port)) && (await nobodyListens(port))) return port;
  }
  throw new Error("TEST_PORTS_ALL_TAKEN");
}
