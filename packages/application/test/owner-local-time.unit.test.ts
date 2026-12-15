import { describe, expect, it } from "vitest";
import { localizeUtcInstants, ownerLocalInstant, ownerLocalTimestamp } from "../src/index.js";

describe("owner local times given to and read from the model", () => {
  it("[I-261215-gshp] writes an instant as the owner's wall time with the zone offset", () => {
    expect(ownerLocalTimestamp("2026-12-14T19:05:04.000Z", "Asia/Tokyo")).toBe(
      "2026-12-15T04:05:04+09:00",
    );
    expect(ownerLocalTimestamp("2026-07-01T12:00:00.000Z", "America/Los_Angeles")).toBe(
      "2026-07-01T05:00:00-07:00",
    );
    expect(ownerLocalTimestamp("2026-12-01T12:00:00.000Z", "America/Los_Angeles")).toBe(
      "2026-12-01T04:00:00-08:00",
    );
    expect(ownerLocalTimestamp("2026-12-01T12:00:00.000Z", "Asia/Kolkata")).toBe(
      "2026-12-01T17:30:00+05:30",
    );
    expect(ownerLocalTimestamp("2026-12-01T12:00:00.000Z", "UTC")).toBe(
      "2026-12-01T12:00:00+00:00",
    );
  });

  it("[I-261215-gshp] reads a local date or minute back to the exact instant in that zone", () => {
    expect(ownerLocalInstant("2026-12-15", "Asia/Tokyo")).toBe(
      Date.parse("2026-12-14T15:00:00.000Z"),
    );
    expect(ownerLocalInstant("2026-12-15T09:00", "Asia/Tokyo")).toBe(
      Date.parse("2026-12-15T00:00:00.000Z"),
    );
  });

  it("[I-261215-gshp][reverse] refuses a value that is not a real local date or minute", () => {
    for (const value of [
      "2026-02-30",
      "2026-12-15T24:00",
      "2026-12-15T09:60",
      "昨天",
      "2026/12/15",
    ])
      expect(ownerLocalInstant(value, "Asia/Tokyo")).toBeNull();
  });

  it("[I-261215-gshp] rewrites every UTC instant inside text given to the model, and nothing else", () => {
    const sent = JSON.stringify({
      mails: [
        { receivedAt: "2026-12-14T19:05:04.000Z", subject: "Hello Developer" },
        { receivedAt: "2026-12-14T16:45:49Z", subject: "TestFlight 493" },
      ],
      note: "sent 2026-12-15T00:07Z, built 2026-12-15T09:07:53+09:00, day 2026-12-15",
    });
    expect(localizeUtcInstants(sent, "Asia/Tokyo")).toBe(
      JSON.stringify({
        mails: [
          { receivedAt: "2026-12-15T04:05:04+09:00", subject: "Hello Developer" },
          { receivedAt: "2026-12-15T01:45:49+09:00", subject: "TestFlight 493" },
        ],
        note: "sent 2026-12-15T09:07:00+09:00, built 2026-12-15T09:07:53+09:00, day 2026-12-15",
      }),
    );
  });

  it("[I-261215-gshp][reverse] leaves text without a UTC instant byte for byte the same", () => {
    for (const text of [
      "no times here",
      "2026-12-15T09:07:53+09:00",
      "2026-12-15",
      "ID-2026-13-45T99:99Zebra",
    ])
      expect(localizeUtcInstants(text, "Asia/Tokyo")).toBe(text);
  });
});
