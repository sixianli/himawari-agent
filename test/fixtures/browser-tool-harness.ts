import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import {
  fixedTimeZone,
  type GovernedApprovalRequest,
  type RuntimeToolInvocation,
} from "@himawari-agent/application";
import { createRunId } from "@himawari-agent/domain";
import { openQualifiedDatabase } from "@himawari-agent/persistence-sqlite";
import type {
  UserComputerClient,
  UserComputerLiveMessage,
} from "@himawari-agent/runtime-sandbox/computers";
import { testTemporaryRoot } from "@himawari-agent/testing/temporary-root";
import { chromium } from "@playwright/test";
import { afterAll, beforeAll, expect } from "vitest";
import { ContextExternalContent } from "../../apps/agent-service/src/context-external-content.js";
import { OutboundContentGate } from "../../apps/agent-service/src/outbound-content-gate.js";
import { OwnerAllowances } from "../../apps/agent-service/src/owner-allowances.js";
import type { OwnerIntentConfirmation } from "../../apps/agent-service/src/owner-intent-gate.js";
import {
  CARD_WANTED_REASON,
  OwnerScopeAuthorization,
} from "../../apps/agent-service/src/owner-scope-authorization.js";
import { BrowserFileError } from "../../apps/agent-service/src/production-browser-files.js";
import {
  type LeftHandOvers,
  leftHandOvers,
} from "../../apps/agent-service/src/production-browser-hand-overs.js";
import {
  BROWSER_CAPABILITY_REF,
  BROWSER_CARD_STEP,
  BROWSER_PURCHASE_TARGET,
  BROWSER_SITE_TARGET,
  type BrowserComputer,
  type BrowserComputerExecInput,
  type BrowserComputerExecResult,
  BrowserToolError,
  type BrowserToolHooks,
  browserSignInAsk,
  ProductionBrowserTools,
  type ProductionBrowserToolsOptions,
} from "../../apps/agent-service/src/production-browser-tools.js";
import {
  declinedByOwner,
  macAwayAsk,
} from "../../apps/agent-service/src/production-mac-chrome-cards.js";
import { purchaseRecords } from "../../apps/agent-service/src/production-purchases.js";
import {
  browserCardRow,
  browserHandOverRow,
  browserMacAwayRow,
  browserPaymentRow,
  browserSignInRow,
  browserStepRow,
  productionToolActionRegistry,
} from "../../apps/agent-service/src/production-tool-actions.js";
import { openNetworkEgress } from "../../packages/runtime-sandbox/src/network-egress.ts";
import {
  CallAllowlist,
  normalizeAllowedDomains,
} from "../../packages/runtime-sandbox/src/user-computer/egress.ts";
import { ownPort } from "../../packages/runtime-sandbox/test/own-port.ts";
import { answerApproval } from "../support/answer-approval.ts";
import { PREINSTALLED_CHROMIUM } from "./chromium-launch.ts";
import { repositoryRoot } from "./product-path-harness.ts";
import {
  AGENT_ID,
  OWNER_ID,
  openRepository,
  RUN_ID,
  SERVICE_AUTHORITY,
} from "./sqlite-capability-invocation-fixture.js";

export const PROGRAM = path.join(
  repositoryRoot,
  "packages/runtime-sandbox/computer-image/himawari-browser.mjs",
);
export const CALL_MS = 90_000;
const RESERVE_MS = 5_000;
const PUBLIC_KEEP_MS = 30 * 86_400_000;
const REFUSAL_KEEP_MS = 6 * 3_600_000;

export const NO_CHROMIUM = "NO_CHROMIUM";

export function findChromium(
  configured: string | undefined,
  candidates: readonly string[],
): string {
  const executable = configured || candidates.find((candidate) => existsSync(candidate));
  if (!executable)
    throw new Error(
      `${NO_CHROMIUM}: 这台机器上没有 Chromium（找过 ${candidates.join("、")}），先跑 npx playwright install chromium`,
    );
  return executable;
}

export function chromiumExecutable(): string {
  return findChromium(process.env["HIMAWARI_CHROMIUM_PATH"], [
    chromium.executablePath(),
    PREINSTALLED_CHROMIUM,
  ]);
}

export function chromiumEnv(): Record<string, string> {
  return {
    PLAYWRIGHT_BROWSERS_PATH:
      process.env["PLAYWRIGHT_BROWSERS_PATH"] || path.join(homedir(), ".cache", "ms-playwright"),
    HIMAWARI_BROWSER_EXECUTABLE: chromiumExecutable(),
  };
}

export const freePort = ownPort;

export function liveOnThisMachine(
  environment: () => Record<string, string>,
): Pick<UserComputerClient, "live"> {
  return {
    live: ({ ownerId: _ownerId, ...first }) => {
      const child = spawn(process.execPath, [PROGRAM, "live"], {
        env: environment(),
        stdio: ["pipe", "pipe", "ignore"],
      });
      const listeners: ((message: UserComputerLiveMessage) => void)[] = [];
      const closers: (() => void)[] = [];
      let closed = false;
      let buffer = "";
      child.stdin.on("error", () => undefined);
      child.stdout.setEncoding("utf8");
      child.stdout.on("data", (chunk: string) => {
        buffer += chunk;
        for (;;) {
          const end = buffer.indexOf("\n");
          if (end < 0) break;
          const message = JSON.parse(buffer.slice(0, end)) as UserComputerLiveMessage;
          buffer = buffer.slice(end + 1);
          for (const listener of listeners) listener(message);
        }
      });
      child.once("close", () => {
        closed = true;
        for (const closer of closers) closer();
      });
      child.stdin.write(`${JSON.stringify(first)}\n`);
      return {
        send: (message) => {
          if (!closed) child.stdin.write(`${JSON.stringify(message)}\n`);
        },
        onMessage: (listener) => {
          listeners.push(listener);
        },
        onClose: (listener) => {
          if (closed) listener();
          else closers.push(listener);
        },
        close: () => {
          child.stdin.end();
        },
      };
    },
  };
}

function allowing(domains: readonly string[]): (target: string) => boolean {
  const allowlist = new CallAllowlist();
  allowlist.open(normalizeAllowedDomains(domains));
  return (target) => allowlist.allows(target);
}

export class ComputerOnThisMachine implements BrowserComputer {
  readonly calls: BrowserComputerExecInput[] = [];
  readonly home: string;
  started = false;
  readonly #port: number;
  readonly #token = "a".repeat(64);
  pageProxy: string | null = null;
  trustedSpki: string | null = null;

  constructor(home: string, port: number) {
    this.home = home;
    this.#port = port;
  }

  run(argv: readonly string[], stdin: Uint8Array, deadlineAt: string, signal?: AbortSignal) {
    this.started = true;
    const proxy = this.pageProxy ?? `http://job:${this.#token}@127.0.0.1:${this.#port}`;
    return new Promise<BrowserComputerExecResult>((resolve, reject) => {
      const child = spawn(process.execPath, [PROGRAM, ...argv], {
        env: {
          PATH: process.env["PATH"] ?? "",
          HOME: this.home,
          HTTP_PROXY: proxy,
          HTTPS_PROXY: proxy,
          ...chromiumEnv(),
          ...(this.trustedSpki ? { HIMAWARI_BROWSER_TRUSTED_SPKI: this.trustedSpki } : {}),
        },
        stdio: ["pipe", "pipe", "pipe"],
      });
      const stdout: Buffer[] = [];
      const stderr: Buffer[] = [];
      child.stdout.on("data", (chunk: Buffer) => stdout.push(chunk));
      child.stderr.on("data", (chunk: Buffer) => stderr.push(chunk));
      const timer = setTimeout(() => child.kill("SIGKILL"), Date.parse(deadlineAt) - Date.now());
      const cancel = () => child.kill("SIGKILL");
      signal?.addEventListener("abort", cancel, { once: true });
      child.once("error", reject);
      child.once("close", (code) => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", cancel);
        resolve({
          exitCode: code ?? -1,
          stdout: Buffer.concat(stdout),
          stderr: Buffer.concat(stderr),
          truncated: false,
        });
      });
      child.stdin.on("error", () => {});
      child.stdin.end(stdin);
    });
  }

  async exec(input: BrowserComputerExecInput): Promise<BrowserComputerExecResult> {
    this.calls.push(input);
    const egress =
      input.allowedDomains.length > 0 && this.pageProxy === null
        ? await openNetworkEgress(allowing(input.allowedDomains), async () => {}, {
            host: "127.0.0.1",
            port: this.#port,
            token: this.#token,
          })
        : null;
    try {
      const result = await this.run(
        input.argv.slice(1),
        input.stdin ?? new Uint8Array(),
        input.deadlineAt,
        input.signal,
      );
      if (result.stdout.byteLength > input.maxOutputBytes)
        return {
          ...result,
          stdout: result.stdout.subarray(0, input.maxOutputBytes),
          truncated: true,
        };
      return result;
    } finally {
      await egress?.close();
    }
  }
}

export type SavedDownload = Parameters<BrowserToolHooks["saveDownload"]>[0];
export const savedDownloads: SavedDownload[] = [];
export const computerFiles = new Map<string, Uint8Array>();

export let resource: Awaited<ReturnType<typeof openRepository>>;
export let computer: ComputerOnThisMachine;
export let ownerScope: OwnerScopeAuthorization;
export let allowances: OwnerAllowances;
export let externalContent: ContextExternalContent;
export let tools: ProductionBrowserTools;
export let handOvers: LeftHandOvers;
export let home = "";
let sequence = 0;
const registry = productionToolActionRegistry();
const frozen = new Map<string, unknown>();
const freeze = async (key: string, value: unknown) => {
  if (!frozen.has(key)) frozen.set(key, value);
  return frozen.get(key);
};
export const outboundContent = new OutboundContentGate({
  context: async () => ({ ownerWords: [], task: null }),
  readLocale: async () => null,
});
export const stepFinding: {
  of: (parameters: Readonly<Record<string, unknown>>) => OwnerIntentConfirmation;
} = { of: () => ({ confirmed: false, outsideEffect: "not_judged" }) };
const row = registry.forCapability(BROWSER_CAPABILITY_REF);

export function installBrowserToolHarness(): void {
  beforeAll(async () => {
    resource = await openRepository();
    const { repository } = resource;
    const database = openQualifiedDatabase(path.join(resource.stateRoot, "product.sqlite"));
    database
      .prepare(
        `INSERT INTO thread_messages (
        id, owner_id, agent_id, thread_id, revision, sequence, role, content_ref,
        classification, committed_at, run_id, message_status
      ) VALUES ('fixture-source', ?, ?, 'thread-capability-invocation', 0, 1, 'owner',
        'payload-capability-invocation-trigger', 'private', ?, ?, 'committed')`,
      )
      .run(OWNER_ID, AGENT_ID, new Date().toISOString(), RUN_ID);
    database.close();
    const clock = { now: () => new Date().toISOString() };
    const ids = { next: (scope: string) => `${scope}:browser:${++sequence}` };
    const store = repository.authorizationStore();
    externalContent = new ContextExternalContent({
      configuration: { ownerId: OWNER_ID, agentId: AGENT_ID },
      state: repository,
      source: repository.runExecutionSource(OWNER_ID, AGENT_ID),
      authority: () => SERVICE_AUTHORITY.lease,
      clock,
    });
    allowances = new OwnerAllowances({
      configuration: { ownerId: OWNER_ID, agentId: AGENT_ID },
      state: repository,
      store,
      authority: () => SERVICE_AUTHORITY.lease,
      clock,
    });
    ownerScope = new OwnerScopeAuthorization({
      externalContent,
      allowances,
      ownerIntent: { confirm: async (input) => stepFinding.of(input.parameters ?? {}) },
      configuration: { ownerId: OWNER_ID, agentId: AGENT_ID },
      store,
      audit: repository.auditLedger(),
      state: repository,
      authority: () => SERVICE_AUTHORITY.lease,
      source: repository.runExecutionSource(OWNER_ID, AGENT_ID),
      registry,
      clock,
      ids,
      intentLifetimeMs: 600_000,
      ledger: ledger(),
    });
    home = await mkdtemp(path.join(testTemporaryRoot(), "browser-home-"));
    computer = new ComputerOnThisMachine(home, await freePort());
    handOvers = leftHandOvers({ ownerId: OWNER_ID, agentId: AGENT_ID, store });
    tools = browserTools();
  }, CALL_MS);

  afterAll(async () => {
    if (computer?.started)
      await computer.run(["stop"], new Uint8Array(), new Date(Date.now() + CALL_MS).toISOString());
    await resource?.repository.close();
    if (resource) await rm(resource.stateRoot, { recursive: true, force: true });
    if (home) await rm(home, { recursive: true, force: true });
  }, CALL_MS);
}

export const ledger = () => resource.repository.actionLedger();

export const storedPurchases = () =>
  purchaseRecords({
    configuration: { ownerId: OWNER_ID, agentId: AGENT_ID },
    state: resource.repository,
    authority: () => SERVICE_AUTHORITY.lease,
    clock: { now: () => new Date().toISOString() },
  });

export function browserTools(
  overrides: Partial<ProductionBrowserToolsOptions> = {},
): ProductionBrowserTools {
  return new ProductionBrowserTools({
    ownerId: OWNER_ID,
    computer,
    maxOutputBytes: 8 * 1024 * 1024,
    maxTextChars: 20_000,
    responseReserveMs: RESERVE_MS,
    stepImageQuality: 50,
    navigationTimeoutMs: 60_000,
    actionTimeoutMs: 5_000,
    timeZone: fixedTimeZone("Asia/Tokyo"),
    screen: { current: () => undefined },
    settleMs: 200,
    slowAfterMs: 8_000,
    reopenAfterMs: 20_000,
    giveUpAfterMs: 30_000,
    maxDownloadBytes: 8 * 1024 * 1024,
    leftHandOvers: handOvers,
    purchases: storedPurchases(),
    macWaits: { again: async () => undefined },
    publicKeepMs: PUBLIC_KEEP_MS,
    runFinished: async () => false,
    refusalKeepMs: REFUSAL_KEEP_MS,
    acceptsImages: (modelRef) => modelRef === "model-with-images",
    now: () => Date.now(),
    readLocale: async () =>
      (await resource.repository.ownerPreferences().read({ ownerId: OWNER_ID, agentId: AGENT_ID }))
        .locale,
    ...overrides,
  });
}

export function call(
  toolCallId: string,
  args: Record<string, unknown>,
  modelRef = "model-text-only",
): RuntimeToolInvocation {
  return {
    runId: createRunId(RUN_ID),
    toolCallId,
    capabilityRef: BROWSER_CAPABILITY_REF,
    arguments: args as RuntimeToolInvocation["arguments"],
    dataClassification: "private",
    executionDeadlineAt: new Date(Date.now() + CALL_MS).toISOString(),
    context: { threadId: "thread-capability-invocation", modelRef } as never,
  };
}

export class Stopped extends Error {
  readonly decision: string;
  constructor(decision: string) {
    super(decision);
    this.decision = decision;
  }
}

export async function use(
  invocation: RuntimeToolInvocation,
  browserTools = tools,
  signal?: AbortSignal,
) {
  if (!row) throw new Error("browser row missing");
  const running = browserTools.run(invocation, {
    sendOut: async () => ({ approved: false }),
    refuseSecrets: async (outgoing) => {
      if (outboundContent.carriesSecret(outgoing)) throw new Stopped("OUTBOUND_SECRET_NOT_SENT");
    },
    approveCard: async (site, signedIn, display) => {
      const decision = await ownerScope.authorize(
        invocation,
        browserCardRow(row, signedIn),
        freeze,
        undefined,
        {
          alwaysAsk: true,
          step: BROWSER_CARD_STEP,
          targets: [{ type: BROWSER_SITE_TARGET, ref: site }],
          display,
        },
      );
      if (decision.decision !== "ALLOW") throw new Stopped(JSON.stringify(decision).slice(0, 300));
    },
    approvePayment: async (purchase, step, display) => {
      const decision = await ownerScope.authorize(
        invocation,
        browserPaymentRow(row),
        freeze,
        undefined,
        {
          alwaysAsk: true,
          step,
          targets: [{ type: BROWSER_PURCHASE_TARGET, ref: purchase.site }],
          display,
        },
      );
      if (decision.decision !== "ALLOW") throw new Stopped(JSON.stringify(decision).slice(0, 300));
    },
    settlePayment: async (step, outcome) => {
      const { runId, toolCallId } = invocation;
      const at = new Date().toISOString();
      await ledger().settle({
        ownerId: OWNER_ID,
        agentId: AGENT_ID,
        runId,
        toolCallId,
        step,
        at,
        ...outcome,
      });
    },
    confirmPayment: async ({ runId, toolCallId, step }, { state, display }) => {
      await ledger().confirm({
        ownerId: OWNER_ID,
        agentId: AGENT_ID,
        runId,
        toolCallId,
        step,
        state,
        title: display.displayTitle,
        preview: display.bodyPreview,
        at: new Date().toISOString(),
      });
    },
    authorizeSites: async (sites, display, step) => {
      const decision = await ownerScope.authorize(
        invocation,
        browserStepRow(row, step),
        freeze,
        undefined,
        {
          targets: sites.map((ref) => ({ type: BROWSER_SITE_TARGET, ref })),
          display,
          intentParameters: step.parameters,
        },
      );
      if (decision.decision === "DENY" && decision.reasonCode === CARD_WANTED_REASON)
        return "card_wanted";
      if (decision.decision !== "ALLOW") throw new Stopped(JSON.stringify(decision).slice(0, 300));
      return undefined;
    },
    useSignIn: async (signIn, display, parameters) => {
      const decision = await ownerScope.authorize(
        invocation,
        browserSignInRow(row, signIn.onMac),
        freeze,
        undefined,
        {
          ...browserSignInAsk(signIn),
          display,
          intentParameters: parameters,
        },
      );
      if (signIn.onMac && declinedByOwner(decision)) return "declined";
      if (decision.decision !== "ALLOW") throw new Stopped(JSON.stringify(decision).slice(0, 300));
      return undefined;
    },
    standsOnMac: (site) =>
      ownerScope.coveredByAllowance(
        invocation,
        browserSignInRow(row, true),
        browserSignInAsk({ site, onMac: true }),
      ),
    waitForMac: async (site, display) => {
      const decision = await ownerScope.authorize(
        invocation,
        browserMacAwayRow(row),
        freeze,
        undefined,
        { ...macAwayAsk(site), display },
      );
      if (decision.decision === "DENY") throw new Stopped(JSON.stringify(decision).slice(0, 300));
    },
    leaveForOwner: async (handOver, display) => {
      const decision = await ownerScope.authorize(
        invocation,
        browserHandOverRow(row),
        freeze,
        undefined,
        { display, handOver },
      );
      if (decision.decision === "DENY") throw new Stopped(JSON.stringify(decision).slice(0, 300));
    },
    tellBeforeOwnerWait: () => undefined,
    markExternalContent: async () => {
      await externalContent.mark(invocation.runId, "browser_page");
    },
    markPlace: async () => undefined,
    saveDownload: async (download) => {
      savedDownloads.push(download);
      return `saved ${download.name}`;
    },
    readUpload: async (file) => {
      const bytes = computerFiles.get(file);
      if (!bytes) throw new BrowserFileError("FILE_NOT_FOUND");
      return { name: path.basename(file), bytes };
    },
    ...(signal ? { signal } : {}),
  });
  return running.catch((error: unknown) => {
    if (error instanceof BrowserToolError && error.detail)
      error.stack = `${error.stack}\n    detail: ${error.detail}`;
    throw error;
  });
}

export async function ownerSignedInTo(...hosts: readonly string[]): Promise<void> {
  const at = new Date().toISOString();
  const folder = path.join(home, ".himawari/browser");
  await mkdir(folder, { recursive: true, mode: 0o700 });
  await writeFile(
    path.join(folder, "signed-in.json"),
    JSON.stringify(Object.fromEntries(hosts.map((host) => [host, at]))),
  );
}

export async function pendingAll(): Promise<readonly GovernedApprovalRequest[]> {
  const all = (await resource.repository
    .authorizationStore()
    .listApprovals(OWNER_ID, AGENT_ID)) as readonly GovernedApprovalRequest[];
  return all.filter(({ status }) => status === "pending");
}

export function endRun(): void {
  const database = openQualifiedDatabase(path.join(resource.stateRoot, "product.sqlite"));
  try {
    database.prepare("UPDATE runs SET status = 'completed' WHERE id = ?").run(RUN_ID);
  } finally {
    database.close();
  }
}

export async function pending(): Promise<GovernedApprovalRequest> {
  const waiting = await pendingAll();
  expect(waiting).toHaveLength(1);
  return waiting[0] as GovernedApprovalRequest;
}

export async function pendingCount(): Promise<number> {
  return (await pendingAll()).length;
}

export function respond(
  approval: GovernedApprovalRequest,
  decision: "approved" | "denied",
  recentAuthenticationRef: string | null = null,
  purchase = approval.display?.purchase ?? null,
) {
  return answerApproval(
    resource.repository.authorizationStore(),
    approval,
    decision,
    (scope) => `${scope}:respond:${++sequence}`,
    recentAuthenticationRef,
    purchase,
  );
}

export async function approveThenUse(
  invocation: RuntimeToolInvocation,
  allowFor?: "this_task" | "always",
  browserTools = tools,
) {
  await expect(use(invocation, browserTools)).rejects.toBeInstanceOf(Stopped);
  const approval = await pending();
  await respond(approval, "approved");
  if (allowFor) await allowances.set({ approvalRequestId: approval.id, allowFor, days: null });
  return use(invocation, browserTools);
}

export function refOf(text: string, pattern: RegExp): string {
  for (const line of text.split("\n"))
    for (const match of line.matchAll(/\[((?:f\d+)?e\d+) ([a-z]+) "([^"]*)"/gu))
      if (pattern.test(`${match[2]} ${match[3]}`)) return match[1] as string;
  throw new Error(`no element matching ${pattern} in:\n${text.slice(0, 2000)}`);
}
