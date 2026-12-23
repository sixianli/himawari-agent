import { describe, expect, it } from "vitest";
import { type BrowserTrouble, onceEach } from "../src/browser-trouble.js";

function told(...states: Parameters<ReturnType<typeof onceEach>>[0][]) {
  const troubles: BrowserTrouble[] = [];
  const notice = onceEach(8_000, (trouble) => troubles.push(trouble));
  for (const state of states) notice(state);
  return troubles.map(({ kind, why, ms }) => [kind, why ?? ms]);
}

describe("[ADR-0392] what goes wrong while the owner uses the browser", () => {
  it("tells a long blank, a page that never opened and a browser that stopped, each once", () => {
    const slow = { phase: "shown", openedMs: 8_001 };
    const unanswered = { phase: "unanswered", ms: 30_000 };
    const stopped = { phase: "failed", why: "stopped" };
    expect(
      told(
        { phase: "opening", ms: 9_000 },
        slow,
        { ...slow, driver: "owner" },
        { phase: "opening" },
        unanswered,
        unanswered,
        stopped,
        { phase: "opening" },
        { phase: "failed", why: "hung_up" },
        { phase: "shown", openedMs: 700, restarted: true },
      ),
    ).toEqual([
      ["slow", 8_001],
      ["unanswered", 30_000],
      ["stopped", "stopped"],
      ["failed", "hung_up"],
      ["stopped", undefined],
    ]);
  });

  it("keeps quiet about a page in time, a site that says no and an address that is wrong", () => {
    expect(
      told(
        { phase: "shown", openedMs: 8_000 },
        { phase: "refused", openedMs: 400 },
        { phase: "needs_you" },
        { phase: "failed", why: "no_such_site" },
        { phase: "failed", why: "not_allowed" },
        { phase: "idle" },
      ),
    ).toEqual([]);
  });
});
