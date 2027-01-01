import { ApplicationPortError, MAIL_INBOX_SOURCE_KIND } from "@himawari-agent/application";
import type { HttpContext, MainThreadInbox } from "./http-context.js";
import { ProductionApprovalAnswers } from "./production-approval-answers.js";
import { ProductionBrowserHandOvers } from "./production-browser-hand-overs.js";
import type { productionInbox } from "./production-inbox-composition.js";
import type { ProductionMainThread } from "./production-main-thread.js";
import { ProductionMemoryInbox } from "./production-memory-inbox.js";
import {
  cancelSubthreadRuns,
  localTime,
  type ProductionSubthreads,
} from "./production-subthreads.js";
import { ProductionTimeZoneInbox } from "./production-time-zone-inbox.js";

export interface TimedSourcesNeeds {
  readonly mainThreadInbox: MainThreadInbox;
  readonly inbox: ReturnType<typeof productionInbox>;
}

export function attachTimedSources({ mainThreadInbox, inbox }: TimedSourcesNeeds) {
  const reminderInbox = mainThreadInbox?.reminders;
  if (reminderInbox) {
    reminderInbox.registerSource(inbox.inbox.sources);
    reminderInbox.attach(inbox.inbox);
    reminderInbox.start();
  }
  const reviews = mainThreadInbox?.reviews;
  if (reviews) {
    reviews.registerSource(inbox.inbox.sources);
    reviews.attach(inbox.inbox);
    reviews.start();
  }
  const recovery = mainThreadInbox?.recovery;
  if (recovery) {
    recovery.registerSource(inbox.inbox.sources);
    recovery.attach(inbox.inbox);
    recovery.start();
  }
  const owed = mainThreadInbox?.owed;
  if (owed) {
    owed.registerSource(inbox.inbox.sources);
    owed.attach(inbox.inbox);
    owed.start();
  }
}

export interface WorkSourcesNeeds {
  readonly mainThreadInbox: MainThreadInbox;
  readonly inbox: ReturnType<typeof productionInbox>;
  readonly subthreads: ProductionSubthreads | undefined;
}

export async function attachWorkSources(
  http: HttpContext,
  { mainThreadInbox, inbox, subthreads }: WorkSourcesNeeds,
) {
  const { options, repository, threads, ownerId, agentId } = http;
  const perceptionInbox = mainThreadInbox?.perception;
  if (perceptionInbox) {
    perceptionInbox.registerSource(inbox.inbox.sources);
    perceptionInbox.attach(inbox.inbox);
  }
  if (mainThreadInbox) {
    const timerReminders = mainThreadInbox.timerReminders;
    const timeZoneInbox = new ProductionTimeZoneInbox({
      timeZone: options.ownerTimeZone,
      deviceName: async (deviceId) => (await repository.pairedDevices().readDevice(deviceId))?.name,
      ...(timerReminders
        ? { reminders: (windowMs: number) => timerReminders.writer.list(windowMs) }
        : {}),
      onFailure: (error) =>
        options.inbox?.onDiagnostic?.({
          event: "time_zone_inbox.failed",
          error: error instanceof Error ? error.message.slice(0, 120) : "unknown",
        }),
    });
    timeZoneInbox.registerSource(inbox.inbox.sources);
    timeZoneInbox.attach(inbox.inbox);
  }
  if (subthreads) {
    subthreads.registerSources(inbox.inbox.sources);
    const cancelRun = options.cancelRun;
    subthreads.attach({
      inbox: inbox.inbox,
      ...(cancelRun
        ? {
            cancelThreadRuns: cancelSubthreadRuns({
              listRuns: (threadId) =>
                threads.listRuns(ownerId, agentId, threadId as never, { unfinished: true }),
              cancelRun,
              onFailure: (runId, error) =>
                options.inbox?.onDiagnostic?.({
                  event: "subthread.run_cancel_failed",
                  runId,
                  code:
                    error instanceof ApplicationPortError
                      ? error.code
                      : error instanceof Error
                        ? error.name
                        : "unknown",
                  error: error instanceof Error ? error.message.slice(0, 160) : "unknown",
                }),
            }),
          }
        : {}),
    });
    subthreads.startTimers();
  }
  const trials = mainThreadInbox?.trials;
  if (trials) {
    trials.registerSource(inbox.inbox.sources);
    trials.attach(inbox.inbox);
    trials.wake();
  }
  const skillTrials = mainThreadInbox?.skillTrials;
  if (skillTrials) {
    skillTrials.reports.registerSource(inbox.inbox.sources);
    skillTrials.reports.attach(inbox.inbox);
    skillTrials.trials.wake();
  }
  const soul = mainThreadInbox ? options.soul : undefined;
  if (soul) {
    soul.reports.registerSource(inbox.inbox.sources);
    soul.reports.attach(inbox.inbox);
    soul.start();
  }
  mainThreadInbox?.realJobs?.wake();
  const proactive = options.proactive;
  if (proactive) {
    inbox.inbox.sources.register({
      kind: MAIL_INBOX_SOURCE_KIND,
      describe: "新邮件",
      label: {
        zh: "收到新邮件后",
        en: "After a new email arrived",
        ja: "新しいメールを受け取って",
      },
      externalContent: true,
      fromOwner: false,
      priority: 5,
      reread: (sourceRef, signal) => proactive.rereadMailForInbox(sourceRef, signal),
    });
    proactive.attachInbox(inbox.inbox);
  }
  const ownMailbox = options.ownMailbox?.mailbox;
  if (ownMailbox) {
    ownMailbox.registerSources(inbox.inbox.sources);
    await ownMailbox.attachInbox(inbox.inbox);
  }
  if (options.phone) {
    options.phone.results.registerSources(inbox.inbox.sources);
    options.phone.results.attach(inbox.inbox);
  }
  return { skillTrials, soul, ownMailbox };
}

export interface AnswerSourcesNeeds {
  readonly mainThreadInbox: MainThreadInbox;
  readonly mainThread: ProductionMainThread;
  readonly inbox: ReturnType<typeof productionInbox>;
  readonly subthreads: ProductionSubthreads | undefined;
}

export async function attachAnswerSources(
  http: HttpContext,
  { mainThreadInbox, mainThread, inbox, subthreads }: AnswerSourcesNeeds,
) {
  const { repository, ownerId, agentId, authority, options, clock } = http;
  const approvalRuns = repository.runLifecycle(ownerId, agentId, authority);
  const approvalAnswers = mainThreadInbox
    ? new ProductionApprovalAnswers({
        threadOf: async (runId) => (await approvalRuns.readRun(runId as never))?.run.threadId,
        mainThread,
      })
    : undefined;
  if (approvalAnswers) {
    approvalAnswers.registerSource(inbox.inbox.sources);
    approvalAnswers.attach(inbox.inbox);
  }
  const ownBrowser = options.browserTools;
  const browserHandOvers =
    mainThreadInbox && ownBrowser
      ? new ProductionBrowserHandOvers({
          mainThread,
          clearSite: (host) => ownBrowser.clearKeptSite(host),
          stopAsking: (left) => ownBrowser.ownerDeclined(left),
          openSubthread: async (threadId) => Boolean(await subthreads?.open(threadId)),
        })
      : undefined;
  if (browserHandOvers) {
    browserHandOvers.registerSource(inbox.inbox.sources);
    browserHandOvers.attach(inbox.inbox);
  }
  if (mainThreadInbox && options.untoldResults) {
    options.untoldResults.registerSources(inbox.inbox.sources);
    await options.untoldResults.attach({ inbox: inbox.inbox, mainThread });
  }
  const lateReads = options.deviceActions?.lateReads;
  if (mainThreadInbox && lateReads) {
    lateReads.registerSources(inbox.inbox.sources);
    const { registry, steering } = mainThreadInbox;
    lateReads.attach({
      inbox: inbox.inbox,
      mainThread,
      answersOwner: (runId) => registry.get(runId)?.answering === true,
      ...(steering ? { steerRun: (runId, note) => steering.steer(runId, note) } : {}),
    });
  }
  const macChromeCards = mainThreadInbox && options.macChromeCards;
  if (macChromeCards) {
    macChromeCards.registerSource(inbox.inbox.sources);
    macChromeCards.attach(inbox.inbox, {
      mainThread,
      openSubthread: async (threadId) => Boolean(await subthreads?.open(threadId)),
    });
  }
  const passwordAsks = mainThreadInbox && options.passwordAsks;
  if (passwordAsks) {
    passwordAsks.registerSource(inbox.inbox.sources);
    passwordAsks.attach(inbox.inbox, {
      mainThread,
      openSubthread: async (threadId) => Boolean(await subthreads?.open(threadId)),
    });
  }
  if (mainThreadInbox && options.actionTryUndo) {
    options.actionTryUndo.registerSource(inbox.inbox.sources);
    options.actionTryUndo.attach(inbox.inbox);
  }
  const memoryInbox = mainThreadInbox
    ? new ProductionMemoryInbox({
        ownerId,
        agentId,
        state: repository.productMemoryState(),
        mainThread,
        formatTime: (iso) => localTime(iso, options.ownerTimeZone.current()),
        clock: { now: clock },
        onFailure: (error: unknown) =>
          options.inbox?.onDiagnostic?.({
            event: "inbox.memory_source_failed",
            error: error instanceof Error ? error.message.slice(0, 120) : "unknown",
          }),
      })
    : undefined;
  if (memoryInbox) {
    memoryInbox.registerSource(inbox.inbox.sources);
    memoryInbox.attach(inbox.inbox);
  }
  return {
    approvalRuns,
    approvalAnswers,
    browserHandOvers,
    macChromeCards,
    passwordAsks,
    memoryInbox,
  };
}
