import type { OwnerRuleScope } from "../ports/owner-rules.js";
import type { PhoneCallCard, PhoneCallWindow, PhoneTurn } from "../ports/phone-call.js";
import type {
  PhoneCallRecord,
  PhoneCallStorePort,
  PhoneCardRecord,
  PhoneShopRefusingAi,
  PhoneYen,
} from "../ports/phone-call-records.js";
import type { ClockPort } from "../ports/system.js";
import type { PhoneCallPaperStore } from "./phone-call-papers.js";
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

export interface PhoneCallDraft {
  readonly plan: PhoneCallPlan;
  readonly requestMeaning: string;
  readonly callAtReason: string | null;
}

export interface PhoneCallDraftFile {
  readonly id: string;
  readonly revision: number;
  readonly draft: PhoneCallDraft;
}

export interface PhoneCallDraftChange {
  readonly windows: readonly PhoneCallWindow[] | null;
  readonly mostYenPerPerson: number | null;
  readonly alsoTell: readonly string[];
  readonly callAt: string | null;
  readonly triesAllowed: number;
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

export type PhoneMessageOutcome =
  | "left_message"
  | "no_message"
  | "not_written"
  | "voice_used_up"
  | "interrupted";

export interface PhoneMessage {
  readonly number: string | null;
  readonly shop: string | null;
  readonly earlierCallId: string | null;
  readonly talkedFor: number;
  readonly outcome: PhoneMessageOutcome | null;
  readonly said: readonly PhoneTurn[];
}

export interface PhonePlacedFile {
  readonly record: PhoneCallRecord;
  readonly papers: PhoneCallPapers;
}

export interface PhoneMessageFile {
  readonly record: PhoneCallRecord;
  readonly message: PhoneMessage;
}

export type PhoneCallFile = PhonePlacedFile | PhoneMessageFile;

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

export interface PhoneDeskState extends PhoneYen {
  readonly paused: boolean;
  readonly mostYenAMonth: number;
  readonly shopsRefusingAi: readonly PhoneShopRefusingAi[];
}

export interface PhoneCallDeskOptions {
  readonly scope: OwnerRuleScope;
  readonly store: PhoneCallStorePort;
  readonly papers: PhoneCallPaperStore;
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
  readonly remembersRefusals?: boolean;
  readonly tell: (file: PhoneCallFile) => Promise<boolean>;
  readonly onFailure: (error: unknown) => void;
}

const MINUTE_MS = 60_000;
const LONGEST_TIMER_MS = 2 ** 31 - 1;
const CARD_KEPT_MS = 7 * 24 * 60 * MINUTE_MS;
const CARDS_CLEARED_AT_ONCE = 100;
const TOLD_AT_ONCE = 50;
const WORTH_ANOTHER_TRY: readonly string[] = ["busy", "no_answer", "not_ready", "failed"];

function costOf(rate: PhoneNumberRate, seconds: number): number {
  return Math.ceil(seconds / rate.everySeconds) * rate.yenHundredths;
}

function later(at: string, milliseconds: number): string {
  return new Date(Date.parse(at) + milliseconds).toISOString();
}

export function changedPhoneCallDraft(
  { plan, requestMeaning, callAtReason }: PhoneCallDraft,
  change: PhoneCallDraftChange,
): PhoneCallDraft | null {
  const { card } = plan;
  const scope = card.mayAgreeTo;
  if ((scope === null) !== (change.windows === null)) return null;
  const windows = change.windows ?? [];
  const dates = new Set(scope?.windows.map(({ date }) => date));
  if (
    (scope && windows.length === 0) ||
    windows.some(({ date, earliest, latest }) => !dates.has(date) || latest < earliest)
  )
    return null;
  return {
    plan: {
      ...plan,
      card: {
        ...card,
        mayAgreeTo: scope && { ...scope, windows, mostYenPerPerson: change.mostYenPerPerson },
        mayAlsoTell: card.mayAlsoTell.filter(({ what }) => change.alsoTell.includes(what)),
      },
      callAt: change.callAt,
      triesAllowed: change.triesAllowed,
    },
    requestMeaning,
    callAtReason: change.callAt === plan.callAt ? callAtReason : null,
  };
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
    const { spentHundredths, heldHundredths } = await store.yenHundredthsBetween({
      ...scope,
      ...month(plan.callAt ?? clock.now()),
    });
    const used = spentHundredths + heldHundredths;
    const mostYen = settings.mostYenAMonth ?? limits.mostYenAMonth;
    return {
      kind: "ready",
      plan: { ...plan, number: checked.number },
      mostYenHundredths,
      month: { yenHundredths: used, mostYen },
      overMonth: used + mostYenHundredths > mostYen * 100,
    };
  }

  async keepCard(
    id: string,
    draft: PhoneCallDraft,
    askedUntil: string,
  ): Promise<PhoneCallDraftFile> {
    const { store, scope, clock, papers } = this.#options;
    await this.#clearOldCards();
    const contentRef = await papers.write(draft, clock.now());
    const kept = await store.keepCard({ ...scope, id, contentRef, askedUntil });
    if (kept.contentRef !== contentRef) await papers.forget(contentRef);
    return this.#draftFile(kept);
  }

  async card(id: string): Promise<PhoneCallDraftFile | undefined> {
    const { store, scope } = this.#options;
    const kept = await store.card({ ...scope, id });
    return kept && this.#draftFile(kept);
  }

  async changeCard(
    { id, revision }: Pick<PhoneCallDraftFile, "id" | "revision">,
    draft: PhoneCallDraft,
  ): Promise<PhoneCallDraftFile | undefined> {
    const { store, scope, clock, papers } = this.#options;
    const before = await store.card({ ...scope, id });
    if (before?.revision !== revision) return undefined;
    const contentRef = await papers.write(draft, clock.now());
    const changed = await store.changeCard({ ...scope, id, revision, contentRef });
    await papers.forget(changed ? before.contentRef : contentRef);
    return changed && this.#draftFile(changed);
  }

  async place(
    plan: PhoneCallPlan,
    threadId: string | null,
    id: string = this.#options.newId(),
  ): Promise<PhoneCallRecord> {
    const { store, scope, clock, checkNumber, limits, papers } = this.#options;
    const already = await store.read({ ...scope, id });
    if (already) {
      await this.#dropCard(id);
      return already;
    }
    const checked = checkNumber(plan.number);
    if (!checked.callable) throw new Error("PHONE_NUMBER_NOT_CALLABLE");
    const now = clock.now();
    const callAt = plan.callAt !== null && plan.callAt > now ? plan.callAt : now;
    const record = await store.add({
      ...scope,
      id,
      threadId,
      direction: "placed",
      number: checked.number,
      contentRef: await papers.write(
        { plan: { ...plan, number: checked.number }, tries: [] } satisfies PhoneCallPapers,
        now,
      ),
      progress: { kind: "waiting", callAt },
      triesAllowed: plan.triesAllowed,
      heldYenHundredths: costOf(checked.rate, limits.mostMinutesACall * 60),
      now,
    });
    await this.#dropCard(id);
    this.#look();
    return record;
  }

  async open(): Promise<void> {
    this.#closed = false;
    const { store, scope, clock } = this.#options;
    for (const record of await store.listRunning(scope)) {
      if (record.direction !== "placed") continue;
      const papers = await this.#read(record);
      const at = record.progress.kind === "calling" ? record.progress.since : clock.now();
      await this.#finish(record, papers, {
        at,
        talkedFor: 0,
        report: { answered: false, why: "interrupted" },
      });
    }
    await this.tellAll();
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
    return record && this.#fileOf(record);
  }

  async files(
    before: string | null,
    limit: number,
  ): Promise<{ readonly files: readonly PhoneCallFile[]; readonly more: string | null }> {
    const { store, scope } = this.#options;
    const after = before === null ? null : await store.read({ ...scope, id: before });
    if (after === undefined) return { files: [], more: null };
    const found = await store.list({ ...scope, before: after, limit: limit + 1 });
    const shown = found.slice(0, limit);
    return {
      files: await Promise.all(shown.map((record) => this.#fileOf(record))),
      more: found.length > limit ? (shown.at(-1)?.id ?? null) : null,
    };
  }

  async state(): Promise<PhoneDeskState> {
    const { store, scope, clock, month, limits } = this.#options;
    const [{ pausedAt, mostYenAMonth }, spent, shopsRefusingAi] = await Promise.all([
      store.settings(scope),
      store.yenHundredthsBetween({ ...scope, ...month(clock.now()) }),
      store.listRefusals(scope),
    ]);
    return {
      paused: pausedAt !== null,
      ...spent,
      mostYenAMonth: mostYenAMonth ?? limits.mostYenAMonth,
      shopsRefusingAi,
    };
  }

  async setPaused(paused: boolean): Promise<void> {
    const { store, scope, clock } = this.#options;
    await store.setPaused({ ...scope, paused, now: clock.now() });
  }

  async setMostYenAMonth(mostYenAMonth: number): Promise<void> {
    const { store, scope } = this.#options;
    await store.setMostYenAMonth({ ...scope, mostYenAMonth });
  }

  async allowShop(number: string): Promise<void> {
    const { store, scope } = this.#options;
    await store.forgetRefusal({ ...scope, number });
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
    const { store, scope, clock, checkNumber, papers, remembersRefusals = true } = this.#options;
    const written: PhoneCallPapers = { plan, tries: [...tries, last] };
    const now = clock.now();
    const ending = {
      ...scope,
      id: record.id,
      contentRef: await papers.write(written, now),
    };
    const checked = checkNumber(plan.number);
    const yenHundredths = checked.callable ? costOf(checked.rate, last.talkedFor) : 0;
    const { report } = last;
    if (!this.#closed && !report.answered && WORTH_ANOTHER_TRY.includes(report.why)) {
      const callAt = later(now, plan.retryAfterMinutes * MINUTE_MS);
      if (await store.tryAgainAt({ ...ending, yenHundredths, callAt })) {
        await papers.forget(record.contentRef);
        return;
      }
    }
    if (remembersRefusals && report.answered && report.over.result.outcome === "takes_no_ai")
      await store.shopRefusedAi({ ...scope, number: plan.number, shop: plan.card.shop, now });
    const finished = await store.finish({ ...ending, yenHundredths, now });
    await papers.forget(finished ? record.contentRef : ending.contentRef);
    await this.tellAll();
  }

  async tellAll(): Promise<void> {
    const { store, scope, clock, tell, onFailure } = this.#options;
    try {
      for (const record of await store.listUntold({ ...scope, limit: TOLD_AT_ONCE }))
        if (await tell(await this.#fileOf(record)))
          await store.markTold({ ...scope, id: record.id, now: clock.now() });
    } catch (error) {
      onFailure(error);
    }
  }

  async #clearOldCards(): Promise<void> {
    const { store, scope, clock } = this.#options;
    const before = later(clock.now(), -CARD_KEPT_MS);
    for (const { id } of await store.listCardsAskedUntil({
      ...scope,
      before,
      limit: CARDS_CLEARED_AT_ONCE,
    }))
      await this.#dropCard(id);
  }

  async #dropCard(id: string): Promise<void> {
    const { store, scope, papers } = this.#options;
    const dropped = await store.dropCard({ ...scope, id });
    if (dropped) await papers.forget(dropped.contentRef);
  }

  async #draftFile({ id, revision, contentRef }: PhoneCardRecord): Promise<PhoneCallDraftFile> {
    return { id, revision, draft: await this.#options.papers.read<PhoneCallDraft>(contentRef) };
  }

  #read({ contentRef }: PhoneCallRecord): Promise<PhoneCallPapers> {
    return this.#options.papers.read(contentRef);
  }

  async #fileOf(record: PhoneCallRecord): Promise<PhoneCallFile> {
    return record.direction === "placed"
      ? { record, papers: await this.#read(record) }
      : { record, message: await this.#options.papers.read(record.contentRef) };
  }
}
