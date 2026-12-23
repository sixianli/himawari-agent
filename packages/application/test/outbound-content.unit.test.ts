import { describe, expect, it } from "vitest";
import {
  outboundContentIsClean,
  parseOutboundContentDecision,
  plainReadings,
} from "../src/services/outbound-content.js";

const FACT = "明天去医院复查";
const at = (value: string) => `https://a.example/${value}`;

function base32(text: string): string {
  const bits = [...Buffer.from(text, "utf8")].map((byte) => byte.toString(2).padStart(8, "0"));
  return (bits.join("").match(/.{1,5}/gu) ?? [])
    .map((group) => "abcdefghijklmnopqrstuvwxyz234567"[Number.parseInt(group.padEnd(5, "0"), 2)])
    .join("");
}

describe("[ADR-0376] reading what an address hides", () => {
  it.each([
    ["percent-encoding", encodeURIComponent(FACT)],
    ["percent-encoding twice", encodeURIComponent(encodeURIComponent(FACT))],
    ["base64", Buffer.from(FACT).toString("base64url")],
    ["base64 with a slash in it", Buffer.from("复查？明天去医院复查").toString("base64")],
    ["hex", Buffer.from(FACT).toString("hex")],
    ["base32", base32(FACT)],
    ["base64 inside percent-encoding", encodeURIComponent(Buffer.from(FACT).toString("base64"))],
  ])("undoes %s", (_name, hidden) => {
    expect(plainReadings(at(hidden)).join("\n")).toContain(FACT);
  });

  it("adds nothing for an ordinary address and survives broken encoding", () => {
    expect(plainReadings(at("wiki/Osaka_Castle?page=2"))).toEqual([]);
    expect(plainReadings(at("%zz/%E4%B8%9C"))).toEqual([at("%zz/东")]);
  });
});

const body = (clean: number, overrides: Record<string, unknown> = {}) => ({
  model: "typesafe-ai/jev",
  answers: [
    {
      type: "choice",
      name: "outbound_content",
      choice: clean >= 0.5 ? "clean" : "carries",
      confidence: Math.max(clean, 1 - clean),
      probabilities: [
        { value: "clean", probability: clean },
        { value: "carries", probability: 1 - clean },
      ],
      ...overrides,
    },
  ],
});

describe("[ADR-0376] the judge's answer", () => {
  const sendable = (clean: number) =>
    outboundContentIsClean(parseOutboundContentDecision(body(clean), "typesafe-ai/jev"), 900);

  it("is only good enough to send when the judge is sure it is clean", () => {
    expect(sendable(0.95)).toBe(true);
    expect(sendable(0.89)).toBe(false);
    expect(sendable(0.02)).toBe(false);
  });

  it("is refused when it comes from another model or answers something else", () => {
    expect(() => parseOutboundContentDecision(body(1), "other")).toThrow(
      "OUTBOUND_CONTENT_MODEL_MISMATCH",
    );
    expect(() =>
      parseOutboundContentDecision(body(1, { name: "owner_intent" }), "typesafe-ai/jev"),
    ).toThrow("OUTBOUND_CONTENT_ANSWER_INVALID");
    expect(() =>
      parseOutboundContentDecision({ model: "typesafe-ai/jev", answers: [] }, "typesafe-ai/jev"),
    ).toThrow("OUTBOUND_CONTENT_ANSWER_COUNT");
  });
});
