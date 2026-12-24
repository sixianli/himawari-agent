import { EventEmitter } from "node:events";
import { describe, expect, it } from "vitest";
import { Sight } from "../../packages/runtime-sandbox/computer-image/browser-sight.mjs";

const SITE = "https://closed.example/";
const FRAME = "main-frame";

async function openedOnce({ status, waits = false }) {
  const channel = new EventEmitter();
  channel.send = async (method) =>
    method === "Page.getFrameTree"
      ? { frameTree: { frame: { id: FRAME, loaderId: "before", url: "about:blank" } } }
      : {};
  const page = new EventEmitter();
  page.context = () => ({ newCDPSession: async () => channel });
  page.url = () => "about:blank";
  const sight = new Sight({
    currentPage: () => page,
    driver: () => "himawari",
    shape: () => "phone",
    changed: () => undefined,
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
