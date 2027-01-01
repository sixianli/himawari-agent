import { stableErrorCode, writeServiceDiagnostic } from "@himawari-agent/platform-node";
import type { ProductionHttpCompositionOptions } from "./production-http-composition.js";
import { type ServiceSpeedBook, SLOW_REQUEST_MILLISECONDS } from "./service-speed.js";
import type { TenantContext } from "./tenant-runtime-parts.js";

export interface HttpReportOptionsNeeds {
  readonly speed: ServiceSpeedBook;
}

export function httpReportOptions(tenant: TenantContext, { speed }: HttpReportOptionsNeeds) {
  const { errorOutput } = tenant;
  return {
    onWordsNotJudged: (error: unknown) =>
      writeServiceDiagnostic(errorOutput, {
        component: "agent-service",
        event: "owner_words.not_judged",
        code: stableErrorCode(error),
      }),
    threadDeletionDiagnostic: (event: Record<string, string>) =>
      writeServiceDiagnostic(errorOutput, { component: "agent-service", ...event }),
    onVoiceSight: (callId, tally) =>
      writeServiceDiagnostic(errorOutput, {
        component: "agent-service",
        event: "voice_call.sight",
        callId,
        ...tally,
      }),
    onVoicePhoneCondition: (callId, condition) =>
      writeServiceDiagnostic(errorOutput, {
        component: "agent-service",
        event: "voice_call.phone",
        callId,
        ...condition,
      }),
    onVoiceReport: (callId, report) =>
      writeServiceDiagnostic(errorOutput, {
        component: "agent-service",
        event: "voice_call.ended",
        callId,
        ...report,
        loudestDecibels: report.loudestDecibels ?? "none",
        firstWordsMs: report.firstWordsMs ?? "none",
        answerWaitsMs: report.answerWaitsMs.map(String),
        hungUpAfterMs: report.hungUpAfterMs ?? "none",
      }),
    onVoiceFailure: (stage, callId, error) =>
      writeServiceDiagnostic(errorOutput, {
        component: "agent-service",
        event: "voice_call.failed",
        stage,
        callId: callId ?? "none",
        code: stableErrorCode(error),
      }),
    onRequestFinished: (request) => {
      speed.request(request);
      if (request.refusal !== undefined && request.operation !== undefined)
        writeServiceDiagnostic(errorOutput, {
          component: "agent-service",
          event: "http.refused",
          ...request,
        });
      if (request.totalMs >= SLOW_REQUEST_MILLISECONDS)
        writeServiceDiagnostic(errorOutput, {
          component: "agent-service",
          event: "http.slow_request",
          ...request,
        });
    },
    onClosed: (closed) =>
      writeServiceDiagnostic(errorOutput, {
        component: "agent-service",
        event: "http.closed",
        ...closed,
      }),
    onDeviceAuditFailed: ({ action, targetRef, outcome, error }) =>
      writeServiceDiagnostic(errorOutput, {
        component: "agent-service",
        event: "device.audit_failed",
        action,
        targetRef,
        outcome,
        code: stableErrorCode(error),
      }),
    onDevicePushFailed: (error) =>
      writeServiceDiagnostic(errorOutput, {
        component: "agent-service",
        event: "device-push.failed",
        code: stableErrorCode(error),
      }),
    onDeviceWarning: (warning) =>
      writeServiceDiagnostic(errorOutput, {
        component: "agent-service",
        ...warning,
      }),
    onHomeDiagnostic: (diagnostic) =>
      writeServiceDiagnostic(errorOutput, {
        component: "agent-service",
        ...diagnostic,
      }),
    onPerceptionLimitWarning: (warning) =>
      writeServiceDiagnostic(errorOutput, {
        component: "agent-service",
        ...warning,
      }),
  } satisfies Partial<ProductionHttpCompositionOptions>;
}
