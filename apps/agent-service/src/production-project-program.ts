import {
  ApplicationPortError,
  PORT_ERROR_CODES,
  type ProjectLineRecord,
} from "@himawari-agent/application";
import {
  DeviceProgramNotRunning,
  type DeviceProgramPort,
  type DeviceProgramRequest,
  type DeviceProgramVersionRequest,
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
import { versionTag } from "./production-project-repository.js";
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
const NO_SUCH_VERSION = 44;
const IN_THE_FOLDER = String.raw`
set -eu
command="$1" tag="$2"; shift 2
folder="$HOME/work"
if [ -n "$tag" ]; then
  if ! wanted="$(git -C "$folder" rev-parse -q --verify "refs/tags/$tag^{commit}" 2>/dev/null)"; then exit ${NO_SUCH_VERSION}; fi
  folder="$HOME/.himawari/earlier"
  if [ "$(git -C "$folder" rev-parse -q --verify HEAD 2>/dev/null)" != "$wanted" ]; then
    rm -rf "$folder"
    git clone -q --no-checkout "$HOME/work" "$folder"
    git -C "$folder" checkout -q --detach "$wanted"
  fi
fi
exec ${PROJECT_PROGRAM} "$command" "$folder" "$@"
`;
const CONTROL = `exec flock -o "$HOME" bash -c "$0" himawari-project "$@"`;

export class ProductionProjectProgram implements DeviceProgramPort {
  readonly #options: ProductionProjectProgramOptions;

  constructor(options: ProductionProjectProgramOptions) {
    this.#options = options;
  }

  async look(request: DeviceProgramVersionRequest): Promise<DeviceProgramView> {
    const line = await this.#line(request);
    if (this.#options.projects.doing(line.threadId) === "checking") return CHECKING;
    return this.#ask(line, request.version, "look");
  }

  async open(request: DeviceProgramVersionRequest): Promise<DeviceProgramView> {
    const line = await this.#line(request);
    const doing = this.#options.projects.doing(line.threadId);
    if (doing === "checking") return CHECKING;
    if (doing === "making" && request.version !== null)
      throw new ApplicationPortError(PORT_ERROR_CODES.CONFLICT, "PROJECT_PROGRAM_BEING_MADE");
    return this.#ask(
      line,
      request.version,
      "start",
      String(this.#options.doorPort ?? PROJECT_DOOR_PORT),
      doing === "making" ? "beside" : "alone",
    );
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

  async #ask(
    line: ProjectLineRecord,
    version: number | null,
    command: string,
    ...rest: readonly string[]
  ): Promise<DeviceProgramView> {
    try {
      const result = await this.#options.computers.exec({
        ownerId: this.#options.ownerId,
        project: { project: line.projectId, line: line.threadId },
        argv: [
          "bash",
          "-c",
          CONTROL,
          IN_THE_FOLDER,
          command,
          version === null ? "" : versionTag(version),
          ...rest,
        ],
        allowedDomains: [ANY_PUBLIC_SITE],
        deadlineAt: new Date(this.#options.now() + CALL_MS).toISOString(),
        maxOutputBytes: REPLY_BYTES,
      });
      if (result.exitCode === NO_SUCH_VERSION)
        throw new ApplicationPortError(PORT_ERROR_CODES.NOT_FOUND, "PROJECT_VERSION_NOT_FOUND");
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
