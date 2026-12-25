import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createServer, type Server } from "node:http";
import { APPROVAL_HAND_OVER_TARGET, type GovernedActionIntent } from "@himawari-agent/application";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { allowanceNotOffered } from "../../apps/agent-service/src/owner-allowances.ts";
import type { LeftHandOver } from "../../apps/agent-service/src/production-browser-hand-overs.ts";
import {
  CALL_MS,
  call,
  chromiumEnv,
  computer,
  endRun,
  handOvers,
  home,
  installBrowserToolHarness,
  ownerSignedInTo,
  PROGRAM,
  pending,
  pendingAll,
  pendingCount,
  respond,
  Stopped,
  tools,
  use,
} from "../fixtures/browser-tool-harness.ts";
import { RUN_ID } from "../fixtures/sqlite-capability-invocation-fixture.js";

installBrowserToolHarness();

const PAGE_URL = "http://hand-over-test.invalid/";
const OTHER_PAGE_URL = "http://hand-over-elsewhere.invalid/";
const FRONT_PAGE_URL = "http://hand-over-front.invalid/";
const PAGE = `<!doctype html><html><head><title>slider</title><style>
body { margin: 0 }
#button { position: fixed; top: 0; left: 0; width: 100%; height: 100% }
</style></head><body>
<button id="button" onclick="document.title = 'verified'; fetch('/tapped')">drag me</button>
</body></html>`;
const THREAD = "thread-capability-invocation";
const SHORT_CALL_MS = 10_000;
const REASON = "哔哩哔哩登录要先拖滑块验证，这一步要你本人来。";

let pageServer: Server;
let pageProxy = "";
const STALLED_PATH = "/stalls";
let stalled = false;
let looks = 0;
let slowAsked = 0;
let tapped = 0;
const SLOW_LINK = '<a href="/slow" style="position:fixed;bottom:0;left:0;z-index:1">slow</a>';

async function shows(screen: ReturnType<typeof watch>, phase: string) {
  for (;;) {
    const { state } = (await screen.next("state")) as { state: { phase: string; why?: string } };
    if (state.phase === phase) return state;
  }
}

const cardLeft = (id: string, url: string): LeftHandOver => ({
  id,
  threadId: THREAD,
  runId: RUN_ID,
  handOver: { browser: "public", url },
});

async function watchCard(id: string, url: string) {
  const { open } = await tools.openingAgain(cardLeft(id, url));
  return watch(open);
}

function watch(open?: Awaited<ReturnType<typeof tools.openingAgain>>["open"]): {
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
    session: createHash("sha256").update(THREAD).digest("hex").slice(0, 32),
    ...(open ? { open } : {}),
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

const openPage = () => use(call("call:open-slider", { action: "open", url: PAGE_URL }));

beforeAll(async () => {
  pageServer = createServer((request, response) => {
    if (stalled && request.url?.endsWith(STALLED_PATH)) return;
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
        use(call("call:hand-no-page", { action: "hand_over", reason: REASON })),
      ).rejects.toMatchObject({ code: "BROWSER_NO_PAGE" });
      await expect(use(call("call:hand-no-reason", { action: "hand_over" }))).rejects.toMatchObject(
        { code: "BROWSER_INPUT_INVALID" },
      );
      expect(await pendingCount()).toBe(0);
    },
    CALL_MS,
  );

  it(
    "[ADR-0381] leaves a card with no deadline that says where it stopped, and tells the model to end this turn instead of waiting",
    async () => {
      expect((await openPage()).value).toMatchObject({ page: { title: "slider" } });
      expect(await tools.signedInSites()).toEqual([]);
      const left = await use(call("call:hand-over", { action: "hand_over", reason: REASON }));
      expect(left.value).toMatchObject({
        outcome: "left",
        page: { url: PAGE_URL, title: "slider" },
        note: expect.stringContaining("这一轮"),
      });
      const card = await pending();
      expect(card.display).toMatchObject({
        displayTitle: "需要你来一下",
        bodyPreview: REASON,
        handOver: { browser: "public", url: PAGE_URL },
        card: {
          rows: [
            { label: "停在", value: "slider · hand-over-test.invalid" },
            {
              label: "当时看到的时间",
              value: expect.stringMatching(/^\d{1,2}月\d{1,2}日 \d{2}:\d{2}$/u),
            },
          ],
        },
      });
      const intent = card.intentSnapshot as GovernedActionIntent;
      expect(intent.targets).toContainEqual({ type: APPROVAL_HAND_OVER_TARGET, ref: "public" });
      expect(allowanceNotOffered(intent)).toBe("ALLOWANCE_HAND_OVER_ONCE_ONLY");
      expect(card.expiresAt).toBe("9999-12-31T23:59:59.000Z");
    },
    CALL_MS,
  );

  it(
    "[ADR-0381] loads the page again from the card after the computer was turned off, lets the owner work on it, and queues what happened for Himawari to read",
    async () => {
      const card = await pending();
      await computer.run(["stop"], new Uint8Array(), new Date(Date.now() + CALL_MS).toISOString());
      const unasked = watch();
      const hungUp = new Promise((resolve) => unasked.child.once("close", resolve));
      expect(await unasked.next("end")).toMatchObject({ reason: "BROWSER_NO_PAGE" });
      await hungUp;

      const screen = await watchCard(card.id, PAGE_URL);
      await screen.next("ready");
      const frame = await screen.next("frame");
      screen.send({ type: "ack" });
      screen.send({ type: "control", mode: "takeover" });
      await screen.next("control");
      screen.send({ type: "tap", x: 0.5, y: 100 / Number(frame["height"]) });
      await expect(
        use({
          ...call("call:read-too-early", { action: "read" }),
          executionDeadlineAt: new Date(Date.now() + SHORT_CALL_MS).toISOString(),
        }),
      ).rejects.toMatchObject({
        code: "BROWSER_USER_IN_CONTROL",
      });
      screen.send({ type: "control", mode: "view" });
      await screen.next("control");
      await respond(card, "approved");
      await screen.close();

      expect(await handOvers.read(card.id)).toBeUndefined();
      await expect
        .poll(
          async () => (await use(call(`call:read-back:${++looks}`, { action: "read" }))).value,
          { timeout: 5_000 },
        )
        .toMatchObject({ page: { title: "verified" } });
      expect(await tools.signedInSites()).toEqual([]);
      expect((await tools.keptSites()).map(({ host }) => host)).toContain("hand-over-test.invalid");
    },
    CALL_MS * 2,
  );

  it(
    "puts up a new card each time it asks, and none is waiting once the owner said not now",
    async () => {
      await use(call("call:hand-again", { action: "hand_over", reason: REASON }));
      const card = await pending();
      expect(await handOvers.waiting(THREAD)).toEqual([cardLeft(card.id, PAGE_URL)]);
      expect(await handOvers.waiting("thread-someone-else")).toEqual([]);
      const screen = watch();
      await shows(screen, "needs_you");
      await respond(card, "denied");
      expect(await handOvers.waiting(THREAD)).toEqual([]);
      await tools.ownerDeclined(cardLeft(card.id, PAGE_URL));
      await shows(screen, "shown");
      await screen.close();
    },
    CALL_MS,
  );

  it(
    "[ADR-0381] says the site did not answer when the page on the card does not load again, and opens it when the owner presses open again",
    async () => {
      const url = `${new URL(PAGE_URL).origin}${STALLED_PATH}`;
      stalled = true;
      const screen = watch({
        ...(await tools.openingAgain(cardLeft("card-stalled", url))).open,
        reopenAfterMs: 400,
        giveUpAfterMs: 800,
      });
      await shows(screen, "opening");
      await shows(screen, "unanswered");
      stalled = false;
      screen.send({ type: "again" });
      await shows(screen, "shown");
      await screen.close();
    },
    CALL_MS,
  );

  it(
    "lets the owner's touch in at once while a step is still waiting for the page, then hands the page back to that step when the owner lets go",
    async () => {
      if ((await pendingCount()) > 0) await respond(await pending(), "denied");
      const opening = call("call:open-again", { action: "open", url: PAGE_URL });
      const page = (await use(opening)) as { value: { text: string } };
      const ref = /\[(e\d+) link "slow"\]/u.exec(page.value.text)?.[1];
      expect(ref).toBeTruthy();
      const screen = watch();
      await screen.next("ready");
      const frame = await screen.next("frame");
      screen.send({ type: "ack" });

      const clicking = call("call:click-slow", { action: "click", ref });
      const step = use(clicking);
      const settled = step.then(
        () => true,
        () => true,
      );
      await expect.poll(() => slowAsked, { timeout: 30_000 }).toBeGreaterThan(0);
      const tapsBefore = tapped;
      screen.send({ type: "control", mode: "takeover", asks: true });
      await screen.next("control");
      expect(await Promise.race([settled, Promise.resolve(false)])).toBe(false);
      screen.send({ type: "tap", x: 0.5, y: 100 / Number(frame["height"]) });
      await expect.poll(() => tapped, { timeout: 3_000 }).toBe(tapsBefore + 1);
      const waiting = await Promise.race([
        settled,
        new Promise((resolve) => setTimeout(() => resolve(false), 1_500)),
      ]);
      expect(waiting).toBe(false);
      screen.send({ type: "control", mode: "view" });
      expect((await step).value).toMatchObject({
        outcome: "handed_back",
        note: expect.stringContaining("read"),
      });
      await screen.close();
    },
    CALL_MS * 2,
  );

  it(
    "[ADR-0392] goes on in the page the owner hands back signed in, without asking again whether it may use that site",
    async () => {
      await openPage();
      await ownerSignedInTo(new URL(PAGE_URL).hostname, new URL(FRONT_PAGE_URL).hostname);
      const card = await pendingCount();
      const owner = watch((await tools.openingAgain(cardLeft("card-front", FRONT_PAGE_URL))).open);
      await owner.next("frame");
      await owner.close();
      await tools.handedBack(RUN_ID, { threadId: THREAD, runId: RUN_ID, url: PAGE_URL });
      await expect(use(call("call:read-front", { action: "read" }))).resolves.toMatchObject({
        value: { page: { url: FRONT_PAGE_URL } },
      });
      await expect(openPage()).resolves.toMatchObject({
        value: { page: { url: PAGE_URL } },
      });
      expect(await pendingCount()).toBe(card);
    },
    CALL_MS,
  );

  it(
    "[ADR-0381] still takes the owner's answer after the run that left the card is over, while a card asking for a step of that run is too late",
    async () => {
      await use(call("call:hand-later", { action: "hand_over", reason: REASON }));
      const left = await pending();
      await use(call("call:open-other", { action: "open", url: OTHER_PAGE_URL }));
      await ownerSignedInTo(new URL(PAGE_URL).hostname, new URL(OTHER_PAGE_URL).hostname);
      await tools.handedBack(RUN_ID, {
        threadId: "thread-other-task",
        runId: RUN_ID,
        url: PAGE_URL,
      });
      await expect(use(call("call:read-late", { action: "read" }))).rejects.toBeInstanceOf(Stopped);
      const step = (await pendingAll()).find(({ id }) => id !== left.id);
      if (!step) throw new Error("no card for the site the owner is signed in to");
      endRun();
      await expect(respond(step, "approved")).rejects.toThrow(/terminal Run/u);
      await respond(left, "approved");
      expect(await handOvers.read(left.id)).toBeUndefined();
    },
    CALL_MS,
  );
});
