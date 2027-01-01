import { describe, expect, it } from "vitest";
import type { CallPicture } from "../src/index.js";
import { CallView } from "../src/index.js";

const KEEP_MS = 5_000;

function pictureAt(takenAtMs: number): CallPicture {
  return {
    mimeType: "image/jpeg",
    bytes: new Uint8Array([0xff, 0xd8, 0xff, takenAtMs % 256]),
    takenAtMs,
    width: 1080,
    height: 1920,
    scale: 0.5,
    orientation: "up",
    shows: "camera",
    covered: [],
  };
}

function viewAt(clock: { at: number }) {
  return new CallView({ keepMs: KEEP_MS, keepPictures: 4, now: () => clock.at });
}

const taken = (pictures: readonly CallPicture[]) => pictures.map(({ takenAtMs }) => takenAtMs);

describe("the pictures of a call live only in memory", () => {
  it("[ADR-0401-D11] keeps the last few seconds and never more than it was told to", () => {
    const clock = { at: 0 };
    const view = viewAt(clock);
    for (const at of [0, 1_000, 2_000, 3_000, 4_000, 6_500]) {
      clock.at = at;
      view.show(pictureAt(at));
    }

    expect(taken(view.latest(4))).toEqual([2_000, 3_000, 4_000, 6_500]);
    clock.at = 8_500;
    expect(taken(view.latest(4))).toEqual([4_000, 6_500]);
  });

  it("[ADR-0401-D8] what the phone read goes with that picture only, and is gone once the camera is closed", () => {
    const view = viewAt({ at: 0 });
    view.read(1_000, "食塩相当量 0.60g");
    view.show(pictureAt(1_000));
    view.show(pictureAt(2_000));
    expect(view.latest(4).map(({ words }) => words)).toEqual(["食塩相当量 0.60g", undefined]);

    view.read(3_000, "旧的字");
    view.show(pictureAt(4_000));
    expect(view.latest(1)[0]?.words).toBeUndefined();

    view.read(5_000, "关掉前的字");
    view.close();
    view.show(pictureAt(5_000));
    expect(view.latest(1)[0]?.words).toBeUndefined();
  });

  it("[ADR-0401-D4] still sees a scene that does not move, because the phone says nothing changed", () => {
    const clock = { at: 0 };
    const view = viewAt(clock);
    view.show(pictureAt(1));
    for (clock.at = 4_000; clock.at <= 40_000; clock.at += 4_000) view.unchanged();

    expect(taken(view.latest(4))).toEqual([1]);
  });

  it("[ADR-0401-D3] sees nothing once the owner turns the picture off or the phone goes quiet", () => {
    const clock = { at: 0 };
    const view = viewAt(clock);
    view.show(pictureAt(1));
    clock.at = KEEP_MS + 1;
    view.unchanged();
    expect(view.latest(4)).toEqual([]);

    view.show(pictureAt(2));
    view.close();
    view.unchanged();
    expect(view.latest(4)).toEqual([]);
  });

  it("[ADR-0401-D3] told to stop, it takes no picture still on its way, and sees again once the phone has closed and reopened", () => {
    const clock = { at: 0 };
    const view = viewAt(clock);
    expect(view.turnOff()).toBe(false);
    view.close();
    view.show(pictureAt(1));
    expect(view.turnOff()).toBe(true);
    view.show(pictureAt(2));
    expect(view.latest(4)).toEqual([]);

    view.close();
    view.show(pictureAt(3));
    expect(taken(view.latest(4))).toEqual([3]);
    view.turnOff();
    clock.at = 3_000;
    view.show(pictureAt(4));
    expect(taken(view.latest(4))).toEqual([4]);
  });

  it("[ADR-0401-D14] drops pictures that arrive late", () => {
    const clock = { at: 0 };
    const view = viewAt(clock);
    view.show(pictureAt(100));
    view.show(pictureAt(300));
    view.show(pictureAt(200));

    expect(taken(view.latest(4))).toEqual([100, 300]);
  });

  it("[ADR-0401-D5] remembers which picture went with which words, and the last words decide", () => {
    const clock = { at: 0 };
    const view = viewAt(clock);
    view.show(pictureAt(1));
    view.goesWith("first", pictureAt(1));
    view.goesWith("second", pictureAt(2));
    view.show(pictureAt(3));

    expect(view.wentWith(["first"])?.takenAtMs).toBe(1);
    expect(view.wentWith(["first", "second"])?.takenAtMs).toBe(2);
    expect(view.wentWith(["first", "typed"])?.takenAtMs).toBe(1);
  });

  it("[ADR-0401-D5] words that came without a picture of their own get what is in front of the camera now, REVERSE: nothing once it is off", () => {
    const view = viewAt({ at: 0 });
    expect(view.wentWith(["typed"])).toBeUndefined();
    view.show(pictureAt(1));
    expect(view.wentWith(["typed"])?.takenAtMs).toBe(1);
    view.close();
    expect(view.wentWith(["typed"])).toBeUndefined();
  });

  it("knows an open camera whose picture is not here yet from one that is off", async () => {
    const clock = { at: 0 };
    const view = viewAt(clock);
    expect(view.state()).toBe("off");
    await view.arrived(60_000);

    view.opened();
    expect(view.state()).toBe("on_its_way");
    const first = view.arrived(60_000);
    view.show(pictureAt(1));
    await first;
    expect(view.state()).toBe("shown");

    clock.at = KEEP_MS + 1;
    expect(view.state()).toBe("on_its_way");
    await view.arrived(1);

    const closing = view.arrived(60_000);
    view.close();
    await closing;
    expect(view.state()).toBe("off");

    view.read(2, "字");
    expect(view.state()).toBe("on_its_way");
    view.turnOff();
    view.read(3, "字");
    expect(view.state()).toBe("off");
  });

  it("[ADR-0401-D11] holds the one picture it last looked at, so keeping it saves that one, REVERSE: not after the view is off", () => {
    const clock = { at: 0 };
    const view = viewAt(clock);
    expect(view.lastLooked()).toBeUndefined();
    view.show(pictureAt(1));
    expect(view.lastLooked()?.takenAtMs).toBe(1);
    view.goesWith("keep this", pictureAt(1));
    view.wentWith(["keep this"]);
    for (let second = 1; second <= 20; second += 1) {
      clock.at = second * 1_000;
      view.show(pictureAt(1 + second));
    }
    expect(view.lastLooked()?.takenAtMs).toBe(1);
    expect(view.look()?.takenAtMs).toBe(21);
    expect(view.lastLooked()?.takenAtMs).toBe(21);
    view.close();
    expect(view.lastLooked()).toBeUndefined();
    view.show(pictureAt(30));
    view.look();
    view.turnOff();
    expect(view.lastLooked()).toBeUndefined();
  });

  it("[ADR-0401-D11] words that waited too long get what is in front of the camera now, and nothing once it is off", () => {
    const clock = { at: 0 };
    const view = viewAt(clock);
    view.show(pictureAt(1));
    view.goesWith("waited", pictureAt(1));
    clock.at = 4_000;
    view.show(pictureAt(4_000));
    clock.at = KEEP_MS + 1;
    expect(view.wentWith(["waited"])?.takenAtMs).toBe(4_000);

    view.goesWith("spoken", pictureAt(4_000));
    view.turnOff();
    expect(view.wentWith(["waited", "spoken"])).toBeUndefined();

    view.close();
    view.show(pictureAt(5_000));
    view.goesWith("again", pictureAt(5_000));
    view.close();
    expect(view.wentWith(["again"])).toBeUndefined();
  });
});
