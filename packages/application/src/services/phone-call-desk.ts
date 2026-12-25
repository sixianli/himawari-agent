import type { PayloadProtectorPort, PayloadStorePort } from "../ports/observability.js";
import type { OwnerRuleScope } from "../ports/owner-rules.js";
import type { PhoneCallCard } from "../ports/phone-call.js";
import type { PhoneCallRecord, PhoneCallStorePort } from "../ports/phone-call-records.js";
import type { ClockPort } from "../ports/system.js";
import type { PhoneCallReport, PhoneCallStage } from "./phone-call-run.js";

export interface PhoneCallPlan {
  readonly number: string;
  readonly numberFrom: string;
  readonly purpose: string;
  readonly card: PhoneCallCard;
  readonly callAt: string | null;
  readonly triesAllowed: number;
  readonly retryAfterMinutes: number;
}

export type PhoneTryReport =
  | PhoneCallReport
  | { readonly answered: false; readonly why: "interrupted" | "phone_off" | "too_late" };

export interface PhoneTry {
  readonly at: string;
  readonly talkedFor: number;
  readonly report: PhoneTryReport;
}

export interface PhoneCallPapers {
  readonly plan: PhoneCallPlan;
  readonly tries: readonly PhoneTry[];
}

export interface PhoneCallFile {
  readonly record: PhoneCallRecord;
  readonly papers: PhoneCallPapers;
}

export interface PhoneNumberRate {
  readonly yenHundredths: number;
  readonly everySeconds: number;
}

export type PhoneNumberCheck =
  | { readonly callable: true; readonly number: string; readonly rate: PhoneNumberRate }
  | { readonly callable: false; readonly why: string };

export interface PhoneMonth {
  readonly from: string;
  readonly to: string;
}

export type PhonePlanCheck =
  | {
      readonly kind: "ready";
      readonly plan: PhoneCallPlan;
      readonly mostYenHundredths: number;
      readonly month: { readonly yenHundredths: number; readonly mostYen: number };
      readonly overMonth: boolean;
    }
  | { readonly kind: "phone_off" }
  | { readonly kind: "takes_no_ai"; readonly refusedAt: string }
  | { readonly kind: "not_callable"; readonly why: string };

export interface PhoneCallDeskOptions {
  readonly scope: OwnerRuleScope;
  readonly store: PhoneCallStorePort;
  readonly payloads: PayloadStorePort;
  readonly protector: PayloadProtectorPort;
  readonly clock: ClockPort;
  readonly newId: () => string;
  readonly checkNumber: (number: string) => PhoneNumberCheck;
  readonly month: (at: string) => PhoneMonth;
  readonly limits: {
    readonly mostYenAMonth: number;
    readonly mostMinutesACall: number;
    readonly lateByMostMinutes: number;
  };
  readonly call: (request: {
    readonly callId: string;
    readonly number: string;
    readonly card: PhoneCallCard;
    readonly signal: AbortSignal;
    readonly onStage: (stage: PhoneCallStage) => void;
  }) => Promise<PhoneCallReport>;
  readonly tell: (file: PhoneCallFile) => Promise<boolean>;
  readonly onFailure: (error: unknown) => void;
}

const MINUTE_MS = 60_000;
const LONGEST_TIMER_MS = 2 ** 31 - 1;
const TOLD_AT_ONCE = 50;
const WORTH_ANOTHER_TRY: readonly string[] = ["busy", "no_answer", "not_ready", "failed"];

function costOf(rate: PhoneNumberRate, seconds: number): number {
  return Math.ceil(seconds / rate.everySeconds) * rate.yenHundredths;
}

function later(at: string, milliseconds: number): string {
  return new Date(Date.parse(at) + milliseconds).toISOString();
}

export class PhoneCallDesk {
  readonly #options: PhoneCallDeskOptions;
  readonly #stops = new Map<string, AbortController>();
  #timer: ReturnType<typeof setTimeout> | undefined;
  #round: Promise<void> | null = null;
  #lookAgain = false;
  #closed = true;

  constructor(options: PhoneCallDeskOptions) {
    this.#options = options;
  }

  async check(plan: PhoneCallPlan): Promise<PhonePlanCheck> {
    const { store, scope, clock, checkNumber, limits, month } = this.#options;
    const settings = await store.settings(scope);
    if (settings.pausedAt !== null) return { kind: "phone_off" };
    const checked = checkNumber(plan.number);
    if (!checked.callable) return { kind: "not_callable", why: checked.why };
    const refusal = await store.refusal({ ...scope, number: checked.number });
    if (refusal) return { kind: "takes_no_ai", refusedAt: refusal.refusedAt };
    const mostYenHundredths = costOf(checked.rate, limits.mostMinutesACall * 60);
    const used = await store.yenHundredthsBetween({
      ...scope,
      ...month(plan.callAt ?? clock.now()),
    });
    const mostYen = settings.mostYenAMonth ?? limits.mostYenAMonth;
    return {
      kind: "ready",
      plan: { ...plan, number: checked.number },
      mostYenHundredths,
      month: { yenHundredths: used, mostYen },
      overMonth: used + mostYenHundredths > mostYen * 100,
    };
  }

  async place(plan: PhoneCallPlan, threadId: string | null): Promise<PhoneCallRecord> {
    const { store, scope, clock, newId, checkNumber, limits } = this.#options;
    const checked = checkNumber(plan.number);
    if (!checked.callable) throw new Error("PHONE_NUMBER_NOT_CALLABLE");
    const id = newId();
    const now = clock.now();
    const callAt = plan.callAt !== null && plan.callAt > now ? plan.callAt : now;
    const record = await store.add({
      ...scope,
      id,
      threadId,
      direction: "placed",
      contentRef: await this.#write({ plan: { ...plan, number: checked.number }, tries: [] }, now),
      progress: { kind: "waiting", callAt },
      triesAllowed: plan.triesAllowed,
      heldYenHundredths: costOf(checked.rate, limits.mostMinutesACall * 60),
      now,
    });
    this.#look();
    return record;
  }

  async open(): Promise<void> {
    this.#closed = false;
    const { store, scope, clock } = this.#options;
    for (const record of await store.listRunning(scope)) {
      const papers = await this.#read(record);
      const at = record.progress.kind === "calling" ? record.progress.since : clock.now();
      await this.#finish(record, papers, {
        at,
        talkedFor: 0,
        report: { answered: false, why: "interrupted" },
      });
    }
    await this.#tellAll();
    this.#look();
  }

  async close(): Promise<void> {
    this.#closed = true;
    clearTimeout(this.#timer);
    for (const stop of this.#stops.values()) stop.abort();
    await this.#round;
  }

  async stop(callId: string): Promise<boolean> {
    const { store, scope, clock } = this.#options;
    const at = clock.now();
    const claimed = this.#stops.has(callId)
      ? undefined
      : await store.start({ ...scope, id: callId, now: at });
    if (!claimed) {
      const running = this.#stops.get(callId);
      running?.abort();
      return running !== undefined;
    }
    await this.#finish(claimed, await this.#read(claimed), {
      at,
      talkedFor: 0,
      report: { answered: false, why: "called_off" },
    });
    return true;
  }

  async file(callId: string): Promise<PhoneCallFile | undefined> {
    const { store, scope } = this.#options;
    const record = await store.read({ ...scope, id: callId });
    return record && { record, papers: await this.#read(record) };
  }

  #look(): void {
    if (this.#closed) return;
    if (this.#round) {
      this.#lookAgain = true;
      return;
    }
    clearTimeout(this.#timer);
    this.#round = this.#callDue()
      .catch(this.#options.onFailure)
      .finally(() => {
        this.#round = null;
        const again = this.#lookAgain;
        this.#lookAgain = false;
        if (again) this.#look();
      });
  }

  async #callDue(): Promise<void> {
    const { store, scope, clock } = this.#options;
    while (!this.#closed) {
      const [due] = await store.listDue({ ...scope, now: clock.now(), limit: 1 });
      if (!due) break;
      await this.#callNow(due);
    }
    if (this.#closed) return;
    const next = await store.nextCallAt(scope);
    if (next === null) return;
    const wait = Math.max(0, Date.parse(next) - Date.parse(clock.now()));
    this.#timer = setTimeout(() => this.#look(), Math.min(wait, LONGEST_TIMER_MS));
    this.#timer.unref();
  }

  async #callNow(due: PhoneCallRecord): Promise<void> {
    const { store, scope, clock, limits } = this.#options;
    const papers = await this.#read(due);
    const now = clock.now();
    const unmade = (why: "phone_off" | "too_late") =>
      this.#finish(due, papers, { at: now, talkedFor: 0, report: { answered: false, why } });
    if ((await store.settings(scope)).pausedAt !== null) return unmade("phone_off");
    if (
      due.progress.kind === "waiting" &&
      later(due.progress.callAt, limits.lateByMostMinutes * MINUTE_MS) < now
    )
      return unmade("too_late");
    const stop = new AbortController();
    this.#stops.set(due.id, stop);
    try {
      const running = await store.start({ ...scope, id: due.id, now });
      if (running) await this.#talk(running, papers, stop);
    } finally {
      this.#stops.delete(due.id);
    }
  }

  async #talk(
    running: PhoneCallRecord,
    papers: PhoneCallPapers,
    stop: AbortController,
  ): Promise<void> {
    const { call, clock, limits, onFailure } = this.#options;
    const at = clock.now();
    let talkingSince: string | null = null;
    let longEnough: ReturnType<typeof setTimeout> | undefined;
    const report = await call({
      callId: running.id,
      number: papers.plan.number,
      card: papers.plan.card,
      signal: stop.signal,
      onStage: (stage) => {
        if (stage !== "talking") return;
        talkingSince = clock.now();
        longEnough = setTimeout(() => stop.abort(), limits.mostMinutesACall * MINUTE_MS);
      },
    }).catch((error: unknown): PhoneCallReport => {
      onFailure(error);
      return { answered: false, why: "failed" };
    });
    clearTimeout(longEnough);
    const talkedFor =
      talkingSince === null
        ? 0
        : Math.max(1, Math.ceil((Date.parse(clock.now()) - Date.parse(talkingSince)) / 1000));
    await this.#finish(running, papers, { at, talkedFor, report });
  }

  async #finish(
    record: PhoneCallRecord,
    { plan, tries }: PhoneCallPapers,
    last: PhoneTry,
  ): Promise<void> {
    const { store, scope, clock, checkNumber, payloads } = this.#options;
    const papers: PhoneCallPapers = { plan, tries: [...tries, last] };
    const now = clock.now();
    const written = {
      ...scope,
      id: record.id,
      contentRef: await this.#write(papers, now),
    };
    const checked = checkNumber(plan.number);
    const yenHundredths = checked.callable ? costOf(checked.rate, last.talkedFor) : 0;
    const { report } = last;
    if (!this.#closed && !report.answered && WORTH_ANOTHER_TRY.includes(report.why)) {
      const callAt = later(now, plan.retryAfterMinutes * MINUTE_MS);
      if (await store.tryAgainAt({ ...written, yenHundredths, callAt })) {
        await payloads.delete(record.contentRef as never);
        return;
      }
    }
    if (report.answered && report.over.result.outcome === "takes_no_ai")
      await store.shopRefusedAi({ ...scope, number: plan.number, shop: plan.card.shop, now });
    const finished = await store.finish({ ...written, yenHundredths, now });
    await payloads.delete((finished ? record.contentRef : written.contentRef) as never);
    await this.#tellAll();
  }

  async #tellAll(): Promise<void> {
    const { store, scope, clock, tell, onFailure } = this.#options;
    try {
      for (const record of await store.listUntold({ ...scope, limit: TOLD_AT_ONCE }))
        if (await tell({ record, papers: await this.#read(record) }))
          await store.markTold({ ...scope, id: record.id, now: clock.now() });
    } catch (error) {
      onFailure(error);
    }
  }

  async #write(papers: PhoneCallPapers, now: string): Promise<string> {
    const { payloads, protector, scope, newId } = this.#options;
    const ref = `phone-call:${newId()}`;
    await payloads.put(
      await protector.protect({
        ...scope,
        ref,
        contentType: "application/json",
        dataClassification: "private",
        plaintext: new TextEncoder().encode(JSON.stringify(papers)),
        createdAt: now,
      }),
    );
    return ref;
  }

  async #read(record: PhoneCallRecord): Promise<PhoneCallPapers> {
    const { payloads, protector, scope } = this.#options;
    const payload = await payloads.get(record.contentRef as never);
    if (!payload) throw new Error("PHONE_CALL_PAPERS_MISSING");
    return JSON.parse(
      new TextDecoder().decode(await protector.unprotect({ ...scope, payload })),
    ) as PhoneCallPapers;
  }
}
