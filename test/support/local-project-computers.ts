import { spawn } from "node:child_process";
import { chmod, copyFile, mkdir, symlink } from "node:fs/promises";
import {
  request as httpRequest,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import { type AddressInfo, connect } from "node:net";
import path from "node:path";
import type { ProjectLine, UserComputers } from "@himawari-agent/runtime-sandbox/computers";
import {
  encodeProjectLine,
  PROJECT_LINE_HEADER,
  PROJECT_PROGRAM,
} from "@himawari-agent/runtime-sandbox/computers";

const piProgram = path.resolve("node_modules/@earendil-works/pi-coding-agent/dist/cli.js");

const projectProgram = path.resolve(
  "packages/runtime-sandbox/computer-image/project-tools/project-program.mjs",
);

export const listeningPort = (server: Server) => (server.address() as AddressInfo).port;

export function tunnelToItself(server: Server): void {
  server.on("connect", (_request, socket, head) => {
    const inner = connect(listeningPort(server), "127.0.0.1", () => {
      socket.write("HTTP/1.1 200 OK\r\n\r\n");
      inner.write(head);
      socket.pipe(inner).pipe(socket);
    });
    inner.on("error", () => socket.destroy());
    socket.on("error", () => inner.destroy());
  });
}

export function toProjectRelay(socketPath: string, line: ProjectLine) {
  return (incoming: IncomingMessage, response: ServerResponse): void => {
    const outgoing = httpRequest(
      {
        socketPath,
        method: incoming.method,
        path: new URL(incoming.url ?? "/", "http://relay").pathname,
        headers: { ...incoming.headers, [PROJECT_LINE_HEADER]: encodeProjectLine(line) },
      },
      (answer) => {
        response.writeHead(answer.statusCode ?? 502, answer.headers);
        answer.once("error", () => response.destroy());
        answer.once("aborted", () => response.destroy());
        answer.pipe(response);
      },
    );
    outgoing.once("error", () => response.destroy());
    response.once("close", () => outgoing.destroy());
    incoming.pipe(outgoing);
  };
}

export async function prepareLocalComputer(home: string): Promise<void> {
  await mkdir(path.join(home, "bin"), { recursive: true });
  await symlink(piProgram, path.join(home, "bin/pi"));
  const program = path.join(home, "bin", PROJECT_PROGRAM);
  await copyFile(projectProgram, program);
  await chmod(program, 0o755);
}

export function localComputers(
  place: (line: { readonly project: string; readonly line: string }) => Promise<{
    readonly home: string;
    readonly proxyPort: number;
  }>,
): UserComputers {
  return {
    exec: async (input) => {
      if (!input.project) throw new Error("PROJECT_REQUIRED");
      const { home, proxyPort } = await place(input.project);
      return new Promise((resolve, reject) => {
        const [program = "", ...args] = input.argv;
        const child = spawn(program, args, {
          cwd: home,
          env: {
            HOME: home,
            PATH: `${home}/bin:${path.dirname(process.execPath)}:/usr/bin:/bin`,
            HIMAWARI_PI_LIVE: `${home}/live`,
            HTTP_PROXY: `http://127.0.0.1:${proxyPort}`,
            http_proxy: `http://127.0.0.1:${proxyPort}`,
            no_proxy: "127.0.0.1",
          },
        });
        const out: Buffer[] = [];
        const err: Buffer[] = [];
        child.stdout.on("data", (data: Buffer) => out.push(data));
        child.stderr.on("data", (data: Buffer) => err.push(data));
        child.once("error", reject);
        const stop = () => child.kill("SIGKILL");
        input.signal?.addEventListener("abort", stop, { once: true });
        child.once("close", (code) => {
          if (input.signal?.aborted) reject(new Error("COMPUTER_CANCELLED"));
          else
            resolve({
              exitCode: code ?? -1,
              stdout: Buffer.concat(out),
              stderr: Buffer.concat(err),
              truncated: false,
            });
        });
        child.stdin.on("error", () => undefined);
        child.stdin.end(input.stdin ?? new Uint8Array());
      });
    },
  };
}
