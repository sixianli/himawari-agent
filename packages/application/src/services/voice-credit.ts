import type { ClockPort } from "../ports/index.js";
import type {
  VoiceCallRecord,
  VoiceCallScope,
  VoiceCallStorePort,
  VoiceFrontHostPort,
  VoiceSpending,
} from "../ports/voice-credit.js";

const MS_PER_HOUR = 3_600_000;

export interface VoiceCreditState {
  readonly monthStart: string;
  readonly nextMonthStart: string;
  readonly usedMicros: number;
  readonly creditMicros: number;
  readonly spokenSeconds: number;
  readonly leftSeconds: number | null;
  readonly usedUp: boolean;
}

export interface VoiceCreditOptions {
  readonly scope: VoiceCallScope;
  readonly store: Pick<VoiceCallStorePort, "since">;
  readonly host: Pick<VoiceFrontHostPort, "spending">;
  readonly creditMicros: number;
  readonly copies: number;
  readonly clock: ClockPort;
  readonly onMeterFailed: (error: unknown) => void;
}

function latestRate(calls: readonly VoiceCallRecord[]) {
  const known = calls.findLast(({ hourlyMicros }) => hourlyMicros !== null);
  return { hourlyMicros: known?.hourlyMicros ?? null, idleSeconds: known?.idleSeconds ?? 0 };
}

export function voiceMonth(now: string): { readonly start: string; readonly next: string } {
  const at = new Date(now);
  const month = (offset: number) =>
    new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth() + offset, 1)).toISOString();
  return { start: month(0), next: month(1) };
}

export function voiceCreditUsed(
  calls: readonly VoiceCallRecord[],
  meteredNow: number | null,
  now: string,
  copies: number,
): number {
  const rate = latestRate(calls);
  const cost = (call: VoiceCallRecord) => {
    const hourly = call.hourlyMicros ?? rate.hourlyMicros ?? 0;
    const askedAt = Date.parse(call.askedAt);
    const until = Date.parse(call.endedAt ?? now);
    const waitedMs = (call.readyAt === null ? until : Date.parse(call.readyAt)) - askedAt;
    const idleMs = (call.idleSeconds ?? rate.idleSeconds) * 1000;
    const onMs = until - askedAt + idleMs + waitedMs * (copies - 1);
    return Math.ceil((onMs / MS_PER_HOUR) * hourly);
  };
  let sinceThen = 0;
  let used = meteredNow ?? 0;
  for (const call of calls.toReversed()) {
    sinceThen += cost(call);
    used = Math.max(used, (call.meteredMicros ?? 0) + sinceThen);
  }
  return used;
}

export class VoiceCredit {
  readonly #options: VoiceCreditOptions;

  constructor(options: VoiceCreditOptions) {
    this.#options = options;
  }

  async spending(): Promise<VoiceSpending | null> {
    try {
      return await this.#options.host.spending(voiceMonth(this.#options.clock.now()).start);
    } catch (error) {
      this.#options.onMeterFailed(error);
      return null;
    }
  }

  async state(spending: VoiceSpending | null): Promise<VoiceCreditState> {
    const { scope, store, creditMicros, copies, clock } = this.#options;
    const now = clock.now();
    const { start, next } = voiceMonth(now);
    const calls = await store.since({ ...scope, at: start });
    const usedMicros = voiceCreditUsed(calls, spending?.meteredMicros ?? null, now, copies);
    const { hourlyMicros, idleSeconds } = latestRate(calls);
    const left = (spending?.billedMicros ?? 0) > 0 ? 0 : Math.max(0, creditMicros - usedMicros);
    const leftSeconds =
      hourlyMicros === null
        ? null
        : Math.max(0, Math.floor((left / hourlyMicros) * 3600) - idleSeconds);
    return {
      monthStart: start,
      nextMonthStart: next,
      usedMicros,
      creditMicros,
      spokenSeconds: Math.round(
        calls.reduce(
          (total, { readyAt, endedAt }) =>
            readyAt === null
              ? total
              : total + Math.max(0, Date.parse(endedAt ?? now) - Date.parse(readyAt)),
          0,
        ) / 1000,
      ),
      leftSeconds: left === 0 ? 0 : leftSeconds,
      usedUp: left === 0 || leftSeconds === 0,
    };
  }
}
