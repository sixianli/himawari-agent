import { EventEmitter } from "node:events";
import { describe, expect, it } from "vitest";
import {
  REFUSED_LATELY,
  Sight,
} from "../../packages/runtime-sandbox/computer-image/browser-sight.mjs";

const SITE = "https://closed.example/";
const FRAME = "main-frame";

function pageHeardOn(channel) {
  const page = new EventEmitter();
  page.context = () => ({ newCDPSession: async () => ({ ...channel, on: () => undefined }) });
  page.heard = channel;
  page.url = () => "about:blank";
  return page;
}

function newChannel() {
  const channel = new EventEmitter();
  channel.detach = async () => undefined;
  channel.send = async (method) =>
    method === "Page.getFrameTree"
      ? { frameTree: { frame: { id: FRAME, loaderId: "before", url: "about:blank" } } }
      : {};
  return channel;
}

const newSight = (page) =>
  new Sight({
    eventsOf: ({ heard }) => heard,
    currentPage: () => page,
    driver: () => "himawari",
    shape: () => "phone",
    changed: () => undefined,
    drawable: () => undefined,
  });

async function openedOnce({ status, waits = false }) {
  const channel = newChannel();
  const page = pageHeardOn(channel);
  const sight = newSight(page);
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
  return sight;
}

const saidOf = async (site) => (await openedOnce(site)).report();

describe("[I-261220-qou7] what is said about a site that sends no page", () => {
  it("says the site refuses when its answer was a refusal", async () => {
    for (const status of [403, 429, 451])
      expect(await saidOf({ status })).toMatchObject({
        phase: "refused",
        status,
        site: "closed.example",
      });
  });

  it("[reverse] does not call it a refusal when the site answered otherwise or not at all", async () => {
    for (const status of [500, undefined])
      expect(await saidOf({ status })).toMatchObject({ phase: "failed", why: "hung_up" });
  });
});

describe("[ADR-0392] whose hands the page is in", () => {
  it("says so while Himawari waits for the owner, and which shape the page has", async () => {
    expect(await saidOf({ waits: true })).toMatchObject({
      driver: "himawari",
      shape: "phone",
      himawariWaits: true,
    });
    expect(await saidOf({})).not.toHaveProperty("himawariWaits");
  });
});

describe("[ADR-0392] the address the owner can open on their own phone", () => {
  it("is the whole address that was asked for when the site refuses, and is not in what is told to the model", async () => {
    const sight = await openedOnce({ status: 403 });
    expect(sight.address).toBe(SITE);
    expect(sight.report()).not.toHaveProperty("url");
  });

  it("shows no picture of the page before when a site is spared because it refused lately", () => {
    const sight = newSight(pageHeardOn(newChannel()));
    sight.open({ url: SITE, slowAfterMs: 8_000, settleMs: 0 });
    sight.giveUp("refused", REFUSED_LATELY);
    expect(sight.report()).toMatchObject({ phase: "refused", why: REFUSED_LATELY });
    expect(sight.picture).toBe(false);
    expect(sight.address).toBe(SITE);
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
      eventsOf: ({ heard }) => heard,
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

describe("[I-261224-1qh9] a last picture of the page before that comes after the next page is there", () => {
  const seconds = (at) => at / 1000 - (Date.now() - Number(process.hrtime.bigint()) / 1e6) / 1000;
  const newPageShown = async ({ paintedAt }) => {
    const channel = newChannel();
    const page = pageHeardOn(channel);
    const sight = new Sight({
      eventsOf: ({ heard }) => heard,
      currentPage: () => page,
      driver: () => "himawari",
      shape: () => "phone",
      changed: () => undefined,
      drawable: () => undefined,
    });
    sight.follow(page);
    await sight.listens(page);
    const happens = (name, at) =>
      channel.emit("Page.lifecycleEvent", {
        frameId: FRAME,
        loaderId: "new",
        name,
        timestamp: seconds(at),
      });
    channel.emit("Page.frameNavigated", { frame: { id: FRAME, loaderId: "new", url: SITE } });
    if (paintedAt !== undefined) happens("firstContentfulPaint", paintedAt);
    happens("load", Date.now());
    expect(sight.picture).toBe(true);
    return sight;
  };

  it("tells it from the first picture of the new page by when it was drawn", async () => {
    const paintedAt = Date.now() + 50;
    const sight = await newPageShown({ paintedAt });
    expect(sight.drew({ drawnAt: paintedAt - 35, asked: false })).toBe(false);
    expect(sight.drew({ drawnAt: paintedAt, asked: false })).toBe(true);
  });

  it("trusts no picture of a page that painted nothing until one was taken on purpose", async () => {
    const sight = await newPageShown({});
    const loadedAt = Date.now();
    expect(sight.drew({ drawnAt: loadedAt + 5, asked: false })).toBe(false);
    const answeredAt = loadedAt + 80;
    expect(sight.drew({ drawnAt: loadedAt - 100, asked: true, answeredAt })).toBe(false);
    expect(sight.drew({ drawnAt: loadedAt + 20, asked: true, answeredAt })).toBe(true);
    expect(sight.drew({ drawnAt: loadedAt + 43, asked: false })).toBe(false);
    expect(sight.drew({ drawnAt: answeredAt + 1, asked: false })).toBe(true);
  });
});

describe("[ADR-0415] whether the page is waiting for the owner", () => {
  it("says so from the moment the owner is asked until the question is over", () => {
    const sight = newSight(pageHeardOn(newChannel()));
    expect(sight.asking).toBe(false);
    sight.askOwner(true);
    expect(sight.asking).toBe(true);
    sight.askOwner(false);
    expect(sight.asking).toBe(false);
  });
});
