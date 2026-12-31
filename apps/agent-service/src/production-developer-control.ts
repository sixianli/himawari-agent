import type { OwnerTimeZoneReader } from "@himawari-agent/application";
import {
  type CacheAlertConfiguration,
  type ClockPort,
  DEVELOPER_JUDGEMENT_DEFAULTS,
  type DeveloperJudgementConfiguration,
  isModelVisible,
  type JsonObject,
  type PayloadProtectorPort,
  type PayloadStorePort,
  type ToolActionRegistry,
} from "@himawari-agent/application";
import type {
  DeveloperFacts,
  DeveloperMachine,
  DeveloperMetricsPort,
  DeveloperRunDetail,
} from "@himawari-agent/application/developer-metrics";
import {
  ContractValidationError,
  currentToolName,
  type DeveloperBlock,
  type DeveloperScreen,
  type DeveloperScreenName,
  type DeveloperScreenRoute,
  type GatewayV2Query,
  type GatewayV2Snapshot,
  processStep,
  type RetiredDeveloperScreenName,
} from "@himawari-agent/gateway-contracts";
import {
  aheadCompactionTokens,
  compactionTriggerTokens,
  toolResultClearingTriggerTokens,
} from "@himawari-agent/runtime-pi";
import { appBuildScreen, appScreen, hangScreen, hangsScreen } from "./developer-screens/app.js";
import {
  cacheScreen,
  firstDifference,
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
import { changesScreen } from "./developer-screens/changes.js";
import {
  earlierContext,
  type MissedStep,
  monthStart,
  runsIn,
  type ScreenContext,
} from "./developer-screens/context.js";
import { crashesScreen } from "./developer-screens/crashes.js";
import { endingsScreen, endingsTitle } from "./developer-screens/endings.js";
import { errandScreen, errandsScreen } from "./developer-screens/errands.js";
import { type EvalRound, readEvalRounds } from "./developer-screens/eval-rounds.js";
import { recallScreen, suiteName, suiteScreen } from "./developer-screens/evals.js";
import { causeScreen, failedScreen } from "./developer-screens/failed.js";
import { DAY_MS, firstLine } from "./developer-screens/format.js";
import { machineScreen } from "./developer-screens/health.js";
import { homeScreen } from "./developer-screens/home.js";
import { jobsScreen } from "./developer-screens/jobs.js";
import { memoryScreen } from "./developer-screens/memory.js";
import { FORECAST_DAYS, moneyScreen, unconfirmedScreen } from "./developer-screens/money.js";
import { proactiveScreen, reviewsScreen, stuckScreen } from "./developer-screens/proactive.js";
import { type ReleaseHistory, readReleaseHistory } from "./developer-screens/release-history.js";
import {
  type ContextLimits,
  digestsFor,
  type RunScreenInput,
  runScreen,
  runTitleOf,
  stepScreen,
  stepTitle,
  targetParts,
  textScreen,
  textTitle,
} from "./developer-screens/run.js";
import { runView } from "./developer-screens/run-spans.js";
import { inboxEventTitles, runQuestion, runTopic } from "./developer-screens/run-titles.js";
import { runsScreen } from "./developer-screens/runs.js";
import {
  machineBucketMinutes,
  modelScreen,
  serverScreen,
  versionScreen,
  versionStart,
} from "./developer-screens/server.js";
import { speedScreen } from "./developer-screens/speed.js";
import {
  missedToolCalls,
  toolErrorKey,
  toolErrorScreen,
  toolErrorTitle,
} from "./developer-screens/tool-errors.js";
import { FILE_CHANGE_CAPABILITY_REF } from "./production-file-changes.js";
import { productionToolActionRegistry } from "./production-tool-actions.js";

export const PRODUCTION_DEVELOPER_OPERATIONS = Object.freeze(["developer.screen.read"] as const);

export const DEFAULT_CACHE_ALERT: CacheAlertConfiguration = Object.freeze({
  floorPermille: 850,
  dropPermille: 50,
});
export const DEFAULT_DAILY_SPEND_BUDGET_MICROS = 5_000_000;
export const DEVELOPER_DEFAULT_RANGE_MS = 7 * DAY_MS;
const RANGE_LIMIT_MS = 400 * DAY_MS;

const ERRAND_RANGE_MS = 30 * DAY_MS;

const SCREENS: Readonly<
  Record<
    DeveloperScreenName,
    {
      title: string;
      build: (context: ScreenContext) => DeveloperBlock[];
      compare?: boolean;
      defaultRangeMs?: number;
      questions?: boolean;
      briefs?: boolean;
      stacks?: boolean;
      run?: boolean;
      missCall?: boolean;
      missedSteps?: boolean;
      machine?: boolean;
      release?: boolean;
      named?: (context: ScreenContext) => string | null;
    }
  >
> = {
  home: { title: "开发者", build: homeScreen, compare: true, questions: true, stacks: true },
  proactive: { title: "主动", build: proactiveScreen, compare: true },
  reviews: { title: "自己回顾", build: reviewsScreen, compare: true },
  stuck: { title: "没处理成的事", build: stuckScreen, questions: true },
  errands: { title: "接应用办事", build: errandsScreen, defaultRangeMs: ERRAND_RANGE_MS },
  errand: {
    title: "这类事",
    build: errandScreen,
    defaultRangeMs: ERRAND_RANGE_MS,
    named: (context) => context.target,
  },
  jobs: { title: "后台的活", build: jobsScreen, briefs: true },
  failed: { title: "出错", build: failedScreen, compare: true, questions: true },
  cause: { title: "失败原因", build: causeScreen, questions: true },
  runs: { title: "每一轮", build: runsScreen, questions: true },
  endings: {
    title: "有没有办到底",
    build: endingsScreen,
    questions: true,
    named: endingsTitle,
  },
  ttft: { title: "快不快", build: speedScreen, questions: true },
  app: { title: "App", build: appScreen, stacks: true },
  crashes: { title: "闪退", build: crashesScreen, stacks: true },
  appbuild: { title: "这一版 App", build: appBuildScreen, stacks: true },
  hangs: { title: "卡死", build: hangsScreen, stacks: true },
  hang: { title: "这一次卡死", build: hangScreen, stacks: true },
  memory: { title: "记忆整理", build: memoryScreen },
  cache: { title: "重算以前的内容", build: cacheScreen },
  miss: { title: "可以避免的重算", build: missScreen, named: missTitle },
  misscall: {
    title: "这一次为什么没命中",
    build: (context) => missCallScreen(context, context.missCall),
    missCall: true,
  },
  toolerror: {
    title: "工具没成功的原因",
    build: toolErrorScreen,
    questions: true,
    missedSteps: true,
    named: toolErrorTitle,
  },
  money: { title: "花费", build: moneyScreen, compare: true, questions: true },
  unconfirmed: { title: "没确认花没花", build: unconfirmedScreen },
  run: { title: "这一轮", build: runScreen, run: true, named: runTitleOf },
  step: { title: "这一步", build: stepScreen, run: true, named: stepTitle },
  text: { title: "原文", build: textScreen, run: true, named: textTitle },
  machine: { title: "App、服务器、模型服务", build: machineScreen, stacks: true },
  server: { title: "服务器", build: serverScreen, machine: true },
  model: { title: "模型服务", build: modelScreen },
  recall: { title: "记忆找得对不对", build: recallScreen },
  suite: { title: "这套考题", build: suiteScreen, named: suiteName },
  changes: { title: "改动有没有让它变差", build: changesScreen, compare: true },
  version: { title: "这一版", build: versionScreen, questions: true, release: true },
};

const FEATURE_SUCCESSORS: ReadonlyMap<string | null, DeveloperScreenName> = new Map([
  ["memory", "recall"],
  ["apps", "errands"],
  ["proactive", "proactive"],
  ["tasks", "jobs"],
]);

const SUCCESSORS: Readonly<
  Record<RetiredDeveloperScreenName, (target: string | null) => DeveloperScreenName>
> = {
  context: () => "runs",
  tools: () => "failed",
  quality: () => "failed",
  evals: () => "recall",
  feature: (target) => FEATURE_SUCCESSORS.get(target) ?? "home",
};

function currentRoute(
  screen: DeveloperScreenName | RetiredDeveloperScreenName,
  target: string | null,
): DeveloperScreenRoute {
  return screen in SUCCESSORS
    ? { screen: SUCCESSORS[screen as RetiredDeveloperScreenName](target), target: null }
    : { screen: screen as DeveloperScreenName, target };
}

export interface ProductionDeveloperControlOptions {
  readonly ownerId: string;
  readonly agentId: string;
  readonly timeZone: OwnerTimeZoneReader;
  readonly metrics: Pick<DeveloperMetricsPort, "readFacts" | "readRun" | "readMachine">;
  readonly releaseHistory: () => Promise<ReleaseHistory>;
  readonly evalRounds: () => Promise<readonly EvalRound[]>;
  readonly clock: ClockPort;
  readonly cacheAlert?: CacheAlertConfiguration;
  readonly judgement?: DeveloperJudgementConfiguration;
  readonly endingsGoOn?: boolean;
  readonly dailySpendBudgetMicros?: number;
  readonly question?: (ref: string) => Promise<string | null>;
  readonly symbols?: (uuids: readonly string[]) => Promise<FrameResolver>;
  readonly requestText?: (digest: string) => Promise<string | null>;
  readonly contextLimits: (provider: string, model: string) => ContextLimits;
  readonly models: ScreenContext["models"];
}

export const BUILT_DEVELOPER_SCREENS: ReadonlySet<DeveloperScreenName> = new Set(
  Object.keys(SCREENS) as DeveloperScreenName[],
);

const UNNAMED_TOOL = "没起过名字的工具";

function argumentsOf(text: string | null): JsonObject {
  if (text === null) return {};
  try {
    const parsed: unknown = JSON.parse(text);
    return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as JsonObject)
      : {};
  } catch {
    return {};
  }
}

export class ProductionDeveloperControl {
  readonly #options: ProductionDeveloperControlOptions;
  readonly #toolActions = productionToolActionRegistry();

  constructor(options: ProductionDeveloperControlOptions) {
    this.#options = options;
  }

  async query(query: GatewayV2Query): Promise<GatewayV2Snapshot> {
    if (query.type !== "developer.screen.read")
      throw new Error("DEVELOPER_OPERATION_NOT_INSTALLED");
    const { screen, target } = currentRoute(query.payload.screen, query.payload.target);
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
      : (query.payload.from ?? to - (page.defaultRangeMs ?? DEVELOPER_DEFAULT_RANGE_MS));
    if (from >= to || to - from > RANGE_LIMIT_MS)
      throw new ContractValidationError(
        "payload.from",
        "range must be forward and at most 400 days",
      );
    const earlierFrom = page.compare ? from - (to - from) : null;
    const actionsFrom = screen === "home" ? Math.min(from, to - ERRAND_RANGE_MS) : from;
    const spendSince = Math.min(
      earlierFrom ?? from,
      monthStart(now, this.#options.timeZone.current()),
      now - (FORECAST_DAYS + 1) * DAY_MS,
    );
    const run = page.run ? await this.#runDetail(target) : null;
    const window = run
      ? {
          since: run.createdAt,
          until: new Date(Date.parse(run.createdAt) + 1).toISOString(),
          spendSince: run.createdAt,
          actionsSince: run.createdAt,
        }
      : {
          since: new Date(from).toISOString(),
          until: new Date(Math.max(to, now) + 1).toISOString(),
          spendSince: new Date(spendSince).toISOString(),
          actionsSince: new Date(actionsFrom).toISOString(),
        };
    const scope = { ownerId: this.#options.ownerId, agentId: this.#options.agentId };
    const [facts, earlier, history, evalRounds, machine] = await Promise.all([
      this.#options.metrics.readFacts({ ...scope, ...window }),
      earlierFrom === null
        ? null
        : this.#options.metrics.readFacts({
            ...scope,
            since: new Date(earlierFrom).toISOString(),
            until: new Date(from).toISOString(),
            spendSince: new Date(earlierFrom).toISOString(),
            actionsSince: new Date(earlierFrom).toISOString(),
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
      earlier,
      judgement: this.#options.judgement ?? DEVELOPER_JUDGEMENT_DEFAULTS,
      endingsGoOn: this.#options.endingsGoOn === true,
      actionsFrom,
      errandName: (ref) => errandName(this.#toolActions, ref),
      toolName: (tool) => this.#toolWords(tool, {}),
      toolAction: (tool, argumentsText) => this.#toolWords(tool, argumentsOf(argumentsText)),
      briefs: new Map(),
      history,
      cacheAlert: this.#options.cacheAlert ?? DEFAULT_CACHE_ALERT,
      dailyBudgetMicros: this.#options.dailySpendBudgetMicros ?? DEFAULT_DAILY_SPEND_BUDGET_MICROS,
      target,
      questions: new Map(),
      resolveFrame: NO_SYMBOLS,
      run: null,
      missCall: null,
      missedSteps: new Map(),
      evalRounds,
      machine,
      models: this.#options.models,
    };
    const [questions, briefs, resolveFrame, runInput, missCall, missedSteps] = await Promise.all([
      page.questions ? this.#questions(base) : base.questions,
      page.briefs ? this.#briefs(facts) : base.briefs,
      page.stacks ? this.#symbols(base) : NO_SYMBOLS,
      run ? this.#runInput(screen, target, run, facts, now) : null,
      page.missCall ? this.#missCall(target) : null,
      page.missedSteps ? this.#missedSteps(base, now) : base.missedSteps,
    ]);
    const context = {
      ...base,
      questions,
      briefs,
      resolveFrame,
      run: runInput,
      missCall,
      missedSteps,
    };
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
    const read = this.#options.question;
    const textOf = async (ref: string | null | undefined) =>
      ref && read ? read(ref).catch(() => null) : null;
    const ahead = await textOf(detail.waitedFor?.wordsRef);
    const view = runView(
      detail,
      fact?.status ?? "completed",
      now,
      ahead === null ? null : (inboxEventTitles(ahead)[0] ?? firstLine(ahead)),
    );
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
      question: fact && question !== null ? runQuestion(fact, question) : question,
      answer,
      texts: new Map(
        texts.filter((entry): entry is readonly [string, string] => entry[1] !== null),
      ),
      limits: this.#options.contextLimits,
    };
  }

  #toolWords(tool: string, given: JsonObject): string {
    return (
      this.#toolActions.forTool(tool)?.detail(given, "zh") ??
      processStep(tool, "zh-CN", given)?.text ??
      UNNAMED_TOOL
    );
  }

  async #missedSteps(
    context: ScreenContext,
    now: number,
  ): Promise<ReadonlyMap<string, MissedStep>> {
    const calls = missedToolCalls(context);
    const readText = this.#options.requestText;
    const runIds = [...new Set(calls.map((call) => call.runId))];
    const details = await Promise.all(runIds.map((runId) => this.#runDetail(runId)));
    const entries = await Promise.all(
      calls.map(async (call) => {
        const detail = details.find((entry) => entry?.id === call.runId);
        if (!detail)
          return [
            toolErrorKey(call),
            { action: context.toolAction(call.tool, null), step: null },
          ] as const;
        const fact = context.facts.runs.find((run) => run.id === call.runId);
        const span = runView(detail, fact?.status ?? "completed", now).spans.find(
          (entry) => entry.tool?.toolCallId === call.toolCallId,
        );
        const text =
          span?.input && readText ? await readText(span.input.digest).catch(() => null) : null;
        return [
          toolErrorKey(call),
          { action: context.toolAction(call.tool, text), step: span?.index ?? null },
        ] as const;
      }),
    );
    return new Map(entries);
  }

  async #symbols(context: ScreenContext): Promise<FrameResolver> {
    const read = this.#options.symbols;
    if (!read) return NO_SYMBOLS;
    const uuids = context.facts.appReports
      .filter((report) => report.kind === "hang" || report.kind === "crash")
      .flatMap((report) => mainThreadFrames(report.callStack))
      .map((frame) => frame.uuid)
      .filter((uuid): uuid is string => uuid !== null);
    return uuids.length ? read(uuids).catch(() => NO_SYMBOLS) : NO_SYMBOLS;
  }

  async #lines(
    entries: readonly {
      readonly key: string;
      readonly ref: string;
      readonly title: (text: string | null) => string | null;
    }[],
  ): Promise<ReadonlyMap<string, string>> {
    const read = this.#options.question;
    if (!read) return new Map();
    const lines = await Promise.all(
      entries.map(async ({ key, ref, title }) => {
        const text = await read(ref).catch(() => null);
        return [key, title(text)] as const;
      }),
    );
    return new Map(lines.filter((line): line is readonly [string, string] => line[1] !== null));
  }

  #questions(context: ScreenContext): Promise<ReadonlyMap<string, string>> {
    const before = earlierContext(context);
    return this.#lines(
      [...(before ? runsIn(before) : []), ...runsIn(context)].flatMap((run) =>
        run.questionRef === null
          ? []
          : [{ key: run.id, ref: run.questionRef, title: (text) => runTopic(run, text) }],
      ),
    );
  }

  #briefs(facts: DeveloperFacts): Promise<ReadonlyMap<string, string>> {
    return this.#lines(
      facts.usage.jobs
        .filter((job) => job.title === null)
        .map((job) => ({
          key: job.briefRef,
          ref: job.briefRef,
          title: (text) => (text === null ? null : firstLine(text)),
        })),
    );
  }
}

function currentCapabilityRef(capabilityRef: string): string {
  const nameAt = capabilityRef.lastIndexOf(".") + 1;
  return `${capabilityRef.slice(0, nameAt)}${currentToolName(capabilityRef.slice(nameAt))}`;
}

export function errandName(
  registry: Pick<ToolActionRegistry, "forCapability">,
  capabilityRef: string,
): string | null {
  if (capabilityRef === FILE_CHANGE_CAPABILITY_REF) return "改文件";
  const found =
    registry.forCapability(capabilityRef) ??
    registry.forCapability(currentCapabilityRef(capabilityRef));
  if (found?.targetType.startsWith("owner-memory")) return null;
  return found?.detail({}, "zh") ?? "接着的应用里的事";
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
      aheadCompaction:
        aheadCompactionTokens(window) ?? aheadCompactionTokens(Number.MAX_SAFE_INTEGER) ?? 0,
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
