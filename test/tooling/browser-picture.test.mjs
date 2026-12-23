import { describe, expect, it } from "vitest";
import { Flight } from "../../packages/runtime-sandbox/computer-image/browser-picture.mjs";

function sendOver({ roundTripMs, frameMs, everyMs, forMs }) {
  let now = 0;
  const flight = new Flight(() => now);
  const landings = [];
  let lineFreeAt = 0;
  let sent = 0;
  let longest = 0;
  for (; now < forMs; now += 1) {
    while (landings.length > 0 && landings[0].at <= now) {
      longest = now > forMs / 2 ? Math.max(longest, now - landings[0].sentAt) : 0;
      landings.shift();
      flight.landed();
    }
    if (now % everyMs !== 0 || flight.full) continue;
    lineFreeAt = Math.max(lineFreeAt, now) + frameMs;
    landings.push({ at: lineFreeAt + roundTripMs, sentAt: now });
    flight.sent();
    if (now > forMs / 2) sent += 1;
  }
  return { perSecond: (sent * 1000) / (forMs / 2), longest };
}

describe("[ADR-0392] how many pictures are on their way at once", () => {
  it("does not let a far away phone slow the pictures down", () => {
    expect(
      sendOver({ roundTripMs: 150, frameMs: 1, everyMs: 25, forMs: 6_000 }).perSecond,
    ).toBeGreaterThan(38);
  });

  it("does not pile pictures up on a narrow line, so a touch is seen soon", () => {
    const { perSecond, longest } = sendOver({
      roundTripMs: 150,
      frameMs: 100,
      everyMs: 25,
      forMs: 20_000,
    });
    expect(perSecond).toBeGreaterThan(9);
    expect(longest).toBeLessThan(600);
  });
});
