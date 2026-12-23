import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import { createServer, type Server } from "node:http";
import {
  APPROVAL_HAND_OVER_TARGET,
  fixedTimeZone,
  type GovernedActionIntent,
} from "@himawari-agent/application";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { allowanceNotOffered } from "../../apps/agent-service/src/owner-allowances.ts";
import { ProductionBrowserTools } from "../../apps/agent-service/src/production-browser-tools.js";
import {
  CALL_MS,
  call,
  chromiumEnv,
  computer,
  home,
  installBrowserToolHarness,
  PROGRAM,
  pending,
  pendingCount,
  respond,
  Stopped,
  tools,
  use,
} from "../fixtures/browser-tool-harness.ts";

installBrowserToolHarness();

const PAGE_URL = "http://hand-over-test.invalid/";
const PAGE = `<!doctype html><html><head><title>slider</title><style>
body { margin: 0 }
#button { position: fixed; top: 0; left: 0; width: 100%; height: 100% }
</style></head><body>
<button id="button" onclick="document.title = 'verified'; fetch('/tapped')">drag me</button>
</body></html>`;
const REASON = "哔哩哔哩登录要先拖滑块验证，这一步要你本人来。";

let pageServer: Server;
let pageProxy = "";
let slowAsked = 0;
let tapped = 0;
const SLOW_LINK = '<a href="/slow" style="position:fixed;bottom:0;left:0;z-index:1">slow</a>';

function watch(): {
  readonly child: ChildProcessWithoutNullStreams;
  readonly next: (type: string) => Promise<Record<string, unknown>>;
  readonly send: (message: Record<string, unknown>) => void;
  readonly close: () => Promise<void>;
} {
  const child = spawn(process.execPath, [PROGRAM, "live"], {
    env: {
      PATH: process.env["PATH"] ?? "",
      HOME: home,
      HTTP_PROXY: pageProxy,
      HTTPS_PROXY: pageProxy,
      ...chromiumEnv(),
    },
    stdio: ["pipe", "pipe", "pipe"],
  });
  const inbox: Record<string, unknown>[] = [];
  let buffer = "";
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk: string) => {
    buffer += chunk;
    for (;;) {
      const end = buffer.indexOf("\n");
      if (end < 0) break;
      inbox.push(JSON.parse(buffer.slice(0, end)) as Record<string, unknown>);
      buffer = buffer.slice(end + 1);
    }
  });
  const send = (message: Record<string, unknown>) =>
    child.stdin.write(`${JSON.stringify(message)}\n`);
  send({
    profile: "owner",
    maxWidth: 640,
    maxHeight: 480,
    quality: 50,
    controlLimitMs: 600_000,
    controlWarnMs: 0,
    maxFileBytes: 1_000_000,
  });
  return {
    child,
    send,
    next: async (type) => {
      const deadline = Date.now() + 30_000;
      for (;;) {
        const index = inbox.findIndex((message) => message["type"] === type);
        if (index >= 0) return inbox.splice(index, 1)[0] as Record<string, unknown>;
        if (Date.now() > deadline) throw new Error(`no ${type}`);
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
    },
    close: () =>
      new Promise((resolve) => {
        child.once("close", () => resolve());
        child.stdin.end();
      }),
  };
}

async function approved(invocation: ReturnType<typeof call>) {
  await expect(use(invocation)).rejects.toBeInstanceOf(Stopped);
  await respond(await pending(), "approved");
  return use(invocation);
}

async function openPage() {
  const opening = call("call:open-slider", { action: "open", browser: "owner", url: PAGE_URL });
  await expect(use(opening)).rejects.toBeInstanceOf(Stopped);
  await respond(await pending(), "approved");
  return use(opening);
}

beforeAll(async () => {
  pageServer = createServer((request, response) => {
    if (request.url?.endsWith("/slow")) {
      slowAsked += 1;
      return;
    }
    if (request.url?.endsWith("/tapped")) tapped += 1;
    response.writeHead(200, {
      "content-type": "text/html; charset=utf-8",
      "set-cookie": "session=signed-in; Max-Age=3600; Path=/",
    });
    response.end(PAGE.replace("</body>", `${SLOW_LINK}</body>`));
  });
  await new Promise<void>((resolve) => pageServer.listen(0, "127.0.0.1", resolve));
  const address = pageServer.address();
  pageProxy = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
  computer.pageProxy = pageProxy;
}, CALL_MS);

afterAll(async () => {
  computer.pageProxy = null;
  pageServer.closeAllConnections();
  await new Promise<void>((resolve) => pageServer.close(() => resolve()));
}, CALL_MS);

describe("Himawari asks the owner to take over the browser", () => {
  it(
    "refuses to ask before any page is open, and refuses a request without a reason",
    async () => {
      await expect(
        use(call("call:hand-no-page", { action: "hand_over", browser: "owner", reason: REASON })),
      ).rejects.toMatchObject({ code: "BROWSER_NO_PAGE" });
      await expect(
        use(call("call:hand-no-reason", { action: "hand_over", browser: "owner" })),
      ).rejects.toMatchObject({ code: "BROWSER_INPUT_INVALID" });
      expect(await pendingCount()).toBe(0);
    },
    CALL_MS,
  );

  it(
    "puts a card in front of the owner every time, waits while they operate the browser, and tells the model how long they had it once they hand it back",
    async () => {
      expect((await openPage()).value).toMatchObject({ page: { title: "slider" } });
      expect(await tools.signedInSites()).toEqual([]);
      const asking = call("call:hand-over", {
        action: "hand_over",
        browser: "owner",
        reason: REASON,
      });
      await expect(use(asking)).rejects.toBeInstanceOf(Stopped);
      const card = await pending();
      expect(card.display).toMatchObject({
        displayTitle: "需要你来一下",
        bodyPreview: REASON,
        handOver: { browser: "owner" },
      });
      const intent = card.intentSnapshot as GovernedActionIntent;
      expect(intent.targets).toContainEqual({ type: APPROVAL_HAND_OVER_TARGET, ref: "owner" });
      expect(allowanceNotOffered(intent)).toBe("ALLOWANCE_HAND_OVER_ONCE_ONLY");
      expect(card.expiresAt).toBe(intent.expiresAt);
      expect(Date.parse(intent.expiresAt) - Date.parse(intent.requestedAt)).toBe(60_000);

      const screen = watch();
      await screen.next("ready");
      const frame = await screen.next("frame");
      screen.send({ type: "ack" });
      screen.send({ type: "control", mode: "takeover" });
      await screen.next("control");
      screen.send({ type: "tap", x: 0.5, y: 100 / Number(frame["height"]) });
      await new Promise((resolve) => setTimeout(resolve, 1_200));
      screen.send({ type: "control", mode: "view" });
      await screen.next("control");
      await respond(card, "approved");

      const handedBack = (await use(asking)).value as {
        outcome: string;
        operatedSeconds: number;
        page: { title: string };
        note: string;
      };
      expect(handedBack).toMatchObject({
        outcome: "handed_back",
        page: { title: "verified" },
        note: expect.stringContaining("read"),
      });
      expect(handedBack.operatedSeconds).toBeGreaterThanOrEqual(1);
      await screen.close();
      expect((await tools.signedInSites()).map(({ host }) => host)).toEqual([
        "hand-over-test.invalid",
      ]);

      const again = call("call:hand-over-again", {
        action: "hand_over",
        browser: "owner",
        reason: REASON,
      });
      await expect(use(again)).rejects.toBeInstanceOf(Stopped);
      expect((await pending()).id).not.toBe(card.id);
      await respond(await pending(), "denied");
    },
    CALL_MS * 2,
  );

  it(
    "stops on the page when the owner says not now, and says so to the model",
    async () => {
      const asking = call("call:hand-declined", {
        action: "hand_over",
        browser: "owner",
        reason: REASON,
      });
      await expect(use(asking)).rejects.toBeInstanceOf(Stopped);
      await respond(await pending(), "denied");
      expect((await use(asking)).value).toMatchObject({
        outcome: "declined",
        note: expect.stringContaining("不要再请求"),
      });
    },
    CALL_MS,
  );

  it(
    "tells the model nobody took over when the wait runs out, without opening the browser to anyone",
    async () => {
      const shortWait = new ProductionBrowserTools({
        ownerId: "owner-capability-invocation",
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
        handOverWaitMs: 1_000,
        runFinished: async () => false,
        acceptsImages: () => false,
        now: () => Date.now(),
      });
      const asking = call("call:hand-not-taken", {
        action: "hand_over",
        browser: "owner",
        reason: REASON,
      });
      await expect(use(asking, shortWait)).rejects.toBeInstanceOf(Stopped);
      const intent = (await pending()).intentSnapshot as GovernedActionIntent;
      expect(Date.parse(intent.expiresAt) - Date.parse(intent.requestedAt)).toBe(1_000);
      const before = computer.calls.length;
      await new Promise((resolve) => setTimeout(resolve, 1_200));
      expect((await use(asking, shortWait)).value).toMatchObject({
        outcome: "not_taken",
        note: expect.stringContaining("没有接手"),
      });
      expect(
        computer.calls
          .slice(before)
          .map((sent) => JSON.parse(new TextDecoder().decode(sent.stdin)).action),
      ).not.toContain("hand_back");
    },
    CALL_MS,
  );

  it(
    "lets the owner's touch in at once while a step is still waiting for the page, then hands the page back to that step when the owner lets go",
    async () => {
      if ((await pendingCount()) > 0) await respond(await pending(), "denied");
      const opening = call("call:open-again", { action: "open", browser: "owner", url: PAGE_URL });
      const page = (await use(opening).catch(async (error: unknown) => {
        if (!(error instanceof Stopped)) throw error;
        await respond(await pending(), "approved");
        return use(opening);
      })) as { value: { text: string } };
      const ref = /\[(e\d+) link "slow"\]/u.exec(page.value.text)?.[1];
      expect(ref).toBeTruthy();
      const screen = watch();
      await screen.next("ready");
      const frame = await screen.next("frame");
      screen.send({ type: "ack" });

      const clicking = call("call:click-slow", { action: "click", browser: "owner", ref });
      const step = approved(clicking);
      const settled = step.then(
        () => true,
        () => true,
      );
      await expect.poll(() => slowAsked, { timeout: 30_000 }).toBeGreaterThan(0);
      const tapsBefore = tapped;
      const touched = Date.now();
      screen.send({ type: "control", mode: "takeover", asks: true });
      await screen.next("control");
      expect(Date.now() - touched).toBeLessThan(3_000);
      screen.send({ type: "tap", x: 0.5, y: 100 / Number(frame["height"]) });
      await expect.poll(() => tapped, { timeout: 3_000 }).toBe(tapsBefore + 1);
      const waiting = await Promise.race([
        settled,
        new Promise((resolve) => setTimeout(() => resolve(false), 1_500)),
      ]);
      expect(waiting).toBe(false);
      const letGo = Date.now();
      screen.send({ type: "control", mode: "view" });
      expect((await step).value).toMatchObject({
        outcome: "handed_back",
        note: expect.stringContaining("read"),
      });
      expect(Date.now() - letGo).toBeLessThan(5_000);
      await screen.close();
    },
    CALL_MS * 2,
  );
});
