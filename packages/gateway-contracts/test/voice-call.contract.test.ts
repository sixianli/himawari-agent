import { describe, expect, it } from "vitest";
import {
  ContractValidationError,
  parseVoicePhoneFrame,
  parseVoicePictureLabel,
  parseVoicePictureWords,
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
    { type: "view", state: "unchanged" },
    { type: "view", state: "closed" },
    { type: "end" },
  ])("reads $type", (frame) => {
    expect(parseVoicePhoneFrame(JSON.stringify(frame))).toEqual(frame);
  });

  it.each([
    ["an unknown message", { type: "constructor" }],
    ["no type", { at: 0 }],
    ["a time before the call", { type: "mic", at: -1 }],
    ["a view that is neither the same nor closed", { type: "view", state: "open" }],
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

  const CALL = "0b2d9f3e-1c55-4f0e-9c58-0f6f1f0c7f11";
  const picture = `call=${CALL}&at=5000&width=1080&height=1920&scale=0.5`;

  it("[ADR-0401-D14] reads when and how a picture was taken and which parts were blacked out", () => {
    expect(parseVoicePictureLabel(`${picture}&up=left&covered=10,20,300,40;0,0,1080,60`)).toEqual({
      callId: CALL,
      takenAtMs: 5000,
      width: 1080,
      height: 1920,
      scale: 0.5,
      orientation: "left",
      covered: [
        { x: 10, y: 20, width: 300, height: 40 },
        { x: 0, y: 0, width: 1080, height: 60 },
      ],
    });
    expect(parseVoicePictureLabel(picture)).toMatchObject({ orientation: "up", covered: [] });
  });

  it("[ADR-0401-D14] reads the picture details exactly as the iPhone writes them", () => {
    expect(
      parseVoicePictureLabel(
        "call=0b8f6f0e-3c0e-4d1a-9a55-5d2f6f0c1a2b&at=1800000000250&width=600&height=800&scale=0.012500&up=up&covered=30%2C50%2C320%2C50%3B0%2C0%2C5%2C6",
      ),
    ).toMatchObject({
      takenAtMs: 1_800_000_000_250,
      scale: 0.0125,
      covered: [
        { x: 30, y: 50, width: 320, height: 50 },
        { x: 0, y: 0, width: 5, height: 6 },
      ],
    });
  });

  it.each([
    ["no call number", "at=1&width=10&height=10&scale=1"],
    ["a call number that is not one", "call=1&at=1&width=10&height=10&scale=1"],
    ["a size that is not a number", picture.replace("1080", "wide")],
    ["a picture blown up", picture.replace("0.5", "2")],
    ["an unknown way up", `${picture}&up=sideways`],
    ["a blacked-out area outside the picture", `${picture}&covered=1000,0,200,10`],
    ["a blacked-out area without a size", `${picture}&covered=1,2`],
    ["a detail given twice", `${picture}&at=6`],
    ["a detail nobody asked for", `${picture}&name=me`],
  ])("refuses %s", (_name, query) => {
    expect(() => parseVoicePictureLabel(query)).toThrow(ContractValidationError);
  });

  it("[ADR-0401-D9] reads the words the phone found on a picture, and refuses too many of them", () => {
    const line = { text: "密码", x: 1, y: 2, width: 30, height: 10 };
    const words = { width: 1080, height: 1920, lines: [line] };
    expect(parseVoicePictureWords(words)).toEqual(words);
    expect(parseVoicePictureWords({ ...words, lines: [] }).lines).toEqual([]);
    for (const lines of [
      undefined,
      [{ ...line, text: "" }],
      [{ ...line, x: -1 }],
      [{ ...line, width: 1.5 }],
      [{ ...line, sure: 1 }],
      Array.from({ length: 401 }, () => line),
    ])
      expect(() => parseVoicePictureWords({ ...words, lines })).toThrow(ContractValidationError);
  });

  it("describes the month's voice use, with the time left unknown before the first call", () => {
    expect(voiceUsageSchema.parse(usage)).toEqual(usage);
    expect(() => voiceUsageSchema.parse({ ...usage, creditMicros: 0 })).toThrow();
    expect(() => voiceUsageSchema.parse({ ...usage, leftSeconds: -1 })).toThrow();
  });
});
