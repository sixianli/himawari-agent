import type { VoiceMachine } from "@himawari-agent/application";
import { describe, expect, it } from "vitest";
import { readVoiceMachine } from "../src/dialed-voice-front.js";
import { modalCredential, modalHourlyMicros } from "../src/modal-voice-host.js";
import { VoiceFrontLines } from "../src/voice-front-lines.js";

const machine: VoiceMachine = {
  gpu: "L40S",
  cpu: 4,
  memoryMiB: 32_768,
  regionMultiplier: 1.15,
  idleSeconds: 120,
};

describe("the graphics card that Modal rents out", () => {
  it("[ADR-0365] works out an hour's price from Modal's own price list, the machine and the region", () => {
    const rates = {
      gpu_hour_cost_l40s: "1.95",
      gpu_hour_cost_a10g: "1.10",
      cpu_hour_cost: "0.0473",
      mem_gib_hour_cost: "0.008",
    };
    expect(modalHourlyMicros(rates, machine)).toBe(
      Math.ceil((1.95 + 4 * 0.0473 + 32 * 0.008) * 1.15 * 1_000_000),
    );
    expect(() => modalHourlyMicros(rates, { ...machine, gpu: "H100" })).toThrow("GPU");
    expect(() => modalHourlyMicros({ ...rates, cpu_hour_cost: "" }, machine)).toThrow("CPU");
  });

  it("takes only a Modal token pair as the credential and never repeats a wrong one", () => {
    expect(modalCredential("ak-one:as-two\n")).toEqual({
      tokenId: "ak-one",
      tokenSecret: "as-two",
    });
    for (const wrong of ["", "ak-one", "as-two:ak-one", "ak-one:as-two:three"]) {
      expect(() => modalCredential(wrong)).toThrow(/^MODAL_CREDENTIAL_INVALID$/u);
    }
  });

  it("reads which machine answered from the first message only when every part is there", () => {
    const frame = (change: Record<string, unknown> = {}) =>
      JSON.stringify({ type: "machine", ...machine, ...change });
    expect(readVoiceMachine(frame())).toEqual(machine);
    expect(readVoiceMachine(frame({ idleSeconds: undefined }))).toBeNull();
    expect(readVoiceMachine(frame({ regionMultiplier: -1 }))).toBeNull();
    expect(readVoiceMachine(frame({ type: "session.ready" }))).toBeNull();
    expect(readVoiceMachine("not json")).toBeNull();
    expect(readVoiceMachine(new Uint8Array([1, 2]))).toBeNull();
  });
});

describe("the one-time ticket a voice front dials back with", () => {
  it("lets a front in once, and not after it was withdrawn", () => {
    const lines = new VoiceFrontLines();
    const line = (name: string, heard: string[]) => ({
      connected: () => undefined,
      received: () => heard.push(name),
      disconnected: () => undefined,
    });
    const heard: string[] = [];
    const first = lines.expect(line("first", heard));
    const second = lines.expect(line("second", heard));
    second.forget();
    expect(lines.claim(`Bearer ${second.ticket}`)).toBeNull();
    expect(lines.claim(first.ticket)).toBeNull();
    expect(lines.claim(undefined)).toBeNull();
    lines.claim(`Bearer ${first.ticket}`)?.received("");
    expect(heard).toEqual(["first"]);
    expect(lines.claim(`Bearer ${first.ticket}`)).toBeNull();
  });
});
