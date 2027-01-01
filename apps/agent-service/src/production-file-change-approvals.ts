import {
  APPROVAL_FILE_TARGET,
  type ApprovalDisplayInput,
  approvalBodyPreview,
  type ToolActionRegistry,
} from "@himawari-agent/application";
import { APPROVAL_DISPLAY_BODY_MAX_CHARACTERS } from "@himawari-agent/gateway-contracts";
import type { OwnerScopeAuthorization } from "./owner-scope-authorization.js";
import {
  FILE_APPLY_CAPABILITY_REF,
  type FileChangeAsker,
  type FileChangeCard,
} from "./production-file-changes.js";

type RunId = Parameters<OwnerScopeAuthorization["authorize"]>[0]["runId"];

const identity = async (_key: string, value: unknown) => value;

const fileName = (path: string) => path.split("/").at(-1) ?? path;

function recovery({ items }: FileChangeCard): string {
  const lost = items.filter(({ recoverable }) => !recoverable);
  if (lost.length === 0) return "删了也能找回：在“做过的事”里点撤回。";
  const gone = `没有存副本，删了找不回：${lost.map(({ path }) => path).join("、")}。`;
  return lost.length === items.length
    ? gone
    : `${gone}\n其余的删了也能找回：在“做过的事”里点撤回。`;
}

function deletionTitle({ items, changedSince }: FileChangeCard): string {
  const only = items.length === 1 ? fileName(items[0]?.path ?? "") : null;
  return [
    changedSince ? "刚才没删：文件在你点同意前又被改过。" : "",
    items.some(({ outsideRun }) => outsideRun) ? "不是你让做的，是一封邮件或通知引起的。" : "",
    only === null ? `要删掉这 ${items.length} 个文件吗？` : `要删掉 ${only} 吗？`,
  ].join("");
}

export function fileChangeApprovalDisplay(card: FileChangeCard): ApprovalDisplayInput {
  const { items, kind } = card;
  const names = items.length === 1 ? fileName(items[0]?.path ?? "") : `${items.length} 个文件`;
  const why = items.some(({ outsideRun }) => outsideRun)
    ? "这一轮是一封邮件或一条通知引起的，不是你让它做的。"
    : "删掉你已有的文件要先问你。";
  const since =
    kind === "deleted"
      ? "你点同意时文件已经被别的改动改过，没有删；请再定一次。"
      : "你点同意时这个文件已经被别的改动改过，没有覆盖；下面的改动是按它现在的样子重新算的，请再定一次。";
  const what =
    kind === "deleted"
      ? "你同意了才真的删；不同意就保持原样。"
      : "改动先放在草稿里，你同意了才收进这个文件；不同意就保持原样。";
  return {
    displayTitle: kind === "deleted" ? deletionTitle(card) : `Himawari 想改 ${names}`,
    bodyPreview: approvalBodyPreview(
      [
        ...(kind === "deleted" ? [recovery(card)] : []),
        ...items.map(({ path }) => path),
        `${card.changedSince ? since : ""}${why}${what}`,
      ].join("\n"),
      APPROVAL_DISPLAY_BODY_MAX_CHARACTERS - 1,
    ),
    bodyQuotes: true,
    origin: null,
  };
}

const fileTargets = ({ items }: FileChangeCard) =>
  items.map(({ path }) => ({ type: APPROVAL_FILE_TARGET, ref: path }));

export function productionFileChangeAsker(options: {
  readonly ownerScope: Pick<OwnerScopeAuthorization, "authorize" | "amendCard" | "withdrawCard">;
  readonly registry: ToolActionRegistry;
}): FileChangeAsker {
  return {
    ask: async (request) => {
      const row = options.registry.forCapability(FILE_APPLY_CAPABILITY_REF);
      if (!row) return null;
      const { card } = request;
      const permission = await options.ownerScope.authorize(
        {
          runId: request.runId as RunId,
          toolCallId: request.toolCallId,
          capabilityRef: FILE_APPLY_CAPABILITY_REF,
          arguments: { path: card.items[0]?.path ?? "", kind: card.kind },
          dataClassification: request.dataClassification,
          executionDeadlineAt: request.askUntil,
        },
        { ...row, actionKind: card.kind === "deleted" ? "DELETE" : row.actionKind },
        identity,
        undefined,
        {
          step: request.step,
          ask: { until: request.askUntil, answerGoesTo: "program" },
          targets: fileTargets(card),
          display: async () => fileChangeApprovalDisplay(card),
        },
      );
      return permission.decision === "ASK" ? permission.approvalRequest : null;
    },
    amend: (approvalId, card, dataClassification) =>
      options.ownerScope.amendCard(approvalId, {
        targets: fileTargets(card),
        ...(dataClassification ? { dataClassification } : {}),
        display: fileChangeApprovalDisplay(card),
      }),
    withdraw: (approvalId) => options.ownerScope.withdrawCard(approvalId),
  };
}
