import { createConnection, type Socket } from "node:net";
import {
  USER_COMPUTER_ERROR_CODES,
  type UserComputerDraftInput,
  type UserComputerDraftSettleResult,
  type UserComputerDrafts,
  UserComputerError,
  type UserComputerErrorCode,
  type UserComputerExecInput,
  type UserComputerExecResult,
  type UserComputerLiveInput,
  type UserComputerSeedInput,
  type UserComputerSeedResult,
  type UserComputers,
  type UserComputerWorkspaces,
} from "./types.ts";

export {
  ANY_PUBLIC_SITE,
  BROWSER_PROGRAM,
  COMPUTER_HOME,
  COMPUTER_RUNTIME,
  COMPUTER_WORKSPACE,
  type UserComputerDraftChange,
  type UserComputerDraftInput,
  type UserComputerDraftReport,
  type UserComputerDraftSettleResult,
  type UserComputerDrafts,
  UserComputerError,
  type UserComputerErrorCode,
  type UserComputerExecInput,
  type UserComputerExecResult,
  type UserComputerKind,
  type UserComputerLiveInput,
  type UserComputerSeedInput,
  type UserComputerSeedResult,
  type UserComputers,
  type UserComputerWorkspaces,
} from "./types.ts";

export interface ExecRequest {
  readonly method: "exec";
  readonly params: Omit<UserComputerExecInput, "stdin" | "signal"> & { readonly stdin?: string };
}

export interface LiveRequest {
  readonly method: "live";
  readonly params: UserComputerLiveInput;
}

export type UserComputerLiveMessage = Readonly<Record<string, unknown>>;

export interface UserComputerLiveChannel {
  send(message: UserComputerLiveMessage): void;
  onMessage(listener: (message: UserComputerLiveMessage) => void): void;
  onClose(listener: () => void): void;
  close(): void;
}

export interface SeedRequest {
  readonly method: "seed";
  readonly params: UserComputerSeedInput;
}

export interface DraftRequest {
  readonly method: "settle" | "close";
  readonly params: UserComputerDraftInput;
}

export interface EncodedExecResult {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
  readonly truncated: boolean;
}

export type Reply =
  | {
      readonly ok: true;
      readonly result: EncodedExecResult | UserComputerSeedResult | UserComputerDraftSettleResult;
    }
  | {
      readonly ok: false;
      readonly error: { readonly code: UserComputerErrorCode; readonly detail: string };
    };

export function readLine(socket: Socket, limit: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    const onData = (chunk: Buffer) => {
      const newline = chunk.indexOf(0x0a);
      const part = newline === -1 ? chunk : chunk.subarray(0, newline);
      size += part.length;
      if (size > limit) {
        cleanup();
        reject(new Error("COMPUTER_MESSAGE_TOO_LARGE"));
        return;
      }
      chunks.push(part);
      if (newline !== -1) {
        cleanup();
        resolve(Buffer.concat(chunks).toString("utf8"));
      }
    };
    const onEnd = () => {
      cleanup();
      reject(new Error("COMPUTER_CONNECTION_CLOSED"));
    };
    const onError = (error: Error) => {
      cleanup();
      reject(error);
    };
    const cleanup = () => {
      socket.off("data", onData);
      socket.off("end", onEnd);
      socket.off("error", onError);
    };
    socket.on("data", onData);
    socket.on("end", onEnd);
    socket.on("error", onError);
  });
}

export class UserComputerClient
  implements UserComputers, UserComputerWorkspaces, UserComputerDrafts
{
  private readonly socketPath: string;

  constructor(socketPath: string) {
    this.socketPath = socketPath;
  }

  async exec(input: UserComputerExecInput): Promise<UserComputerExecResult> {
    const { stdin, signal, ...rest } = input;
    const result = (await this.call(
      {
        method: "exec",
        params: {
          ...rest,
          ...(stdin === undefined ? {} : { stdin: Buffer.from(stdin).toString("base64") }),
        },
      },
      signal,
    )) as EncodedExecResult;
    return {
      exitCode: result.exitCode,
      stdout: new Uint8Array(Buffer.from(result.stdout, "base64")),
      stderr: new Uint8Array(Buffer.from(result.stderr, "base64")),
      truncated: result.truncated,
    };
  }

  live(input: UserComputerLiveInput): UserComputerLiveChannel {
    const socket = createConnection(this.socketPath);
    const messages: ((message: UserComputerLiveMessage) => void)[] = [];
    const closers: (() => void)[] = [];
    const waiting: string[] = [];
    let ready = false;
    let buffer = "";
    let closed = false;
    const finish = () => {
      if (closed) return;
      closed = true;
      for (const closer of closers) closer();
    };
    socket.on("error", () => socket.destroy());
    socket.on("close", finish);
    socket.once("connect", () => {
      socket.write(`${JSON.stringify({ method: "live", params: input } satisfies LiveRequest)}\n`);
    });
    socket.setEncoding("utf8");
    socket.on("data", (chunk: string) => {
      buffer += chunk;
      for (;;) {
        const end = buffer.indexOf("\n");
        if (end < 0) break;
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + 1);
        let message: UserComputerLiveMessage;
        try {
          message = JSON.parse(line) as UserComputerLiveMessage;
        } catch {
          socket.destroy();
          return;
        }
        if (!ready) {
          ready = true;
          for (const line of waiting.splice(0)) socket.write(line);
        }
        for (const listener of messages) listener(message);
      }
    });
    return {
      send: (message) => {
        if (closed) return;
        const line = `${JSON.stringify(message)}\n`;
        if (ready) socket.write(line);
        else waiting.push(line);
      },
      onMessage: (listener) => {
        messages.push(listener);
      },
      onClose: (listener) => {
        if (closed) listener();
        else closers.push(listener);
      },
      close: () => {
        socket.end();
      },
    };
  }

  async seedWorkspace(input: UserComputerSeedInput): Promise<UserComputerSeedResult> {
    return (await this.call({ method: "seed", params: input })) as UserComputerSeedResult;
  }

  async settleDraft(input: UserComputerDraftInput): Promise<UserComputerDraftSettleResult> {
    return (await this.call({ method: "settle", params: input })) as UserComputerDraftSettleResult;
  }

  async closeDraft(input: UserComputerDraftInput): Promise<UserComputerDraftSettleResult> {
    return (await this.call({ method: "close", params: input })) as UserComputerDraftSettleResult;
  }

  private call(
    request: ExecRequest | SeedRequest | DraftRequest,
    signal?: AbortSignal,
  ): Promise<EncodedExecResult | UserComputerSeedResult | UserComputerDraftSettleResult> {
    if (signal?.aborted) return Promise.reject(new UserComputerError("COMPUTER_CANCELLED"));
    return new Promise((resolve, reject) => {
      const socket = createConnection(this.socketPath);
      const cancel = () => {
        socket.destroy();
        reject(new UserComputerError("COMPUTER_CANCELLED"));
      };
      signal?.addEventListener("abort", cancel, { once: true });
      socket.once("close", () => signal?.removeEventListener("abort", cancel));
      socket.once("error", (error) =>
        reject(new UserComputerError("COMPUTER_UNAVAILABLE", error.message)),
      );
      socket.once("connect", () => {
        socket.write(`${JSON.stringify(request)}\n`);
        readLine(socket, Number.MAX_SAFE_INTEGER)
          .then((line) => {
            socket.destroy();
            const reply = JSON.parse(line) as Reply;
            if (reply.ok) {
              resolve(reply.result);
              return;
            }
            const code = USER_COMPUTER_ERROR_CODES.includes(reply.error.code)
              ? reply.error.code
              : "COMPUTER_UNAVAILABLE";
            reject(new UserComputerError(code, reply.error.detail));
          })
          .catch((error: unknown) => {
            socket.destroy();
            reject(
              new UserComputerError(
                "COMPUTER_UNAVAILABLE",
                error instanceof Error ? error.message : String(error),
              ),
            );
          });
      });
    });
  }
}
