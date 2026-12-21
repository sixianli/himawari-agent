import type { OwnerTimeZoneReader } from "@himawari-agent/application";
import {
  type CacheAlertConfiguration,
  type ClockPort,
  isModelVisible,
  type PayloadProtectorPort,
  type PayloadStorePort,
} from "@himawari-agent/application";
import type {
  DeveloperFacts,
  DeveloperMachine,
  DeveloperMetricsPort,
  DeveloperRunDetail,
} from "@himawari-agent/application/developer-metrics";
import {
  ContractValidationError,
  type DeveloperBlock,
  type DeveloperScreen,
  type DeveloperScreenName,
  type GatewayV2Query,
  type GatewayV2Snapshot,
} from "@himawari-agent/gateway-contracts";
import {
  compactionTriggerTokens,
  toolResultClearingTriggerTokens,
} from "@himawari-agent/runtime-pi";
import { appBuildScreen, appScreen, hangScreen, hangsScreen } from "./developer-screens/app.js";
import {
  cacheScreen,
  contextScreen,
  firstDifference,
  latestRunId,
  type MissCallInput,
  missCallIds,
  missCallScreen,
  missScreen,
  missTitle,
} from "./developer-screens/cache.js";
import {
  type FrameResolver,
  mainThreadFrames,
  NO_SYMBOLS,
} from "./developer-screens/call-stack.js";
import {
  monthStart,
  runsIn,
  type ScreenContext,
  type ToolErrorText,
} from "./developer-screens/context.js";
import { type EvalRound, readEvalRounds } from "./developer-screens/eval-rounds.js";
import { evalsScreen, standings, suiteScreen } from "./developer-screens/evals.js";
import { causeScreen, failedScreen } from "./developer-screens/failed.js";
import { featureScreen, featureTitle } from "./developer-screens/features.js";
import { DAY_MS } from "./developer-screens/format.js";
import { homeScreen } from "./developer-screens/home.js";
import { memoryScreen } from "./developer-screens/memory.js";
import { FORECAST_DAYS, moneyScreen } from "./developer-screens/money.js";
import { type ReleaseHistory, readReleaseHistory } from "./developer-screens/release-history.js";
import {
  type ContextLimits,
  digestsFor,
  type RunScreenInput,
  runScreen,
  stepScreen,
  stepTitle,
  targetParts,
  textScreen,
  textTitle,
} from "./developer-screens/run.js";
import { runView } from "./developer-screens/run-spans.js";
import { runsScreen } from "./developer-screens/runs.js";
import {
  machineBucketMinutes,
  modelScreen,
  serverScreen,
  versionScreen,
  versionStart,
} from "./developer-screens/server.js";
import {
  qualityScreen,
  toolErrorCalls,
  toolErrorKey,
  toolErrorScreen,
  toolErrorTitle,
  toolsScreen,
} from "./developer-screens/tools.js";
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

const SCREENS: Readonly<
  Record<
    DeveloperScreenName,
    {
      title: string;
      build: (context: ScreenContext) => DeveloperBlock[];
      questions?: boolean;
      stacks?: boolean;
      run?: boolean;
      latest?: boolean;
      missCall?: boolean;
      toolErrors?: boolean;
      machine?: boolean;
      release?: boolean;
      named?: (context: ScreenContext) => string | null;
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
  cache: { title: "缓存", build: cacheScreen },
  miss: { title: "可以避免的重算", build: missScreen, named: missTitle },
  misscall: {
    title: "这一次为什么没命中",
    build: (context) => missCallScreen(context, context.missCall),
    missCall: true,
  },
  context: { title: "发给模型的内容", build: contextScreen, latest: true, questions: true },
  tools: { title: "工具", build: toolsScreen },
  toolerror: {
    title: "工具没成功的原因",
    build: toolErrorScreen,
    toolErrors: true,
    named: toolErrorTitle,
  },
  money: { title: "花费", build: moneyScreen, questions: true },
  quality: { title: "你叫停或拒绝", build: qualityScreen, questions: true },
  run: { title: "这一轮", build: runScreen, run: true },
  step: { title: "这一步", build: stepScreen, run: true, named: stepTitle },
  text: { title: "原文", build: textScreen, run: true, named: textTitle },
  server: { title: "服务器", build: serverScreen, machine: true },
  model: { title: "模型服务", build: modelScreen },
  evals: { title: "评测", build: evalsScreen },
  suite: {
    title: "这套评测",
    build: suiteScreen,
    named: (context) =>
      standings(context).find((standing) => standing.suite === context.target)?.name ?? null,
  },
  feature: { title: "功能", build: featureScreen, named: featureTitle },
  version: { title: "这一版", build: versionScreen, questions: true, release: true },
};

export interface ProductionDeveloperControlOptions {
  readonly ownerId: string;
  readonly agentId: string;
  readonly timeZone: OwnerTimeZoneReader;
  readonly metrics: Pick<DeveloperMetricsPort, "readFacts" | "readRun" | "readMachine">;
  readonly releaseHistory: () => Promise<ReleaseHistory>;
  readonly evalRounds: () => Promise<readonly EvalRound[]>;
  readonly clock: ClockPort;
  readonly cacheAlert?: CacheAlertConfiguration;
  readonly dailySpendBudgetMicros?: number;
  readonly question?: (ref: string) => Promise<string | null>;
  readonly symbols?: (uuids: readonly string[]) => Promise<FrameResolver>;
  readonly requestText?: (digest: string) => Promise<string | null>;
  readonly contextLimits: (provider: string, model: string) => ContextLimits;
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

export const BUILT_DEVELOPER_SCREENS: ReadonlySet<DeveloperScreenName> = new Set(
  Object.keys(SCREENS) as DeveloperScreenName[],
);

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
    if ((page.run || page.missCall || page.release) && !target)
      throw new ContractValidationError("payload.target", "this screen shows one run");
    const now = Date.parse(this.#options.clock.now());
    const released = page.release ? versionStart(target) : null;
    if (page.release && released === null)
      throw new ContractValidationError("payload.target", "this screen shows one release");
    const to = released ? now : Math.min(query.payload.to ?? now, now);
    const from = released
      ? Math.min(Date.parse(released), now - 1)
      : (query.payload.from ?? to - DEVELOPER_DEFAULT_RANGE_MS);
    if (from >= to || to - from > RANGE_LIMIT_MS)
      throw new ContractValidationError(
        "payload.from",
        "range must be forward and at most 400 days",
      );
    const spendSince = Math.min(
      from,
      monthStart(now, this.#options.timeZone.current()),
      now - FORECAST_DAYS * DAY_MS,
    );
    const run = page.run ? await this.#runDetail(target) : null;
    const window = run
      ? {
          since: run.createdAt,
          until: new Date(Date.parse(run.createdAt) + 1).toISOString(),
          spendSince: run.createdAt,
        }
      : {
          since: new Date(from).toISOString(),
          until: new Date(Math.max(to, now) + 1).toISOString(),
          spendSince: new Date(spendSince).toISOString(),
        };
    const [facts, history, evalRounds, machine] = await Promise.all([
      this.#options.metrics.readFacts({
        ownerId: this.#options.ownerId,
        agentId: this.#options.agentId,
        ...window,
      }),
      this.#options.releaseHistory(),
      this.#options.evalRounds(),
      page.machine ? this.#machine(from, to) : null,
    ]);
    const base: ScreenContext = {
      now,
      from,
      to,
      timeZone: this.#options.timeZone.current(),
      facts,
      history,
      cacheAlert: this.#options.cacheAlert ?? DEFAULT_CACHE_ALERT,
      dailyBudgetMicros: this.#options.dailySpendBudgetMicros ?? DEFAULT_DAILY_SPEND_BUDGET_MICROS,
      target,
      questions: new Map(),
      resolveFrame: NO_SYMBOLS,
      run: null,
      missCall: null,
      toolErrors: new Map(),
      evalRounds,
      machine,
    };
    const [questions, resolveFrame, runInput, missCall, toolErrors] = await Promise.all([
      page.questions ? this.#questions(base) : base.questions,
      page.stacks ? this.#symbols(base) : NO_SYMBOLS,
      run
        ? this.#runInput(screen, target, run, facts, now)
        : page.latest
          ? this.#latestRun(base, now)
          : null,
      page.missCall ? this.#missCall(target) : null,
      page.toolErrors ? this.#toolErrors(base, now) : base.toolErrors,
    ]);
    const context = { ...base, questions, resolveFrame, run: runInput, missCall, toolErrors };
    const payload: DeveloperScreen = {
      screen,
      target,
      title: page.named?.(context) ?? page.title,
      range: page.run || page.missCall || page.release ? null : { from, to },
      blocks: page.build(context),
    };
    return {
      ...query,
      kind: "snapshot",
      type: "developer.screen.snapshot",
      actor: { actorType: "system", actorId: "agent-service" },
      payload,
    };
  }

  #machine(from: number, to: number): Promise<DeveloperMachine> {
    return this.#options.metrics.readMachine({
      ownerId: this.#options.ownerId,
      agentId: this.#options.agentId,
      since: new Date(from).toISOString(),
      until: new Date(to).toISOString(),
      bucketMinutes: machineBucketMinutes(from, to),
    });
  }

  async #runDetail(target: string | null): Promise<DeveloperRunDetail | null> {
    const runId = targetParts(target)[0];
    if (!runId) return null;
    return this.#options.metrics.readRun({
      ownerId: this.#options.ownerId,
      agentId: this.#options.agentId,
      runId,
    });
  }

  async #latestRun(context: ScreenContext, now: number): Promise<RunScreenInput | null> {
    const runId = latestRunId(context);
    if (!runId) return null;
    const detail = await this.#runDetail(runId);
    if (!detail) return null;
    const fact = context.facts.runs.find((entry) => entry.id === runId) ?? null;
    return {
      view: runView(detail, fact?.status ?? "completed", now),
      fact,
      question: null,
      answer: null,
      texts: new Map(),
      limits: this.#options.contextLimits,
    };
  }

  async #missCall(target: string | null): Promise<MissCallInput | null> {
    const ids = missCallIds(target);
    if (!ids.current) return null;
    const runIds = [
      ...new Set([ids.current[0], ids.previous?.[0]].filter((id) => id !== undefined)),
    ];
    const details = await Promise.all(runIds.map((runId) => this.#runDetail(runId)));
    const callOf = (pair: readonly [string, string] | null) => {
      if (!pair) return null;
      const call = details
        .find((detail) => detail?.id === pair[0])
        ?.calls.find((entry) => entry.invocationId === pair[1]);
      return call ? { runId: pair[0], call } : null;
    };
    const current = callOf(ids.current);
    if (!current) return null;
    const previous = callOf(ids.previous);
    const difference =
      previous?.call.parts && current.call.parts
        ? firstDifference(previous.call.parts, current.call.parts)
        : null;
    const digests = [difference?.previous?.digest, difference?.current?.digest].filter(
      (digest): digest is string => digest !== undefined,
    );
    const read = this.#options.requestText;
    const texts = await Promise.all(
      digests.map(
        async (digest) => [digest, read ? await read(digest).catch(() => null) : null] as const,
      ),
    );
    return {
      current,
      previous,
      texts: new Map(
        texts.filter((entry): entry is readonly [string, string] => entry[1] !== null),
      ),
    };
  }

  async #runInput(
    screen: DeveloperScreenName,
    target: string | null,
    detail: DeveloperRunDetail,
    facts: DeveloperFacts,
    now: number,
  ): Promise<RunScreenInput> {
    const fact = facts.runs.find((run) => run.id === detail.id) ?? null;
    const view = runView(detail, fact?.status ?? "completed", now);
    const read = this.#options.question;
    const textOf = async (ref: string | null | undefined) =>
      ref && read ? read(ref).catch(() => null) : null;
    const readText = this.#options.requestText;
    const digests = [...new Set(digestsFor(screen, target, view))];
    const [question, answer, texts] = await Promise.all([
      screen === "run" ? textOf(fact?.questionRef) : null,
      screen === "run" || screen === "step" ? textOf(detail.answerRef) : null,
      Promise.all(
        digests.map(
          async (digest) =>
            [digest, readText ? await readText(digest).catch(() => null) : null] as const,
        ),
      ),
    ]);
    return {
      view,
      fact,
      question,
      answer,
      texts: new Map(
        texts.filter((entry): entry is readonly [string, string] => entry[1] !== null),
      ),
      limits: this.#options.contextLimits,
    };
  }

  async #toolErrors(
    context: ScreenContext,
    now: number,
  ): Promise<ReadonlyMap<string, ToolErrorText>> {
    const calls = toolErrorCalls(context);
    const readText = this.#options.requestText;
    const runIds = [...new Set(calls.map((call) => call.runId))];
    const details = await Promise.all(runIds.map((runId) => this.#runDetail(runId)));
    const entries = await Promise.all(
      calls.map(async (call) => {
        const detail = details.find((entry) => entry?.id === call.runId);
        if (!detail) return [toolErrorKey(call), { line: null, step: null }] as const;
        const fact = context.facts.runs.find((run) => run.id === call.runId);
        const span = runView(detail, fact?.status ?? "completed", now).spans.find(
          (entry) => entry.tool?.toolCallId === call.toolCallId,
        );
        const text =
          span?.result && readText ? await readText(span.result.digest).catch(() => null) : null;
        return [
          toolErrorKey(call),
          { line: text === null ? null : firstLine(text), step: span?.index ?? null },
        ] as const;
      }),
    );
    return new Map(entries);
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

export function contextLimitsOf(
  models: readonly {
    readonly provider: string;
    readonly model: string;
    readonly contextWindow?: number;
  }[],
): (provider: string, model: string) => ContextLimits {
  return (provider, model) => {
    const window =
      models.find((entry) => entry.provider === provider && entry.model === model)?.contextWindow ??
      Number.MAX_SAFE_INTEGER;
    const compaction =
      compactionTriggerTokens(window) ?? compactionTriggerTokens(Number.MAX_SAFE_INTEGER) ?? 0;
    return {
      compaction,
      clearing:
        toolResultClearingTriggerTokens(window) ??
        toolResultClearingTriggerTokens(Number.MAX_SAFE_INTEGER) ??
        0,
    };
  };
}

export function evalRoundsReader(file: string) {
  return () => readEvalRounds(file);
}

export function releaseHistoryReader(directory: string, timeZone: OwnerTimeZoneReader) {
  return () => readReleaseHistory(directory, timeZone.current());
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
