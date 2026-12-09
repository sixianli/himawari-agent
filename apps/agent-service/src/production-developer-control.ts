import type { CacheAlertConfiguration, ClockPort } from "@himawari-agent/application";
import type { DeveloperMetricsPort } from "@himawari-agent/application/developer-metrics";
import {
  ContractValidationError,
  type DeveloperBlock,
  type DeveloperRow,
  type DeveloperScreen,
  type DeveloperScreenName,
  type GatewayV2Query,
  type GatewayV2Snapshot,
} from "@himawari-agent/gateway-contracts";
import { monthStart, type ScreenContext } from "./developer-screens/context.js";
import { DAY_MS } from "./developer-screens/format.js";
import { homeScreen } from "./developer-screens/home.js";
import { type ReleaseHistory, readReleaseHistory } from "./developer-screens/release-history.js";

export const PRODUCTION_DEVELOPER_OPERATIONS = Object.freeze(["developer.screen.read"] as const);

export const DEFAULT_CACHE_ALERT: CacheAlertConfiguration = Object.freeze({
  floorPermille: 850,
  dropPermille: 50,
});
export const DEFAULT_DAILY_SPEND_BUDGET_MICROS = 5_000_000;
export const DEVELOPER_DEFAULT_RANGE_MS = 7 * DAY_MS;
const RANGE_LIMIT_MS = 400 * DAY_MS;

const SCREENS: Partial<
  Record<
    DeveloperScreenName,
    { title: string; build: (context: ScreenContext) => DeveloperBlock[] }
  >
> = {
  home: { title: "开发者", build: homeScreen },
};

export interface ProductionDeveloperControlOptions {
  readonly ownerId: string;
  readonly agentId: string;
  readonly timeZone: string;
  readonly metrics: Pick<DeveloperMetricsPort, "readFacts">;
  readonly releaseHistory: () => Promise<ReleaseHistory>;
  readonly clock: ClockPort;
  readonly cacheAlert?: CacheAlertConfiguration;
  readonly dailySpendBudgetMicros?: number;
}

function reachable(row: DeveloperRow): DeveloperRow {
  return row.open && !SCREENS[row.open.screen] ? { ...row, open: null } : row;
}

function onlyReachable(block: DeveloperBlock): DeveloperBlock {
  return block.kind === "card" ? { ...block, rows: block.rows.map(reachable) } : block;
}

export class ProductionDeveloperControl {
  readonly #options: ProductionDeveloperControlOptions;

  constructor(options: ProductionDeveloperControlOptions) {
    this.#options = options;
  }

  async query(query: GatewayV2Query): Promise<GatewayV2Snapshot> {
    if (query.type !== "developer.screen.read")
      throw new Error("DEVELOPER_OPERATION_NOT_INSTALLED");
    const { screen, target } = query.payload;
    const page = SCREENS[screen];
    if (!page) throw new ContractValidationError("payload.screen", "screen is not built yet");
    const now = Date.parse(this.#options.clock.now());
    const to = Math.min(query.payload.to ?? now, now);
    const from = query.payload.from ?? to - DEVELOPER_DEFAULT_RANGE_MS;
    if (from >= to || to - from > RANGE_LIMIT_MS)
      throw new ContractValidationError(
        "payload.from",
        "range must be forward and at most 400 days",
      );
    const spendSince = Math.min(from, monthStart(now, this.#options.timeZone));
    const [facts, history] = await Promise.all([
      this.#options.metrics.readFacts({
        ownerId: this.#options.ownerId,
        agentId: this.#options.agentId,
        since: new Date(from).toISOString(),
        until: new Date(Math.max(to, now) + 1).toISOString(),
        spendSince: new Date(spendSince).toISOString(),
      }),
      this.#options.releaseHistory(),
    ]);
    const context: ScreenContext = {
      now,
      from,
      to,
      timeZone: this.#options.timeZone,
      facts,
      history,
      cacheAlert: this.#options.cacheAlert ?? DEFAULT_CACHE_ALERT,
      dailyBudgetMicros: this.#options.dailySpendBudgetMicros ?? DEFAULT_DAILY_SPEND_BUDGET_MICROS,
    };
    const payload: DeveloperScreen = {
      screen,
      target,
      title: page.title,
      range: { from, to },
      blocks: page.build(context).map(onlyReachable),
    };
    return {
      ...query,
      kind: "snapshot",
      type: "developer.screen.snapshot",
      actor: { actorType: "system", actorId: "agent-service" },
      payload,
    };
  }
}

export function releaseHistoryReader(directory: string, timeZone: string) {
  return () => readReleaseHistory(directory, timeZone);
}
