import type { DataClassification } from "../ports/common.js";
import type { OwnerTimeZoneReader } from "../ports/owner-time-zones.js";
import {
  PROACTIVE_INSIGHT_LIST_MAXIMUM,
  type ProactiveCounts,
  type ProactiveInsight,
  type ProactiveInsightContent,
  type ProactiveQuietPeriod,
  type ProactiveScope,
  type ProactiveSealPort,
  type ProactiveStorePort,
  type ProactiveVerdict,
} from "../ports/proactive-checks.js";
import type { ProactiveMail, ProactiveSource } from "../ports/proactive-sources.js";
import { ruleBookFor } from "../rules/rule-book.js";
import {
  floorHitIds,
  fromAddressOf,
  isReminderWorthy,
  startOfZonedDay,
} from "./proactive-rules.js";

const DECISION_DAYS = 30;
const DAY_MS = 24 * 3_600_000;

export interface ProactiveOverviewInsight {
  readonly id: string;
  readonly result: ProactiveInsight["result"];
  readonly floorRaised: boolean;
  readonly summary: string;
  readonly reason: string;
  readonly basis: ProactiveInsightContent["basis"];
  readonly from: string;
  readonly subject: string;
  readonly link: string;
  readonly dueAt: string | null;
  readonly priority: ProactiveInsight["priority"];
  readonly status: ProactiveInsight["status"];
  readonly pushed: boolean;
  readonly decisionId: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly dataClassification: DataClassification;
}

export interface ProactiveOverviewDecision {
  readonly id: string;
  readonly checkedAt: string;
  readonly verdict: ProactiveVerdict;
  readonly reasonCode: string;
  readonly counts: ProactiveCounts;
}

export interface ProactiveOverview {
  readonly source: ProactiveSource;
  readonly connection: {
    readonly status: "disconnected" | "connected" | "needs_reconnect";
    readonly account: string | null;
    readonly connectedAt: string | null;
    readonly changedAt: string | null;
  };
  readonly accounts: readonly {
    readonly key: string;
    readonly account: string | null;
    readonly status: "connected" | "needs_reconnect";
    readonly isDefault: boolean;
    readonly connectedAt: string;
  }[];
  readonly enabled: boolean;
  readonly quietHours: readonly ProactiveQuietPeriod[];
  readonly importantSenders: readonly string[];
  readonly dailyLimitReached: boolean;
  readonly insights: readonly ProactiveOverviewInsight[];
  readonly insightsCapped: boolean;
  readonly decisions: readonly ProactiveOverviewDecision[];
}

function parse<T>(text: string | undefined): Partial<T> {
  if (!text) return {};
  try {
    return JSON.parse(text) as Partial<T>;
  } catch {
    return {};
  }
}

export async function readProactiveOverview(options: {
  readonly scope: ProactiveScope;
  readonly source: ProactiveSource;
  readonly store: ProactiveStorePort;
  readonly seal: ProactiveSealPort;
  readonly timeZone: OwnerTimeZoneReader;
  readonly dailyCostMicros: number;
  readonly now: string;
}): Promise<ProactiveOverview> {
  const { scope, store, seal, now } = options;
  const settings = await store.readSettings(scope);
  const rules = ruleBookFor(settings);
  const connections = await store.listConnections({ ...scope, source: options.source });
  const connection =
    connections.find(({ status }) => status === "needs_reconnect") ?? connections[0];
  const open = (ref: string) => seal.open({ ...scope, ref });
  const account = connection ? ((await open(connection.accountRef)) ?? null) : null;
  const accounts = await Promise.all(
    connections.map(async (entry) =>
      Object.freeze({
        key: entry.accountKey,
        account: (await open(entry.accountRef)) ?? null,
        status: entry.status,
        isDefault: entry.isDefault,
        connectedAt: entry.connectedAt,
      }),
    ),
  );
  const today = startOfZonedDay(now, options.timeZone.current());
  const decisionsToday = await store.listDecisions({ ...scope, since: today, limit: 500 });
  const dailyLimitReached =
    (await store.costSince({ ...scope, since: today })) >= options.dailyCostMicros ||
    decisionsToday.some(({ verdict }) => verdict === "capped_daily");
  const insights: ProactiveOverviewInsight[] = [];
  const storedInsights = await store.listInsights({ ...scope, statuses: ["open", "replied"] });
  let insightsCapped = false;
  if (storedInsights.length >= PROACTIVE_INSIGHT_LIST_MAXIMUM) {
    const openCount = (await store.listInsights({ ...scope, statuses: ["open"] })).length;
    insightsCapped =
      openCount >= PROACTIVE_INSIGHT_LIST_MAXIMUM ||
      openCount > storedInsights.filter(({ status }) => status === "open").length;
  }
  for (const insight of storedInsights) {
    const content = parse<ProactiveInsightContent>(await open(insight.contentRef));
    const floor =
      insight.floorRaised ||
      (content.floorHit ??
        floorHitIds(
          {
            fromAddress: fromAddressOf(content.from ?? ""),
            subject: content.subject ?? "",
            snippet: content.summary ?? "",
          } as ProactiveMail,
          rules,
        ).length > 0);
    if (!isReminderWorthy(insight.result, insight.priority, floor)) continue;
    insights.push(
      Object.freeze({
        id: insight.id,
        result: insight.result,
        floorRaised: insight.floorRaised,
        summary: content.summary ?? "",
        reason: content.reason ?? "",
        basis: content.basis ?? "model",
        from: content.from ?? "",
        subject: content.subject ?? "",
        link: content.link ?? "",
        dueAt: insight.dueAt,
        priority: insight.priority,
        status: insight.status,
        pushed: insight.pushSourceKey !== null,
        decisionId: insight.decisionId,
        createdAt: insight.createdAt,
        updatedAt: insight.updatedAt,
        dataClassification:
          (await seal.classificationOf?.({ ...scope, ref: insight.contentRef })) ?? "private",
      }),
    );
  }
  const recent = await store.listDecisions({
    ...scope,
    since: new Date(Date.parse(now) - DECISION_DAYS * DAY_MS).toISOString(),
    limit: 200,
  });
  const decisions: ProactiveOverviewDecision[] = recent.map((decision) =>
    Object.freeze({
      id: decision.id,
      checkedAt: decision.checkedAt,
      verdict: decision.verdict,
      reasonCode: decision.reasonCode,
      counts: decision.counts,
    }),
  );
  return Object.freeze({
    source: options.source,
    connection: Object.freeze({
      status: connection?.status ?? "disconnected",
      account,
      connectedAt: connection?.connectedAt ?? null,
      changedAt: connection?.updatedAt ?? null,
    }),
    accounts: Object.freeze(accounts),
    enabled: settings.enabled,
    quietHours: settings.quietHours,
    importantSenders: settings.importantSenders,
    dailyLimitReached,
    insights: Object.freeze(insights),
    insightsCapped,
    decisions: Object.freeze(decisions),
  });
}
