import { describe, expect, it } from "vitest";
import { ownerLocalInstant, ownerLocalTimestamp } from "../src/index.js";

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
});
