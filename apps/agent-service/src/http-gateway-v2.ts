import {
  approvalBodyPreview,
  type DeviceConfiguration,
  type PayloadStorePort,
  type PerceptionConfiguration,
  type RecentAuthenticationGuard,
} from "@himawari-agent/application";
import type {
  PairedDeviceService,
  PerceptionService,
  RuntimeHealthModel,
} from "@himawari-agent/platform-node";
import { classifiedThreadTitleReader } from "./classified-thread-title.js";
import type { DataExportJobs } from "./data-pack/data-export-jobs.js";
import type { HttpContext } from "./http-context.js";
import { gatewayRecordControls } from "./http-gateway-records.js";
import { gatewaySettingControls } from "./http-gateway-settings.js";
import type { ProductionApprovalAnswers } from "./production-approval-answers.js";
import { createProductionApprovalGateway } from "./production-approval-gateway.js";
import type { ProductionBrowserHandOvers } from "./production-browser-hand-overs.js";
import type { ProductionChatDeletion } from "./production-chat-deletion.js";
import type { ProductionChatMentions } from "./production-chat-mentions.js";
import type { ProductionHomeControl } from "./production-home.js";
import type {
  ProductionHttpCompositionSecretSources,
  ProductionThreadGatewayAccessPolicy,
} from "./production-http-composition.js";
import type { MacChromeCards } from "./production-mac-chrome-cards.js";
import type { ProductionMemoryControl } from "./production-memory-control.js";
import type { ProductionMemorySearch } from "./production-memory-search.js";
import type { ProductionOwnMailbox } from "./production-own-mailbox.js";
import type { ProductionPasswordAsks } from "./production-password-asks.js";
import { ProductionPerceptionControl } from "./production-perception-control.js";
import { ProductionProjectsControl } from "./production-projects-control.js";
import type { ProductionQuietHours } from "./production-quiet-hours.js";
import type { ProductionSearchControl } from "./production-search.js";
import type { SkillTrialServices } from "./production-skill-composition.js";
import { skillTrialAnswered } from "./production-skill-trial-reports.js";
import type { SoulServices } from "./production-soul-composition.js";
import { ProductionSpokenDecisions } from "./production-spoken-decisions.js";
import type { ProductionSubthreads } from "./production-subthreads.js";
import { ProductionTimerControl } from "./production-timer-control.js";
import type { ProductionWaitingControl } from "./production-waiting.js";

export interface GatewayV2Needs {
  readonly memoryPayloads: PayloadStorePort;
  readonly threadAccess: ProductionThreadGatewayAccessPolicy;
  readonly home: ProductionHomeControl;
  readonly waiting: ProductionWaitingControl;
  readonly searchControl: ProductionSearchControl | undefined;
  readonly memorySearchControl: ProductionMemorySearch | undefined;
  readonly recentAuthentication: RecentAuthenticationGuard;
  readonly approvalAnswers: ProductionApprovalAnswers | undefined;
  readonly browserHandOvers: ProductionBrowserHandOvers | undefined;
  readonly macChromeCards:
    | Pick<MacChromeCards, "attach" | "registerSource" | "answered">
    | undefined;
  readonly passwordAsks:
    | Pick<
        ProductionPasswordAsks,
        "open" | "attach" | "registerSource" | "answered" | "askSaved" | "openSaved"
      >
    | undefined;
  readonly soul:
    | Pick<SoulServices, "reports" | "book" | "control" | "proposals" | "start">
    | undefined;
  readonly skillTrials: Pick<SkillTrialServices, "trials" | "reports"> | undefined;
  readonly subthreads: ProductionSubthreads | undefined;
  readonly chatAppTitle: (app: string) => string;
  readonly memoryControl: ProductionMemoryControl | undefined;
  readonly quietHours: ProductionQuietHours | undefined;
  readonly pairedDevices: PairedDeviceService;
  readonly deviceConfiguration: DeviceConfiguration;
  readonly ownMailbox: ProductionOwnMailbox | undefined;
  readonly perception: PerceptionService;
  readonly perceptionConfiguration: PerceptionConfiguration;
  readonly health: RuntimeHealthModel;
  readonly secretSources: ProductionHttpCompositionSecretSources;
  readonly operatorInstance: boolean;
  readonly dataExportJobs: DataExportJobs;
  readonly chatDeletion: ProductionChatDeletion | undefined;
  readonly chatMentions: ProductionChatMentions | undefined;
}

export function createGatewayV2(
  http: HttpContext,
  {
    memoryPayloads,
    threadAccess,
    home,
    waiting,
    searchControl,
    memorySearchControl,
    recentAuthentication,
    approvalAnswers,
    browserHandOvers,
    macChromeCards,
    passwordAsks,
    soul,
    skillTrials,
    subthreads,
    chatAppTitle,
    memoryControl,
    quietHours,
    pairedDevices,
    deviceConfiguration,
    ownMailbox,
    perception,
    perceptionConfiguration,
    health,
    secretSources,
    operatorInstance,
    dataExportJobs,
    chatDeletion,
    chatMentions,
  }: GatewayV2Needs,
) {
  const { configuration, threads, payloadProtector, repository, clock, options, ownerId, agentId } =
    http;
  const approvalThreadTitle = classifiedThreadTitleReader({
    configuration,
    threads,
    payloads: memoryPayloads,
    protector: payloadProtector,
  });
  const settingControls = gatewaySettingControls(http, {
    quietHours,
    pairedDevices,
    deviceConfiguration,
    ownMailbox,
    recentAuthentication,
  });
  const recordControls = gatewayRecordControls(http, {
    health,
    secretSources,
    operatorInstance,
    memoryPayloads,
    dataExportJobs,
    chatDeletion,
    chatMentions,
  });
  const gatewayV2 = createProductionApprovalGateway({
    configuration,
    repository,
    access: threadAccess,
    homeControl: home,
    waitingControl: waiting,
    ...(searchControl ? { searchControl } : {}),
    ...(memorySearchControl ? { memorySearchControl } : {}),
    recentAuthentication,
    clock: { now: clock },
    authority: options.authority,
    ...(options.deviceActions ||
    approvalAnswers ||
    browserHandOvers ||
    macChromeCards ||
    passwordAsks ||
    options.heldFiles ||
    soul ||
    skillTrials
      ? {
          onApprovalResolved: async (approval) => {
            if (await browserHandOvers?.answered(approval)) return;
            if (await macChromeCards?.answered(approval)) return;
            if (await passwordAsks?.answered(approval)) return;
            await approvalAnswers?.answered(approval);
            if (await soul?.proposals.answered(approval)) return;
            await options.deviceActions?.service.reconcile(approval.id);
            await options.heldFiles?.(approval);
            if (skillTrials) await skillTrialAnswered(approval, skillTrials.trials);
          },
        }
      : {}),
    ...(subthreads
      ? {
          approvalOrigin: async (threadId: string) => {
            const origin = await subthreads.origin(threadId).catch(() => undefined);
            if (!origin) return null;
            const title = await approvalThreadTitle(origin.mainThreadId).catch(() => null);
            return {
              threadId: origin.mainThreadId,
              threadTitle: title === null ? null : (approvalBodyPreview(title, 120) ?? null),
              task: approvalBodyPreview(origin.matter, 128),
              subthread: origin.title === null ? null : approvalBodyPreview(origin.title, 20),
            };
          },
        }
      : {}),
    approvalChatApp: async (runId) => {
      const app = await repository.chatApps().appOfRun({ ownerId, agentId, runId });
      return app === null ? null : chatAppTitle(app);
    },
    ...(options.executionAuthority ? { executionAuthority: options.executionAuthority } : {}),
    ...(memoryControl ? { memoryControl } : {}),
    ...settingControls,
    ...(options.proactive ? { proactiveControl: options.proactive } : {}),
    ...(options.decisionEmail ? { decisionEmailControl: options.decisionEmail } : {}),

    ...(options.actionControl ? { actionControl: options.actionControl } : {}),
    ...(options.skillControl ? { skillControl: options.skillControl } : {}),
    ...(options.soul ? { soulControl: options.soul.control } : {}),
    ...(options.phone ? { phoneControl: options.phone.control } : {}),

    ...(options.owedControl ? { owedControl: options.owedControl } : {}),
    ...(options.inbox?.mainThread?.subthreads
      ? {
          timerControl: new ProductionTimerControl({
            subthreads: options.inbox.mainThread.subthreads,
            ...(options.inbox.mainThread.timerReminders
              ? { reminders: options.inbox.mainThread.timerReminders }
              : {}),
            ...(options.inbox.mainThread.reviews
              ? { reviews: options.inbox.mainThread.reviews }
              : {}),
            timeZone: options.ownerTimeZone,
            scope: { ownerId, agentId },
            clock: { now: clock },
          }),
        }
      : {}),
    spokenControl: new ProductionSpokenDecisions({
      scope: { ownerId, agentId },
      ledger: repository.decisionLedger(),
      readText: async (ref) => {
        const payload = await repository.payloadStore(ownerId, agentId).get(ref as never);
        if (!payload || payload.contentType !== "text/plain") return null;
        return new TextDecoder("utf-8", { fatal: true }).decode(
          await payloadProtector.unprotect({ ownerId, agentId, payload }),
        );
      },
      recallRuns: (limit) => repository.realEval().listRuns({ ownerId, agentId, limit }),
      clock: { now: clock },
    }),
    perceptionControl: new ProductionPerceptionControl({
      configuration,
      perception,
      perceptionConfiguration: () => perceptionConfiguration,
      readText: async (contentRef) => {
        const payload = await repository.payloadStore(ownerId, agentId).get(contentRef);
        if (!payload || payload.contentType !== "text/plain") return undefined;
        return new TextDecoder("utf-8", { fatal: true }).decode(
          await payloadProtector.unprotect({ ownerId, agentId, payload }),
        );
      },
      clock: { now: clock },
    }),
    ...recordControls,

    ...(options.projects
      ? {
          projectsControl: new ProductionProjectsControl({
            configuration,
            ...options.projects,
            clock: { now: clock },
          }),
        }
      : {}),
  });
  return gatewayV2;
}
