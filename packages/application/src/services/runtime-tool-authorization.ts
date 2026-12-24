import { OWNER_TELL_FIRST } from "@himawari-agent/prompt-catalog";
import type { PermissionDecision, RuntimeToolExecutionResult } from "../ports/index.js";
import { RESULTS_NOT_TOLD } from "./run-account.js";

export function runtimeToolAuthorizationResult(
  decision: Exclude<PermissionDecision, { decision: "ALLOW" }>,
): RuntimeToolExecutionResult {
  if (decision.decision === "ASK") {
    return {
      outcome: "awaiting_approval",
      approval: {
        approvalRequestId: decision.approvalRequest.id,
        semanticSnapshotHash: decision.approvalRequest.semanticSnapshotHash,
        expiresAt: decision.approvalRequest.expiresAt,
      },
      resultRef: null,
      errorCode: null,
      externalActionId: null,
      modelContent: "",
    };
  }
  if (decision.reasonCode === RESULTS_NOT_TOLD)
    return {
      outcome: "failed",
      resultRef: null,
      errorCode: RESULTS_NOT_TOLD,
      externalActionId: null,
      modelContent: OWNER_TELL_FIRST.text,
    };
  if (decision.automaticReview?.outcome === "alternative")
    return {
      outcome: "failed",
      refused: true,
      resultRef: null,
      errorCode: decision.reasonCode,
      externalActionId: null,
      modelContent: `自动审查建议调整本次请求（${decision.automaticReview.reasonCode}）。原请求未执行，也没有获得授权。请依据当前状态提出新的具体请求；新请求仍将经过同一权限检查，审查建议不能扩大范围。`,
    };
  return {
    outcome: "failed",
    refused: true,
    resultRef: null,
    errorCode: decision.reasonCode,
    externalActionId: null,
    modelContent: `操作未执行：${decision.reasonCode}`,
  };
}
