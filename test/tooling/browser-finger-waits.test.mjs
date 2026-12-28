import { chromium } from "playwright-core";
import { describe, expect, it } from "vitest";
import { fingerOn } from "../../packages/runtime-sandbox/computer-image/browser-hand.mjs";
import { Inbox } from "../../packages/runtime-sandbox/computer-image/browser-inbox.mjs";
import { lettingTouchesPass } from "../../packages/runtime-sandbox/computer-image/browser-playwright.mjs";

const press = (finger, phase, far = false) => ({ message: { type: "press", phase }, finger, far });
const never = () => new Promise(() => undefined);
const settled = () => new Promise((resolve) => setTimeout(resolve, 20));

function inbox({ silent }) {
  const outcomes = [];
  const waits = new Inbox({
    run: async ({ message, finger, far }, turn) => {
      const work = far ? Promise.resolve() : never();
      const { outcome } = await turn.until(work);
      outcomes.push([finger ?? message.type, message.phase, outcome]);
    },
    answers: async () => !silent(),
  });
  return { waits, outcomes };
}

function sessions() {
  const opened = [];
  const open = async () => {
    const session = { sent: [], detached: false };
    session.send = async (method, params) => {
      session.sent.push([method.split(".")[1], params]);
      return method === "Input.dispatchMouseEvent" ? never() : undefined;
    };
    session.detach = async () => {
      session.detached = true;
    };
    opened.push(session);
    return session;
  };
  return { opened, open };
}

describe("[I-261228-mjnl] who waits for a page that does not answer", () => {
  it("lets a finger that moves on overtake the tap before it, and hurries its own press", async () => {
    const { waits, outcomes } = inbox({ silent: () => true });
    waits.put(press(1, "down"));
    waits.put(press(2, "down"));
    waits.put(press(2, "move", true));
    await expect
      .poll(() => outcomes)
      .toEqual([
        [1, "down", "overtaken"],
        [2, "down", "hurried"],
        [2, "move", "done"],
      ]);
  });

  it("does not let a page that hangs keep the owner from handing the browser back", async () => {
    const { waits, outcomes } = inbox({ silent: () => true });
    waits.put({ message: { type: "key" } });
    waits.put({ message: { type: "control" } });
    await expect.poll(() => outcomes[0]).toEqual(["key", undefined, "overtaken"]);
  });

  it("REVERSE: leaves a press alone while the page still answers, and a tap nothing moves past", async () => {
    const answering = inbox({ silent: () => false });
    answering.waits.put(press(1, "down"));
    answering.waits.put(press(1, "move", true));
    const tapping = inbox({ silent: () => true });
    tapping.waits.put(press(1, "down"));
    tapping.waits.put(press(1, "up"));
    await settled();
    expect(answering.outcomes).toEqual([]);
    expect(tapping.outcomes).toEqual([]);
  });
});

describe("[I-261228-mjnl] a finger the page has no time for", () => {
  it("goes on as a touch the browser scrolls with by itself, without waiting for an answer", async () => {
    const { opened, open } = sessions();
    const finger = fingerOn(open);
    await finger.down(10, 600);
    finger.glide(10, 600, 1_000);
    await finger.move(10, 500, 1_001);
    await finger.move(10, 400, 1_040);
    await expect.poll(() => opened[1].sent.length).toBe(4);
    expect(opened[0].detached).toBe(true);
    expect(opened[1].sent.map(([method, { type }]) => type ?? method)).toEqual([
      "setEmitTouchEventsForMouse",
      "mousePressed",
      "mouseMoved",
      "mouseMoved",
    ]);
    const times = opened[1].sent.slice(1).map(([, { timestamp }]) => Math.round(timestamp * 1000));
    expect(times).toEqual([1_000, 1_006, 1_040]);
  });

  it("stops being a touch at once when it leaves, so what comes next is not taken for it", async () => {
    const { opened, open } = sessions();
    const finger = fingerOn(open);
    finger.glide(10, 600, 1_000);
    await finger.letGo(10, 500);
    await expect.poll(() => opened[1].detached).toBe(true);
    expect(opened[1].sent.at(-1)).toEqual(["setEmitTouchEventsForMouse", { enabled: false }]);
  });

  it("REVERSE: stays an ordinary touch as long as nobody hurries it", async () => {
    const { opened, open } = sessions();
    const finger = fingerOn(open);
    await finger.down(10, 600);
    await finger.move(10, 500, 1_000);
    await finger.up(10, 500, 1_010);
    expect(opened).toHaveLength(1);
    expect(opened[0].sent.map(([, { type }]) => type)).toEqual([
      "touchStart",
      "touchMove",
      "touchEnd",
    ]);
  });
});

describe("[I-261228-mjnl] the script Playwright puts into every page", () => {
  it("no longer makes the browser ask the page before it scrolls", () => {
    expect(chromium.name()).toBe("chromium");
    const before = "add(event, listener, { capture: true, passive: false });";
    expect(lettingTouchesPass(before)).toBe(
      'add(event, listener, { capture: true, passive: event.startsWith(\\"touch\\") });',
    );
  });

  it("says so when a new Playwright no longer has the words that are replaced", () => {
    expect(() => lettingTouchesPass("nothing of the kind")).toThrow(
      "BROWSER_PLAYWRIGHT_LISTENERS_MOVED",
    );
  });
});
