import { EventEmitter } from "node:events";
import { describe, expect, it } from "vitest";
import { Sight } from "../../packages/runtime-sandbox/computer-image/browser-sight.mjs";

const SITE = "https://closed.example/";
const FRAME = "main-frame";

function pageHeardOn(channel) {
  const page = new EventEmitter();
  page.context = () => ({ newCDPSession: async () => channel });
  page.url = () => "about:blank";
  return page;
}

function newChannel() {
  const channel = new EventEmitter();
  channel.send = async (method) =>
    method === "Page.getFrameTree"
      ? { frameTree: { frame: { id: FRAME, loaderId: "before", url: "about:blank" } } }
      : {};
  return channel;
}

async function openedOnce({ status, waits = false }) {
  const channel = newChannel();
  const page = pageHeardOn(channel);
  const sight = new Sight({
    currentPage: () => page,
    driver: () => "himawari",
    shape: () => "phone",
    changed: () => undefined,
    drawable: () => undefined,
  });
  sight.follow(page);
  await sight.listens(page);
  if (waits) sight.holdHimawari(true);
  sight.open({ url: SITE, slowAfterMs: 8_000, settleMs: 0 });
  channel.emit("Page.frameStartedNavigating", {
    frameId: FRAME,
    url: SITE,
    loaderId: "asked",
    navigationType: "differentDocument",
  });
  if (status !== undefined)
    channel.emit("Network.responseReceived", {
      frameId: FRAME,
      loaderId: "asked",
      type: "Document",
      response: { status, headers: {} },
    });
  sight.giveUp("failed", "hung_up");
  return sight.report();
}

describe("[I-261220-qou7] what is said about a site that sends no page", () => {
  it("says the site refuses when its answer was a refusal", async () => {
    for (const status of [403, 429, 451])
      expect(await openedOnce({ status })).toMatchObject({
        phase: "refused",
        status,
        site: "closed.example",
      });
  });

  it("[reverse] does not call it a refusal when the site answered otherwise or not at all", async () => {
    for (const status of [500, undefined])
      expect(await openedOnce({ status })).toMatchObject({ phase: "failed", why: "hung_up" });
  });
});

describe("[ADR-0392] whose hands the page is in", () => {
  it("says so while Himawari waits for the owner, and which shape the page has", async () => {
    expect(await openedOnce({ waits: true })).toMatchObject({
      driver: "himawari",
      shape: "phone",
      himawariWaits: true,
    });
    expect(await openedOnce({})).not.toHaveProperty("himawariWaits");
  });
});

describe("[I-261224-h294] a page that gives way to another one so fast that nothing new is said", () => {
  it("still lets the picture through that came while the new page was not there yet", async () => {
    const channel = newChannel();
    const page = pageHeardOn(channel);
    const told = [];
    const kept = [];
    const shown = [];
    const showKept = () => shown.push(...kept.splice(0));
    const sight = new Sight({
      currentPage: () => page,
      driver: () => "owner",
      shape: () => "desk",
      changed: ({ phase }) => {
        told.push(phase);
        if (sight.picture) showKept();
      },
      drawable: showKept,
    });
    const offer = (picture) => (sight.picture ? shown : kept).push(picture);
    const arrives = (loaderId) =>
      channel.emit("Page.frameNavigated", { frame: { id: FRAME, loaderId, url: SITE } });
    const paints = (loaderId) =>
      channel.emit("Page.lifecycleEvent", {
        frameId: FRAME,
        loaderId,
        name: "firstContentfulPaint",
      });
    sight.follow(page);
    await sight.listens(page);
    sight.open({ url: SITE, slowAfterMs: 8_000, settleMs: 60_000 });
    arrives("first");
    paints("first");
    sight.opened();
    offer("the first page");
    arrives("again");
    offer("the page again");
    expect(shown).toEqual(["the first page"]);
    paints("again");
    expect(shown).toEqual(["the first page", "the page again"]);
    expect(told).toEqual(["idle", "opening", "shown"]);
  });
});
