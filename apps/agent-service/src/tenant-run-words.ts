import {
  type ConfiguredCompletionsGenerationModelDescriptor,
  type JudgmentPort,
  RecallUseJudgment,
  type RunAccountReader,
  type RunExecutionSourcePort,
} from "@himawari-agent/application";
import { stableErrorCode, writeServiceDiagnostic } from "@himawari-agent/platform-node";
import type { InboxRunRegistry } from "./production-inbox-delivery.js";
import type { ProductionConfiguredModelComposition } from "./production-model-composition.js";
import { productionOpeningWords } from "./production-opening-words.js";
import { ProductionRecallUse } from "./production-recall-use.js";
import type { ProductionReminderWriter } from "./production-reminder-writer.js";
import { productionRunEndings } from "./production-run-ending.js";
import type { ProductionRuntimeTools } from "./production-runtime-tools.js";
import type { ProductionSubthreads } from "./production-subthreads.js";
import type { ProductionToolRecovery } from "./production-tool-recovery.js";
import { quickestRouteOf } from "./quick-routes.js";
import type { TenantContext } from "./tenant-runtime-parts.js";
import { thoughtTeller } from "./thought-teller.js";

export interface RunWordsNeeds {
  readonly judge: JudgmentPort | undefined;
  readonly runSources: RunExecutionSourcePort;
  readonly inboxRuns: InboxRunRegistry;
  readonly subthreads: ProductionSubthreads;
  readonly accounts: RunAccountReader;
  readonly reminderWriter: ProductionReminderWriter;
  readonly tools: ProductionRuntimeTools;
  readonly recovery: ProductionToolRecovery;
  readonly modelComposition: ProductionConfiguredModelComposition;
  readonly conversationModels: () => ConfiguredCompletionsGenerationModelDescriptor[];
}

export function startRunWords(
  tenant: TenantContext,
  {
    judge,
    runSources,
    inboxRuns,
    subthreads,
    accounts,
    reminderWriter,
    tools,
    recovery,
    modelComposition,
    conversationModels,
  }: RunWordsNeeds,
) {
  const { configuration, repository, payloads, protector, clock, errorOutput, lifecycle } = tenant;
  const endings = productionRunEndings({
    configuration,
    judge,
    threads: repository.threadRepository(),
    runs: repository.threadRepository(),
    payloads,
    protector,
    source: runSources,
    inboxRuns,
    subthreads,
    account: (runId) => accounts.read(runId),
    reminders: async () => (await reminderWriter.list()).reminders,
    commands: (threadId) => tools.background?.waitingFor(threadId) ?? [],
    recoveries: (threadId) => recovery.waitingFor(threadId),
    store: repository.runObservations(),
    now: () => clock.now(),
    onFailure: (error) =>
      writeServiceDiagnostic(errorOutput, {
        component: "agent-service",
        event: "run_ending.review_failed",
        code: stableErrorCode(error),
      }),
  });
  const openingWords = productionOpeningWords({
    judge,
    source: runSources,
    onFailure: (error) =>
      writeServiceDiagnostic(errorOutput, {
        component: "agent-service",
        event: "opening-words.not_judged",
        code: stableErrorCode(error),
      }),
  });
  let recallUse: ProductionRecallUse | undefined;
  if (judge?.settings("recallUse"))
    recallUse = new ProductionRecallUse({
      judgment: new RecallUseJudgment(judge),
      readText: async (payloadRef) => {
        const payload = await payloads.get(payloadRef);
        return payload?.contentType.startsWith("text/")
          ? new TextDecoder("utf-8", { fatal: true }).decode(
              await protector.unprotect({
                ownerId: configuration.ownerId,
                agentId: configuration.agentId,
                payload,
              }),
            )
          : undefined;
      },
      stateRoot: configuration.stateRoot,
      clock: { now: () => clock.now() },
      onFailure: (error) =>
        writeServiceDiagnostic(errorOutput, {
          component: "agent-service",
          event: "recall-use.failed",
          code: stableErrorCode(error),
        }),
    });
  lifecycle.register({ name: "recall-use", close: () => recallUse?.close() });
  const { thoughtTalk } = modelComposition.composition;
  const tellThought =
    thoughtTalk &&
    thoughtTeller({
      talk: thoughtTalk,
      modelRefFor: (modelRef) => quickestRouteOf(modelRef, conversationModels()),
    });
  return { openingWords, endings, tellThought, recallUse };
}
