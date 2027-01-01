import {
  INBOX_LOOP_DEFAULTS,
  type PayloadStorePort,
  type ThreadCommandService,
  type ThreadExecutionProjection,
} from "@himawari-agent/application";
import type { HttpContext, InboxWakes } from "./http-context.js";
import { handedBackTo } from "./production-browser-hand-overs.js";
import {
  inboxApprovalWaitMs,
  makeWayAfter,
  ownerHeardWithinMs,
  productionInbox,
} from "./production-inbox-composition.js";
import { ProductionInboxDelivery } from "./production-inbox-delivery.js";
import { macBackTo } from "./production-mac-chrome-cards.js";
import type { ProductionMainThread } from "./production-main-thread.js";
import { ProductionOwnerLetters } from "./production-owner-letters.js";
import {
  ProductionOwnerMessages,
  registerOwnerMessageSource,
} from "./production-owner-messages.js";
import { ProductionSaidWhileWorking } from "./production-said-while-working.js";
import type { CancelRun } from "./production-waiting-cards.js";

export interface InboxNeeds {
  readonly memoryPayloads: PayloadStorePort;
  readonly execution: ThreadExecutionProjection;
  readonly wakes: InboxWakes;
  readonly mainThread: ProductionMainThread;
  readonly threadCommands: ThreadCommandService;
  readonly cancelWithCards: CancelRun | undefined;
}

export function startInbox(
  http: HttpContext,
  { memoryPayloads, execution, wakes, mainThread, threadCommands, cancelWithCards }: InboxNeeds,
) {
  const {
    options,
    ownerId,
    agentId,
    threads,
    configuration,
    clock,
    payloadProtector,
    repository,
    authority,
  } = http;
  const mainThreadInbox = options.inbox?.mainThread;
  const subthreads = mainThreadInbox?.subthreads;
  const ownerMessages = mainThreadInbox
    ? new ProductionOwnerMessages({
        ownerId,
        agentId,
        threads,
        ...(mainThreadInbox.steering ? { steering: mainThreadInbox.steering } : {}),
        ...(mainThreadInbox.ownerSpokeInLine ? { passOn: mainThreadInbox.ownerSpokeInLine } : {}),
        limit: () =>
          configuration.runPolicy?.inbox?.eventsPerRun ?? INBOX_LOOP_DEFAULTS.eventsPerRun,
        clock: { now: clock },
        waitMs: makeWayAfter(configuration).ownerWaitMs,
        ...(ownerHeardWithinMs(configuration) === undefined
          ? {}
          : {
              whileWorking: new ProductionSaidWhileWorking({
                ownerId,
                agentId,
                threads,
                payloads: memoryPayloads,
                protector: payloadProtector,
                judge: options.judge,
                steps: async (threadId, run) => {
                  const thread = await threads.read(ownerId, agentId, threadId);
                  return thread
                    ? execution.recentSteps({
                        ownerId,
                        agentId,
                        threadId,
                        answerLocale: thread.answerLocale,
                        run,
                      })
                    : [];
                },
                onFailure: (error) => options.onWordsNotJudged?.(error),
              }),
            }),
        overtaken: options.overtakenWords,
        released: () => {
          wakes.ownerSpoke();
          mainThreadInbox.wakeRuns();
        },
      })
    : undefined;
  const mainInboxDelivery = mainThreadInbox
    ? new ProductionInboxDelivery({
        ownerId,
        agentId,
        mainThread,
        threads,
        changes: repository.storedChanges(),
        commands: threadCommands,
        runs: repository.runLifecycle(ownerId, agentId, authority),
        ledger: repository.decisionLedger(),
        externalContent: mainThreadInbox.externalContent,
        registry: mainThreadInbox.registry,
        searchTexts: mainThreadInbox.searchTexts,
        payloads: repository.payloadStore(ownerId, agentId),
        protector: payloadProtector,
        clock: { now: clock },
        approvalWaitMs: inboxApprovalWaitMs(configuration),
        makeWayAfter: makeWayAfter(configuration),
        eventsHeldBack: () => options.modelOutage?.allows(clock()) === false,
        madeWay: () => mainThreadInbox.wakeRuns(),
        ...(cancelWithCards ? { cancelRun: cancelWithCards } : {}),
        ...(mainThreadInbox.subthreads ? { subthreads: mainThreadInbox.subthreads } : {}),
        ...(mainThreadInbox.steering
          ? {
              steerRun: (runId, ref, text, fromAbove) =>
                mainThreadInbox.steering?.steer(runId, {
                  ref,
                  modelContent: text,
                  ...(fromAbove && ownerHeardWithinMs(configuration) !== undefined
                    ? { cutsIn: true as const }
                    : {}),
                }) ?? false,
            }
          : {}),
        checkpoints: repository.runCheckpointStore(ownerId, agentId, authority),
        ...(mainThreadInbox.reminders ? { reminders: mainThreadInbox.reminders } : {}),
        ...(ownerMessages ? { ownerMessages } : {}),
        ...(options.ownMailbox
          ? {
              ownerLetters: new ProductionOwnerLetters({
                ownerId,
                agentId,
                mailbox: () => options.ownMailbox?.mailbox,
                commands: threadCommands,
                push: repository.pushOutbox(),
                payloads: repository.payloadStore(ownerId, agentId),
                protector: payloadProtector,
                clock: { now: clock },
              }),
            }
          : {}),
        wakeRuns: mainThreadInbox.wakeRuns,
        ...(options.browserTools
          ? {
              handedBack: handedBackTo(repository.authorizationStore(), options.browserTools),
              macBack: macBackTo(repository.authorizationStore(), options.browserTools),
            }
          : {}),
      })
    : undefined;
  if (mainInboxDelivery) wakes.ownerSpoke = () => mainInboxDelivery.ownerSpoke();
  const inboxDelivery = options.inbox?.delivery ?? mainInboxDelivery;
  const inbox = productionInbox({
    configuration,
    repository,
    payloads: memoryPayloads,
    protector: payloadProtector,
    clock,
    ...(inboxDelivery ? { delivery: inboxDelivery } : {}),
    ...(options.modelOutage ? { model: options.modelOutage } : {}),
    ...(options.inbox?.onDiagnostic ? { onDiagnostic: options.inbox.onDiagnostic } : {}),
  });
  if (mainThreadInbox) {
    registerOwnerMessageSource(inbox.inbox.sources);
    const loop = inbox.loop;
    if (loop) {
      wakes.inbox = () => loop.wake();
      options.projectGithub?.onHeard(wakes.inbox);
    }
  }
  return { mainThreadInbox, inbox, subthreads };
}
