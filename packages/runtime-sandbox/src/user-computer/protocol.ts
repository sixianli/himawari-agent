import { createServer, type Server, type Socket } from "node:net";
import {
  type AttachRequest,
  type DoorRequest,
  type DraftChangeRequest,
  type DraftNewsRequest,
  type DraftRequest,
  type EgressReviewRequest,
  type EncodedExecResult,
  type ExecRequest,
  type LiveRequest,
  type ProjectRequest,
  type Reply,
  type RoomRequest,
  readLine,
  type SeedRequest,
  type StopRequest,
  type TrialDraftRequest,
} from "./client.ts";
import type { EgressReviewChannel } from "./egress-review.ts";
import { eachLine } from "./line-stream.ts";
import type { ProjectLine } from "./project-line.ts";
import {
  type ProjectLineLimit,
  USER_COMPUTER_REQUEST_BYTES,
  type UserComputerCommands,
  type UserComputerDoors,
  type UserComputerDraftInput,
  type UserComputerDraftNewsInput,
  type UserComputerDraftPathInput,
  type UserComputerDraftReport,
  type UserComputerDrafts,
  UserComputerError,
  type UserComputerExecResult,
  type UserComputerLiveViews,
  type UserComputerProjects,
  type UserComputerRoom,
  type UserComputerRoomInput,
  type UserComputerSeedInput,
  type UserComputers,
  type UserComputerTrialDraftInput,
  type UserComputerTrialDrafts,
  type UserComputerWorkspaces,
} from "./types.ts";

function encodeExecResult(result: UserComputerExecResult): EncodedExecResult {
  return {
    exitCode: result.exitCode,
    stdout: Buffer.from(result.stdout).toString("base64"),
    stderr: Buffer.from(result.stderr).toString("base64"),
    truncated: result.truncated,
  };
}

async function answer(
  computers: UserComputers &
    UserComputerWorkspaces &
    UserComputerDrafts &
    UserComputerTrialDrafts &
    Partial<UserComputerCommands & UserComputerProjects & UserComputerRoom>,
  input: unknown,
  signal: AbortSignal,
): Promise<Extract<Reply, { readonly ok: true }>["result"]> {
  if (!input || typeof input !== "object") throw new UserComputerError("COMPUTER_REQUEST_INVALID");
  const request = input as Partial<
    | ExecRequest
    | AttachRequest
    | StopRequest
    | SeedRequest
    | DraftRequest
    | DraftNewsRequest
    | DraftChangeRequest
    | TrialDraftRequest
    | ProjectRequest
    | RoomRequest
  >;
  if (!request.params || typeof request.params !== "object")
    throw new UserComputerError("COMPUTER_REQUEST_INVALID", "params");
  if (request.method === "settle")
    return computers.settleDraft(request.params as UserComputerDraftInput);
  if (request.method === "close")
    return computers.closeDraft(request.params as UserComputerDraftInput);
  if (request.method === "news")
    return computers.readDraftNews(request.params as UserComputerDraftNewsInput);
  if (request.method === "apply")
    return computers.applyDraftChange(
      request.params as UserComputerDraftPathInput & { readonly hashLimitBytes: number },
    );
  if (request.method === "drop")
    return computers.dropDraftChange(request.params as UserComputerDraftPathInput);
  if (request.method === "read-change")
    return computers.readDraftChange(
      request.params as UserComputerDraftPathInput & { readonly maxBytes: number },
    );
  if (request.method === "attach" && computers.attach)
    return encodeExecResult(await computers.attach(request.params as AttachRequest["params"]));
  if (request.method === "stop" && computers.stopCommand) {
    await computers.stopCommand(request.params as StopRequest["params"]);
    return { stopped: true };
  }
  if (request.method === "inspect-trial")
    return computers.inspectTrialDraft(
      request.params as UserComputerTrialDraftInput & { readonly report: UserComputerDraftReport },
    );
  if (request.method === "read-trial")
    return computers.readTrialDraftFile(
      request.params as UserComputerDraftPathInput & { readonly maxBytes: number },
    );
  if (request.method === "drop-trial")
    return computers.dropTrialDraft(request.params as UserComputerTrialDraftInput);
  if (request.method === "keep-line" && computers.keepProjectLine)
    return computers.keepProjectLine(request.params as ProjectLine);
  if (request.method === "limit-line" && computers.limitProjectLine)
    return computers.limitProjectLine(request.params as ProjectLineLimit);
  if (request.method === "read-traffic" && computers.readProjectTraffic)
    return computers.readProjectTraffic(request.params as ProjectLine);
  if (request.method === "close-line" && computers.closeProjectLine)
    return computers.closeProjectLine(request.params as ProjectLine);
  if (request.method === "close-project" && computers.closeProject)
    return computers.closeProject(request.params as ProjectLine);
  if (request.method === "room" && computers.roomForMore)
    return computers.roomForMore(request.params as UserComputerRoomInput);
  if (request.method === "seed") {
    const { ownerId, source } = request.params as Partial<UserComputerSeedInput>;
    if (typeof ownerId !== "string" || typeof source !== "string")
      throw new UserComputerError("COMPUTER_REQUEST_INVALID", "params");
    return computers.seedWorkspace({ ownerId, source });
  }
  if (request.method !== "exec") throw new UserComputerError("COMPUTER_REQUEST_INVALID", "method");
  const { stdin, ...rest } = request.params as ExecRequest["params"];
  if (stdin !== undefined && typeof stdin !== "string")
    throw new UserComputerError("COMPUTER_REQUEST_INVALID", "stdin");
  return encodeExecResult(
    await computers.exec({
      ...rest,
      ...(stdin === undefined ? {} : { stdin: new Uint8Array(Buffer.from(stdin, "base64")) }),
      ...(rest.keep === undefined || !computers.stopCommand ? { signal } : {}),
    }),
  );
}

function failureOf(error: unknown) {
  return error instanceof UserComputerError
    ? { code: error.code, detail: error.detail }
    : {
        code: "COMPUTER_UNAVAILABLE" as const,
        detail: error instanceof Error ? error.message : String(error),
      };
}

async function watch(
  computers: Partial<UserComputerLiveViews>,
  request: Partial<LiveRequest>,
  socket: Socket,
) {
  try {
    if (!request.params || typeof request.params !== "object")
      throw new UserComputerError("COMPUTER_REQUEST_INVALID", "params");
    if (!computers.live) throw new UserComputerError("COMPUTER_REQUEST_INVALID", "method");
    await computers.live(request.params, socket);
  } catch (error) {
    if (!socket.destroyed)
      socket.end(`${JSON.stringify({ type: "end", reason: failureOf(error).code })}\n`);
  }
}

async function openDoor(
  computers: Partial<UserComputerDoors>,
  request: Partial<DoorRequest>,
  socket: Socket,
): Promise<void> {
  const { params } = request;
  if (!params || typeof params !== "object")
    throw new UserComputerError("COMPUTER_REQUEST_INVALID", "params");
  if (!computers.door) throw new UserComputerError("COMPUTER_REQUEST_INVALID", "method");
  await computers.door(params, socket);
}

const methodOf = (request: unknown) =>
  request && typeof request === "object" ? (request as { method?: unknown }).method : undefined;

export interface EgressReviews {
  reviewEgress(ownerId: string, channel: EgressReviewChannel): (message: unknown) => void;
}

function isReviewRequest(request: unknown): request is EgressReviewRequest {
  return methodOf(request) === "review-egress";
}

function attachReviewer(
  computers: Partial<EgressReviews>,
  { params }: EgressReviewRequest,
  socket: Socket,
): void {
  if (!computers.reviewEgress || typeof params?.ownerId !== "string") {
    socket.destroy();
    return;
  }
  const closed = new AbortController();
  socket.once("close", () => closed.abort());
  const answer = computers.reviewEgress(params.ownerId, {
    write: (line) => {
      if (!socket.destroyed) socket.write(line);
    },
    close: () => socket.destroy(),
    closed: closed.signal,
  });
  eachLine(socket, (line) => answer(JSON.parse(line)));
}

export function serveUserComputers(
  computers: UserComputers &
    UserComputerWorkspaces &
    UserComputerDrafts &
    UserComputerTrialDrafts &
    Partial<
      UserComputerLiveViews &
        UserComputerCommands &
        UserComputerProjects &
        UserComputerDoors &
        EgressReviews &
        UserComputerRoom
    >,
  socketPath: string,
): Promise<Server> {
  const server = createServer((socket) => {
    socket.on("error", () => undefined);
    const disconnected = new AbortController();
    socket.once("close", () => disconnected.abort());
    void (async () => {
      let reply: Reply;
      try {
        const request: unknown = JSON.parse(await readLine(socket, USER_COMPUTER_REQUEST_BYTES));
        if (isReviewRequest(request)) {
          attachReviewer(computers, request, socket);
          return;
        }
        if (methodOf(request) === "live") {
          await watch(computers, request as Partial<LiveRequest>, socket);
          return;
        }
        if (methodOf(request) === "door") {
          await openDoor(computers, request as Partial<DoorRequest>, socket);
          return;
        }
        const result = await answer(computers, request, disconnected.signal);
        reply = { ok: true, result };
      } catch (error) {
        reply = { ok: false, error: failureOf(error) };
      }
      if (!socket.destroyed) socket.end(`${JSON.stringify(reply)}\n`);
    })();
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(socketPath, () => {
      server.off("error", reject);
      resolve(server);
    });
  });
}
