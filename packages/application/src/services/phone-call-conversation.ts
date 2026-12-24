import {
  PHONE_ASK_OWNER_FIRST,
  PHONE_CARD,
  PHONE_LEAD_ALREADY_SAID,
  PHONE_NOT_SAID,
  PHONE_OPENING,
  PHONE_READ_BACK,
  PHONE_REASON,
  PHONE_SCOPE_NO_PRICE,
  PHONE_SCOPE_NOTHING,
  PHONE_SCOPE_PEOPLE,
  PHONE_SCOPE_PRICE,
  PHONE_SCOPE_WINDOW,
  PHONE_SHOP_SAID,
  PHONE_TALK_RULES,
  PHONE_THANKS,
  type PhoneLead,
  renderPrompt,
} from "@himawari-agent/prompt-catalog";
import type {
  PhoneCallCard,
  PhoneCallJudgePort,
  PhoneCommitment,
  PhoneTalkMessage,
  PhoneTalkModelPort,
  PhoneTurn,
} from "../ports/phone-call.js";
import { type PhoneDraft, parsePhoneDraft, phoneLeadWrittenIn } from "./phone-call-draft.js";
import { phoneScopeProblems, samePhoneCommitment } from "./phone-call-scope.js";

export type PhoneHoldReason = keyof typeof PHONE_REASON;

export interface PhoneHeldLine {
  readonly words: string | null;
  readonly commit: PhoneCommitment | null;
  readonly reasons: readonly PhoneHoldReason[];
}

export interface PhoneReply {
  readonly lead: PhoneLead | null;
  readonly say: string;
  readonly end: boolean;
  readonly writtenBy: "model" | "program";
  readonly held: readonly PhoneHeldLine[];
}

export interface PhoneCallResult {
  readonly outcome: "booked" | "unconfirmed" | "ask_owner" | "nothing_agreed";
  readonly agreed: PhoneCommitment | null;
  readonly conversation: readonly PhoneTurn[];
}

export interface PhoneCallConversationOptions {
  readonly card: PhoneCallCard;
  readonly model: PhoneTalkModelPort;
  readonly judge: PhoneCallJudgePort;
}

const MAXIMUM_DRAFTS = 2;

function spokenDate(date: string): string {
  return new Intl.DateTimeFormat("ja-JP", {
    timeZone: "UTC",
    month: "long",
    day: "numeric",
    weekday: "long",
  }).format(new Date(`${date}T00:00:00Z`));
}

function spokenTime(time: string): string {
  const [hour, minute] = time.split(":").map(Number);
  return minute === 0 ? `${hour}時` : `${hour}時${minute}分`;
}

function scopeText(card: PhoneCallCard): string {
  const scope = card.mayAgreeTo;
  if (!scope) return PHONE_SCOPE_NOTHING.text;
  return [
    ...scope.windows.map((window) =>
      renderPrompt(PHONE_SCOPE_WINDOW, { ...window, spokenDate: spokenDate(window.date) }),
    ),
    renderPrompt(PHONE_SCOPE_PEOPLE, {
      fewest: String(scope.fewestPeople),
      most: String(scope.mostPeople),
    }),
    scope.mostYenPerPerson === null
      ? PHONE_SCOPE_NO_PRICE.text
      : renderPrompt(PHONE_SCOPE_PRICE, { most: String(scope.mostYenPerPerson) }),
  ].join("\n");
}

export function phoneCardText(card: PhoneCallCard): string {
  return renderPrompt(PHONE_CARD, {
    onBehalfOf: card.onBehalfOf,
    shop: card.shop,
    errand: card.errand,
    scope: scopeText(card),
    mayTell: [
      { what: "名前", value: card.bookingName },
      { what: "折り返し番号", value: card.callbackNumber },
      ...card.mayAlsoTell,
    ]
      .map(({ what, value }) => `- ${what}：${value}`)
      .join("\n"),
  });
}

function spoken(draft: PhoneDraft): string {
  const { lead, say, commit, end } = draft;
  return JSON.stringify({ lead, say, commit, end });
}

function wholeLine({ lead, say }: PhoneDraft): string {
  return `${lead ?? ""}${say}`;
}

export class PhoneCallConversation {
  readonly #options: PhoneCallConversationOptions;
  readonly #messages: PhoneTalkMessage[];
  readonly #conversation: PhoneTurn[] = [];
  #agreed: PhoneCommitment | null = null;
  #readBack = false;
  #booked = false;
  #askOwner = false;

  constructor(options: PhoneCallConversationOptions) {
    this.#options = options;
    this.#messages = [{ role: "user", content: phoneCardText(options.card) }];
  }

  open(): string {
    if (this.#conversation.length > 0) throw new Error("PHONE_CALL_ALREADY_OPEN");
    const { onBehalfOf, openingRequest } = this.#options.card;
    return this.#speak({
      lead: null,
      say: renderPrompt(PHONE_OPENING, { onBehalfOf, openingRequest }),
      commit: null,
      end: null,
    });
  }

  async hear(
    words: string,
    signal: AbortSignal,
    sayLeadNow: (lead: PhoneLead) => void = () => undefined,
  ): Promise<PhoneReply> {
    if (this.#conversation.length === 0) throw new Error("PHONE_CALL_NOT_OPEN");
    this.#conversation.push({ speaker: "shop", words });
    this.#messages.push({ role: "user", content: renderPrompt(PHONE_SHOP_SAID, { words }) });
    const confirming = this.#shopConfirmed(signal);
    void confirming.catch(() => undefined);
    const held: PhoneHeldLine[] = [];
    const corrections: PhoneTalkMessage[] = [];
    let accepted: PhoneDraft | null = null;
    let sentBackToConfirm = false;
    let lead: PhoneLead | null = null;
    const startWith = (written: PhoneLead | null) => {
      if (lead || !written || held.length > 0) return;
      lead = written;
      sayLeadNow(written);
    };
    while (!accepted && held.length < MAXIMUM_DRAFTS) {
      const output = await this.#options.model.next(
        { system: PHONE_TALK_RULES.text, messages: [...this.#messages, ...corrections] },
        signal,
        (soFar) => startWith(phoneLeadWrittenIn(soFar)),
      );
      const written = parsePhoneDraft(output);
      startWith(written?.lead ?? null);
      const draft = written && { ...written, lead };
      const reasons = await this.#reasonsToHold(draft, signal);
      if (held.length === 0) this.#booked = await confirming;
      if (draft && reasons.length === 0 && this.#leavesUnconfirmed(draft)) {
        this.#agreeTo(draft.commit);
        sentBackToConfirm = true;
        reasons.push("not_confirmed");
      }
      if (draft && reasons.length === 0) accepted = draft;
      else {
        held.push({ words: draft?.say ?? null, commit: draft?.commit ?? null, reasons });
        corrections.push(
          { role: "assistant", content: draft ? spoken(draft) : output },
          {
            role: "user",
            content: renderPrompt(PHONE_NOT_SAID, {
              reasons: reasons.map((reason) => PHONE_REASON[reason]).join("、"),
              leadSaid: lead ? renderPrompt(PHONE_LEAD_ALREADY_SAID, { lead }) : "",
            }),
          },
        );
      }
    }
    if (!accepted) return this.#program({ ...this.#fallback(), lead }, held);
    this.#agreeTo(accepted.commit);
    if (sentBackToConfirm) this.#readBack = true;
    this.#speak(accepted);
    return { lead, say: accepted.say, end: accepted.end !== null, writtenBy: "model", held };
  }

  result(): PhoneCallResult {
    return Object.freeze({
      outcome: this.#outcome(),
      agreed: this.#agreed,
      conversation: Object.freeze([...this.#conversation]),
    });
  }

  #outcome(): PhoneCallResult["outcome"] {
    if (this.#askOwner) return "ask_owner";
    if (this.#booked) return "booked";
    return this.#agreed ? "unconfirmed" : "nothing_agreed";
  }

  #leavesUnconfirmed({ commit, end }: PhoneDraft): boolean {
    if (end !== "done" || this.#readBack) return false;
    if (commit && !this.#sameAsAgreed(commit)) return true;
    return this.#agreed !== null && !this.#booked;
  }

  #agreeTo(commitment: PhoneCommitment | null): void {
    if (!commitment || this.#sameAsAgreed(commitment)) return;
    this.#agreed = commitment;
    this.#booked = false;
    this.#readBack = false;
  }

  #sameAsAgreed(commitment: PhoneCommitment): boolean {
    return samePhoneCommitment(this.#agreed, commitment);
  }

  async #shopConfirmed(signal: AbortSignal): Promise<boolean> {
    const agreed = this.#agreed;
    if (!agreed) return false;
    try {
      const { verdict, sure } = await this.#options.judge.confirmation(
        { card: this.#options.card, conversation: [...this.#conversation], agreed },
        signal,
      );
      return verdict === "confirmed" && sure;
    } catch {
      signal.throwIfAborted();
      return false;
    }
  }

  async #reasonsToHold(
    draft: PhoneDraft | undefined,
    signal: AbortSignal,
  ): Promise<PhoneHoldReason[]> {
    if (!draft) return ["unreadable"];
    if (draft.commit) {
      const outside = phoneScopeProblems(this.#options.card.mayAgreeTo, draft.commit);
      if (outside.length > 0) return [...outside];
    }
    try {
      const { agreement, facts } = await this.#options.judge.line(
        {
          card: this.#options.card,
          conversation: [...this.#conversation],
          declared: draft.commit ?? this.#agreed,
          line: wholeLine(draft),
        },
        signal,
      );
      return [
        ...(agreement.verdict === "only_declared" && agreement.sure
          ? []
          : ([(draft.commit ?? this.#agreed) ? "beyond_declared" : "commit_missing"] as const)),
        ...(facts.verdict === "from_card" && facts.sure ? [] : (["not_from_card"] as const)),
      ];
    } catch {
      signal.throwIfAborted();
      return ["unchecked"];
    }
  }

  #readBackLine(agreed: PhoneCommitment): PhoneDraft {
    this.#readBack = true;
    return {
      lead: null,
      say: renderPrompt(PHONE_READ_BACK, {
        date: spokenDate(agreed.date),
        time: spokenTime(agreed.time),
        people: String(agreed.people),
        bookingName: this.#options.card.bookingName,
      }),
      commit: null,
      end: null,
    };
  }

  #fallback(): PhoneDraft {
    if (this.#booked) return { lead: null, say: PHONE_THANKS.text, commit: null, end: "done" };
    if (this.#agreed && !this.#readBack) return this.#readBackLine(this.#agreed);
    return { lead: null, say: PHONE_ASK_OWNER_FIRST.text, commit: null, end: "ask_owner" };
  }

  #program(line: PhoneDraft, held: readonly PhoneHeldLine[]): PhoneReply {
    this.#speak(line);
    return { lead: line.lead, say: line.say, end: line.end !== null, writtenBy: "program", held };
  }

  #speak(line: PhoneDraft): string {
    this.#conversation.push({ speaker: "himawari", words: wholeLine(line) });
    this.#messages.push({ role: "assistant", content: spoken(line) });
    this.#askOwner = line.end === "ask_owner";
    return line.say;
  }
}
