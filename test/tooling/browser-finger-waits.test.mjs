import { EventEmitter } from "node:events";
import { chromium } from "playwright-core";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import {
  EdgeSwipe,
  fingerOn,
  mouseOn,
} from "../../packages/runtime-sandbox/computer-image/browser-hand.mjs";
import { Inbox } from "../../packages/runtime-sandbox/computer-image/browser-inbox.mjs";
import {
  askingBeforeAPress,
  beforeEachTry,
  lettingTouchesPass,
  ownSessionOf,
  seeingWhereAClickLanded,
  stayingOnThePage,
} from "../../packages/runtime-sandbox/computer-image/browser-playwright.mjs";
import { Shapes } from "../../packages/runtime-sandbox/computer-image/browser-shape.mjs";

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

describe("[I-261228-mjnl] a page whose next page has not answered, so Chromium holds back every script", () => {
  const png = async () => ({ data: "picture" });

  it("is only waited for a moment after a picture was taken, and the finger may go on", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    onTestFinished(() => vi.useRealTimers());
    const page = Object.assign(new EventEmitter(), { mainFrame: () => ({ evaluate: never }) });
    const phone = { width: 402, height: 720, scale: 3, mobile: true };
    const shapes = new Shapes({ newCDPSession: async () => ({ send: png }) }, phone, {});
    await shapes.sharp(page, { send: png }, { format: "jpeg", quality: 70 });
    let free = false;
    void shapes.finger(page).ready.then(() => {
      free = true;
    });
    await vi.advanceTimersByTimeAsync(100);
    expect(free).toBe(false);
    await vi.advanceTimersByTimeAsync(300);
    expect(free).toBe(true);
  });
});

describe("[I-261228-mjnl] a finger that moves faster than the page can follow", () => {
  const move = (finger, x) => ({ message: { type: "press", phase: "move", x }, finger });

  function slowInbox() {
    const ran = [];
    let next = Promise.withResolvers();
    const waits = new Inbox({
      run: async ({ message, finger }) => {
        ran.push([finger, message.phase, message.x]);
        await next.promise;
      },
      answers: async () => true,
    });
    const answer = async () => {
      next.resolve();
      next = Promise.withResolvers();
      await settled();
    };
    return { waits, ran, answer };
  }

  it("goes straight to where the finger is now, and lifts it there", async () => {
    const { waits, ran, answer } = slowInbox();
    waits.put(press(1, "down"));
    for (const x of [1, 2, 3]) waits.put(move(1, x));
    await answer();
    for (const x of [4, 5, 6]) waits.put(move(1, x));
    waits.put(press(1, "up"));
    await answer();
    await answer();
    expect(ran).toEqual([
      [1, "down", undefined],
      [1, "move", 3],
      [1, "move", 6],
      [1, "up", undefined],
    ]);
  });

  it("REVERSE: never joins two fingers, and skips nothing the page keeps up with", async () => {
    const { waits, ran, answer } = slowInbox();
    waits.put(move(1, 1));
    waits.put(move(1, 2));
    waits.put(press(1, "up"));
    waits.put(press(2, "down"));
    waits.put(move(2, 3));
    for (let turn = 0; turn < 5; turn += 1) await answer();
    waits.put(move(2, 4));
    await answer();
    waits.put(move(2, 5));
    await answer();
    expect(ran.map(([, , x]) => x)).toEqual([1, 2, undefined, undefined, 3, 4, 5]);
  });
});

describe("[I-261228-mjnl] a finger the page has no time for", () => {
  it("goes on as a touch the browser scrolls with by itself, without waiting for an answer", async () => {
    const { opened, open } = sessions();
    const finger = fingerOn(open);
    await finger.down(10, 600);
    finger.glide(10, 600, 1_000);
    await finger.move(10, 500, 1_001);
    await expect.poll(() => opened[1].sent.length).toBe(3);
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
    expect(times).toEqual([1_000, 1_017, 1_040]);
  });

  it("catches up like a real finger, one move for each picture on the screen, because Chromium loses moves that come all at once", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    onTestFinished(() => vi.useRealTimers());
    const { opened, open } = sessions();
    const finger = fingerOn(open);
    finger.glide(10, 600, Date.now());
    const [, session] = opened;
    const sentAt = [];
    const send = session.send;
    session.send = (method, params) => {
      sentAt.push([params.type ?? params.enabled, params.y, Date.now()]);
      return send(method, params);
    };
    const startedAt = Date.now();
    for (const y of [500, 400, 300]) await finger.move(10, y, startedAt);
    const left = finger.letGo(10, 300);
    await vi.advanceTimersByTimeAsync(200);
    await left;
    expect(sentAt.map(([what, y]) => [what, y])).toEqual([
      [true, undefined],
      ["mousePressed", 600],
      ["mouseMoved", 300],
      [false, undefined],
    ]);
    const [, pressedAt, movedAt, leftAt] = sentAt.map(([, , at]) => at);
    expect(movedAt - pressedAt).toBe(17);
    expect(leftAt - movedAt).toBe(17);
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

describe("[I-261229-xqas] a mouse that was never pressed", () => {
  async function drags({ pressed }) {
    const sent = [];
    const mouse = mouseOn({ send: async (_, { type, x }) => sent.push([type, x]) });
    await mouse.hover(10, 5);
    if (pressed) await mouse.down(10, 5);
    await mouse.move(40, 5);
    await mouse.up(40, 5);
    return sent;
  }

  it("drags nothing and lets nothing go", async () => {
    expect(await drags({ pressed: false })).toEqual([["mouseMoved", 10]]);
  });

  it("REVERSE: drags and lets go once it is pressed", async () => {
    expect(await drags({ pressed: true })).toEqual([
      ["mouseMoved", 10],
      ["mousePressed", 10],
      ["mouseMoved", 40],
      ["mouseReleased", 40],
    ]);
  });
});

describe("[I-261229-6y3p] swiping in from the left edge of the phone", () => {
  const screen = { width: 400, height: 800 };
  const swipe = (...places) => {
    const edge = new EdgeSwipe();
    return places.map(([x, y], at) => {
      const phase = at === 0 ? "down" : at === places.length - 1 ? "up" : "move";
      return edge.take({ phase, x: x / screen.width, y: y / screen.height }, screen);
    });
  };
  const held = { holds: true };

  it("goes back a page once the finger lifts far enough in, and the page never feels it", () => {
    expect(swipe([4, 400], [40, 404], [90, 410], [90, 410])).toEqual([
      held,
      held,
      held,
      { holds: true, goesBack: true },
    ]);
  });

  it("stays when the finger lifts too early or goes back to the edge", () => {
    expect(swipe([4, 400], [60, 400], [60, 400]).at(-1)).toEqual({ holds: true, goesBack: false });
    expect(swipe([4, 400], [200, 400], [10, 400]).at(-1)).toEqual({ holds: true, goesBack: false });
  });

  it("gives the page everything when the finger scrolls or only taps at the edge", () => {
    const first = { phase: "down", x: 0.01, y: 0.5 };
    expect(swipe([4, 400], [6, 380], [200, 100], [200, 100])).toEqual([held, { first }, {}, {}]);
    expect(swipe([4, 400], [4, 400])).toEqual([held, { first }]);
  });

  it("REVERSE: leaves a swipe that starts further in to the page", () => {
    expect(swipe([17, 400], [200, 400], [300, 400])).toEqual([{}, {}, {}]);
  });
});

describe("[I-261229-6y3p] what Playwright turns off in Chromium", () => {
  it("also covers going back a page on a sideways swipe, and keeps the rest of its list", () => {
    const list = '"--disable-features=" + disabledFeatures.join(",")';
    const args = new Function("disabledFeatures", `return [${stayingOnThePage(list)}]`);
    expect(args(["Translate", "MediaRouter"])).toEqual([
      "--disable-features=Translate,MediaRouter,OverscrollHistoryNavigation",
    ]);
  });

  it("says so when a new Playwright keeps that list elsewhere", () => {
    expect(() => stayingOnThePage("nothing")).toThrow("BROWSER_PLAYWRIGHT_FEATURES_MOVED");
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

  it("says so when a new Playwright keeps its own line to the page somewhere else", () => {
    expect(() => ownSessionOf({})).toThrow("BROWSER_PLAYWRIGHT_SESSION_MOVED");
  });
});

describe("a press Playwright held back because something slid over the button", () => {
  it("is noticed without waiting for the page that a press opens", () => {
    const click = "{ ...options, waitAfter: !options.noWaitAfter }";
    const [one, other] = seeingWhereAClickLanded(`${click};${click}`).split(";");
    const waits = new Function("options", `return (${one}).waitAfter`);
    expect(waits({ noWaitAfter: true })).toBe("disabled");
    expect(waits({})).toBe(true);
    expect(other).toBe(one);
  });

  it("says so when a new Playwright decides that elsewhere", () => {
    expect(() => seeingWhereAClickLanded("nothing")).toThrow("BROWSER_PLAYWRIGHT_CLICK_MOVED");
  });
});

describe("[I-261231-yepe] what Playwright asks right before it presses", () => {
  const asks =
    "await race(this.instrumentation.onBeforeInputAction(this, progress2.metadata, point, maybeResult.box));";

  it("is still asked once, and a new Playwright that asks elsewhere is noticed", async () => {
    expect(askingBeforeAPress(asks)).toBe(asks);
    for (const source of ["nothing", `${asks}${asks}`])
      expect(() => askingBeforeAPress(source)).toThrow("BROWSER_PLAYWRIGHT_PRESS_MOVED");
    await expect(beforeEachTry({}, never, never)).rejects.toThrow("BROWSER_PLAYWRIGHT_PRESS_MOVED");
  });
});
