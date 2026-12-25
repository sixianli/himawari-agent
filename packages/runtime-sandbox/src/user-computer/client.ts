import { createConnection, type Socket } from "node:net";
import { readFirstLine } from "./door.ts";
import type { EgressReview, EgressSubmission } from "./egress-review.ts";
import type { EgressTraffic } from "./egress-traffic.ts";
import type { GithubAccessOf } from "./github-egress.ts";
import { eachLine } from "./line-stream.ts";
import type { ProjectLine } from "./project-line.ts";
import {
  computerCommandUnknown,
  type ProjectLineLimit,
  USER_COMPUTER_ERROR_CODES,
  type UserComputerAttachInput,
  type UserComputerCommands,
  type UserComputerDoorInput,
  type UserComputerDraftApplyResult,
  type UserComputerDraftFile,
  type UserComputerDraftInput,
  type UserComputerDraftNews,
  type UserComputerDraftNewsInput,
  type UserComputerDraftPathInput,
  type UserComputerDraftReport,
  type UserComputerDraftSettleResult,
  type UserComputerDrafts,
  UserComputerError,
  type UserComputerErrorCode,
  type UserComputerExecInput,
  type UserComputerExecResult,
  type UserComputerLiveInput,
  type UserComputerProjects,
  type UserComputerRoom,
  type UserComputerRoomInput,
  type UserComputerRoomResult,
  type UserComputerSeedInput,
  type UserComputerSeedResult,
  type UserComputerStopInput,
  type UserComputers,
  type UserComputerTrialDraftChanges,
  type UserComputerTrialDraftInput,
  type UserComputerTrialDrafts,
  type UserComputerWorkspaces,
} from "./types.ts";

export type {
  EgressRefusalReason,
  EgressReview,
  EgressSubmission,
  EgressVerdict,
} from "./egress-review.ts";
export type {
  EgressBlock,
  EgressBlockReason,
  EgressTraffic,
  EgressVisit,
} from "./egress-traffic.ts";
export {
  GITHUB_PLACEHOLDER_TOKEN,
  type GithubAccess,
  type GithubAccessOf,
} from "./github-egress.ts";
export type { GithubLine } from "./github-gate.ts";
export {
  decodeProjectLine,
  encodeProjectLine,
  PROJECT_LINE_HEADER,
  PROJECT_RELAY_HOST,
  type ProjectLine,
} from "./project-line.ts";
export {
  ANY_PUBLIC_SITE,
  BROWSER_PROGRAM,
  COMPUTER_HOME,
  COMPUTER_RUNTIME,
  COMPUTER_WORKSPACE,
  isTrialDraft,
  PROJECT_DOOR_PORT,
  PROJECT_PROGRAM,
  type ProjectLineLimit,
  trialDraft,
  UNSAVED_COPIES_DIRECTORY,
  USER_COMPUTER_REQUEST_BYTES,
  type UserComputerAttachInput,
  type UserComputerCommandRef,
  type UserComputerCommands,
  type UserComputerDoorInput,
  type UserComputerDraftApplyResult,
  type UserComputerDraftChange,
  type UserComputerDraftFile,
  type UserComputerDraftHold,
  type UserComputerDraftInput,
  type UserComputerDraftNews,
  type UserComputerDraftNewsInput,
  type UserComputerDraftNewsItem,
  type UserComputerDraftPathInput,
  type UserComputerDraftReport,
  type UserComputerDraftSettleResult,
  type UserComputerDrafts,
  UserComputerError,
  type UserComputerErrorCode,
  type UserComputerExecInput,
  type UserComputerExecResult,
  type UserComputerKind,
  type UserComputerLiveInput,
  type UserComputerLiveOpening,
  type UserComputerProjectName,
  type UserComputerProjects,
  type UserComputerRoom,
  type UserComputerRoomInput,
  type UserComputerRoomResult,
  type UserComputerSeedInput,
  type UserComputerSeedResult,
  type UserComputerStopInput,
  type UserComputers,
  type UserComputerTrialDraftChange,
  type UserComputerTrialDraftChanges,
  type UserComputerTrialDraftInput,
  type UserComputerTrialDrafts,
  type UserComputerWorkspaces,
} from "./types.ts";

export interface ExecRequest {
  readonly method: "exec";
  readonly params: Omit<UserComputerExecInput, "stdin" | "signal"> & { readonly stdin?: string };
}

export interface AttachRequest {
  readonly method: "attach";
  readonly params: Omit<UserComputerAttachInput, "signal">;
}

export interface StopRequest {
  readonly method: "stop";
  readonly params: UserComputerStopInput;
}

export interface LiveRequest {
  readonly method: "live";
  readonly params: UserComputerLiveInput;
}

export interface EgressReviewRequest {
  readonly method: "review-egress";
  readonly params: { readonly ownerId: string };
}

export type EgressReviewQuestion = { readonly id: number } & (
  | { readonly submission: EgressSubmission }
  | { readonly github: ProjectLine }
);

const REVIEW_RECONNECT_MS = 1_000;

export type UserComputerLiveMessage = Readonly<Record<string, unknown>>;

export interface UserComputerLiveChannel {
  send(message: UserComputerLiveMessage): void;
  onMessage(listener: (message: UserComputerLiveMessage) => void): void;
  onClose(listener: () => void): void;
  close(): void;
}

export interface DoorRequest {
  readonly method: "door";
  readonly params: UserComputerDoorInput;
}

export interface SeedRequest {
  readonly method: "seed";
  readonly params: UserComputerSeedInput;
}

export interface DraftRequest {
  readonly method: "settle" | "close";
  readonly params: UserComputerDraftInput;
}

export type DraftChangeRequest =
  | {
      readonly method: "apply";
      readonly params: UserComputerDraftPathInput & { readonly hashLimitBytes: number };
    }
  | { readonly method: "drop"; readonly params: UserComputerDraftPathInput }
  | {
      readonly method: "read-change";
      readonly params: UserComputerDraftPathInput & { readonly maxBytes: number };
    };

export type TrialDraftRequest =
  | {
      readonly method: "inspect-trial";
      readonly params: UserComputerTrialDraftInput & { readonly report: UserComputerDraftReport };
    }
  | {
      readonly method: "read-trial";
      readonly params: UserComputerDraftPathInput & { readonly maxBytes: number };
    }
  | { readonly method: "drop-trial"; readonly params: UserComputerTrialDraftInput };

export interface StopResult {
  readonly stopped: true;
}

export interface DraftNewsRequest {
  readonly method: "news";
  readonly params: UserComputerDraftNewsInput;
}

export type DraftChangeResult =
  | UserComputerDraftNews
  | UserComputerDraftApplyResult
  | UserComputerTrialDraftChanges
  | { readonly dropped: boolean }
  | UserComputerDraftFile;

export type ProjectRequest =
  | { readonly method: "keep-line" | "close-line" | "read-traffic"; readonly params: ProjectLine }
  | { readonly method: "limit-line"; readonly params: ProjectLineLimit }
  | {
      readonly method: "close-project";
      readonly params: Pick<ProjectLine, "ownerId" | "project">;
    };

export type ProjectResult =
  | { readonly kept: boolean }
  | { readonly sites: readonly string[] }
  | EgressTraffic
  | { readonly closed: boolean }
  | { readonly closed: number };

export interface RoomRequest {
  readonly method: "room";
  readonly params: UserComputerRoomInput;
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
      readonly result:
        | EncodedExecResult
        | UserComputerSeedResult
        | UserComputerDraftSettleResult
        | DraftChangeResult
        | StopResult
        | ProjectResult
        | UserComputerRoomResult;
    }
  | {
      readonly ok: false;
      readonly error: { readonly code: UserComputerErrorCode; readonly detail: string };
    };

const DOOR_REPLY_BYTES = 64 * 1024;

function computerError(error: Extract<Reply, { readonly ok: false }>["error"]): UserComputerError {
  const code = USER_COMPUTER_ERROR_CODES.includes(error.code) ? error.code : "COMPUTER_UNAVAILABLE";
  return new UserComputerError(code, error.detail);
}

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

const RECONNECT_WINDOW_MS = 60_000;
const RECONNECT_INTERVAL_MS = 500;
const ROOM_ANSWER_MS = 10_000;

class ComputerConnectionLost extends UserComputerError {
  readonly sent: boolean;

  constructor(detail: string, sent: boolean) {
    super("COMPUTER_UNAVAILABLE", detail);
    this.sent = sent;
  }
}

function decodeExecResult(result: EncodedExecResult): UserComputerExecResult {
  return {
    exitCode: result.exitCode,
    stdout: new Uint8Array(Buffer.from(result.stdout, "base64")),
    stderr: new Uint8Array(Buffer.from(result.stderr, "base64")),
    truncated: result.truncated,
  };
}

function pause(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal?.addEventListener("abort", done, { once: true });
  });
}

export class UserComputerClient
  implements
    UserComputers,
    UserComputerWorkspaces,
    UserComputerDrafts,
    UserComputerTrialDrafts,
    UserComputerCommands,
    UserComputerProjects,
    UserComputerRoom
{
  private readonly socketPath: string;

  constructor(socketPath: string) {
    this.socketPath = socketPath;
  }

  async exec(input: UserComputerExecInput): Promise<UserComputerExecResult> {
    const { stdin, signal, ...rest } = input;
    const request: ExecRequest = {
      method: "exec",
      params: {
        ...rest,
        ...(stdin === undefined ? {} : { stdin: Buffer.from(stdin).toString("base64") }),
      },
    };
    const { ownerId, draft, keep, deadlineAt, maxOutputBytes } = input;
    if (keep === undefined || draft === undefined)
      return decodeExecResult((await this.call(request, signal)) as EncodedExecResult);
    return this.follow(
      request,
      { method: "attach", params: { ownerId, draft, keep, deadlineAt, maxOutputBytes } },
      signal,
    );
  }

  async attach(input: UserComputerAttachInput): Promise<UserComputerExecResult> {
    const { signal, ...params } = input;
    const request: AttachRequest = { method: "attach", params };
    return this.follow(request, request, signal);
  }

  async stopCommand(input: UserComputerStopInput): Promise<void> {
    const until = Date.now() + RECONNECT_WINDOW_MS;
    for (;;)
      try {
        await this.call({ method: "stop", params: input });
        return;
      } catch (error) {
        if (!(error instanceof ComputerConnectionLost) || Date.now() >= until) throw error;
        await pause(RECONNECT_INTERVAL_MS);
      }
  }

  private async follow(
    first: ExecRequest | AttachRequest,
    again: AttachRequest,
    signal?: AbortSignal,
  ): Promise<UserComputerExecResult> {
    if (signal?.aborted) throw new UserComputerError("COMPUTER_CANCELLED");
    const { ownerId, draft, keep } = again.params;
    const stop = () => {
      void this.stopCommand({ ownerId, draft, keep }).catch(() => undefined);
    };
    signal?.addEventListener("abort", stop, { once: true });
    const giveUpAt = Math.max(
      Date.parse(again.params.deadlineAt),
      Date.now() + RECONNECT_WINDOW_MS,
    );
    let request = first;
    let lostAt: number | null = null;
    try {
      for (;;) {
        try {
          return decodeExecResult((await this.call(request, signal)) as EncodedExecResult);
        } catch (error) {
          if (!(error instanceof ComputerConnectionLost)) {
            if (
              request === again &&
              error instanceof UserComputerError &&
              error.code === "COMPUTER_REQUEST_INVALID"
            )
              throw computerCommandUnknown();
            throw error;
          }
          const now = Date.now();
          if (error.sent) {
            request = again;
            lostAt = now;
          }
          lostAt ??= now;
          if (now - lostAt >= RECONNECT_WINDOW_MS || now >= giveUpAt)
            throw request === again ? computerCommandUnknown() : error;
          await pause(RECONNECT_INTERVAL_MS, signal);
        }
      }
    } finally {
      signal?.removeEventListener("abort", stop);
    }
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

  async door(input: UserComputerDoorInput): Promise<Socket> {
    const socket = createConnection(this.socketPath);
    try {
      socket.write(`${JSON.stringify({ method: "door", params: input } satisfies DoorRequest)}\n`);
      const reply = JSON.parse(await readFirstLine(socket, DOOR_REPLY_BYTES)) as Reply;
      if (!reply.ok) throw computerError(reply.error);
      socket.on("error", () => socket.destroy());
      return socket;
    } catch (error) {
      socket.on("error", () => undefined);
      socket.destroy();
      if (error instanceof UserComputerError) throw error;
      throw new UserComputerError(
        "COMPUTER_UNAVAILABLE",
        error instanceof Error ? error.message : String(error),
      );
    }
  }

  reviewEgress(
    ownerId: string,
    review: EgressReview,
    stopped: AbortSignal,
    githubAccess: GithubAccessOf = async () => null,
    connected: () => void = () => undefined,
  ): void {
    if (stopped.aborted) return;
    const socket = createConnection(this.socketPath);
    const closed = new AbortController();
    const stop = () => socket.destroy();
    stopped.addEventListener("abort", stop, { once: true });
    socket.on("error", () => socket.destroy());
    socket.once("close", () => {
      closed.abort();
      stopped.removeEventListener("abort", stop);
      if (stopped.aborted) return;
      setTimeout(
        () => this.reviewEgress(ownerId, review, stopped, githubAccess, connected),
        REVIEW_RECONNECT_MS,
      ).unref();
    });
    socket.once("connect", () => {
      const request: EgressReviewRequest = { method: "review-egress", params: { ownerId } };
      socket.write(`${JSON.stringify(request)}\n`);
      connected();
    });
    eachLine(socket, (line) => {
      const question = JSON.parse(line) as EgressReviewQuestion;
      const answered: Promise<unknown> =
        "github" in question
          ? githubAccess(question.github, closed.signal)
          : review(question.submission, closed.signal);
      void answered
        .catch(() => undefined)
        .then((answer) => {
          if (!closed.signal.aborted)
            socket.write(`${JSON.stringify({ id: question.id, answer })}\n`);
        });
    });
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

  async readDraftNews(input: UserComputerDraftNewsInput): Promise<UserComputerDraftNews> {
    return (await this.call({ method: "news", params: input })) as UserComputerDraftNews;
  }

  async applyDraftChange(
    input: UserComputerDraftPathInput & { readonly hashLimitBytes: number },
  ): Promise<UserComputerDraftApplyResult> {
    return (await this.call({ method: "apply", params: input })) as UserComputerDraftApplyResult;
  }

  async dropDraftChange(input: UserComputerDraftPathInput): Promise<{ readonly dropped: boolean }> {
    return (await this.call({ method: "drop", params: input })) as { readonly dropped: boolean };
  }

  async readDraftChange(
    input: UserComputerDraftPathInput & { readonly maxBytes: number },
  ): Promise<UserComputerDraftFile> {
    return (await this.call({ method: "read-change", params: input })) as UserComputerDraftFile;
  }

  async inspectTrialDraft(
    input: UserComputerTrialDraftInput & { readonly report: UserComputerDraftReport },
  ): Promise<UserComputerTrialDraftChanges> {
    return (await this.call({
      method: "inspect-trial",
      params: input,
    })) as UserComputerTrialDraftChanges;
  }

  async readTrialDraftFile(
    input: UserComputerDraftPathInput & { readonly maxBytes: number },
  ): Promise<UserComputerDraftFile> {
    return (await this.call({ method: "read-trial", params: input })) as UserComputerDraftFile;
  }

  async dropTrialDraft(input: UserComputerTrialDraftInput): Promise<{ readonly dropped: boolean }> {
    return (await this.call({ method: "drop-trial", params: input })) as {
      readonly dropped: boolean;
    };
  }

  async keepProjectLine(line: ProjectLine): Promise<{ readonly kept: boolean }> {
    return (await this.call({ method: "keep-line", params: line })) as { readonly kept: boolean };
  }

  async limitProjectLine(input: ProjectLineLimit): Promise<{ readonly sites: readonly string[] }> {
    return (await this.call({ method: "limit-line", params: input })) as {
      readonly sites: readonly string[];
    };
  }

  async readProjectTraffic(line: ProjectLine): Promise<EgressTraffic> {
    return (await this.call({ method: "read-traffic", params: line })) as EgressTraffic;
  }

  async closeProjectLine(line: ProjectLine): Promise<{ readonly closed: boolean }> {
    return (await this.call({ method: "close-line", params: line })) as {
      readonly closed: boolean;
    };
  }

  async closeProject(
    project: Pick<ProjectLine, "ownerId" | "project">,
  ): Promise<{ readonly closed: number }> {
    return (await this.call({ method: "close-project", params: project })) as {
      readonly closed: number;
    };
  }

  async roomForMore(input: UserComputerRoomInput): Promise<UserComputerRoomResult> {
    return (await this.call(
      { method: "room", params: input },
      AbortSignal.timeout(ROOM_ANSWER_MS),
    )) as UserComputerRoomResult;
  }

  private call(
    request:
      | ExecRequest
      | AttachRequest
      | StopRequest
      | SeedRequest
      | DraftRequest
      | DraftNewsRequest
      | DraftChangeRequest
      | TrialDraftRequest
      | ProjectRequest
      | RoomRequest,
    signal?: AbortSignal,
  ): Promise<Extract<Reply, { readonly ok: true }>["result"]> {
    if (signal?.aborted) return Promise.reject(new UserComputerError("COMPUTER_CANCELLED"));
    return new Promise((resolve, reject) => {
      const socket = createConnection(this.socketPath);
      let sent = false;
      const cancel = () => {
        socket.destroy();
        reject(new UserComputerError("COMPUTER_CANCELLED"));
      };
      signal?.addEventListener("abort", cancel, { once: true });
      socket.once("close", () => signal?.removeEventListener("abort", cancel));
      socket.once("error", (error) => reject(new ComputerConnectionLost(error.message, sent)));
      socket.once("connect", () => {
        sent = true;
        socket.write(`${JSON.stringify(request)}\n`);
        readLine(socket, Number.MAX_SAFE_INTEGER)
          .then((line) => {
            socket.destroy();
            const reply = JSON.parse(line) as Reply;
            if (reply.ok) {
              resolve(reply.result);
              return;
            }
            reject(computerError(reply.error));
          })
          .catch((error: unknown) => {
            socket.destroy();
            reject(
              new ComputerConnectionLost(
                error instanceof Error ? error.message : String(error),
                sent,
              ),
            );
          });
      });
    });
  }
}
