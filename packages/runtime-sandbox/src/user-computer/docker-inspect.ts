import { request } from "node:http";
import type { DockerCommand } from "./docker-command.ts";

export type DockerInspect = (
  kind: "container" | "network",
  name: string,
  timeoutMs: number,
) => Promise<unknown>;

const SOCKET_ADDRESS = "unix://";
const MAXIMUM_ANSWER_BYTES = 4 * 1024 * 1024;

export function dockerInspect(host: string | null, docker: DockerCommand): DockerInspect {
  if (host?.startsWith(SOCKET_ADDRESS)) return askSocket(host.slice(SOCKET_ADDRESS.length));
  return async (kind, name, timeoutMs) => {
    const result = await docker([kind, "inspect", "--format", "{{json .}}", name], {
      timeoutMs,
      maxOutputBytes: MAXIMUM_ANSWER_BYTES,
    });
    return result.exitCode === 0 ? JSON.parse(result.stdout) : null;
  };
}

function askSocket(socketPath: string): DockerInspect {
  return (kind, name, timeoutMs) =>
    new Promise((resolve, reject) => {
      const asked = encodeURIComponent(name);
      const sent = request(
        {
          socketPath,
          path: kind === "container" ? `/containers/${asked}/json` : `/networks/${asked}`,
          agent: false,
          headers: { host: "docker" },
          signal: AbortSignal.timeout(timeoutMs),
        },
        (response) => {
          const chunks: Buffer[] = [];
          let size = 0;
          response.on("data", (chunk: Buffer) => {
            size += chunk.length;
            if (size > MAXIMUM_ANSWER_BYTES) response.destroy(new Error("DOCKER_ANSWER_TOO_LARGE"));
            else chunks.push(chunk);
          });
          response.on("error", reject);
          response.on("end", () => {
            if (response.statusCode === 404) return resolve(null);
            const body = Buffer.concat(chunks).toString("utf8");
            if (response.statusCode !== 200)
              return reject(new Error(`DOCKER_ANSWERED_${response.statusCode} ${body}`));
            try {
              resolve(JSON.parse(body));
            } catch (cause) {
              reject(cause);
            }
          });
        },
      );
      sent.on("error", reject);
      sent.end();
    });
}
