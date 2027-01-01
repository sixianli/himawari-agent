import type {
  AgentId,
  AuthorityFence,
  JudgmentPort,
  OwnerId,
  OwnerScreenBook,
  ProductAuthorityFence,
  RuntimeToolInvocation,
  VaultService,
} from "@himawari-agent/application";
import {
  stableErrorCode,
  VoiceFrontLines,
  writeServiceDiagnostic,
} from "@himawari-agent/platform-node";
import { BrowserWarmth } from "./browser-warmth.js";
import type { LiveCalls } from "./live-calls.js";
import { configuredAppCode } from "./production-app-tools.js";
import { leftHandOvers } from "./production-browser-hand-overs.js";
import { DurableBrowserMemory } from "./production-browser-memory.js";
import { BrowserToolError, createConfiguredBrowserTools } from "./production-browser-tools.js";
import type { ProductionComputerTools } from "./production-computer-tools.js";
import type { ProductionFileReadServices } from "./production-file-read-workflow.js";
import type { ProductionHostWeb } from "./production-host-web.js";
import { MacChromeBridge } from "./production-mac-chrome.js";
import type { MacChromeWaits } from "./production-mac-chrome-cards.js";
import type { ProductionConfiguredModelComposition } from "./production-model-composition.js";
import { productionPurchaseCheck, productionSubmissionCheck } from "./production-owner-intent.js";
import { createProductionPhone } from "./production-phone.js";
import type { ProjectGithub } from "./production-project-github.js";
import { purchaseRecords } from "./production-purchases.js";
import type { ProductionSubthreads } from "./production-subthreads.js";
import { ProductionViewLook } from "./production-view-look.js";
import {
  type CancelRun,
  type ReplacedCard,
  replaceWaitingCard,
} from "./production-waiting-cards.js";
import { startComputerWork } from "./tenant-computer-work.js";
import type { ProjectParts } from "./tenant-projects.js";
import type { TenantContext } from "./tenant-runtime-parts.js";

export interface BrowserAndComputerNeeds {
  readonly judge: JudgmentPort | undefined;
  readonly stopRun: CancelRun;
  readonly invocationAuthority: () => Readonly<{
    product: ProductAuthorityFence;
    lease: AuthorityFence;
  }>;
  readonly authority: ProductAuthorityFence;
  readonly vault: VaultService;
  readonly perceptionScope: { ownerId: OwnerId; agentId: AgentId };
  readonly macWaits: MacChromeWaits;
  readonly ownerScreens: OwnerScreenBook;
  readonly modelAcceptsImages: (modelRef: string) => Promise<boolean>;
  readonly egressReviewing: AbortController;
  readonly projectGithub: ProjectGithub | undefined;
  readonly computer: ProductionComputerTools | undefined;
  readonly fileReadServices: ProductionFileReadServices;
  readonly modelComposition: ProductionConfiguredModelComposition;
  readonly projectParts: ProjectParts | undefined;
  readonly subthreads: ProductionSubthreads;
  readonly hostWeb: ProductionHostWeb | undefined;
  readonly liveCalls: LiveCalls;
}

export async function startBrowserAndComputer(
  tenant: TenantContext,
  {
    judge,
    stopRun,
    invocationAuthority,
    authority,
    vault,
    perceptionScope,
    macWaits,
    ownerScreens,
    modelAcceptsImages,
    egressReviewing,
    projectGithub,
    computer,
    fileReadServices,
    modelComposition,
    projectParts,
    subthreads,
    hostWeb,
    liveCalls,
  }: BrowserAndComputerNeeds,
) {
  const {
    configuration,
    clock,
    repository,
    parts,
    errorOutput,
    ownerTimeZone,
    protector,
    sources,
  } = tenant;
  const appCode = configuredAppCode(configuration);
  const macChrome = configuration.runPolicy?.browser
    ? new MacChromeBridge({
        ownerId: configuration.ownerId,
        agentId: configuration.agentId,
        now: () => clock.now(),
      })
    : undefined;
  parts.macChrome = macChrome;
  const readLocale = async () =>
    (
      await repository
        .ownerPreferences()
        .read({ ownerId: configuration.ownerId, agentId: configuration.agentId })
    ).locale;
  const submissionCheck = productionSubmissionCheck(judge, (answer) =>
    writeServiceDiagnostic(errorOutput, {
      component: "agent-service",
      event: "browser.submission_judged",
      ...Object.fromEntries(
        Object.entries(answer).map(([question, { verdict, confidence }]) => [
          question,
          `${verdict}:${confidence}`,
        ]),
      ),
    }),
  );
  const purchaseCheck = productionPurchaseCheck(judge);
  const replaceBrowserCard = (replaced: ReplacedCard) =>
    replaceWaitingCard(
      {
        ownerId: configuration.ownerId,
        agentId: configuration.agentId,
        approvals: repository.authorizationStore(),
        sources: repository.runExecutionSource(configuration.ownerId, configuration.agentId),
        clock,
        cancelRun: stopRun,
      },
      replaced,
    );
  const browser = createConfiguredBrowserTools(configuration, {
    replaceWaitingCard: replaceBrowserCard,
    ...(submissionCheck ? { submissionCheck } : {}),
    ...(purchaseCheck ? { purchaseCheck } : {}),
    purchases: purchaseRecords({
      configuration,
      state: repository,
      authority: () => invocationAuthority().lease,
      clock,
    }),
    runFinished: async (runId) => {
      const stored = await repository
        .runLifecycle(configuration.ownerId, configuration.agentId, authority)
        .readRun(runId as RuntimeToolInvocation["runId"]);
      return !stored || ["completed", "failed", "cancelled"].includes(stored.run.status);
    },
    memory: new DurableBrowserMemory({
      configuration,
      state: repository,
      authority: () => invocationAuthority().lease,
      clock,
    }),
    ...(vault ? { vault: { scope: perceptionScope, service: vault } } : {}),
    ownMailbox: () => parts.ownMailbox,
    ...(macChrome ? { macChrome } : {}),
    macWaits,
    leftHandOvers: leftHandOvers({
      ownerId: configuration.ownerId,
      agentId: configuration.agentId,
      store: repository.authorizationStore(),
    }),
    onTrouble: (trouble) =>
      writeServiceDiagnostic(errorOutput, { component: "agent-service", ...trouble }),
    now: () => Date.parse(clock.now()),
    screen: ownerScreens,
    timeZone: ownerTimeZone,
    acceptsImages: modelAcceptsImages,
    readLocale,
  });
  parts.browser = browser;

  await browser?.restore().catch(() => undefined);
  if (browser)
    parts.browserWarmth = new BrowserWarmth({
      warm: () => browser.warm(),
      onFailure: (error) =>
        writeServiceDiagnostic(errorOutput, {
          component: "agent-service",
          event: "browser.warm_failed",
          code: error instanceof BrowserToolError ? error.code : "BROWSER_UNAVAILABLE",
        }),
    });
  const { onlineWork, workspaceFiles } = startComputerWork(tenant, {
    judge,
    egressReviewing,
    projectGithub,
    computer,
    fileReadServices,
    modelComposition,
    projectParts,
    subthreads,
  });
  parts.online = onlineWork;
  if (onlineWork) subthreads.attachProjects(onlineWork);
  const voiceFrontLines = new VoiceFrontLines();
  const phone =
    protector && configuration.runPolicy?.phone
      ? createProductionPhone({
          configuration,
          resolveSecret: (ref, version) => sources.provider.resolve(ref, version),
          store: repository.phoneCalls(),
          payloads: repository.payloadStore(configuration.ownerId, configuration.agentId),
          protector,
          judge,
          models: modelComposition.composition,
          hostWeb,
          frontLines: voiceFrontLines,
          ownerTimeZone: () => ownerTimeZone.current(),
          clock,
          onFailure: (step, error) =>
            writeServiceDiagnostic(errorOutput, {
              component: "agent-service",
              event: "phone.failed",
              step,
              code: stableErrorCode(error),
            }),
        })
      : null;
  const viewLook = configuration.voiceCall?.view
    ? new ProductionViewLook({ calls: liveCalls, acceptsImages: modelAcceptsImages })
    : undefined;
  return {
    browser,
    macChrome,
    phone,
    readLocale,
    workspaceFiles,
    viewLook,
    onlineWork,
    appCode,
    voiceFrontLines,
  };
}
