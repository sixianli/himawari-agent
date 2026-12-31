import type {
  CacheAlertConfiguration,
  ConfiguredModelDescriptor,
  DeveloperJudgementConfiguration,
} from "@himawari-agent/application";
import type {
  DeveloperCallFact,
  DeveloperFacts,
  DeveloperMachine,
  DeveloperRunFact,
  DeveloperSpendFact,
} from "@himawari-agent/application/developer-metrics";
import { CACHE_KEEPALIVE_SPEND } from "@himawari-agent/application/developer-metrics";
import { processStepName } from "@himawari-agent/gateway-contracts";
import type { MissCallInput } from "./cache.js";
import type { FrameResolver } from "./call-stack.js";
import type { EvalRound } from "./eval-rounds.js";
import { DAY_MS, localParts } from "./format.js";
import type { Tally } from "./judge.js";
import { commitOfRelease, type ReleaseHistory } from "./release-history.js";
import type { RunScreenInput } from "./run.js";

export const MODEL_ERROR_RATE_RED = 0.05;
const MODEL_ERRORS = new Set(["provider_unresolved", "transport_unresolved"]);
const DAY_STEP_MS = 15 * 60_000;

export function toolKind(tool: string): string {
  return processStepName(tool) ?? tool;
}

export interface MissedStep {
  readonly action: string;
  readonly step: number | null;
}

export interface ScreenContext {
  readonly now: number;
  readonly from: number;
  readonly to: number;
  readonly timeZone: string;
  readonly facts: DeveloperFacts;
  readonly earlier: DeveloperFacts | null;
  readonly judgement: DeveloperJudgementConfiguration;
  readonly endingsGoOn: boolean;
  readonly actionsFrom: number;
  readonly errandName: (capabilityRef: string) => string | null;
  readonly toolName: (tool: string) => string;
  readonly toolAction: (tool: string, argumentsText: string | null) => string;
  readonly briefs: ReadonlyMap<string, string>;
  readonly history: ReleaseHistory;
  readonly cacheAlert: CacheAlertConfiguration;
  readonly dailyBudgetMicros: number;
  readonly target: string | null;
  readonly questions: ReadonlyMap<string, string>;
  readonly resolveFrame: FrameResolver;
  readonly run: RunScreenInput | null;
  readonly missCall: MissCallInput | null;
  readonly missedSteps: ReadonlyMap<string, MissedStep>;
  readonly evalRounds: readonly EvalRound[];
  readonly machine: DeveloperMachine | null;
  readonly models: readonly Pick<ConfiguredModelDescriptor, "model" | "cost">[];
}

export interface LocalDay {
  readonly key: string;
  readonly start: number;
  readonly end: number;
}

export function localDays(from: number, to: number, timeZone: string): LocalDay[] {
  const days: LocalDay[] = [];
  const earliest = Math.floor((from - 2 * 86_400_000) / DAY_STEP_MS) * DAY_STEP_MS;
  let previous = localParts(earliest, timeZone).day;
  for (let at = earliest; at <= to; at += DAY_STEP_MS) {
    const key = localParts(at, timeZone).day;
    if (key === previous) continue;
    const last = days[days.length - 1];
    if (last) days[days.length - 1] = { ...last, end: at };
    days.push({ key, start: at, end: Number.POSITIVE_INFINITY });
    previous = key;
  }
  const last = days[days.length - 1];
  if (last) days[days.length - 1] = { ...last, end: last.start + 86_400_000 };
  return days.filter((day) => day.end > from && day.start < to);
}

export function within(at: string, from: number, to: number): boolean {
  const time = Date.parse(at);
  return time >= from && time < to;
}

export function runsIn(context: ScreenContext): DeveloperRunFact[] {
  return context.facts.runs.filter((run) => within(run.createdAt, context.from, context.to));
}

export function isChat(run: DeveloperRunFact): boolean {
  return run.source === "user_message";
}

export function firstTextMs(run: DeveloperRunFact): number | null {
  return run.firstTextAt === null ? null : Date.parse(run.firstTextAt) - Date.parse(run.createdAt);
}

export function waitedForOthersMs(run: DeveloperRunFact): number {
  return run.waitedForOthers && run.startedAt !== null
    ? Date.parse(run.startedAt) - Date.parse(run.createdAt)
    : 0;
}

export function heldUpRuns(context: ScreenContext): DeveloperRunFact[] {
  const limit = context.judgement.waitedForOthersSeconds * 1000;
  return runsIn(context)
    .filter((run) => isChat(run) && waitedForOthersMs(run) > limit)
    .sort((left, right) => waitedForOthersMs(right) - waitedForOthersMs(left));
}

export function isHalted(run: DeveloperRunFact): boolean {
  return run.stopped || run.denied > 0 || (isChat(run) && run.status === "cancelled");
}

export function usedTools(run: DeveloperRunFact): boolean {
  return run.toolCalls > 0;
}

export function fastTally(context: ScreenContext, runs: readonly DeveloperRunFact[]): Tally {
  const timed = runs
    .filter(isChat)
    .map(firstTextMs)
    .filter((ms): ms is number => ms !== null);
  const limit = context.judgement.fastAnswerSeconds * 1000;
  return { hits: timed.filter((ms) => ms <= limit).length, total: timed.length };
}

export function earlierContext(context: ScreenContext): ScreenContext | null {
  return context.earlier
    ? {
        ...context,
        from: context.from - (context.to - context.from),
        to: context.from,
        facts: context.earlier,
        earlier: null,
      }
    : null;
}

export function runsAcross(context: ScreenContext): DeveloperRunFact[] {
  const before = earlierContext(context);
  return [...(before ? runsIn(before) : []), ...runsIn(context)];
}

export function confirmedCosts(context: ScreenContext): Map<string, number> {
  const costs = new Map<string, number>();
  for (const spend of context.facts.spend)
    if (spend.confirmed && spend.runId !== null)
      costs.set(spend.runId, (costs.get(spend.runId) ?? 0) + spend.costMicros);
  return costs;
}

export interface CacheCall extends DeveloperCallFact {
  readonly at: number;
  readonly gapMs: number | null;
  readonly previous: DeveloperCallFact | null;
}

export function cacheCalls(context: ScreenContext): CacheCall[] {
  const chat = context.facts.calls
    .filter((call) => call.purpose === "chat" && call.cacheReported)
    .map((call) => ({ ...call, at: Date.parse(call.occurredAt) }))
    .sort((left, right) => left.at - right.at);
  const byId = new Map(chat.map((call) => [call.invocationId, call]));
  return chat
    .map((call, index) => {
      const previous = call.shapeRecorded
        ? call.comparedInvocationId === null
          ? null
          : (byId.get(call.comparedInvocationId) ?? null)
        : index > 0
          ? (chat[index - 1] ?? null)
          : null;
      return { ...call, previous, gapMs: previous ? call.at - previous.at : null };
    })
    .filter((call) => call.at >= context.from && call.at < context.to);
}

export function hitRate(calls: readonly CacheCall[]): number | null {
  const input = calls.reduce((sum, call) => sum + call.inputTokens, 0);
  return input > 0 ? calls.reduce((sum, call) => sum + call.cacheReadTokens, 0) / input : null;
}

export function modelErrorRate(context: ScreenContext): number | null {
  const ended = context.facts.invocations.filter(
    (invocation) =>
      within(invocation.startedAt, context.from, context.to) &&
      (invocation.status === "settled" ||
        (invocation.status === "unknown" && MODEL_ERRORS.has(invocation.reasonCode ?? ""))),
  );
  return ended.length
    ? ended.filter((invocation) => invocation.status === "unknown").length / ended.length
    : null;
}

export function unexpectedRestarts(context: ScreenContext): number[] {
  const processes = [...context.facts.processes].sort((left, right) =>
    left.startedAt.localeCompare(right.startedAt),
  );
  return processes
    .map((process, index) => ({ process, before: index > 0 ? processes[index - 1] : undefined }))
    .filter(
      ({ process, before }) =>
        before !== undefined &&
        before.stoppedAt === null &&
        within(process.startedAt, context.from, context.to),
    )
    .map(({ process }) => Date.parse(process.startedAt));
}

export function deployTicks(context: ScreenContext): number[] {
  return context.facts.releases
    .map((release) => Date.parse(release.startedAt))
    .filter((at) => at >= context.from && at <= context.to);
}

export function keepaliveSpend(
  context: ScreenContext,
  from: number,
  to: number,
): readonly DeveloperSpendFact[] {
  return context.facts.spend.filter(
    (spend) => spend.source === CACHE_KEEPALIVE_SPEND && within(spend.at, from, to),
  );
}

export interface SpendRecord {
  readonly facts: Pick<ScreenContext["facts"], "spend">;
}

export function spendIn(context: SpendRecord, from: number, to: number): number {
  return context.facts.spend
    .filter((spend) => spend.confirmed && within(spend.at, from, to))
    .reduce((sum, spend) => sum + spend.costMicros, 0);
}

export function monthStart(at: number, timeZone: string): number {
  const today = localParts(at, timeZone);
  const days = localDays(at - 32 * 86_400_000, at, timeZone);
  const first = days.find((day) => day.key === `${today.day.slice(0, 8)}01`);
  return first ? first.start : at;
}

export function daysInMonth(at: number, timeZone: string): number {
  const today = localParts(at, timeZone).day;
  const year = Number(today.slice(0, 4));
  const month = Number(today.slice(5, 7));
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

export function runVersion(context: ScreenContext, run: DeveloperRunFact): string {
  const live = context.facts.releases
    .filter((release) => release.startedAt <= run.createdAt)
    .at(-1);
  if (live) return commitOfRelease(context.history, live.release)?.version ?? live.release;
  const first = context.facts.releases[0];
  if (!first) return "版本没记下";
  const day = localParts(Date.parse(first.startedAt), context.timeZone);
  return `${day.month}-${String(day.date).padStart(2, "0")} 之前的版本`;
}

export function runDurationMs(run: DeveloperRunFact): number {
  return Date.parse(run.updatedAt) - Date.parse(run.createdAt);
}

export function repeatedWithin(context: ScreenContext, moments: readonly string[]): boolean {
  const { repeatedFailures, repeatedFailureDays } = context.judgement;
  const times = moments.map((at) => Date.parse(at)).sort((left, right) => left - right);
  return times.some((at, index) => {
    const nth = times[index + repeatedFailures - 1];
    return nth !== undefined && nth - at <= repeatedFailureDays * DAY_MS;
  });
}
