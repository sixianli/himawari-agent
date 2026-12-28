import { mkdtemp, rm } from "node:fs/promises";
import path from "node:path";
import {
  fixedTimeZone,
  type RuntimeToolInvocation,
  type VaultScope,
  VaultService,
} from "@himawari-agent/application";
import { createRunId } from "@himawari-agent/domain";
import { NodeVaultCrypto } from "@himawari-agent/platform-node";
import { VaultTestPhone } from "@himawari-agent/testing";
import { testTemporaryRoot } from "@himawari-agent/testing/temporary-root";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ProcessBrowserMemory } from "../../apps/agent-service/src/production-browser-memory.ts";
import {
  BROWSER_CAPABILITY_REF,
  deviceBrowser,
  ProductionBrowserTools,
  type ProductionBrowserToolsOptions,
} from "../../apps/agent-service/src/production-browser-tools.ts";
import { ComputerOnThisMachine, freePort } from "../fixtures/browser-tool-harness.ts";
import { NO_PAYMENT_HOOKS, NO_PURCHASES } from "../fixtures/no-purchases.ts";
import { openRestartableService, type ServiceForTools } from "../fixtures/restartable-service.ts";
import { SIGN_IN_SITE, type SignInSite, startSignInSite } from "../fixtures/sign-in-site.ts";

const TEST_MS = 180_000;
const OWNER = "owner-restartable";

let home = "";
let site: SignInSite;
let computer: ComputerOnThisMachine;
let loginRefs: { username: string; password: string; button: string };
const closers: (() => Promise<void>)[] = [];
const MATCHES = {
  same: { verdict: "same", confidence: 980 },
  unsaid: { verdict: "nothing", confidence: 980 },
  ready: { verdict: "ready", confidence: 980 },
  step: { verdict: "agent", confidence: 980 },
  plain: { verdict: "plain", confidence: 980 },
} as const;

const LOOKING = "thread-browser-look";
const pageWaits = { slowAfterMs: 8_000, reopenAfterMs: 20_000, giveUpAfterMs: 30_000 };

function browserTools(options: Partial<ProductionBrowserToolsOptions> = {}) {
  return new ProductionBrowserTools({
    ownerId: OWNER,
    computer,
    maxOutputBytes: 8 * 1024 * 1024,
    maxTextChars: 20_000,
    responseReserveMs: 5_000,
    stepImageQuality: 50,
    navigationTimeoutMs: 60_000,
    actionTimeoutMs: 5_000,
    ...pageWaits,
    timeZone: fixedTimeZone("Asia/Tokyo"),
    screen: { current: () => undefined },
    settleMs: 200,
    maxDownloadBytes: 1024 * 1024,
    leftHandOvers: { waiting: async () => [], waitingForMac: async () => [] },
    macWaits: { again: async () => undefined },
    publicKeepMs: 30 * 86_400_000,
    refusalKeepMs: 6 * 3_600_000,
    runFinished: async () => true,
    purchases: NO_PURCHASES,
    acceptsImages: () => false,
    now: () => Date.now(),
    ...options,
  });
}

function step(args: Record<string, unknown>, threadId = LOOKING): RuntimeToolInvocation {
  return {
    runId: createRunId("run-browser-look"),
    toolCallId: `look:${JSON.stringify(args)}`,
    capabilityRef: BROWSER_CAPABILITY_REF,
    capabilityHandleRef: null,
    arguments: args as RuntimeToolInvocation["arguments"],
    dataClassification: "private",
    executionDeadlineAt: new Date(Date.now() + 90_000).toISOString(),
    context: { threadId, modelRef: "model" } as never,
  };
}

const allowed = {
  ...NO_PAYMENT_HOOKS,
  sendOut: async () => ({ approved: false }),
  tellBeforeOwnerWait: () => undefined,
  refuseSecrets: async () => undefined,
  approveCard: async (): Promise<never> => {
    throw new Error("UNEXPECTED_CARD");
  },
  standsOnMac: async () => false,
  waitForMac: async (): Promise<never> => {
    throw new Error("UNEXPECTED_CARD");
  },
  useSignIn: async () => undefined,
  markPlace: async () => undefined,
  authorizeSites: async () => undefined,
  leaveForOwner: async (): Promise<never> => {
    throw new Error("UNEXPECTED_HAND_OVER");
  },
  markExternalContent: async () => undefined,
  saveDownload: async (): Promise<never> => {
    throw new Error("UNEXPECTED_DOWNLOAD");
  },
  readUpload: async (): Promise<never> => {
    throw new Error("UNEXPECTED_UPLOAD");
  },
};

async function turnOff() {
  await computer?.run(["stop"], new Uint8Array(), new Date(Date.now() + 90_000).toISOString());
}

async function look(args: Record<string, unknown>, threadId = LOOKING) {
  return (await browserTools().run(step(args, threadId), allowed)).value as {
    readonly page: { readonly url: string };
    readonly text: string;
  };
}

async function openLogin(threadId: string) {
  const { text } = await look({ action: "open", url: `${SIGN_IN_SITE}/login` }, threadId);
  const [username, password] = [...text.matchAll(/\[(e\d+) textbox "[^"]*"/gu)].map(
    (match) => match[1] as string,
  );
  const button = /\[(e\d+) button "Login"/u.exec(text)?.[1];
  if (!username || !password || !button) throw new Error(`LOGIN_PAGE_UNREADABLE ${text}`);
  return { username, password, button };
}

beforeAll(async () => {
  home = await mkdtemp(path.join(testTemporaryRoot(), "browser-restart-home-"));
  site = await startSignInSite();
  computer = new ComputerOnThisMachine(home, await freePort());
  computer.pageProxy = site.proxy;
  computer.trustedSpki = site.trustedSpki;
}, TEST_MS);

afterAll(async () => {
  await turnOff();
  await site?.close();
  if (home) await rm(home, { recursive: true, force: true });
}, TEST_MS);

beforeEach(async () => {
  await turnOff();
  await look({ action: "open", url: `${SIGN_IN_SITE}/logout` });
  loginRefs = await openLogin(LOOKING);
}, TEST_MS);

afterEach(async () => {
  for (const close of closers.splice(0).reverse()) await close();
});

const browserCall = (id: string, args: Record<string, unknown>) => ({
  id,
  name: "browser",
  arguments: args,
});

const sentToModel = (request: unknown) =>
  JSON.stringify((request as { readonly messages: unknown }).messages);

async function open(
  toolBatches: Parameters<typeof openRestartableService>[0]["toolBatches"],
  options: (service: ServiceForTools) => Partial<ProductionBrowserToolsOptions> = () => ({}),
) {
  const running: { browser?: ProductionBrowserTools } = {};
  const service = await openRestartableService({
    toolBatches,
    answers: ["办好了"],
    systemClock: true,
    onRunSettled: (runId, status) => running.browser?.settled(runId, status),
    tools: (parts) => {
      running.browser = browserTools({
        memory: parts.browserMemory,
        leftHandOvers: parts.leftHandOvers,
        ...options(parts),
      });
      return { browser: running.browser };
    },
  });
  closers.push(() => service.close());
  expect(await openLogin(service.threadId)).toEqual(loginRefs);
  return {
    service,
    stopped: (runId: string) => running.browser?.approvalOver(runId),
    signInFromPhone: (values: Record<string, string>) =>
      deviceBrowser({
        ownerId: service.ownerId,
        agentId: service.agentId,
        threads: { threadVisible: async ({ threadId }) => threadId === service.threadId },
        tools: running.browser as ProductionBrowserTools,
      }).signIn({ threadId: service.threadId, values }),
  };
}

describe("a browser step that waits for the owner survives a new version taking over", () => {
  it(
    "keeps the hand-over card through two restarts and still takes the login typed on the phone",
    async () => {
      const { username, password } = loginRefs;
      const { service, signInFromPhone } = await open([
        [
          browserCall("hand", {
            action: "hand_over",
            reason: "请你登录",
            fields: { username, password },
          }),
        ],
      ]);
      const runId = await service.ownerSays();
      await service.pump();
      const [card] = await service.waitingCards();
      expect(card?.display?.handOver?.url).toBe(`${SIGN_IN_SITE}/login`);
      expect(await service.statusOf(runId)).toBe("completed");
      const before = site.signIns();
      await service.restart();
      await service.restart();
      expect((await service.waitingCards()).map(({ id }) => id)).toEqual([card?.id]);
      expect(await signInFromPhone(site.login)).toMatchObject({
        kind: "filled",
        filled: ["username", "password"],
      });
      expect(site.signIns()).toBe(before + 1);
      await service.answer(card, true);
      await service.pump();
      expect(service.failures).toEqual([]);
      expect(await service.waitingCards()).toEqual([]);
    },
    TEST_MS,
  );

  it(
    "clicks once in the page it was on when the owner approves after a restart",
    async () => {
      const { service } = await open([
        [browserCall("click", { action: "click", ref: loginRefs.button })],
      ]);
      const runId = await service.ownerSays();
      await service.pump();
      const [card] = await service.waitingCards();
      expect(card).toBeDefined();
      await service.restart();
      await service.answer(card, true);
      await service.pump();
      expect(service.failures).toEqual([]);
      expect(await service.statusOf(runId)).toBe("completed");
      expect(sentToModel(service.observed.at(-1))).toContain(`${SIGN_IN_SITE}/login`);
      expect(await service.waitingCards()).toEqual([]);
    },
    TEST_MS,
  );

  it.each(["approves", "declines", "stops the job"])(
    "[ADR-0415] tells the browser to keep the page while a card waits, and lets it go once the owner %s",
    async (then) => {
      const { service, stopped } = await open([
        [browserCall("click", { action: "click", ref: loginRefs.button })],
      ]);
      const from = computer.calls.length;
      const heldFor = () =>
        computer.calls
          .slice(from)
          .map(({ stdin }) => JSON.parse(new TextDecoder().decode(stdin) || "{}"))
          .filter(({ action, approval }) => action === "ask_owner" && approval === true)
          .map(({ session, waiting }) => ({ session, waiting }));
      const runId = await service.ownerSays();
      await service.pump();
      const [card] = await service.waitingCards();
      const page = { session: expect.stringMatching(/^[0-9a-f]{16,64}$/) };
      expect(heldFor()).toEqual([{ ...page, waiting: true }]);
      if (then === "stops the job") stopped(runId);
      else {
        await service.answer(card, then === "approves");
        await service.pump();
      }
      await vi.waitFor(() =>
        expect(heldFor()).toEqual([
          { ...page, waiting: true },
          { ...page, waiting: false },
        ]),
      );
    },
    TEST_MS,
  );

  it(
    "submits once what one card said when the owner approves that card after a restart",
    async () => {
      const { button } = loginRefs;
      const card = {
        title: "Sign in to the test site?",
        rows: [{ label: "Site", value: SIGN_IN_SITE }],
        shares: [],
        also: [],
      };
      const { service } = await open(
        [[browserCall("submit", { action: "submit", ref: button, card })]],
        () => ({
          submissionCheck: {
            check: { check: async () => MATCHES },
            minConfidence: 900,
            timeoutMs: 5_000,
          },
        }),
      );
      const runId = await service.ownerSays();
      await service.pump();
      const [waiting] = await service.waitingCards();
      expect(waiting?.display?.displayTitle).toBe(card.title);
      await service.restart();
      await service.answer(waiting, true);
      await service.pump();
      expect(service.failures).toEqual([]);
      expect(await service.statusOf(runId)).toBe("completed");
      expect(sentToModel(service.observed.at(-1))).toContain(`${SIGN_IN_SITE}/login`);
      expect(await service.waitingCards()).toEqual([]);
    },
    TEST_MS,
  );

  it(
    "asks for the saved password again after the update instead of failing or reporting a refusal",
    async () => {
      const { username, password } = loginRefs;
      const scope = { ownerId: OWNER, agentId: "agent-restartable" } as unknown as VaultScope;
      const phone = new VaultTestPhone();
      const asked: { vault: VaultService; requestId: string }[] = [];
      const running: { vault?: VaultService } = {};
      const login = phone.add({
        name: "test site",
        kind: "login",
        origins: [SIGN_IN_SITE],
        values: { ...site.login },
      });
      const signIn = (id: string) =>
        browserCall(id, {
          action: "sign_in",
          item: login.id,
          fields: { username, password },
          submit: true,
          purpose: "登录",
        });
      const tellOwner = {
        id: "tell",
        name: "user_tell",
        arguments: { text: "刚换了新版本，密码要再问你一次" },
      };
      const { service } = await open(
        [[signIn("first")], [tellOwner, signIn("second")]],
        (parts) => {
          const vault = new VaultService({
            store: parts.vaultStore,
            crypto: new NodeVaultCrypto(),
            notifier: {
              approvalNeeded: async ({ requestId }) => {
                asked.push({ vault, requestId });
              },
            },
            now: () => new Date(),
          });
          running.vault = vault;
          return { vault: { scope, service: vault } };
        },
      );
      await (running.vault as VaultService).applyDeviceChange(scope, login.change);
      const before = site.signIns();
      const runId = await service.ownerSays();
      const working = service.pump();
      await vi.waitFor(() => expect(asked).toHaveLength(1), { timeout: 60_000 });
      const oldVault = running.vault as VaultService;
      const settled = await service.handOver(() => oldVault.handOver());
      await working.catch(() => undefined);
      expect(settled).toEqual({ paused: 1, unsettled: 0 });
      expect(sentToModel(service.observed.at(-1))).toContain("VAULT_ASK_AGAIN");
      const resumed = service.pump();
      await vi.waitFor(() => expect(asked).toHaveLength(2), { timeout: 60_000 });
      const again = asked[1] as (typeof asked)[number];
      const request = (await again.vault.snapshot(scope)).pending.find(
        ({ id }) => id === again.requestId,
      );
      if (!request) throw new Error("VAULT_REQUEST_MISSING");
      await again.vault.approve(
        scope,
        { deviceId: "device-vault-phone-0001", confirmed: true },
        await phone.approval({ request, deviceId: "device-vault-phone-0001" }),
      );
      await resumed;
      expect(await service.statusOf(runId)).toBe("completed");
      expect(site.signIns()).toBe(before + 1);
      expect(service.failures).toEqual([]);
    },
    TEST_MS,
  );
});

describe("the owner's own Chrome on the Mac", () => {
  it("is still where the next step goes after a restart, and the cloud browser is left alone", async () => {
    const memory = new ProcessBrowserMemory();
    const steps: string[] = [];
    const macChrome = {
      connected: () => true,
      release: () => undefined,
      exec: async (request: Readonly<Record<string, unknown>>) => {
        steps.push(String(request["action"]));
        return { ok: true, page: { url: `${SIGN_IN_SITE}/login`, title: "Mac" }, text: "" };
      },
    };
    await browserTools({ memory, macChrome }).run(
      step({
        action: "open",
        where: "mac",
        because: "asked",
        purpose: "看有没有新消息",
        url: `${SIGN_IN_SITE}/login`,
      }),
      allowed,
    );
    const restarted = browserTools({ memory, macChrome });
    expect(restarted.onMac(await restarted.shownSession(LOOKING))).toBe(true);
    await restarted.run(step({ action: "click", ref: "e1" }), allowed);
    expect(steps).toEqual(["open", "status", "click"]);
  });
});
