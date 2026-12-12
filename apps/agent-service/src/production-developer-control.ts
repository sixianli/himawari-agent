import {
  type CacheAlertConfiguration,
  type ClockPort,
  isModelVisible,
  type PayloadProtectorPort,
  type PayloadStorePort,
} from "@himawari-agent/application";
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
import { appBuildScreen, appScreen, hangScreen, hangsScreen } from "./developer-screens/app.js";
import {
  type FrameResolver,
  mainThreadFrames,
  NO_SYMBOLS,
} from "./developer-screens/call-stack.js";
import { monthStart, runsIn, type ScreenContext } from "./developer-screens/context.js";
import { causeScreen, failedScreen } from "./developer-screens/failed.js";
import { DAY_MS } from "./developer-screens/format.js";
import { homeScreen } from "./developer-screens/home.js";
import { memoryScreen } from "./developer-screens/memory.js";
import { type ReleaseHistory, readReleaseHistory } from "./developer-screens/release-history.js";
import { runsScreen } from "./developer-screens/runs.js";
import { ttftScreen } from "./developer-screens/ttft.js";

export const PRODUCTION_DEVELOPER_OPERATIONS = Object.freeze(["developer.screen.read"] as const);

export const DEFAULT_CACHE_ALERT: CacheAlertConfiguration = Object.freeze({
  floorPermille: 850,
  dropPermille: 50,
});
export const DEFAULT_DAILY_SPEND_BUDGET_MICROS = 5_000_000;
export const DEVELOPER_DEFAULT_RANGE_MS = 7 * DAY_MS;
const RANGE_LIMIT_MS = 400 * DAY_MS;
const QUESTION_CHARACTERS = 80;

const SCREENS: Partial<
  Record<
    DeveloperScreenName,
    {
      title: string;
      build: (context: ScreenContext) => DeveloperBlock[];
      questions?: boolean;
      stacks?: boolean;
    }
  >
> = {
  home: { title: "开发者", build: homeScreen },
  failed: { title: "失败", build: failedScreen },
  cause: { title: "失败原因", build: causeScreen, questions: true },
  runs: { title: "所有轮次", build: runsScreen, questions: true },
  ttft: { title: "首字时间", build: ttftScreen, questions: true },
  app: { title: "App", build: appScreen },
  appbuild: { title: "这一版 App", build: appBuildScreen, stacks: true },
  hangs: { title: "卡死", build: hangsScreen, stacks: true },
  hang: { title: "这一次卡死", build: hangScreen, stacks: true },
  memory: { title: "记忆整理", build: memoryScreen },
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
  readonly question?: (ref: string) => Promise<string | null>;
  readonly symbols?: (uuids: readonly string[]) => Promise<FrameResolver>;
}

export function firstLine(text: string): string | null {
  const line = text
    .split("\n")
    .map((part) => part.trim())
    .find((part) => part.length > 0);
  if (!line) return null;
  const characters = [...line];
  return characters.length > QUESTION_CHARACTERS
    ? `${characters.slice(0, QUESTION_CHARACTERS).join("")}…`
    : line;
}

function reachable(row: DeveloperRow): DeveloperRow {
  return row.open && !SCREENS[row.open.screen] ? { ...row, open: null } : row;
}

function onlyReachable(block: DeveloperBlock): DeveloperBlock {
  if (block.kind === "card") return { ...block, rows: block.rows.map(reachable) };
  if (block.kind === "scatter")
    return {
      ...block,
      points: block.points.map((point) => ({ ...point, row: reachable(point.row) })),
    };
  return block;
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
    const base: ScreenContext = {
      now,
      from,
      to,
      timeZone: this.#options.timeZone,
      facts,
      history,
      cacheAlert: this.#options.cacheAlert ?? DEFAULT_CACHE_ALERT,
      dailyBudgetMicros: this.#options.dailySpendBudgetMicros ?? DEFAULT_DAILY_SPEND_BUDGET_MICROS,
      target,
      questions: new Map(),
      resolveFrame: NO_SYMBOLS,
    };
    const [questions, resolveFrame] = await Promise.all([
      page.questions ? this.#questions(base) : base.questions,
      page.stacks ? this.#symbols(base) : NO_SYMBOLS,
    ]);
    const context = { ...base, questions, resolveFrame };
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

  async #symbols(context: ScreenContext): Promise<FrameResolver> {
    const read = this.#options.symbols;
    if (!read) return NO_SYMBOLS;
    const uuids = context.facts.appReports
      .filter((report) => report.kind === "hang")
      .flatMap((report) => mainThreadFrames(report.callStack))
      .map((frame) => frame.uuid)
      .filter((uuid): uuid is string => uuid !== null);
    return uuids.length ? read(uuids).catch(() => NO_SYMBOLS) : NO_SYMBOLS;
  }

  async #questions(context: ScreenContext): Promise<ReadonlyMap<string, string>> {
    const read = this.#options.question;
    if (!read) return new Map();
    const runs = runsIn(context).filter((run) => run.questionRef !== null);
    const lines = await Promise.all(
      runs.map(async (run) => {
        const text = await read(run.questionRef as string).catch(() => null);
        return [run.id, text === null ? null : firstLine(text)] as const;
      }),
    );
    return new Map(lines.filter((line): line is readonly [string, string] => line[1] !== null));
  }
}

export { appSymbolsReader } from "./developer-screens/app-symbols.js";

export function releaseHistoryReader(directory: string, timeZone: string) {
  return () => readReleaseHistory(directory, timeZone);
}

export function payloadTextReader(options: {
  readonly ownerId: Parameters<PayloadProtectorPort["unprotect"]>[0]["ownerId"];
  readonly agentId: Parameters<PayloadProtectorPort["unprotect"]>[0]["agentId"];
  readonly payloads: Pick<PayloadStorePort, "get">;
  readonly protector: Pick<PayloadProtectorPort, "unprotect">;
}): (ref: string) => Promise<string | null> {
  return async (ref) => {
    const payload = await options.payloads.get(ref);
    if (
      !payload ||
      !payload.contentType.startsWith("text/") ||
      !isModelVisible(payload.dataClassification)
    )
      return null;
    return new TextDecoder("utf-8", { fatal: true }).decode(
      await options.protector.unprotect({
        ownerId: options.ownerId,
        agentId: options.agentId,
        payload,
      }),
    );
  };
}
