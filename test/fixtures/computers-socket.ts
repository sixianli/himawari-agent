import { spawn } from "node:child_process";
import type { Server } from "node:net";
import { serveUserComputers } from "../../packages/runtime-sandbox/src/user-computer/protocol.ts";
import { type ComputerOnThisMachine, chromiumEnv, PROGRAM } from "./browser-tool-harness.ts";

export function browserEnvironment(computer: ComputerOnThisMachine): Record<string, string> {
  return {
    PATH: process.env["PATH"] ?? "",
    HOME: computer.home,
    HTTP_PROXY: computer.pageProxy ?? "",
    HTTPS_PROXY: computer.pageProxy ?? "",
    ...chromiumEnv(),
  };
}

export function serveThisComputer(
  computer: ComputerOnThisMachine,
  socketPath: string,
  onLive: (stream: NodeJS.ReadWriteStream) => NodeJS.ReadWriteStream = (stream) => stream,
): Promise<Server> {
  return serveUserComputers(
    {
      exec: (input: Parameters<ComputerOnThisMachine["exec"]>[0]) => computer.exec(input),
      live: async (
        { ownerId: _owner, ...first }: Record<string, unknown>,
        stream: NodeJS.ReadWriteStream,
      ) => {
        const child = spawn(process.execPath, [PROGRAM, "live"], {
          env: browserEnvironment(computer),
          stdio: ["pipe", "pipe", "ignore"],
        });
        child.stdin.on("error", () => undefined);
        child.stdin.write(`${JSON.stringify(first)}\n`);
        onLive(stream).pipe(child.stdin);
        child.stdout.pipe(stream);
        stream.once("close", () => child.kill("SIGKILL"));
      },
    } as never,
    socketPath,
  );
}
