import {
  ApplicationPortError,
  PORT_ERROR_CODES,
  type ProjectLineRecord,
} from "@himawari-agent/application";
import {
  DeviceProgramNotRunning,
  type DeviceProgramPort,
  type DeviceProgramRequest,
  type DeviceProgramView,
} from "@himawari-agent/platform-node";
import {
  ANY_PUBLIC_SITE,
  PROJECT_DOOR_PORT,
  PROJECT_PROGRAM,
  type UserComputerClient,
  UserComputerError,
  type UserComputers,
} from "@himawari-agent/runtime-sandbox/computers";
import type { ProductionProjects } from "./production-projects.js";

export interface ProductionProjectProgramOptions {
  readonly ownerId: string;
  readonly projects: Pick<ProductionProjects, "lineOf" | "doing">;
  readonly computers: UserComputers & Pick<UserComputerClient, "door">;
  readonly now: () => number;
  readonly doorPort?: number;
}

const CALL_MS = 60_000;
const REPLY_BYTES = 256 * 1024;
const WAITING_CODES = new Set(["COMPUTER_WAITING_FOR_MEMORY", "COMPUTER_WAITING_FOR_DISK"]);
const CHECKING: DeviceProgramView = Object.freeze({ state: "checking", programs: [] });
const WAITING: DeviceProgramView = Object.freeze({ state: "waiting", programs: [] });
const CONTROL = `exec flock -o "$HOME" ${PROJECT_PROGRAM} "$0" "$HOME/work" "$@"`;

export class ProductionProjectProgram implements DeviceProgramPort {
  readonly #options: ProductionProjectProgramOptions;

  constructor(options: ProductionProjectProgramOptions) {
    this.#options = options;
  }

  async look(request: DeviceProgramRequest): Promise<DeviceProgramView> {
    const line = await this.#line(request);
    if (this.#options.projects.doing(line.threadId) === "checking") return CHECKING;
    return this.#ask(line, ["look"]);
  }

  async open(request: DeviceProgramRequest): Promise<DeviceProgramView> {
    const line = await this.#line(request);
    const doing = this.#options.projects.doing(line.threadId);
    if (doing === "checking") return CHECKING;
    return this.#ask(line, [
      "start",
      String(this.#options.doorPort ?? PROJECT_DOOR_PORT),
      doing === "making" ? "beside" : "alone",
    ]);
  }

  async connect(request: DeviceProgramRequest & { readonly port: number }) {
    const line = await this.#line(request);
    if (this.#options.projects.doing(line.threadId) === "checking")
      throw new DeviceProgramNotRunning();
    try {
      return await this.#options.computers.door({
        ownerId: this.#options.ownerId,
        project: line.projectId,
        line: line.threadId,
        port: request.port,
      });
    } catch (error) {
      if (error instanceof UserComputerError && error.code === "COMPUTER_PROGRAM_NOT_RUNNING")
        throw new DeviceProgramNotRunning();
      throw error;
    }
  }

  async #line({ authentication, threadId }: DeviceProgramRequest): Promise<ProjectLineRecord> {
    if (authentication.ownerId !== this.#options.ownerId)
      throw new ApplicationPortError(
        PORT_ERROR_CODES.NOT_AUTHORITATIVE,
        "PROJECT_PROGRAM_SCOPE_MISMATCH",
      );
    const line = await this.#options.projects.lineOf(threadId);
    if (!line || line.checksThreadId !== null)
      throw new ApplicationPortError(PORT_ERROR_CODES.NOT_FOUND, "PROJECT_PROGRAM_NOT_FOUND");
    return line;
  }

  async #ask(line: ProjectLineRecord, argv: readonly string[]): Promise<DeviceProgramView> {
    try {
      const result = await this.#options.computers.exec({
        ownerId: this.#options.ownerId,
        project: { project: line.projectId, line: line.threadId },
        argv: ["bash", "-c", CONTROL, ...argv],
        allowedDomains: [ANY_PUBLIC_SITE],
        deadlineAt: new Date(this.#options.now() + CALL_MS).toISOString(),
        maxOutputBytes: REPLY_BYTES,
      });
      if (result.exitCode !== 0)
        throw new ApplicationPortError(
          PORT_ERROR_CODES.PROVIDER_FAILURE,
          "PROJECT_PROGRAM_CONTROL_FAILED",
        );
      const view = JSON.parse(new TextDecoder().decode(result.stdout)) as DeviceProgramView;
      return { state: view.state, programs: view.programs ?? [] };
    } catch (error) {
      if (error instanceof UserComputerError && WAITING_CODES.has(error.code)) return WAITING;
      throw error;
    }
  }
}
