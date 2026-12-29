import { spawn } from "node:child_process";
import {
  access,
  chmod,
  copyFile,
  cp,
  mkdir,
  readdir,
  readFile,
  rm,
  symlink,
} from "node:fs/promises";
import type { Server } from "node:http";
import { type AddressInfo, connect } from "node:net";
import path from "node:path";
import {
  type EgressTraffic,
  PROJECT_PROGRAM,
  type ProjectLine,
  type UserComputerProjects,
  type UserComputers,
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
    readonly proxyPort?: number;
    readonly proxyUrl?: string;
  }>,
): UserComputers {
  return {
    exec: async (input) => {
      if (!input.project) throw new Error("PROJECT_REQUIRED");
      const { home, proxyPort, proxyUrl } = await place(input.project);
      const proxy = proxyUrl ?? `http://127.0.0.1:${proxyPort}`;
      return new Promise((resolve, reject) => {
        const [program = "", ...args] = input.argv;
        const child = spawn(program, args, {
          cwd: home,
          env: {
            HOME: home,
            PATH: `${home}/bin:${path.dirname(process.execPath)}:/usr/bin:/bin`,
            HIMAWARI_PI_LIVE: `${home}/live`,
            HTTP_PROXY: proxy,
            http_proxy: proxy,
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

export interface LimitedLine {
  readonly line: string;
  readonly sites: readonly string[];
  readonly filesAlreadyThere: boolean;
}

const present = (file: string) =>
  access(file).then(
    () => true,
    () => false,
  );

async function stopPrograms(live: string): Promise<void> {
  for (const run of await readdir(live).catch(() => [] as string[])) {
    const pid = Number(await readFile(path.join(live, run, "pi.pid"), "utf8").catch(() => ""));
    if (pid > 0)
      try {
        process.kill(-pid, "SIGKILL");
      } catch {}
  }
}

export class LocalProjects implements UserComputerProjects {
  readonly limits: LimitedLine[] = [];
  readonly closed: string[] = [];
  readonly #lines = new Map<string, string>();
  readonly #options: {
    readonly kept: string;
    readonly home: (line: string) => string;
    readonly forget: (line: string) => void;
    readonly traffic: (line: string) => Promise<EgressTraffic>;
  };

  constructor(options: {
    readonly kept: string;
    readonly home: (line: string) => string;
    readonly forget: (line: string) => void;
    readonly traffic: (line: string) => Promise<EgressTraffic>;
  }) {
    this.#options = options;
  }

  async opened({ project, line }: Pick<ProjectLine, "project" | "line">): Promise<boolean> {
    this.#lines.set(line, project);
    const kept = this.#keptFor(project);
    if (!(await present(kept))) return false;
    await cp(kept, this.#options.home(line), { recursive: true, verbatimSymlinks: true });
    return true;
  }

  async keepProjectLine({ project, line }: ProjectLine) {
    const home = this.#options.home(line);
    if (!(await present(home))) return { kept: false };
    await cp(home, this.#keptFor(project), {
      recursive: true,
      verbatimSymlinks: true,
      filter: (source) => source !== path.join(home, "live"),
    });
    return { kept: true };
  }

  async limitProjectLine({ line, sites }: ProjectLine & { readonly sites: readonly string[] }) {
    this.limits.push({
      line,
      sites,
      filesAlreadyThere: await present(path.join(this.#options.home(line), "work/files")),
    });
    return { sites };
  }

  readProjectTraffic({ line }: ProjectLine) {
    return this.#options.traffic(line);
  }

  allows(line: string, target: string): boolean {
    const sites = this.limits.findLast((limit) => limit.line === line)?.sites;
    return sites === undefined || sites.includes(target.replace(/:\d+$/u, ""));
  }

  async closeProjectLine({ line }: ProjectLine) {
    if (!this.#lines.delete(line)) return { closed: false };
    const home = this.#options.home(line);
    await stopPrograms(path.join(home, "live"));
    await rm(home, { recursive: true, force: true, maxRetries: 5 });
    this.#options.forget(line);
    this.closed.push(line);
    return { closed: true };
  }

  async closeProject({ ownerId, project }: Pick<ProjectLine, "ownerId" | "project">) {
    let closed = 0;
    for (const [line, of] of [...this.#lines])
      if (of === project && (await this.closeProjectLine({ ownerId, project, line })).closed)
        closed += 1;
    await rm(this.#keptFor(project), { recursive: true, force: true });
    return { closed };
  }

  #keptFor(project: string): string {
    return path.join(this.#options.kept, project.slice(-16));
  }
}
