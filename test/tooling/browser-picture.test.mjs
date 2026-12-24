import { EventEmitter } from "node:events";
import { describe, expect, it } from "vitest";
import { Flight, Picture } from "../../packages/runtime-sandbox/computer-image/browser-picture.mjs";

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

  shows(data, times = 1) {
    this.emit("Page.screencastFrame", {
      data,
      sessionId: 1,
      metadata: { deviceWidth: 402 * times, deviceHeight: 552 * times, scrollOffsetY: 0 },
    });
  }
}

const PHONE = { width: 402, height: 552, scale: 3, mobile: true };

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
        return "sharp";
      },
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
