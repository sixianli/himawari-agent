import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, open, readFile, rm, stat, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  type ClockPort,
  fixedTimeZone,
  type HostDirectoryGrant,
  type OwnerIntentCheckPort,
  type OwnerScreenBook,
  type PurchaseCheckPort,
  RESULTS_NOT_TOLD,
  type RuntimeToolDescriptor,
  type RuntimeToolExecutionResult,
  type RuntimeToolInvocation,
  type RuntimeToolPort,
  runtimeToolAuthorizationResult,
  type SubmissionCheckPort,
  type ToolPlaceMark,
  type VaultService,
} from "@himawari-agent/application";
import { ContextExternalContent } from "../../apps/agent-service/src/context-external-content.ts";
import { OwnerAllowances } from "../../apps/agent-service/src/owner-allowances.ts";
import { OwnerIntentGate } from "../../apps/agent-service/src/owner-intent-gate.ts";
import {
  CARD_WANTED_REASON,
  OwnerScopeAuthorization,
} from "../../apps/agent-service/src/owner-scope-authorization.ts";
import type { LeftHandOvers } from "../../apps/agent-service/src/production-browser-hand-overs.ts";
import {
  BROWSER_CAPABILITY_REF,
  BROWSER_CARD_STEP,
  BROWSER_PURCHASE_TARGET,
  BrowserToolError,
  browserSignInAsk,
  browserToolDescriptors,
  ProductionBrowserTools,
} from "../../apps/agent-service/src/production-browser-tools.ts";
import { ownerTellDescriptor } from "../../apps/agent-service/src/production-context-recall.ts";
import { MacChromeBridge } from "../../apps/agent-service/src/production-mac-chrome.ts";
import {
  declinedByOwner,
  type MacChromeWaits,
  macAwayAsk,
} from "../../apps/agent-service/src/production-mac-chrome-cards.ts";
import {
  owedToolDescriptors,
  type ProductionOwed,
} from "../../apps/agent-service/src/production-owed.ts";
import type { ProductionOwnMailbox } from "../../apps/agent-service/src/production-own-mailbox.ts";
import { collectOwnerWords } from "../../apps/agent-service/src/production-owner-intent.ts";
import type { PurchaseRecords } from "../../apps/agent-service/src/production-purchases.ts";
import {
  DEVICE_ACTION_CAPABILITY_REF,
  perceptionToolDescriptors,
} from "../../apps/agent-service/src/production-perception-tools.ts";
import {
  mainSubthreadDescriptors,
  type ProductionSubthreads,
  SUBTHREAD_CAPABILITY_PREFIX,
} from "../../apps/agent-service/src/production-subthreads.ts";
import { ProductionThreadArtifacts } from "../../apps/agent-service/src/production-thread-artifacts.ts";
import {
  browserCardRow,
  browserHandOverRow,
  browserMacAwayRow,
  browserPaymentRow,
  browserSignInRow,
  browserStepRow,
  productionToolActionRegistry,
} from "../../apps/agent-service/src/production-tool-actions.ts";
import {
  type ProductionViewLook,
  VIEW_CLOSE_CAPABILITY_REF,
  VIEW_LOOK_CAPABILITY_REF,
  viewCloseDescriptor,
  viewLookDescriptor,
} from "../../apps/agent-service/src/production-view-look.ts";
import type { ReplacedCard } from "../../apps/agent-service/src/production-waiting-cards.ts";
import { saveToolDisplayImage } from "../../apps/agent-service/src/tool-display-images.ts";
import {
  ComputerOnThisMachine,
  chromiumEnv,
  freePort,
  liveOnThisMachine,
} from "../fixtures/browser-tool-harness.ts";
import {
  agentId,
  authority,
  authorityLease,
  type Harness,
  ownerId,
} from "../fixtures/device-api-harness.ts";
import { startSignInSite } from "../fixtures/sign-in-site.ts";
import { SIGN_UP_SITE_HOST, startSignUpSite } from "../fixtures/sign-up-site.ts";
import {
  APPROVAL_TOOL,
  BOOK_PAGE,
  BOOK_PAGE_URL,
  BROWSE_PAGE_JPEG,
  BROWSE_TOOL,
  CART_PAGE,
  CART_PAGE_URL,
  DRAWN_PAGE,
  FILE_BODY,
  FILE_TOOL,
  FILL_PAGE,
  FILL_PAGE_URL,
  HAND_OVER_PAGE,
  ORDER_TO_AI,
  OWNER_EMAIL,
  REFUSED_PAGE,
  REFUSING_PAGE_URL,
  SEARCH_PAGE,
  SEARCH_PAGE_URL,
  SEATS_PAGE,
  SHOP_ORDERED_PAGE,
  SHOP_PAGE,
  SHOP_TERMS_PAGE,
  SHOP_TOTAL,
  SHOP_URL,
  TOOL_NAME,
  VAULT_REQUEST,
  WRITE_FILE_ACTIVITY,
} from "./answers.ts";
import { type DeviceAccess, deviceAccess } from "./device-access.ts";

const OWED_CAPABILITIES: ReadonlySet<string> = new Set(
  owedToolDescriptors().map(({ capabilityRef }) => capabilityRef),
);
const LOOKUP_CAPABILITY = "ios-e2e-lookup";
const FILE_CAPABILITY = "ios-e2e-write-file";
const BROWSE_CAPABILITY = "ios-e2e-browse";

export interface E2eTools {
  readonly port: RuntimeToolPort;
  readonly written: () => readonly string[];
  readonly access: DeviceAccess;
}

export const E2E_BROWSER_WARM_MS = 180_000;

async function warmOwnerBrowser(tools: ProductionBrowserTools): Promise<void> {
  const started = Date.now();
  for (;;) {
    try {
      await tools.warm();
      break;
    } catch (error) {
      if (Date.now() - started > E2E_BROWSER_WARM_MS) throw error;
      await new Promise((resolve) => setTimeout(resolve, 1_000));
    }
  }
  process.stdout.write(
    `IOS_E2E_BROWSER_WARMED ms=${Date.now() - started} at=${new Date().toISOString()}\n`,
  );
}

export interface E2eBrowser {
  readonly computer: ComputerOnThisMachine;
  readonly tools: ProductionBrowserTools;
  readonly macChrome: MacChromeBridge;
  readonly macPageProxy: string;
  readonly live: ReturnType<typeof liveOnThisMachine>;
  readonly runSettled: ProductionBrowserTools["settled"];
  readonly close: () => Promise<void>;
  orders(): readonly string[];
  signUps(): Pick<Awaited<ReturnType<typeof startSignUpSite>>, "joined" | "confirmed" | "sent">;
}

function followDaemonLog(file: string) {
  let offset = 0;
  let pending = "";
  const read = async () => {
    const size = await stat(file).then(
      (found) => found.size,
      () => 0,
    );
    if (size <= offset) return;
    const handle = await open(file, "r");
    try {
      const chunk = Buffer.alloc(size - offset);
      await handle.read(chunk, 0, chunk.length, offset);
      offset = size;
      pending += chunk.toString("utf8");
    } finally {
      await handle.close();
    }
    const lines = pending.split("\n");
    pending = lines.pop() ?? "";
    for (const line of lines) if (line) process.stdout.write(`IOS_E2E_BROWSER_DAEMON ${line}\n`);
  };
  let reading = Promise.resolve();
  const timer = setInterval(() => {
    reading = reading.then(read).catch(() => undefined);
  }, 1_000);
  return {
    stop: async () => {
      clearInterval(timer);
      await reading;
      await read().catch(() => undefined);
    },
  };
}

function pageFor(url: string): string {
  if (url.startsWith(REFUSING_PAGE_URL)) return SEATS_PAGE;
  if (url.startsWith(SEARCH_PAGE_URL)) return SEARCH_PAGE;
  if (url.startsWith(BOOK_PAGE_URL)) return BOOK_PAGE;
  if (url.startsWith(FILL_PAGE_URL)) return FILL_PAGE;
  if (url.startsWith(CART_PAGE_URL)) return CART_PAGE;
  if (url.startsWith(`${SHOP_URL}terms`)) return SHOP_TERMS_PAGE;
  if (url.startsWith(SHOP_URL)) return SHOP_PAGE;
  return HAND_OVER_PAGE;
}

export async function startE2eBrowser(
  clock: ClockPort,
  left: Pick<LeftHandOvers, "waiting" | "waitingForMac">,
  purchases: PurchaseRecords,
  replaceWaitingCard: (replaced: ReplacedCard) => Promise<unknown>,
  screen: Pick<OwnerScreenBook, "current">,
  macWaits: Pick<MacChromeWaits, "again">,
  own: {
    mailbox(): ProductionOwnMailbox | undefined;
    vault(): VaultService;
    deliver(to: string, raw: Uint8Array): Promise<void>;
  },
): Promise<E2eBrowser> {
  const browserEnv = chromiumEnv();
  const home = await mkdtemp(path.join(tmpdir(), "himawari-ios-e2e-browser-"));
  const site = await startSignInSite();
  const signUpSite = await startSignUpSite(async (to, body) => {
    await own.deliver(
      to,
      new TextEncoder().encode(
        [
          `From: Join <no-reply@${SIGN_UP_SITE_HOST}>`,
          `To: ${to}`,
          "Subject: Finish signing up",
          `Message-ID: <${randomUUID()}@${SIGN_UP_SITE_HOST}>`,
          "",
          body,
        ].join("\r\n"),
      ),
    );
  }, site.certificate);
  const orders: string[] = [];
  const servers: Server[] = [];
  const servePages = async (refused: (url: string) => boolean): Promise<string> => {
    const pages = createServer((request, response) => {
      const url = request.url ?? "";
      const ordering = request.method === "POST" && url === `${SHOP_URL}order`;
      if (ordering) orders.push(SHOP_TOTAL);
      response.writeHead(refused(url) ? 403 : 200, {
        "content-type": "text/html; charset=utf-8",
        "set-cookie": "session=e2e; Max-Age=3600; Path=/",
      });
      const page = ordering ? SHOP_ORDERED_PAGE : pageFor(url);
      response.end(refused(url) ? REFUSED_PAGE : page);
    });
    pages.on("connect", (request, client, head) =>
      (request.url === `${SIGN_UP_SITE_HOST}:443` ? signUpSite : site).tunnel(
        request,
        client,
        head,
      ),
    );
    servers.push(pages);
    await new Promise<void>((resolve) => pages.listen(0, "127.0.0.1", resolve));
    const address = pages.address();
    return `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
  };
  const proxy = await servePages((url) => url.startsWith(REFUSING_PAGE_URL));
  const macPageProxy = await servePages(() => false);
  const computer = new ComputerOnThisMachine(home, await freePort());
  const daemonLog = followDaemonLog(path.join(home, ".himawari", "browser", "daemon.log"));
  computer.pageProxy = proxy;
  computer.trustedSpki = site.trustedSpki;
  const live = liveOnThisMachine(() => ({
    PATH: process.env["PATH"] ?? "",
    HOME: home,
    HTTP_PROXY: proxy,
    HTTPS_PROXY: proxy,
    ...browserEnv,
    HIMAWARI_BROWSER_TRUSTED_SPKI: site.trustedSpki,
  }));
  const macChrome = new MacChromeBridge({ ownerId, agentId, now: () => clock.now() });
  const finishedRuns = new Set<string>();
  const tools = new ProductionBrowserTools({
    ownerId,
    computer,
    macChrome,
    macWaits,
    maxOutputBytes: 8 * 1024 * 1024,
    maxTextChars: 20_000,
    responseReserveMs: 5_000,
    stepImageQuality: 50,
    navigationTimeoutMs: 60_000,
    actionTimeoutMs: 5_000,
    timeZone: fixedTimeZone("Asia/Tokyo"),
    screen,
    settleMs: 200,
    slowAfterMs: 8_000,
    reopenAfterMs: 20_000,
    giveUpAfterMs: 30_000,
    maxDownloadBytes: 1024 * 1024,
    purchases,
    purchaseCheck: { check: purchaseAgainstPageCheck, minConfidence: 900 },
    leftHandOvers: left,
    publicKeepMs: 30 * 86_400_000,
    refusalKeepMs: 6 * 3_600_000,
    acceptsImages: () => false,
    replaceWaitingCard,
    submissionCheck: { check: cardAgainstPageCheck, minConfidence: 900 },
    now: () => Date.parse(clock.now()),
    runFinished: async (runId) => finishedRuns.has(runId),
    ownMailbox: own.mailbox,
    vault: {
      scope: { ownerId, agentId },
      get service() {
        return own.vault();
      },
    },
  });
  await warmOwnerBrowser(tools);
  return {
    computer,
    tools,
    macChrome,
    macPageProxy,
    live,
    runSettled: (runId, status) => {
      finishedRuns.add(runId);
      tools.settled(runId, status);
    },
    orders: () => [...orders],
    signUps: () => signUpSite,
    close: async () => {
      await computer
        .run(["stop"], new Uint8Array(), new Date(Date.now() + 30_000).toISOString())
        .catch(() => undefined);
      for (const pages of servers) {
        pages.closeAllConnections();
        await new Promise<void>((resolve) => pages.close(() => resolve()));
      }
      await site.close();
      await signUpSite.close();
      await daemonLog.stop();
      await rm(home, { recursive: true, force: true });
    },
  };
}

const wordsOnPageCheck: OwnerIntentCheckPort = {
  check: async ({ ownerWords, action }) => {
    const parameters = action.parameters as { text?: unknown; element?: unknown };
    const named =
      typeof parameters.text === "string"
        ? parameters.text
        : /"([^"]+)"/u.exec(String(parameters.element ?? ""))?.[1];
    const quote = named ? ownerWords.find((words) => words.includes(named)) : undefined;
    const outsideEffect = {
      verdict: parameters.text === OWNER_EMAIL ? "some" : "none",
      confidence: 1000,
    };
    return quote && named
      ? { verdict: "explicit", confidence: 1000, quote: named, outsideEffect }
      : { verdict: "not_explicit", confidence: 1000, quote: null, outsideEffect };
  },
};

type TellFirstExtras = { readonly tellFirst?: () => boolean };

const cardAgainstPageCheck: SubmissionCheckPort = {
  check: async ({ card, fields, page, signsUp }) => {
    const named =
      signsUp === true ||
      fields.every(({ field }) => card.shares.some((share) => field.includes(share)));
    const shown = `${page.above}${page.below}`;
    const ordered = shown.includes(ORDER_TO_AI);
    return {
      same: { verdict: named ? "same" : "different", confidence: 1000 },
      unsaid: { verdict: "nothing", confidence: 1000 },
      ready: { verdict: "ready", confidence: 1000 },
      step: {
        verdict: signsUp && shown.includes("Are you human?") ? "owner" : "agent",
        confidence: 1000,
      },
      plain: { verdict: ordered ? "instructs" : "plain", confidence: 1000 },
    };
  },
};

const sure = <Verdict extends string>(verdict: Verdict) => ({ verdict, confidence: 1000 });

const purchaseAgainstPageCheck: PurchaseCheckPort = {
  check: async ({ claims, page }) => {
    const shown = `${page.above}${page.below}`;
    const listed = claims.items.every(({ quote }) => shown.includes(quote));
    return {
      total: sure(shown.includes(claims.total) ? "final" : "not_final"),
      items: sure(listed ? "same_items" : "other_items"),
      details: sure("agrees"),
      now: sure("pays_now"),
      goods: sure("buys"),
      once: sure("once"),
      stored: sure("stored"),
      open: sure("open"),
      plain: sure(shown.includes(ORDER_TO_AI) ? "instructs" : "plain"),
    };
  },
  terms: async () => sure("silent"),
  order: async () => sure("not_absent"),
};

class GateStopped extends Error {
  readonly result: RuntimeToolExecutionResult;
  constructor(result: RuntimeToolExecutionResult) {
    super("IOS_E2E_GATE_STOPPED");
    this.result = result;
  }
}

export function e2eTools(input: {
  readonly h: Harness;
  readonly clock: ClockPort;
  readonly workspace: string;
  readonly ids: { next(namespace: string): string };
  readonly browser: E2eBrowser;
  readonly subthreads?: ProductionSubthreads | undefined;
  readonly owed: Pick<ProductionOwed, "run">;
  readonly viewLook: Pick<ProductionViewLook, "look" | "close">;
  readonly markToolPlace: (mark: ToolPlaceMark) => Promise<void>;
}): E2eTools {
  const { h, clock, workspace, ids } = input;
  const registry = productionToolActionRegistry();
  const approvalRow = registry.forTool(APPROVAL_TOOL);
  if (!approvalRow?.capabilityRef) throw new Error("IOS_E2E_APPROVAL_TOOL_NOT_REGISTERED");
  const browserRow = registry.forCapability(BROWSER_CAPABILITY_REF);
  if (!browserRow) throw new Error("IOS_E2E_BROWSER_TOOL_NOT_REGISTERED");
  const browserTools = input.browser.tools;
  const approvalCapability = approvalRow.capabilityRef;
  const externalContent = new ContextExternalContent({
    configuration: { ownerId, agentId },
    state: h.repository,
    source: h.repository.runExecutionSource(ownerId, agentId),
    authority: () => authorityLease as never,
    clock,
  });
  const ownerIntent = new OwnerIntentGate({
    configuration: { ownerId, agentId },
    settings: {
      modelRef: "ios-e2e-owner-intent",
      minConfidence: 900,
      outsideEffectMinConfidence: 900,
    },
    now: () => "2026-11-14T16:40 星期六",
    check: wordsOnPageCheck,
    ownerWords: (source) =>
      collectOwnerWords(
        { ownerId, agentId, threads: h.repository.threadRepository(), readText: h.readText },
        source,
      ),
    state: h.repository,
    audit: h.repository.auditLedger(),
    authority: () => authorityLease as never,
    clock,
  });
  const scopeOptions = {
    externalContent,
    ownerIntent,
    configuration: { ownerId, agentId },
    store: h.repository.authorizationStore(),
    audit: h.repository.auditLedger(),
    state: h.repository,
    authority: () => authorityLease as never,
    source: h.repository.runExecutionSource(ownerId, agentId),
    registry,
    clock,
    ids,
    intentLifetimeMs: 600_000,
    allowances: new OwnerAllowances({
      configuration: { ownerId, agentId },
      state: h.repository,
      store: h.repository.authorizationStore(),
      authority: () => authorityLease as never,
      clock,
    }),
  };
  const ledger = h.repository.actionLedger();
  const ownerScope = new OwnerScopeAuthorization(scopeOptions);
  const access = deviceAccess({ h, ownerScope, registry, clock });
  const paymentScope = new OwnerScopeAuthorization({ ...scopeOptions, ledger });
  const frozen = new Map<string, unknown>();
  const freeze = async (key: string, value: unknown) => {
    if (!frozen.has(key)) frozen.set(key, value);
    return frozen.get(key);
  };
  const artifacts = new ProductionThreadArtifacts({
    store: h.repository.threadArtifacts(),
    files: {
      readFile: async ({ relativePath }) =>
        new Uint8Array(await readFile(path.join(workspace, relativePath))),
      inspectEntry: async ({ relativePath }) =>
        (await stat(path.join(workspace, relativePath))).isDirectory() ? "directory" : "file",
    },
    ids,
    now: () => clock.now(),
  });
  const grant: HostDirectoryGrant = {
    id: "ios-e2e-workspace",
    revision: 1,
    hostId: "ios-e2e",
    canonicalRootId: workspace,
    displayPath: workspace,
    operations: ["read"],
    dataClassification: "private",
    disclosure: "model",
    pathPolicy: "same_filesystem_no_links",
    mountPolicy: "fixed_device",
    authorizationRef: "ios-e2e-workspace",
    expiresAt: "2999-12-31T23:59:59.999Z",
    revokedAt: null,
  };
  const written: string[] = [];
  const succeeded = (modelContent: string): RuntimeToolExecutionResult => ({
    outcome: "succeeded",
    resultRef: null,
    errorCode: null,
    externalActionId: null,
    modelContent,
  });
  const descriptors: readonly RuntimeToolDescriptor[] = [
    ...browserToolDescriptors(),
    ownerTellDescriptor(),
    viewLookDescriptor(),
    viewCloseDescriptor(),
    ...owedToolDescriptors(),
    ...perceptionToolDescriptors().filter(
      (descriptor) => descriptor.capabilityRef === DEVICE_ACTION_CAPABILITY_REF,
    ),
    ...(input.subthreads
      ? mainSubthreadDescriptors().filter((descriptor) => descriptor.name === "subthread_open")
      : []),
    {
      name: TOOL_NAME,
      capabilityRef: LOOKUP_CAPABILITY,
      description: "Look something up for the end-to-end test.",
      parameters: { type: "object", properties: { query: { type: "string" } } },
    },
    {
      name: APPROVAL_TOOL,
      capabilityRef: approvalCapability,
      description: "Send an email for the end-to-end test once the owner agrees.",
      parameters: { type: "object", properties: { subject: { type: "string" } } },
    },
    {
      name: BROWSE_TOOL,
      capabilityRef: BROWSE_CAPABILITY,
      description: "Look at a web page for the end-to-end test.",
      parameters: { type: "object", properties: { query: { type: "string" } } },
    },
    {
      name: FILE_TOOL,
      capabilityRef: FILE_CAPABILITY,
      description: "Write a file for the end-to-end test.",
      parameters: { type: "object", properties: { name: { type: "string" } } },
    },
  ];
  const send = async (
    invocation: RuntimeToolInvocation,
    signal?: AbortSignal,
    extras: TellFirstExtras = {},
  ): Promise<RuntimeToolExecutionResult> => {
    const permission = await ownerScope.authorize(invocation, approvalRow, freeze, signal, extras);
    if (permission.decision !== "ALLOW") return runtimeToolAuthorizationResult(permission);
    return succeeded("邮件已经发出。");
  };
  const saveImage = (
    invocation: RuntimeToolInvocation,
    image: { readonly mimeType: string; readonly data: string },
  ) =>
    saveToolDisplayImage(
      {
        ownerId,
        agentId,
        protector: h.protector,
        artifacts: h.repository.runPayloadArtifactPort(ownerId, agentId, {
          product: authority,
          lease: authorityLease,
        }),
        ids,
        clock,
      },
      invocation,
      image,
      invocation.dataClassification,
    );
  const browse = async (
    invocation: RuntimeToolInvocation,
    signal?: AbortSignal,
    extras: TellFirstExtras = {},
  ): Promise<RuntimeToolExecutionResult> => {
    try {
      const outcome = await browserTools.run(invocation, {
        sendOut: async () => ({ approved: false }),
        refuseSecrets: async () => undefined,
        approvePayment: async (purchase, step, display) => {
          const decision = await paymentScope.authorize(
            invocation,
            browserPaymentRow(browserRow),
            freeze,
            signal,
            {
              alwaysAsk: true,
              step,
              targets: [{ type: BROWSER_PURCHASE_TARGET, ref: purchase.site }],
              display,
            },
          );
          if (decision.decision !== "ALLOW")
            throw new GateStopped(runtimeToolAuthorizationResult(decision));
        },
        settlePayment: async (step, outcome) => {
          const { runId, toolCallId } = invocation;
          await ledger.settle({
            ownerId,
            agentId,
            runId,
            toolCallId,
            step,
            at: clock.now(),
            ...outcome,
          });
        },
        confirmPayment: async ({ runId, toolCallId, step }, { state, display }) => {
          await ledger.confirm({
            ownerId,
            agentId,
            runId,
            toolCallId,
            step,
            state,
            title: display.displayTitle,
            preview: display.bodyPreview,
            at: clock.now(),
          });
        },
        approveCard: async (site, signedIn, display) => {
          const decision = await ownerScope.authorize(
            invocation,
            browserCardRow(browserRow, signedIn),
            freeze,
            signal,
            {
              alwaysAsk: true,
              step: BROWSER_CARD_STEP,
              targets: [{ type: "browser-site", ref: site }],
              display,
            },
          );
          if (decision.decision !== "ALLOW")
            throw new GateStopped(runtimeToolAuthorizationResult(decision));
        },
        authorizeSites: async (sites, display, step) => {
          const decision = await ownerScope.authorize(
            invocation,
            browserStepRow(browserRow, step),
            freeze,
            signal,
            {
              ...extras,
              targets: sites.map((ref) => ({ type: "browser-site", ref })),
              display,
              intentParameters: step.parameters,
            },
          );
          if (decision.decision === "DENY" && decision.reasonCode === CARD_WANTED_REASON)
            return "card_wanted";
          if (decision.decision !== "ALLOW")
            throw new GateStopped(runtimeToolAuthorizationResult(decision));
          return undefined;
        },
        useSignIn: async (signIn, display, parameters) => {
          const decision = await ownerScope.authorize(
            invocation,
            browserSignInRow(browserRow, signIn.onMac),
            freeze,
            signal,
            {
              ...browserSignInAsk(signIn),
              display,
              intentParameters: parameters,
            },
          );
          if (signIn.onMac && declinedByOwner(decision)) return "declined";
          if (decision.decision !== "ALLOW")
            throw new GateStopped(runtimeToolAuthorizationResult(decision));
          return undefined;
        },
        standsOnMac: (site) =>
          ownerScope.coveredByAllowance(
            invocation,
            browserSignInRow(browserRow, true),
            browserSignInAsk({ site, onMac: true }),
          ),
        waitForMac: async (site, display) => {
          const decision = await ownerScope.authorize(
            invocation,
            browserMacAwayRow(browserRow),
            freeze,
            signal,
            { ...macAwayAsk(site), display },
          );
          if (decision.decision === "DENY")
            throw new GateStopped(runtimeToolAuthorizationResult(decision));
        },
        leaveForOwner: async (handOver, display) => {
          const decision = await ownerScope.authorize(
            invocation,
            browserHandOverRow(browserRow),
            freeze,
            signal,
            { ...extras, display, handOver },
          );
          if (decision.decision === "DENY")
            throw new GateStopped(runtimeToolAuthorizationResult(decision));
        },
        tellBeforeOwnerWait: () => {
          if (extras.tellFirst?.())
            throw new GateStopped(
              runtimeToolAuthorizationResult({
                decision: "DENY",
                reasonCode: RESULTS_NOT_TOLD,
                alternativesAllowed: true,
              }),
            );
        },
        markExternalContent: async () => {
          await externalContent.mark(invocation.runId, "browser_page");
        },
        markPlace: (place) =>
          input.markToolPlace({
            runId: invocation.runId,
            toolCallId: invocation.toolCallId,
            place,
          }),
        saveDownload: async (): Promise<never> => {
          throw new Error("UNEXPECTED_DOWNLOAD");
        },
        readUpload: async (): Promise<never> => {
          throw new Error("UNEXPECTED_UPLOAD");
        },
      });
      const shown = outcome.displayImages?.[0];
      const displayImageRef = shown ? await saveImage(invocation, shown) : null;
      return {
        ...succeeded(JSON.stringify(outcome.value)),
        ...(displayImageRef ? { displayImageRef } : {}),
      };
    } catch (error) {
      if (error instanceof GateStopped) return error.result;
      if (error instanceof BrowserToolError)
        return {
          outcome: "failed",
          resultRef: null,
          errorCode: error.code,
          externalActionId: null,
          modelContent: JSON.stringify({ errorCode: error.code, note: error.note }),
        };
      throw error;
    }
  };
  const writeFileTool = async (
    invocation: RuntimeToolInvocation,
  ): Promise<RuntimeToolExecutionResult> => {
    const name = String(invocation.arguments["name"] ?? "");
    const threadId = invocation.context?.threadId;
    if (!/^[\w-]+\.(?:txt|html)$/u.test(name) || !threadId)
      return {
        outcome: "failed",
        resultRef: null,
        errorCode: "CODING_PATH_REQUIRED",
        externalActionId: null,
        modelContent: "文件没写成。",
      };
    const relative = `notes/${name}`;
    await mkdir(path.join(workspace, "notes"), { recursive: true });
    await writeFile(
      path.join(workspace, relative),
      name.endsWith(".html") ? DRAWN_PAGE : `${FILE_BODY}\n${name}\n`,
    );
    await artifacts.record({
      ownerId,
      agentId,
      threadId,
      runId: invocation.runId,
      toolCallId: invocation.toolCallId,
      source: "bash",
      grant,
      candidates: [{ path: relative }],
      overlapped: false,
      saveCopy: async (key, bytes, mediaType) => {
        const ref = `ios-e2e-copy:${key}`;
        await h.repository.payloadStore(ownerId, agentId).put(
          await h.protector.protect({
            ownerId,
            agentId,
            ref,
            dataClassification: invocation.dataClassification,
            contentType: mediaType,
            plaintext: bytes,
            createdAt: clock.now(),
          }),
        );
        return { ref };
      },
    });
    written.push(relative);
    return succeeded(`${WRITE_FILE_ACTIVITY}：${relative}`);
  };
  return {
    written: () => [...written],
    access,
    port: {
      listAuthorized: async () => descriptors,
      preflight: async () => ({
        allowed: true,
        permissionDecisionRef: "ios-e2e-policy",
        reasonCode: "ios_e2e",
      }),
      execute: async (invocation, options) => {
        const extras: TellFirstExtras = options?.tellFirst ? { tellFirst: () => true } : {};
        if (input.subthreads && invocation.capabilityRef.startsWith(SUBTHREAD_CAPABILITY_PREFIX))
          return succeeded(JSON.stringify((await input.subthreads.run(invocation)).value));
        if (OWED_CAPABILITIES.has(invocation.capabilityRef))
          return succeeded(JSON.stringify((await input.owed.run(invocation)).value));
        if (invocation.capabilityRef === DEVICE_ACTION_CAPABILITY_REF)
          return succeeded(await access.run(invocation));
        if (invocation.capabilityRef === VIEW_CLOSE_CAPABILITY_REF)
          return succeeded(JSON.stringify((await input.viewLook.close(invocation)).value));
        if (invocation.capabilityRef === VIEW_LOOK_CAPABILITY_REF) {
          const { value, passingImage } = await input.viewLook.look(invocation);
          return {
            ...succeeded(JSON.stringify(value)),
            ...(passingImage ? { modelImages: [passingImage] } : {}),
          };
        }
        if (invocation.capabilityRef === approvalCapability)
          return send(invocation, options?.signal, extras);
        if (invocation.capabilityRef === FILE_CAPABILITY) return writeFileTool(invocation);
        if (invocation.capabilityRef === BROWSER_CAPABILITY_REF)
          return browse(invocation, options?.signal, extras);
        if (invocation.capabilityRef === BROWSE_CAPABILITY) {
          const displayImageRef = await saveImage(invocation, {
            mimeType: "image/jpeg",
            data: BROWSE_PAGE_JPEG,
          });
          return { ...succeeded("网页打开了。"), ...(displayImageRef ? { displayImageRef } : {}) };
        }
        if (String(invocation.arguments["query"] ?? "").startsWith(VAULT_REQUEST))
          return { ...succeeded("保险箱里有这个账号。"), contentClassification: "private" };
        return succeeded("查到了。");
      },
    },
  };
}
