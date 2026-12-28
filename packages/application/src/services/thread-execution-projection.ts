import {
  createAgentId,
  createMemoryId,
  createOwnerId,
  createRunId,
  createThreadId,
  storedClassification,
} from "@himawari-agent/domain";
import {
  processStep,
  processStepOnOwnerMac,
  stepFields,
  type ThreadExecutionRecord,
  type ThreadRoundProgress,
} from "@himawari-agent/gateway-contracts";
import {
  PROCESS_ACTIVITY_FALLBACK_ICON,
  PROCESS_ACTIVITY_ICONS,
  PROCESS_ACTIVITY_MAX_LENGTH,
  TOOL_ACTIVITY_ICON_PARAMETER_NAME,
  TOOL_ACTIVITY_PARAMETER_NAME,
} from "@himawari-agent/prompt-catalog";
import { redactObservation } from "@himawari-agent/sensitive-capture";
import {
  ApplicationPortError,
  type DataClassification,
  PORT_ERROR_CODES,
} from "../ports/common.js";
import type { ProductMemoryStatePort } from "../ports/memory-projection.js";
import type {
  PayloadProtectorPort,
  PayloadStorePort,
  TraceEvent,
  TraceStorePort,
} from "../ports/observability.js";
import type { RunCheckpointStore } from "../ports/run-checkpoints.js";
import { toolResultOutcome } from "../ports/run-observations.js";
import { TOOL_DISPLAY_IMAGE_MEDIA_TYPES } from "../ports/run-payload-artifacts.js";
import type { SandboxExecutionRunInventory } from "../ports/sandbox-execution-journal.js";
import type {
  RoundFactsQuery,
  ThreadRepositoryPort,
  ThreadRunSummaryRecord,
} from "../ports/threads.js";
import { type ShownMessageFile, shownMessageText } from "./attachment-tags.js";
import type { ExecutionLiveFeed } from "./execution-live-feed.js";
import { classificationRank, isModelVisible, sameClassification } from "./model-visibility.js";
import {
  CONVERSATION_RECALL_USED_EVENT,
  splitRecallCitations,
  withoutPendingRecallCitation,
} from "./recall-citations.js";
import { recentSteps, roundNeedsRecords, roundProgress } from "./round-progress.js";
import {
  isOwnerTellCall,
  OWNER_TELL_TOOL_NAME,
  RESULTS_NOT_TOLD,
  saidInMessage,
} from "./run-account.js";
import { runLogTool } from "./run-log-tool.js";
import { threadCommandFingerprint } from "./thread-command-service.js";
import {
  nextThreadExecutionResourceChangeAt,
  readThreadExecutionResources,
} from "./thread-execution-resources.js";
import { projectThreadExecutionState, SAFE_TOOL_REASON_CODES } from "./thread-execution-state.js";
import { isToolPlaceEvent, OWNER_MAC_TITLE_RECORD_NAME } from "./tool-place.js";

function object(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}
function text(value: unknown): string {
  return typeof value === "string"
    ? value.length > 65536
      ? `${value.slice(0, 65500)}\n[… truncated]`
      : value
    : "";
}
function modelRefusal(value: unknown): string {
  const refusal = object(value);
  const httpStatus = refusal["httpStatus"];
  return typeof httpStatus === "number"
    ? JSON.stringify({
        provider: text(refusal["provider"]),
        reason: text(refusal["reason"]),
        httpStatus,
        detail: text(refusal["detail"]),
        defaultAlsoRefused: refusal["defaultAlsoRefused"] === true,
      })
    : "";
}
function oneLine(value: string): string {
  return value
    .replace(/[\p{Cc}\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069]/gu, " ")
    .replace(/\s+/gu, " ")
    .trim();
}

export function modelToolActivity(
  value: unknown,
  toolName: string,
): {
  readonly text: string | null;
  readonly icon: string;
} {
  const {
    [TOOL_ACTIVITY_PARAMETER_NAME]: rawActivity,
    [TOOL_ACTIVITY_ICON_PARAMETER_NAME]: rawIcon,
  } = object(value);
  const text =
    typeof rawActivity === "string"
      ? [...oneLine(rawActivity)].slice(0, PROCESS_ACTIVITY_MAX_LENGTH).join("")
      : "";
  const icon = typeof rawIcon === "string" ? rawIcon.trim() : "";
  return {
    text: text || null,
    icon:
      icon !== PROCESS_ACTIVITY_FALLBACK_ICON &&
      (PROCESS_ACTIVITY_ICONS as readonly string[]).includes(icon)
        ? icon
        : (processStep(toolName, "")?.icon ?? ""),
  };
}

export const APP_ACTION_TOOL_NAME = "app_action";

export type AppFieldTitles = (app: string, tool: string) => Readonly<Record<string, string>>;

function appTitlesOf(
  toolName: string,
  value: unknown,
  titles: AppFieldTitles | undefined,
): Readonly<Record<string, string>> {
  if (!titles || toolName !== APP_ACTION_TOOL_NAME) return {};
  const { app, tool } = object(value);
  return typeof app === "string" && typeof tool === "string" ? titles(app, tool) : {};
}

function toolOutput(
  output: string,
  toolName: string,
  locale: string,
  titles: AppFieldTitles | undefined,
): Pick<ThreadExecutionRecord, "output" | "fields"> {
  let value: unknown;
  if (titles && toolName === APP_ACTION_TOOL_NAME)
    try {
      value = JSON.parse(output);
    } catch {}
  return {
    output,
    fields: stepFields({
      toolName,
      locale,
      part: "output",
      text: output,
      appTitles: appTitlesOf(toolName, value, titles),
    }),
  };
}

export function shownToolActivity(
  value: unknown,
  toolName: string,
  locale: string,
  titles?: AppFieldTitles,
): {
  readonly input: string;
  readonly fields: ThreadExecutionRecord["fields"];
  readonly activity: string;
  readonly activityIcon: string;
  readonly motion: string;
} {
  const {
    [TOOL_ACTIVITY_PARAMETER_NAME]: _activity,
    [TOOL_ACTIVITY_ICON_PARAMETER_NAME]: _icon,
    ...rest
  } = object(value);
  const said = modelToolActivity(value, toolName);
  const step = processStep(toolName, locale, object(value));
  const input = text(
    JSON.stringify(
      value && typeof value === "object" && !Array.isArray(value) ? rest : (value ?? {}),
      null,
      2,
    ),
  );
  return {
    input,
    fields: stepFields({
      toolName,
      locale,
      part: "input",
      text: input,
      appTitles: appTitlesOf(toolName, value, titles),
    }),
    activity: said.text ?? step?.text ?? toolName,
    activityIcon: said.icon,
    motion: step?.motion ?? "",
  };
}

function toldFirstStep(toolName: string, locale: string) {
  const step = processStep(OWNER_TELL_TOOL_NAME, locale);
  return {
    kind: "tool" as const,
    phase: "completed" as const,
    name: toolName,
    activity: step?.text ?? "",
    activityIcon: step?.icon ?? "",
    motion: step?.motion ?? "",
  };
}

function ownTitleOnOwnerMac(value: unknown, toolName: string, locale: string): string | undefined {
  return modelToolActivity(value, toolName).text
    ? undefined
    : processStepOnOwnerMac(toolName, locale, object(value));
}

export const DEVICE_VOICE_TIMING_EVENT = "device.voice_timing";

const LIVE_RECORD_PREFIX = "live:";
const TERMINAL_RUN_STATUSES = new Set(["completed", "failed", "cancelled"]);

export function isLiveExecutionRecord(record: Pick<ThreadExecutionRecord, "id">): boolean {
  return record.id.startsWith(LIVE_RECORD_PREFIX);
}

export function executionToolItemId(toolCallId: string): string {
  return identifier(toolCallId, toolCallId);
}

function identifier(value: unknown, fallback: string, prefix = "tool"): string {
  return typeof value === "string" && value.length > 0
    ? `${prefix}:${threadCommandFingerprint({ value })
        .replace(/[^a-zA-Z0-9]/g, "")
        .slice(-64)}`
    : fallback;
}
function visibleText(value: unknown): string {
  if (!Array.isArray(value)) return "";
  return text(
    value
      .flatMap((item) => {
        const block = object(item);
        return block["type"] === "text" ? [text(block["text"])] : [];
      })
      .join("\n"),
  );
}

export function executionMessageItemId(runId: string, timestamp: unknown): string {
  return `message:${threadCommandFingerprint({ runId, timestamp: timestamp ?? "current" })
    .replace(/[^a-zA-Z0-9]/g, "")
    .slice(-64)}`;
}

function isExecutionChangedDuringRead(error: unknown): boolean {
  return (
    error instanceof ApplicationPortError &&
    (error.message === "THREAD_EXECUTION_CHANGED_DURING_READ" ||
      error.message === "THREAD_EXECUTION_RESOURCES_CHANGED_DURING_READ")
  );
}

export interface ThreadExecutionObservation {
  readonly traceSequence: number;
  readonly checkpointRevision: string | null;
  readonly resourceRevision: string | null;
  readonly resourcesPending: boolean;
  readonly nextChangeAt: string | null;
  readonly liveRevision: number | null;
}

interface ThreadExecutionResourceReader {
  readonly readInventory: (input: {
    ownerId: string;
    agentId: string;
    runId: string;
  }) => Promise<SandboxExecutionRunInventory>;
  readonly now: () => string;
  readonly digest: (bytes: Uint8Array) => string;
}

const STATE_RECORD_CACHE_RUNS = 200;
const FINISHED_ROUNDS_KEPT = 5000;
const TRACE_PAGE = 1000;
const STEPS_KEPT = 3;

type RoundRun = Pick<ThreadRunSummaryRecord, "runId" | "revision" | "status" | "background">;

function keepLatest<TValue>(
  kept: Map<string, TValue>,
  key: string,
  value: TValue,
  limit: number,
): void {
  kept.delete(key);
  kept.set(key, value);
  for (const oldest of kept.keys()) {
    if (kept.size <= limit) break;
    kept.delete(oldest);
  }
}

function latestSteps(records: readonly ThreadExecutionRecord[]): ThreadExecutionRecord[] {
  const firstSeen = new Map<string, number>();
  for (const { kind, itemId, sequence } of records)
    if (kind === "tool" && !firstSeen.has(itemId)) firstSeen.set(itemId, sequence);
  const from = [...firstSeen.values()].at(-STEPS_KEPT) ?? 0;
  return records
    .filter(
      ({ kind, name, sequence }) =>
        name === "runtime.failed" || (kind !== "message" && sequence >= from),
    )
    .map((record) => ({ ...record, output: "" }));
}

export const TOOL_IMAGE_RECORD_NAME = "runtime.tool_image";

export class ThreadExecutionProjection {
  private readonly stateRecords = new Map<
    string,
    { readonly sequence: number; readonly records: readonly ThreadExecutionRecord[] }
  >();
  private readonly latest = new Map<
    string,
    {
      readonly sequence: number;
      readonly records: readonly ThreadExecutionRecord[];
    }
  >();
  private readonly finished = new Map<
    string,
    { readonly revision: number; readonly progress: ThreadRoundProgress }
  >();
  private readonly dependencies: {
    readonly threads: ThreadRepositoryPort;
    readonly trace: TraceStorePort;
    readonly payloads: (ownerId: string, agentId: string) => PayloadStorePort;
    readonly protector: PayloadProtectorPort;
    readonly resources?: ThreadExecutionResourceReader;
    readonly checkpoints?: Pick<RunCheckpointStore, "read">;
    readonly memories?: Pick<ProductMemoryStatePort, "readMany">;
    readonly live?: Pick<ExecutionLiveFeed, "toolProgressOf">;
    readonly appFieldTitles?: AppFieldTitles;
  };
  constructor(dependencies: {
    readonly threads: ThreadRepositoryPort;
    readonly trace: TraceStorePort;
    readonly payloads: (ownerId: string, agentId: string) => PayloadStorePort;
    readonly protector: PayloadProtectorPort;
    readonly resources?: ThreadExecutionResourceReader;
    readonly checkpoints?: Pick<RunCheckpointStore, "read">;
    readonly memories?: Pick<ProductMemoryStatePort, "readMany">;
    readonly live?: Pick<ExecutionLiveFeed, "toolProgressOf">;
    readonly appFieldTitles?: AppFieldTitles;
  }) {
    this.dependencies = dependencies;
  }

  async read(input: {
    ownerId: string;
    agentId: string;
    threadId: string;
    runId: string;
    afterSequence: number;
    limit: number;
  }) {
    const ownerId = createOwnerId(input.ownerId),
      agentId = createAgentId(input.agentId),
      threadId = createThreadId(input.threadId),
      runId = createRunId(input.runId);
    const thread = await this.dependencies.threads.read(ownerId, agentId, threadId);
    const runs = await this.dependencies.threads.listRuns(ownerId, agentId, threadId);
    if (
      !thread ||
      !["active", "archived"].includes(thread.status) ||
      !runs.some((run) => run.runId === runId)
    )
      throw new ApplicationPortError(PORT_ERROR_CODES.NOT_FOUND, "THREAD_EXECUTION_NOT_FOUND");
    return this.readRecords({ ...input, answerLocale: thread.answerLocale, runs });
  }

  private async readRecords(input: {
    ownerId: string;
    agentId: string;
    threadId: string;
    runId: string;
    afterSequence: number;
    limit: number;
    answerLocale: string;
    runs: readonly Pick<ThreadRunSummaryRecord, "runId" | "status">[];
  }) {
    const ownerId = createOwnerId(input.ownerId),
      agentId = createAgentId(input.agentId),
      threadId = createThreadId(input.threadId),
      runId = createRunId(input.runId);
    const { runs, answerLocale } = input;
    const events = await this.dependencies.trace.readRun(runId, input.afterSequence, input.limit);
    const records: ThreadExecutionRecord[] = [];
    const titles = this.dependencies.appFieldTitles;
    for (const event of events) {
      if (
        event.ownerId !== ownerId ||
        event.agentId !== agentId ||
        event.threadId !== threadId ||
        event.runId !== runId
      )
        throw new ApplicationPortError(
          PORT_ERROR_CODES.NOT_AUTHORITATIVE,
          "THREAD_EXECUTION_SCOPE_MISMATCH",
        );
      if (
        !event.eventType.startsWith("runtime.") &&
        ![
          "memory.query",
          "memory.candidates",
          "memory.selection",
          "context.formed",
          CONVERSATION_RECALL_USED_EVENT,
          DEVICE_VOICE_TIMING_EVENT,
        ].includes(event.eventType)
      )
        continue;
      const base = {
        id: event.id,
        sequence: event.sequence,
        itemId: event.id,
        kind: "status" as const,
        phase: "unavailable" as const,
        name: event.eventType,
        text: "",
        input: "",
        output: "",
        activity: "",
        activityIcon: "",
        fields: [],
        motion: "",
        occurredAt: event.occurredAt,
      };
      if (
        event.actorId === "automatic-review-control-plane" &&
        event.payloadRef === null &&
        event.causationId &&
        ["started", "approved", "denied", "human", "alternative"].some(
          (stage) => event.eventType === `runtime.authorization_review.${stage}`,
        )
      ) {
        records.push({
          ...base,
          itemId: identifier(event.causationId, event.id, "review"),
          phase: "updated",
        });
        continue;
      }
      if (isToolPlaceEvent(event.eventType) && event.causationId) {
        records.push({
          ...base,
          itemId: executionToolItemId(event.causationId),
          phase: "updated",
        });
        continue;
      }
      try {
        const envelope = object(await this.readPayload(event, event.payloadRef));
        const broughtMemories =
          event.eventType === "memory.selection"
            ? envelope["selected"]
            : event.eventType === "context.formed"
              ? envelope["ownerProfile"]
              : undefined;
        if (Array.isArray(broughtMemories)) {
          const memoryIds = broughtMemories.flatMap((item) => {
            const entry = object(item);
            const ids = event.eventType === "memory.selection" ? [entry["id"]] : entry["memoryIds"];
            return Array.isArray(ids)
              ? ids.filter((id): id is string => typeof id === "string" && id.length > 0)
              : [];
          });
          records.push({
            ...base,
            phase: "completed",
            text: String(memoryIds.length),
            output: await this.memoryLines(event, memoryIds),
          });
        } else if (event.eventType === CONVERSATION_RECALL_USED_EVENT) {
          const turns = recalledConversationTurns(envelope);
          if (turns.length > 0)
            records.push({
              ...base,
              id: `${event.id}:conversations`,
              itemId: `${event.id}:conversations`,
              phase: "completed",
              name: "conversation.recall",
              text: String(turns.length),
              output: turns
                .map(({ day, conversationId, sequence, preview, files }) =>
                  JSON.stringify({ day, conversationId, sequence, preview, files }),
                )
                .join("\n"),
            });
        } else if (event.eventType === DEVICE_VOICE_TIMING_EVENT) {
          records.push({ ...base, phase: "updated", text: JSON.stringify(envelope) });
        } else if (
          [
            "memory.query",
            "memory.candidates",
            "memory.selection",
            "context.formed",
            "runtime.turn_started",
          ].includes(event.eventType)
        ) {
          records.push({ ...base, phase: "updated" });
        } else if (
          event.eventType === "runtime.message" &&
          envelope["role"] === "toolResult" &&
          envelope["phase"] === "ended" &&
          typeof envelope["toolCallId"] === "string"
        ) {
          const result = object(
            redactObservation(await this.readRunPayload(event, envelope["payloadRef"])),
          );
          const judged = toolResultOutcome({
            result: { details: result["details"] },
            isError: result["isError"],
          });
          const itemId = identifier(envelope["toolCallId"], event.id);
          if (result["toolName"] === OWNER_TELL_TOOL_NAME) continue;
          if (judged.errorCode === RESULTS_NOT_TOLD) {
            records.push({
              ...base,
              itemId,
              ...toldFirstStep(text(result["toolName"]), answerLocale),
            });
            continue;
          }
          if (judged.outcome === "unresolved" || judged.outcome === "not_dispatched")
            records.push({
              ...base,
              id: `${event.id}:outcome`,
              itemId,
              kind: "status",
              phase: "updated",
              name: `runtime.tool_outcome.${judged.outcome}`,
            });
          if (judged.productOutcome === "failed" && SAFE_TOOL_REASON_CODES.has(judged.errorCode))
            records.push({
              ...base,
              id: `${event.id}:reason`,
              itemId,
              kind: "status",
              phase: "updated",
              name: `runtime.tool_reason.${judged.errorCode}`,
            });
          records.push({
            ...base,
            itemId,
            kind: "tool",
            phase: judged.outcome === "succeeded" ? "completed" : "failed",
            name: text(result["toolName"]),
            ...toolOutput(
              text(visibleText(result["content"])),
              text(result["toolName"]),
              answerLocale,
              titles,
            ),
            occurredAt: text(envelope["toolEndedAt"]) || base.occurredAt,
          });
        } else if (event.eventType === "runtime.message" && envelope["role"] === "assistant") {
          const stored =
            envelope["progress"] !== undefined
              ? object(envelope["progress"])
              : object(redactObservation(await this.readRunPayload(event, envelope["payloadRef"])));
          const message =
            typeof envelope["servedModel"] === "string"
              ? { ...stored, servedModel: envelope["servedModel"] }
              : stored;
          records.push({
            ...base,
            itemId: executionMessageItemId(runId, message["timestamp"]),
            kind: "message",
            phase:
              envelope["phase"] !== "ended"
                ? "updated"
                : message["stopReason"] === "error"
                  ? "failed"
                  : message["stopReason"] === "aborted"
                    ? "stopped"
                    : "completed",
            name: text(message["model"]),
            text:
              envelope["unshown"] === true
                ? ""
                : text(
                    envelope["phase"] === "ended"
                      ? splitRecallCitations(saidInMessage(message["content"])).answer
                      : withoutPendingRecallCitation(saidInMessage(message["content"])),
                  ),
          });
          const content = Array.isArray(message["content"]) ? message["content"] : [];
          if (envelope["phase"] === "ended") {
            for (const [index, part] of content.entries()) {
              const call = object(part);
              if (
                call["type"] !== "toolCall" ||
                typeof call["id"] !== "string" ||
                isOwnerTellCall(call)
              )
                continue;
              records.push({
                ...base,
                id: `${event.id}:call:${index}`,
                itemId: identifier(call["id"], event.id),
                kind: "tool",
                phase: "updated",
                name: text(call["name"]),
                ...shownToolActivity(call["arguments"], text(call["name"]), answerLocale, titles),
              });
            }
          } else {
            for (const [index, part] of content.entries()) {
              const call = object(part);
              const streaming = object(call["streaming"]);
              if (
                call["type"] !== "toolCall" ||
                typeof call["id"] !== "string" ||
                isOwnerTellCall(call) ||
                !(
                  Number.isSafeInteger(streaming["bytes"]) ||
                  Number.isSafeInteger(streaming["lines"])
                )
              )
                continue;
              const itemId = identifier(call["id"], event.id);
              records.push({
                ...base,
                id: `${event.id}:call:${index}`,
                itemId,
                kind: "tool",
                phase: "updated",
                name: text(call["name"]),
                ...shownToolActivity(call["arguments"], text(call["name"]), answerLocale, titles),
              });
              records.push({
                ...base,
                id: `${event.id}:writing:${index}`,
                itemId,
                kind: "status",
                phase: "updated",
                name: "runtime.tool_call.writing",
                text: Number.isSafeInteger(streaming["bytes"]) ? String(streaming["bytes"]) : "",
              });
            }
          }
          const boundary = object(message["thinkingBoundary"]);
          if (
            ["started", "ended"].includes(String(boundary["phase"])) &&
            Number.isSafeInteger(boundary["contentIndex"])
          ) {
            records.push({
              ...base,
              id: `${event.id}:thinking`,
              itemId: `thinking:${threadCommandFingerprint({
                runId,
                timestamp: message["timestamp"],
                index: boundary["contentIndex"],
              })
                .replace(/[^a-zA-Z0-9]/g, "")
                .slice(-64)}`,
              phase: "updated",
              name: `runtime.thinking.${String(boundary["phase"])}`,
            });
          }
          const output = object(message["outputBoundary"]);
          if (
            ["text", "toolCall"].includes(String(output["kind"])) &&
            Number.isSafeInteger(output["contentIndex"])
          ) {
            records.push({
              ...base,
              id: `${event.id}:output`,
              itemId: `output:${threadCommandFingerprint({
                runId,
                timestamp: message["timestamp"],
                index: output["contentIndex"],
              })
                .replace(/[^a-zA-Z0-9]/g, "")
                .slice(-64)}`,
              phase: "updated",
              name:
                output["kind"] === "text" ? "runtime.text.started" : "runtime.tool_call.started",
            });
          }
          const usage = object(message["usage"]);
          if (envelope["phase"] === "ended" && Object.keys(usage).length) {
            const count = (value: unknown) =>
              Number.isSafeInteger(value) && Number(value) >= 0 ? Number(value) : 0;
            const cost = Number(object(usage["cost"])["total"]);
            records.push({
              ...base,
              id: `${event.id}:usage`,
              phase: "updated",
              name: "runtime.usage",
              text: JSON.stringify({
                input: count(usage["input"]),
                output: count(usage["output"]),
                cacheRead: count(usage["cacheRead"]),
                cacheWrite: count(usage["cacheWrite"]),
                reasoning: count(usage["reasoning"]),
                ...(typeof message["servedModel"] === "string" &&
                message["servedModel"].length <= 160
                  ? { servedModel: message["servedModel"] }
                  : {}),
                costUsd: Number.isFinite(cost) && cost >= 0 ? cost : 0,
              }),
            });
          }
          const activity = object(content.at(-1))["type"];
          if (["thinking", "text", "toolCall"].includes(String(activity))) {
            records.push({
              ...base,
              id: `${event.id}:activity`,
              phase: "updated",
              name: `runtime.activity.${String(activity)}`,
              text: content.some((part) => object(part)["type"] === "thinking")
                ? "thinking_observed"
                : "",
            });
          }
        } else if (
          event.eventType === "runtime.tool_intent" ||
          event.eventType === "runtime.tool_result"
        ) {
          const ended = event.eventType === "runtime.tool_result";
          const tool = await runLogTool(envelope, (ref) => this.readRunPayload(event, ref), {
            ended,
            arguments: !ended,
          });
          if (!tool) throw new Error("DISPLAY_PAYLOAD_UNAVAILABLE");
          const judged = tool.outcome ?? toolResultOutcome({});
          const productError = judged.errorCode;
          const productOutcome = judged.productOutcome;
          const failed = judged.outcome !== "succeeded";
          if (tool.toolName === OWNER_TELL_TOOL_NAME) continue;
          if (ended && productError === RESULTS_NOT_TOLD) {
            records.push({
              ...base,
              itemId: identifier(tool.toolCallId, event.id),
              ...toldFirstStep(tool.toolName, answerLocale),
            });
            continue;
          }
          const lifecycle = !ended
            ? "preparing"
            : judged.outcome === "unresolved" || judged.outcome === "not_dispatched"
              ? judged.outcome
              : null;
          if (lifecycle)
            records.push({
              ...base,
              id: `${event.id}:outcome`,
              itemId: identifier(tool.toolCallId, event.id),
              kind: "status",
              phase: "updated",
              name: `runtime.tool_outcome.${lifecycle}`,
            });
          if (ended && productOutcome === "failed" && SAFE_TOOL_REASON_CODES.has(productError))
            records.push({
              ...base,
              id: `${event.id}:reason`,
              itemId: identifier(tool.toolCallId, event.id),
              kind: "status",
              phase: "updated",
              name: `runtime.tool_reason.${productError}`,
            });
          if (ended && judged.execution) {
            for (const [phase, at] of [
              ["started", judged.execution.startedAt],
              ["ended", judged.execution.endedAt],
            ] as const)
              records.push({
                ...base,
                id: `${event.id}:execution:${phase}`,
                itemId: identifier(tool.toolCallId, event.id),
                phase: "updated",
                name: `runtime.tool_execution.${phase}`,
                occurredAt: at,
              });
          }
          if (ended && judged.displayImageRef)
            records.push({
              ...base,
              id: `${event.id}:image`,
              itemId: identifier(tool["toolCallId"], event.id),
              kind: "status",
              phase: "updated",
              name: TOOL_IMAGE_RECORD_NAME,
            });
          const titleOnOwnerMac = ended
            ? undefined
            : ownTitleOnOwnerMac(tool.arguments, tool.toolName, answerLocale);
          if (titleOnOwnerMac)
            records.push({
              ...base,
              id: `${event.id}:title:mac`,
              itemId: identifier(tool.toolCallId, event.id),
              phase: "updated",
              name: OWNER_MAC_TITLE_RECORD_NAME,
              text: titleOnOwnerMac,
            });
          records.push({
            ...base,
            itemId: identifier(tool.toolCallId, event.id),
            kind: "tool",
            phase: ended ? (failed ? "failed" : "completed") : "started",
            name: tool.toolName || text(envelope["capabilityRef"]),
            ...(ended
              ? {}
              : shownToolActivity(
                  tool.arguments,
                  tool.toolName || text(envelope["capabilityRef"]),
                  answerLocale,
                  titles,
                )),
          });
        } else if (event.eventType === "runtime.model_substituted") {
          const httpStatus = envelope["httpStatus"];
          records.push({
            ...base,
            phase: "updated",
            text: JSON.stringify({
              chosenModelRef: text(envelope["chosenModelRef"]),
              chosenModelName: text(envelope["chosenModelName"]),
              modelRef: text(envelope["modelRef"]),
              modelName: text(envelope["modelName"]),
              provider: text(envelope["provider"]),
              reason: text(envelope["reason"]),
              httpStatus: typeof httpStatus === "number" ? httpStatus : 0,
            }),
          });
        } else if (
          [
            "runtime.model_started",
            "runtime.suspended",
            "runtime.completed",
            "runtime.failed",
            "runtime.cancelled",
            "runtime.result_unknown",
          ].includes(event.eventType)
        ) {
          const phase =
            event.eventType === "runtime.model_started"
              ? "started"
              : event.eventType === "runtime.suspended"
                ? "waiting"
                : event.eventType === "runtime.completed"
                  ? "completed"
                  : event.eventType === "runtime.cancelled"
                    ? "stopped"
                    : "failed";
          records.push({
            ...base,
            phase,
            ...(phase === "started"
              ? {
                  name: text(envelope["modelRef"]) || base.name,
                  text: text(envelope["thinkingLevel"]),
                }
              : event.eventType === "runtime.failed"
                ? {
                    text: [
                      "PI_MODEL_RATE_LIMITED",
                      "PI_MODEL_AUTH_FAILED",
                      "PI_MODEL_KEY_REJECTED",
                      "PI_MODEL_REFUSED",
                      "PI_MODEL_GONE",
                      "PI_MODEL_UNAVAILABLE",
                      "PI_MODEL_QUOTA_EXCEEDED",
                      "PI_CONTEXT_WINDOW_EXHAUSTED",
                      "PI_MODEL_ERROR",
                      "PI_MODEL_STREAM_CUT",
                      "PI_MODEL_UNREACHABLE",
                      "PI_TOOL_LOOP_DETECTED",
                      "PI_FINAL_ANSWER_EMPTY",
                      "PI_FINAL_ANSWER_INCOMPLETE",
                    ].includes(text(envelope["errorCode"]))
                      ? text(envelope["errorCode"])
                      : "RUNTIME_EXECUTION_FAILED",
                    output: modelRefusal(envelope["refusal"]),
                  }
                : {}),
          });
        }
      } catch {
        records.push(base);
      }
    }
    const run = runs.find((candidate) => candidate.runId === runId);
    const progress =
      events.length < input.limit && run && !TERMINAL_RUN_STATUSES.has(run.status)
        ? this.dependencies.live?.toolProgressOf(runId)
        : null;
    const liveSequence = Math.max(input.afterSequence, events.at(-1)?.sequence ?? 0);
    if (progress && liveSequence > 0) {
      const sequence = liveSequence;
      for (const call of progress.calls) {
        const itemId = identifier(call.id, call.id);
        const live = {
          sequence,
          itemId,
          input: "",
          output: "",
          activity: "",
          activityIcon: "",
          fields: [],
          motion: "",
          occurredAt: progress.emittedAt,
        };
        records.push({
          ...live,
          id: `${LIVE_RECORD_PREFIX}${itemId}:call`,
          kind: "tool",
          phase: "updated",
          name: call.name,
          text: "",
          ...shownToolActivity(call.arguments, call.name, answerLocale, titles),
        });
        records.push({
          ...live,
          id: `${LIVE_RECORD_PREFIX}${itemId}:writing`,
          kind: "status",
          phase: "updated",
          name: "runtime.tool_call.writing",
          text: String(call.bytes),
        });
      }
    }
    return {
      records,
      nextSequence: events.length === input.limit ? (events.at(-1)?.sequence ?? null) : null,
    };
  }

  async progress(input: {
    ownerId: string;
    agentId: string;
    threadId: string;
    answerLocale: string;
    runs: readonly RoundRun[];
  }): Promise<ReadonlyMap<string, ThreadRoundProgress>> {
    const found = new Map<string, ThreadRoundProgress>();
    const moving: RoundRun[] = [];
    for (const run of input.runs) {
      const over = this.finished.get(run.runId);
      if (over?.revision === run.revision) found.set(run.runId, over.progress);
      else moving.push(run);
    }
    if (moving.length === 0) return found;
    const ownerId = createOwnerId(input.ownerId),
      agentId = createAgentId(input.agentId);
    const facts = new Map(
      (
        await this.dependencies.threads.readRoundFacts({
          ownerId,
          agentId,
          runIds: moving.map(({ runId }) => runId),
        })
      ).map((fact) => [fact.runId, fact]),
    );
    for (const run of moving) {
      const fact = facts.get(run.runId);
      if (!fact) continue;
      const records = roundNeedsRecords(run, fact) ? await this.latestRecords(input, run) : [];
      const progress = roundProgress(run, fact, records, input.answerLocale);
      found.set(run.runId, progress);
      if (TERMINAL_RUN_STATUSES.has(run.status))
        keepLatest(
          this.finished,
          run.runId,
          { revision: run.revision, progress },
          FINISHED_ROUNDS_KEPT,
        );
    }
    return found;
  }

  async recentSteps(input: {
    readonly ownerId: RoundFactsQuery["ownerId"];
    readonly agentId: RoundFactsQuery["agentId"];
    readonly threadId: string;
    readonly answerLocale: string;
    readonly run: RoundRun;
  }): Promise<readonly string[]> {
    const { ownerId, agentId, answerLocale, run } = input;
    const [facts] = await this.dependencies.threads.readRoundFacts({
      ownerId,
      agentId,
      runIds: [run.runId],
    });
    return facts ? recentSteps(facts, await this.latestRecords(input, run), answerLocale) : [];
  }

  private async latestRecords(
    scope: { ownerId: string; agentId: string; threadId: string; answerLocale: string },
    run: Pick<ThreadRunSummaryRecord, "runId" | "status">,
  ): Promise<readonly ThreadExecutionRecord[]> {
    const kept = this.latest.get(run.runId);
    let after = kept?.sequence ?? (await this.latestStepsStart(run));
    let records = [...(kept?.records ?? [])];
    let live: ThreadExecutionRecord[] = [];
    for (;;) {
      const page = await this.readRecords({
        ...scope,
        runId: run.runId,
        afterSequence: after,
        limit: TRACE_PAGE,
        runs: [run],
      });
      const settled = page.records.filter((record) => !isLiveExecutionRecord(record));
      live = page.records.filter(isLiveExecutionRecord);
      records.push(...settled);
      after = page.nextSequence ?? Math.max(after, settled.at(-1)?.sequence ?? 0);
      if (page.nextSequence === null) break;
    }
    records = latestSteps(records);
    keepLatest(this.latest, run.runId, { sequence: after, records }, STATE_RECORD_CACHE_RUNS);
    return [...records, ...live];
  }

  private async latestStepsStart(
    run: Pick<ThreadRunSummaryRecord, "runId" | "status">,
  ): Promise<number> {
    const wanted = run.status === "failed" ? "runtime.failed" : "runtime.tool_intent";
    const seen: number[] = [];
    let after = 0;
    for (;;) {
      const events = await this.dependencies.trace.readRun(run.runId, after, TRACE_PAGE);
      for (const event of events) if (event.eventType === wanted) seen.push(event.sequence);
      const last = events.at(-1)?.sequence;
      if (last === undefined || last <= after) break;
      after = last;
      if (events.length < TRACE_PAGE) break;
    }
    const start =
      seen.at(-STEPS_KEPT) ?? (wanted === "runtime.failed" ? (seen[0] ?? after + 1) : 1);
    return start - 1;
  }

  async readState(input: {
    ownerId: string;
    agentId: string;
    threadId: string;
    runId: string;
    canCancelRun: boolean;
  }) {
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        return await this.readConsistentState(input);
      } catch (error) {
        if (attempt === 3 || !isExecutionChangedDuringRead(error)) throw error;
      }
    }
    throw new ApplicationPortError(
      PORT_ERROR_CODES.NOT_AUTHORITATIVE,
      "THREAD_EXECUTION_CHANGED_DURING_READ",
    );
  }

  async observeRun(input: {
    ownerId: string;
    agentId: string;
    threadId: string;
    runId: string;
    afterSequence: number;
    readTrace?: boolean;
    known: { readonly resourceRevision: string | null; readonly resourcesPending: boolean } | null;
  }): Promise<ThreadExecutionObservation> {
    const ownerId = createOwnerId(input.ownerId),
      agentId = createAgentId(input.agentId),
      threadId = createThreadId(input.threadId),
      runId = createRunId(input.runId);
    let traceSequence = input.afterSequence;
    for (let pageNumber = 0; input.readTrace !== false && pageNumber < 100; pageNumber++) {
      const events = await this.dependencies.trace.readRun(runId, traceSequence, 1000);
      for (const event of events) {
        if (
          event.ownerId !== ownerId ||
          event.agentId !== agentId ||
          event.threadId !== threadId ||
          event.runId !== runId
        )
          throw new ApplicationPortError(
            PORT_ERROR_CODES.NOT_AUTHORITATIVE,
            "THREAD_EXECUTION_SCOPE_MISMATCH",
          );
        if (event.sequence <= traceSequence)
          throw new ApplicationPortError(
            PORT_ERROR_CODES.NOT_AUTHORITATIVE,
            "THREAD_EXECUTION_PAGE_NOT_ADVANCING",
          );
        traceSequence = event.sequence;
      }
      if (events.length < 1000) break;
    }
    const checkpoint = await this.dependencies.checkpoints?.read(runId);
    const checkpointRevision = checkpoint ? threadCommandFingerprint(checkpoint) : null;
    const liveRevision = this.dependencies.live?.toolProgressOf(runId)?.revision ?? null;
    const resourceReader = this.dependencies.resources;
    if (!resourceReader)
      return {
        traceSequence,
        checkpointRevision,
        resourceRevision: null,
        resourcesPending: false,
        nextChangeAt: null,
        liveRevision,
      };
    const inventory = await resourceReader.readInventory({ ownerId, agentId, runId });
    const resourceRevision = threadCommandFingerprint(inventory);
    const now = resourceReader.now();
    const resourcesPending =
      input.known && input.known.resourceRevision === resourceRevision
        ? input.known.resourcesPending
        : (
            await readThreadExecutionResources({
              ownerId,
              agentId,
              threadId,
              runId,
              inventory,
              now,
              payloads: this.dependencies.payloads(ownerId, agentId),
              protector: this.dependencies.protector,
              digest: resourceReader.digest,
              itemId: (toolCallId) => identifier(toolCallId, toolCallId),
            })
          ).pendingResources;
    return {
      traceSequence,
      checkpointRevision,
      resourceRevision,
      resourcesPending,
      nextChangeAt: nextThreadExecutionResourceChangeAt(inventory, now),
      liveRevision,
    };
  }

  private async readConsistentState(input: {
    ownerId: string;
    agentId: string;
    threadId: string;
    runId: string;
    canCancelRun: boolean;
  }) {
    const ownerId = createOwnerId(input.ownerId),
      agentId = createAgentId(input.agentId),
      threadId = createThreadId(input.threadId),
      runId = createRunId(input.runId);
    const before = (await this.dependencies.threads.listRuns(ownerId, agentId, threadId)).find(
      (run) => run.runId === runId,
    );
    if (!before)
      throw new ApplicationPortError(PORT_ERROR_CODES.NOT_FOUND, "THREAD_EXECUTION_NOT_FOUND");
    const resourceReader = this.dependencies.resources;
    const inventory = await resourceReader?.readInventory({ ownerId, agentId, runId });
    const resourceRevision = inventory ? threadCommandFingerprint(inventory) : null;
    const cacheKey = JSON.stringify([ownerId, agentId, threadId, runId]);
    const cached = this.stateRecords.get(cacheKey);
    const records: ThreadExecutionRecord[] = [...(cached?.records ?? [])];
    let afterSequence = cached?.sequence ?? 0;
    for (let pageNumber = 0; pageNumber < 100; pageNumber++) {
      const page = await this.read({ ...input, afterSequence, limit: 1000 });
      records.push(...page.records);
      if (page.nextSequence === null) {
        const resources =
          inventory && resourceReader
            ? await readThreadExecutionResources({
                ownerId,
                agentId,
                threadId,
                runId,
                inventory,
                now: resourceReader.now(),
                payloads: this.dependencies.payloads(ownerId, agentId),
                protector: this.dependencies.protector,
                digest: resourceReader.digest,
                itemId: (toolCallId) => identifier(toolCallId, toolCallId),
              })
            : undefined;
        if (
          resourceReader &&
          threadCommandFingerprint(
            await resourceReader.readInventory({ ownerId, agentId, runId }),
          ) !== resourceRevision
        )
          throw new ApplicationPortError(
            PORT_ERROR_CODES.NOT_AUTHORITATIVE,
            "THREAD_EXECUTION_RESOURCES_CHANGED_DURING_READ",
          );
        const checkpoint = await this.dependencies.checkpoints?.read(runId);
        const after = (await this.dependencies.threads.listRuns(ownerId, agentId, threadId)).find(
          (run) => run.runId === runId,
        );
        if (!after || after.revision !== before.revision)
          throw new ApplicationPortError(
            PORT_ERROR_CODES.NOT_AUTHORITATIVE,
            "THREAD_EXECUTION_CHANGED_DURING_READ",
          );
        this.rememberStateRecords(cacheKey, records);
        return projectThreadExecutionState(
          after,
          records,
          input.canCancelRun,
          resources,
          checkpoint?.checkpoint,
          inventory?.sandboxResourcesAbsent === true,
        );
      }
      if (page.nextSequence <= afterSequence)
        throw new ApplicationPortError(
          PORT_ERROR_CODES.NOT_AUTHORITATIVE,
          "THREAD_EXECUTION_PAGE_NOT_ADVANCING",
        );
      afterSequence = page.nextSequence;
    }
    throw new ApplicationPortError(
      PORT_ERROR_CODES.NOT_AUTHORITATIVE,
      "THREAD_EXECUTION_HISTORY_LIMIT",
    );
  }

  private rememberStateRecords(key: string, records: readonly ThreadExecutionRecord[]) {
    const unreadable = records.find((record) => record.phase === "unavailable")?.sequence;
    const settled = records
      .filter((record) => !isLiveExecutionRecord(record))
      .filter((record) => unreadable === undefined || record.sequence < unreadable)
      .map((record) => ({
        ...record,
        text: "",
        input: "",
        output: "",
        activity: "",
        activityIcon: "",
        fields: [],
        motion: "",
      }));
    this.stateRecords.delete(key);
    const sequence = settled.at(-1)?.sequence;
    if (sequence === undefined) return;
    this.stateRecords.set(key, { sequence, records: settled });
    for (const oldest of this.stateRecords.keys()) {
      if (this.stateRecords.size <= STATE_RECORD_CACHE_RUNS) break;
      this.stateRecords.delete(oldest);
    }
  }

  private async memoryLines(event: TraceEvent, memoryIds: readonly string[]): Promise<string> {
    const memories = this.dependencies.memories;
    if (!memories || memoryIds.length === 0) return "";
    const ceiling = classificationRank(event.dataClassification);
    const found = new Map(
      (
        await memories.readMany({
          ownerId: event.ownerId,
          agentId: event.agentId,
          memoryIds: memoryIds.map(createMemoryId),
        })
      ).map((memory) => [memory.id as string, memory]),
    );
    const payloads = this.dependencies.payloads(event.ownerId, event.agentId);
    const lines: string[] = [];
    for (const memoryId of memoryIds) {
      const memory = found.get(memoryId);
      if (
        !memory ||
        !["active", "archived"].includes(memory.status) ||
        classificationRank(memory.dataClassification) > ceiling
      )
        continue;
      const payload = await payloads.get(memory.contentRef);
      if (
        !payload?.contentType.startsWith("text/") ||
        classificationRank(payload.dataClassification) > ceiling
      )
        continue;
      const content = new TextDecoder()
        .decode(
          await this.dependencies.protector.unprotect({
            ownerId: event.ownerId,
            agentId: event.agentId,
            payload,
          }),
        )
        .replace(/\s+/gu, " ")
        .trim();
      if (content) lines.push(`- ${content}`);
    }
    return text(lines.join("\n"));
  }

  private readPayload(event: TraceEvent, ref: unknown): Promise<unknown> {
    return this.readJson(event, ref, (classification) =>
      sameClassification(classification, event.dataClassification),
    );
  }

  async threadVisible(input: {
    ownerId: string;
    agentId: string;
    threadId: string;
  }): Promise<boolean> {
    const thread = await this.dependencies.threads.read(
      createOwnerId(input.ownerId),
      createAgentId(input.agentId),
      createThreadId(input.threadId),
    );
    return (
      thread !== null && thread !== undefined && ["active", "archived"].includes(thread.status)
    );
  }

  async readToolImage(input: {
    ownerId: string;
    agentId: string;
    threadId: string;
    runId: string;
    sequence: number;
  }): Promise<{ readonly bytes: Uint8Array; readonly mediaType: string }> {
    const ownerId = createOwnerId(input.ownerId),
      agentId = createAgentId(input.agentId),
      threadId = createThreadId(input.threadId),
      runId = createRunId(input.runId);
    const missing = () =>
      new ApplicationPortError(PORT_ERROR_CODES.NOT_FOUND, "THREAD_EXECUTION_IMAGE_NOT_FOUND");
    if (!Number.isSafeInteger(input.sequence) || input.sequence < 1) throw missing();
    const thread = await this.dependencies.threads.read(ownerId, agentId, threadId);
    const runs = await this.dependencies.threads.listRuns(ownerId, agentId, threadId);
    if (
      !thread ||
      !["active", "archived"].includes(thread.status) ||
      !runs.some((run) => run.runId === runId)
    )
      throw missing();
    const [event] = await this.dependencies.trace.readRun(runId, input.sequence - 1, 1);
    if (
      !event ||
      event.sequence !== input.sequence ||
      event.eventType !== "runtime.tool_result" ||
      event.ownerId !== ownerId ||
      event.agentId !== agentId
    )
      throw missing();
    const tool = await this.readPayload(event, event.payloadRef)
      .then((envelope) =>
        runLogTool(object(envelope), (ref) => this.readRunPayload(event, ref), {
          ended: true,
          arguments: false,
        }),
      )
      .catch(() => {
        throw missing();
      });
    const ref = tool?.outcome?.displayImageRef;
    if (!ref) throw missing();
    const payload = await this.dependencies.payloads(ownerId, agentId).get(ref);
    if (
      !payload ||
      !(TOOL_DISPLAY_IMAGE_MEDIA_TYPES as readonly string[]).includes(payload.contentType) ||
      !isModelVisible(payload.dataClassification)
    )
      throw missing();
    const bytes = await this.dependencies.protector.unprotect({ ownerId, agentId, payload });
    return Object.freeze({ bytes, mediaType: payload.contentType });
  }

  private readRunPayload(event: TraceEvent, ref: unknown): Promise<unknown> {
    return this.readJson(event, ref, (classification) => isModelVisible(classification));
  }

  private async readJson(
    event: TraceEvent,
    ref: unknown,
    admits: (classification: DataClassification) => boolean,
  ): Promise<unknown> {
    if (typeof ref !== "string") throw new Error("DISPLAY_PAYLOAD_UNAVAILABLE");
    const payload = await this.dependencies.payloads(event.ownerId, event.agentId).get(ref);
    if (
      !payload ||
      payload.contentType !== "application/json" ||
      !admits(storedClassification(payload.dataClassification))
    )
      throw new Error("DISPLAY_PAYLOAD_UNAVAILABLE");
    const bytes = await this.dependencies.protector.unprotect({
      ownerId: event.ownerId,
      agentId: event.agentId,
      payload,
    });
    if (bytes.byteLength > 1024 * 1024) throw new Error("DISPLAY_PAYLOAD_TOO_LARGE");
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  }
}

function recalledConversationTurns(value: unknown): {
  readonly day: string;
  readonly conversationId: string;
  readonly sequence: number;
  readonly preview: string;
  readonly files: readonly ShownMessageFile[];
}[] {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return [];
  const turns = (value as Record<string, unknown>)["turns"];
  if (!Array.isArray(turns)) return [];
  return turns.flatMap((item: unknown) => {
    if (typeof item !== "object" || item === null) return [];
    const turn = item as Record<string, unknown>;
    if (
      typeof turn["day"] !== "string" ||
      typeof turn["conversationId"] !== "string" ||
      !Number.isSafeInteger(turn["sequence"]) ||
      typeof turn["preview"] !== "string"
    )
      return [];
    const shown = shownMessageText(turn["preview"]);
    const stored = Array.isArray(turn["files"])
      ? turn["files"].flatMap((file: unknown) => {
          const entry = file as Record<string, unknown> | null;
          return typeof entry?.["name"] === "string" && typeof entry["kind"] === "string"
            ? [{ name: entry["name"], kind: entry["kind"] }]
            : [];
        })
      : [];
    return [
      {
        day: turn["day"],
        conversationId: turn["conversationId"],
        sequence: turn["sequence"] as number,
        preview: shown.text,
        files: [...stored, ...shown.files],
      },
    ];
  });
}
