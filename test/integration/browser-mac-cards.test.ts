import { createServer, type Server } from "node:http";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { MacChromeAsk } from "../../apps/agent-service/src/production-mac-chrome-cards.js";
import {
  allowances,
  approveThenUse,
  browserTools,
  CALL_MS,
  call,
  endRun,
  installBrowserToolHarness,
  pending,
  pendingAll,
  pendingCount,
  respond,
  Stopped,
  use,
} from "../fixtures/browser-tool-harness.ts";
import { RUN_ID } from "../fixtures/sqlite-capability-invocation-fixture.js";

const TASK = "查 1 月 3 日东京到札幌的票，不订";
const SITE = "sora-air.example";
const PAGE = `https://www.${SITE}/flights?day=0103`;

const chrome = { connected: true, opened: [] as string[], hosts: [] as string[][] };
const macChrome = {
  connected: () => chrome.connected,
  release: () => undefined,
  exec: async (request: Readonly<Record<string, unknown>>) => {
    const hosts = request["allowedHosts"] as string[];
    chrome.hosts.push(hosts);
    const url = String(request["url"] ?? PAGE);
    const { hostname } = new URL(url);
    if (!hosts.includes(hostname))
      return { ok: false, error: { code: "BROWSER_SITE_NOT_ALLOWED", detail: hostname } };
    if (request["action"] === "open") chrome.opened.push(url);
    return { ok: true, page: { url, title: "空席照会" }, text: "13:00 ¥16,400" };
  },
};
const again: string[] = [];
const macWaits = {
  again: async (approvalId: string) => {
    again.push(approvalId);
  },
};
let tools: ReturnType<typeof browserTools>;
let sequence = 0;
let refusing: Server;
let refusingUrl = "";

const onMac = (
  id: string,
  url = PAGE,
  because: MacChromeAsk["because"] = "refused",
  purpose: string = TASK,
) => call(id, { action: "open", url, where: "mac", because, purpose });
const next = () => `mac-card-${++sequence}`;

function settle(): void {
  tools.settled(RUN_ID, "completed");
}

describe("ADR 0381 decisions 6-8: a site that refuses the cloud browser moves to the owner's Mac", () => {
  installBrowserToolHarness();

  beforeAll(async () => {
    tools = browserTools({ macChrome, macWaits });
    refusing = createServer((_request, response) => {
      response.writeHead(403, { "content-type": "text/html" });
      response.end("<title>Access Denied</title><p>Access Denied</p>");
    });
    await new Promise<void>((resolve) => refusing.listen(0, "127.0.0.1", resolve));
    const address = refusing.address();
    refusingUrl = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}/`;
  }, CALL_MS);

  afterAll(() => refusing.close());

  beforeEach(async () => {
    settle();
    chrome.connected = true;
    chrome.opened.length = 0;
    chrome.hosts.length = 0;
    again.length = 0;
    for (const approval of await pendingAll()) await respond(approval, "denied");
  });

  it("the card says what will be done, what it uses and what it leaves, and a yes covers this once", async () => {
    const first = onMac(next());
    await expect(use(first, tools)).rejects.toBeInstanceOf(Stopped);
    const card = await pending();
    expect(card.display).toMatchObject({
      displayTitle: `用你 Mac 的 Chrome 打开 ${SITE}？`,
      bodyPreview: "这个网站不让云端浏览器进。",
      macChrome: { state: "connected", site: SITE, url: PAGE, task: TASK },
      card: {
        rows: [
          { label: "要做", value: TASK },
          { label: "会用到", value: "你家的网络，你在这个网站的登录" },
          { label: "会留下", value: "Chrome 的历史记录" },
        ],
        confirm: "只这一次",
        decline: "不用",
      },
    });
    expect(chrome.opened).toEqual([]);
    await respond(card, "approved");
    const opened = await use(first, tools);
    expect(JSON.stringify(opened.value)).toContain("¥16,400");
    expect(chrome.opened).toEqual([PAGE]);
    settle();
    await expect(use(onMac(next()), tools)).rejects.toBeInstanceOf(Stopped);
    expect(await pendingCount()).toBe(1);
  });

  it("[reverse] a no is final for this run: no second card, no cloud try, no Mac try", async () => {
    const first = onMac(next());
    await expect(use(first, tools)).rejects.toBeInstanceOf(Stopped);
    await respond(await pending(), "denied");
    await expect(use(first, tools)).rejects.toMatchObject({ code: "BROWSER_MAC_DECLINED" });
    await expect(use(onMac(next()), tools)).rejects.toMatchObject({ code: "BROWSER_MAC_DECLINED" });
    await expect(
      use(call(next(), { action: "open", url: `https://${SITE}/` }), tools),
    ).rejects.toMatchObject({ code: "BROWSER_MAC_DECLINED" });
    expect(await pendingCount()).toBe(0);
    expect(chrome.opened).toEqual([]);
  });

  it("[reverse] once a refused site moved to the Mac, it does not bounce back to the cloud", async () => {
    await approveThenUse(onMac(next()), undefined, tools);
    await expect(use(call(next(), { action: "open", url: PAGE }), tools)).rejects.toMatchObject({
      code: "BROWSER_MAC_NO_WAY_BACK",
    });
  });

  it("a yes for a site covers its www page and its own subdomains, not another site", async () => {
    await approveThenUse(onMac(next(), `https://${SITE}/`), undefined, tools);
    const booking = await use(onMac(next(), `https://book.${SITE}/seat`), tools);
    expect(JSON.stringify(booking.value)).toContain("book.sora-air.example");
    expect(await pendingCount()).toBe(0);
    await expect(use(onMac(next(), `https://not${SITE}/`), tools)).rejects.toBeInstanceOf(Stopped);
    expect((await pending()).display?.macChrome?.site).toBe(`not${SITE}`);
  });

  it("[reverse] a site the cloud browser can open, or one that answers 403 only, brings no card by itself", async () => {
    const refused = await use(call(next(), { action: "open", url: refusingUrl }), tools).catch(
      (error: unknown) => error,
    );
    expect(refused).toBeDefined();
    expect(await pendingCount()).toBe(0);
    expect(chrome.opened).toEqual([]);
  });

  it("[reverse] asking for the Mac without saying why and what for is sent back", async () => {
    for (const args of [
      { because: "refused" },
      { purpose: TASK },
      { because: "slow", purpose: TASK },
      { because: "refused", purpose: " " },
    ])
      await expect(
        use(call(next(), { action: "open", url: PAGE, where: "mac", ...args }), tools),
      ).rejects.toMatchObject({ code: "BROWSER_INPUT_INVALID" });
    expect(await pendingCount()).toBe(0);
  });

  it("with the Mac away it leaves one card that outlives the run, and the run goes on", async () => {
    chrome.connected = false;
    const left = await use(onMac(next()), tools);
    expect(left.value).toMatchObject({ outcome: "left", site: SITE });
    expect(JSON.stringify(left.value)).toContain("不要说正在办");
    await use(onMac(next()), tools);
    const card = await pending();
    expect(card.display).toMatchObject({
      displayTitle: "这个网站要用你的 Mac，但它现在没连着",
      bodyPreview: `${SITE} 不让云端浏览器进。`,
      macChrome: { state: "away", site: SITE, url: PAGE, task: TASK },
      card: { confirm: "Mac 连上后接着办", decline: "不用" },
    });
    expect(card.expiresAt).toBe("9999-12-31T23:59:59.000Z");
    expect(chrome.opened).toEqual([]);
  });

  it("when the Mac is back the owner's earlier yes is enough, and losing it again keeps waiting without a new card", async () => {
    tools.macBack(RUN_ID, { approvalId: "approval:away", site: SITE });
    const opened = await use(onMac(next()), tools);
    expect(JSON.stringify(opened.value)).toContain("¥16,400");
    expect(await pendingCount()).toBe(0);
    chrome.connected = false;
    await expect(use(call(next(), { action: "read" }), tools)).rejects.toMatchObject({
      code: "BROWSER_MAC_CHROME_GONE",
    });
    expect(again).toEqual(["approval:away"]);
    await expect(use(onMac(next()), tools)).rejects.toMatchObject({
      code: "BROWSER_MAC_CHROME_GONE",
    });
    expect(await pendingCount()).toBe(0);
  });

  it("“以后都用 Mac” goes straight to the Mac next time, shows on the list, and asks again once taken back", async () => {
    await approveThenUse(onMac(next()), "always", tools);
    settle();
    chrome.opened.length = 0;
    const [standing] = await allowances.list();
    expect(standing).toMatchObject({
      allowFor: "always",
      title: `用你 Mac 的 Chrome 打开 ${SITE}`,
    });
    const direct = await use(call(next(), { action: "open", url: PAGE }), tools);
    expect(direct.value).toMatchObject({ where: "mac_chrome" });
    expect(await pendingCount()).toBe(0);
    settle();
    await allowances.revoke(standing?.allowanceId as string);
    await expect(use(onMac(next()), tools)).rejects.toBeInstanceOf(Stopped);
    expect(await pendingCount()).toBe(1);
  });

  it("the away card can still be answered after the run ended; the connected one cannot", async () => {
    chrome.connected = false;
    await use(onMac(next(), "https://later.example/"), tools);
    const away = await pending();
    endRun();
    await respond(away, "approved");
    expect(await pendingCount()).toBe(0);
  });
});
