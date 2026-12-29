import { describe, expect, it } from "vitest";
import { whyPutAway } from "../../packages/runtime-sandbox/computer-image/himawari-browser.mjs";

const MINUTE_MS = 60_000;
const justUsed = { unusedMs: 300, awaitsOwner: false, usedLast: true, lowOnMemory: false };

describe("[I-261229-fev8] which page the browser puts away", () => {
  it("never takes the page used last to save memory, because the work would only open it again", () => {
    expect(whyPutAway({ ...justUsed, lowOnMemory: true })).toBeNull();
    expect(whyPutAway({ ...justUsed, lowOnMemory: true, usedLast: false })).toBe("memory");
  });

  it("puts any page away after 15 minutes unless it waits for the owner", () => {
    expect(whyPutAway({ ...justUsed, unusedMs: 14 * MINUTE_MS })).toBeNull();
    expect(whyPutAway({ ...justUsed, unusedMs: 16 * MINUTE_MS })).toBe("idle");
    expect(whyPutAway({ ...justUsed, unusedMs: 16 * MINUTE_MS, awaitsOwner: true })).toBeNull();
  });
});
