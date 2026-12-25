import { mkdtemp, readFile, rm } from "node:fs/promises";
import { connect } from "node:net";
import path from "node:path";
import {
  type ApprovalHandOver,
  fixedTimeZone,
  type RuntimeToolInvocation,
} from "@himawari-agent/application";
import { createRunId } from "@himawari-agent/domain";
import { testTemporaryRoot } from "@himawari-agent/testing/temporary-root";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { LeftHandOver } from "../../apps/agent-service/src/production-browser-hand-overs.js";
import {
  BROWSER_CAPABILITY_REF,
  BrowserToolError,
  deviceBrowser,
  ProductionBrowserTools,
} from "../../apps/agent-service/src/production-browser-tools.js";
import { ComputerOnThisMachine, freePort } from "../fixtures/browser-tool-harness.ts";
import { NO_PAYMENT_HOOKS, NO_PURCHASES } from "../fixtures/no-purchases.js";
import {
  SIGN_IN_SITE,
  SIGN_IN_SITE_HOST,
  type SignInSite,
  startSignInSite,
} from "../fixtures/sign-in-site.ts";

const CALL_MS = 90_000;
const SITE = SIGN_IN_SITE;
const HOST = SIGN_IN_SITE_HOST;
const RUN = "run-browser-app-sign-in";
const THREAD = "thread-browser-app-sign-in";
const OWNER_ID = "owner-browser-app-sign-in";
const AGENT_ID = "agent-browser-app-sign-in";

let home = "";
let site: SignInSite;
let computer: ComputerOnThisMachine;
let tools: ProductionBrowserTools;
let device: ReturnType<typeof deviceBrowser>;
let login = { username: "", password: "" };
let sequence = 0;
const waiting: LeftHandOver[] = [];

beforeAll(async () => {
  home = await mkdtemp(path.join(testTemporaryRoot(), "browser-app-sign-in-home-"));
  site = await startSignInSite();
  computer = new ComputerOnThisMachine(home, await freePort());
  computer.pageProxy = site.proxy;
  computer.trustedSpki = site.trustedSpki;
  tools = new ProductionBrowserTools({
    ownerId: OWNER_ID,
    computer,
    maxOutputBytes: 8 * 1024 * 1024,
    maxTextChars: 20_000,
    responseReserveMs: 5_000,
    stepImageQuality: 50,
    navigationTimeoutMs: 60_000,
    actionTimeoutMs: 5_000,
    timeZone: fixedTimeZone("Asia/Tokyo"),
    screen: { current: () => undefined },
    settleMs: 200,
    slowAfterMs: 8_000,
    reopenAfterMs: 20_000,
    giveUpAfterMs: 30_000,
    maxDownloadBytes: 1024 * 1024,
    purchases: NO_PURCHASES,
    leftHandOvers: {
      waiting: async (threadId) => waiting.filter((left) => left.threadId === threadId),
    },
    publicKeepMs: 30 * 86_400_000,
    runFinished: async () => false,
    acceptsImages: () => false,
    now: () => Date.now(),
  });
  device = deviceBrowser({
    ownerId: OWNER_ID,
    agentId: AGENT_ID,
    threads: { threadVisible: async ({ threadId }) => threadId === THREAD },
    tools,
  });
}, CALL_MS);

afterAll(async () => {
  await computer?.run(["stop"], new Uint8Array(), new Date(Date.now() + CALL_MS).toISOString());
  await site?.close();
  if (home) await rm(home, { recursive: true, force: true });
}, CALL_MS);

function call(args: Record<string, unknown>): RuntimeToolInvocation {
  return {
    runId: createRunId(RUN),
    toolCallId: `call:${++sequence}`,
    capabilityRef: BROWSER_CAPABILITY_REF,
    capabilityHandleRef: null,
    arguments: { browser: "owner", ...args } as RuntimeToolInvocation["arguments"],
    dataClassification: "private",
    executionDeadlineAt: new Date(Date.now() + CALL_MS).toISOString(),
    context: { threadId: THREAD, modelRef: "model-text-only" } as never,
  };
}

const hooks = {
  sendOut: async () => ({ approved: false }),
  refuseSecrets: async () => undefined,
  ...NO_PAYMENT_HOOKS,
  approveCard: async (): Promise<never> => {
    throw new Error("UNEXPECTED_CARD");
  },
  authorizeSites: async () => undefined,
  leaveForOwner: async (handOver: ApprovalHandOver) => {
    waiting.unshift({ id: `card:${++sequence}`, threadId: THREAD, runId: RUN, handOver });
  },
  tellBeforeOwnerWait: () => undefined,
  markExternalContent: async () => undefined,
  markPlace: async () => undefined,
  saveDownload: async (): Promise<never> => {
    throw new Error("UNEXPECTED_DOWNLOAD");
  },
  readUpload: async (): Promise<never> => {
    throw new Error("UNEXPECTED_UPLOAD");
  },
};

async function use(args: Record<string, unknown>) {
  return (await tools.run(call(args), hooks)).value as Record<string, unknown> & {
    page: { url: string; title: string };
    text: string;
  };
}

function textboxRefs(text: string): string[] {
  return [...text.matchAll(/\[(e\d+) textbox "[^"]*"/gu)].map((match) => match[1] as string);
}

async function refusal(promise: Promise<unknown>): Promise<string> {
  const error = await promise.then(
    () => undefined,
    (caught: unknown) => caught,
  );
  expect(error).toBeInstanceOf(BrowserToolError);
  return (error as BrowserToolError).code;
}

describe("the owner types a login on the phone and it goes straight into the cloud browser", () => {
  it(
    "fills and submits what the owner typed while the card waits, tells the model which boxes were filled but not what, and lists the site as signed in",
    async () => {
      const opened = await use({ action: "open", url: `${SITE}/login` });
      const published = /Enter (\S+) for the username and (\S+) for the password/u.exec(
        opened.text,
      );
      if (!published) throw new Error(`the test site did not publish its login:\n${opened.text}`);
      login = { username: published[1] as string, password: published[2] as string };
      const [username, password] = textboxRefs(opened.text);
      expect(username && password).toBeTruthy();
      expect(await device.sites()).toEqual([]);
      const left = await use({
        action: "hand_over",
        reason: "保险箱里没有这个网站，请你输入账号密码。",
        fields: { username, password },
      });
      expect(left).toMatchObject({ outcome: "left", page: { url: `${SITE}/login` } });
      expect(waiting[0]?.handOver).toEqual({
        browser: "owner",
        url: `${SITE}/login`,
        signIn: {
          host: HOST,
          fields: [
            { name: "username", ref: username, words: expect.stringContaining("Username") },
            { name: "password", ref: password, words: expect.stringContaining("Password") },
          ],
        },
      });
      const typed = await device.signIn({ threadId: THREAD, values: login });
      expect(typed).toMatchObject({
        kind: "filled",
        filled: ["username", "password"],
        page: { url: `${SITE}/secure` },
      });
      waiting.length = 0;
      expect(site.signIns()).toBe(1);
      expect(JSON.stringify(waiting)).not.toContain(login.password);
      expect(JSON.stringify(typed)).not.toContain(login.password);
      const sites = await device.sites();
      expect(sites.map(({ host }) => host)).toEqual([HOST]);
      expect(Date.parse(sites[0]?.signedInAt ?? "")).toBeGreaterThan(Date.now() - CALL_MS);
      const secure = await use({ action: "open", url: `${SITE}/secure` });
      expect(secure.page.url).toBe(`${SITE}/secure`);
    },
    CALL_MS * 2,
  );

  it(
    "signs the site out when the owner asks, so the next visit lands on the login page and the list is empty",
    async () => {
      await use({ action: "open", url: `${SITE}/secure` });
      expect((await use({ action: "open", url: `${SITE}/login` })).text).toContain(
        "Remembered on this browser: yes",
      );
      expect(await device.signOut(HOST)).toEqual([]);
      const secure = await use({ action: "open", url: `${SITE}/secure` });
      expect(secure.page.url).toBe(`${SITE}/login`);
      expect(secure.text).toContain("Remembered on this browser: no");
      expect(await device.sites()).toEqual([]);
      expect(await refusal(use({ action: "type", ref: "e999", text: "x" }))).toBe(
        "BROWSER_REF_UNKNOWN",
      );
      const daemonLog = await readFile(
        path.join(home, ".himawari", "browser", "daemon.log"),
        "utf8",
      );
      const traced = daemonLog
        .split("\n")
        .filter((line) => line.startsWith("{"))
        .map((line) => JSON.parse(line) as Record<string, unknown>);
      expect(traced).toContainEqual(
        expect.objectContaining({ event: "request.done", action: "sign_out", code: "" }),
      );
      expect(traced).toContainEqual(
        expect.objectContaining({
          event: "request.done",
          action: "type",
          code: "BROWSER_REF_UNKNOWN",
        }),
      );
      expect(
        traced.filter((entry) => entry["event"] === "step").map((entry) => entry["step"]),
      ).toEqual(
        expect.arrayContaining([
          "sign_out.cookies",
          "sign_out.clear_cookies",
          "sign_out.cdp_session",
          "sign_out.clear_data.https",
          "sign_out.record",
        ]),
      );
      expect(daemonLog).not.toContain(login.password);
      expect(daemonLog).not.toContain(login.username);
      expect(daemonLog).not.toContain(HOST);
    },
    CALL_MS,
  );

  it(
    "takes nothing from the phone when the card was not asking for a login, when the boxes do not match, or once it was used",
    async () => {
      expect(await device.signIn({ threadId: THREAD, values: login })).toEqual({
        kind: "refused",
        code: "BROWSER_SIGN_IN_NOT_PENDING",
      });
      const opened = await use({ action: "open", url: `${SITE}/login` });
      const [username, password] = textboxRefs(opened.text);
      await use({
        action: "hand_over",
        reason: "请你输入账号密码。",
        fields: { username, password },
      });
      expect(
        await device.signIn({ threadId: THREAD, values: { username: login.username } }),
      ).toEqual({ kind: "refused", code: "BROWSER_INPUT_INVALID" });
      expect(await device.signIn({ threadId: "thread-someone-else", values: login })).toEqual({
        kind: "refused",
        code: "BROWSER_SIGN_IN_NOT_PENDING",
      });
      waiting.length = 0;
      expect(await device.signIn({ threadId: THREAD, values: login })).toEqual({
        kind: "refused",
        code: "BROWSER_SIGN_IN_NOT_PENDING",
      });
      const still = await use({ action: "read" });
      expect(still.page.url).toBe(`${SITE}/login`);
      expect(await device.sites()).toEqual([]);
    },
    CALL_MS * 2,
  );

  it(
    "[ADR-0381] still takes the login after the computer was turned off, by finding the same boxes on the page it loads again",
    async () => {
      const opened = await use({ action: "open", url: `${SITE}/login` });
      const [username, password] = textboxRefs(opened.text);
      await use({
        action: "hand_over",
        reason: "请你输入账号密码。",
        fields: { username, password },
      });
      await computer.run(["stop"], new Uint8Array(), new Date(Date.now() + CALL_MS).toISOString());
      expect(await device.signIn({ threadId: THREAD, values: login })).toMatchObject({
        kind: "filled",
        page: { url: `${SITE}/secure` },
      });
      waiting.length = 0;
      expect(await device.signOut(HOST)).toEqual([]);
    },
    CALL_MS * 2,
  );

  it(
    "[ADR-0381] says the form changed instead of typing the login into other boxes when the page no longer has the ones on the card",
    async () => {
      const opened = await use({ action: "open", url: `${SITE}/login` });
      const [username, password] = textboxRefs(opened.text);
      await use({
        action: "hand_over",
        reason: "请你输入账号密码。",
        fields: { username, password },
      });
      const card = waiting[0] as LeftHandOver;
      const signIn = card.handOver.signIn as NonNullable<ApprovalHandOver["signIn"]>;
      waiting[0] = {
        ...card,
        handOver: {
          ...card.handOver,
          signIn: {
            ...signIn,
            fields: signIn.fields.map((field) => ({ ...field, words: `${field.words} before` })),
          },
        },
      };
      const before = site.signIns();
      expect(await device.signIn({ threadId: THREAD, values: login })).toEqual({
        kind: "refused",
        code: "BROWSER_SIGN_IN_FORM_CHANGED",
      });
      expect(site.signIns()).toBe(before);
      waiting.length = 0;
    },
    CALL_MS,
  );

  it(
    "offers no login form on a card for the public browser or with a code box, and puts no card up for it",
    async () => {
      expect(
        await refusal(
          use({
            action: "hand_over",
            reason: "请你输入验证码。",
            fields: { code: "e1" },
          }),
        ),
      ).toBe("BROWSER_INPUT_INVALID");
      expect(
        await refusal(
          tools.run(
            {
              ...call({ action: "hand_over", reason: "请你登录。", fields: { username: "e1" } }),
              arguments: {
                action: "hand_over",
                browser: "public",
                reason: "请你登录。",
                fields: { username: "e1" },
              } as RuntimeToolInvocation["arguments"],
            },
            hooks,
          ),
        ),
      ).toBe("BROWSER_INPUT_INVALID");
      expect(waiting).toEqual([]);
    },
    CALL_MS,
  );
});

describe("the test sign-in site's proxy", () => {
  it("turns away other hosts without crashing when the browser hangs up first", async () => {
    const crashes: unknown[] = [];
    const crashed = (error: unknown) => crashes.push(error);
    process.on("uncaughtException", crashed);
    try {
      const proxy = new URL(site.proxy);
      const answers: string[] = [];
      for (let attempt = 0; attempt < 50; attempt += 1) {
        await new Promise<void>((resolve) => {
          const socket = connect(Number(proxy.port), proxy.hostname, () => {
            socket.write("CONNECT elsewhere.himawari.test:443 HTTP/1.1\r\n\r\n");
            setImmediate(() => {
              socket.resetAndDestroy();
              resolve();
            });
          });
          socket.on("error", () => resolve());
        });
      }
      const refused = connect(Number(proxy.port), proxy.hostname, () => {
        refused.write("CONNECT elsewhere.himawari.test:443 HTTP/1.1\r\n\r\n");
      });
      refused.on("data", (chunk) => answers.push(chunk.toString("latin1")));
      await new Promise<void>((resolve) => refused.on("close", () => resolve()));
      await new Promise((resolve) => setTimeout(resolve, 200));
      expect(answers.join("")).toMatch(/^HTTP\/1\.1 403 /u);
      expect(crashes).toEqual([]);
    } finally {
      process.off("uncaughtException", crashed);
    }
  });
});
