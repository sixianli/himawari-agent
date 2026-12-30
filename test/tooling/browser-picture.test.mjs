import { EventEmitter } from "node:events";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { Flight, Picture } from "../../packages/runtime-sandbox/computer-image/browser-picture.mjs";
import { DESKTOP, Shapes } from "../../packages/runtime-sandbox/computer-image/browser-shape.mjs";

function sendOver({ roundTripMs, frameMs, everyMs, forMs }) {
  let now = 0;
  const flight = new Flight(() => now);
  const landings = [];
  let lineFreeAt = 0;
  let sent = 0;
  let longest = 0;
  for (; now < forMs; now += 1) {
    while (landings.length > 0 && landings[0].at <= now) {
      longest = now > forMs / 2 ? Math.max(longest, now - landings[0].sentAt) : 0;
      landings.shift();
      flight.landed();
    }
    if (now % everyMs !== 0 || flight.full) continue;
    lineFreeAt = Math.max(lineFreeAt, now) + frameMs;
    landings.push({ at: lineFreeAt + roundTripMs, sentAt: now });
    flight.sent();
    if (now > forMs / 2) sent += 1;
  }
  return { perSecond: (sent * 1000) / (forMs / 2), longest };
}

describe("[ADR-0392] how many pictures are on their way at once", () => {
  it("does not let a far away phone slow the pictures down", () => {
    expect(
      sendOver({ roundTripMs: 150, frameMs: 1, everyMs: 25, forMs: 6_000 }).perSecond,
    ).toBeGreaterThan(38);
  });

  it("does not pile pictures up on a narrow line, so a touch is seen soon", () => {
    const { perSecond, longest } = sendOver({
      roundTripMs: 150,
      frameMs: 100,
      everyMs: 25,
      forMs: 20_000,
    });
    expect(perSecond).toBeGreaterThan(9);
    expect(longest).toBeLessThan(600);
  });
});

class Screen extends EventEmitter {
  async send() {}

  async detach() {}

  shows(data, times = 1, scrollOffsetY = 0) {
    this.emit("Page.screencastFrame", {
      data,
      sessionId: 1,
      metadata: { deviceWidth: 402 * times, deviceHeight: 552 * times, scrollOffsetY },
    });
  }
}

const PHONE = { width: 402, height: 552, scale: 3, mobile: true };

const untouched = () => ({ ready: Promise.resolve(), release: () => undefined });

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

describe("[ADR-0392] the phone changes how big it wants the picture", () => {
  it("waits for the next picture instead of sharpening one it has thrown away", async () => {
    const screen = new Screen();
    const offered = [];
    let looks = 0;
    const picture = new Picture(screen, {
      size: { maxWidth: 1206, maxHeight: 1656, quality: 60 },
      shape: () => PHONE,
      flight: new Flight(),
      document: () => "page",
      offer: ({ data }) => offered.push(data),
      sharp: async () => {
        looks += 1;
        return { data: "sharp", tookMs: 0 };
      },
      finger: untouched,
    });
    await picture.start();
    screen.shows("first");
    await picture.resize({ maxWidth: 1206, maxHeight: 1200, quality: 60 });
    picture.landed();
    await pause(200);
    expect(looks).toBe(0);
    screen.shows("second");
    await expect.poll(() => offered).toEqual(["first", "second", "sharp"]);
    picture.stop();
  });
});

describe("[I-261228-mjnl] a finger asks the picture whether the page has moved", () => {
  it("knows how far the page went without asking the page, even while no more pictures may leave", async () => {
    const screen = new Screen();
    const picture = new Picture(screen, {
      size: { maxWidth: 1206, maxHeight: 1656, quality: 60 },
      shape: () => PHONE,
      flight: new Flight(),
      document: () => "page",
      offer: () => true,
      sharp: async () => null,
      finger: untouched,
    });
    onTestFinished(() => picture.stop());
    await picture.start();
    screen.shows("top");
    expect(picture.scrolled).toBe(0);
    screen.shows("lower", 1, 120);
    screen.shows("lowest", 1, 480);
    expect(picture.scrolled).toBe(480);
  });
});

describe("[ADR-0392] a far away phone watches a page that keeps moving", () => {
  it("gets nearly every picture Chromium draws once the first second is over", async () => {
    vi.useFakeTimers({ toFake: ["Date", "performance", "setTimeout", "clearTimeout"] });
    onTestFinished(() => vi.useRealTimers());
    const screen = new Screen();
    let shown = 0;
    const picture = new Picture(screen, {
      size: { maxWidth: 1206, maxHeight: 1656, quality: 60 },
      shape: () => PHONE,
      flight: new Flight(),
      document: () => "page",
      offer: () => {
        shown += 1;
        setTimeout(() => picture.landed(), 200);
        return true;
      },
      sharp: async () => null,
      finger: untouched,
    });
    await picture.start();
    const drawn = async (pictures) => {
      const before = shown;
      for (let each = 0; each < pictures; each += 1) {
        picture.touched();
        screen.shows(`picture ${shown} ${each}`);
        await vi.advanceTimersByTimeAsync(40);
      }
      return shown - before;
    };
    await drawn(25);
    expect(await drawn(100)).toBeGreaterThan(90);
    picture.stop();
  });
});

describe("[I-261218-m2at] someone else takes a sharp picture of the same page", () => {
  it("still tells the phone how big the page is, not how big the picture being taken is", async () => {
    const screen = new Screen();
    const offered = [];
    const picture = new Picture(screen, {
      size: { maxWidth: 1206, maxHeight: 1656, quality: 60 },
      shape: () => PHONE,
      flight: new Flight(),
      document: () => "page",
      offer: ({ data, width, height }) => offered.push({ data, width, height }),
      sharp: async () => null,
      finger: untouched,
    });
    await picture.start();
    screen.shows("while the other picture is taken", PHONE.scale);
    screen.shows("again", PHONE.scale);
    expect(offered).toEqual([
      { data: "while the other picture is taken", width: PHONE.width, height: PHONE.height },
    ]);
    picture.stop();
  });
});

describe("[I-261224-hrhi] the owner puts a finger down while the page's picture is being taken", () => {
  const touching = async (readyAfterMs) => {
    vi.useFakeTimers({ toFake: ["Date", "performance", "setTimeout", "clearTimeout"] });
    onTestFinished(() => vi.useRealTimers());
    const picture = new Picture(new Screen(), {
      size: { maxWidth: 1206, maxHeight: 1656, quality: 60 },
      shape: () => PHONE,
      flight: new Flight(),
      document: () => "page",
      offer: () => true,
      sharp: async () => null,
      finger: () => ({
        ready: new Promise((resolve) => setTimeout(resolve, readyAfterMs)),
        release: () => undefined,
      }),
    });
    const down = { yet: false };
    void picture.fingerDown().then(() => {
      down.yet = true;
    });
    return down;
  };

  it("waits for a slow machine to finish the picture, or Chromium puts the finger down elsewhere", async () => {
    const down = await touching(1_500);
    await vi.advanceTimersByTimeAsync(1_400);
    expect(down.yet).toBe(false);
    await vi.advanceTimersByTimeAsync(200);
    expect(down.yet).toBe(true);
  });

  it("does not wait for a picture that never comes", async () => {
    const down = await touching(3_600_000);
    await vi.advanceTimersByTimeAsync(4_000);
    expect(down.yet).toBe(true);
  });
});

describe("[I-261224-1qh9] nobody can tell whether a picture is of the page before", () => {
  it.each([
    ["phone", PHONE],
    ["desk", { width: 1280, height: 720, scale: 1, mobile: false }],
  ])("takes one on purpose, again if it was lost, on a %s", async (_name, shape) => {
    const screen = new Screen();
    const offered = [];
    const looks = [null, { data: "on purpose", tookMs: 0 }];
    const picture = new Picture(screen, {
      size: { maxWidth: 1206, maxHeight: 1656, quality: 60 },
      shape: () => shape,
      flight: new Flight(),
      document: () => "page",
      offer: ({ data }, { asked }) => {
        offered.push([data, asked]);
        if (!asked) picture.again();
        return asked;
      },
      sharp: async () => looks.shift(),
      finger: untouched,
    });
    await picture.start();
    screen.shows("nobody knows");
    await expect
      .poll(() => offered)
      .toEqual([
        ["nobody knows", false],
        ["on purpose", true],
      ]);
    await pause(200);
    expect(offered).toHaveLength(2);
    picture.stop();
  });

  it("says when the one taken on purpose was asked for and when it was there", async () => {
    const screen = new Screen();
    const taken = [];
    const picture = new Picture(screen, {
      size: { maxWidth: 1206, maxHeight: 1656, quality: 60 },
      shape: () => PHONE,
      flight: new Flight(),
      document: () => "page",
      offer: (_picture, drawing) => {
        if (drawing.asked) taken.push({ ...drawing, now: Date.now() });
        else picture.again();
        return drawing.asked;
      },
      sharp: async () => ({ data: "on purpose", tookMs: 60 }),
      finger: untouched,
    });
    await picture.start();
    screen.shows("nobody knows");
    await expect.poll(() => taken.length).toBeGreaterThan(0);
    const [{ drawnAt, answeredAt, now }] = taken;
    expect(answeredAt - drawnAt).toBe(60);
    expect(now - answeredAt).toBeLessThan(50);
    picture.stop();
  });
});

class Chromium {
  measured = [];
  taking = 0;
  most = 0;
  silent = 0;
  undrawn = 0;
  detached = 0;
  clips = [];

  async newCDPSession() {
    return this;
  }

  async detach() {
    this.detached += 1;
  }

  async send(method, sent) {
    if (method === "Browser.getVersion") return { userAgent: "computer" };
    if (method === "Emulation.setDeviceMetricsOverride") this.measured.push(sent.width);
    if (method === "Page.getLayoutMetrics")
      return { cssVisualViewport: { clientWidth: 1280, clientHeight: 720, pageX: 0, pageY: 0 } };
    if (method !== "Page.captureScreenshot") return {};
    if (this.silent > 0) {
      this.silent -= 1;
      return new Promise(() => undefined);
    }
    if (this.undrawn > 0) {
      this.undrawn -= 1;
      throw new Error(
        "cdpSession.send: Protocol error (Page.captureScreenshot): Unable to capture screenshot",
      );
    }
    this.clips.push(sent.clip);
    this.taking += 1;
    this.most = Math.max(this.most, this.taking);
    await pause(20);
    this.taking -= 1;
    return { data: "picture" };
  }
}

class Page extends EventEmitter {
  mainFrame() {
    return this;
  }

  async evaluate() {}
}

describe("[I-261218-m2at] pictures of one page are taken one at a time", () => {
  const wanted = { format: "jpeg", quality: 60 };
  const shaped = (shape) => {
    const chromium = new Chromium();
    return { chromium, page: new Page(), shapes: new Shapes(chromium, shape, { phone: "phone" }) };
  };

  it("never overlaps the card's picture, the full screen's and Himawari's own", async () => {
    for (const shape of [PHONE, { width: 1280, height: 720, scale: 2, mobile: false }]) {
      const { chromium, page, shapes } = shaped(shape);
      await Promise.all([
        shapes.sharp(page, chromium, wanted),
        shapes.sharp(page, chromium, wanted),
        shapes.picture(page, { format: "png", timeout: 1_000 }),
      ]);
      expect(chromium.most).toBe(1);
    }
  });

  it("[I-261224-hrhi] leaves the page's size alone for the owner's picture and for drawing it anew, because Chromium loses track of whose finger it is when a picture resizes the page", async () => {
    for (const shape of [PHONE, { width: 1280, height: 720, scale: 2, mobile: false }]) {
      const { chromium, page, shapes } = shaped(shape);
      await shapes.sharp(page, chromium, wanted);
      await shapes.redraw(page, chromium);
      expect(new Set(chromium.clips)).toEqual(new Set([undefined]));
    }
  });

  it("[I-261224-hrhi] draws the page anew, from a connection that never resized it, after each picture that did and before a finger may touch it", async () => {
    const taking = async (shape, take) => {
      const { chromium, page, shapes } = shaped(shape);
      const took = [];
      const taker = (name) => ({
        detach: async () => took.push(`${name} left`),
        send: async (method, sent) => {
          if (method === "Page.captureScreenshot") took.push(sent.clip ? `${name} resized` : name);
          return chromium.send(method, sent);
        },
      });
      chromium.newCDPSession = async () => taker("own");
      page.evaluate = async () => took.push("drawn");
      const taken = take(shapes, page, taker("live"));
      await pause(5);
      const finger = shapes.finger(page);
      await taken;
      await finger.ready;
      await pause(5);
      return took;
    };
    const desk = { width: 1280, height: 720, scale: 2, mobile: false };
    const sharp = (shapes, page, live) => shapes.sharp(page, live, wanted);
    const himawaris = (shapes, page) => shapes.picture(page, { format: "png", timeout: 1_000 });
    expect(await taking(PHONE, sharp)).toEqual(["own", "drawn", "live"]);
    expect(await taking(desk, himawaris)).toEqual(["own resized", "drawn", "own", "own left"]);
    expect(await taking(desk, sharp)).toEqual(["live"]);
    expect(await taking(PHONE, himawaris)).toEqual(["own", "own left"]);
  });

  it("takes pictures of two different pages at the same time", async () => {
    const { chromium, page, shapes } = shaped(PHONE);
    await Promise.all([
      shapes.sharp(page, chromium, wanted),
      shapes.sharp(new Page(), chromium, wanted),
    ]);
    expect(chromium.most).toBe(2);
  });

  it("takes none while a finger is on the page, and goes on once it is lifted", async () => {
    const { chromium, page, shapes } = shaped(PHONE);
    const running = shapes.sharp(page, chromium, wanted);
    const finger = shapes.finger(page);
    await finger.ready;
    expect(chromium.taking).toBe(0);
    await running;
    const next = shapes.sharp(page, chromium, wanted);
    await pause(60);
    expect(chromium.taking).toBe(0);
    finger.release();
    expect(await next).toMatchObject({ data: "picture" });
  });

  it("gives the page its new shape again when it changed while its picture was taken", async () => {
    const { chromium, page, shapes } = shaped(PHONE);
    const running = shapes.sharp(page, chromium, wanted);
    await pause(5);
    await shapes.wear(page, { width: 1280, height: 720, scale: 1, mobile: false });
    await running;
    expect(chromium.measured).toEqual([402, 1280, 1280]);
  });

  it("goes on with the next picture after one that failed", async () => {
    const { chromium, page, shapes } = shaped(PHONE);
    const gone = { send: () => Promise.reject(new Error("closed")) };
    const desk = { width: 1280, height: 720, scale: 2, mobile: false };
    await shapes.wear(page, desk);
    const failed = shapes.sharp(page, gone, wanted);
    const next = shapes.sharp(page, chromium, wanted);
    await expect(failed).rejects.toThrow("closed");
    expect(await next).toMatchObject({ data: "picture" });
  });
});

describe("[I-261224-ugnp] a picture Chromium never answers", () => {
  const wanted = { format: "jpeg", quality: 60 };
  const silentOnce = () => {
    const chromium = new Chromium();
    chromium.silent = 1;
    return { chromium, page: new Page(), shapes: new Shapes(chromium, PHONE, { phone: "phone" }) };
  };

  it("is given up once the page has gone on, and the next ones are taken", async () => {
    const { chromium, page, shapes } = silentOnce();
    const lost = shapes.sharp(page, chromium, wanted);
    const next = shapes.sharp(page, chromium, wanted);
    await pause(20);
    page.emit("framenavigated", page);
    await expect(lost).rejects.toThrow("BROWSER_PICTURE_LOST");
    expect(chromium.detached).toBe(1);
    expect(chromium.measured.at(-1)).toBe(PHONE.width);
    expect(await next).toMatchObject({ data: "picture" });
    expect(page.listenerCount("framenavigated")).toBe(0);
  });

  it("is taken once more when it was Himawari's own", async () => {
    const { page, shapes } = silentOnce();
    const own = shapes.picture(page, { format: "jpeg", timeout: 3_000 });
    await pause(20);
    page.emit("framenavigated", page);
    expect(await own).toBe("picture");
  });

  it("does not hold up the next one when the page does not answer to being set right either", async () => {
    vi.useFakeTimers();
    onTestFinished(() => vi.useRealTimers());
    const { chromium, page, shapes } = silentOnce();
    chromium.silent = 0;
    const next = shapes.sharp(page, chromium, wanted).catch(() => {
      chromium.newCDPSession = async () => chromium;
      return shapes.sharp(page, chromium, wanted);
    });
    chromium.newCDPSession = () => new Promise(() => undefined);
    await vi.advanceTimersByTimeAsync(13_000);
    expect(await next).toMatchObject({ data: "picture" });
  });

  it("is given up in the end though the page stayed", async () => {
    vi.useFakeTimers();
    onTestFinished(() => vi.useRealTimers());
    const { chromium, page, shapes } = silentOnce();
    const lost = shapes.sharp(page, chromium, wanted).catch(({ message }) => message);
    await vi.advanceTimersByTimeAsync(11_000);
    expect(await lost).toBe("BROWSER_PICTURE_LOST");
  });
});

describe("[I-261224-ugnp] a page Chromium has not drawn yet", () => {
  const undrawnFor = (pictures) => {
    const chromium = new Chromium();
    chromium.undrawn = pictures;
    return { page: new Page(), shapes: new Shapes(chromium, DESKTOP, { phone: "phone" }) };
  };

  it("is taken again until it is drawn", async () => {
    const { page, shapes } = undrawnFor(3);
    expect(await shapes.picture(page, { format: "png", timeout: 5_000 })).toBe("picture");
  });

  it("is given up when it never is", async () => {
    const { page, shapes } = undrawnFor(Number.POSITIVE_INFINITY);
    await expect(shapes.picture(page, { format: "png", timeout: 400 })).rejects.toThrow(
      "BROWSER_PICTURE_TIMEOUT",
    );
  });
});

class Line {
  constructor({ kilobytesPerSecond, roundTripMs }) {
    this.kilobytesPerSecond = kilobytesPerSecond;
    this.roundTripMs = roundTripMs;
    this.freeAt = 0;
  }

  carry(bytes, arrived) {
    const now = performance.now();
    this.freeAt = Math.max(this.freeAt, now) + bytes / this.kilobytesPerSecond;
    setTimeout(arrived, this.freeAt - now + this.roundTripMs);
  }
}

class DrawnScreen extends Screen {
  asked = [];

  async send(method, params) {
    if (method === "Page.startScreencast") this.asked.push(params);
  }

  draws(turn) {
    const { quality, maxWidth } = this.asked.at(-1);
    const across = Math.min(maxWidth, 603) / 603;
    const bytes = 150_000 * (quality / 70) ** 0.65 * across ** 1.7;
    this.shows(`${turn}`.padEnd(Math.round(bytes), "."), 1, turn);
  }
}

describe("[I-261228-mjnl] a phone on a narrow line pushes a page up", () => {
  const watchOver = async (line, shape = PHONE) => {
    vi.useFakeTimers({ toFake: ["Date", "performance", "setTimeout", "clearTimeout"] });
    onTestFinished(() => vi.useRealTimers());
    const screen = new DrawnScreen();
    const flight = new Flight();
    const landed = [];
    const picture = new Picture(screen, {
      size: { maxWidth: 1206, maxHeight: 1656, quality: 70 },
      shape: () => shape,
      flight,
      document: () => "page",
      offer: ({ data }) => {
        const sentAt = performance.now();
        line.carry(data.length, () => {
          landed.push({ data, size: data.length, tookMs: performance.now() - sentAt });
          picture.landed();
        });
        return true;
      },
      sharp: async () => ({ data: "sharp", tookMs: 0 }),
      finger: untouched,
    });
    onTestFinished(() => picture.stop());
    await picture.start();
    let turn = 0;
    const push = async (seconds) => {
      const before = landed.length;
      for (let each = 0; each < seconds * 30; each += 1) {
        picture.touched();
        turn += 1;
        screen.draws(turn);
        await vi.advanceTimersByTimeAsync(1000 / 30);
      }
      return landed.slice(before);
    };
    return { push, flight, landed };
  };

  it("gets smaller pictures, so many more of them arrive and none waits long", async () => {
    const { push } = await watchOver(new Line({ kilobytesPerSecond: 625, roundTripMs: 150 }));
    await push(3);
    const pictures = await push(3);
    expect(pictures.length / 3).toBeGreaterThan(12);
    expect(Math.max(...pictures.map(({ tookMs }) => tookMs))).toBeLessThan(500);
  });

  it("gets a clear picture once the page stands still, also where moving pictures are never small", async () => {
    const { push, landed } = await watchOver(
      new Line({ kilobytesPerSecond: 625, roundTripMs: 150 }),
      { width: 1206, height: 1656, scale: 1, mobile: false },
    );
    await push(3);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(landed.at(-1).data).toBe("sharp");
  });

  it("gets full pictures again once the line is wide", async () => {
    const line = new Line({ kilobytesPerSecond: 625, roundTripMs: 150 });
    const { push } = await watchOver(line);
    const narrow = await push(4);
    line.kilobytesPerSecond = 20_000;
    line.roundTripMs = 20;
    await push(4);
    const wide = await push(1);
    expect(narrow.at(-1).size).toBeLessThan(100_000);
    expect(wide.at(-1).size).toBe(150_000);
  });

  it("gets full pictures from the start on a wide line", async () => {
    const { push } = await watchOver(new Line({ kilobytesPerSecond: 20_000, roundTripMs: 80 }));
    const pictures = await push(4);
    expect(new Set(pictures.map(({ size }) => size))).toEqual(new Set([150_000]));
  });

  it("can be told afterwards how wide the line was", async () => {
    const { push, flight } = await watchOver(
      new Line({ kilobytesPerSecond: 625, roundTripMs: 150 }),
    );
    await push(6);
    const { pictures, kilobytes, backMs, kilobytesPerSecond } = flight.told();
    expect(pictures).toBeGreaterThan(50);
    expect(kilobytes).toBeGreaterThan(1_000);
    expect(backMs).toBeGreaterThanOrEqual(150);
    expect(kilobytesPerSecond).toBeGreaterThan(400);
    expect(kilobytesPerSecond).toBeLessThan(800);
  });
});
