import { createAgentId, createOwnerId } from "@himawari-agent/domain";
import { describe, expect, it } from "vitest";
import type {
  ProactiveDecision,
  ProactiveSealPort,
  ProactiveStorePort,
} from "../src/ports/proactive-checks.ts";
import { fixedTimeZone } from "../src/services/owner-time-zone-book.ts";
import { readProactiveOverview } from "../src/services/proactive-overview.ts";

const scope = { ownerId: createOwnerId("owner-1"), agentId: createAgentId("agent-1") };
const NOW = "2026-12-22T03:00:00.000Z";
const THREE_DAYS_AGO = "2026-12-19T03:00:00.000Z";

const spoken = (id: string, ownerRating: ProactiveDecision["ownerRating"]): ProactiveDecision => ({
  id,
  scenario: "gmail",
  checkedAt: THREE_DAYS_AGO,
  counts: {
    fetched: 1,
    skipped: 0,
    judged: 1,
    act: 1,
    know: 0,
    check: 0,
    ignore: 0,
    floorRaised: 0,
    pushed: 1,
  },
  verdict: "pushed",
  reasonCode: "new_reminders",
  pushSourceKey: `proactive:${id}`,
  costMicros: 0,
  durationMs: 1,
  ownerRating,
  ratedAt: ownerRating === null ? null : NOW,
});

const overviewOf = (decisions: readonly ProactiveDecision[]) =>
  readProactiveOverview({
    scope,
    source: "gmail",
    store: {
      readSettings: async () => ({
        enabled: true,
        quietHours: [],
        quietHoursRevision: 0,
        importantSenders: [],
        importantSendersRevision: 0,
        updatedAt: null,
      }),
      listConnections: async () => [],
      listDecisions: async ({ since }: { since: string }) =>
        decisions.filter(({ checkedAt }) => checkedAt >= since),
      costSince: async () => 0,
      listInsights: async () => [],
      listProcessed: async () => [],
      reviewedCount: async () => 0,
    } as unknown as ProactiveStorePort,
    seal: { open: async () => undefined } as unknown as ProactiveSealPort,
    timeZone: fixedTimeZone("Asia/Tokyo"),
    dailyCostMicros: 1_000,
    now: NOW,
  });

describe("[ADR 0302] proactive overview counts only the owner's ratings", () => {
  it("counts a useful rating as a hit and an unneeded rating as a misfire", async () => {
    const { metrics } = await overviewOf([
      spoken("decision-1", "useful"),
      spoken("decision-2", "useful"),
      spoken("decision-3", "unneeded"),
    ]);
    expect(metrics).toEqual({ spoke: 3, hits: 2, misfires: 1, missed: 0, reviewed: 0 });
  });

  it("[negative] leaves a delivered reminder the owner never rated out of both counts", async () => {
    const overview = await overviewOf([spoken("decision-1", null)]);
    expect(overview.metrics).toEqual({ spoke: 1, hits: 0, misfires: 0, missed: 0, reviewed: 0 });
    expect(overview.decisions).toEqual([
      expect.not.objectContaining({ opened: expect.anything() }),
    ]);
  });
});
