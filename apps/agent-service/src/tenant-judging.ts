import type { AuthorityFence, ProductAuthorityFence } from "@himawari-agent/application";
import {
  RuntimeHealthModel,
  stableErrorCode,
  writeServiceDiagnostic,
} from "@himawari-agent/platform-node";
import { JUDGMENT_DEPENDENCY, JudgmentMonitor } from "./judgment-monitor.js";
import type { LiveCalls } from "./live-calls.js";
import {
  connectedPlanUsage,
  type PlanLimit,
  PlanUsageBrake,
  usedByWindow,
} from "./plan-usage-brake.js";
import { MEMORY_BACKGROUND_DEPENDENCY } from "./production-memory-background-status.js";
import type { ProductionConfiguredModelComposition } from "./production-model-composition.js";
import { ProductionOvertakenWords } from "./production-overtaken-words.js";
import { type CancelRun, cancellingWithCards } from "./production-waiting-cards.js";
import type { TenantContext } from "./tenant-runtime-parts.js";

export interface JudgingNeeds {
  readonly authority: ProductAuthorityFence;
  readonly liveCalls: LiveCalls;
  readonly authorityLease: AuthorityFence;
  readonly modelComposition: ProductionConfiguredModelComposition;
}

export function startJudging(
  tenant: TenantContext,
  { authority, liveCalls, authorityLease, modelComposition }: JudgingNeeds,
) {
  const {
    parts,
    configuration,
    authorityLifecycle,
    repository,
    clock,
    errorOutput,
    sources,
    lifecycle,
  } = tenant;
  const stopRun: CancelRun = async (input) => {
    if (!parts.runs) throw new Error("RUN_COORDINATOR_UNAVAILABLE");
    if (await parts.runs.background?.cancel(input.runId)) return;
    await parts.runs.coordinator.cancel({
      ownerId: configuration.ownerId,
      agentId: configuration.agentId,
      runId: input.runId,
      authority: authorityLifecycle.authorityLease(),
      command: input.command,
      reasonCode: "OWNER_REQUESTED_STOP",
      ...(input.leavesNoWords ? { leavesNoWords: true as const } : {}),
    });
    parts.browser?.approvalOver(input.runId);
  };
  const overtakenWords = new ProductionOvertakenWords({
    ownerId: configuration.ownerId,
    agentId: configuration.agentId,
    threads: repository.threadRepository(),
    runs: repository.runLifecycle(configuration.ownerId, configuration.agentId, authority),
    calls: liveCalls,
    cancelRun: cancellingWithCards(
      {
        ownerId: configuration.ownerId,
        agentId: configuration.agentId,
        approvals: repository.authorizationStore(),
        clock,
      },
      stopRun,
    ),
    clock,
    onFailure: (error) =>
      writeServiceDiagnostic(errorOutput, {
        component: "agent-service",
        event: "owner_words.not_taken_back",
        code: stableErrorCode(error),
      }),
  });
  const artifacts = repository.runPayloadArtifactPort(
    configuration.ownerId,
    configuration.agentId,
    { product: authority, lease: authorityLease },
  );
  const judgments = configuration.runPolicy?.judgments;
  const health = new RuntimeHealthModel({
    publicMode: true,
    additionalRequired: ["run-dispatch", "memory-consumer"],
    additionalOptional: [MEMORY_BACKGROUND_DEPENDENCY, ...(judgments ? [JUDGMENT_DEPENDENCY] : [])],
  });
  parts.health = health;
  const judgmentMonitor = judgments
    ? new JudgmentMonitor((observed) => health?.observe(observed))
    : undefined;
  const judge = judgments
    ? modelComposition.composition.judge?.(judgments, (kind, failure, askedAt, sentAt) => {
        judgmentMonitor?.record(kind, failure, askedAt);
        if (failure)
          writeServiceDiagnostic(errorOutput, {
            component: "agent-service",
            event: "judgment.unanswered",
            kind,
            code: failure.message,
            ...(sentAt === null ? {} : { sentAfterMs: Math.round(sentAt - askedAt) }),
          });
      })
    : undefined;
  const brakeFor = (event: string, limit: PlanLimit) => {
    const brake = new PlanUsageBrake({
      limit,
      read: connectedPlanUsage({
        configuration,
        provider: limit.provider,
        resolveSecret: (secretRef, secretVersion) =>
          sources.provider.resolve(secretRef, secretVersion),
      }),
      onChange: (state) =>
        writeServiceDiagnostic(errorOutput, {
          component: "agent-service",
          event,
          state: state.on ? state.reason : "off",
          stopAtPercent: limit.stopAtPercent,
          accounts: state.accounts.length,
          ...usedByWindow(state.accounts),
        }),
    });
    brake.start();
    return brake;
  };
  const pickPlan = judge?.settings("recallPick")?.plan;
  let planBrake: PlanUsageBrake | undefined;
  if (pickPlan) planBrake = brakeFor("recall-pick.plan_brake", pickPlan);
  const fastCalls = configuration.voiceCall?.fastWhilePlanLasts;
  let callBrake: PlanUsageBrake | undefined;
  if (fastCalls) callBrake = brakeFor("voice-call.plan_brake", fastCalls);
  lifecycle.register({
    name: "plan-usage-brake",
    stopAccepting: () => {
      planBrake?.stop();
      callBrake?.stop();
    },
    close: () => undefined,
  });
  return { judge, stopRun, artifacts, health, planBrake, callBrake, overtakenWords };
}
