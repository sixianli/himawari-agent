import { describe, expect, it } from "vitest";
import {
  ContractValidationError,
  parseVoicePhoneFrame,
  VOICE_CALL_ID_PATTERN,
  voiceUsageSchema,
} from "../src/index.ts";

const usage = {
  spokenSeconds: 120,
  leftSeconds: null,
  usedMicros: 10,
  creditMicros: 30_000_000,
  usedUp: false,
  resetsAt: "2027-01-01T00:00:00.000Z",
};

describe("what the phone and the server say to each other during a voice call", () => {
  it.each([
    { type: "mic", at: 0 },
    { type: "heard", from: 100, to: 900, text: "明天九点叫我。", final: false },
    { type: "heard", from: 0, to: 0, text: "", final: true },
    { type: "settled", through: 2000 },
    { type: "stopped", reply: 1, playedMs: 340 },
    { type: "condition", microphone: "processed-48000-1-silent", words: "downloading" },
    { type: "end" },
  ])("reads $type", (frame) => {
    expect(parseVoicePhoneFrame(JSON.stringify(frame))).toEqual(frame);
  });

  it.each([
    ["an unknown message", { type: "constructor" }],
    ["no type", { at: 0 }],
    ["a time before the call", { type: "mic", at: -1 }],
    ["an extra field", { type: "end", reason: "owner" }],
    [
      "words with a control character",
      { type: "heard", from: 0, to: 1, text: "a\u0007b", final: true },
    ],
    [
      "a transcript over the limit",
      { type: "heard", from: 0, to: 1, text: "字".repeat(4001), final: true },
    ],
    [
      "words of the owner inside the phone's own report",
      { type: "condition", microphone: "明天 九点", words: "ready" },
    ],
    ["a reply that was never numbered", { type: "stopped", reply: 0, playedMs: 1 }],
  ])("refuses %s", (_name, frame) => {
    expect(() => parseVoicePhoneFrame(JSON.stringify(frame))).toThrow(ContractValidationError);
  });

  it("refuses what is not JSON and a call number that could leave its place in the address", () => {
    expect(() => parseVoicePhoneFrame("null")).toThrow(ContractValidationError);
    expect(() => parseVoicePhoneFrame("{")).toThrow(ContractValidationError);
    expect(VOICE_CALL_ID_PATTERN.test("0b2d9f3e-1c55-4f0e-9c58-0f6f1f0c7f11")).toBe(true);
    for (const wrong of ["1", "../../../../../../etc", "a".repeat(65), "0b2d9f3e-1c55-4f0e 9c58"])
      expect(VOICE_CALL_ID_PATTERN.test(wrong)).toBe(false);
  });

  it("describes the month's voice use, with the time left unknown before the first call", () => {
    expect(voiceUsageSchema.parse(usage)).toEqual(usage);
    expect(() => voiceUsageSchema.parse({ ...usage, creditMicros: 0 })).toThrow();
    expect(() => voiceUsageSchema.parse({ ...usage, leftSeconds: -1 })).toThrow();
  });
});
