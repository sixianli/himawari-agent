import { EventEmitter } from "node:events";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import {
  LiveView,
  traceTouch,
} from "../../packages/runtime-sandbox/computer-image/himawari-browser.mjs";

function noted() {
  const notes = [];
  return { notes, tell: (event, { ms, ...rest }) => notes.push({ event, ...rest }) };
}

const quick = async () => undefined;

describe("[I-261218-m2at] the browser's own log tells whether the owner's finger reached the page", () => {
  it("notes the start and the end of a drag, not every point between, and never where it was", async () => {
    const { notes, tell } = noted();
    for (const phase of ["down", "move", "move", "up"])
      await traceTouch({ type: "press", phase, x: 0.123, y: 0.456 }, quick, {
        stuckAfterMs: 1_000,
        tell,
      });
    expect(notes).toEqual([
      { event: "live.touch", action: "press.down", step: "done" },
      { event: "live.touch", action: "press.up", step: "done" },
    ]);
  });

  it("says a touch is stuck while it still waits", async () => {
    const { notes, tell } = noted();
    let release;
    const waiting = new Promise((resolve) => {
      release = resolve;
    });
    const touching = traceTouch({ type: "tap" }, () => waiting, { stuckAfterMs: 1, tell });
    await expect.poll(() => notes).toEqual([{ event: "live.touch", action: "tap", step: "stuck" }]);
    release();
    await touching;
    expect(notes.at(-1)).toEqual({ event: "live.touch", action: "tap", step: "done" });
  });

  it("names the browser command that failed, not the words around it", async () => {
    const { notes, tell } = noted();
    const failing = async () => {
      throw new Error("Protocol error (Input.dispatchTouchEvent): secret words");
    };
    await expect(
      traceTouch({ type: "press", phase: "move" }, failing, { stuckAfterMs: 1_000, tell }),
    ).rejects.toThrow();
    expect(notes).toEqual([
      {
        event: "live.touch",
        action: "press.move",
        step: "failed",
        code: "Input.dispatchTouchEvent",
      },
    ]);
  });
});

describe("[I-261228-mjnl] a phone that asks for another picture size", () => {
  it("is not kept from handing the browser back while Chromium holds the first picture back", async () => {
    let casts = 0;
    const cdp = Object.assign(new EventEmitter(), {
      send: (method) => {
        if (method === "Page.startScreencast") casts += 1;
        return casts > 1 ? new Promise(() => undefined) : Promise.resolve({});
      },
      detach: quick,
    });
    const page = Object.assign(new EventEmitter(), {
      url: () => "http://shop.invalid/",
      mainFrame: () => null,
      context: () => ({ newCDPSession: async () => cdp }),
    });
    const said = [];
    const phone = Object.assign(new EventEmitter(), {
      destroyed: false,
      write: (line) => said.push(JSON.parse(line)),
      end: () => undefined,
    });
    const size = { maxWidth: 1206, maxHeight: 2160, quality: 70 };
    const live = new LiveView(
      {
        watch: () => page,
        unwatch: () => undefined,
        giveBack: () => undefined,
        popUp: null,
        shapeOf: () => ({ width: 402, height: 720, scale: 3, mobile: true }),
        sight: { report: () => ({}), address: null, picture: false, document: null },
      },
      phone,
      size,
    );
    onTestFinished(() => live.end("closed"));
    await live.start();
    live.feed(`${JSON.stringify({ type: "frame", ...size, maxHeight: 1500 })}\n`);
    live.feed(`${JSON.stringify({ type: "control", mode: "view" })}\n`);
    await expect.poll(() => said.at(-1)).toEqual({ type: "control", mode: "view" });
    expect(casts).toBe(2);
  });
});

describe("[I-261228-mjnl] how good the line to the phone was", () => {
  it("is noted once, when the owner stops watching", () => {
    const lines = [];
    const write = vi.spyOn(process.stderr, "write").mockImplementation((line) => {
      lines.push(JSON.parse(line));
      return true;
    });
    onTestFinished(() => write.mockRestore());
    const phone = Object.assign(new EventEmitter(), { destroyed: true });
    new LiveView({ unwatch: () => undefined }, phone, {});
    phone.emit("close");
    phone.emit("close");
    expect(lines.filter(({ event }) => event === "live.line")).toEqual([
      expect.objectContaining({ pictures: 0, kilobytes: 0 }),
    ]);
  });
});
