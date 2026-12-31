import { readFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { WebSocket } from "ws";
import { launchMacChrome, type MacChrome } from "../fixtures/chrome-extension.ts";
import { ProductPathDevice } from "../fixtures/product-path-device-client.ts";
import {
  APP_SIGN_IN_SITE,
  MAC_CHROME_DONE,
  MAC_CHROME_READ_ACTIVITY,
  MAC_CHROME_REQUEST,
  MAC_CHROME_STOP_REQUEST,
  NOBODY_WATCHES_TOKENS_PER_SECOND,
} from "../ios-e2e/answers.ts";
import { type E2eBackend, startE2eBackend } from "../ios-e2e/backend.ts";
import { OwnersMac } from "../ios-e2e/owners-mac.ts";

const RUN_MS = 240_000;
const SITE_HOST = new URL(APP_SIGN_IN_SITE).host;

let backend: E2eBackend;
let phone: ProductPathDevice;
let mac: ProductPathDevice;
let threadId: string;
let chrome: MacChrome | null = null;

async function setupCode(): Promise<string> {
  const reply = await fetch(`${backend.controlOrigin}/setup-code`, { method: "POST" });
  return ((await reply.json()) as { code: string }).code;
}

async function device(name: string, kind: "iphone" | "mac") {
  const signedIn = await ProductPathDevice.connect({
    origin: backend.origin,
    frontPort: Number(new URL(backend.origin).port),
    certificateAuthority: backend.caPath,
  });
  await signedIn.signIn(await setupCode(), name, kind);
  return signedIn;
}

async function chromeStatus() {
  const reply = await phone.get("browser/chrome");
  expect(reply.status, reply.body.toString("utf8")).toBe(200);
  return reply.json<{ connected: boolean; extension: string | null; chrome: string | null }>();
}

async function until<T>(read: () => Promise<T>, done: (value: T) => boolean, label: string) {
  for (let attempt = 0; attempt < 600; attempt += 1) {
    const value = await read();
    if (done(value)) return value;
    await delay(100);
  }
  throw new Error(`MAC_CHROME_TEST_${label}`);
}

async function macToken(): Promise<string> {
  const reply = await mac.post("browser/chrome/token", {});
  if (reply.status !== 200) throw new Error(`MAC_CHROME_TOKEN ${reply.status}`);
  return reply.json<{ token: string }>().token;
}

function socketPath(token: string | null) {
  const url = new URL("/api/device/v1/browser/chrome/socket", backend.origin);
  return { url, protocols: ["himawari.chrome.v1", ...(token ? [`token.${token}`] : [])] };
}

async function upgradeStatus(token: string | null): Promise<number> {
  const { WebSocket: Socket } = await import("ws");
  const ca = await readFile(backend.caPath);
  const { url, protocols } = socketPath(token);
  return new Promise((resolve) => {
    const socket = new Socket(`wss://${url.host}${url.pathname}`, protocols, { ca });
    socket.on("open", () => {
      socket.close();
      resolve(101);
    });
    socket.on("unexpected-response", (_request, response) => resolve(response.statusCode ?? 0));
    socket.on("error", () => resolve(0));
  });
}

async function runOf(text: string, done: (status: string) => boolean) {
  for (let attempt = 0; attempt < 2400; attempt += 1) {
    const detail = await phone.thread(threadId);
    const texts = await phone.texts(detail.messages.map((message) => message.contentRef));
    const owner = detail.messages.findLast(
      (message) => message.role === "owner" && texts[message.contentRef] === text,
    );
    const run = detail.runs.find((entry) => entry.runId === owner?.runId);
    if (run && done(run.status)) {
      const answer = detail.messages.findLast(
        (message) => message.role === "agent" && message.runId === run.runId,
      );
      return { run, answer: answer ? (texts[answer.contentRef] ?? "") : "" };
    }
    await delay(100);
  }
  throw new Error(`MAC_CHROME_TEST_RUN ${text}`);
}

async function approveUntilDone(text: string) {
  const titles: string[] = [];
  const seen = new Set<string>();
  for (let attempt = 0; attempt < 2400; attempt += 1) {
    const found = await runOf(text, () => true);
    if (["completed", "failed", "cancelled"].includes(found.run.status))
      return { ...found, titles };
    for (const approval of await phone.approvals()) {
      if (approval.intent.runId !== found.run.runId || seen.has(approval.approvalRequestId))
        continue;
      seen.add(approval.approvalRequestId);
      titles.push(String((approval.display as { displayTitle?: unknown }).displayTitle ?? ""));
      await phone.approve(approval);
    }
    await delay(100);
  }
  throw new Error(`MAC_CHROME_TEST_NOT_DONE ${text}`);
}

function liveEnd(socket: WebSocket): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("MAC_CHROME_TEST_NO_LIVE_END")), 30_000);
    socket.on("message", (data) => {
      const message = JSON.parse(data.toString()) as Record<string, unknown>;
      if (message["type"] === "end") {
        clearTimeout(timer);
        resolve(message);
      }
    });
  });
}

describe("ADR 0330: Himawari works in the owner's own Chrome on the Mac", () => {
  beforeAll(async () => {
    backend = await startE2eBackend({
      answerTokensPerSecond: NOBODY_WATCHES_TOKENS_PER_SECOND,
    });
    phone = await device("E2E iPhone", "iphone");
    mac = await device("E2E Mac", "mac");
    threadId = (await phone.mainThread()).thread.threadId;
  }, 120_000);

  afterAll(async () => {
    await chrome?.close();
    await backend?.close();
  });

  it("[reverse] only a Mac gets a socket ticket, and the socket refuses a missing, wrong or used ticket", async () => {
    expect((await phone.post("browser/chrome/token", {})).status).toBe(404);
    expect(await chromeStatus()).toMatchObject({ connected: false });
    expect(await upgradeStatus(null)).toBe(400);
    expect(await upgradeStatus("A".repeat(43))).toBe(401);
    const token = await macToken();
    expect(await upgradeStatus(token)).toBe(101);
    expect(await upgradeStatus(token)).toBe(401);
  }, 60_000);

  it("the stand-in Mac that did not connect in time says how far it got, and the next try starts a fresh Chrome", async () => {
    const owners = new OwnersMac({
      origin: backend.origin,
      caPath: backend.caPath,
      pageProxy: backend.macPageProxy,
      setupCode,
    });
    await expect(owners.connect(0)).rejects.toThrow(
      /^OWNERS_MAC_NOT_CONNECTED host-first-run\+\d+s chrome-open\+\d+s .*extension-running\+\d+s/u,
    );
    await owners.connect();
    expect(await chromeStatus()).toMatchObject({ connected: true });
    await owners.disconnect();
    expect(await chromeStatus()).toMatchObject({ connected: false });
  }, 180_000);

  it("the real extension in Chrome asks the Mac app for a ticket and connects", async () => {
    chrome = await launchMacChrome({
      origin: backend.origin,
      token: macToken,
      pageProxy: backend.macPageProxy,
    });
    expect(chrome.extensionId).toBe("bjebjooiodoppljijdjilbfkmmpfamap");
    const status = await until(chromeStatus, (value) => value.connected, "NOT_CONNECTED");
    expect(status.extension).toBe("1.0.1");
    expect(status.chrome).toMatch(/^[0-9.]+$/);
    expect(chrome.hostCalls()).toBeGreaterThanOrEqual(1);
  }, 60_000);

  it(
    "signs in on the site in the owner's Chrome: one card per site, typed password stays hidden, the login step goes back to the owner, steps have pictures, the tab closes when done, and the phone's live view says it is on the Mac",
    async () => {
      const text = `${MAC_CHROME_REQUEST} 正向`;
      await phone.send(threadId, text);
      const done = await approveUntilDone(text);
      expect(done.run.status).toBe("completed");
      expect(done.titles).toContain(`用你 Mac 的 Chrome 打开 ${SITE_HOST}？`);
      expect(done.answer).toContain(MAC_CHROME_DONE);
      expect(done.answer).toContain("mac_chrome:/login");
      expect(done.answer).toContain("mac_chrome:/login+hidden");
      expect(done.answer).toContain("mac_chrome:/secure");
      expect(done.answer).toContain("mac_chrome:ask_owner");
      expect(done.answer).not.toContain("cloud:");
      expect(done.answer).not.toMatch(/Pass-[0-9a-f]{12}!/u);

      const records = await phone.execution(threadId, done.run.runId);
      expect(records.some((record) => record.name === "runtime.tool_image")).toBe(true);
      const steps = records.filter(({ kind, phase }) => kind === "tool" && phase === "started");
      const about = (itemId: string, name: string) =>
        records.filter((record) => record.itemId === itemId && record.name === name);
      for (const step of steps) {
        const places = about(step.itemId, "runtime.tool_place.mac_chrome");
        expect(places.length).toBeGreaterThan(0);
        const ended = records.find(
          ({ itemId, phase }) => itemId === step.itemId && ["completed", "failed"].includes(phase),
        );
        expect(places[0]?.sequence).toBeLessThan(ended?.sequence ?? 0);
      }
      const opening = steps.find(({ input }) => input.includes('"open"'));
      expect(
        new Set(
          about(opening?.itemId ?? "", "runtime.tool_title.mac_chrome").map(({ text }) => text),
        ),
      ).toEqual(new Set([`在你 Mac 上打开 ${SITE_HOST}`]));
      const reading = steps.find(({ activity }) => activity === MAC_CHROME_READ_ACTIVITY);
      expect(about(reading?.itemId ?? "", "runtime.tool_title.mac_chrome")).toEqual([]);
      await until(
        () => (chrome as MacChrome).tabs(),
        (tabs) => !tabs.some((tab) => tab.url.includes(SITE_HOST)),
        "TAB_NOT_CLOSED",
      );
      const live = phone.browserLive(threadId, "maxHeight=480&maxWidth=640&quality=50");
      expect(await liveEnd(live)).toMatchObject({ type: "end", reason: "BROWSER_ON_MAC_CHROME" });
      live.close();
    },
    RUN_MS,
  );

  it(
    "[reverse] the owner clicks the page while Himawari works: Chrome stops at once, the next step reports the stop, and the tab stays with the owner",
    async () => {
      const text = `${MAC_CHROME_STOP_REQUEST} 停下`;
      await phone.send(threadId, text);
      const page = await until(
        async () => {
          for (const approval of await phone.approvals()) await phone.approve(approval);
          return (chrome as MacChrome).context
            .pages()
            .find((entry) => entry.url().includes(SITE_HOST));
        },
        (found) => found !== undefined,
        "NO_PAGE",
      );
      try {
        await until(
          async () =>
            page?.evaluate(
              () =>
                (
                  globalThis as unknown as {
                    document: { querySelector(selector: string): unknown };
                  }
                ).document.querySelector("himawari-guard") !== null,
            ),
          (shown) => shown === true,
          "NO_GUARD",
        );
        expect(
          (await (chrome as MacChrome).tabs()).some(
            (tab) => tab.url.includes(SITE_HOST) && tab.grouped,
          ),
        ).toBe(true);
        await page?.mouse.click(200, 300);
        await until(
          () => (chrome as MacChrome).tabs(),
          (tabs) => tabs.some((tab) => tab.url.includes(SITE_HOST) && !tab.grouped),
          "NOT_RELEASED",
        );
      } finally {
        await fetch(`${backend.controlOrigin}/mac-chrome-stop`, { method: "POST" });
      }
      const done = await approveUntilDone(text);
      expect(done.answer).toContain("error=BROWSER_OWNER_STOPPED");
      const tabs = await (chrome as MacChrome).tabs();
      expect(tabs.some((tab) => tab.url.includes(SITE_HOST))).toBe(true);
    },
    RUN_MS,
  );

  it(
    "[reverse] once Chrome is closed, asking for the Mac leaves one card saying so instead of quietly working in the cloud browser",
    async () => {
      await chrome?.close();
      chrome = null;
      await until(chromeStatus, (value) => !value.connected, "STILL_CONNECTED");
      const text = `${MAC_CHROME_STOP_REQUEST} 云端`;
      await phone.send(threadId, text);
      await fetch(`${backend.controlOrigin}/mac-chrome-stop`, { method: "POST" });
      const done = await runOf(text, (status) => status === "completed");
      expect(done.answer).toContain("cloud:left");
      expect(done.answer).not.toContain("cloud:/");
      expect(done.answer).not.toContain("mac_chrome:");
      const cards = (await phone.approvals()).filter(
        ({ intent }) => intent.runId === done.run.runId,
      );
      expect(cards.map(({ display }) => display)).toMatchObject([
        { macChrome: { state: "away", site: SITE_HOST } },
      ]);
      const places = (await phone.execution(threadId, done.run.runId))
        .map(({ name }) => name)
        .filter((name) => name.startsWith("runtime.tool_place."));
      expect(places[0]).toBe("runtime.tool_place.mac_chrome");
    },
    RUN_MS,
  );
});
