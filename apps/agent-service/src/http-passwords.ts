import type { ThreadCommandService, ThreadExecutionProjection } from "@himawari-agent/application";
import type { DevicePasswordsPort } from "@himawari-agent/platform-node";
import type { HttpContext } from "./http-context.js";
import type { ProductionPasswordAsks } from "./production-password-asks.js";
import { passwordLines } from "./production-password-lines.js";

export interface PasswordsNeeds {
  readonly execution: ThreadExecutionProjection;
  readonly threadCommands: ThreadCommandService;
  readonly passwordAsks:
    | Pick<
        ProductionPasswordAsks,
        "open" | "attach" | "registerSource" | "answered" | "askSaved" | "openSaved"
      >
    | undefined;
}

export function createPasswordsPort(
  http: HttpContext,
  { execution, threadCommands, passwordAsks }: PasswordsNeeds,
) {
  const { ownerId, agentId, threads, repository, payloadProtector, clock } = http;
  const passwordSaid = passwordLines({
    ownerId,
    agentId,
    threads: {
      threadVisible: execution.threadVisible.bind(execution),
      listRuns: threads.listRuns.bind(threads),
    },
    commands: threadCommands,
    payloads: repository.payloadStore(ownerId, agentId),
    protector: payloadProtector,
    locale: async () =>
      (await repository.ownerPreferences().read({ ownerId, agentId })).locale ?? "zh-CN",
    now: clock,
  });
  const passwords: DevicePasswordsPort = {
    ...passwordSaid,
    open: async ({ approvalRequestId, password }) =>
      (await passwordAsks?.open(approvalRequestId, password)) ?? "gone",
    askSaved: async (approvalRequestId) =>
      (await passwordAsks?.askSaved(approvalRequestId)) ?? null,
    openSaved: async ({ approvalRequestId, requestId }) =>
      (await passwordAsks?.openSaved(approvalRequestId, requestId)) ?? "gone",
  };
  return passwords;
}
