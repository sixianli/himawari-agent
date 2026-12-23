import type { MailAllowanceStorePort } from "../ports/mail-allowance.js";
import type { OwnerRuleScope } from "../ports/owner-rules.js";
import type { ClockPort } from "../ports/system.js";

const BILLED_MAIL_BYTES = 2_000_000;

export type MailAllowanceRefusal =
  | { readonly kind: "used_up"; readonly free: number; readonly again: string }
  | { readonly kind: "price_unknown" };

export type MailAllowanceAnswer =
  | { readonly kind: "reserved"; readonly mails: number }
  | MailAllowanceRefusal;

export function billedMails(recipients: number, bytes: number): number {
  return recipients * Math.max(1, Math.ceil(bytes / BILLED_MAIL_BYTES));
}

function monthOf(now: string): string {
  return now.slice(0, 7);
}

function nextMonth(now: string): string {
  const at = new Date(now);
  return new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth() + 1, 1)).toISOString();
}

export class MailAllowance {
  readonly #options: {
    readonly store: MailAllowanceStorePort;
    readonly clock: ClockPort;
    readonly readFreeMails: (signal: AbortSignal) => Promise<number | undefined>;
  };

  constructor(options: {
    readonly store: MailAllowanceStorePort;
    readonly clock: ClockPort;
    readonly readFreeMails: (signal: AbortSignal) => Promise<number | undefined>;
  }) {
    this.#options = options;
  }

  async #free(month: string, now: string, signal: AbortSignal): Promise<number | undefined> {
    const { store, readFreeMails } = this.#options;
    const read = await readFreeMails(signal);
    if (read !== undefined) await store.rememberFree({ month, free: read, now });
    return read ?? store.freeIn({ month });
  }

  async refusal(input: {
    readonly recipients: number;
    readonly bytes: number;
    readonly signal: AbortSignal;
  }): Promise<MailAllowanceRefusal | undefined> {
    const now = this.#options.clock.now();
    const month = monthOf(now);
    const free = await this.#free(month, now, input.signal);
    if (free === undefined) return { kind: "price_unknown" };
    const used = await this.#options.store.used({ month });
    return used + billedMails(input.recipients, input.bytes) > free
      ? { kind: "used_up", free, again: nextMonth(now) }
      : undefined;
  }

  async reserve(
    input: OwnerRuleScope & {
      readonly id: string;
      readonly recipients: number;
      readonly bytes: number;
      readonly signal: AbortSignal;
    },
  ): Promise<MailAllowanceAnswer> {
    const now = this.#options.clock.now();
    const month = monthOf(now);
    const free = await this.#free(month, now, input.signal);
    if (free === undefined) return { kind: "price_unknown" };
    const mails = billedMails(input.recipients, input.bytes);
    const reserved = await this.#options.store.reserve({
      ownerId: input.ownerId,
      agentId: input.agentId,
      id: input.id,
      month,
      mails,
      free,
      now,
    });
    return reserved
      ? { kind: "reserved", mails }
      : { kind: "used_up", free, again: nextMonth(now) };
  }

  release(id: string): Promise<void> {
    return this.#options.store.release({ id });
  }
}
