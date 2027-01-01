import { stableErrorCode, writeServiceDiagnostic } from "@himawari-agent/platform-node";
import type { ProductionRunCompositionOptions } from "./production-run-composition.js";
import type { TenantContext } from "./tenant-runtime-parts.js";
import { siteField } from "./tenant-runtime-support.js";

export function runReportOptions(tenant: TenantContext) {
  const { errorOutput } = tenant;
  return {
    onModelAdmissionFailed: (request, failure) =>
      writeServiceDiagnostic(errorOutput, {
        component: "agent-service",
        event: "model.admission_failed",
        runId: request.runId,
        code: failure.code,
        ...(failure.reason === null ? {} : { reason: failure.reason }),
      }),
    onBackgroundRoomNotice: ({ reason, ...counts }) =>
      writeServiceDiagnostic(errorOutput, {
        component: "agent-service",
        event: reason === null ? "runs.room_available" : "runs.waiting_for_room",
        ...(reason === null ? {} : { reason }),
        ...counts,
      }),
    onBackgroundRoomFailure: (error) =>
      writeServiceDiagnostic(errorOutput, {
        component: "agent-service",
        event: "runs.room_unknown",
        code: stableErrorCode(error),
      }),
    onCompactionSummaryRequest: (request, summary) =>
      writeServiceDiagnostic(errorOutput, {
        component: "agent-service",
        event: "compaction.summary_request",
        runId: request.runId,
        sharedHead: summary.sharedHead,
      }),
    onAskedAgainWithRecall: (request) =>
      writeServiceDiagnostic(errorOutput, {
        component: "agent-service",
        event: "model.asked_again_with_recall",
        runId: request.runId,
      }),
    onAskedAhead: (runId, outcome) =>
      writeServiceDiagnostic(errorOutput, {
        component: "agent-service",
        event: "voice-call.asked_ahead",
        runId,
        ...outcome,
      }),
    onCallWrittenInThought: (request) =>
      writeServiceDiagnostic(errorOutput, {
        component: "agent-service",
        event: "model.call_written_in_thought",
        runId: request.runId,
      }),
    onWentRoundInCircles: (request, { characters, again }) =>
      writeServiceDiagnostic(errorOutput, {
        component: "agent-service",
        event: "model.went_round_in_circles",
        runId: request.runId,
        modelRef: request.modelRef,
        characters,
        again,
      }),
    onModelStreamResent: (request, failure) =>
      writeServiceDiagnostic(errorOutput, {
        component: "agent-service",
        event: "model.stream_resent",
        runId: request.runId,
        code: failure.code,
        message: failure.message,
      }),
    onModelStreamFailed: (request, failure) =>
      writeServiceDiagnostic(errorOutput, {
        component: "agent-service",
        event: "model.stream_failed",
        runId: request.runId,
        code: failure.code,
        message: failure.message,
      }),
    onAnswerPlaceFailure: (error) =>
      writeServiceDiagnostic(errorOutput, {
        component: "agent-service",
        event: "run.answer_place_failed",
        code: stableErrorCode(error),
      }),
    onEndingWordsFailure: (runId, error) =>
      writeServiceDiagnostic(errorOutput, {
        component: "agent-service",
        event: "run.ending_words_failed",
        runId,
        code: stableErrorCode(error),
      }),
    onBackgroundFailure: (runId, error) =>
      writeServiceDiagnostic(errorOutput, {
        component: "agent-service",
        event: "background-command.finish_failed",
        runId,
        code: stableErrorCode(error),
      }),
    onRunTiming: (diagnostic) =>
      writeServiceDiagnostic(errorOutput, {
        component: "agent-service",
        event: "run.timing",
        ...diagnostic,
      }),
    onIdleCompaction: (observation) =>
      writeServiceDiagnostic(errorOutput, {
        component: "agent-service",
        event: "compaction.idle",
        ...observation,
      }),
    onCacheKeepaliveFailure: (error) =>
      writeServiceDiagnostic(errorOutput, {
        component: "agent-service",
        event: "cache-keepalive.failed",
        code: stableErrorCode(error),
        ...siteField(error),
      }),
    onTitleFailure: (error) =>
      writeServiceDiagnostic(errorOutput, {
        component: "agent-service",
        event: "thread-title.failed",
        code: stableErrorCode(error),
        ...siteField(error),
      }),
  } satisfies Partial<ProductionRunCompositionOptions>;
}
