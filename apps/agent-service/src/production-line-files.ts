import path from "node:path";
import type { ProjectLineRecord } from "@himawari-agent/application";
import { ANY_PUBLIC_SITE, type UserComputers } from "@himawari-agent/runtime-sandbox/computers";
import { reachComputer } from "./project-computer-reach.js";

export const LINE_FILE_ERRORS = [
  "LINE_FILE_PATH_INVALID",
  "LINE_FILE_NOT_FOUND",
  "LINE_FILE_TOO_LARGE",
  "LINE_FILE_FAILED",
] as const;
export type LineFileErrorCode = (typeof LINE_FILE_ERRORS)[number];

export class LineFileError extends Error {
  readonly code: LineFileErrorCode;

  constructor(code: LineFileErrorCode, detail = "") {
    super(detail === "" ? code : `${code}: ${detail}`);
    this.name = "LineFileError";
    this.code = code;
  }
}

export interface LineFile {
  readonly path: string;
  readonly sizeBytes: number;
}

export interface ProjectLineFilesOptions {
  readonly ownerId: string;
  readonly computers: UserComputers;
  readonly now: () => string;
  readonly retryMs?: number;
  readonly unreachableMs?: number;
  readonly root?: "work" | "files";
}

type Line = Pick<ProjectLineRecord, "projectId" | "threadId"> &
  Partial<Pick<ProjectLineRecord, "checksThreadId" | "computer">>;

export const computerOf = (line: Line) => line.computer ?? line.checksThreadId ?? line.threadId;

const CALL_MS = 5 * 60_000;
const CHUNK_BYTES = 4 * 1024 * 1024;
const REPLY_BYTES = 4096;
const LISTED_FILES = 200;
const LIST_BYTES = 1024 * 1024;
const NOT_FOUND_EXIT = 44;
const TOO_LARGE_EXIT = 45;

const COMMANDS = String.raw`
set -eu
root="$HOME/$1"; shift
command="$1"; target="$root/$2"
case "$command" in
  start) mkdir -p "$(dirname "$target")"; cat > "$target" ;;
  more) truncate -s "$3" -- "$target"; cat >> "$target" ;;
  finish)
    if [ -e "$target" ]; then mv -f -- "$target" "$root/$3"; else [ -e "$root/$3" ]; fi
    ;;
  take)
    if [ -L "$target" ] || [ ! -f "$target" ]; then exit ${NOT_FOUND_EXIT}; fi
    if [ "$(stat -c %s -- "$target")" -gt "$3" ]; then exit ${TOO_LARGE_EXIT}; fi
    cat -- "$target"
    ;;
  part) if [ -L "$target" ] || [ ! -f "$target" ]; then exit ${NOT_FOUND_EXIT}; fi
    tail -c "+$(($3 + 1))" -- "$target" | head -c "$4"
    ;;
  list)
    [ -d "$target" ] || exit 0
    find "$target" -type f -printf '%s\t%P\0'
    ;;
esac
`;

function inWork(file: string): string {
  const normal = path.posix.normalize(file);
  if (
    file === "" ||
    file.includes("\0") ||
    normal === "." ||
    normal === ".." ||
    normal.startsWith("../") ||
    path.posix.isAbsolute(normal)
  )
    throw new LineFileError("LINE_FILE_PATH_INVALID");
  return normal;
}

export class ProjectLineFiles {
  readonly #options: ProjectLineFilesOptions;

  constructor(options: ProjectLineFilesOptions) {
    this.#options = options;
  }

  async put(line: Line, file: string, bytes: Uint8Array, signal?: AbortSignal): Promise<void> {
    const target = inWork(file);
    const part = path.posix.join(
      path.posix.dirname(target),
      `.${path.posix.basename(target)}.himawari-part`,
    );
    for (let offset = 0; offset === 0 || offset < bytes.byteLength; offset += CHUNK_BYTES)
      await this.#run(line, [offset === 0 ? "start" : "more", part, String(offset)], {
        stdin: bytes.subarray(offset, offset + CHUNK_BYTES),
        signal,
      });
    await this.#run(line, ["finish", part, target], { signal });
  }

  async take(
    line: Line,
    file: string,
    maximumBytes: number,
    signal?: AbortSignal,
  ): Promise<Uint8Array> {
    const taken = await this.#run(line, ["take", inWork(file), String(maximumBytes)], {
      bytes: maximumBytes + 1,
      signal,
    });
    if (taken.truncated || taken.stdout.byteLength > maximumBytes)
      throw new LineFileError("LINE_FILE_TOO_LARGE");
    return taken.stdout;
  }

  async *read(line: Line, file: string, signal?: AbortSignal): AsyncGenerator<Uint8Array> {
    const target = inWork(file);
    for (let offset = 0; ; offset += CHUNK_BYTES) {
      const { stdout } = await this.#run(
        line,
        ["part", target, String(offset), String(CHUNK_BYTES)],
        { bytes: CHUNK_BYTES, signal },
      );
      if (stdout.byteLength > 0 || offset === 0) yield stdout;
      if (stdout.byteLength < CHUNK_BYTES) return;
    }
  }

  async list(
    line: Line,
    directory: string,
    signal?: AbortSignal,
  ): Promise<{ readonly files: readonly LineFile[]; readonly more: boolean }> {
    const folder = inWork(directory);
    const { stdout, truncated } = await this.#run(line, ["list", folder], {
      bytes: LIST_BYTES,
      signal,
    });
    const found = new TextDecoder()
      .decode(stdout)
      .split("\0")
      .slice(0, -1)
      .map((entry) => {
        const tab = entry.indexOf("\t");
        return {
          path: path.posix.join(folder, entry.slice(tab + 1)),
          sizeBytes: Number(entry.slice(0, tab)),
        };
      })
      .sort((a, b) => (a.path < b.path ? -1 : 1));
    return { files: found.slice(0, LISTED_FILES), more: truncated || found.length > LISTED_FILES };
  }

  async #run(
    line: Line,
    argv: readonly string[],
    options: {
      readonly stdin?: Uint8Array;
      readonly bytes?: number;
      readonly signal?: AbortSignal | undefined;
    },
  ) {
    const { computers, ownerId, now, retryMs, unreachableMs, root = "work" } = this.#options;
    const result = await reachComputer(
      () =>
        computers.exec({
          ownerId,
          project: { project: line.projectId, line: computerOf(line) },
          argv: ["bash", "-c", COMMANDS, "himawari-files", root, ...argv],
          ...(options.stdin ? { stdin: options.stdin } : {}),
          allowedDomains: [ANY_PUBLIC_SITE],
          deadlineAt: new Date(Date.parse(now()) + CALL_MS).toISOString(),
          maxOutputBytes: options.bytes ?? REPLY_BYTES,
          ...(options.signal ? { signal: options.signal } : {}),
        }),
      { now: () => Date.parse(now()), retryMs, unreachableMs, signal: options.signal, waits: true },
    );
    if (result.exitCode === 0) return result;
    if (result.exitCode === NOT_FOUND_EXIT) throw new LineFileError("LINE_FILE_NOT_FOUND");
    if (result.exitCode === TOO_LARGE_EXIT) throw new LineFileError("LINE_FILE_TOO_LARGE");
    throw new LineFileError(
      "LINE_FILE_FAILED",
      new TextDecoder().decode(result.stderr).trim().slice(-300),
    );
  }
}
