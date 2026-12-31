import {
  type PhoneFrontHandlers,
  PhoneVoiceUsedUp,
  type VoiceFrontStarted,
} from "@himawari-agent/application";
import { describe, expect, it, vi } from "vitest";
import { DialedPhoneFronts, VoiceFrontLines } from "../src/index.js";

const MACHINE = {
  type: "machine",
  gpu: "L4",
  cpu: 4,
  memoryMiB: 24_576,
  regionMultiplier: 1,
  idleSeconds: 2,
};

function setup(options: {
  readonly waitMs?: number;
  readonly mayStart?: () => Promise<void>;
  readonly dialsBack?: boolean;
  readonly machine?: unknown;
  readonly speaks?: boolean;
}) {
  const lines = new VoiceFrontLines();
  const sent: (string | Uint8Array)[] = [];
  const gone = vi.fn();
  const stops = vi.fn(async () => undefined);
  let started = 0;
  let closed = 0;
  let leave: () => void = () => undefined;
  let drop: () => void = () => undefined;
  const fronts = new DialedPhoneFronts({
    host: {
      start: async ({ ticket }): Promise<VoiceFrontStarted> => {
        started += 1;
        const over = new Promise<void>((resolve) => {
          leave = resolve;
        });
        const line = lines.claim(`Bearer ${ticket}`);
        if (line && options.dialsBack !== false)
          setTimeout(() => {
            drop = () => line.disconnected();
            line.connected({
              send: (frame) => {
                sent.push(frame);
                if (typeof frame !== "string" || options.speaks === false) return;
                const { id } = JSON.parse(frame) as { id: number };
                setTimeout(() => {
                  line.received(JSON.stringify({ type: "speech", id }));
                  line.received(new Uint8Array([id, 0]));
                }, 1);
              },
              close: () => {
                closed += 1;
              },
            });
            line.received(JSON.stringify(options.machine ?? MACHINE));
          }, 1);
        return { over, stop: stops };
      },
    },
    lines,
    url: "wss://himawari.example/front",
    className: "PhoneFront",
    waitMs: options.waitMs ?? 1_000,
    leavesWithinMs: 30,
    mayStart: options.mayStart ?? (async () => undefined),
    onFailure: () => undefined,
  });
  const handlers: PhoneFrontHandlers = {
    shopTalking: () => undefined,
    shopQuiet: () => undefined,
    shopWords: () => undefined,
    gone,
  };
  const open = (signal = new AbortController().signal) =>
    fronts.open({ callId: "c-1", phrases: ["少々お待ちください。"] }, handlers, signal);
  return {
    open,
    sent,
    gone,
    stops,
    counts: () => ({ started, closed }),
    leave: () => leave(),
    drop: () => drop(),
  };
}

describe("DialedPhoneFronts", () => {
  it("[ADR-0402] is ready only once the fixed phrases have been spoken, and lets the machine leave by itself", async () => {
    const { open, sent, stops, counts, leave, gone } = setup({});
    const front = await open();
    expect(sent).toEqual([JSON.stringify({ type: "say", id: 1, words: "少々お待ちください。" })]);
    front.close();
    leave();
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(counts()).toEqual({ started: 1, closed: 1 });
    expect(stops).not.toHaveBeenCalled();
    expect(gone).not.toHaveBeenCalled();
  });

  it("stops a machine that does not leave after the call", async () => {
    const { open, stops } = setup({});
    (await open()).hangUp();
    await vi.waitFor(() => expect(stops).toHaveBeenCalledTimes(1));
  });

  it("[ADR-0402] starts nothing when the free credit does not cover the call", async () => {
    const { open, counts } = setup({
      mayStart: async () => {
        throw new PhoneVoiceUsedUp();
      },
    });
    await expect(open()).rejects.toBeInstanceOf(PhoneVoiceUsedUp);
    expect(counts().started).toBe(0);
  });

  it.each([
    { name: "never dials back", options: { dialsBack: false, waitMs: 20 } },
    { name: "never speaks the fixed phrases", options: { speaks: false, waitMs: 20 } },
    { name: "says something else first", options: { machine: { type: "talking" } } },
  ])("gives up on a machine that $name, and stops it", async ({ options }) => {
    const { open, stops } = setup(options);
    await expect(open()).rejects.toThrow();
    await vi.waitFor(() => expect(stops).toHaveBeenCalledTimes(1));
  });

  it("stops the machine when the call is called off while it starts", async () => {
    const { open, stops } = setup({ dialsBack: false });
    const calledOff = new AbortController();
    const opening = open(calledOff.signal);
    setTimeout(() => calledOff.abort(new Error("CALLED_OFF")), 5);
    await expect(opening).rejects.toThrow("CALLED_OFF");
    await vi.waitFor(() => expect(stops).toHaveBeenCalledTimes(1));
  });

  it("says so when the machine drops out in the middle of a call", async () => {
    const { open, drop, gone } = setup({});
    await open();
    drop();
    expect(gone).toHaveBeenCalledTimes(1);
  });
});
