import {
  APPROVAL_BODY_PREVIEW_DEFAULT_CHARACTERS,
  type ApprovalDisplayInput,
  approvalBodyPreview,
  type ToolActionRegistry,
} from "@himawari-agent/application";
import type { OwnerScopeAuthorization } from "./owner-scope-authorization.js";
import {
  FILE_APPLY_CAPABILITY_REF,
  type FileChangeApprovalRequest,
  type FileChangeAsker,
} from "./production-file-changes.js";

type RunId = Parameters<OwnerScopeAuthorization["authorize"]>[0]["runId"];

const identity = async (_key: string, value: unknown) => value;

export function fileChangeApprovalDisplay(
  request: FileChangeApprovalRequest,
): ApprovalDisplayInput {
  const name = request.path.split("/").at(-1) ?? request.path;
  const title = request.kind === "deleted" ? `Himawari 想删掉 ${name}` : `Himawari 想改 ${name}`;
  const why = request.outsideRun
    ? "这一轮是一封邮件或一条通知引起的，不是你让它做的。"
    : "删掉你已有的文件要先问你。";
  const what =
    request.kind === "deleted"
      ? "删除先放在草稿里，你同意了才真的删；不同意就保持原样。"
      : "改动先放在草稿里，你同意了才收进这个文件；不同意就保持原样。";
  const since = request.changedSince
    ? "你点同意时这个文件已经被别的改动改过，没有覆盖；下面的改动是按它现在的样子重新算的，请再定一次。"
    : "";
  return {
    displayTitle: title,
    bodyPreview: approvalBodyPreview(
      `${request.path}\n${since}${why}${what}`,
      APPROVAL_BODY_PREVIEW_DEFAULT_CHARACTERS,
    ),
    origin: null,
  };
}

export function productionFileChangeAsker(options: {
  readonly ownerScope: Pick<OwnerScopeAuthorization, "authorize">;
  readonly registry: ToolActionRegistry;
}): FileChangeAsker {
  return async (request) => {
    const row = options.registry.forCapability(FILE_APPLY_CAPABILITY_REF);
    if (!row) return null;
    const permission = await options.ownerScope.authorize(
      {
        runId: request.runId as RunId,
        toolCallId: request.toolCallId,
        capabilityRef: FILE_APPLY_CAPABILITY_REF,
        capabilityHandleRef: null,
        arguments: { path: request.path, kind: request.kind },
        dataClassification: request.dataClassification,
        executionDeadlineAt: request.askUntil,
      },
      {
        ...row,
        actionKind: request.kind === "deleted" ? "DELETE" : row.actionKind,
      },
      identity,
      undefined,
      {
        step: request.step,
        askUntil: request.askUntil,
        targets: [{ type: "owner-file", ref: request.path }],
        display: async () => fileChangeApprovalDisplay(request),
      },
    );
    return permission.decision === "ASK" ? permission.approvalRequest.id : null;
  };
}
