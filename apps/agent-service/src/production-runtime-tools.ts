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
  type ClockPort,
  cardWordsProblem,
  type DataClassification,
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
  RESULTS_NOT_TOLD,
  type RunPayloadArtifactPort,
  type RuntimeBackgroundCommandNotice,
  type RuntimeProjectionImage,
  type RuntimeRequest,
  type RuntimeSteerNote,
  type RuntimeStepEnd,
  type RuntimeToolDescriptor,
  type RuntimeToolExecutionResult,
  type RuntimeToolInvocation,
  type RuntimeToolPort,
  type RuntimeToolPreflightDecision,
  type RuntimeToolSettledResult,
  type RuntimeWebHistory,
  runArtifactKey,
  runtimeToolAuthorizationResult,
  storedRunArtifactKey,
  type ToolActionRegistry,
  type ToolActionRow,
  type ToolPlaceMark,
  WEB_FETCH_MAXIMUM_OFFSET,
} from "@himawari-agent/application";
import type { ToolFailureCode } from "@himawari-agent/application/tool-failures";
import type { AppConfirmation } from "@himawari-agent/platform-node";
import {
  renderPrompt,
  STEP_STOPPED_FOR_OWNER,
  TOOL_RESULT_APP_ACTION_FAILED,
  TOOL_RESULT_APPROVAL_WITHDRAW_REJECTED,
  TOOL_RESULT_BROWSER_UNAVAILABLE,
  TOOL_RESULT_CHAT_DELETION_OFFER_REJECTED,
  TOOL_RESULT_CONVERSATION_INPUT_INVALID,
  TOOL_RESULT_CONVERSATION_UNAVAILABLE,
  TOOL_RESULT_DEVICE_ACTION_UNAVAILABLE,
  TOOL_RESULT_MAIL_READ_REJECTED,
  TOOL_RESULT_MAIL_SEND_REJECTED,
  TOOL_RESULT_MEMORY_OPEN_INPUT_INVALID,
  TOOL_RESULT_MEMORY_OPEN_UNAVAILABLE,
  TOOL_RESULT_MEMORY_WRITE_FILE_DAILY_LIMIT,
  TOOL_RESULT_MEMORY_WRITE_FILE_MISSING,
  TOOL_RESULT_MEMORY_WRITE_FILE_NOT_ASKED,
  TOOL_RESULT_MEMORY_WRITE_FILE_NOT_CHECKED,
  TOOL_RESULT_MEMORY_WRITE_FILE_SPLIT_FAILED,
  TOOL_RESULT_MEMORY_WRITE_FILE_UNFINISHED,
  TOOL_RESULT_MEMORY_WRITE_FILE_UNREADABLE,
  TOOL_RESULT_MEMORY_WRITE_MEANING,
  TOOL_RESULT_MEMORY_WRITE_NOT_CHECKED,
  TOOL_RESULT_MEMORY_WRITE_PAUSED,
  TOOL_RESULT_MEMORY_WRITE_QUOTE_MISSING,
  TOOL_RESULT_MEMORY_WRITE_REJECTED,
  TOOL_RESULT_MEMORY_WRITE_UNAVAILABLE,
  TOOL_RESULT_OFFER_OPTIONS_REJECTED,
  TOOL_RESULT_ONLINE_BRIEF_RETURNED,
  TOOL_RESULT_ONLINE_REJECTED,
  TOOL_RESULT_OUTBOUND_CONTENT_RETURNED,
  TOOL_RESULT_OUTBOUND_SECRET,
  TOOL_RESULT_OWED_NOT_OFFERED,
  TOOL_RESULT_OWED_REJECTED,
  TOOL_RESULT_PASSWORD_ASK_FAILED,
  TOOL_RESULT_PASSWORD_ASK_REJECTED,
  TOOL_RESULT_PHONE_CALL_REJECTED,
  TOOL_RESULT_RECALL_INPUT_INVALID,
  TOOL_RESULT_RECALL_UNAVAILABLE,
  TOOL_RESULT_RECORD_PROPOSAL_OUTCOME_REJECTED,
  TOOL_RESULT_RECOVERY_REJECTED,
  TOOL_RESULT_REMINDER_MEMORY_NOT_READY,
  TOOL_RESULT_REMINDER_REJECTED,
  TOOL_RESULT_REMINDER_UNAVAILABLE,
  TOOL_RESULT_REVIEW_REJECTED,
  TOOL_RESULT_RULE_ASK_OWNER,
  TOOL_RESULT_RULE_QUOTE_WHOLE,
  TOOL_RESULT_SETTINGS_REJECTED,
  TOOL_RESULT_SKILL_INVALID,
  TOOL_RESULT_SKILL_WRITE_INVALID,
  TOOL_RESULT_SOUL_INVALID,
  TOOL_RESULT_SUBTHREAD_REJECTED,
  TOOL_RESULT_TELL_OWNER_INVALID,
  TOOL_RESULT_TELL_OWNER_REJECTED,
  TOOL_RESULT_TRIAL_TOOL_FAILED,
  TOOL_RESULT_VAULT_UNAVAILABLE,
  TOOL_RESULT_VIEW_KEEP_FAILED,
  TOOL_RESULT_VIEW_LOOK_FAILED,
  TOOL_WEB_FETCH,
  TOOL_WEB_FETCH_OFFSET,
  TOOL_WEB_SEARCH,
} from "@himawari-agent/prompt-catalog";
import { takeActionReason, withActionReason } from "./action-reason.js";
import { appBatchCard } from "./app-tool-words.js";
import {
  BROWSER_EXTERNAL_ORIGIN,
  type ContextExternalContent,
  ExternalContentMarkNotWrittenError,
  originsOf,
  PERCEPTION_EXTERNAL_ORIGIN,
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
import { callAsFingerprinted } from "./parameter-fingerprint.js";
import { argumentProblems, type ToolRejection } from "./production-action-arguments.js";
import {
  APP_ACTION_EXTERNAL_ORIGIN,
  type AppCallAccess,
  type AppCodeBatchRow,
  AppToolError,
  appReportedError,
  appToolDescriptors,
  type ProductionAppTools,
} from "./production-app-tools.js";
import {
  ApprovalWithdrawInputError,
  approvalWithdrawDescriptor,
  type ProductionApprovalWithdraw,
} from "./production-approval-withdraw.js";
import {
  type BackgroundCommandLimits,
  type BackgroundCommandReceipt,
  ProductionBackgroundCommands,
} from "./production-background-commands.js";
import {
  BrowserFileError,
  type ProductionBrowserFiles,
  type SavedFile,
} from "./production-browser-files.js";
import {
  BROWSER_CARD_STEP,
  BROWSER_PURCHASE_TARGET,
  BROWSER_SITE_TARGET,
  type BrowserStep,
  BrowserToolError,
  type BrowserToolHooks,
  browserSignInAsk,
  browserToolDescriptors,
  type ProductionBrowserTools,
} from "./production-browser-tools.js";
import {
  ChatDeletionOfferInputError,
  chatDeletionOfferDescriptor,
  type ProductionChatDeletionOffer,
} from "./production-chat-deletion-offer.js";
import { formatFileSize } from "./production-chat-files.js";
import {
  executeProductionCodingRequest,
  resumeProductionComputerCommand,
} from "./production-coding-workflow.js";
import {
  type AskToConnectMail,
  type ConnectAnswer,
  connectNote,
  type ProductionConnectAsks,
  type ThingToConnect,
} from "./production-connect-asks.js";
import {
  END_CALL_CAPABILITY_REF,
  endCallDescriptor,
  OWNER_TELL_CAPABILITY_REF,
  ownerTellDescriptor,
  REPLY_SKIP_CAPABILITY_REF,
  RUNTIME_CONTEXT_EXECUTOR,
  replySkipDescriptor,
  toolResultRecallDescriptor,
  toolSearchDescriptor,
} from "./production-context-recall.js";
import {
  ConversationToolInputError,
  conversationToolDescriptors,
  type ProductionConversationTools,
} from "./production-conversation-tools.js";
import type {
  FileReadExecutionContext,
  ProductionFileReadServices,
} from "./production-file-read-workflow.js";
import { APPROVAL_DENIED, macAwayAsk } from "./production-mac-chrome-cards.js";
import {
  MailReadInputError,
  mailReadDescriptor,
  mailReadGaveOut,
  type ProductionMailRead,
} from "./production-mail-read.js";
import {
  type MailSendAccess,
  MailSendInputError,
  mailPreviewText,
  mailSendDescriptor,
  type ProductionMailSend,
} from "./production-mail-send.js";
import { MANAGED_TASK_ACTIONS, managedTaskDescriptors } from "./production-managed-tasks.js";
import {
  MemoryOpenInputError,
  memoryOpenDescriptor,
  type ProductionMemoryOpen,
} from "./production-memory-open.js";
import { memoryRecallDescriptor, type ProductionMemoryRecall } from "./production-memory-recall.js";
import {
  MemoryFileUnfinishedError,
  MemoryWriteError,
  type MemoryWriteErrorCode,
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
import type { ProductionOwnerSteering } from "./production-owner-steering.js";
import {
  PasswordAskInputError,
  type ProductionPasswordAsks,
  passwordAskDescriptor,
} from "./production-password-asks.js";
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
import type { ProductionPictures } from "./production-pictures.js";
import {
  coordinatorToolDescriptor,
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
import {
  type ProductionSoulProposals,
  SOUL_PROPOSE_CAPABILITY_REF,
  soulProposeDescriptor,
} from "./production-soul-proposals.js";
import {
  type ProductionSoulWriter,
  SoulToolError,
  soulUpdateDescriptor,
} from "./production-soul-writer.js";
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
  subthreadErrorCode,
  threadTaskDescriptors,
} from "./production-thread-tasks.js";
import {
  browserCardRow,
  browserHandOverRow,
  browserMacAwayRow,
  browserPaymentRow,
  browserSignInRow,
  browserStepRow,
  connectRow,
  onlineFilesRow,
  onlineSubmitRow,
  productionToolActionRegistry,
  skillTrialRow,
  WEB_SEND_CAPABILITY_REF,
} from "./production-tool-actions.js";
import {
  type ProductionToolRecovery,
  type ReadTool,
  ToolRecoveryInputError,
  toolRecoveryDescriptors,
} from "./production-tool-recovery.js";
import { TrialCheckError } from "./production-trial-checks.js";
import type { ProductionTrials } from "./production-trials.js";
import {
  type ProductionVaultTools,
  VaultToolInputError,
  vaultToolDescriptors,
} from "./production-vault-tools.js";
import {
  type ProductionViewLook,
  VIEW_CLOSE_CAPABILITY_REF,
  VIEW_KEEP_CAPABILITY_REF,
  viewCloseDescriptor,
  viewKeepDescriptor,
  viewLookDescriptor,
} from "./production-view-look.js";
import { SkillReadingToolError } from "./skill-reading-test.js";
import { SkillPlanningToolError } from "./skill-trial-planner.js";
import { saveToolDisplayImage } from "./tool-display-images.js";
import { withToolGuidelines } from "./tool-guidelines.js";
import type { CodingNetworkFacts } from "./workspace-auto-authorization.js";

type OwnerScopeGate =
  | ((extras?: OwnerScopeIntentExtras) => Promise<RuntimeToolExecutionResult | undefined>)
  | undefined;
const BUILTIN_PREFLIGHT: Readonly<
  Record<string, { readonly prefix: string; readonly reasonCode: string }>
> = Object.freeze({
  "owner-memory": { prefix: "memory-recall", reasonCode: "MEMORY_RECALL_OWNER_SCOPE" },
  "owner-conversation": { prefix: "conversation", reasonCode: "CONVERSATION_OWNER_SCOPE" },
  "owner-memory-record": { prefix: "memory-open", reasonCode: "MEMORY_OPEN_OWNER_SCOPE" },
  "owner-view": { prefix: "view-look", reasonCode: "VIEW_LOOK_OWNER_SCOPE" },
  "owner-reminder": { prefix: "reminder", reasonCode: "REMINDER_OWNER_SCOPE" },
  "owner-memory-write": { prefix: "memory-write", reasonCode: "MEMORY_WRITE_OWNER_SCOPE" },
  "owner-message": { prefix: "tell-owner", reasonCode: "TELL_OWNER_OWNER_SCOPE" },
  "owner-review": { prefix: "review", reasonCode: "REVIEW_OWNER_SCOPE" },
  "owner-owed": { prefix: "owed", reasonCode: "OWED_OWNER_SCOPE" },
  "owner-recovery": { prefix: "recovery", reasonCode: "RECOVERY_OWNER_SCOPE" },
  "owner-mail": { prefix: "mail-read", reasonCode: "MAIL_READ_OWNER_SCOPE" },
  "owner-options": { prefix: "offer-options", reasonCode: "OFFER_OPTIONS_OWNER_SCOPE" },
  "owner-subthread": { prefix: "subthread", reasonCode: "SUBTHREAD_OWNER_SCOPE" },
  "owner-project": { prefix: "project", reasonCode: "PROJECT_OWNER_SCOPE" },
  "owner-online-computer": {
    prefix: "online-computer",
    reasonCode: "ONLINE_COMPUTER_OWNER_SCOPE",
  },
  "owner-plan": { prefix: "thread-task", reasonCode: "THREAD_TASK_OWNER_SCOPE" },
  "owner-perception": { prefix: "perception", reasonCode: "PERCEPTION_OWNER_SCOPE" },
  "owner-vault": { prefix: "vault", reasonCode: "VAULT_OWNER_SCOPE" },
  "owner-password": { prefix: "password-ask", reasonCode: "PASSWORD_ASK_OWNER_SCOPE" },
  "himawari-skill": { prefix: "skill", reasonCode: "SKILL_READ" },
  "himawari-trial": { prefix: "trial", reasonCode: "TRIAL_OWNER_SCOPE" },
  "owner-soul": { prefix: "soul", reasonCode: "SOUL_OWNER_SCOPE" },
  "owner-skill": { prefix: "skill-write", reasonCode: "SKILL_WRITE_OWNER_SCOPE" },
  "conversation-context": { prefix: "context-recall", reasonCode: "CONTEXT_RECALL_RUNTIME" },
});
const MEMORY_WRITE_NOTES: Readonly<Partial<Record<MemoryWriteErrorCode, string>>> = {
  MEMORY_WRITE_UNAVAILABLE: TOOL_RESULT_MEMORY_WRITE_UNAVAILABLE.text,
  MEMORY_WRITE_PAUSED: TOOL_RESULT_MEMORY_WRITE_PAUSED.text,
  MEMORY_WRITE_QUOTE_NOT_FOUND: TOOL_RESULT_MEMORY_WRITE_QUOTE_MISSING.text,
  MEMORY_WRITE_MEANING_NOT_CONFIRMED: TOOL_RESULT_MEMORY_WRITE_MEANING.text,
  MEMORY_WRITE_MEANING_UNANSWERED: TOOL_RESULT_MEMORY_WRITE_NOT_CHECKED.text,
  MEMORY_WRITE_FILE_NOT_ASKED: TOOL_RESULT_MEMORY_WRITE_FILE_NOT_ASKED.text,
  MEMORY_WRITE_FILE_CHECK_UNANSWERED: TOOL_RESULT_MEMORY_WRITE_FILE_NOT_CHECKED.text,
  MEMORY_WRITE_FILE_NOT_FOUND: TOOL_RESULT_MEMORY_WRITE_FILE_MISSING.text,
  MEMORY_WRITE_FILE_UNREADABLE: TOOL_RESULT_MEMORY_WRITE_FILE_UNREADABLE.text,
  MEMORY_WRITE_RULE_NOT_CONFIRMED: TOOL_RESULT_RULE_ASK_OWNER.text,
  MEMORY_WRITE_RULE_CHECK_UNANSWERED: TOOL_RESULT_RULE_ASK_OWNER.text,
  MEMORY_WRITE_RULE_QUOTE_NOT_WHOLE: TOOL_RESULT_RULE_QUOTE_WHOLE.text,
  MEMORY_WRITE_RULE_NEEDS_OWNER_WORDS: TOOL_RESULT_RULE_QUOTE_WHOLE.text,
};
const MEMORY_FILE_PROGRESS_NOTES = {
  MEMORY_WRITE_FILE_UNFINISHED: TOOL_RESULT_MEMORY_WRITE_FILE_UNFINISHED,
  MEMORY_WRITE_FILE_DAILY_LIMIT: TOOL_RESULT_MEMORY_WRITE_FILE_DAILY_LIMIT,
  MEMORY_WRITE_FILE_SPLIT_FAILED: TOOL_RESULT_MEMORY_WRITE_FILE_SPLIT_FAILED,
} as const;

function memoryWriteFailure(error: unknown): ToolRejection {
  if (error instanceof MemoryFileUnfinishedError)
    return {
      errorCode: error.code,
      note: renderPrompt(MEMORY_FILE_PROGRESS_NOTES[error.code], {
        parts: String(error.parts),
        partsRead: String(error.partsRead),
      }),
    };
  const errorCode = error instanceof MemoryWriteError ? error.code : "MEMORY_WRITE_UNAVAILABLE";
  return {
    errorCode,
    note: MEMORY_WRITE_NOTES[errorCode] ?? TOOL_RESULT_MEMORY_WRITE_REJECTED.text,
  };
}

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

function offeredOrNot(
  offered: boolean,
  decision: Pick<RuntimeToolPreflightDecision, "permissionDecisionRef" | "reasonCode">,
): RuntimeToolPreflightDecision {
  return offered
    ? { ...decision, allowed: true }
    : { ...decision, allowed: false, errorCode: "TOOL_NOT_OFFERED" };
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
  const [errorCode, note]: readonly [ToolFailureCode, string] =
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

function executionIdentity(invocation: RuntimeToolInvocation) {
  const stable = callAsFingerprinted(invocation);
  if (!invocation.context) return stable;
  const { executionLease: _lease, continuationRef: _continuation, ...context } = invocation.context;
  return { ...stable, context };
}

function appCallTargets(access: AppCallAccess) {
  return [
    { type: "app", ref: access.app },
    { type: "app-tool", ref: access.tool },
  ];
}

const changesOwnThingsOnly = ({ effect }: AppCallAccess) => effect !== "outside";

const appCardTitle = (access: AppCallAccess) => access.card?.title ?? access.title;

function appApproval(access: AppCallAccess, step?: string): OwnerScopeIntentExtras {
  return {
    ownThingsOnly: changesOwnThingsOnly(access),
    ...(step === undefined ? {} : { step }),
    targets: appCallTargets(access),
    display: async () => ({
      displayTitle: appCardTitle(access),
      bodyPreview: appCallPreview(access),
      bodyQuotes: true,
      origin: null,
      ...(access.card?.card ? { card: access.card.card } : {}),
    }),
  };
}

function appConfirmationApproval(
  access: AppCallAccess,
  confirmation: AppConfirmation,
  step: string,
): OwnerScopeIntentExtras {
  const { message, question } = confirmation;
  return {
    step: `${step}:${digest([message, question])}`,
    targets: appCallTargets(access),
    alwaysAsk: true,
    display: async () => ({
      displayTitle: question || appCardTitle(access),
      bodyPreview: approvalBodyPreview(message, APPROVAL_BODY_PREVIEW_MAXIMUM_CHARACTERS),
      bodyQuotes: true,
      origin: null,
    }),
  };
}

function appCallPreview(access: AppCallAccess): string | null {
  return approvalBodyPreview(access.card?.body ?? "", APPROVAL_BODY_PREVIEW_MAXIMUM_CHARACTERS);
}

function appBatchApproval(batch: string, rows: readonly AppCodeBatchRow[]): OwnerScopeIntentExtras {
  const card = appBatchCard(rows.map(({ access }) => access));
  return {
    step: batch,
    targets: rows.map(({ step }) => ({ type: "app-code-call", ref: step })),
    covers: rows.map(({ step, access }) => ({
      step,
      targets: appCallTargets(access),
      ownThingsOnly: changesOwnThingsOnly(access),
      title: appCardTitle(access),
      preview: appCallPreview(access),
    })),
    display: async () => ({
      displayTitle: card.title,
      bodyPreview: approvalBodyPreview(card.body, APPROVAL_BODY_PREVIEW_MAXIMUM_CHARACTERS),
      bodyQuotes: true,
      origin: null,
      ...(card.card ? { card: card.card } : {}),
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
      bodyQuotes: true,
      origin: null,
    }),
  };
}

function phoneCallApproval(access: PhoneCallAccess): OwnerScopeIntentExtras {
  return {
    targets: [{ type: "phone-number", ref: access.number }],
    ask: { until: access.askUntil, answerGoesTo: "run" },
    display: async () => ({
      displayTitle: `打电话给${access.shop}`,
      bodyPreview: approvalBodyPreview(
        access.preview,
        MAIL_APPROVAL_BODY_PREVIEW_MAXIMUM_CHARACTERS,
      ),
      bodyQuotes: true,
      origin: null,
      card: access.card,
      phoneCallId: access.callId,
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
      bodyQuotes: true,
      origin: null,
    }),
  };
}

function projectApproval(approval: ProjectApproval, askUntil: string): OwnerScopeIntentExtras {
  return {
    targets: [{ type: "project", ref: approval.project }],
    ask: { until: askUntil, answerGoesTo: "run" },
    display: async () => ({
      displayTitle: approval.title,
      bodyPreview: approvalBodyPreview(
        approval.body,
        MAIL_APPROVAL_BODY_PREVIEW_MAXIMUM_CHARACTERS,
      ),
      bodyQuotes: true,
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
      bodyQuotes: true,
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

const settingValue = (value: unknown): string | undefined => {
  if (typeof value === "boolean") return value ? "打开" : "关掉";
  if (typeof value !== "string" && typeof value !== "number") return undefined;
  const text = String(value);
  return text === "" || cardWordsProblem(text) ? undefined : text;
};

function settingChanges(
  changed: Readonly<Record<string, unknown>>,
  before: Readonly<Record<string, unknown>>,
): string {
  return Object.entries(changed)
    .flatMap(([key, value]) => {
      const to = settingValue(value);
      const from = settingValue(before[key]);
      if (to === undefined) return [];
      return [from === undefined ? `改成“${to}”` : `现在是“${from}”，要改成“${to}”`];
    })
    .join("\n");
}

function settingsApproval(access: SettingsAccess): OwnerScopeIntentExtras {
  const { ability } = access;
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
      displayTitle: `改设置 · ${(ability?.name ?? access.setting.row.name).zh}`,
      bodyPreview: approvalBodyPreview(
        ability
          ? `现在是“${ability.before.zh}”，要改成“${ability.after.zh}”`
          : settingChanges(changed, access.before),
        APPROVAL_BODY_PREVIEW_DEFAULT_CHARACTERS,
      ),
      origin: null,
    }),
  };
}

function reject(): never {
  throw new ApplicationPortError(PORT_ERROR_CODES.HANDLE_REVOKED, "Runtime tool is not authorized");
}

interface StepInHand {
  makeWay?: () => void;
}

const STOPPED_FOR_OWNER: RuntimeToolExecutionResult = Object.freeze({
  dispatchState: "accepted",
  outcome: "succeeded",
  resultRef: null,
  errorCode: null,
  externalActionId: null,
  modelContent: STEP_STOPPED_FOR_OWNER.text,
});

export interface ProductionRuntimeToolsOptions {
  readonly timeZone: OwnerTimeZoneReader;
  readonly steering?: Pick<ProductionOwnerSteering, "subscribe" | "follow"> &
    Partial<Pick<ProductionOwnerSteering, "carriedNotes" | "heard" | "held">>;
  readonly coding?: NonNullable<ProductConfiguration["runPolicy"]>["coding"];
  readonly codingNetwork?: CodingNetworkFacts;
  readonly publicSearch?: NonNullable<ProductConfiguration["runPolicy"]>["publicSearch"];
  readonly publicFetch?: NonNullable<ProductConfiguration["runPolicy"]>["publicFetch"];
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
  readonly mayStaySilent?: (runId: string) => Promise<boolean>;
  readonly spokenInCall?: (runId: string) => Promise<boolean>;
  readonly viewLook?: Pick<ProductionViewLook, "look" | "close" | "keep">;
  readonly reviews?: {
    readonly schedule: Pick<ProductionReviews, "run">;
    readonly missed: Pick<ProductionMissedRecords, "run">;
  };
  readonly owed?: Pick<ProductionOwed, "run">;
  readonly recovery?: Pick<ProductionToolRecovery, "run" | "observe" | "repeats">;
  readonly subthreads?: Pick<ProductionSubthreads, "run" | "conversation" | "canOpenSubthreads">;
  readonly projects?: Pick<ProductionProjectWork, "run">;
  readonly online?: Pick<ProductionOnlineWork, "run">;
  readonly approvalWaitMs?: number;
  readonly threadTasks?: Pick<ProductionThreadTasks, "run">;
  readonly mailRead?: Pick<ProductionMailRead, "run">;
  readonly connectAsks?: Pick<ProductionConnectAsks, "stance" | "gmail" | "card">;
  readonly mailSend?: Pick<ProductionMailSend, "run">;
  readonly phoneCalls?: Pick<ProductionPhoneCallTool, "place" | "stop">;
  readonly messageOptions?: Pick<ProductionMessageOptions, "offer" | "recordProposalOutcome">;
  readonly chatDeletionOffer?: Pick<ProductionChatDeletionOffer, "run">;
  readonly approvalWithdraw?: Pick<ProductionApprovalWithdraw, "run">;
  readonly perception?: Pick<ProductionPerceptionTools, "run">;
  readonly vault?: Pick<ProductionVaultTools, "run">;
  readonly passwordAsks?: Pick<ProductionPasswordAsks, "run">;
  readonly apps?: Pick<ProductionAppTools, "run" | "onlyReads">;
  readonly browser?: Pick<ProductionBrowserTools, "run" | "awaitsApproval">;
  readonly outboundContent: Pick<OutboundContentGate, "judge" | "display" | "carriesSecret">;
  readonly workspaceFiles?: Pick<ProductionBrowserFiles, "save" | "read">;
  readonly pictures?: Pick<ProductionPictures, "look">;
  readonly markToolPlace?: (mark: ToolPlaceMark) => Promise<void>;
  readonly settings?: Pick<ProductionSettingsTools, "run">;
  readonly skills?: Pick<ProductionSkillTools, "run">;
  readonly skillWriter?: Pick<ProductionSkillWriter, "run">;
  readonly soul?: {
    readonly writer: Pick<ProductionSoulWriter, "run">;
    readonly proposals: Pick<ProductionSoulProposals, "run">;
  };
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
  readonly ledger?: Pick<ActionLedgerStorePort, "settle" | "confirm">;
  readonly externalContent?: Pick<
    ContextExternalContent,
    "mark" | "read" | "readThread" | "markWorkspace" | "readWorkspace" | "originsOfRuns"
  >;
  readonly fileRead?: ProductionFileReadServices;
  readonly ownerId: RuntimeRequest["ownerId"];
  readonly agentId: RuntimeRequest["agentId"];
  readonly assertRunActive: (runId: RuntimeRequest["runId"]) => Promise<void>;
  readonly assertServing?: () => Promise<void>;
  readonly artifacts: RunPayloadArtifactPort;
  readonly payloads: Pick<PayloadStorePort, "get">;
  readonly protector: Pick<PayloadProtectorPort, "protect" | "unprotect">;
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
  readonly #gaveOut = new Set<string>();
  readonly #heldBack = new Set<string>();
  readonly #exposed = new Set<string>();
  readonly #registry: ToolActionRegistry;
  readonly #inFlight = new Map<
    string,
    { fingerprint: string; result: Promise<RuntimeToolExecutionResult> }
  >();
  readonly #stepsInHand = new Map<string, Set<StepInHand>>();
  readonly #background: ProductionBackgroundCommands | undefined;
  constructor(options: ProductionRuntimeToolsOptions) {
    this.#options = options;
    this.#registry = options.toolActions ?? productionToolActionRegistry();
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
    const { steering } = this.#options;
    if (!steering) return () => undefined;
    return steering.subscribe(runId, (note) => {
      const told = listener(note);
      if (told && note.cutsIn && !this.#stepsMakeWay(runId)) steering.held?.(runId, note.ref);
      return told;
    });
  }

  wordsHeard(runId: RuntimeRequest["runId"], refs: readonly string[], at: string): void {
    this.#options.steering?.heard?.(runId, refs, at);
  }

  wordsHeld(runId: RuntimeRequest["runId"], ref: string): void {
    this.#options.steering?.held?.(runId, ref);
  }

  #stepsMakeWay(runId: string): boolean {
    const steps = [...(this.#stepsInHand.get(runId) ?? [])];
    for (const { makeWay } of steps) makeWay?.();
    return steps.every(({ makeWay }) => makeWay !== undefined);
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

  async listAuthorized(runId: RuntimeRequest["runId"]): Promise<readonly RuntimeToolDescriptor[]> {
    await this.#options.assertRunActive(runId);
    return this.#describe(runId);
  }

  mainConversationTools(): Promise<readonly RuntimeToolDescriptor[]> {
    return this.#describe(null);
  }

  async #describe(
    runId: RuntimeRequest["runId"] | null,
  ): Promise<readonly RuntimeToolDescriptor[]> {
    const conversation =
      runId !== null && this.#options.subthreads
        ? await this.#options.subthreads.conversation(runId)
        : undefined;
    if (runId !== null && conversation?.coordinates !== undefined) {
      this.#exposed.add(runId);
      return withActionReason(
        this.#registry,
        withToolGuidelines(
          this.#registry.offer([coordinatorToolDescriptor(), toolResultRecallDescriptor()], {
            readOnly: false,
          }),
        ),
      );
    }
    const descriptors: RuntimeToolDescriptor[] = [];
    const coding = this.#options.coding;
    if (coding) {
      for (const name of coding.enabledTools)
        descriptors.push({
          definition: "builtin-coding",
          name,
          capabilityRef: `${coding.capabilityRef}.${name}`,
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
    const backgroundBash =
      this.#background !== undefined &&
      descriptors.some(
        (descriptor) =>
          "definition" in descriptor &&
          descriptor.definition === "builtin-coding" &&
          descriptor.name === "bash",
      );
    if (backgroundBash) descriptors.push(...managedTaskDescriptors());
    if (this.#options.memoryRecall) descriptors.push(memoryRecallDescriptor());
    if (this.#options.reminders) descriptors.push(...reminderToolDescriptors());
    if (this.#options.memoryWrite)
      descriptors.push(...memoryWriteToolDescriptors(this.#options.memoryWrite.limits));
    const kind = runId === null ? "main" : conversation?.kind;
    if (this.#options.tellOwner && kind !== "subthread") descriptors.push(tellOwnerDescriptor());
    if (this.#options.viewLook && kind !== "subthread")
      descriptors.push(viewLookDescriptor(), viewCloseDescriptor(), viewKeepDescriptor());
    if (this.#options.mailRead) descriptors.push(mailReadDescriptor());
    if (this.#options.mailSend) descriptors.push(mailSendDescriptor());
    if (this.#options.phoneCalls && kind !== "subthread")
      descriptors.push(phoneCallPlaceDescriptor(), phoneCallStopDescriptor());
    if (this.#options.messageOptions && kind !== "subthread")
      descriptors.push(offerOptionsDescriptor(), recordProposalOutcomeDescriptor());
    if (this.#options.chatDeletionOffer && kind !== "subthread")
      descriptors.push(chatDeletionOfferDescriptor());
    if (this.#options.approvalWithdraw) descriptors.push(approvalWithdrawDescriptor());
    if (this.#options.subthreads && kind === "main")
      descriptors.push(...mainSubthreadDescriptors());
    if (this.#options.projects && kind === "main") descriptors.push(projectToolDescriptor());
    if (this.#options.online && kind === "main") descriptors.push(onlineToolDescriptor());
    if (this.#options.reviews && kind === "main")
      descriptors.push(reviewScheduleDescriptor(), missedRecordDescriptor());
    if (this.#options.owed && kind === "main") descriptors.push(...owedToolDescriptors());
    if (this.#options.recovery && kind === "main") descriptors.push(...toolRecoveryDescriptors());
    if (this.#options.skillWriter && kind !== "subthread") descriptors.push(skillWriteDescriptor());
    if (this.#options.soul && kind !== "subthread") descriptors.push(soulUpdateDescriptor());
    if (this.#options.soul && kind === "main") descriptors.push(soulProposeDescriptor());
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
    if (this.#options.perception) descriptors.push(...perceptionToolDescriptors());
    if (this.#options.vault) descriptors.push(...vaultToolDescriptors());
    if (this.#options.passwordAsks) descriptors.push(passwordAskDescriptor());
    if (this.#options.apps) descriptors.push(...appToolDescriptors());
    if (this.#options.browser) descriptors.push(...browserToolDescriptors());
    if (this.#options.settings) descriptors.push(...settingsToolDescriptors());
    if (this.#options.skills) descriptors.push(...skillToolDescriptors());
    if (runId !== null && this.#options.trialTools && kind === "subthread")
      descriptors.push(...(await this.#options.trialTools.descriptors(runId)));
    if (runId !== null) this.#exposed.add(runId);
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
                ...(readOnly || kind === "subthread"
                  ? []
                  : [ownerTellDescriptor(), replySkipDescriptor(), endCallDescriptor()]),
                ...conversations,
              ],
              {
                readOnly,
              },
            ),
      ),
    );
  }

  #isTaskManagement(invocation: RuntimeToolInvocation) {
    return MANAGED_TASK_ACTIONS.some(
      (action) => invocation.capabilityRef === `execution.task.${action}`,
    );
  }
  #contentOrigin(invocation: RuntimeToolInvocation): string | null {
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
    if (!grantId) return undefined;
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
    if (row.targetType === "owner-view" && this.#options.viewLook)
      return (invocation, gate) => this.#viewLook(invocation, gate);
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
    if (row.targetType === "owner-recovery" && this.#options.recovery)
      return (invocation, gate) => this.#recovery(invocation, gate);
    if (row.targetType === "owner-mail" && this.#options.mailRead)
      return (invocation, gate, gateFor) =>
        this.#mailRead(invocation, gate, gateFor?.(connectRow(row)));
    if (row.targetType === "owner-mail-send" && this.#options.mailSend)
      return (invocation, gate, gateFor) =>
        this.#mailSend(invocation, gate, gateFor?.(connectRow(row)));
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
    if (row.targetType === "owner-approval-card" && this.#options.approvalWithdraw)
      return (invocation, gate) => this.#withdrawApproval(invocation, gate);
    if (row.targetType === "owner-chats" && this.#options.chatDeletionOffer)
      return (invocation, gate) => this.#offerChatDeletion(invocation, gate);
    if (row.targetType === "owner-perception" && this.#options.perception)
      return (invocation, gate, _gateFor, signal) => this.#perception(invocation, gate, signal);
    if (row.targetType === "owner-password" && this.#options.passwordAsks)
      return (invocation, gate) => this.#passwordAsk(invocation, gate);
    if (row.targetType === "owner-vault" && this.#options.vault)
      return (invocation, gate) => this.#vault(invocation, gate);
    if (row.targetType === "owner-app" && this.#options.apps)
      return (invocation, gate, gateFor) =>
        this.#app(
          invocation,
          row,
          gate,
          gateFor?.({ ...row, undo: "not_listed" }),
          gateFor?.(connectRow(row)),
        );
    if (row.targetType === "owner-browser" && this.#options.browser)
      return (invocation, _gate, gateFor, signal, tellFirst, webHistory) =>
        this.#browser(
          invocation,
          (step) => gateFor?.(browserStepRow(row, step)),
          gateFor?.(browserHandOverRow(row)),
          (signedIn) => gateFor?.(browserCardRow(row, signedIn)),
          (onMac) => gateFor?.(browserSignInRow(row, onMac)),
          gateFor?.(browserPaymentRow(row)),
          {
            awayGate: gateFor?.(browserMacAwayRow(row)),
            stands: async (call, site) =>
              (await this.#options.ownerScope?.coveredByAllowance?.(
                call,
                browserSignInRow(row, true),
                browserSignInAsk({ site, onMac: true }),
              )) === true,
          },
          signal,
          tellFirst,
          webHistory,
        );
    if (row.targetType === "owner-settings" && this.#options.settings)
      return (invocation, _gate, gateFor) => this.#settings(invocation, row, gateFor);
    if (row.targetType === "owner-soul" && this.#options.soul)
      return (invocation, gate) => this.#soul(invocation, gate);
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
  async #saveBroughtFile(
    call: RuntimeToolInvocation,
    signal: AbortSignal | undefined,
    file: { readonly name: string; readonly bytes: Uint8Array },
  ): Promise<SavedFile> {
    const saveCopy = this.#options.fileRead
      ? this.#workflowContext(call, digest([call.runId, call.toolCallId]), signal).saveCopy
      : undefined;
    const files = this.#options.workspaceFiles;
    if (!files || !saveCopy) throw new BrowserFileError("COMPUTER_NOT_CONFIGURED");
    return files.save({ invocation: call, saveCopy, ...file });
  }
  async #perception(
    invocation: RuntimeToolInvocation,
    gate: OwnerScopeGate,
    signal: AbortSignal | undefined,
  ): Promise<RuntimeToolExecutionResult> {
    const perception = this.#options.perception;
    return this.#ownerScoped(
      invocation,
      "perception",
      undefined,
      perception
        ? async (call) =>
            perception.run(call, {
              ...(signal ? { signal } : {}),
              authorize: async () => {
                const stopped = await gate?.();
                if (stopped) throw new OwnerScopeStop(stopped);
                if (!gate) reject();
              },
              holdInTrial: async () => {
                if (!(await this.#options.trials?.of(call.runId))) return;
                const held = await gate?.();
                if (!held) reject();
                throw new OwnerScopeStop(held);
              },
              markExternalContent: async () => {
                await this.#options.externalContent?.mark(call.runId, PERCEPTION_EXTERNAL_ORIGIN);
              },
              saveFile: async (file) => (await this.#saveBroughtFile(call, undefined, file)).card,
              keepPicture: async (file) => {
                const saved = await this.#saveBroughtFile(call, undefined, file);
                const seen = await this.#options.pictures
                  ?.look({
                    runId: call.runId,
                    modelRef: call.context?.modelRef ?? "",
                    relativePath: saved.relativePath,
                    shownPath: saved.shownPath,
                    deadlineAt: call.executionDeadlineAt ?? "",
                  })
                  .catch(() => undefined);
                return { card: saved.card, ...(seen?.image ? { image: seen.image } : {}) };
              },
              readFile: async (file) => {
                if (!this.#options.workspaceFiles)
                  throw new BrowserFileError("COMPUTER_NOT_CONFIGURED");
                return (await this.#options.workspaceFiles.read(call, file)).bytes;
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
    confirmGate: OwnerScopeGate,
    connectGate: OwnerScopeGate,
  ): Promise<RuntimeToolExecutionResult> {
    const apps = this.#options.apps;
    return this.#ownerScoped(
      invocation,
      "app",
      undefined,
      apps
        ? async (call) => {
            const value = await apps.run(call, {
              connect: (app) => this.#askToConnect(call, connectGate, app),
              refuseSecrets: async (title, values) => {
                if (this.#appValuesCarrySecret(title, values))
                  throw new OwnerScopeStop(outboundRefusal("secret", "typed_text"));
              },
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
              confirm: async (access, confirmation, step, declined) => {
                if (!confirmGate) reject();
                const stopped = await confirmGate(
                  appConfirmationApproval(access, confirmation, step),
                );
                if (stopped && stopped.outcome !== "awaiting_approval") await declined();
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
            });
            if (appReportedError(value)) this.#noteGaveOut(call);
            return { value, contentClassification: "private" };
          }
        : undefined,
      (error) =>
        error instanceof AppToolError
          ? { errorCode: error.code, note: error.note }
          : { errorCode: "APP_ACTION_FAILED", note: TOOL_RESULT_APP_ACTION_FAILED.text },
    );
  }
  async #browser(
    invocation: RuntimeToolInvocation,
    gateForStep: (step: BrowserStep) => OwnerScopeGate,
    handOverGate: OwnerScopeGate,
    cardGate: (signedIn: boolean) => OwnerScopeGate,
    signInGate: (onMac: boolean) => OwnerScopeGate,
    paymentGate: OwnerScopeGate,
    mac: {
      readonly awayGate: OwnerScopeGate;
      readonly stands: (invocation: RuntimeToolInvocation, site: string) => Promise<boolean>;
    },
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
            this.#runBrowser(browser, call, {
              sendOut: (outgoing) =>
                this.#sendOut(call, outgoing, { webHistory }, signal, tellFirst),
              refuseSecrets: async (outgoing) => {
                if (this.#options.outboundContent.carriesSecret(outgoing))
                  throw new OwnerScopeStop(outboundRefusal("secret", outgoing.kind));
              },
              useSignIn: async (signIn, display, parameters) => {
                const chosen = signInGate(signIn.onMac);
                if (!chosen) reject();
                const stopped = await chosen({
                  ...browserSignInAsk(signIn),
                  display,
                  intentParameters: parameters,
                });
                if (signIn.onMac && stopped?.errorCode === APPROVAL_DENIED) return "declined";
                if (stopped) throw new OwnerScopeStop(stopped);
                return undefined;
              },
              standsOnMac: (site) => mac.stands(call, site),
              waitForMac: async (site, display) => {
                if (!mac.awayGate) reject();
                const stopped = await mac.awayGate({ ...macAwayAsk(site), display });
                if (stopped && stopped.outcome !== "awaiting_approval")
                  throw new OwnerScopeStop(stopped);
              },
              approveCard: async (site, signedIn, display) => {
                const chosen = cardGate(signedIn);
                if (!chosen) reject();
                const stopped = await chosen({
                  alwaysAsk: true,
                  step: BROWSER_CARD_STEP,
                  targets: [{ type: BROWSER_SITE_TARGET, ref: site }],
                  display,
                });
                if (stopped) throw new OwnerScopeStop(stopped);
              },
              approvePayment: async (purchase, step, display) => {
                if (!paymentGate) reject();
                const stopped = await paymentGate({
                  alwaysAsk: true,
                  step,
                  targets: [{ type: BROWSER_PURCHASE_TARGET, ref: purchase.site }],
                  display,
                });
                if (stopped) throw new OwnerScopeStop(stopped);
              },
              settlePayment: (step, outcome) => this.#settle(call, outcome, step),
              confirmPayment: async ({ runId, toolCallId, step }, { state, display }) => {
                await this.#options.ledger?.confirm({
                  ownerId: this.#options.ownerId,
                  agentId: this.#options.agentId,
                  runId,
                  toolCallId,
                  step,
                  state,
                  title: display.displayTitle,
                  preview: display.bodyPreview,
                  at: this.#options.clock.now(),
                });
              },
              authorizeSites: async (sites, display, step) => {
                const chosen = gateForStep(step);
                if (!chosen) reject();
                const stopped = await chosen({
                  targets: sites.map((ref) => ({ type: BROWSER_SITE_TARGET, ref })),
                  display,
                  intentParameters: step.parameters,
                });
                if (stopped?.errorCode === CARD_WANTED_REASON) return "card_wanted";
                if (stopped) throw new OwnerScopeStop(stopped);
                return undefined;
              },
              leaveForOwner: async (handOver, display) => {
                if (!handOverGate) reject();
                const stopped = await handOverGate({ display, handOver });
                if (
                  stopped &&
                  stopped.outcome !== "awaiting_approval" &&
                  stopped.errorCode !== "approval_denied"
                )
                  throw new OwnerScopeStop(stopped);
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
              saveDownload: async (download) =>
                (await this.#saveBroughtFile(call, signal, download)).card,
              readUpload: async (file) => {
                if (!this.#options.workspaceFiles)
                  throw new BrowserFileError("COMPUTER_NOT_CONFIGURED");
                return this.#options.workspaceFiles.read(call, file);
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
        error instanceof TrialCheckError ||
        error instanceof SkillReadingToolError ||
        error instanceof SkillPlanningToolError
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
  async #soul(
    invocation: RuntimeToolInvocation,
    gate: OwnerScopeGate,
  ): Promise<RuntimeToolExecutionResult> {
    const soul = this.#options.soul;
    const proposing = invocation.capabilityRef === SOUL_PROPOSE_CAPABILITY_REF;
    return this.#ownerScoped(
      invocation,
      "soul",
      proposing ? undefined : gate,
      soul
        ? async (call) => ({
            value: proposing
              ? await soul.proposals.run(call)
              : await soul.writer.run(call, {
                  external: ((await this.#provenance(call)).externalOrigins?.length ?? 0) > 0,
                }),
          })
        : undefined,
      (error) =>
        error instanceof SoulToolError
          ? { errorCode: error.code, note: error.note }
          : { errorCode: "SOUL_FAILED", note: TOOL_RESULT_SOUL_INVALID.text },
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
  async #passwordAsk(
    invocation: RuntimeToolInvocation,
    gate: OwnerScopeGate,
  ): Promise<RuntimeToolExecutionResult> {
    const asks = this.#options.passwordAsks;
    return this.#ownerScoped(
      invocation,
      "password-ask",
      undefined,
      asks
        ? async (call) => ({
            value: await asks.run(call, async (access) => {
              if (!gate) reject();
              const stopped = await gate(access);
              if (
                stopped &&
                stopped.outcome !== "awaiting_approval" &&
                stopped.errorCode !== APPROVAL_DENIED
              )
                throw new OwnerScopeStop(stopped);
            }),
            contentClassification: "private",
          })
        : undefined,
      (error) => ({
        errorCode: error instanceof PasswordAskInputError ? error.code : "PASSWORD_ASK_UNAVAILABLE",
        note: (error instanceof PasswordAskInputError
          ? TOOL_RESULT_PASSWORD_ASK_REJECTED
          : TOOL_RESULT_PASSWORD_ASK_FAILED
        ).text,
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
  async #viewLook(
    invocation: RuntimeToolInvocation,
    gate: OwnerScopeGate,
  ): Promise<RuntimeToolExecutionResult> {
    const viewLook = this.#options.viewLook;
    if (invocation.capabilityRef === VIEW_KEEP_CAPABILITY_REF)
      return this.#ownerScoped(
        invocation,
        "view",
        gate,
        viewLook
          ? async (call) => ({
              ...(await viewLook.keep(
                call,
                async (photo) => (await this.#saveBroughtFile(call, undefined, photo)).card,
              )),
              contentClassification: "private",
            })
          : undefined,
        () => ({ errorCode: "VIEW_KEEP_FAILED", note: TOOL_RESULT_VIEW_KEEP_FAILED.text }),
      );
    return this.#ownerScoped(
      invocation,
      "view",
      gate,
      viewLook
        ? async (call) => ({
            ...(call.capabilityRef === VIEW_CLOSE_CAPABILITY_REF
              ? await viewLook.close(call)
              : await viewLook.look(call)),
            contentClassification: "private",
          })
        : undefined,
      () => ({ errorCode: "VIEW_LOOK_FAILED", note: TOOL_RESULT_VIEW_LOOK_FAILED.text }),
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
      memoryWriteFailure,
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
            : error instanceof TellOwnerInputError && error.code === "TELL_OWNER_INPUT_INVALID"
              ? TOOL_RESULT_TELL_OWNER_INVALID.text
              : TOOL_RESULT_TELL_OWNER_REJECTED.text,
        ...(error instanceof TellOwnerInputError && error.problems.length > 0
          ? { problems: error.problems }
          : {}),
        ...(error instanceof TellOwnerInputError && error.events.length > 0
          ? { lines: error.events }
          : {}),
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
        ...(error instanceof ReviewInputError || error instanceof MissedRecordInputError
          ? { problems: error.problems }
          : {}),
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
        ...(error instanceof OwedInputError && error.problems.length > 0
          ? { problems: error.problems }
          : {}),
      }),
    );
  }
  async #recovery(
    invocation: RuntimeToolInvocation,
    gate: OwnerScopeGate,
  ): Promise<RuntimeToolExecutionResult> {
    const recovery = this.#options.recovery;
    return this.#ownerScoped(
      invocation,
      "recovery",
      gate,
      recovery ? (call) => recovery.run(call) : undefined,
      (error) => ({
        errorCode:
          error instanceof ToolRecoveryInputError ? error.code : "RECOVERY_WAIT_UNAVAILABLE",
        note: TOOL_RESULT_RECOVERY_REJECTED.text,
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
        errorCode: subthreadErrorCode(error, "SUBTHREAD_UNAVAILABLE"),
        note: TOOL_RESULT_SUBTHREAD_REJECTED.text,
        ...argumentProblems(error),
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
        ...argumentProblems(error),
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
        errorCode: subthreadErrorCode(error, "THREAD_TASK_UNAVAILABLE"),
        note: TOOL_RESULT_SUBTHREAD_REJECTED.text,
        ...argumentProblems(error),
      }),
    );
  }
  async #askToConnect(
    call: RuntimeToolInvocation,
    gate: OwnerScopeGate,
    thing: ThingToConnect,
  ): Promise<ConnectAnswer> {
    const asks = this.#options.connectAsks;
    if (!asks || !gate) return "old_app";
    if (await this.#options.trials?.of(call.runId)) return "own_idea";
    const stance = await asks.stance(call.runId);
    if (stance !== "may_ask") return stance;
    const declined = runArtifactKey("connect-declined", thing.access);
    const before = await this.#options.artifacts.lookup({
      runId: call.runId,
      purpose: "trace",
      operationKey: declined,
    });
    if (before) return "declined";
    const stopped = await gate(asks.card(thing));
    if (!stopped) return "agreed";
    if (stopped.errorCode !== APPROVAL_DENIED) throw new OwnerScopeStop(stopped);
    await this.#writeJson(call, declined, { access: thing.access });
    return "declined";
  }
  #askToConnectMail(
    call: RuntimeToolInvocation,
    gate: OwnerScopeGate,
  ): AskToConnectMail | undefined {
    const asks = this.#options.connectAsks;
    if (!asks) return undefined;
    return async (status, use) => {
      const gmail = await asks.gmail(status, use);
      return connectNote(await this.#askToConnect(call, gate, gmail), gmail.title);
    };
  }
  async #mailRead(
    invocation: RuntimeToolInvocation,
    gate: OwnerScopeGate,
    connectGate: OwnerScopeGate,
  ): Promise<RuntimeToolExecutionResult> {
    const mailRead = this.#options.mailRead;
    return this.#ownerScoped(
      invocation,
      "mail",
      gate,
      mailRead
        ? async (call) => {
            const value = await mailRead.run(call, this.#askToConnectMail(call, connectGate));
            if (mailReadGaveOut(value)) this.#noteGaveOut(call);
            return { value, contentClassification: "private" };
          }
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
    connectGate: OwnerScopeGate,
  ): Promise<RuntimeToolExecutionResult> {
    const mailSend = this.#options.mailSend;
    return this.#ownerScoped(
      invocation,
      "mail",
      undefined,
      mailSend
        ? async (call) => {
            const connect = this.#askToConnectMail(call, connectGate);
            const value = await mailSend.run(call, {
              ...(connect ? { connect } : {}),
              authorize: async (access) => {
                if (!gate) reject();
                const stopped = await gate(mailSendApproval(access));
                if (stopped) throw new OwnerScopeStop(stopped);
              },
            });
            return { value, contentClassification: "private" };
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
      messageOptions
        ? async (call) => ({
            value: await messageOptions.offer(call),
            answerDone:
              call.arguments["answer_done"] === true && !this.#options.quietRun?.(call.runId),
          })
        : undefined,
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
  async #offerChatDeletion(
    invocation: RuntimeToolInvocation,
    gate: OwnerScopeGate,
  ): Promise<RuntimeToolExecutionResult> {
    const offer = this.#options.chatDeletionOffer;
    return this.#ownerScoped(
      invocation,
      "options",
      gate,
      offer ? async (call) => ({ value: await offer.run(call) }) : undefined,
      (error) => ({
        errorCode:
          error instanceof ChatDeletionOfferInputError
            ? error.code
            : "CHAT_DELETION_OFFER_UNAVAILABLE",
        note: TOOL_RESULT_CHAT_DELETION_OFFER_REJECTED.text,
      }),
    );
  }
  async #withdrawApproval(
    invocation: RuntimeToolInvocation,
    gate: OwnerScopeGate,
  ): Promise<RuntimeToolExecutionResult> {
    const withdraw = this.#options.approvalWithdraw;
    return this.#ownerScoped(
      invocation,
      "options",
      gate,
      withdraw ? async (call) => ({ value: await withdraw.run(call) }) : undefined,
      (error) => ({
        errorCode:
          error instanceof ApprovalWithdrawInputError
            ? error.code
            : "APPROVAL_WITHDRAW_UNAVAILABLE",
        note: TOOL_RESULT_APPROVAL_WITHDRAW_REJECTED.text,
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
      | "view"
      | "reminder"
      | "rule"
      | "perception"
      | "tell"
      | "review"
      | "owed"
      | "recovery"
      | "mail"
      | "phone"
      | "options"
      | "subthread"
      | "project"
      | "online"
      | "plan"
      | "vault"
      | "password-ask"
      | "app"
      | "browser"
      | "memory-write"
      | "settings"
      | "skill"
      | "skill-write"
      | "soul"
      | "trial",
    gate: OwnerScopeGate,
    run:
      | ((call: RuntimeToolInvocation) => Promise<{
          readonly value: unknown;
          readonly contentClassification?: DataClassification;
          readonly images?: RuntimeToolSettledResult["modelImages"];
          readonly displayImages?: RuntimeToolSettledResult["modelImages"];
          readonly passingImage?: RuntimeProjectionImage;
          readonly closingWords?: string;
          readonly answerDone?: boolean;
        }>)
      | undefined,
    failure: (error: unknown) => ToolRejection,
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
      | "view"
      | "reminder"
      | "rule"
      | "perception"
      | "tell"
      | "review"
      | "owed"
      | "recovery"
      | "mail"
      | "phone"
      | "options"
      | "subthread"
      | "project"
      | "online"
      | "plan"
      | "vault"
      | "password-ask"
      | "app"
      | "browser"
      | "memory-write"
      | "settings"
      | "skill"
      | "skill-write"
      | "soul"
      | "trial",
    gate: OwnerScopeGate,
    run: (call: RuntimeToolInvocation) => Promise<{
      readonly value: unknown;
      readonly contentClassification?: DataClassification;
      readonly images?: RuntimeToolSettledResult["modelImages"];
      readonly displayImages?: RuntimeToolSettledResult["modelImages"];
      readonly passingImage?: RuntimeProjectionImage;
      readonly closingWords?: string;
      readonly answerDone?: boolean;
    }>,
    failure: (error: unknown) => ToolRejection,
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
    let passing: RuntimeProjectionImage | undefined;
    try {
      const {
        value,
        contentClassification,
        images,
        displayImages,
        passingImage,
        closingWords,
        answerDone,
      } = await run(invocation);
      passing = passingImage;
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
        ...(closingWords === undefined ? {} : { closingWords }),
        ...(answerDone ? { answerDone: true as const } : {}),
      };
    } catch (error) {
      if (error instanceof OwnerScopeStop) return this.#stopped(invocation, marker, error.result);
      await this.#options.assertRunActive(invocation.runId);
      const { errorCode, note, ...more } = failure(error);
      result = {
        dispatchState: "accepted",
        outcome: "failed",
        resultRef: null,
        errorCode,
        externalActionId: null,
        modelContent: JSON.stringify({ error: errorCode, ...more, note }),
      };
    }
    const committed = await this.#writeJson(invocation, resultKey, result, recorded);
    const settled = (await this.#readJson(committed.ref)) as RuntimeToolExecutionResult;
    await this.#settleCall(invocation, marker, settled);
    return passing && settled.outcome === "succeeded"
      ? { ...settled, modelImages: [passing] }
      : settled;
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
    const callFingerprint = digest(executionIdentity(invocation));
    const ref =
      claimed?.payloadRef ??
      (
        await this.#writeJson(invocation, operationKey, {
          callFingerprint,
          [marker]: true,
        })
      ).ref;
    const intent = (await this.#readJson(ref)) as Record<string, unknown>;
    if (
      intent[marker] !== true ||
      (intent["callFingerprint"] ?? callFingerprint) !== callFingerprint
    )
      throw new ApplicationPortError(PORT_ERROR_CODES.CONFLICT, "Tool call identity changed");
  }
  async #runBrowser(
    browser: NonNullable<ProductionRuntimeToolsOptions["browser"]>,
    call: RuntimeToolInvocation,
    hooks: BrowserToolHooks,
  ) {
    try {
      return await browser.run(call, hooks);
    } catch (error) {
      if (error instanceof OwnerScopeStop && error.result.outcome === "awaiting_approval")
        await browser.awaitsApproval(call).catch(() => undefined);
      throw error;
    }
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

  async preflight(value: RuntimeToolInvocation): Promise<RuntimeToolPreflightDecision> {
    const invocation = takeActionReason(this.#registry, value);
    if (
      this.#options.talkOnlyRun?.(invocation.runId) &&
      this.#builtinRow(invocation)?.executor !== RUNTIME_CONTEXT_EXECUTOR
    )
      return {
        allowed: false,
        permissionDecisionRef: `talk-only:${digest([invocation.runId, invocation.toolCallId])}`,
        reasonCode: "TALK_ONLY_RUN",
        errorCode: "TALK_ONLY_RUN",
      };
    if (this.#isTaskManagement(invocation)) {
      await this.#options.assertRunActive(invocation.runId);
      return offeredOrNot(
        this.#exposed.has(invocation.runId) && this.#background?.manages(invocation) === true,
        {
          permissionDecisionRef: `task-management:${digest([invocation.runId, invocation.toolCallId])}`,
          reasonCode: "TASK_RESOURCE_AUTHORITY_REQUIRED",
        },
      );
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
          errorCode: "OWNER_TELL_QUIET_RUN",
        };
      if (
        row.capabilityRef === REPLY_SKIP_CAPABILITY_REF &&
        !invocation.ownerAnswered &&
        !(await this.#options.mayStaySilent?.(invocation.runId))
      )
        return {
          allowed: false,
          permissionDecisionRef: `reply-skip:${digest([invocation.runId, invocation.toolCallId])}`,
          reasonCode: "REPLY_SKIP_OWNER_WAITS",
          errorCode: "REPLY_SKIP_OWNER_WAITS",
        };
      if (
        row.capabilityRef === END_CALL_CAPABILITY_REF &&
        !(await this.#options.spokenInCall?.(invocation.runId))
      )
        return {
          allowed: false,
          permissionDecisionRef: `end-call:${digest([invocation.runId, invocation.toolCallId])}`,
          reasonCode: "END_CALL_NOT_IN_CALL",
          errorCode: "END_CALL_NOT_IN_CALL",
        };
      const legacy = BUILTIN_PREFLIGHT[row.targetType] ?? {
        prefix: "owner-scope",
        reasonCode: "OWNER_SCOPE",
      };
      return offeredOrNot(
        this.#exposed.has(invocation.runId) &&
          (row.executor === RUNTIME_CONTEXT_EXECUTOR || this.#builtinExecutor(row) !== undefined) &&
          (row.authorization !== "owner_scope" || this.#options.ownerScope !== undefined),
        {
          permissionDecisionRef: `${legacy.prefix}:${digest([invocation.runId, invocation.toolCallId])}`,
          reasonCode: legacy.reasonCode,
        },
      );
    }
    await this.#options.assertRunActive(invocation.runId);
    const valid = this.#exposed.has(invocation.runId) && this.#codingTool(invocation) !== undefined;
    return offeredOrNot(valid && this.#options.fileRead !== undefined, {
      permissionDecisionRef: `tool-workflow:${digest([invocation.runId, invocation.toolCallId])}`,
      reasonCode: !valid
        ? "FILE_READ_REQUEST_INVALID"
        : this.#options.fileRead
          ? "FILE_READ_WORKFLOW_REQUIRED"
          : "FILE_READ_AUTHORIZATION_UNAVAILABLE",
    });
  }

  async execute(
    value: RuntimeToolInvocation,
    options: Parameters<RuntimeToolPort["execute"]>[1] = {},
  ): Promise<RuntimeToolExecutionResult> {
    const result = await this.#untilOwnerSpeaks(value, options);
    if (this.#codingTool(value) !== undefined || result.modelContent === "") return result;
    const modelContent = localizeUtcInstants(result.modelContent, this.#options.timeZone.current());
    return modelContent === result.modelContent
      ? result
      : ({ ...result, modelContent } as RuntimeToolExecutionResult);
  }

  async #untilOwnerSpeaks(
    value: RuntimeToolInvocation,
    options: NonNullable<Parameters<RuntimeToolPort["execute"]>[1]>,
  ): Promise<RuntimeToolExecutionResult> {
    const step: StepInHand = {};
    const steps = this.#stepsInHand.get(value.runId) ?? new Set<StepInHand>();
    this.#stepsInHand.set(value.runId, steps.add(step));
    try {
      if (this.#background && this.#codingTool(value) === "bash") {
        step.makeWay = () => this.#background?.makeWayForOwner(value);
        return await this.#observed(value, options);
      }
      const read = this.#readTool(value);
      if (!read || !(await read.onlyReads().catch(() => false)))
        return await this.#observed(value, options);
      const stop = new AbortController();
      const stopped = new Promise<RuntimeToolExecutionResult>((resolve) => {
        step.makeWay = () => {
          resolve(STOPPED_FOR_OWNER);
          stop.abort();
        };
      });
      const signal = options.signal ? AbortSignal.any([options.signal, stop.signal]) : stop.signal;
      return await Promise.race([stopped, this.#observed(value, { ...options, signal })]);
    } finally {
      steps.delete(step);
      if (steps.size === 0) this.#stepsInHand.delete(value.runId);
    }
  }

  async #observed(
    value: RuntimeToolInvocation,
    options: NonNullable<Parameters<RuntimeToolPort["execute"]>[1]>,
  ): Promise<RuntimeToolExecutionResult> {
    const { recovery } = this.#options;
    if (!recovery) return this.#executeInvocation(value, options);
    const call = digest([value.runId, value.toolCallId]);
    const observe = async (worked: boolean) => {
      const read = this.#heldBack.has(call) ? undefined : this.#readTool(value);
      if (read) await recovery.observe(value, read, worked && !this.#gaveOut.has(call));
    };
    try {
      const result = await this.#executeInvocation(value, options);
      if (result.outcome !== "awaiting_approval") await observe(result.outcome === "succeeded");
      return result;
    } catch (error) {
      if (!options.signal?.aborted) await observe(false);
      throw error;
    } finally {
      this.#gaveOut.delete(call);
      this.#heldBack.delete(call);
    }
  }

  #appValuesCarrySecret(to: string, values: RuntimeToolInvocation["arguments"]): boolean {
    return this.#options.outboundContent.carriesSecret({
      kind: "typed_text",
      to,
      content: JSON.stringify(values),
    });
  }

  #readTool(value: RuntimeToolInvocation): ReadTool | undefined {
    const named = this.#codingTool(value);
    const row = named
      ? this.#registry.forTool(named)
      : this.#registry.forCapability(value.capabilityRef);
    if (!row || row.executor === RUNTIME_CONTEXT_EXECUTOR) return undefined;
    const { apps } = this.#options;
    if (row.targetType === "owner-app" && apps)
      return {
        tool: row.tool,
        onlyReads: async () =>
          !this.#appValuesCarrySecret(row.tool, value.arguments) &&
          (await apps.onlyReads(value.arguments)),
      };
    return row.actionKind === "READ" &&
      row.sideEffect === "none" &&
      row.family !== "task_management"
      ? { tool: row.tool, onlyReads: async () => true }
      : undefined;
  }

  #noteGaveOut({ runId, toolCallId }: RuntimeToolInvocation): void {
    this.#gaveOut.add(digest([runId, toolCallId]));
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
    signal?.throwIfAborted();
    const invocation = takeActionReason(this.#registry, value);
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
      if (!this.#background?.manages(invocation) || !this.#exposed.has(invocation.runId)) reject();
      const key = digest([invocation.runId, invocation.toolCallId]);
      return this.#background.manage(invocation, (value) =>
        this.#writeJson(invocation, runArtifactKey("runtime-background-management", key), value),
      );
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
      const command = await this.#commandDeadline(invocation);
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
      );
    }
    if (this.#codingTool(invocation) === "web_fetch") {
      const stopped = this.#options.recovery?.repeats(invocation)
        ? undefined
        : await this.#webAddressStop(invocation, options.webHistory, signal, tellFirst);
      if (stopped) {
        this.#heldBack.add(digest([invocation.runId, invocation.toolCallId]));
        return stopped;
      }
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
    if (row !== undefined) return undefined;
    await this.#options.assertRunActive(invocation.runId);
    return trials.recordAction(trial, invocation, row);
  }

  async #commandDeadline(invocation: RuntimeToolInvocation): Promise<RuntimeToolInvocation> {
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
    const attemptFingerprint = digest(invocation);
    const active = this.#inFlight.get(key);
    if (active) {
      if (active.fingerprint !== attemptFingerprint)
        return Promise.reject(
          new ApplicationPortError(PORT_ERROR_CODES.CONFLICT, "Tool call identity changed"),
        );
      return active.result;
    }
    const result = this.#executeRequest(invocation, key, signal, tellFirst);
    this.#inFlight.set(key, { fingerprint: attemptFingerprint, result });
    void result.finally(() => this.#inFlight.delete(key)).catch(() => undefined);
    return result;
  }

  async #executeRequest(
    invocation: RuntimeToolInvocation,
    key: string,
    signal?: AbortSignal,
    tellFirst?: TellFirst,
  ) {
    const coding = this.#codingTool(invocation);
    if (!this.#exposed.has(invocation.runId) || !this.#options.fileRead || !coding) reject();
    return executeProductionCodingRequest(
      invocation,
      coding,
      this.#options.fileRead,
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
    const assertServing = this.#options.assertServing;
    const operationKey = (suffix: string) =>
      runArtifactKey("runtime-file-read", `${key}:${suffix}`);
    return {
      ...(signal ? { signal } : {}),
      ...(tellFirst ? { tellFirst: tellFirst.required } : {}),
      ownerId: this.#options.ownerId,
      agentId: this.#options.agentId,
      now: () => this.#options.clock.now(),
      movedToBackground: () => this.#background?.movedToBackground(invocation) ?? false,
      answerNow: () => this.#background?.answerNow(invocation) ?? true,
      assertActive: async () => {
        signal?.throwIfAborted();
        await this.#options.assertRunActive(invocation.runId);
        signal?.throwIfAborted();
      },
      ...(assertServing ? { assertServing } : {}),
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
    };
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
