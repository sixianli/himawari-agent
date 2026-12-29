import { chmod, lstat, mkdir, unlink } from "node:fs/promises";
import net from "node:net";
import path from "node:path";
import process from "node:process";

export const UNIX_SOCKET_ERROR_CODES = Object.freeze({
  SOCKET_EXISTS: "UDS_SOCKET_EXISTS",
  SOCKET_REPLACED: "UDS_SOCKET_REPLACED",
} as const);

export class UnixSocketPathError extends Error {
  readonly code: (typeof UNIX_SOCKET_ERROR_CODES)[keyof typeof UNIX_SOCKET_ERROR_CODES];

  constructor(code: (typeof UNIX_SOCKET_ERROR_CODES)[keyof typeof UNIX_SOCKET_ERROR_CODES]) {
    super(code);
    this.name = "UnixSocketPathError";
    this.code = code;
  }
}

async function socketAcceptsConnections(socketPath: string): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.createConnection(socketPath);
    const finish = (active: boolean) => {
      socket.removeAllListeners();
      socket.destroy();
      resolve(active);
    };
    socket.setTimeout(100, () => finish(true));
    socket.once("connect", () => finish(true));
    socket.once("error", (error: NodeJS.ErrnoException) => {
      finish(error.code !== "ECONNREFUSED" && error.code !== "ENOENT");
    });
  });
}

export function maximumUnixSocketPathBytes(): number {
  return process.platform === "darwin" ? 103 : 107;
}

export function assertUnixSocketPathLength(socketPath: string): void {
  const maximum = maximumUnixSocketPathBytes();
  if (Buffer.byteLength(socketPath, "utf8") > maximum)
    throw new TypeError(`Unix socket path exceeds ${maximum} bytes`);
}

export interface UnixSocketIdentity {
  readonly dev: number;
  readonly ino: number;
}

export interface PrepareUnixSocketPathOptions {
  readonly adoptExistingDirectory?: boolean;
}

export async function prepareUnixSocketPath(
  socketPath: string,
  options: PrepareUnixSocketPathOptions = {},
): Promise<void> {
  if (!path.isAbsolute(socketPath) || path.normalize(socketPath) !== socketPath)
    throw new TypeError("Unix socket path must be absolute and normalized");
  assertUnixSocketPathLength(socketPath);
  const directory = path.dirname(socketPath);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  if (options.adoptExistingDirectory === false) {
    const info = await lstat(directory);
    if (
      !info.isDirectory() ||
      (typeof process.getuid === "function" && info.uid !== process.getuid()) ||
      (info.mode & 0o077) !== 0
    )
      throw new TypeError("Unix socket directory must be a private directory owned by the service");
  } else {
    await chmod(directory, 0o700);
  }
  try {
    const existing = await lstat(socketPath);
    if (
      !existing.isSocket() ||
      (typeof process.getuid === "function" && existing.uid !== process.getuid()) ||
      (await socketAcceptsConnections(socketPath))
    ) {
      throw new UnixSocketPathError(UNIX_SOCKET_ERROR_CODES.SOCKET_EXISTS);
    }
    const unchanged = await lstat(socketPath);
    if (unchanged.dev !== existing.dev || unchanged.ino !== existing.ino) {
      throw new UnixSocketPathError(UNIX_SOCKET_ERROR_CODES.SOCKET_REPLACED);
    }
    await unlink(socketPath);
  } catch (error) {
    if (error instanceof UnixSocketPathError) throw error;
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
}

export async function sealUnixSocket(socketPath: string): Promise<UnixSocketIdentity> {
  await chmod(socketPath, 0o600);
  const stats = await lstat(socketPath);
  return { dev: stats.dev, ino: stats.ino };
}

export async function removeUnixSocketFile(socketPath: string): Promise<void> {
  try {
    await unlink(socketPath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
}
