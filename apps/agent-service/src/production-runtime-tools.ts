import { createHash } from "node:crypto";
import { posix } from "node:path";
import type { OwnerTimeZoneReader, RunArtifactKey } from "@himawari-agent/application";
import {
  ACTION_WITHDRAWN_ERROR_CODE,
  type ActionLedgerSettledState,
  type ActionLedgerStorePort,
  APPROVAL_BODY_PREVIEW_DEFAULT_CHARACTERS,
  APPROVAL_BODY_PREVIEW_MAXIMUM_CHARACTERS,
  APPROVAL_WAIT_DEFAULT_MS,
  ApplicationPortError,
  approvalBodyPreview,
  type CapabilityExecutionHandleStorePort,
  type CapabilityInvocationAuthority,
  type CapabilityInvocationReceiptPort,
  type CapabilityInvocationResultPort,
  type CapabilityRegistryStorePort,
  type CapabilityResourceCeiling,
  type ClockPort,
  type ConsumeCapabilityInvocationInput,
  capabilityLifecycleHasActiveAuthority,
  classificationRank,
  type DataClassification,
  type ExecutionTransportPort,
  type GovernedCapabilityExecutionHandle,
  highestClassification,
  type IdGeneratorPort,
  localizeUtcInstants,
  MAIL_APPROVAL_BODY_PREVIEW_MAXIMUM_CHARACTERS,
  type OutgoingContent,
  type PayloadProtectorPort,
  type PayloadStorePort,
  type PermissionDecision,
  PORT_ERROR_CODES,
  type ProductConfiguration,
  RECOVERY_SETTLE_WAIT_MS,
  RESULTS_NOT_TOLD,
  type RunPayloadArtifactPort,
  type RuntimeBackgroundCommandNotice,
  type RuntimeRequest,
  type RuntimeSteerNote,
  type RuntimeStepEnd,
  type RuntimeToolDescriptor,
  type RuntimeToolExecutionResult,
  type RuntimeToolInvocation,
  type RuntimeToolPort,
  type RuntimeToolSettledResult,
  type RuntimeWebHistory,
  runArtifactKey,
  runCarriedAuthorities,
  runtimeToolAuthorizationResult,
  type SandboxExecutionPreparationPort,
  storedRunArtifactKey,
  type ToolActionRegistry,
  type ToolActionRow,
  type ToolPlaceMark,
  WEB_FETCH_MAXIMUM_OFFSET,
  type WorkerDelegationAdmissionServiceOptions,
  WorkerDelegationService,
} from "@himawari-agent/application";
import { isSandboxReservationNeverStarted } from "@himawari-agent/application/sandbox-execution-projection";
import {
  EXECUTION_V2_SCHEMA_VERSION,
  type ExecutionAdmissionPeerBinding,
  type ExecutionV2Event,
  type ExecutionV2Request,
  executionV2MessageSchema,
  piFileRecoveryOperationKey,
} from "@himawari-agent/execution-contracts";
import {
  renderPrompt,
  TOOL_AUTHORIZED,
  TOOL_RESULT_APP_ACTION_FAILED,
  TOOL_RESULT_BROWSER_UNAVAILABLE,
  TOOL_RESULT_CONVERSATION_INPUT_INVALID,
  TOOL_RESULT_CONVERSATION_UNAVAILABLE,
  TOOL_RESULT_DEVICE_ACTION_UNAVAILABLE,
  TOOL_RESULT_MAIL_READ_REJECTED,
  TOOL_RESULT_MAIL_SEND_REJECTED,
  TOOL_RESULT_MEMORY_OPEN_INPUT_INVALID,
  TOOL_RESULT_MEMORY_OPEN_UNAVAILABLE,
  TOOL_RESULT_MEMORY_WRITE_PAUSED,
  TOOL_RESULT_MEMORY_WRITE_REJECTED,
  TOOL_RESULT_MEMORY_WRITE_UNAVAILABLE,
  TOOL_RESULT_OFFER_OPTIONS_REJECTED,
  TOOL_RESULT_ONLINE_BRIEF_RETURNED,
  TOOL_RESULT_ONLINE_REJECTED,
  TOOL_RESULT_OUTBOUND_CONTENT_RETURNED,
  TOOL_RESULT_OUTBOUND_SECRET,
  TOOL_RESULT_OWED_NOT_OFFERED,
  TOOL_RESULT_OWED_REJECTED,
  TOOL_RESULT_PHONE_CALL_REJECTED,
  TOOL_RESULT_RECALL_INPUT_INVALID,
  TOOL_RESULT_RECALL_UNAVAILABLE,
  TOOL_RESULT_RECORD_PROPOSAL_OUTCOME_REJECTED,
  TOOL_RESULT_REMINDER_MEMORY_NOT_READY,
  TOOL_RESULT_REMINDER_REJECTED,
  TOOL_RESULT_REMINDER_UNAVAILABLE,
  TOOL_RESULT_REVIEW_REJECTED,
  TOOL_RESULT_RULE_REJECTED,
  TOOL_RESULT_SETTINGS_REJECTED,
  TOOL_RESULT_SKILL_INVALID,
  TOOL_RESULT_SKILL_WRITE_INVALID,
  TOOL_RESULT_SUBTHREAD_REJECTED,
  TOOL_RESULT_TELL_OWNER_REJECTED,
  TOOL_RESULT_TRIAL_TOOL_FAILED,
  TOOL_RESULT_VAULT_UNAVAILABLE,
  TOOL_TASK_START,
  TOOL_WEB_FETCH,
  TOOL_WEB_FETCH_OFFSET,
  TOOL_WEB_SEARCH,
} from "@himawari-agent/prompt-catalog";
import { takeActionReason, withActionReason } from "./action-reason.js";
import {
  type ContextExternalContent,
  ExternalContentMarkNotWrittenError,
  originsOf,
  RECALLED_EXTERNAL_CONVERSATION_ORIGIN,
  RECALLED_EXTERNAL_RECORD_ORIGIN,
} from "./context-external-content.js";
import type { OutboundContentGate, OutboundVerdict } from "./outbound-content-gate.js";
import {
  CARD_WANTED_REASON,
  OWNER_WITHDREW_REASON,
  type OwnerScopeAuthorization,
  type OwnerScopeIntentExtras,
} from "./owner-scope-authorization.js";
import {
  APP_ACTION_EXTERNAL_ORIGIN,
  type AppCallAccess,
  type AppCodeBatchRow,
  AppToolError,
  appToolDescriptors,
  type ProductionAppTools,
} from "./production-app-tools.js";
import {
  type BackgroundCommandLimits,
  type BackgroundCommandReceipt,
  ProductionBackgroundCommands,
} from "./production-background-commands.js";
import { BrowserFileError, type ProductionBrowserFiles } from "./production-browser-files.js";
import {
  BROWSER_CARD_STEP,
  BROWSER_SITE_TARGET,
  type BrowserStep,
  BrowserToolError,
  browserHandOverOutcome,
  browserToolDescriptors,
  type ProductionBrowserTools,
} from "./production-browser-tools.js";
import { formatFileSize } from "./production-chat-files.js";
import {
  executeProductionCodingRequest,
  fileVersionConflictResult,
  resumeProductionComputerCommand,
} from "./production-coding-workflow.js";
import {
  OWNER_TELL_CAPABILITY_REF,
  ownerTellDescriptor,
  RUNTIME_CONTEXT_EXECUTOR,
  toolResultRecallDescriptor,
  toolSearchDescriptor,
} from "./production-context-recall.js";
import {
  ConversationToolInputError,
  conversationToolDescriptors,
  type ProductionConversationTools,
} from "./production-conversation-tools.js";
import type { ProductionExecutionAdmissionParentBinding } from "./production-execution-admission-handler.js";
import {
  type CodingBinding,
  type FileReadExecutionContext,
  type ProductionFileReadServices,
  ProductionFileReadWorkflow,
} from "./production-file-read-workflow.js";
import {
  MailReadInputError,
  mailReadDescriptor,
  type ProductionMailRead,
} from "./production-mail-read.js";
import {
  type MailSendAccess,
  MailSendInputError,
  mailPreviewText,
  mailSendDescriptor,
  type ProductionMailSend,
} from "./production-mail-send.js";
import {
  MANAGED_TASK_ACTIONS,
  managedTaskDescriptors,
  type ProductionManagedTasks,
} from "./production-managed-tasks.js";
import {
  MemoryOpenInputError,
  memoryOpenDescriptor,
  type ProductionMemoryOpen,
} from "./production-memory-open.js";
import { memoryRecallDescriptor, type ProductionMemoryRecall } from "./production-memory-recall.js";
import {
  MemoryWriteError,
  type MemoryWriteLimits,
  memoryWriteToolDescriptors,
  type ProductionMemoryWriteTools,
} from "./production-memory-write.js";
import {
  OfferOptionsInputError,
  offerOptionsDescriptor,
  type ProductionMessageOptions,
} from "./production-message-options.js";
import {
  MISSED_RECORD_CAPABILITY_REF,
  MissedRecordInputError,
  missedRecordDescriptor,
  type ProductionMissedRecords,
} from "./production-missed-records.js";
import {
  ONLINE_TOOL,
  type OnlineConsent,
  onlineErrorCode,
  onlineToolDescriptor,
  type ProductionOnlineWork,
} from "./production-online-work.js";
import { OwedInputError, owedToolDescriptors, type ProductionOwed } from "./production-owed.js";
import {
  OwnerRuleError,
  ownerRuleToolDescriptors,
  type ProductionOwnerRuleTools,
} from "./production-owner-rules.js";
import type { ProductionOwnerSteering } from "./production-owner-steering.js";
import {
  PERCEPTION_READ_CAPABILITY_REF,
  PerceptionToolError,
  type ProductionPerceptionTools,
  perceptionReadUnavailable,
  perceptionToolDescriptors,
} from "./production-perception-tools.js";
import {
  PHONE_CALL_PLACE_CAPABILITY_REF,
  type PhoneCallAccess,
  PhoneCallInputError,
  type ProductionPhoneCallTool,
  phoneCallPlaceDescriptor,
  phoneCallStopDescriptor,
} from "./production-phone-call-tool.js";
import {
  type ProductionProjectWork,
  type ProjectApproval,
  projectToolDescriptor,
  projectToolRejection,
} from "./production-project-work.js";
import {
  ProposalInputError,
  RECORD_PROPOSAL_OUTCOME_CAPABILITY_REF,
  recordProposalOutcomeDescriptor,
} from "./production-proposals.js";
import {
  type ProductionReminderTools,
  ReminderInputError,
  reminderToolDescriptors,
} from "./production-reminder-writer.js";
import {
  type ProductionReviews,
  ReviewInputError,
  reviewScheduleDescriptor,
} from "./production-reviews.js";
import {
  SANDBOX_TOOL_RESULT_LOST,
  SANDBOX_TOOL_RESULT_LOST_MESSAGE,
} from "./production-sandbox-lost-result-recovery.js";
import {
  failedCommandModelContent,
  SANDBOX_HOST_COMPLETION_CONTRADICTED,
  SANDBOX_HOST_COMPLETION_CONTRADICTED_MESSAGE,
  SANDBOX_TOOL_DEADLINE_EXCEEDED,
  SANDBOX_TOOL_DEADLINE_EXCEEDED_MESSAGE,
  SANDBOX_WRITE_EFFECT_UNVERIFIED,
  SANDBOX_WRITE_EFFECT_UNVERIFIED_MESSAGE,
  type SandboxToolCompletion,
  type SandboxToolDelivery,
  sandboxCeilingExceededMessage,
} from "./production-sandbox-tool-result.js";
import {
  type ProductionSettingsTools,
  type SettingsAccess,
  SettingsToolError,
  settingsToolDescriptors,
} from "./production-settings-tools.js";
import {
  type ProductionSkillWriter,
  type SkillWriteApproval,
  SkillWriteError,
  skillWriteDescriptor,
} from "./production-skill-writer.js";
import {
  type ProductionSkillTools,
  SkillToolError,
  skillToolDescriptors,
} from "./production-skills.js";
import { type StageTiming, stageTiming } from "./production-stage-timing.js";
import {
  childSubthreadDescriptors,
  mainSubthreadDescriptors,
  type ProductionSubthreads,
  SUBTHREAD_CAPABILITY_PREFIX,
  subthreadSideDescriptors,
} from "./production-subthreads.js";
import {
  type ProductionTellOwner,
  TellOwnerInputError,
  tellOwnerDescriptor,
} from "./production-tell-owner.js";
import {
  type ProductionThreadTasks,
  SubthreadToolError,
  threadTaskDescriptors,
} from "./production-thread-tasks.js";
import {
  browserCardRow,
  browserHandOverRow,
  browserStepRow,
  onlineFilesRow,
  onlineSubmitRow,
  productionToolActionRegistry,
  skillTrialRow,
  WEB_SEND_CAPABILITY_REF,
} from "./production-tool-actions.js";
import { TrialCheckError } from "./production-trial-checks.js";
import type { ProductionTrials } from "./production-trials.js";
import {
  type ProductionVaultTools,
  VaultToolInputError,
  vaultToolDescriptors,
} from "./production-vault-tools.js";
import { beforeDeadline } from "./production-worker-deadline.js";
import { ProductionWorkerForwardTransport } from "./production-worker-forward-transport.js";
import type { ProductionWorkerParentBindingRegistryWriter } from "./production-worker-parent-binding-registry.js";
import { SkillReadingToolError } from "./skill-reading-test.js";
import { saveToolDisplayImage } from "./tool-display-images.js";
import { withToolGuidelines } from "./tool-guidelines.js";
import type { CodingNetworkFacts } from "./workspace-auto-authorization.js";

type ExecuteRequest = Extract<ExecutionV2Request, { type: "work.execute" }>;
type WorkerToolCompletion = Pick<
  Extract<ExecutionV2Event, { type: "work.result" }>["payload"],
  "outcome" | "outputRef" | "errorCode" | "externalActionId"
> & { readonly processExitCode?: number; readonly resourceCeiling?: CapabilityResourceCeiling };
type OwnerScopeGate =
  | ((extras?: OwnerScopeIntentExtras) => Promise<RuntimeToolExecutionResult | undefined>)
  | undefined;
const BUILTIN_PREFLIGHT: Readonly<
  Record<string, { readonly prefix: string; readonly reasonCode: string }>
> = Object.freeze({
  "owner-memory": { prefix: "memory-recall", reasonCode: "MEMORY_RECALL_OWNER_SCOPE" },
  "owner-conversation": { prefix: "conversation", reasonCode: "CONVERSATION_OWNER_SCOPE" },
  "owner-memory-record": { prefix: "memory-open", reasonCode: "MEMORY_OPEN_OWNER_SCOPE" },
  "owner-reminder": { prefix: "reminder", reasonCode: "REMINDER_OWNER_SCOPE" },
  "owner-memory-write": { prefix: "memory-write", reasonCode: "MEMORY_WRITE_OWNER_SCOPE" },
  "owner-message": { prefix: "tell-owner", reasonCode: "TELL_OWNER_OWNER_SCOPE" },
  "owner-review": { prefix: "review", reasonCode: "REVIEW_OWNER_SCOPE" },
  "owner-owed": { prefix: "owed", reasonCode: "OWED_OWNER_SCOPE" },
  "owner-mail": { prefix: "mail-read", reasonCode: "MAIL_READ_OWNER_SCOPE" },
  "owner-options": { prefix: "offer-options", reasonCode: "OFFER_OPTIONS_OWNER_SCOPE" },
  "owner-subthread": { prefix: "subthread", reasonCode: "SUBTHREAD_OWNER_SCOPE" },
  "owner-project": { prefix: "project", reasonCode: "PROJECT_OWNER_SCOPE" },
  "owner-online-computer": {
    prefix: "online-computer",
    reasonCode: "ONLINE_COMPUTER_OWNER_SCOPE",
  },
  "owner-plan": { prefix: "thread-task", reasonCode: "THREAD_TASK_OWNER_SCOPE" },
  "owner-rule": { prefix: "owner-rule", reasonCode: "OWNER_RULE_OWNER_SCOPE" },
  "owner-perception": { prefix: "perception", reasonCode: "PERCEPTION_OWNER_SCOPE" },
  "owner-vault": { prefix: "vault", reasonCode: "VAULT_OWNER_SCOPE" },
  "himawari-skill": { prefix: "skill", reasonCode: "SKILL_READ" },
  "himawari-trial": { prefix: "trial", reasonCode: "TRIAL_OWNER_SCOPE" },
  "owner-skill": { prefix: "skill-write", reasonCode: "SKILL_WRITE_OWNER_SCOPE" },
  "conversation-context": { prefix: "context-recall", reasonCode: "CONTEXT_RECALL_RUNTIME" },
});
const PERCEPTION_EXTERNAL_ORIGIN = "perception_read";
const BROWSER_EXTERNAL_ORIGIN = "browser_page";
interface LedgerOutcome {
  readonly state: ActionLedgerSettledState;
  readonly errorCode: string | null;
}

const LEDGER_ERROR_CODE_CHARACTERS = 128;

function ledgerError(code: string): string {
  return code.slice(0, LEDGER_ERROR_CODE_CHARACTERS) || "failed";
}

function ledgerOutcome(
  marker: string,
  row: ToolActionRow | undefined,
  result: RuntimeToolExecutionResult,
): LedgerOutcome | undefined {
  if (result.outcome !== "succeeded")
    return {
      state: row?.sideEffect === "irreversible" ? "unknown" : "not_done",
      errorCode: ledgerError(result.errorCode ?? "failed"),
    };
  let value: unknown;
  try {
    value = JSON.parse(result.modelContent ?? "null");
  } catch {
    value = null;
  }
  const record =
    value !== null && typeof value === "object" ? (value as Record<string, unknown>) : {};
  if (marker === "mail") {
    const status = record["status"];
    if (status === "sent") return { state: "done", errorCode: null };
    return { state: "not_done", errorCode: ledgerError(`MAIL_${String(status)}`.toUpperCase()) };
  }
  if (marker === "perception" && typeof record["state"] === "string") {
    const state = record["state"];
    if (state === "succeeded") return { state: "done", errorCode: null };
    if (state === "result_unknown") return { state: "unknown", errorCode: "DEVICE_RESULT_UNKNOWN" };
    if (state === "queued" || state === "waiting_owner") return undefined;
    return { state: "not_done", errorCode: ledgerError(`DEVICE_${state}`.toUpperCase()) };
  }
  if (marker === "app" && record["isError"] === true)
    return { state: "not_done", errorCode: "APP_REPORTED_ERROR" };
  return { state: "done", errorCode: null };
}

class TellFirst {
  #acted = false;

  readonly required = () => !this.#acted;

  acted(): void {
    this.#acted = true;
  }
}

class OwnerScopeStop extends Error {
  readonly result: RuntimeToolExecutionResult;
  constructor(result: RuntimeToolExecutionResult) {
    super("OWNER_SCOPE_STOP");
    this.result = result;
  }
}
interface OutboundCheckRecord {
  readonly toolCallId: string;
  readonly verdict: OutboundVerdict;
}

function outboundRefusal(
  verdict: "carries" | "secret",
  kind: OutgoingContent["kind"],
): RuntimeToolSettledResult {
  const [errorCode, note] =
    verdict === "secret"
      ? ["OUTBOUND_SECRET_NOT_SENT", TOOL_RESULT_OUTBOUND_SECRET.text]
      : [
          "OUTBOUND_CONTENT_RETURNED",
          (kind === "task_brief"
            ? TOOL_RESULT_ONLINE_BRIEF_RETURNED
            : TOOL_RESULT_OUTBOUND_CONTENT_RETURNED
          ).text,
        ];
  return {
    dispatchState: "not_sent",
    outcome: "failed",
    resultRef: null,
    errorCode,
    externalActionId: null,
    modelContent: JSON.stringify({ error: errorCode, note }),
    refused: true,
  };
}

const EVENT_POLL_MS = 50;
const AUTHORITY_STOP_WAIT_MS = 30_000;
const unknownResult = (): RuntimeToolSettledResult => ({
  dispatchState: "possibly_sent",
  outcome: "result_unknown",
  resultRef: null,
  errorCode: "WORKER_RESULT_RECONCILIATION_REQUIRED",
  externalActionId: null,
  modelContent: "执行结果尚未确认，不能重新执行该操作。",
});

export function recordedToolOutput(options: {
  readonly ownerId: RuntimeRequest["ownerId"];
  readonly agentId: RuntimeRequest["agentId"];
  readonly artifacts: Pick<RunPayloadArtifactPort, "lookup">;
  readonly payloads: Pick<PayloadStorePort, "get">;
  readonly protector: Pick<PayloadProtectorPort, "unprotect">;
}): (runId: RuntimeToolInvocation["runId"], toolCallId: string) => Promise<unknown> {
  return async (runId, toolCallId) => {
    const found = await options.artifacts.lookup({
      runId,
      purpose: "trace",
      operationKey: runArtifactKey("runtime-tool-output", digest([runId, toolCallId])),
    });
    const payload = found ? await options.payloads.get(found.payloadRef) : undefined;
    if (!payload || payload.contentType !== "application/json") return undefined;
    const bytes = await options.protector.unprotect({
      ownerId: options.ownerId,
      agentId: options.agentId,
      payload,
    });
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  };
}

function digest(value: unknown): string {
  return createHash("sha256")
    .update(
      JSON.stringify(value, (_key, item: unknown) =>
        item !== null && typeof item === "object" && !Array.isArray(item)
          ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => a.localeCompare(b)))
          : item,
      ),
    )
    .digest("hex");
}
function executionIdentity(
  invocation: RuntimeToolInvocation,
  originalAuthority?: { deploymentId: string; authorityEpoch: number; fencingToken: number },
) {
  const { executionDeadlineAt: _deadline, toolBatchRef: _batch, ...stable } = invocation;
  if (!invocation.context) return stable;
  const { executionLease, continuationRef: _continuation, ...context } = invocation.context;
  return {
    ...stable,
    context: {
      ...context,
      authority: {
        deploymentId: originalAuthority?.deploymentId ?? executionLease.deploymentId,
        authorityEpoch: originalAuthority?.authorityEpoch ?? executionLease.authorityEpoch,
        fencingToken: originalAuthority?.fencingToken ?? executionLease.fencingToken,
      },
    },
  };
}

async function nextWithAuthority<T>(
  next: Promise<T>,
  deadline: number,
  assertCurrent: () => Promise<void>,
): Promise<T> {
  const pending = next.then(
    (value) => ({ kind: "event" as const, value }),
    (error: unknown) => ({ kind: "error" as const, error }),
  );
  while (true) {
    await beforeDeadline(assertCurrent(), deadline);
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const result = await beforeDeadline(
        Promise.race([
          pending,
          new Promise<{ kind: "check" }>((resolve) => {
            timer = setTimeout(() => resolve({ kind: "check" }), EVENT_POLL_MS);
          }),
        ]),
        deadline,
      );
      if (result.kind === "error") throw result.error;
      if (result.kind === "event") {
        await beforeDeadline(assertCurrent(), deadline);
        return result.value;
      }
    } finally {
      clearTimeout(timer);
    }
  }
}

function appCallTargets(access: AppCallAccess) {
  return [
    { type: "app", ref: access.app },
    { type: "app-tool", ref: access.tool },
  ];
}

function appApproval(access: AppCallAccess, step?: string): OwnerScopeIntentExtras {
  return {
    ...(step === undefined ? {} : { step }),
    targets: appCallTargets(access),
    display: async () => ({
      displayTitle: `${access.title} · ${access.tool}`,
      bodyPreview: appCallPreview(access),
      origin: null,
    }),
  };
}

function appCallPreview(access: AppCallAccess): string | null {
  return approvalBodyPreview(
    JSON.stringify(access.arguments),
    APPROVAL_BODY_PREVIEW_DEFAULT_CHARACTERS,
  );
}

function appBatchApproval(batch: string, rows: readonly AppCodeBatchRow[]): OwnerScopeIntentExtras {
  return {
    step: batch,
    targets: rows.map(({ step }) => ({ type: "app-code-call", ref: step })),
    covers: rows.map(({ step, access }) => ({
      step,
      targets: appCallTargets(access),
      title: `${access.title} · ${access.tool}`,
      preview: appCallPreview(access),
    })),
    display: async () => ({
      displayTitle: `要做 ${rows.length} 件事`,
      bodyPreview: approvalBodyPreview(
        rows
          .map(
            ({ access }, index) =>
              `${index + 1}. ${access.title} · ${access.tool} · ${JSON.stringify(access.arguments)}`,
          )
          .join("\n"),
        APPROVAL_BODY_PREVIEW_MAXIMUM_CHARACTERS,
      ),
      origin: null,
    }),
  };
}

function mailSendApproval(access: MailSendAccess): OwnerScopeIntentExtras {
  const { mail } = access;
  return {
    ...(access.onlyToOwner ? { disclosure: "same_owner" as const } : {}),
    targets: [
      { type: "mail-account", ref: access.account },
      ...[...mail.to, ...mail.cc].map((ref) => ({ type: "mail-recipient", ref })),
    ],
    display: async () => ({
      displayTitle: `发邮件给 ${mail.to[0]}${mail.to.length > 1 ? ` 等 ${mail.to.length} 人` : ""}`,
      bodyPreview: approvalBodyPreview(
        mailPreviewText(mail, access.account),
        MAIL_APPROVAL_BODY_PREVIEW_MAXIMUM_CHARACTERS,
      ),
      origin: null,
    }),
  };
}

function phoneCallApproval(access: PhoneCallAccess): OwnerScopeIntentExtras {
  return {
    targets: [{ type: "phone-number", ref: access.number }],
    askUntil: access.askUntil,
    display: async () => ({
      displayTitle: `打电话给${access.shop}`,
      bodyPreview: approvalBodyPreview(
        access.preview,
        MAIL_APPROVAL_BODY_PREVIEW_MAXIMUM_CHARACTERS,
      ),
      origin: null,
    }),
  };
}

function skillApproval(approval: SkillWriteApproval): OwnerScopeIntentExtras {
  const { name, title, body, askFor } = approval;
  return {
    ...(askFor === null ? {} : { step: `skill:${askFor}`, alwaysAsk: true as const }),
    targets: [{ type: "skill", ref: name }],
    display: async () => ({
      displayTitle: title,
      bodyPreview:
        body === null
          ? null
          : approvalBodyPreview(
              body,
              askFor === null
                ? APPROVAL_BODY_PREVIEW_DEFAULT_CHARACTERS
                : MAIL_APPROVAL_BODY_PREVIEW_MAXIMUM_CHARACTERS,
            ),
      origin: null,
    }),
  };
}

function projectApproval(approval: ProjectApproval, askUntil: string): OwnerScopeIntentExtras {
  return {
    targets: [{ type: "project", ref: approval.project }],
    askUntil,
    display: async () => ({
      displayTitle: approval.title,
      bodyPreview: approvalBodyPreview(
        approval.body,
        MAIL_APPROVAL_BODY_PREVIEW_MAXIMUM_CHARACTERS,
      ),
      origin: null,
    }),
  };
}

function onlineApproval({ objective, files, submission }: OnlineConsent): OwnerScopeIntentExtras {
  const sites = [...new Set([...(files?.sites ?? []), ...(submission?.sites ?? [])])];
  const title = submission
    ? "发布到网上？"
    : files?.files.length === 1
      ? `把“${posix.basename(files.files[0]?.path ?? "")}”放进能上网的电脑？`
      : `把这 ${files?.files.length ?? 0} 个文件放进能上网的电脑？`;
  const shown = (value: string) =>
    approvalBodyPreview(value, MAIL_APPROVAL_BODY_PREVIEW_MAXIMUM_CHARACTERS) ?? "";
  const rows = [
    ...(submission
      ? [
          { label: "发到", value: submission.sites.join("、") },
          { label: "谁能看", value: submission.seenBy },
          { label: "内容", value: submission.what },
        ]
      : []),
    ...(files
      ? [
          ...(submission || files.files.length > 1
            ? [
                {
                  label: "放进去的文件",
                  value: files.files
                    .map(({ path, sizeBytes }) => `${path}（${formatFileSize(sizeBytes)}）`)
                    .join("、"),
                },
              ]
            : []),
          { label: "拿去做什么", value: objective },
          { label: "只能连", value: sites.join("、") },
          { label: "做完以后", value: "电脑和里面的文件一起删掉" },
        ]
      : []),
  ].map(({ label, value }) => ({ label, value: shown(value) }));
  return {
    targets: sites.map((ref) => ({ type: "web-site", ref })),
    ...(submission
      ? { alwaysAsk: true }
      : {
          intentParameters: {
            action: "put the user's own files on a computer that can go online",
            files: files?.files.map(({ path }) => path) ?? [],
            can_only_reach: sites,
            for: objective,
          },
        }),
    display: async () => ({
      displayTitle: title,
      bodyPreview: rows.map(({ label, value }) => `${label}：${value}`).join("\n"),
      origin: null,
      card: {
        rows,
        warnings: [],
        fields: [],
        ...(submission
          ? { confirm: "发布", decline: "先不发" }
          : { confirm: "放进去", decline: "不要" }),
      },
    }),
  };
}

export function subthreadLedgerRow(
  invocation: Pick<RuntimeToolInvocation, "capabilityRef" | "arguments">,
  row: ToolActionRow,
): ToolActionRow {
  return invocation.capabilityRef === `${SUBTHREAD_CAPABILITY_PREFIX}condition_task_update` &&
    invocation.arguments["met_note"] !== undefined
    ? { ...row, undo: "none" }
    : row;
}

export function settingsTierRow(
  row: ToolActionRow,
  access: Pick<SettingsAccess, "tier" | "undoTier">,
): ToolActionRow {
  const { tier, undoTier } = access;
  const undo =
    undoTier === null || undoTier === 4 ? "none" : undoTier === 3 ? "assisted" : row.undo;
  if (tier <= 2) return undo === undefined ? row : { ...row, undo };
  const { himawariSideOnly: _side, ...rest } = row;
  return {
    ...rest,
    ...(undo === undefined ? {} : { undo }),
    reversible: false,
    sideEffect: "irreversible",
    ownerPresenceRequired: tier === 4,
  };
}

function settingsApproval(access: SettingsAccess): OwnerScopeIntentExtras {
  const changed = Object.fromEntries(
    Object.entries(access.payload).filter(
      ([key, value]) =>
        value !== null &&
        key !== "expectedRevision" &&
        key !== "expectedVersion" &&
        !(key in access.before && JSON.stringify(access.before[key]) === JSON.stringify(value)),
    ),
  );
  return {
    targets: [{ type: "setting", ref: access.setting.row.type }],
    display: async () => ({
      displayTitle: `改设置 · ${access.setting.row.name.zh}`,
      bodyPreview: approvalBodyPreview(
        JSON.stringify(changed),
        APPROVAL_BODY_PREVIEW_DEFAULT_CHARACTERS,
      ),
      origin: null,
    }),
  };
}

function reject(): never {
  throw new ApplicationPortError(PORT_ERROR_CODES.HANDLE_REVOKED, "Runtime tool is not authorized");
}

function preDispatchFailure(error: unknown): { reasonCode: string; modelContent: string } {
  if (error instanceof ApplicationPortError) {
    switch (error.code) {
      case PORT_ERROR_CODES.CONFLICT:
        return {
          reasonCode: "WORKER_ADMISSION_CONFLICT",
          modelContent: "操作尚未派发：资源或请求状态发生冲突。",
        };
      case PORT_ERROR_CODES.HANDLE_REVOKED:
        return {
          reasonCode: "WORKER_AUTHORIZATION_DENIED",
          modelContent: "操作尚未派发：执行权限已失效或不再允许本次操作。",
        };
      case PORT_ERROR_CODES.NOT_AUTHORITATIVE:
        return {
          reasonCode: "WORKER_AUTHORITY_UNAVAILABLE",
          modelContent: "操作尚未派发：当前执行权不可用。",
        };
      case PORT_ERROR_CODES.NOT_FOUND:
        return {
          reasonCode: "WORKER_ADMISSION_RESOURCE_MISSING",
          modelContent: "操作尚未派发：执行所需资源已不存在。",
        };
      case PORT_ERROR_CODES.DUPLICATE:
        return {
          reasonCode: "WORKER_ADMISSION_ALREADY_RECORDED",
          modelContent: "操作尚未派发：该请求已被记录，请先检查原请求状态。",
        };
      case PORT_ERROR_CODES.INVALID_OPERATION:
      case PORT_ERROR_CODES.OPERATION_NOT_INSTALLED:
        return {
          reasonCode: "WORKER_OPERATION_UNAVAILABLE",
          modelContent: "操作尚未派发：当前执行方式不可用。",
        };
      case PORT_ERROR_CODES.PROVIDER_FAILURE:
      case PORT_ERROR_CODES.INJECTED_FAILURE:
        return {
          reasonCode: "WORKER_ADMISSION_UNAVAILABLE",
          modelContent: "操作尚未派发：执行准入服务暂不可用。",
        };
    }
  }

  const code = error instanceof Error ? error.message : "";
  switch (code) {
    case "WORKER_DEADLINE_EXCEEDED":
      return {
        reasonCode: code,
        modelContent: "操作未派发：执行期限已到。请重新检查当前期限后再决定是否发起新请求。",
      };
    case "WORKER_RESOURCE_CEILING_CHANGED":
      return {
        reasonCode: code,
        modelContent: "操作未派发：允许的资源上限已变化，请重新检查授权和资源上限。",
      };
    case "SANDBOX_PREPARATION_AUTHORITY_CHANGED":
    case "SANDBOX_CHILD_SCOPE_EXCEEDED":
      return {
        reasonCode: "WORKER_AUTHORITY_UNAVAILABLE",
        modelContent: "操作尚未派发：当前执行权或授权范围已变化。",
      };
    case "SANDBOX_DIRECTORY_GRANT_UNAVAILABLE":
      return {
        reasonCode: "WORKER_AUTHORIZATION_DENIED",
        modelContent: "操作尚未派发：目录授权已失效或不可用。",
      };
    case "SANDBOX_STRICT_MODE_UNAVAILABLE":
      return {
        reasonCode: code,
        modelContent:
          "操作未执行：当前是严格模式，所有工具都必须在容器里运行，这个工具还不能在容器里运行，所以在严格模式下不可用。不要改用其他方式执行同样的操作，请告诉用户这个限制。",
      };
    default:
      return {
        reasonCode: "WORKER_NOT_DISPATCHED",
        modelContent: "操作尚未派发，未开始执行。",
      };
  }
}

type SandboxAdmission = NonNullable<WorkerDelegationAdmissionServiceOptions["sandbox"]>;
export type ProductionRuntimeSandbox = Omit<SandboxAdmission, "prepare"> & {
  readonly preparations?: SandboxAdmission["preparations"] &
    Partial<
      Pick<SandboxExecutionPreparationPort, "readAdmissionByInvocation" | "assertResultAuthority">
    >;
  readonly prepare: (
    admission: ConsumeCapabilityInvocationInput,
    invocation: RuntimeToolInvocation,
    parentCall?: RuntimeToolInvocation,
    signal?: AbortSignal,
  ) => ReturnType<SandboxAdmission["prepare"]>;
};

export interface ProductionRuntimeToolsOptions {
  readonly timeZone: OwnerTimeZoneReader;
  readonly steering?: Pick<ProductionOwnerSteering, "subscribe" | "follow"> &
    Partial<Pick<ProductionOwnerSteering, "carriedNotes">>;
  readonly completeSandboxToolResult?: (
    input: { runId: string; invocationId: string },
    delivery: SandboxToolDelivery,
  ) => Promise<SandboxToolCompletion | null | undefined>;

  readonly coding?: NonNullable<ProductConfiguration["runPolicy"]>["coding"];
  readonly codingNetwork?: CodingNetworkFacts;
  readonly publicSearch?: NonNullable<ProductConfiguration["runPolicy"]>["publicSearch"];
  readonly publicFetch?: NonNullable<ProductConfiguration["runPolicy"]>["publicFetch"];
  readonly fileReadEnabled?: boolean;
  readonly sandbox?: ProductionRuntimeSandbox;
  readonly managedTasks?: ProductionManagedTasks;
  readonly backgroundCommands?: BackgroundCommandLimits;
  readonly memoryRecall?: Pick<ProductionMemoryRecall, "recallWithClassification">;
  readonly conversations?: Pick<ProductionConversationTools, "run">;
  readonly memoryOpen?: Pick<ProductionMemoryOpen, "open">;
  readonly reminders?: Pick<ProductionReminderTools, "run">;
  readonly memoryWrite?: {
    readonly tools: Pick<ProductionMemoryWriteTools, "run">;
    readonly limits: MemoryWriteLimits;
  };
  readonly tellOwner?: Pick<ProductionTellOwner, "run">;
  readonly quietRun?: (runId: string) => boolean;
  readonly talkOnlyRun?: (runId: string) => boolean;
  readonly reviews?: {
    readonly schedule: Pick<ProductionReviews, "run">;
    readonly missed: Pick<ProductionMissedRecords, "run">;
  };
  readonly owed?: Pick<ProductionOwed, "run">;
  readonly subthreads?: Pick<ProductionSubthreads, "run" | "conversation" | "canOpenSubthreads">;
  readonly projects?: Pick<ProductionProjectWork, "run">;
  readonly online?: Pick<ProductionOnlineWork, "run">;
  readonly approvalWaitMs?: number;
  readonly threadTasks?: Pick<ProductionThreadTasks, "run">;
  readonly mailRead?: Pick<ProductionMailRead, "run">;
  readonly mailSend?: Pick<ProductionMailSend, "run">;
  readonly phoneCalls?: Pick<ProductionPhoneCallTool, "place" | "stop">;
  readonly messageOptions?: Pick<
    ProductionMessageOptions,
    "offer" | "offerLaunch" | "recordProposalOutcome"
  >;
  readonly ownerRules?: Pick<ProductionOwnerRuleTools, "run">;
  readonly perception?: Pick<ProductionPerceptionTools, "run">;
  readonly vault?: Pick<ProductionVaultTools, "run">;
  readonly apps?: Pick<ProductionAppTools, "run">;
  readonly browser?: Pick<ProductionBrowserTools, "run">;
  readonly outboundContent: Pick<OutboundContentGate, "judge" | "display" | "carriesSecret">;
  readonly workspaceFiles?: Pick<ProductionBrowserFiles, "read">;
  readonly browserFiles?: Pick<ProductionBrowserFiles, "save" | "read">;
  readonly markToolPlace?: (mark: ToolPlaceMark) => Promise<void>;
  readonly settings?: Pick<ProductionSettingsTools, "run">;
  readonly skills?: Pick<ProductionSkillTools, "run">;
  readonly skillWriter?: Pick<ProductionSkillWriter, "run">;
  readonly trials?: Pick<ProductionTrials, "of" | "recordAction">;
  readonly trialTools?: {
    descriptors(runId: string): Promise<readonly RuntimeToolDescriptor[]>;
    run(invocation: RuntimeToolInvocation): Promise<unknown>;
  };
  readonly runSessionId?: (runId: RuntimeRequest["runId"]) => Promise<string | undefined>;
  readonly toolActions?: ToolActionRegistry;
  readonly readOnlyRun?: (runId: RuntimeRequest["runId"]) => Promise<boolean>;
  readonly ownerScope?: Pick<OwnerScopeAuthorization, "authorize"> &
    Partial<Pick<OwnerScopeAuthorization, "coveredByAllowance">>;
  readonly ledger?: Pick<ActionLedgerStorePort, "settle">;
  readonly externalContent?: Pick<
    ContextExternalContent,
    "mark" | "read" | "readThread" | "markWorkspace" | "readWorkspace" | "originsOfRuns"
  >;
  readonly taskHandle?: (handle: GovernedCapabilityExecutionHandle) => Promise<boolean>;
  readonly fileRead?: ProductionFileReadServices;
  readonly ownerId: RuntimeRequest["ownerId"];
  readonly agentId: RuntimeRequest["agentId"];
  readonly capabilities: Pick<CapabilityRegistryStorePort, "get"> &
    Pick<CapabilityExecutionHandleStorePort, "getExecutionHandle"> &
    Partial<Pick<CapabilityExecutionHandleStorePort, "revokeExecutionHandle">>;
  readonly invocations: CapabilityInvocationReceiptPort;
  readonly transport: ExecutionTransportPort;
  readonly parents: ProductionWorkerParentBindingRegistryWriter;
  readonly peer: () => ExecutionAdmissionPeerBinding;
  readonly authority: () => CapabilityInvocationAuthority;
  readonly assertRunActive: (runId: RuntimeRequest["runId"]) => Promise<void>;
  readonly assertAuthority?: () => Promise<void>;
  readonly results: Pick<CapabilityInvocationResultPort, "lookupOutput">;
  readonly artifacts: RunPayloadArtifactPort;
  readonly payloads: Pick<PayloadStorePort, "get">;
  readonly protector: Pick<PayloadProtectorPort, "protect" | "unprotect">;
  readonly ceiling: CapabilityResourceCeiling;
  readonly maximumResourceCeiling?: (
    capabilityRef: string,
    capabilityVersion: string,
  ) => Promise<CapabilityResourceCeiling | undefined>;
  readonly clock: ClockPort;
  readonly ids: IdGeneratorPort;
}

interface SavedBackgroundCommand {
  readonly invocation: RuntimeToolInvocation;
  readonly command: BackgroundCommandReceipt;
}

const NO_ONE_WAITING: RuntimeStepEnd = Object.freeze({
  take: async () => [],
  answering: () => undefined,
  tidying: () => undefined,
  close: () => undefined,
});

export class ProductionRuntimeTools implements RuntimeToolPort {
  readonly #options: ProductionRuntimeToolsOptions;
  readonly #delegation: WorkerDelegationService;
  readonly #parents = new Map<string, ProductionExecutionAdmissionParentBinding>();
  readonly #exposed = new Map<string, ReadonlySet<string>>();
  readonly #registry: ToolActionRegistry;
  readonly #inFlight = new Map<
    string,
    { fingerprint: string; result: Promise<RuntimeToolExecutionResult> }
  >();
  readonly #background: ProductionBackgroundCommands | undefined;
  constructor(options: ProductionRuntimeToolsOptions) {
    this.#options = options;
    this.#registry = options.toolActions ?? productionToolActionRegistry();
    this.#delegation = this.#createDelegation();
    this.#background = options.backgroundCommands
      ? new ProductionBackgroundCommands({
          limits: options.backgroundCommands,
          now: () => options.clock.now(),
          timeZone: options.timeZone,
        })
      : undefined;
  }

  subscribeSteer(
    runId: RuntimeRequest["runId"],
    listener: (note: RuntimeSteerNote) => boolean,
  ): () => void {
    return this.#options.steering?.subscribe(runId, listener) ?? (() => undefined);
  }

  async carriedNotes(runId: RuntimeRequest["runId"]): Promise<readonly RuntimeSteerNote[]> {
    return (await this.#options.steering?.carriedNotes?.(runId)) ?? [];
  }

  followStepEnds(runId: RuntimeRequest["runId"]): RuntimeStepEnd {
    return this.#options.steering?.follow(runId) ?? NO_ONE_WAITING;
  }

  subscribeBackground(
    runId: RuntimeRequest["runId"],
    listener: (notice: RuntimeBackgroundCommandNotice) => boolean,
  ): () => void {
    return this.#background?.subscribe(runId, listener) ?? (() => undefined);
  }

  backgroundTaskRefs(runId: RuntimeRequest["runId"]): readonly string[] {
    return this.#background?.held(runId).map(({ taskRef }) => taskRef) ?? [];
  }

  async resumeBackground(
    runId: RuntimeRequest["runId"],
    taskRefs: readonly string[],
  ): Promise<void> {
    const background = this.#background;
    if (!background) return;
    for (const taskRef of taskRefs) {
      if (background.tracks(taskRef)) continue;
      const saved = await this.#options.artifacts.lookup({
        runId,
        purpose: "trace",
        operationKey: runArtifactKey("runtime-background-invocation", taskRef),
      });
      if (!saved) continue;
      const { invocation, command } = (await this.#readJson(
        saved.payloadRef,
      )) as SavedBackgroundCommand;
      background.resume(
        {
          taskRef,
          invocation,
          ...(command.commandRef ? { commandRef: command.commandRef } : {}),
          startedAt: Date.parse(command.startedAt),
          deadlineAt: Date.parse(command.deadlineAt),
        },
        async (signal) => {
          const services = this.#options.fileRead;
          if (!services) return undefined;
          const key = digest([invocation.runId, invocation.toolCallId]);
          return resumeProductionComputerCommand(
            invocation,
            services,
            this.#toolContext(invocation, key, signal),
          );
        },
      );
    }
  }

  get background(): ProductionBackgroundCommands | undefined {
    return this.#background;
  }

  #createDelegation(sandbox?: SandboxAdmission) {
    const options = this.#options;
    return new WorkerDelegationService({
      ...(sandbox ? { sandbox } : {}),
      invocations: options.invocations,
      invocationAuthority: options.authority,
      now: () => options.clock.now(),
      nextId: (scope) => options.ids.next(scope),
      transport: new ProductionWorkerForwardTransport({
        transport: options.transport,
        parentBindingWriter: options.parents,
        parentBindingFor: (message) => {
          const parentId =
            message.type === "work.execute" ? message.messageId : message.causationId;
          const binding = parentId === null ? undefined : this.#parents.get(parentId);
          if (!binding) throw new Error("RUNTIME_TOOL_PARENT_MISSING");
          return binding;
        },
      }),
    });
  }

  async listAuthorized(
    runId: RuntimeRequest["runId"],
    refs: readonly string[],
  ): Promise<readonly RuntimeToolDescriptor[]> {
    await this.#options.assertRunActive(runId);
    if (new Set(refs).size !== refs.length) reject();
    return this.#describe(runId, refs);
  }

  mainConversationTools(): Promise<readonly RuntimeToolDescriptor[]> {
    return this.#describe(null, []);
  }

  async #describe(
    runId: RuntimeRequest["runId"] | null,
    refs: readonly string[],
  ): Promise<readonly RuntimeToolDescriptor[]> {
    const descriptors: RuntimeToolDescriptor[] =
      this.#options.fileReadEnabled === false
        ? []
        : [
            {
              definition: "builtin-read",
              name: "read",
              capabilityRef: "host.file.read",
              capabilityHandleRef: null,
            },
          ];
    const coding = this.#options.coding;
    if (coding) {
      if (
        coding.enabledTools.includes("read") &&
        descriptors[0]?.capabilityRef === "host.file.read"
      )
        descriptors.splice(0, 1);
      for (const name of coding.enabledTools)
        descriptors.push({
          definition: "builtin-coding",
          name,
          capabilityRef: `${coding.capabilityRef}.${name}`,
          capabilityHandleRef: null,
          ...(this.#options.fileRead?.computer && ["read", "ls", "find", "grep"].includes(name)
            ? { executionMode: "parallel" as const }
            : {}),
        });
    }
    if (this.#options.publicSearch)
      descriptors.push({
        name: "web_search",
        showsWebPages: true,
        ...(this.#options.fileRead?.hostWeb ? { executionMode: "parallel" as const } : {}),
        capabilityRef: `${this.#options.publicSearch.capabilityRef}.web_search`,
        capabilityHandleRef: null,
        description: TOOL_WEB_SEARCH.text,
        parameters: {
          type: "object",
          properties: {
            query: { type: "string", minLength: 1, maxLength: 4096 },
            limit: { type: "integer", minimum: 1, maximum: 10 },
          },
          required: ["query"],
          additionalProperties: false,
        },
      });
    if (this.#options.publicFetch)
      descriptors.push({
        name: "web_fetch",
        showsWebPages: true,
        ...(this.#options.fileRead?.hostWeb ? { executionMode: "parallel" as const } : {}),
        capabilityRef: `${this.#options.publicFetch.capabilityRef}.web_fetch`,
        capabilityHandleRef: null,
        description: TOOL_WEB_FETCH.text,
        parameters: {
          type: "object",
          properties: {
            url: { type: "string", minLength: 1, maxLength: 8192 },
            offset: {
              type: "integer",
              minimum: 0,
              maximum: WEB_FETCH_MAXIMUM_OFFSET,
              description: TOOL_WEB_FETCH_OFFSET.text,
            },
          },
          required: ["url"],
          additionalProperties: false,
        },
      });
    const tasks: string[] = [];
    for (const ref of runId === null ? [] : refs) {
      const handle = await this.#handle(runId as RuntimeRequest["runId"], ref);
      if (this.#options.taskHandle && (await this.#options.taskHandle(handle))) tasks.push(ref);
      descriptors.push({
        capabilityRef: handle.capabilityRef,
        capabilityHandleRef: ref,
        name: `authorized_${digest(ref).slice(0, 24)}`,
        description: renderPrompt(TOOL_AUTHORIZED, {
          capabilityRef: handle.capabilityRef,
          operation: handle.operation,
        }),
        parameters: {
          type: "object",
          properties: { inputRef: { type: "string", enum: [...handle.inputRefs] } },
          required: ["inputRef"],
          additionalProperties: false,
        },
      });
    }
    const startable = this.#options.managedTasks !== undefined && tasks.length > 0;
    const backgroundBash =
      this.#background !== undefined &&
      descriptors.some(
        (descriptor) =>
          "definition" in descriptor &&
          descriptor.definition === "builtin-coding" &&
          descriptor.name === "bash",
      );
    if (startable || backgroundBash) {
      descriptors.push(
        ...managedTaskDescriptors().map((descriptor) =>
          backgroundBash ? descriptor : { ...descriptor, handleBound: true as const },
        ),
      );
      if (startable)
        descriptors.push({
          capabilityRef: "execution.task.start",
          capabilityHandleRef: null,
          handleBound: true,
          name: "background_task_start",
          description: TOOL_TASK_START.text,
          parameters: {
            type: "object",
            properties: {
              capabilityHandleRef: { type: "string", enum: tasks },
              inputRef: { type: "string" },
            },
            required: ["capabilityHandleRef", "inputRef"],
            additionalProperties: false,
          },
        });
    }
    if (this.#options.memoryRecall) descriptors.push(memoryRecallDescriptor());
    if (this.#options.reminders) descriptors.push(...reminderToolDescriptors());
    if (this.#options.memoryWrite)
      descriptors.push(...memoryWriteToolDescriptors(this.#options.memoryWrite.limits));
    const conversation =
      runId !== null && this.#options.subthreads
        ? await this.#options.subthreads.conversation(runId)
        : undefined;
    const kind = runId === null ? "main" : conversation?.kind;
    if (this.#options.tellOwner && kind !== "subthread") descriptors.push(tellOwnerDescriptor());
    if (this.#options.mailRead) descriptors.push(mailReadDescriptor());
    if (this.#options.mailSend) descriptors.push(mailSendDescriptor());
    if (this.#options.phoneCalls && kind !== "subthread")
      descriptors.push(phoneCallPlaceDescriptor(), phoneCallStopDescriptor());
    if (this.#options.messageOptions && kind !== "subthread")
      descriptors.push(offerOptionsDescriptor(), recordProposalOutcomeDescriptor());
    if (this.#options.subthreads && kind === "main")
      descriptors.push(...mainSubthreadDescriptors());
    if (this.#options.projects && kind === "main") descriptors.push(projectToolDescriptor());
    if (this.#options.online && kind === "main") descriptors.push(onlineToolDescriptor());
    if (this.#options.reviews && kind === "main")
      descriptors.push(reviewScheduleDescriptor(), missedRecordDescriptor());
    if (this.#options.owed && kind === "main") descriptors.push(...owedToolDescriptors());
    if (this.#options.skillWriter && kind !== "subthread") descriptors.push(skillWriteDescriptor());
    if (this.#options.subthreads && kind === "subthread") {
      descriptors.push(...subthreadSideDescriptors());
      if (conversation && (await this.#options.subthreads.canOpenSubthreads(conversation.threadId)))
        descriptors.push(
          ...childSubthreadDescriptors(),
          ...(this.#options.online ? [onlineToolDescriptor()] : []),
        );
    }
    if (this.#options.threadTasks && (kind === "main" || kind === "subthread"))
      descriptors.push(...threadTaskDescriptors());
    if (this.#options.ownerRules) descriptors.push(...ownerRuleToolDescriptors());
    if (this.#options.perception) descriptors.push(...perceptionToolDescriptors());
    if (this.#options.vault) descriptors.push(...vaultToolDescriptors());
    if (this.#options.apps) descriptors.push(...appToolDescriptors());
    if (this.#options.browser) descriptors.push(...browserToolDescriptors());
    if (this.#options.settings) descriptors.push(...settingsToolDescriptors());
    if (this.#options.skills) descriptors.push(...skillToolDescriptors());
    if (runId !== null && this.#options.trialTools && kind === "subthread")
      descriptors.push(...(await this.#options.trialTools.descriptors(runId)));
    if (runId !== null) this.#exposed.set(runId, new Set(refs));
    const readOnly = runId !== null && (await this.#options.readOnlyRun?.(runId)) === true;
    const offered = this.#registry.offer(descriptors, { readOnly });
    const conversations = [
      ...(this.#options.conversations ? conversationToolDescriptors() : []),
      ...(this.#options.memoryOpen ? [memoryOpenDescriptor()] : []),
    ];
    return withActionReason(
      this.#registry,
      withToolGuidelines(
        offered.length === 0 && conversations.length === 0
          ? offered
          : this.#registry.offer(
              [
                ...offered,
                toolResultRecallDescriptor(),
                toolSearchDescriptor(),
                ...(readOnly || kind === "subthread" ? [] : [ownerTellDescriptor()]),
                ...conversations,
              ],
              {
                readOnly,
              },
            ),
      ),
    );
  }

  async #taskStart(invocation: RuntimeToolInvocation): Promise<RuntimeToolInvocation> {
    if (
      invocation.capabilityHandleRef !== null ||
      invocation.capabilityRef !== "execution.task.start"
    )
      return invocation;
    const args = invocation.arguments;
    if (
      typeof args["capabilityHandleRef"] !== "string" ||
      typeof args["inputRef"] !== "string" ||
      Object.keys(args).length !== 2 ||
      !this.#exposed.get(invocation.runId)?.has(args["capabilityHandleRef"])
    )
      reject();
    const handle = await this.#handle(invocation.runId, args["capabilityHandleRef"]);
    if (!this.#options.taskHandle || !(await this.#options.taskHandle(handle))) reject();
    return {
      ...invocation,
      capabilityRef: handle.capabilityRef,
      capabilityHandleRef: handle.ref,
      arguments: { inputRef: args["inputRef"] },
    };
  }
  #isTaskManagement(invocation: RuntimeToolInvocation) {
    return (
      invocation.capabilityHandleRef === null &&
      MANAGED_TASK_ACTIONS.some((action) => invocation.capabilityRef === `execution.task.${action}`)
    );
  }
  #contentOrigin(invocation: RuntimeToolInvocation): string | null {
    if (invocation.capabilityHandleRef !== null) return `authorized:${invocation.capabilityRef}`;
    const named = this.#codingTool(invocation);
    const row = named
      ? this.#registry.forTool(named)
      : this.#registry.forCapability(invocation.capabilityRef);
    if (row?.resultOrigin === "owner_data") return null;
    return row?.tool ?? `unregistered:${invocation.capabilityRef}`;
  }
  async #provenance(
    invocation: RuntimeToolInvocation,
  ): Promise<{ readonly externalOrigins?: readonly string[] }> {
    const origins = originsOf(await this.#options.externalContent?.read(invocation.runId));
    return origins.length === 0 ? {} : { externalOrigins: origins };
  }
  async #markExternalContent(invocation: RuntimeToolInvocation): Promise<void> {
    const marker = this.#options.externalContent;
    if (!marker) return;
    const workspace = this.#workspaceAccess(invocation);
    if (!workspace) {
      const origin = this.#contentOrigin(invocation);
      if (origin !== null) await marker.mark(invocation.runId, origin);
      return;
    }
    const { runId } = invocation;
    const draftOnly = (await this.#options.trials?.of(runId)) !== undefined;
    if (workspace.writes && !draftOnly)
      for (const origin of originsOf(await marker.read(runId)))
        await marker.markWorkspace(workspace.grantId, runId, origin);
    if (workspace.command && this.#commandReachesNetwork()) {
      if (!draftOnly) await marker.markWorkspace(workspace.grantId, runId, "bash");
      await marker.mark(runId, "bash");
    }
    if (workspace.readsResult)
      for (const origin of originsOf(await marker.readWorkspace(workspace.grantId)))
        await marker.mark(runId, origin);
  }
  #workspaceAccess(invocation: RuntimeToolInvocation) {
    const grantId = this.#options.coding?.grantId;
    if (!grantId || invocation.capabilityHandleRef !== null) return undefined;
    if (
      invocation.capabilityRef === "execution.task.output" &&
      this.#background?.manages(invocation)
    )
      return { grantId, command: true, writes: false, readsResult: true };
    const named = this.#codingTool(invocation);
    const row = named ? this.#registry.forTool(named) : undefined;
    if (row?.family !== "coding") return undefined;
    return {
      grantId,
      command: row.targetType === "workspace-command",
      writes: row.actionKind !== "READ",
      readsResult: row.resultOrigin === "workspace",
    };
  }
  #commandReachesNetwork() {
    const network = this.#options.codingNetwork;
    return (
      !network ||
      (network.operationNetwork["bash"] !== "disabled" && network.allowedDomains.length > 0)
    );
  }
  #builtinRow(invocation: RuntimeToolInvocation): ToolActionRow | undefined {
    if (invocation.capabilityHandleRef !== null) return undefined;
    const row = this.#registry.forCapability(invocation.capabilityRef);
    return row?.family === "builtin" ? row : undefined;
  }
  #builtinExecutor(
    row: ToolActionRow,
  ):
    | ((
        invocation: RuntimeToolInvocation,
        gate: OwnerScopeGate,
        gateFor?: (row: ToolActionRow) => OwnerScopeGate,
        signal?: AbortSignal,
        tellFirst?: TellFirst,
        webHistory?: RuntimeWebHistory,
      ) => Promise<RuntimeToolExecutionResult>)
    | undefined {
    if (row.executor !== "owner_scoped") return undefined;
    if (row.targetType === "owner-memory" && this.#options.memoryRecall)
      return (invocation, gate) => this.#recall(invocation, gate);
    if (row.targetType === "owner-conversation" && this.#options.conversations)
      return (invocation, gate) => this.#conversation(invocation, gate);
    if (row.targetType === "owner-memory-record" && this.#options.memoryOpen)
      return (invocation, gate) => this.#memoryOpen(invocation, gate);
    if (row.targetType === "owner-reminder" && this.#options.reminders)
      return (invocation, gate) => this.#reminder(invocation, gate);
    if (row.targetType === "owner-memory-write" && this.#options.memoryWrite)
      return (invocation, gate) => this.#memoryWrite(invocation, gate);
    if (row.targetType === "owner-message" && this.#options.tellOwner)
      return (invocation, gate) => this.#tellOwner(invocation, gate);
    if (row.targetType === "owner-review" && this.#options.reviews)
      return (invocation, gate) => this.#review(invocation, gate);
    if (row.targetType === "owner-owed" && this.#options.owed)
      return (invocation, gate) => this.#owed(invocation, gate);
    if (row.targetType === "owner-mail" && this.#options.mailRead)
      return (invocation, gate) => this.#mailRead(invocation, gate);
    if (row.targetType === "owner-mail-send" && this.#options.mailSend)
      return (invocation, gate) => this.#mailSend(invocation, gate);
    if (row.targetType === "owner-phone-call" && this.#options.phoneCalls)
      return (invocation, gate) => this.#phoneCall(invocation, gate);
    if (row.targetType === "owner-subthread" && this.#options.subthreads)
      return (invocation, gate, gateFor) => {
        const derived = subthreadLedgerRow(invocation, row);
        return this.#subthread(invocation, gateFor && derived !== row ? gateFor(derived) : gate);
      };
    if (row.targetType === "owner-project" && this.#options.projects)
      return (invocation, gate) => this.#project(invocation, gate);
    if (row.targetType === "owner-online-computer" && this.#options.online)
      return (invocation, gate, gateFor, signal, tellFirst) =>
        this.#online(
          invocation,
          gate,
          { files: gateFor?.(onlineFilesRow(row)), submission: gateFor?.(onlineSubmitRow(row)) },
          signal,
          tellFirst,
        );
    if (row.targetType === "owner-plan" && this.#options.threadTasks)
      return (invocation, gate) => this.#threadTask(invocation, gate);
    if (row.targetType === "owner-options" && this.#options.messageOptions)
      return (invocation, gate) =>
        invocation.capabilityRef === RECORD_PROPOSAL_OUTCOME_CAPABILITY_REF
          ? this.#recordProposalOutcome(invocation, gate)
          : this.#offerOptions(invocation, gate);
    if (row.targetType === "owner-rule" && this.#options.ownerRules)
      return (invocation, gate) => this.#ownerRule(invocation, gate);
    if (row.targetType === "owner-perception" && this.#options.perception)
      return (invocation, gate) => this.#perception(invocation, gate);
    if (row.targetType === "owner-vault" && this.#options.vault)
      return (invocation, gate) => this.#vault(invocation, gate);
    if (row.targetType === "owner-app" && this.#options.apps)
      return (invocation, gate) => this.#app(invocation, row, gate);
    if (row.targetType === "owner-browser" && this.#options.browser)
      return (invocation, _gate, gateFor, signal, tellFirst, webHistory) =>
        this.#browser(
          invocation,
          (step) => gateFor?.(browserStepRow(row, step)),
          gateFor?.(browserHandOverRow(row)),
          (isPublic) => gateFor?.(browserCardRow(row, isPublic)),
          signal,
          tellFirst,
          webHistory,
        );
    if (row.targetType === "owner-settings" && this.#options.settings)
      return (invocation, _gate, gateFor) => this.#settings(invocation, row, gateFor);
    if (row.targetType === "owner-skill" && this.#options.skillWriter)
      return (invocation, gate, gateFor) =>
        this.#skillWrite(invocation, gate, gateFor?.(skillTrialRow(row)));
    if (row.targetType === "himawari-trial" && this.#options.trialTools)
      return (invocation, gate) => this.#trialTool(invocation, gate);
    if (row.targetType === "himawari-skill" && this.#options.skills)
      return (invocation, gate) => this.#skill(invocation, gate);
    return undefined;
  }
  #ownerScopeGate(
    invocation: RuntimeToolInvocation,
    row: ToolActionRow,
    signal: AbortSignal | undefined,
    tellFirst: TellFirst | undefined,
  ): OwnerScopeGate {
    if (row.authorization !== "owner_scope") return undefined;
    const ownerScope = this.#options.ownerScope;
    return async (extras) => {
      const trial = await this.#options.trials?.of(invocation.runId);
      if (trial)
        return row.ownThreadOnly || this.#background?.manages(invocation)
          ? undefined
          : this.#options.trials?.recordAction(trial, invocation, row, extras);
      if (!ownerScope) reject();
      let permission: PermissionDecision;
      try {
        permission = await ownerScope.authorize(
          invocation,
          row,
          async (key, value) => {
            const operationKey = storedRunArtifactKey("trace", key);
            const frozen = await this.#options.artifacts.lookup({
              runId: invocation.runId,
              purpose: "trace",
              operationKey,
            });
            return this.#readJson(
              frozen?.payloadRef ?? (await this.#writeJson(invocation, operationKey, value)).ref,
            );
          },
          signal,
          tellFirst ? { ...extras, tellFirst: tellFirst.required } : extras,
        );
      } catch (error) {
        await this.#options.assertRunActive(invocation.runId);
        signal?.throwIfAborted();
        const cause =
          error instanceof ApplicationPortError
            ? error.code
            : error instanceof Error
              ? error.name
              : "unknown";
        await this.#writeJson(
          invocation,
          runArtifactKey(
            "runtime-tool-diagnostic",
            `${digest([invocation.runId, invocation.toolCallId, "owner-scope", cause])}`,
          ),
          { stage: "not_dispatched", reasonCode: "authorization_component_error", cause },
        ).catch(() => undefined);
        signal?.throwIfAborted();
        permission = {
          decision: "DENY",
          reasonCode: "authorization_component_error",
          alternativesAllowed: false,
        };
      }
      if (permission.decision === "ALLOW") {
        tellFirst?.acted();
        return undefined;
      }
      const result = runtimeToolAuthorizationResult(permission);
      return result.outcome === "failed" ? { ...result, dispatchState: "not_sent" } : result;
    };
  }
  async #perception(
    invocation: RuntimeToolInvocation,
    gate: OwnerScopeGate,
  ): Promise<RuntimeToolExecutionResult> {
    const perception = this.#options.perception;
    return this.#ownerScoped(
      invocation,
      "perception",
      undefined,
      perception
        ? async (call) =>
            perception.run(call, {
              authorize: async () => {
                const stopped = await gate?.();
                if (stopped) throw new OwnerScopeStop(stopped);
                if (!gate) reject();
              },
              markExternalContent: async () => {
                await this.#options.externalContent?.mark(call.runId, PERCEPTION_EXTERNAL_ORIGIN);
              },
            })
        : undefined,
      (error) =>
        error instanceof PerceptionToolError
          ? { errorCode: error.code, note: error.note }
          : invocation.capabilityRef === PERCEPTION_READ_CAPABILITY_REF
            ? perceptionReadUnavailable()
            : {
                errorCode: "DEVICE_ACTION_UNAVAILABLE",
                note: TOOL_RESULT_DEVICE_ACTION_UNAVAILABLE.text,
              },
    );
  }
  async #app(
    invocation: RuntimeToolInvocation,
    row: ToolActionRow,
    gate: OwnerScopeGate,
  ): Promise<RuntimeToolExecutionResult> {
    const apps = this.#options.apps;
    return this.#ownerScoped(
      invocation,
      "app",
      undefined,
      apps
        ? async (call) => ({
            value: await apps.run(call, {
              authorize: async (access, step, batch) => {
                if (!gate) reject();
                const stopped = await gate({
                  ...appApproval(access, step),
                  ...(batch === undefined ? {} : { coveredBy: batch }),
                });
                if (stopped && batch !== undefined && stopped.errorCode === OWNER_WITHDREW_REASON)
                  throw new AppToolError(ACTION_WITHDRAWN_ERROR_CODE, stopped.modelContent);
                if (stopped) throw new OwnerScopeStop(stopped);
              },
              coveredByAllowance: async (access, step) =>
                (await this.#options.ownerScope?.coveredByAllowance?.(invocation, row, {
                  step,
                  targets: appCallTargets(access),
                })) ?? false,
              authorizeBatch: async (batch, rows) => {
                if (!gate) reject();
                const stopped = await gate(appBatchApproval(batch, rows));
                if (stopped) throw new OwnerScopeStop(stopped);
              },
              markExternalContent: async () => {
                await this.#options.externalContent?.mark(call.runId, APP_ACTION_EXTERNAL_ORIGIN);
              },
              recall: async (key) => {
                const found = await this.#options.artifacts.lookup({
                  runId: call.runId,
                  purpose: "trace",
                  operationKey: storedRunArtifactKey("trace", key),
                });
                return found ? this.#readJson(found.payloadRef) : undefined;
              },
              record: async (key, value) => {
                await this.#writeJson(call, storedRunArtifactKey("trace", key), value);
              },
              settle: (outcome, step) => this.#settle(call, outcome, step),
            }),
            contentClassification: "private",
          })
        : undefined,
      (error) =>
        error instanceof AppToolError
          ? { errorCode: error.code, note: error.note }
          : { errorCode: "APP_ACTION_FAILED", note: TOOL_RESULT_APP_ACTION_FAILED.text },
    );
  }
  async #browser(
    invocation: RuntimeToolInvocation,
    gateForStep: (step: BrowserStep | undefined) => OwnerScopeGate,
    handOverGate: OwnerScopeGate,
    cardGate: (isPublic: boolean) => OwnerScopeGate,
    signal?: AbortSignal,
    tellFirst?: TellFirst,
    webHistory?: RuntimeWebHistory,
  ): Promise<RuntimeToolExecutionResult> {
    const browser = this.#options.browser;
    return this.#ownerScoped(
      invocation,
      "browser",
      undefined,
      browser
        ? async (call) =>
            browser.run(call, {
              sendOut: (outgoing) =>
                this.#sendOut(call, outgoing, { webHistory }, signal, tellFirst),
              refuseSecrets: async (outgoing) => {
                if (this.#options.outboundContent.carriesSecret(outgoing))
                  throw new OwnerScopeStop(outboundRefusal("secret", outgoing.kind));
              },
              approveCard: async (site, isPublic, display) => {
                const chosen = cardGate(isPublic);
                if (!chosen) reject();
                const stopped = await chosen({
                  alwaysAsk: true,
                  step: BROWSER_CARD_STEP,
                  targets: [{ type: BROWSER_SITE_TARGET, ref: site }],
                  display,
                });
                if (stopped) throw new OwnerScopeStop(stopped);
              },
              authorizeSites: async (sites, display, step) => {
                const chosen = gateForStep(step);
                if (!chosen) reject();
                const stopped = await chosen({
                  targets: sites.map((ref) => ({ type: BROWSER_SITE_TARGET, ref })),
                  display,
                  ...(step ? { intentParameters: step.parameters } : {}),
                });
                if (stopped?.errorCode === CARD_WANTED_REASON) return "card_wanted";
                if (stopped) throw new OwnerScopeStop(stopped);
                return undefined;
              },
              handOver: async (handOver, display) => {
                if (!handOverGate) reject();
                const stopped = await handOverGate({ display, handOver });
                const outcome = browserHandOverOutcome(stopped && (stopped.errorCode ?? ""));
                if (!outcome) throw new OwnerScopeStop(stopped as RuntimeToolExecutionResult);
                return outcome;
              },
              tellBeforeOwnerWait: () => {
                if (tellFirst)
                  throw new OwnerScopeStop(
                    runtimeToolAuthorizationResult({
                      decision: "DENY",
                      reasonCode: RESULTS_NOT_TOLD,
                      alternativesAllowed: true,
                    }),
                  );
              },
              markExternalContent: async () => {
                await this.#options.externalContent?.mark(call.runId, BROWSER_EXTERNAL_ORIGIN);
              },
              markPlace: async (place) => {
                await this.#options.markToolPlace?.({
                  runId: call.runId,
                  toolCallId: call.toolCallId,
                  place,
                });
              },
              saveDownload: async (download) => {
                const key = digest([call.runId, call.toolCallId]);
                const saveCopy = this.#options.fileRead
                  ? this.#workflowContext(call, key, signal).saveCopy
                  : undefined;
                if (!this.#options.browserFiles || !saveCopy)
                  throw new BrowserFileError("COMPUTER_NOT_CONFIGURED");
                return this.#options.browserFiles.save({
                  invocation: call,
                  saveCopy,
                  ...download,
                });
              },
              readUpload: async (file) => {
                if (!this.#options.browserFiles)
                  throw new BrowserFileError("COMPUTER_NOT_CONFIGURED");
                return this.#options.browserFiles.read(call, file);
              },
              ...(signal ? { signal } : {}),
            })
        : undefined,
      (error) =>
        error instanceof BrowserToolError
          ? { errorCode: error.code, note: error.note }
          : { errorCode: "BROWSER_UNAVAILABLE", note: TOOL_RESULT_BROWSER_UNAVAILABLE.text },
    );
  }
  async #settings(
    invocation: RuntimeToolInvocation,
    row: ToolActionRow,
    gateFor: ((row: ToolActionRow) => OwnerScopeGate) | undefined,
  ): Promise<RuntimeToolExecutionResult> {
    const settings = this.#options.settings;
    return this.#ownerScoped(
      invocation,
      "settings",
      undefined,
      settings
        ? async (call) => ({
            value: await settings.run(call, {
              sessionId: async () => this.#options.runSessionId?.(call.runId),
              externalSources: async () =>
                originsOf(await this.#options.externalContent?.read(call.runId)),
              authorize: async (access) => {
                const gate = gateFor?.(settingsTierRow(row, access));
                if (!gate) reject();
                const stopped = await gate(settingsApproval(access));
                if (stopped) throw new OwnerScopeStop(stopped);
                return { recentlyAuthenticated: access.tier === 4 };
              },
            }),
            contentClassification: "private",
          })
        : undefined,
      (error) =>
        error instanceof SettingsToolError
          ? {
              errorCode: error.code,
              note: error.detail ? `${error.note}（${error.detail.slice(0, 300)}）` : error.note,
            }
          : { errorCode: "SETTINGS_REJECTED", note: TOOL_RESULT_SETTINGS_REJECTED.text },
    );
  }
  async #ownerRule(
    invocation: RuntimeToolInvocation,
    gate: OwnerScopeGate,
  ): Promise<RuntimeToolExecutionResult> {
    const rules = this.#options.ownerRules;
    return this.#ownerScoped(
      invocation,
      "rule",
      gate,
      rules
        ? async (call) => ({ value: await rules.run(call, await this.#provenance(call)) })
        : undefined,
      (error) => ({
        errorCode: error instanceof OwnerRuleError ? error.code : "RULE_UNAVAILABLE",
        note:
          error instanceof OwnerRuleError && error.detail
            ? `${TOOL_RESULT_RULE_REJECTED.text}（${error.detail.slice(0, 200)}）`
            : TOOL_RESULT_RULE_REJECTED.text,
      }),
    );
  }
  async #recall(
    invocation: RuntimeToolInvocation,
    gate: OwnerScopeGate,
  ): Promise<RuntimeToolExecutionResult> {
    const recall = this.#options.memoryRecall;
    return this.#ownerScoped(
      invocation,
      "recall",
      gate,
      recall
        ? async (call) => {
            const { output, contentClassification, externalContent } =
              await recall.recallWithClassification(call);
            if (externalContent)
              await this.#options.externalContent?.mark(
                call.runId,
                RECALLED_EXTERNAL_RECORD_ORIGIN,
              );
            return { value: output, contentClassification };
          }
        : undefined,
      (error) =>
        error instanceof Error && error.message === "MEMORY_RECALL_INPUT_INVALID"
          ? {
              errorCode: "MEMORY_RECALL_INPUT_INVALID",
              note: TOOL_RESULT_RECALL_INPUT_INVALID.text,
            }
          : { errorCode: "MEMORY_RECALL_UNAVAILABLE", note: TOOL_RESULT_RECALL_UNAVAILABLE.text },
    );
  }
  async #skill(
    invocation: RuntimeToolInvocation,
    gate: OwnerScopeGate,
  ): Promise<RuntimeToolExecutionResult> {
    const skills = this.#options.skills;
    return this.#ownerScoped(
      invocation,
      "skill",
      gate,
      skills ? async (call) => ({ value: await skills.run(call) }) : undefined,
      (error) =>
        error instanceof SkillToolError
          ? { errorCode: error.code, note: error.note }
          : { errorCode: "SKILL_INPUT_INVALID", note: TOOL_RESULT_SKILL_INVALID.text },
    );
  }
  async #trialTool(
    invocation: RuntimeToolInvocation,
    gate: OwnerScopeGate,
  ): Promise<RuntimeToolExecutionResult> {
    const tools = this.#options.trialTools;
    return this.#ownerScoped(
      invocation,
      "trial",
      gate,
      tools ? async (call) => ({ value: await tools.run(call) }) : undefined,
      (error) =>
        error instanceof TrialCheckError || error instanceof SkillReadingToolError
          ? { errorCode: error.code, note: error.note }
          : { errorCode: "TRIAL_TOOL_FAILED", note: TOOL_RESULT_TRIAL_TOOL_FAILED.text },
    );
  }
  async #skillWrite(
    invocation: RuntimeToolInvocation,
    gate: OwnerScopeGate,
    trialGate: OwnerScopeGate,
  ): Promise<RuntimeToolExecutionResult> {
    const writer = this.#options.skillWriter;
    return this.#ownerScoped(
      invocation,
      "skill-write",
      undefined,
      writer
        ? async (call) => ({
            value: await writer.run(call, {
              externalOrigins: async (runIds, mainThreadId) => {
                const content = this.#options.externalContent;
                if (!content) reject();
                return content.originsOfRuns(runIds as (typeof call.runId)[], mainThreadId);
              },
              authorize: async (approval) => {
                const asked = approval.saves ? gate : trialGate;
                if (!asked) reject();
                const stopped = await asked(skillApproval(approval));
                if (stopped) throw new OwnerScopeStop(stopped);
              },
            }),
          })
        : undefined,
      (error) =>
        error instanceof SkillWriteError
          ? { errorCode: error.code, note: error.note }
          : { errorCode: "SKILL_WRITE_FAILED", note: TOOL_RESULT_SKILL_WRITE_INVALID.text },
    );
  }
  async #vault(
    invocation: RuntimeToolInvocation,
    gate: OwnerScopeGate,
  ): Promise<RuntimeToolExecutionResult> {
    const vault = this.#options.vault;
    return this.#ownerScoped(
      invocation,
      "vault",
      gate,
      vault ? async (call) => ({ value: await vault.run(call) }) : undefined,
      (error) => ({
        errorCode: error instanceof VaultToolInputError ? error.code : "VAULT_UNAVAILABLE",
        note: TOOL_RESULT_VAULT_UNAVAILABLE.text,
      }),
    );
  }
  async #conversation(
    invocation: RuntimeToolInvocation,
    gate: OwnerScopeGate,
  ): Promise<RuntimeToolExecutionResult> {
    const conversations = this.#options.conversations;
    return this.#ownerScoped(
      invocation,
      "conversation",
      gate,
      conversations
        ? async (call) => {
            const { output, contentClassification, conversationIds } =
              await conversations.run(call);
            const marker = this.#options.externalContent;
            if (marker)
              for (const conversationId of conversationIds)
                if ((await marker.readThread(conversationId)).length > 0) {
                  await marker.mark(call.runId, RECALLED_EXTERNAL_CONVERSATION_ORIGIN);
                  break;
                }
            return { value: output, contentClassification };
          }
        : undefined,
      (error) =>
        error instanceof ConversationToolInputError
          ? {
              errorCode: "CONVERSATION_INPUT_INVALID",
              note: TOOL_RESULT_CONVERSATION_INPUT_INVALID.text,
            }
          : {
              errorCode: "CONVERSATION_UNAVAILABLE",
              note: TOOL_RESULT_CONVERSATION_UNAVAILABLE.text,
            },
    );
  }
  async #memoryOpen(
    invocation: RuntimeToolInvocation,
    gate: OwnerScopeGate,
  ): Promise<RuntimeToolExecutionResult> {
    const memoryOpen = this.#options.memoryOpen;
    return this.#ownerScoped(
      invocation,
      "memory",
      gate,
      memoryOpen
        ? async (call) => {
            const { output, contentClassification, externalContent } = await memoryOpen.open(call);
            if (externalContent)
              await this.#options.externalContent?.mark(
                call.runId,
                RECALLED_EXTERNAL_RECORD_ORIGIN,
              );
            return { value: output, contentClassification };
          }
        : undefined,
      (error) =>
        error instanceof MemoryOpenInputError
          ? {
              errorCode: "MEMORY_OPEN_INPUT_INVALID",
              note: TOOL_RESULT_MEMORY_OPEN_INPUT_INVALID.text,
            }
          : {
              errorCode: "MEMORY_OPEN_UNAVAILABLE",
              note: TOOL_RESULT_MEMORY_OPEN_UNAVAILABLE.text,
            },
    );
  }
  async #reminder(
    invocation: RuntimeToolInvocation,
    gate: OwnerScopeGate,
  ): Promise<RuntimeToolExecutionResult> {
    const reminders = this.#options.reminders;
    return this.#ownerScoped(
      invocation,
      "reminder",
      gate,
      reminders
        ? async (call) => ({ value: await reminders.run(call, await this.#provenance(call)) })
        : undefined,
      (error) => {
        const errorCode = error instanceof ReminderInputError ? error.code : "REMINDER_UNAVAILABLE";
        return {
          errorCode,
          note:
            errorCode === "REMINDER_MEMORY_NOT_READY"
              ? TOOL_RESULT_REMINDER_MEMORY_NOT_READY.text
              : errorCode === "REMINDER_UNAVAILABLE"
                ? TOOL_RESULT_REMINDER_UNAVAILABLE.text
                : TOOL_RESULT_REMINDER_REJECTED.text,
        };
      },
    );
  }
  async #memoryWrite(
    invocation: RuntimeToolInvocation,
    gate: OwnerScopeGate,
  ): Promise<RuntimeToolExecutionResult> {
    const memoryWrite = this.#options.memoryWrite;
    return this.#ownerScoped(
      invocation,
      "memory-write",
      gate,
      memoryWrite
        ? async (call) => ({
            value: await memoryWrite.tools.run(call, await this.#provenance(call)),
          })
        : undefined,
      (error) => {
        const errorCode =
          error instanceof MemoryWriteError ? error.code : "MEMORY_WRITE_UNAVAILABLE";
        return {
          errorCode,
          note:
            errorCode === "MEMORY_WRITE_UNAVAILABLE"
              ? TOOL_RESULT_MEMORY_WRITE_UNAVAILABLE.text
              : errorCode === "MEMORY_WRITE_PAUSED"
                ? TOOL_RESULT_MEMORY_WRITE_PAUSED.text
                : TOOL_RESULT_MEMORY_WRITE_REJECTED.text,
        };
      },
    );
  }
  async #tellOwner(
    invocation: RuntimeToolInvocation,
    gate: OwnerScopeGate,
  ): Promise<RuntimeToolExecutionResult> {
    const tellOwner = this.#options.tellOwner;
    return this.#ownerScoped(
      invocation,
      "tell",
      gate,
      tellOwner ? async (call) => ({ value: await tellOwner.run(call) }) : undefined,
      (error) => ({
        errorCode: error instanceof TellOwnerInputError ? error.code : "TELL_OWNER_UNAVAILABLE",
        note:
          error instanceof TellOwnerInputError && error.code === "TELL_OWNER_OWED_NOT_OFFERED"
            ? TOOL_RESULT_OWED_NOT_OFFERED.text
            : TOOL_RESULT_TELL_OWNER_REJECTED.text,
      }),
    );
  }
  async #review(
    invocation: RuntimeToolInvocation,
    gate: OwnerScopeGate,
  ): Promise<RuntimeToolExecutionResult> {
    const reviews = this.#options.reviews;
    return this.#ownerScoped(
      invocation,
      "review",
      gate,
      reviews
        ? (call) =>
            call.capabilityRef === MISSED_RECORD_CAPABILITY_REF
              ? reviews.missed.run(call)
              : reviews.schedule.run(call)
        : undefined,
      (error) => ({
        errorCode:
          error instanceof ReviewInputError || error instanceof MissedRecordInputError
            ? error.code
            : "REVIEW_UNAVAILABLE",
        note: TOOL_RESULT_REVIEW_REJECTED.text,
      }),
    );
  }
  async #owed(
    invocation: RuntimeToolInvocation,
    gate: OwnerScopeGate,
  ): Promise<RuntimeToolExecutionResult> {
    const owed = this.#options.owed;
    return this.#ownerScoped(
      invocation,
      "owed",
      gate,
      owed ? (call) => owed.run(call) : undefined,
      (error) => ({
        errorCode: error instanceof OwedInputError ? error.code : "OWED_UNAVAILABLE",
        note: TOOL_RESULT_OWED_REJECTED.text,
      }),
    );
  }
  async #subthread(
    invocation: RuntimeToolInvocation,
    gate: OwnerScopeGate,
  ): Promise<RuntimeToolExecutionResult> {
    const subthreads = this.#options.subthreads;
    return this.#ownerScoped(
      invocation,
      "subthread",
      gate,
      subthreads ? (call) => subthreads.run(call) : undefined,
      (error) => ({
        errorCode: error instanceof SubthreadToolError ? error.code : "SUBTHREAD_UNAVAILABLE",
        note: TOOL_RESULT_SUBTHREAD_REJECTED.text,
      }),
    );
  }
  async #project(
    invocation: RuntimeToolInvocation,
    gate: OwnerScopeGate,
  ): Promise<RuntimeToolExecutionResult> {
    const projects = this.#options.projects;
    return this.#ownerScoped(
      invocation,
      "project",
      undefined,
      projects
        ? (call) =>
            projects.run(call, {
              authorize: async (approval) => {
                if (!gate) reject();
                const { clock, approvalWaitMs = APPROVAL_WAIT_DEFAULT_MS } = this.#options;
                const stopped = await gate(
                  approval &&
                    projectApproval(
                      approval,
                      new Date(Date.parse(clock.now()) + approvalWaitMs).toISOString(),
                    ),
                );
                if (stopped) throw new OwnerScopeStop(stopped);
              },
            })
        : undefined,
      projectToolRejection,
    );
  }
  async #online(
    invocation: RuntimeToolInvocation,
    gate: OwnerScopeGate,
    asking: { readonly files: OwnerScopeGate; readonly submission: OwnerScopeGate },
    signal: AbortSignal | undefined,
    tellFirst: TellFirst | undefined,
  ): Promise<RuntimeToolExecutionResult> {
    const online = this.#options.online;
    return this.#ownerScoped(
      invocation,
      "online",
      undefined,
      online
        ? (call) =>
            online.run(call, {
              sendOut: async (content, earlier) => {
                await this.#sendOut(
                  call,
                  { kind: "task_brief", to: ONLINE_TOOL, content },
                  { earlier },
                  signal,
                  tellFirst,
                );
              },
              authorize: async (consent) => {
                const chosen = consent
                  ? consent.submission
                    ? asking.submission
                    : asking.files
                  : gate;
                if (!chosen) reject();
                const stopped = await chosen(consent && onlineApproval(consent));
                if (stopped) throw new OwnerScopeStop(stopped);
              },
              readFile: async (file) => {
                if (!this.#options.workspaceFiles)
                  throw new BrowserFileError("COMPUTER_NOT_CONFIGURED");
                return this.#options.workspaceFiles.read(call, file);
              },
            })
        : undefined,
      (error) => ({
        errorCode: error instanceof BrowserFileError ? error.code : onlineErrorCode(error),
        note: TOOL_RESULT_ONLINE_REJECTED.text,
      }),
    );
  }
  async #threadTask(
    invocation: RuntimeToolInvocation,
    gate: OwnerScopeGate,
  ): Promise<RuntimeToolExecutionResult> {
    const threadTasks = this.#options.threadTasks;
    return this.#ownerScoped(
      invocation,
      "plan",
      gate,
      threadTasks ? (call) => threadTasks.run(call) : undefined,
      (error) => ({
        errorCode: error instanceof SubthreadToolError ? error.code : "THREAD_TASK_UNAVAILABLE",
        note: TOOL_RESULT_SUBTHREAD_REJECTED.text,
      }),
    );
  }
  async #mailRead(
    invocation: RuntimeToolInvocation,
    gate: OwnerScopeGate,
  ): Promise<RuntimeToolExecutionResult> {
    const mailRead = this.#options.mailRead;
    return this.#ownerScoped(
      invocation,
      "mail",
      gate,
      mailRead
        ? async (call) => ({ value: await mailRead.run(call), contentClassification: "private" })
        : undefined,
      (error) => ({
        errorCode: error instanceof MailReadInputError ? error.code : "MAIL_READ_UNAVAILABLE",
        note: TOOL_RESULT_MAIL_READ_REJECTED.text,
      }),
    );
  }
  async #mailSend(
    invocation: RuntimeToolInvocation,
    gate: OwnerScopeGate,
  ): Promise<RuntimeToolExecutionResult> {
    const mailSend = this.#options.mailSend;
    return this.#ownerScoped(
      invocation,
      "mail",
      undefined,
      mailSend
        ? async (call) => {
            const result = await mailSend.run(call, {
              authorize: async (access) => {
                if (!gate) reject();
                const stopped = await gate(mailSendApproval(access));
                if (stopped) throw new OwnerScopeStop(stopped);
              },
            });
            const offered =
              result["status"] === "needs_permission" &&
              (await this.#options.messageOptions?.offerLaunch(call, "connect_gmail"));
            return {
              value: offered ? { ...result, authorizeButtonShown: true } : result,
              contentClassification: "private",
            };
          }
        : undefined,
      (error) => ({
        errorCode: error instanceof MailSendInputError ? error.code : "MAIL_SEND_UNAVAILABLE",
        note: TOOL_RESULT_MAIL_SEND_REJECTED.text,
      }),
    );
  }
  async #phoneCall(
    invocation: RuntimeToolInvocation,
    gate: OwnerScopeGate,
  ): Promise<RuntimeToolExecutionResult> {
    const phoneCalls = this.#options.phoneCalls;
    const places = invocation.capabilityRef === PHONE_CALL_PLACE_CAPABILITY_REF;
    return this.#ownerScoped(
      invocation,
      "phone",
      places ? undefined : gate,
      phoneCalls
        ? async (call) => ({
            value: places
              ? await phoneCalls.place(call, {
                  authorize: async (access) => {
                    if (!gate) reject();
                    const stopped = await gate(phoneCallApproval(access));
                    if (stopped) throw new OwnerScopeStop(stopped);
                  },
                })
              : await phoneCalls.stop(call),
            contentClassification: "private",
          })
        : undefined,
      (error) => ({
        errorCode: error instanceof PhoneCallInputError ? error.code : "PHONE_CALL_UNAVAILABLE",
        note: TOOL_RESULT_PHONE_CALL_REJECTED.text,
      }),
    );
  }
  async #offerOptions(
    invocation: RuntimeToolInvocation,
    gate: OwnerScopeGate,
  ): Promise<RuntimeToolExecutionResult> {
    const messageOptions = this.#options.messageOptions;
    return this.#ownerScoped(
      invocation,
      "options",
      gate,
      messageOptions ? async (call) => ({ value: await messageOptions.offer(call) }) : undefined,
      (error) => ({
        errorCode:
          error instanceof OfferOptionsInputError ||
          error instanceof ProposalInputError ||
          error instanceof OwedInputError
            ? error.code
            : "OFFER_OPTIONS_UNAVAILABLE",
        note: TOOL_RESULT_OFFER_OPTIONS_REJECTED.text,
      }),
    );
  }
  async #recordProposalOutcome(
    invocation: RuntimeToolInvocation,
    gate: OwnerScopeGate,
  ): Promise<RuntimeToolExecutionResult> {
    const messageOptions = this.#options.messageOptions;
    return this.#ownerScoped(
      invocation,
      "options",
      gate,
      messageOptions
        ? async (call) => ({ value: await messageOptions.recordProposalOutcome(call) })
        : undefined,
      (error) => ({
        errorCode:
          error instanceof ProposalInputError ? error.code : "PROPOSAL_OUTCOME_UNAVAILABLE",
        note: TOOL_RESULT_RECORD_PROPOSAL_OUTCOME_REJECTED.text,
      }),
    );
  }
  async #ownerScoped(
    invocation: RuntimeToolInvocation,
    marker:
      | "recall"
      | "conversation"
      | "memory"
      | "reminder"
      | "rule"
      | "perception"
      | "tell"
      | "review"
      | "owed"
      | "mail"
      | "phone"
      | "options"
      | "subthread"
      | "project"
      | "online"
      | "plan"
      | "vault"
      | "app"
      | "browser"
      | "memory-write"
      | "settings"
      | "skill"
      | "skill-write"
      | "trial",
    gate: OwnerScopeGate,
    run:
      | ((call: RuntimeToolInvocation) => Promise<{
          readonly value: unknown;
          readonly contentClassification?: DataClassification;
          readonly images?: RuntimeToolSettledResult["modelImages"];
          readonly displayImages?: RuntimeToolSettledResult["modelImages"];
        }>)
      | undefined,
    failure: (error: unknown) => { readonly errorCode: string; readonly note: string },
  ): Promise<RuntimeToolExecutionResult> {
    await this.#options.assertRunActive(invocation.runId);
    if (!this.#exposed.has(invocation.runId) || !run) reject();
    const flightKey = `owner-scoped:${digest([invocation.runId, invocation.toolCallId])}`;
    const fingerprint = digest(executionIdentity(invocation));
    const active = this.#inFlight.get(flightKey);
    if (active) {
      if (active.fingerprint !== fingerprint)
        throw new ApplicationPortError(PORT_ERROR_CODES.CONFLICT, "Tool call identity changed");
      return active.result;
    }
    const result = this.#ownerScopedOnce(invocation, marker, gate, run, failure);
    this.#inFlight.set(flightKey, { fingerprint, result });
    void result.finally(() => this.#inFlight.delete(flightKey)).catch(() => undefined);
    return result;
  }
  async #ownerScopedOnce(
    invocation: RuntimeToolInvocation,
    marker:
      | "recall"
      | "conversation"
      | "memory"
      | "reminder"
      | "rule"
      | "perception"
      | "tell"
      | "review"
      | "owed"
      | "mail"
      | "phone"
      | "options"
      | "subthread"
      | "project"
      | "online"
      | "plan"
      | "vault"
      | "app"
      | "browser"
      | "memory-write"
      | "settings"
      | "skill"
      | "skill-write"
      | "trial",
    gate: OwnerScopeGate,
    run: (call: RuntimeToolInvocation) => Promise<{
      readonly value: unknown;
      readonly contentClassification?: DataClassification;
      readonly images?: RuntimeToolSettledResult["modelImages"];
      readonly displayImages?: RuntimeToolSettledResult["modelImages"];
    }>,
    failure: (error: unknown) => { readonly errorCode: string; readonly note: string },
  ): Promise<RuntimeToolExecutionResult> {
    const key = digest([invocation.runId, invocation.toolCallId]);
    await this.#claimCall(invocation, marker);
    const resultKey = runArtifactKey("runtime-tool-result", key);
    const previous = await this.#options.artifacts.lookup({
      runId: invocation.runId,
      purpose: "trace",
      operationKey: resultKey,
    });
    if (previous) {
      const replayed = (await this.#readJson(previous.payloadRef)) as RuntimeToolExecutionResult;
      await this.#settleCall(invocation, marker, replayed);
      return replayed;
    }
    const stopped = await gate?.();
    if (stopped) return this.#stopped(invocation, marker, stopped);
    let result: RuntimeToolExecutionResult;
    let recorded = invocation.dataClassification;
    try {
      const { value, contentClassification, images, displayImages } = await run(invocation);
      recorded = highestClassification(
        invocation.dataClassification,
        contentClassification ? [contentClassification] : [],
      );
      const saved = await this.#writeJson(
        invocation,
        runArtifactKey("runtime-tool-output", key),
        value,
        recorded,
      );
      const displayImageRef = await saveToolDisplayImage(
        this.#options,
        invocation,
        displayImages?.[0],
        recorded,
      );
      result = {
        dispatchState: "accepted",
        outcome: "succeeded",
        resultRef: saved.ref,
        errorCode: null,
        externalActionId: null,
        modelContent: JSON.stringify(value),
        ...(images && images.length > 0 ? { modelImages: images } : {}),
        ...(displayImageRef ? { displayImageRef } : {}),
        ...(recorded === invocation.dataClassification ? {} : { contentClassification: recorded }),
      };
    } catch (error) {
      if (error instanceof OwnerScopeStop) return this.#stopped(invocation, marker, error.result);
      await this.#options.assertRunActive(invocation.runId);
      const { errorCode, note } = failure(error);
      result = {
        dispatchState: "accepted",
        outcome: "failed",
        resultRef: null,
        errorCode,
        externalActionId: null,
        modelContent: JSON.stringify({ error: errorCode, note }),
      };
    }
    const committed = await this.#writeJson(invocation, resultKey, result, recorded);
    const settled = (await this.#readJson(committed.ref)) as RuntimeToolExecutionResult;
    await this.#settleCall(invocation, marker, settled);
    return settled;
  }
  async #claimCall(invocation: RuntimeToolInvocation, marker: string): Promise<void> {
    const operationKey = runArtifactKey(
      "runtime-tool-intent",
      digest([invocation.runId, invocation.toolCallId]),
    );
    const claimed = await this.#options.artifacts.lookup({
      runId: invocation.runId,
      purpose: "trace",
      operationKey,
    });
    const ref =
      claimed?.payloadRef ??
      (
        await this.#writeJson(invocation, operationKey, {
          fingerprint: digest(executionIdentity(invocation)),
          [marker]: true,
        })
      ).ref;
    const intent = (await this.#readJson(ref)) as Record<string, unknown>;
    if (intent[marker] !== true || !(await this.#isSameCall(invocation, intent["fingerprint"])))
      throw new ApplicationPortError(PORT_ERROR_CODES.CONFLICT, "Tool call identity changed");
  }
  async #isSameCall(invocation: RuntimeToolInvocation, fingerprint: unknown): Promise<boolean> {
    if (fingerprint === digest(executionIdentity(invocation))) return true;
    return (await this.#carriedAuthorities(invocation.runId)).some(
      (authority) => fingerprint === digest(executionIdentity(invocation, authority)),
    );
  }
  #carriedAuthorities(runId: RuntimeToolInvocation["runId"]) {
    return runCarriedAuthorities(runId, this.#options.authority().product, async (operationKey) => {
      const carried = await this.#options.artifacts.lookup({
        runId,
        purpose: "trace",
        operationKey,
      });
      return carried ? this.#readJson(carried.payloadRef) : undefined;
    });
  }
  async #stopped(
    invocation: RuntimeToolInvocation,
    marker: string,
    result: RuntimeToolExecutionResult,
  ): Promise<RuntimeToolExecutionResult> {
    if (result.outcome === "failed") await this.#settleCall(invocation, marker, result);
    return result;
  }
  async #settleCall(
    invocation: RuntimeToolInvocation,
    marker: string,
    result: RuntimeToolExecutionResult,
  ): Promise<void> {
    if (!this.#options.ledger) return;
    const row = this.#registry.forCapability(invocation.capabilityRef);
    const outcome = ledgerOutcome(marker, row, result);
    if (outcome) await this.#settle(invocation, outcome);
  }
  async #settle(
    invocation: RuntimeToolInvocation,
    outcome: LedgerOutcome,
    step?: string,
  ): Promise<void> {
    await this.#options.ledger?.settle({
      ownerId: this.#options.ownerId,
      agentId: this.#options.agentId,
      runId: invocation.runId,
      toolCallId: invocation.toolCallId,
      ...(step === undefined ? {} : { step }),
      state: outcome.state,
      errorCode: outcome.errorCode,
      at: this.#options.clock.now(),
    });
  }
  #codingTool(call: RuntimeToolInvocation) {
    if (
      this.#options.publicSearch &&
      call.capabilityRef === `${this.#options.publicSearch.capabilityRef}.web_search`
    )
      return "web_search" as const;
    if (
      this.#options.publicFetch &&
      call.capabilityRef === `${this.#options.publicFetch.capabilityRef}.web_fetch`
    )
      return "web_fetch" as const;
    const coding = this.#options.coding;
    return coding?.enabledTools.find(
      (tool) => call.capabilityRef === `${coding.capabilityRef}.${tool}`,
    );
  }

  async preflight(value: RuntimeToolInvocation) {
    const invocation = takeActionReason(this.#registry, await this.#taskStart(value));
    if (
      this.#options.talkOnlyRun?.(invocation.runId) &&
      this.#builtinRow(invocation)?.executor !== RUNTIME_CONTEXT_EXECUTOR
    )
      return {
        allowed: false,
        permissionDecisionRef: `talk-only:${digest([invocation.runId, invocation.toolCallId])}`,
        reasonCode: "TALK_ONLY_RUN",
      };
    if (this.#isTaskManagement(invocation)) {
      await this.#options.assertRunActive(invocation.runId);
      return {
        allowed:
          this.#exposed.has(invocation.runId) &&
          (this.#background?.manages(invocation) ? true : this.#options.managedTasks !== undefined),
        permissionDecisionRef: `task-management:${digest([invocation.runId, invocation.toolCallId])}`,
        reasonCode: "TASK_RESOURCE_AUTHORITY_REQUIRED",
      };
    }
    const row = this.#builtinRow(invocation);
    if (row) {
      await this.#options.assertRunActive(invocation.runId);
      if (
        row.capabilityRef === OWNER_TELL_CAPABILITY_REF &&
        this.#options.quietRun?.(invocation.runId)
      )
        return {
          allowed: false,
          permissionDecisionRef: `owner-tell:${digest([invocation.runId, invocation.toolCallId])}`,
          reasonCode: "OWNER_TELL_QUIET_RUN",
        };
      const legacy = BUILTIN_PREFLIGHT[row.targetType] ?? {
        prefix: "owner-scope",
        reasonCode: "OWNER_SCOPE",
      };
      return {
        allowed:
          this.#exposed.has(invocation.runId) &&
          (row.executor === RUNTIME_CONTEXT_EXECUTOR || this.#builtinExecutor(row) !== undefined) &&
          (row.authorization !== "owner_scope" || this.#options.ownerScope !== undefined),
        permissionDecisionRef: `${legacy.prefix}:${digest([invocation.runId, invocation.toolCallId])}`,
        reasonCode: legacy.reasonCode,
      };
    }
    if (invocation.capabilityHandleRef === null) {
      await this.#options.assertRunActive(invocation.runId);
      const valid =
        this.#exposed.has(invocation.runId) &&
        ((invocation.capabilityRef === "host.file.read" &&
          this.#options.fileReadEnabled !== false) ||
          this.#codingTool(invocation) !== undefined);
      return {
        allowed: valid && this.#options.fileRead !== undefined,
        permissionDecisionRef: `tool-workflow:${digest([invocation.runId, invocation.toolCallId])}`,
        reasonCode: !valid
          ? "FILE_READ_REQUEST_INVALID"
          : this.#options.fileRead
            ? "FILE_READ_WORKFLOW_REQUIRED"
            : "FILE_READ_AUTHORIZATION_UNAVAILABLE",
      };
    }
    try {
      const handle = await this.#validate(invocation);
      return {
        allowed: true,
        permissionDecisionRef: handle.authorizationRef,
        reasonCode: "GOVERNED_HANDLE_VALID",
      };
    } catch (error) {
      if (
        !(error instanceof ApplicationPortError) ||
        error.code !== PORT_ERROR_CODES.HANDLE_REVOKED
      )
        throw error;
      return {
        allowed: false,
        permissionDecisionRef: `tool-denied:${digest([invocation.runId, invocation.toolCallId])}`,
        reasonCode: "GOVERNED_HANDLE_INVALID",
      };
    }
  }

  async recoverResult(
    value: RuntimeToolInvocation,
    recovery: NonNullable<RuntimeRequest["knownToolResult"]>,
  ): Promise<RuntimeToolSettledResult> {
    const invocation = await this.#commandDeadline(value, false);
    const recoveryLease = invocation.context?.executionLease;
    const recoveryDeadline = invocation.executionDeadlineAt;
    if (
      !recoveryLease ||
      !recoveryDeadline ||
      !Number.isFinite(Date.parse(recoveryDeadline)) ||
      this.#options.clock.now() >= recoveryDeadline
    )
      reject();
    if (
      !invocation.context ||
      invocation.toolCallId !== recovery.toolCallId ||
      invocation.capabilityRef !== recovery.capabilityRef ||
      invocation.context.continuationRef !== recovery.continuationRef ||
      !recovery.invocationId.startsWith("runtime-tool:") ||
      !this.#options.completeSandboxToolResult
    )
      reject();
    const hostKey = digest([invocation.runId, invocation.toolCallId]);
    const hostArtifact = await this.#options.artifacts.lookup({
      runId: invocation.runId,
      purpose: "trace",
      operationKey: runArtifactKey("runtime-file-read", `${hostKey}:host-result`),
    });
    if (hostArtifact) {
      const hostTool = this.#codingTool(invocation);
      let savedHost: RuntimeToolSettledResult | undefined;
      try {
        savedHost = (await this.#readJson(hostArtifact.payloadRef)) as
          | RuntimeToolSettledResult
          | undefined;
      } catch {
        savedHost = undefined;
      }
      if (
        savedHost &&
        savedHost.outcome !== "result_unknown" &&
        hostTool !== undefined &&
        ["read", "ls", "find", "grep", "web_search", "web_fetch"].includes(hostTool)
      ) {
        await this.#options.assertRunActive(invocation.runId);
        return savedHost;
      }
    }
    const artifact = await this.#options.artifacts.lookup({
      runId: invocation.runId,
      purpose: "trace",
      operationKey: runArtifactKey(
        "runtime-tool-intent",
        `${recovery.invocationId.slice("runtime-tool:".length)}`,
      ),
    });
    if (!artifact) reject();
    const saved = (await this.#readJson(artifact.payloadRef)) as {
      fingerprint?: string;
      request?: unknown;
      recovery?: { version?: string; continuationRef?: string; toolCallId?: string };
    };
    const original = executionV2MessageSchema.parse(saved.request);
    if (
      original.kind !== "request" ||
      original.type !== "work.execute" ||
      original.messageId !== recovery.invocationId ||
      original.scope.runId !== invocation.runId ||
      original.scope.ownerId !== this.#options.ownerId ||
      original.scope.agentId !== this.#options.agentId ||
      saved.recovery?.version !== "tool-batch-recovery.v1" ||
      saved.recovery.continuationRef !== recovery.continuationRef ||
      saved.recovery.toolCallId !== invocation.toolCallId
    )
      reject();
    const receive = async (child: RuntimeToolInvocation): Promise<RuntimeToolSettledResult> => {
      const key = digest([child.runId, child.toolCallId]);
      if (
        `runtime-tool:${key}` !== recovery.invocationId ||
        saved.fingerprint !== digest(executionIdentity(child, original.scope)) ||
        original.payload.capabilityHandleRef !== child.capabilityHandleRef ||
        original.payload.capabilityId !== child.capabilityRef ||
        original.payload.inputRef !== child.arguments["inputRef"]
      )
        reject();
      const admission = await this.#options.sandbox?.preparations?.readAdmissionByInvocation?.({
        runId: child.runId,
        invocationId: recovery.invocationId,
      });
      if (!admission) reject();
      const plan = admission.phase === "bound" ? admission.record.plan : admission.plan;
      if (plan.identity.jobId !== recovery.jobId) reject();
      const assertDisclosure = async () => {
        await this.#options.assertRunActive(child.runId);
        if (
          !child.context ||
          !child.executionDeadlineAt ||
          !Number.isFinite(Date.parse(child.executionDeadlineAt)) ||
          this.#options.clock.now() >= child.executionDeadlineAt ||
          plan.handleRef !== child.capabilityHandleRef ||
          plan.inputRef !== child.arguments["inputRef"]
        )
          reject();
      };
      await assertDisclosure();
      const completion = await this.#options.completeSandboxToolResult?.(
        { runId: child.runId, invocationId: recovery.invocationId },
        {
          assertDisclosure,
          resultRecovery: {
            executionLease: recoveryLease,
            deadlineAt: recoveryDeadline,
          },
          saveReceipt: async (value) => {
            await this.#saveRecoveryJson(
              child,
              runArtifactKey("runtime-sandbox-delivery", key),
              value,
            );
          },
        },
      );
      if (!completion) reject();
      const outcome = await this.#completionOutcome(
        child,
        key,
        { ref: plan.handleRef, operation: plan.operation },
        completion,
        plan.resourceCeiling,
        true,
        {
          assertDisclosure,
          readOutput: async (ref) => {
            await assertDisclosure();
            const result = admission.phase === "bound" ? admission.record.facts.result : null;
            if (
              !result ||
              (result.kind !== "result" && result.kind !== "error") ||
              result.output.ref !== ref
            )
              reject();
            const payload = await this.#options.payloads.get(ref);
            if (
              !payload ||
              classificationRank(payload.dataClassification) >
                classificationRank(child.dataClassification)
            )
              reject();
            const bytes = await this.#options.protector.unprotect({
              ownerId: this.#options.ownerId,
              agentId: this.#options.agentId,
              payload,
            });
            if (
              bytes.byteLength !== result.output.byteLength ||
              bytes.byteLength > plan.resourceCeiling.maxOutputBytes ||
              createHash("sha256").update(bytes).digest("hex") !== result.output.digest
            )
              reject();
            await assertDisclosure();
            return { ref, text: new TextDecoder("utf-8", { fatal: true }).decode(bytes) };
          },
        },
      );
      await this.#saveRecoveryJson(
        child,
        runArtifactKey("runtime-tool-recovered-result", key),
        outcome,
      );
      return outcome;
    };
    if (invocation.capabilityHandleRef !== null) {
      if (!this.#exposed.get(invocation.runId)?.has(invocation.capabilityHandleRef)) reject();
      return receive(invocation);
    }
    const services = this.#options.fileRead;
    if (!services || !this.#exposed.has(invocation.runId)) reject();
    const key = digest([invocation.runId, invocation.toolCallId]);
    const ctx = this.#workflowContext(invocation, key);
    const recovering: FileReadExecutionContext = {
      ...ctx,
      canResumeAuthority: async (previous) =>
        digest(previous) ===
        digest({
          deploymentId: original.scope.deploymentId,
          authorityEpoch: original.scope.authorityEpoch,
          fencingToken: original.scope.fencingToken,
        }),
      save: async (suffix) => {
        const previous = await this.#options.artifacts.lookup({
          runId: invocation.runId,
          purpose: "trace",
          operationKey: runArtifactKey("runtime-file-read", `${key}:${suffix}`),
        });
        if (!previous) reject();
        return { ref: previous.payloadRef, value: await this.#readJson(previous.payloadRef) };
      },
      phase: async (handle, phase, inputRef) =>
        receive({
          ...invocation,
          toolCallId: `file-phase:${digest([key, phase])}`,
          capabilityRef: handle.capabilityRef,
          capabilityHandleRef: handle.ref,
          arguments: { inputRef },
        }),
    };
    const readOnlyServices = {
      ...services,
      issue: async (): Promise<never> => {
        throw new Error("RESULT_RECOVERY_CANNOT_ISSUE_HANDLE");
      },
    };
    const coding = this.#codingTool(invocation);
    const known = await this.#options.sandbox?.preparations?.readAdmissionByInvocation?.({
      runId: invocation.runId,
      invocationId: recovery.invocationId,
    });
    if (
      coding &&
      known?.phase === "reserved" &&
      !known.workspaceBlocked &&
      isSandboxReservationNeverStarted(known.plan, known.releaseReceipt?.verification)
    ) {
      const saved = (await recovering.save("handle", undefined)).value as
        | { handle?: GovernedCapabilityExecutionHandle; inputRef?: unknown }
        | undefined;
      if (
        !saved?.handle ||
        typeof saved.inputRef !== "string" ||
        saved.handle.ref !== known.plan.handleRef ||
        saved.inputRef !== known.plan.inputRef
      )
        reject();
      return receive({
        ...invocation,
        toolCallId: `file-phase:${digest([key, coding])}`,
        capabilityRef: saved.handle.capabilityRef,
        capabilityHandleRef: saved.handle.ref,
        arguments: { inputRef: saved.inputRef },
      });
    }
    const result = coding
      ? await executeProductionCodingRequest(invocation, coding, readOnlyServices, recovering)
      : await new ProductionFileReadWorkflow(readOnlyServices).execute(invocation, recovering);
    if (result.outcome === "awaiting_approval" || result.dispatchState === "not_sent") reject();
    return result;
  }

  async #saveRecoveryJson(
    invocation: RuntimeToolInvocation,
    operationKey: RunArtifactKey,
    value: unknown,
  ) {
    const existing = await this.#options.artifacts.lookup({
      runId: invocation.runId,
      purpose: "trace",
      operationKey,
    });
    if (existing) {
      if (digest(await this.#readJson(existing.payloadRef)) !== digest(value))
        throw new Error("RUNTIME_KNOWN_RESULT_RECEIPT_CHANGED");
      return;
    }
    await this.#writeJson(invocation, operationKey, value);
  }

  async execute(
    value: RuntimeToolInvocation,
    options: Parameters<RuntimeToolPort["execute"]>[1] = {},
  ): Promise<RuntimeToolExecutionResult> {
    const result = await this.#executeInvocation(value, options);
    if (this.#codingTool(value) !== undefined || result.modelContent === "") return result;
    const modelContent = localizeUtcInstants(result.modelContent, this.#options.timeZone.current());
    return modelContent === result.modelContent
      ? result
      : ({ ...result, modelContent } as RuntimeToolExecutionResult);
  }

  async #executeInvocation(
    value: RuntimeToolInvocation,
    options: NonNullable<Parameters<RuntimeToolPort["execute"]>[1]>,
  ): Promise<RuntimeToolExecutionResult> {
    const signal = options.signal;
    const tellFirst =
      options.tellFirst && !this.#options.quietRun?.(value.runId) ? new TellFirst() : undefined;
    signal?.throwIfAborted();
    const held = await this.#heldInTrial(value);
    if (held) return held;
    const invocation = takeActionReason(this.#registry, await this.#taskStart(value));
    signal?.throwIfAborted();
    try {
      await this.#markExternalContent(invocation);
    } catch (error) {
      if (!(error instanceof ExternalContentMarkNotWrittenError)) throw error;
      const dispatched = await this.#options.artifacts.lookup({
        runId: invocation.runId,
        purpose: "trace",
        operationKey: runArtifactKey(
          "runtime-tool-intent",
          digest([invocation.runId, invocation.toolCallId]),
        ),
      });
      if (dispatched) throw error;
      await this.#options.assertRunActive(invocation.runId);
      signal?.throwIfAborted();
      await this.#writeJson(
        invocation,
        runArtifactKey(
          "runtime-tool-diagnostic",
          `${digest([invocation.runId, invocation.toolCallId, "external-content-mark"])}`,
        ),
        {
          stage: "not_dispatched",
          reasonCode: "external_content_mark_failed",
          cause: error instanceof Error ? error.name : "unknown",
        },
      ).catch(() => undefined);
      return {
        dispatchState: "not_sent",
        outcome: "failed",
        resultRef: null,
        errorCode: "external_content_mark_failed",
        externalActionId: null,
        modelContent: JSON.stringify({ error: "external_content_mark_failed" }),
      };
    }
    signal?.throwIfAborted();
    if (this.#isTaskManagement(invocation)) {
      await this.#options.assertRunActive(invocation.runId);
      const taskRow = this.#registry.forCapability(invocation.capabilityRef);
      if (taskRow?.authorization === "owner_scope") {
        if (!this.#exposed.has(invocation.runId)) reject();
        const stopped = await this.#ownerScopeGate(invocation, taskRow, signal, tellFirst)?.();
        if (stopped) return stopped;
      }
      if (this.#background?.manages(invocation)) {
        if (!this.#exposed.has(invocation.runId)) reject();
        const key = digest([invocation.runId, invocation.toolCallId]);
        return this.#background.manage(invocation, (value) =>
          this.#writeJson(invocation, runArtifactKey("runtime-background-management", key), value),
        );
      }
      if (!this.#exposed.has(invocation.runId) || !this.#options.managedTasks) reject();
      await this.#claimCall(invocation, "management");
      return this.#options.managedTasks.execute(invocation);
    }
    const row = this.#builtinRow(invocation);
    if (row) {
      const run = this.#builtinExecutor(row);
      if (!run) reject();
      return run(
        invocation,
        this.#ownerScopeGate(invocation, row, signal, tellFirst),
        (tierRow) => this.#ownerScopeGate(invocation, tierRow, signal, tellFirst),
        signal,
        tellFirst,
        options.webHistory,
      );
    }
    if (this.#background && this.#codingTool(invocation) === "bash") {
      const key = digest([invocation.runId, invocation.toolCallId]);
      const command = await this.#commandDeadline(invocation, true);
      return this.#background.run(
        command,
        signal,
        (combined) => this.#executeCanonical(command, combined, tellFirst),
        async (value) => {
          await this.#writeJson(
            command,
            runArtifactKey("runtime-background-invocation", value.taskRef),
            { invocation: command, command: value } satisfies SavedBackgroundCommand,
          );
          return this.#writeJson(command, runArtifactKey("runtime-background-command", key), value);
        },
        (text) =>
          this.#writeText(command, runArtifactKey("runtime-background-command-label", key), text),
        async () => (await this.#queuedPhase(command, key, "bash"))?.status === "queued",
      );
    }
    if (this.#codingTool(invocation) === "web_fetch") {
      const stopped = await this.#webAddressStop(invocation, options.webHistory, signal, tellFirst);
      if (stopped) return stopped;
    }
    return this.#executeCanonical(invocation, signal, tellFirst);
  }

  async #webAddressStop(
    invocation: RuntimeToolInvocation,
    webHistory: RuntimeWebHistory | undefined,
    signal: AbortSignal | undefined,
    tellFirst: TellFirst | undefined,
  ): Promise<RuntimeToolExecutionResult | undefined> {
    await this.#options.assertRunActive(invocation.runId);
    if (!this.#exposed.has(invocation.runId)) reject();
    const url = invocation.arguments["url"];
    if (typeof url !== "string" || !URL.canParse(url)) return undefined;
    try {
      await this.#sendOut(
        invocation,
        { kind: "web_address", to: new URL(url).hostname, content: url },
        { webHistory },
        signal,
        tellFirst,
      );
      return undefined;
    } catch (error) {
      if (error instanceof OwnerScopeStop) return error.result;
      throw error;
    }
  }

  async #sendOut(
    invocation: RuntimeToolInvocation,
    outgoing: OutgoingContent,
    before: {
      readonly webHistory?: RuntimeWebHistory | undefined;
      readonly earlier?: readonly string[];
    },
    signal: AbortSignal | undefined,
    tellFirst: TellFirst | undefined,
  ): Promise<{ readonly approved: boolean }> {
    const gate = this.#options.outboundContent;
    const key = runArtifactKey(
      "outbound-content-check",
      digest([invocation.runId, outgoing.kind, outgoing.to, outgoing.content]),
    );
    const checked =
      (await this.#outboundCheck(invocation, key)) ??
      (await this.#recordOutboundCheck(
        invocation,
        key,
        await gate.judge({
          runId: invocation.runId,
          outgoing,
          ...(before.webHistory ? { webHistory: before.webHistory } : {}),
          ...(before.earlier ? { earlier: before.earlier } : {}),
          ...(signal ? { signal } : {}),
        }),
      ));
    if (checked.verdict === "clear") return { approved: false };
    if (checked.verdict === "secret" || checked.toolCallId === invocation.toolCallId)
      throw new OwnerScopeStop(outboundRefusal(checked.verdict, outgoing.kind));
    const row = this.#registry.forCapability(WEB_SEND_CAPABILITY_REF);
    const ask = row
      ? this.#ownerScopeGate(
          { ...invocation, capabilityRef: WEB_SEND_CAPABILITY_REF },
          row,
          signal,
          tellFirst,
        )
      : undefined;
    if (!ask) reject();
    const stopped = await ask({
      alwaysAsk: true,
      step: `outbound:${outgoing.kind}`,
      targets: [{ type: "web-site", ref: outgoing.to }],
      display: () => gate.display(outgoing),
    });
    if (stopped) throw new OwnerScopeStop(stopped);
    return { approved: true };
  }

  async #outboundCheck(
    invocation: RuntimeToolInvocation,
    operationKey: RunArtifactKey,
  ): Promise<OutboundCheckRecord | undefined> {
    const saved = await this.#options.artifacts.lookup({
      runId: invocation.runId,
      purpose: "trace",
      operationKey,
    });
    return saved
      ? ((await this.#readJson(saved.payloadRef)) as unknown as OutboundCheckRecord)
      : undefined;
  }

  async #recordOutboundCheck(
    invocation: RuntimeToolInvocation,
    key: RunArtifactKey,
    verdict: OutboundVerdict,
  ): Promise<OutboundCheckRecord> {
    const record: OutboundCheckRecord = { toolCallId: invocation.toolCallId, verdict };
    try {
      await this.#writeJson(invocation, key, record);
    } catch (error) {
      const earlier = await this.#outboundCheck(invocation, key);
      if (!earlier) throw error;
      return earlier.verdict === verdict ? record : earlier;
    }
    return (await this.#outboundCheck(invocation, key)) ?? record;
  }

  async #heldInTrial(
    invocation: RuntimeToolInvocation,
  ): Promise<RuntimeToolExecutionResult | undefined> {
    const trials = this.#options.trials;
    const trial = await trials?.of(invocation.runId);
    if (!trials || !trial) return undefined;
    const named = this.#codingTool(invocation);
    const row = named
      ? this.#registry.forTool(named)
      : this.#registry.forCapability(invocation.capabilityRef);
    const governed =
      row !== undefined &&
      invocation.capabilityHandleRef === null &&
      invocation.capabilityRef !== "execution.task.start";
    if (governed) return undefined;
    await this.#options.assertRunActive(invocation.runId);
    return trials.recordAction(trial, invocation, row);
  }

  async #commandDeadline(
    invocation: RuntimeToolInvocation,
    create: boolean,
  ): Promise<RuntimeToolInvocation> {
    if (!this.#background || this.#codingTool(invocation) !== "bash") return invocation;
    const operationKey = runArtifactKey(
      "runtime-command-deadline",
      digest([invocation.runId, invocation.toolCallId]),
    );
    const existing = await this.#options.artifacts.lookup({
      runId: invocation.runId,
      purpose: "trace",
      operationKey,
    });
    if (!existing && !create) return invocation;
    const ref = existing
      ? existing.payloadRef
      : (
          await this.#writeJson(invocation, operationKey, {
            deadlineAt: new Date(
              Date.parse(this.#options.clock.now()) + this.#background.maximumMs,
            ).toISOString(),
          })
        ).ref;
    const saved = (await this.#readJson(ref)) as { deadlineAt?: unknown };
    if (typeof saved.deadlineAt !== "string" || !Number.isFinite(Date.parse(saved.deadlineAt)))
      reject();
    return { ...invocation, executionDeadlineAt: saved.deadlineAt };
  }
  #executeCanonical(
    invocation: RuntimeToolInvocation,
    signal?: AbortSignal,
    tellFirst?: TellFirst,
  ): Promise<RuntimeToolExecutionResult> {
    const key = digest([invocation.runId, invocation.toolCallId]);
    const fingerprint = digest(executionIdentity(invocation));
    const attemptFingerprint = digest(invocation);
    const active = this.#inFlight.get(key);
    if (active) {
      if (active.fingerprint !== attemptFingerprint)
        return Promise.reject(
          new ApplicationPortError(PORT_ERROR_CODES.CONFLICT, "Tool call identity changed"),
        );
      return active.result;
    }
    const result =
      invocation.capabilityHandleRef === null && this.#options.fileRead
        ? this.#executeRequest(invocation, key, signal, tellFirst)
        : this.#execute(invocation, key, fingerprint, false, undefined, signal);
    this.#inFlight.set(key, { fingerprint: attemptFingerprint, result });
    void result.finally(() => this.#inFlight.delete(key)).catch(() => undefined);
    return result;
  }

  #queuedPhase(invocation: RuntimeToolInvocation, key: string, phase: string) {
    const childId = `file-phase:${digest([key, phase])}`;
    return this.#options.sandbox?.preparations?.readQueuedByInvocation?.({
      runId: invocation.runId,
      invocationId: `runtime-tool:${digest([invocation.runId, childId])}`,
    });
  }

  async #executeRequest(
    invocation: RuntimeToolInvocation,
    key: string,
    signal?: AbortSignal,
    tellFirst?: TellFirst,
  ) {
    if (!this.#exposed.has(invocation.runId) || !this.#options.fileRead) reject();
    const coding = this.#codingTool(invocation);
    if (coding)
      return executeProductionCodingRequest(
        invocation,
        coding,
        this.#options.fileRead,
        this.#workflowContext(invocation, key, signal, tellFirst),
      );
    return new ProductionFileReadWorkflow(this.#options.fileRead).execute(
      invocation,
      this.#workflowContext(invocation, key, signal, tellFirst),
    );
  }

  #workflowContext(
    invocation: RuntimeToolInvocation,
    key: string,
    signal?: AbortSignal,
    tellFirst?: TellFirst,
  ): FileReadExecutionContext {
    if (!this.#exposed.has(invocation.runId) || !this.#options.fileRead) reject();
    return this.#toolContext(invocation, key, signal, tellFirst);
  }

  #toolContext(
    invocation: RuntimeToolInvocation,
    key: string,
    signal?: AbortSignal,
    tellFirst?: TellFirst,
  ): FileReadExecutionContext {
    const assertAuthority = this.#options.assertAuthority;
    const operationKey = (suffix: string) =>
      runArtifactKey("runtime-file-read", `${key}:${suffix}`);
    return {
      ...(signal ? { signal } : {}),
      ...(tellFirst ? { tellFirst: tellFirst.required } : {}),
      ownerId: this.#options.ownerId,
      agentId: this.#options.agentId,
      now: () => this.#options.clock.now(),
      authorityFence: () => this.#options.authority().product.fencingToken,
      canResumeAuthority: async (previous) => {
        if (
          (await this.#carriedAuthorities(invocation.runId)).some(
            (authority) => digest(authority) === digest(previous),
          )
        )
          return true;
        const codingTool = this.#codingTool(invocation);
        const phases = codingTool ? [codingTool] : ["inspect", "read"];
        for (const phase of phases) {
          const queued = await this.#queuedPhase(invocation, key, phase);
          if (
            queued?.status === "queued" &&
            queued.bindingRevision > 0 &&
            queued.recovery?.toolCallId === invocation.toolCallId &&
            digest(queued.recovery.authority) === digest(previous) &&
            digest(queued.invocation.authority) === digest(this.#options.authority()) &&
            digest(queued.plan.executionLease) === digest(invocation.context?.executionLease)
          )
            return true;
        }
        return false;
      },
      restoreInspection: async (previous) => {
        const read = async (operationKey: RunArtifactKey) => {
          const artifact = await this.#options.artifacts.lookup({
            runId: invocation.runId,
            purpose: "trace",
            operationKey,
          });
          return artifact ? this.#readJson(artifact.payloadRef) : undefined;
        };
        const saved = (await read(operationKey("inspect:handle"))) as
          | { handle: GovernedCapabilityExecutionHandle; inputRef: string }
          | undefined;
        if (!saved) return undefined;
        const child = {
          ...invocation,
          toolCallId: `file-phase:${digest([key, "inspect"])}`,
          capabilityHandleRef: saved.handle.ref,
          capabilityRef: saved.handle.capabilityRef,
          arguments: { inputRef: saved.inputRef },
        };
        const childKey = digest([child.runId, child.toolCallId]);
        const intent = (await read(runArtifactKey("runtime-tool-intent", childKey))) as
          | { fingerprint?: string }
          | undefined;
        if (intent?.fingerprint !== digest(executionIdentity(child, previous))) return undefined;
        const result = ((await read(runArtifactKey("runtime-tool-recovered-result", childKey))) ??
          (await read(runArtifactKey("runtime-tool-result", childKey)))) as
          | RuntimeToolExecutionResult
          | undefined;
        return result?.outcome === "succeeded" ? result : undefined;
      },
      workerInstanceId: () => this.#options.peer().workerInstanceId,
      movedToBackground: () => this.#background?.movedToBackground(invocation) ?? false,
      answerNow: () => this.#background?.answerNow(invocation) ?? true,
      assertActive: async () => {
        signal?.throwIfAborted();
        await this.#options.assertRunActive(invocation.runId);
        signal?.throwIfAborted();
      },
      ...(assertAuthority ? { assertAuthority } : {}),
      load: async (suffix) => {
        const record = await this.#options.artifacts.lookup({
          runId: invocation.runId,
          purpose: "trace",
          operationKey: operationKey(suffix),
        });
        return record ? this.#readJson(record.payloadRef) : undefined;
      },
      save: async (suffix, value) => {
        const existing = await this.#options.artifacts.lookup({
          runId: invocation.runId,
          purpose: "trace",
          operationKey: operationKey(suffix),
        });
        if (existing)
          return { ref: existing.payloadRef, value: await this.#readJson(existing.payloadRef) };
        const saved = await this.#writeJson(invocation, operationKey(suffix), value);
        return { ref: saved.ref, value: await this.#readJson(saved.ref) };
      },
      saveCopy: async (suffix, bytes, contentType) => {
        const existing = await this.#options.artifacts.lookup({
          runId: invocation.runId,
          purpose: "trace",
          operationKey: operationKey(suffix),
        });
        if (existing) return { ref: existing.payloadRef };
        const payload = await this.#options.protector.protect({
          ownerId: this.#options.ownerId,
          agentId: this.#options.agentId,
          ref: this.#options.ids.next("thread-artifact-copy"),
          dataClassification: invocation.dataClassification,
          contentType,
          plaintext: bytes,
          createdAt: this.#options.clock.now(),
        });
        return this.#options.artifacts.commit({
          runId: invocation.runId,
          purpose: "trace",
          operationKey: operationKey(suffix),
          payload,
        });
      },
      fileConflict: async (toolCallId) => {
        if (!toolCallId) return undefined;
        const previousKey = digest([invocation.runId, toolCallId]);
        const read = async (operationKey: RunArtifactKey) => {
          const record = await this.#options.artifacts.lookup({
            runId: invocation.runId,
            purpose: "trace",
            operationKey,
          });
          return record ? this.#readJson(record.payloadRef) : undefined;
        };
        const context = (await read(
          runArtifactKey("runtime-file-read", `${previousKey}:context`),
        )) as
          | {
              call?: RuntimeToolInvocation;
              binding?: CodingBinding;
              tool?: string;
            }
          | undefined;
        if (
          !context?.call ||
          !context.binding ||
          !context.tool ||
          context.call.runId !== invocation.runId ||
          context.call.toolCallId !== toolCallId ||
          !["write", "edit"].includes(context.tool) ||
          context.call.capabilityHandleRef !== null ||
          context.call.capabilityRef !== `${context.binding.capabilityRef}.${context.tool}`
        )
          return undefined;
        const childKey = digest([
          invocation.runId,
          `file-phase:${digest([previousKey, context.tool])}`,
        ]);
        const result = (await read(runArtifactKey("runtime-tool-result", childKey))) as
          | Partial<RuntimeToolSettledResult>
          | undefined;
        const diagnostic = (await read(runArtifactKey("runtime-tool-diagnostic", childKey))) as
          | { stage?: string; reasonCode?: string }
          | undefined;
        if (
          result?.outcome !== "failed" ||
          result.errorCode !== "FILE_VERSION_CONFLICT" ||
          !["not_dispatched", "verified_no_file_effect"].includes(diagnostic?.stage ?? "") ||
          diagnostic?.reasonCode !== "FILE_VERSION_CONFLICT"
        )
          return undefined;
        const lineage = (await read(
          runArtifactKey("runtime-file-read", `${previousKey}:conflict-lineage`),
        )) as { depth?: number } | undefined;
        if (context.call.fileConflictOf !== undefined && lineage?.depth === undefined)
          return undefined;
        return {
          call: context.call,
          binding: context.binding,
          depth: lineage?.depth ?? 0,
          dispatchState: diagnostic.stage === "verified_no_file_effect" ? "accepted" : "not_sent",
        };
      },
      phase: async (handle, phase, inputRef) => {
        signal?.throwIfAborted();
        const live = await this.#handle(invocation.runId, handle.ref);
        signal?.throwIfAborted();
        if (
          live.operation !== phase ||
          live.capabilityVersion !== handle.capabilityVersion ||
          live.maxUses !== 1 ||
          live.inputRefs.length !== 1 ||
          live.inputRefs[0] !== inputRef
        )
          reject();
        if (
          handle.operation !== phase ||
          handle.inputRefs.length !== 1 ||
          handle.inputRefs[0] !== inputRef ||
          handle.maxUses !== 1 ||
          handle.runId !== invocation.runId
        )
          reject();
        const child: RuntimeToolInvocation = {
          ...invocation,
          toolCallId: `file-phase:${digest([key, phase])}`,
          capabilityHandleRef: handle.ref,
          capabilityRef: handle.capabilityRef,
          arguments: { inputRef },
        };
        return this.#execute(
          child,
          digest([child.runId, child.toolCallId]),
          digest(executionIdentity(child)),
          true,
          invocation,
          signal,
        );
      },
    };
  }

  async #handle(
    runId: RuntimeRequest["runId"],
    ref: string,
  ): Promise<GovernedCapabilityExecutionHandle> {
    const handle = await this.#options.capabilities.getExecutionHandle(ref);
    if (!handle || !("handleVersion" in handle) || handle.handleVersion !== "capability-handle.v2")
      reject();
    const governed = handle as GovernedCapabilityExecutionHandle;
    const record = await this.#options.capabilities.get(handle.capabilityRef);
    if (
      handle.ownerId !== this.#options.ownerId ||
      handle.agentId !== this.#options.agentId ||
      handle.runId !== runId ||
      handle.revokedAt !== null ||
      governed.workerEndedAt !== null ||
      !Number.isFinite(Date.parse(handle.expiresAt)) ||
      !Number.isFinite(Date.parse(handle.issuedAt)) ||
      Date.parse(handle.issuedAt) > Date.parse(this.#options.clock.now()) ||
      Date.parse(handle.expiresAt) <= Date.parse(this.#options.clock.now()) ||
      governed.authorityFence !== this.#options.authority().product.fencingToken ||
      !record ||
      !capabilityLifecycleHasActiveAuthority(record.lifecycle) ||
      record.declaration.version !== handle.capabilityVersion
    )
      reject();
    return governed;
  }

  async #validate(invocation: RuntimeToolInvocation, internal = false) {
    await this.#options.assertRunActive(invocation.runId);
    if (invocation.capabilityHandleRef === null) reject();
    if (!internal && !this.#exposed.get(invocation.runId)?.has(invocation.capabilityHandleRef))
      reject();
    const handle = await this.#handle(invocation.runId, invocation.capabilityHandleRef);
    if (
      invocation.executionDeadlineAt !== undefined &&
      (!Number.isFinite(Date.parse(invocation.executionDeadlineAt)) ||
        Date.parse(invocation.executionDeadlineAt) <= Date.parse(this.#options.clock.now()))
    )
      reject();
    const keys = Object.keys(invocation.arguments);
    if (
      handle.capabilityRef !== invocation.capabilityRef ||
      keys.length !== 1 ||
      keys[0] !== "inputRef" ||
      typeof invocation.arguments["inputRef"] !== "string" ||
      !handle.inputRefs.includes(invocation.arguments["inputRef"]) ||
      classificationRank(invocation.dataClassification) >
        classificationRank(handle.maxDataClassification)
    )
      reject();
    return handle;
  }

  async #execute(
    invocation: RuntimeToolInvocation,
    key: string,
    fingerprint: string,
    internal = false,
    parentCall?: RuntimeToolInvocation,
    signal?: AbortSignal,
  ): Promise<RuntimeToolExecutionResult> {
    const timing = stageTiming("tool.dispatch.timing", {
      runId: invocation.runId,
      toolCallId: invocation.toolCallId,
    });
    const handle = await this.#validate(invocation, internal);
    timing.mark("validate");
    const maximum = await this.#options.maximumResourceCeiling?.(
      handle.capabilityRef,
      handle.capabilityVersion,
    );
    const configured =
      this.#background && handle.operation === "bash"
        ? {
            ...this.#options.ceiling,
            maxWallTimeMs: this.#background.maximumMs,
            maxCpuTimeMs: this.#background.maximumMs,
          }
        : this.#options.ceiling;
    const ceiling = maximum
      ? {
          maxWallTimeMs: Math.min(configured.maxWallTimeMs, maximum.maxWallTimeMs),
          maxCpuTimeMs: Math.min(configured.maxCpuTimeMs, maximum.maxCpuTimeMs),
          maxMemoryBytes: Math.min(configured.maxMemoryBytes, maximum.maxMemoryBytes),
          maxOutputBytes: Math.min(configured.maxOutputBytes, maximum.maxOutputBytes),
          maxProgressEvents: Math.min(configured.maxProgressEvents, maximum.maxProgressEvents),
        }
      : configured;
    const intentKey = {
      runId: invocation.runId,
      purpose: "trace" as const,
      operationKey: runArtifactKey("runtime-tool-intent", key),
    };
    const existing = await this.#options.artifacts.lookup(intentKey);
    if (existing) {
      const intent = (await this.#readJson(existing.payloadRef)) as {
        fingerprint?: string;
        request?: unknown;
      };
      const result = await this.#options.artifacts.lookup({
        ...intentKey,
        operationKey: runArtifactKey("runtime-tool-result", key),
      });
      const recovered = await this.#options.artifacts.lookup({
        ...intentKey,
        operationKey: runArtifactKey("runtime-tool-recovered-result", key),
      });
      const storedResult = recovered ?? result;
      const queued = await this.#options.sandbox?.preparations?.readQueuedByInvocation?.({
        runId: invocation.runId,
        invocationId: `runtime-tool:${key}`,
      });
      if (!(await this.#isSameCall(invocation, intent.fingerprint))) {
        const original =
          queued && queued.bindingRevision > 0
            ? executionV2MessageSchema.parse(intent.request)
            : undefined;
        if (
          !original ||
          original.kind !== "request" ||
          original.type !== "work.execute" ||
          original.messageId !== `runtime-tool:${key}` ||
          original.payload.capabilityHandleRef !== handle.ref ||
          digest(queued?.invocation.authority) !== digest(this.#options.authority()) ||
          digest(queued?.plan.executionLease) !== digest(invocation.context?.executionLease) ||
          intent.fingerprint !== digest(executionIdentity(invocation, original.scope))
        )
          throw new ApplicationPortError(PORT_ERROR_CODES.CONFLICT, "Tool call identity changed");
      }
      if (!storedResult) {
        if (queued?.status === "queued") {
          const original = executionV2MessageSchema.parse(intent.request);
          if (
            original.kind !== "request" ||
            original.type !== "work.execute" ||
            original.messageId !== `runtime-tool:${key}` ||
            original.payload.capabilityHandleRef !== handle.ref ||
            digest(queued.invocation.authority) !== digest(this.#options.authority()) ||
            digest(queued.plan.executionLease) !== digest(invocation.context?.executionLease) ||
            Object.entries(ceiling).some(
              ([name, limit]) =>
                original.payload.resourceCeiling[name as keyof CapabilityResourceCeiling] > limit,
            )
          )
            throw new ApplicationPortError(
              PORT_ERROR_CODES.NOT_AUTHORITATIVE,
              "Queued execution requires current authority",
            );
          if (intent.fingerprint !== digest(executionIdentity(invocation, original.scope)))
            throw new ApplicationPortError(PORT_ERROR_CODES.CONFLICT, "Tool call identity changed");
          const reboundRequest = executionV2MessageSchema.parse({
            ...original,
            scope: { ...original.scope, ...queued.invocation.authority.product },
          }) as ExecuteRequest;
          return this.#dispatch(
            invocation,
            key,
            handle,
            reboundRequest,
            ceiling,
            internal,
            parentCall,
            signal,
          );
        }
      }
      let replay = storedResult
        ? ((await this.#readJson(storedResult.payloadRef)) as RuntimeToolExecutionResult)
        : unknownResult();
      if (
        (!storedResult || replay.outcome === "result_unknown") &&
        this.#options.completeSandboxToolResult
      ) {
        const completion = await this.#options.completeSandboxToolResult(
          { runId: invocation.runId, invocationId: `runtime-tool:${key}` },
          {
            assertDisclosure: () => this.#assertDisclosure(invocation, key, internal),
            saveReceipt: async (value) => {
              await this.#writeJson(
                invocation,
                runArtifactKey("runtime-sandbox-delivery", key),
                value,
              );
            },
          },
        );
        if (completion) {
          replay = await this.#completionOutcome(
            invocation,
            key,
            handle,
            completion,
            ceiling,
            internal,
          );
          await this.#validate(invocation, internal);
          await this.#writeJson(
            invocation,
            runArtifactKey("runtime-tool-recovered-result", key),
            replay,
          );
        }
      }
      if (replay.outcome === "succeeded") {
        await this.#assertDisclosure(invocation, key, internal);
        if (!replay.resultRef) reject();
        await this.#assertOutputObserved(invocation, key, handle.ref, replay.resultRef);
      }
      await this.#validate(invocation, internal);
      return replay;
    }
    const now = this.#options.clock.now();
    const deadlineAt = new Date(
      Math.min(
        Date.parse(handle.expiresAt),
        Date.parse(now) + ceiling.maxWallTimeMs,
        invocation.executionDeadlineAt === undefined
          ? Number.POSITIVE_INFINITY
          : Date.parse(invocation.executionDeadlineAt),
      ),
    ).toISOString();
    const authority = this.#options.authority();
    const scope = {
      ...authority.product,
      ownerId: this.#options.ownerId,
      agentId: this.#options.agentId,
      runId: invocation.runId,
      workerRunId: `runtime-worker:${key}`,
    };
    const request: ExecuteRequest = {
      schemaVersion: EXECUTION_V2_SCHEMA_VERSION,
      kind: "request",
      type: "work.execute",
      messageId: `runtime-tool:${key}`,
      correlationId: `run:${invocation.runId}`,
      causationId: invocation.runId,
      dataClassification: invocation.dataClassification,
      risk: "high",
      authorizationRef: handle.authorizationRef,
      scope,
      idempotencyKey: `runtime-tool:${key}`,
      payload: {
        capabilityId: handle.capabilityRef,
        capabilityVersion: handle.capabilityVersion,
        operation: handle.operation,
        inputRef: invocation.arguments["inputRef"] as string,
        capabilityHandleRef: handle.ref,
        delegatedContextRefs: [...handle.delegatedContextRefs],
        secretRefs: [...handle.secretRefs],
        resourceCeiling: ceiling,
        requestedAt: now,
        deadlineAt,
      },
    };
    const recoveryCall = parentCall ?? invocation;
    const continuationRef = recoveryCall.context?.continuationRef;
    const committed = await this.#writeJson(invocation, intentKey.operationKey, {
      fingerprint,
      request,
      ...(continuationRef
        ? {
            recovery: {
              version: "tool-batch-recovery.v1",
              continuationRef,
              toolCallId: recoveryCall.toolCallId,
            },
          }
        : {}),
    });
    if (committed.replayed)
      return this.#execute(invocation, key, fingerprint, internal, parentCall, signal);
    timing.mark("intent");
    return this.#dispatch(
      invocation,
      key,
      handle,
      request,
      ceiling,
      internal,
      parentCall,
      signal,
      timing,
    );
  }

  async #dispatch(
    invocation: RuntimeToolInvocation,
    key: string,
    handle: GovernedCapabilityExecutionHandle,
    request: ExecuteRequest,
    ceiling: CapabilityResourceCeiling,
    internal: boolean,
    parentCall?: RuntimeToolInvocation,
    signal?: AbortSignal,
    timing: StageTiming = stageTiming("tool.dispatch.timing", {
      runId: invocation.runId,
      toolCallId: invocation.toolCallId,
    }),
  ): Promise<RuntimeToolExecutionResult> {
    const deadlineAt = request.payload.deadlineAt;
    if (
      request.scope.ownerId !== this.#options.ownerId ||
      request.scope.agentId !== this.#options.agentId ||
      request.scope.runId !== invocation.runId ||
      !request.scope.workerRunId ||
      Date.parse(deadlineAt) <= Date.parse(this.#options.clock.now())
    )
      reject();
    const scope = {
      ...request.scope,
      ownerId: this.#options.ownerId,
      agentId: this.#options.agentId,
      runId: invocation.runId,
      workerRunId: request.scope.workerRunId,
    };
    const authority = this.#options.authority();
    const monotonicDeadline =
      performance.now() +
      Math.max(0, Date.parse(deadlineAt) - Date.parse(this.#options.clock.now()));
    const resultRecovery =
      this.#options.sandbox?.preparations?.readAdmissionByInvocation &&
      invocation.context?.executionLease &&
      invocation.executionDeadlineAt &&
      this.#options.completeSandboxToolResult
        ? {
            executionLease: invocation.context.executionLease,
            deadlineAt: invocation.executionDeadlineAt,
          }
        : undefined;
    const replyDeadlineAt = resultRecovery
      ? Math.min(
          Date.parse(deadlineAt) + RECOVERY_SETTLE_WAIT_MS,
          Date.parse(resultRecovery.deadlineAt),
        )
      : Date.parse(deadlineAt);
    const replyMonotonicDeadline =
      performance.now() + Math.max(0, replyDeadlineAt - Date.parse(this.#options.clock.now()));
    const assertResultCurrent = async () => {
      signal?.throwIfAborted();
      if (!resultRecovery || Date.parse(this.#options.clock.now()) < Date.parse(deadlineAt))
        return this.#assertDisclosure(invocation, key, internal);
      await this.#options.assertRunActive(invocation.runId);
      if (
        Date.parse(this.#options.clock.now()) >= replyDeadlineAt ||
        digest(this.#options.authority()) !== digest(authority)
      )
        reject();
      const preparations = this.#options.sandbox?.preparations;
      if (!preparations?.readAdmissionByInvocation || !preparations.assertResultAuthority) reject();
      const admission = await preparations.readAdmissionByInvocation({
        runId: invocation.runId,
        invocationId: request.messageId,
      });
      if (!admission) reject();
      const plan = admission.phase === "reserved" ? admission.plan : admission.record.plan;
      if (plan.handleRef !== handle.ref || plan.inputRef !== request.payload.inputRef) reject();
      await preparations.assertResultAuthority({
        identity: plan.identity,
        authority,
        executionLease: resultRecovery.executionLease,
        replyDeadlineAt: new Date(replyDeadlineAt).toISOString(),
        now: this.#options.clock.now(),
      });
      signal?.throwIfAborted();
      if (
        Date.parse(this.#options.clock.now()) >= replyDeadlineAt ||
        digest(this.#options.authority()) !== digest(authority)
      )
        reject();
    };
    this.#parents.set(request.messageId, {
      parentMessageId: request.messageId,
      parentCorrelationId: request.correlationId,
      bindingRevision: 1,
      bindingDigest: digest(request),
      scope,
      authority: this.#options.peer(),
      dataClassification: invocation.dataClassification,
      resourceCeiling: ceiling,
      deadlineAt,
      capabilityHandleRefs: [handle.ref],
      delegatedContextRefs: [...handle.delegatedContextRefs],
    });
    let outcome = unknownResult();
    let possiblySent = false;
    let settlementError: unknown;
    let forwardingClosed = false;
    let authorityWithdrawn = false;
    const assertCurrent = async () => {
      try {
        signal?.throwIfAborted();
        await assertResultCurrent();
      } catch (error) {
        authorityWithdrawn = true;
        throw error;
      }
    };
    try {
      await this.#options.assertRunActive(invocation.runId);
      timing.mark("run_active");
      const sandbox = this.#options.sandbox;
      let dispatchPlan: Parameters<SandboxAdmission["scopes"]["read"]>[0] | undefined;
      const delegation = sandbox
        ? this.#createDelegation({
            ...sandbox,
            prepare: async (admission) => {
              const prepared = await sandbox.prepare(admission, invocation, parentCall, signal);
              dispatchPlan = prepared.plan;
              return prepared;
            },
          })
        : this.#delegation;
      await beforeDeadline(
        delegation.dispatch(request, async () => {
          if (sandbox && dispatchPlan) await sandbox.scopes.read(dispatchPlan, request.causationId);
          const maximum = await this.#options.maximumResourceCeiling?.(
            handle.capabilityRef,
            handle.capabilityVersion,
          );
          if (
            maximum &&
            Object.entries(maximum).some(
              ([name, limit]) =>
                request.payload.resourceCeiling[name as keyof CapabilityResourceCeiling] > limit,
            )
          )
            throw new Error("WORKER_RESOURCE_CEILING_CHANGED");
          await this.#assertDisclosure(invocation, key, internal);
          signal?.throwIfAborted();
          if (forwardingClosed || performance.now() >= monotonicDeadline)
            throw new Error("WORKER_DEADLINE_EXCEEDED");
          possiblySent = true;
        }),
        monotonicDeadline,
      );
      possiblySent = true;
      timing.mark("dispatch");
      let cursor: string | null = null;
      let workerStartedAt: string | undefined;
      while (
        performance.now() < replyMonotonicDeadline &&
        Date.parse(this.#options.clock.now()) < replyDeadlineAt
      ) {
        await this.#options.assertRunActive(invocation.runId);
        const iterator: AsyncIterator<ExecutionV2Event> = this.#options.transport
          .events(cursor)
          [Symbol.asyncIterator]();
        try {
          while (true) {
            const next = await nextWithAuthority(
              iterator.next(),
              replyMonotonicDeadline,
              assertCurrent,
            );
            if (next.done) break;
            const event = next.value;
            cursor = event.payload.cursor;
            if (
              event.type === "work.progress" &&
              event.payload.stage === "worker.execution.started" &&
              event.payload.requestId === request.messageId &&
              event.causationId === request.messageId &&
              event.correlationId === request.correlationId &&
              digest(event.scope) === digest(scope)
            ) {
              if (workerStartedAt === undefined) timing.mark("worker_start");
              workerStartedAt ??= event.payload.occurredAt;
              continue;
            }
            if (
              (event.type !== "work.result" && event.type !== "work.cancelled") ||
              event.payload.requestId !== request.messageId ||
              event.causationId !== request.messageId ||
              event.correlationId !== request.correlationId ||
              digest(event.scope) !== digest(scope)
            )
              continue;
            timing.mark("worker_result");
            await assertResultCurrent();
            let completion: WorkerToolCompletion | undefined =
              event.type === "work.result" ? event.payload : undefined;
            if (this.#options.completeSandboxToolResult) {
              const verified = await nextWithAuthority(
                this.#options.completeSandboxToolResult(
                  { runId: invocation.runId, invocationId: request.messageId },
                  {
                    ...(resultRecovery ? { resultRecovery } : {}),
                    assertDisclosure: assertResultCurrent,
                    saveReceipt: async (value) => {
                      await assertResultCurrent();
                      await this.#writeJson(
                        invocation,
                        runArtifactKey("runtime-sandbox-delivery", key),
                        value,
                      );
                    },
                  },
                ),
                replyMonotonicDeadline,
                assertCurrent,
              );
              if (verified !== null)
                completion = verified ?? {
                  outcome: "result_unknown",
                  outputRef: null,
                  errorCode: null,
                  externalActionId:
                    event.type === "work.result" ? event.payload.externalActionId : null,
                };
            }
            timing.mark("complete");
            if (event.type === "work.cancelled")
              await this.#writeJson(invocation, runArtifactKey("runtime-tool-diagnostic", key), {
                stage: "accepted",
                reasonCode: "WORKER_CANCELLATION_OBSERVED",
                operationId: key,
                invocationId: request.messageId,
                runId: invocation.runId,
                authorityEpoch: authority.product.authorityEpoch,
                occurredAt: this.#options.clock.now(),
                cancellationReason: event.payload.reasonCode,
              });
            if (event.type === "work.cancelled" && !completion) {
              outcome = {
                ...unknownResult(),
                dispatchState: "accepted",
              };
            } else {
              outcome = await this.#completionOutcome(
                invocation,
                key,
                handle,
                completion,
                ceiling,
                internal,
                resultRecovery
                  ? {
                      assertDisclosure: assertResultCurrent,
                      readOutput: (ref) =>
                        this.#readSandboxOutput(
                          invocation,
                          request.messageId,
                          ref,
                          ceiling.maxOutputBytes,
                          assertResultCurrent,
                        ),
                    }
                  : undefined,
              );
            }
            timing.mark("outcome");
            const workerEndedAt = event.type === "work.result" ? event.payload.completedAt : null;
            if (
              workerStartedAt &&
              workerEndedAt &&
              outcome.outcome !== "result_unknown" &&
              Date.parse(workerEndedAt) >= Date.parse(workerStartedAt)
            )
              outcome = {
                ...outcome,
                executionTiming: { startedAt: workerStartedAt, endedAt: workerEndedAt },
              };
            await assertResultCurrent();
            await this.#writeJson(invocation, runArtifactKey("runtime-tool-result", key), outcome);
            await assertResultCurrent();
            timing.finish("result_write");
            return outcome;
          }
        } finally {
          void iterator.return?.().catch(() => undefined);
        }
        await beforeDeadline(
          new Promise<void>((resolve) => setTimeout(resolve, EVENT_POLL_MS)),
          replyMonotonicDeadline,
        );
      }
    } catch (error) {
      settlementError = error;
      forwardingClosed = true;
      const fileConflict =
        error instanceof Error &&
        error.message === "SANDBOX_FILE_VERSION_CHANGED" &&
        ["write", "edit"].includes(handle.operation);
      const classification = preDispatchFailure(error);
      const reasonCode = possiblySent
        ? "WORKER_RESULT_RECONCILIATION_REQUIRED"
        : fileConflict
          ? "FILE_VERSION_CONFLICT"
          : classification.reasonCode;
      outcome = possiblySent
        ? unknownResult()
        : fileConflict
          ? fileVersionConflictResult()
          : {
              dispatchState: "not_sent",
              outcome: "failed",
              resultRef: null,
              errorCode: reasonCode,
              externalActionId: null,
              modelContent: classification.modelContent,
            };
      let stopRequest: "not_requested" | "requested" | "unconfirmed" = "not_requested";
      let stopRequestError: string | null = null;
      if (possiblySent && authorityWithdrawn) {
        try {
          await beforeDeadline(
            this.#options.transport.request({
              ...request,
              type: "work.cancel",
              messageId: `runtime-tool-stop:${key}`,
              causationId: request.messageId,
              idempotencyKey: `runtime-tool-stop:${key}`,
              payload: {
                targetRequestId: request.messageId,
                reasonCode: "AUTHORITY_WITHDRAWN",
                requestedAt: this.#options.clock.now(),
              },
            }),
            performance.now() + AUTHORITY_STOP_WAIT_MS,
          );
          stopRequest = "requested";
        } catch (stopError) {
          stopRequest = "unconfirmed";
          stopRequestError =
            stopError instanceof Error ? stopError.message.slice(0, 2048) : "unknown";
        }
      }
      if (possiblySent && authorityWithdrawn)
        outcome = {
          ...unknownResult(),
          errorCode: "WORKER_AUTHORITY_WITHDRAWN",
          modelContent:
            stopRequest === "requested"
              ? "执行许可已失效，已请求停止；已产生的效果仍需核验。"
              : "执行许可已失效，停止尚未确认；不能重新执行该操作。",
        };
      let authorityWithdrawalError: string | null = null;
      if (!possiblySent && this.#options.capabilities.revokeExecutionHandle) {
        try {
          await this.#options.capabilities.revokeExecutionHandle(
            handle.ref,
            this.#options.clock.now(),
          );
        } catch (withdrawalError) {
          authorityWithdrawalError =
            withdrawalError instanceof Error ? withdrawalError.message.slice(0, 2048) : "unknown";
        }
      }
      await this.#writeJson(invocation, runArtifactKey("runtime-tool-diagnostic", key), {
        authorityWithdrawalError,
        authorityWithdrawn,
        stopRequest,
        stopRequestError,
        stage: possiblySent ? "possibly_sent" : "not_dispatched",
        reasonCode,
        operationId: key,
        invocationId: request.messageId,
        runId: invocation.runId,
        authorityEpoch: authority.product.authorityEpoch,
        occurredAt: this.#options.clock.now(),
        error:
          error instanceof Error
            ? { name: error.name, message: error.message.slice(0, 8192) }
            : { name: "UnknownError" },
      });
    } finally {
      forwardingClosed = true;
    }
    await this.#options.assertRunActive(invocation.runId);
    await this.#writeJson(invocation, runArtifactKey("runtime-tool-result", key), outcome);
    timing.finish("unsettled_result_write");
    console.error(
      JSON.stringify({
        event: "tool.settlement_failed",
        runId: invocation.runId,
        invocationId: request.messageId,
        stage: possiblySent ? "possibly_sent" : "not_dispatched",
        errorName: settlementError instanceof Error ? settlementError.name : "UnknownError",
        errorCode:
          settlementError instanceof Error && "code" in settlementError
            ? String(settlementError.code).slice(0, 64)
            : null,
        errorMessage:
          settlementError instanceof Error ? settlementError.message.slice(0, 200) : null,
        at: new Date().toISOString(),
      }),
    );
    return outcome;
  }

  async #completionOutcome(
    invocation: RuntimeToolInvocation,
    key: string,
    handle: { readonly ref: string; readonly operation: string },
    completion: WorkerToolCompletion | undefined,
    ceiling: CapabilityResourceCeiling,
    internal: boolean,
    recovered?: {
      assertDisclosure(): Promise<void>;
      readOutput(ref: string): Promise<{ ref: string; text: string }>;
    },
  ): Promise<RuntimeToolSettledResult> {
    if (
      completion?.outcome === "failed" &&
      completion.errorCode === "FILE_VERSION_CONFLICT" &&
      completion.outputRef
    ) {
      const delivered = await this.#options.artifacts.lookup({
        runId: invocation.runId,
        purpose: "trace",
        operationKey: runArtifactKey("runtime-sandbox-delivery", key),
      });
      const receipt = delivered
        ? ((await this.#readJson(delivered.payloadRef)) as Partial<SandboxToolCompletion>)
        : undefined;
      if (
        receipt?.outcome === "failed" &&
        receipt.errorCode === "FILE_VERSION_CONFLICT" &&
        receipt.outputRef === completion.outputRef
      ) {
        await (recovered?.assertDisclosure() ?? this.#assertDisclosure(invocation, key, internal));
        await this.#saveRecoveryJson(invocation, runArtifactKey("runtime-tool-diagnostic", key), {
          stage: "verified_no_file_effect",
          reasonCode: "FILE_VERSION_CONFLICT",
          invocationId: `runtime-tool:${key}`,
          outputRef: completion.outputRef,
        });
        return {
          ...fileVersionConflictResult(),
          dispatchState: "accepted",
          resultRef: completion.outputRef,
          modelContent:
            "目标文件已变化。Worker 已结束发布检查，并核验本次未发布；候选已保留。请读取最新内容后，用新工具调用重新生成；新内容仍须经过原权限检查。",
        };
      }
      return unknownResult();
    }
    const readOutput = (outputRef: string) =>
      recovered
        ? recovered.readOutput(outputRef)
        : this.#observedOutput(
            invocation,
            key,
            handle.ref,
            outputRef,
            ceiling.maxOutputBytes,
            internal,
          );
    if (completion?.outcome === "succeeded") {
      if (!completion.outputRef) throw new Error("WORKER_OUTPUT_MISSING");
      const output = await readOutput(completion.outputRef);
      return {
        dispatchState: "accepted",
        outcome: "succeeded",
        resultRef: output.ref,
        errorCode: null,
        externalActionId: null,
        modelContent: output.text,
      };
    } else if (!completion || completion.outcome === "result_unknown") {
      return {
        ...unknownResult(),
        dispatchState: "accepted",
        errorCode: completion?.errorCode ?? "WORKER_RESULT_RECONCILIATION_REQUIRED",
        externalActionId: completion?.externalActionId ?? null,
      };
    } else {
      const commandEffectUnverified = completion.errorCode === "SANDBOX_COMMAND_EFFECT_UNVERIFIED";
      const ceilingNotice = sandboxCeilingExceededMessage(
        completion.errorCode ?? "",
        completion.resourceCeiling ?? ceiling,
      );
      if (
        commandEffectUnverified &&
        completion.outputRef &&
        completion.processExitCode !== undefined
      ) {
        const output = await readOutput(completion.outputRef);
        const modelContent = failedCommandModelContent(output.text, {
          operation: handle.operation,
          processExitCode: completion.processExitCode,
        });
        if (modelContent !== null)
          return {
            dispatchState: "accepted",
            outcome: completion.outcome,
            resultRef: output.ref,
            errorCode: completion.errorCode,
            externalActionId: completion.externalActionId,
            modelContent,
          };
      }
      if (completion.outputRef && !commandEffectUnverified) {
        const output = await readOutput(completion.outputRef);
        return {
          dispatchState: "accepted",
          outcome: completion.outcome,
          resultRef: output.ref,
          errorCode: completion.errorCode,
          externalActionId: completion.externalActionId,
          modelContent: output.text,
        };
      }
      return {
        dispatchState: "accepted",
        outcome: completion.outcome,
        resultRef: null,
        errorCode: completion.errorCode,
        externalActionId: completion.externalActionId,
        modelContent:
          completion.errorCode === SANDBOX_TOOL_RESULT_LOST
            ? `${SANDBOX_TOOL_RESULT_LOST}：${SANDBOX_TOOL_RESULT_LOST_MESSAGE}`
            : completion.errorCode === SANDBOX_TOOL_DEADLINE_EXCEEDED
              ? `${SANDBOX_TOOL_DEADLINE_EXCEEDED}：${SANDBOX_TOOL_DEADLINE_EXCEEDED_MESSAGE}`
              : ceilingNotice
                ? ceilingNotice
                : completion.errorCode === SANDBOX_HOST_COMPLETION_CONTRADICTED
                  ? `${SANDBOX_HOST_COMPLETION_CONTRADICTED}：${SANDBOX_HOST_COMPLETION_CONTRADICTED_MESSAGE}`
                  : completion.errorCode === "SANDBOX_TOOL_NOT_STARTED"
                    ? "工具未启动：准备阶段失败，已确认清理完成。"
                    : completion.errorCode === SANDBOX_WRITE_EFFECT_UNVERIFIED
                      ? `${SANDBOX_WRITE_EFFECT_UNVERIFIED}：${SANDBOX_WRITE_EFFECT_UNVERIFIED_MESSAGE}`
                      : commandEffectUnverified
                        ? "命令执行失败。Himawari 没有核验这条命令是否改动了工作区；如果它会写入文件，继续前先检查目标文件。"
                        : "操作未确认成功。",
      };
    }
  }

  async #readSandboxOutput(
    invocation: RuntimeToolInvocation,
    invocationId: string,
    ref: string,
    maxOutputBytes: number,
    assertCurrent: () => Promise<void>,
  ): Promise<{ ref: string; text: string }> {
    await assertCurrent();
    const admission = await this.#options.sandbox?.preparations?.readAdmissionByInvocation?.({
      runId: invocation.runId,
      invocationId,
    });
    const result = admission?.phase === "bound" ? admission.record.facts.result : null;
    if (
      !result ||
      (result.kind !== "result" && result.kind !== "error") ||
      result.output.ref !== ref
    )
      reject();
    const payload = await this.#options.payloads.get(ref);
    if (
      !payload ||
      classificationRank(payload.dataClassification) >
        classificationRank(invocation.dataClassification)
    )
      reject();
    const bytes = await this.#options.protector.unprotect({
      ownerId: this.#options.ownerId,
      agentId: this.#options.agentId,
      payload,
    });
    if (
      bytes.byteLength > maxOutputBytes ||
      bytes.byteLength !== result.output.byteLength ||
      createHash("sha256").update(bytes).digest("hex") !== result.output.digest
    )
      reject();
    await assertCurrent();
    return { ref, text: new TextDecoder("utf-8", { fatal: true }).decode(bytes) };
  }

  async #observedOutput(
    invocation: RuntimeToolInvocation,
    key: string,
    handleRef: string,
    outputRef: string,
    maxOutputBytes: number,
    internal: boolean,
  ): Promise<{ readonly ref: string; readonly text: string }> {
    await this.#assertDisclosure(invocation, key, internal);
    await this.#assertOutputObserved(invocation, key, handleRef, outputRef);
    const payload = await this.#options.payloads.get(outputRef);
    if (
      !payload ||
      classificationRank(payload.dataClassification) >
        classificationRank(invocation.dataClassification)
    )
      reject();
    const bytes = await this.#options.protector.unprotect({
      ownerId: this.#options.ownerId,
      agentId: this.#options.agentId,
      payload,
    });
    if (bytes.byteLength > maxOutputBytes) throw new Error("WORKER_OUTPUT_LIMIT_EXCEEDED");
    return { ref: payload.ref, text: new TextDecoder("utf-8", { fatal: true }).decode(bytes) };
  }

  async #assertOutputObserved(
    invocation: RuntimeToolInvocation,
    key: string,
    handleRef: string,
    outputRef: string,
  ): Promise<void> {
    const observed = await this.#options.results.lookupOutput({
      handleRef,
      invocationId: `runtime-tool:${key}`,
      authority: this.#options.authority(),
      now: this.#options.clock.now(),
    });
    if (observed?.payloadRef === outputRef) return;
    const recovered = await this.#options.artifacts.lookup({
      runId: invocation.runId,
      purpose: "trace",
      operationKey: storedRunArtifactKey(
        "trace",
        piFileRecoveryOperationKey(`runtime-tool:${key}`),
      ),
    });
    const delivered = await this.#options.artifacts.lookup({
      runId: invocation.runId,
      purpose: "trace",
      operationKey: runArtifactKey("runtime-sandbox-delivery", key),
    });
    if (recovered?.payloadRef === outputRef && delivered) {
      const receipt = (await this.#readJson(
        delivered.payloadRef,
      )) as Partial<SandboxToolCompletion>;
      if (receipt.outcome === "succeeded" && receipt.outputRef === outputRef) return;
    }
    throw new Error("WORKER_OUTPUT_OBSERVATION_MISSING");
  }

  async #assertDisclosure(
    invocation: RuntimeToolInvocation,
    key: string,
    internal = false,
  ): Promise<void> {
    const handle = await this.#validate(invocation, internal);
    const receipt = await this.#options.invocations.read({
      handleRef: handle.ref,
      invocationId: `runtime-tool:${key}`,
      authority: this.#options.authority(),
      now: this.#options.clock.now(),
    });
    if (!receipt) reject();
  }

  async #readJson(ref: string): Promise<unknown> {
    const payload = await this.#options.payloads.get(ref);
    if (!payload || payload.contentType !== "application/json")
      throw new Error("RUNTIME_TOOL_RECORD_MISSING");
    const bytes = await this.#options.protector.unprotect({
      ownerId: this.#options.ownerId,
      agentId: this.#options.agentId,
      payload,
    });
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  }

  #writeJson(
    invocation: RuntimeToolInvocation,
    operationKey: RunArtifactKey,
    value: unknown,
    dataClassification: DataClassification = invocation.dataClassification,
  ) {
    return this.#writeText(
      invocation,
      operationKey,
      JSON.stringify(value),
      "application/json",
      dataClassification,
    );
  }

  async #writeText(
    invocation: RuntimeToolInvocation,
    operationKey: RunArtifactKey,
    text: string,
    contentType: "application/json" | "text/plain" = "text/plain",
    dataClassification: DataClassification = invocation.dataClassification,
  ) {
    const payload = await this.#options.protector.protect({
      ownerId: this.#options.ownerId,
      agentId: this.#options.agentId,
      ref: this.#options.ids.next("runtime-tool-record"),
      dataClassification,
      contentType,
      plaintext: new TextEncoder().encode(text),
      createdAt: this.#options.clock.now(),
    });
    return this.#options.artifacts.commit({
      runId: invocation.runId,
      purpose: "trace",
      operationKey,
      payload,
    });
  }
}
