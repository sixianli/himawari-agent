import {
  PHONE_ASK_OWNER_FIRST,
  PHONE_BACK_AGAIN,
  PHONE_CARD,
  PHONE_CUT_OFF,
  PHONE_LEAD_ALREADY_SAID,
  PHONE_NO_ANSWER,
  PHONE_NOT_SAID,
  PHONE_ONE_MOMENT,
  PHONE_OPENING,
  PHONE_OWNER_COMES,
  PHONE_OWNER_SAID_NO,
  PHONE_OWNER_SAID_YES,
  PHONE_OWNER_TALKED,
  PHONE_OWNER_WROTE,
  PHONE_READ_BACK,
  PHONE_REASON,
  PHONE_SAY_AGAIN,
  PHONE_SCOPE_NO_PRICE,
  PHONE_SCOPE_NOTHING,
  PHONE_SCOPE_PEOPLE,
  PHONE_SCOPE_PRICE,
  PHONE_SCOPE_WINDOW,
  PHONE_SHOP_SAID,
  PHONE_STILL_THERE,
  PHONE_TALK_RULES,
  PHONE_THANKS,
  type PhoneLead,
  renderPrompt,
} from "@himawari-agent/prompt-catalog";
import type {
  PhoneCallCard,
  PhoneCallJudgePort,
  PhoneCommitment,
  PhoneOwnerQuestion,
  PhoneTalkMessage,
  PhoneTalkModelPort,
  PhoneTurn,
} from "../ports/phone-call.js";
import {
  type PhoneDraft,
  type PhoneEnding,
  parsePhoneDraft,
  phoneLeadWrittenIn,
} from "./phone-call-draft.js";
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
  readonly askOwner: PhoneOwnerQuestion | null;
}

export interface PhonePreparedReply {
  readonly reply: PhoneReply;
  said(): void;
}

export interface PhoneCallResult {
  readonly outcome:
    | "booked"
    | "unconfirmed"
    | "ask_owner"
    | "takes_no_ai"
    | "nothing_agreed"
    | "owner_took_over";
  readonly agreed: PhoneCommitment | null;
  readonly conversation: readonly PhoneTurn[];
}

export interface PhoneCallConversationOptions {
  readonly card: PhoneCallCard;
  readonly model: PhoneTalkModelPort;
  readonly judge: PhoneCallJudgePort;
  readonly ownerIsWatching?: () => boolean;
}

const MAXIMUM_DRAFTS = 2;
const WRITTEN_BY_OWNER = "用户在通话中打的字";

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
  const { lead, say, commit, offer, end } = draft;
  return JSON.stringify({ lead, say, commit, offer, end });
}

function wholeLine({ lead, say }: PhoneDraft): string {
  return `${lead ?? ""}${say}`;
}

export class PhoneCallConversation {
  readonly #options: PhoneCallConversationOptions;
  #messages: PhoneTalkMessage[];
  #conversation: PhoneTurn[] = [];
  #cutOffAfter: string | null = null;
  #agreed: PhoneCommitment | null = null;
  #ownerAnswered: readonly { readonly offer: PhoneCommitment; readonly yes: boolean }[] = [];
  #readBack = false;
  #booked = false;
  #endedWith: PhoneEnding | null = null;
  #notes: readonly string[] = [];
  #ownerTalks = false;

  constructor(options: PhoneCallConversationOptions) {
    this.#options = options;
    this.#messages = [{ role: "user", content: phoneCardText(options.card) }];
  }

  open(greeting = ""): string {
    if (this.#conversation.length > 0) throw new Error("PHONE_CALL_ALREADY_OPEN");
    if (greeting) this.#shopSaid(greeting);
    const { onBehalfOf, openingRequest } = this.#options.card;
    return this.#speak({
      lead: null,
      say: renderPrompt(PHONE_OPENING, { onBehalfOf, openingRequest }),
      commit: null,
      offer: null,
      end: null,
    });
  }

  async prepare(
    words: string,
    signal: AbortSignal,
    sayLeadNow?: (lead: PhoneLead) => void,
  ): Promise<PhonePreparedReply> {
    const turnsBefore = this.#conversation.length;
    const ahead = this.#copy();
    const reply = await ahead.hear(words, signal, sayLeadNow);
    return {
      reply,
      said: () => {
        if (this.#conversation.length !== turnsBefore) throw new Error("PHONE_REPLY_OUTDATED");
        this.#become(ahead);
      },
    };
  }

  async hear(
    words: string,
    signal: AbortSignal,
    sayLeadNow: (lead: PhoneLead) => void = () => undefined,
  ): Promise<PhoneReply> {
    if (this.#conversation.length === 0) throw new Error("PHONE_CALL_NOT_OPEN");
    if (words) this.#shopSaid(words);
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
    const line = accepted ?? { ...this.#fallback(held.at(-1)?.commit ?? null), lead };
    if (this.#mayAskOwner(line)) return this.#askOwner(line.offer, lead, held);
    if (!accepted) return this.#program(line, held);
    this.#agreeTo(accepted.commit);
    if (sentBackToConfirm) this.#readBack = true;
    this.#speak(accepted);
    return {
      lead,
      say: accepted.say,
      end: accepted.end !== null,
      writtenBy: "model",
      held,
      askOwner: null,
    };
  }

  ownerAnswered(offer: PhoneCommitment, yes: boolean): void {
    this.#ownerAnswered = [...this.#ownerAnswered, { offer, yes }];
    this.#messages.push({
      role: "user",
      content: yes
        ? renderPrompt(PHONE_OWNER_SAID_YES, { offer: JSON.stringify(offer) })
        : PHONE_OWNER_SAID_NO.text,
    });
  }

  ownerWrote(note: string): void {
    this.#notes = [...this.#notes, note];
    this.#conversation.push({ speaker: "owner_note", words: note });
    this.#messages.push({ role: "user", content: renderPrompt(PHONE_OWNER_WROTE, { note }) });
  }

  ownerComes(words: string): string {
    if (words) this.#shopSaid(words);
    this.#ownerTalks = true;
    return this.#sayFixed(PHONE_OWNER_COMES.text);
  }

  overheard(words: string): void {
    this.#shopSaid(words);
  }

  backAgain(): string {
    this.#ownerTalks = false;
    this.#messages.push({ role: "user", content: PHONE_OWNER_TALKED.text });
    return this.#sayFixed(PHONE_BACK_AGAIN.text);
  }

  askAgain(words: string): string {
    this.#shopSaid(words);
    return this.#sayFixed(PHONE_SAY_AGAIN.text);
  }

  stillThere(): string {
    this.#messages.push({ role: "user", content: PHONE_NO_ANSWER.text });
    return this.#sayFixed(PHONE_STILL_THERE.text);
  }

  leaveToOwner(words: string, lead: PhoneLead | null = null): string {
    if (words) this.#shopSaid(words);
    return this.#speak({
      lead,
      say: PHONE_ASK_OWNER_FIRST.text,
      commit: null,
      offer: null,
      end: "ask_owner",
    });
  }

  async lastWords(words: string, signal: AbortSignal): Promise<void> {
    this.#shopSaid(words);
    this.#booked = await this.#shopConfirmed(signal);
  }

  saidOnlyLead(words: string, lead: PhoneLead, heard: string): void {
    this.#shopSaid(words);
    this.#speak({ lead, say: "", commit: null, offer: null, end: null });
    this.cutOff(heard);
  }

  cutOff(heard: string): void {
    const last = this.#conversation.at(-1);
    if (last?.speaker !== "himawari") throw new Error("PHONE_NOTHING_TO_CUT_OFF");
    this.#conversation[this.#conversation.length - 1] = { speaker: "himawari", words: heard };
    this.#cutOffAfter = heard;
    this.#readBack = false;
    this.#endedWith = null;
  }

  result(): PhoneCallResult {
    return Object.freeze({
      outcome: this.#outcome(),
      agreed: this.#agreed,
      conversation: Object.freeze([...this.#conversation]),
    });
  }

  #copy(): PhoneCallConversation {
    const copy = new PhoneCallConversation(this.#options);
    copy.#become(this);
    return copy;
  }

  #become(other: PhoneCallConversation): void {
    this.#messages = [...other.#messages];
    this.#conversation = [...other.#conversation];
    this.#cutOffAfter = other.#cutOffAfter;
    this.#agreed = other.#agreed;
    this.#ownerAnswered = other.#ownerAnswered;
    this.#readBack = other.#readBack;
    this.#booked = other.#booked;
    this.#endedWith = other.#endedWith;
    this.#notes = other.#notes;
    this.#ownerTalks = other.#ownerTalks;
  }

  #judged(): { readonly card: PhoneCallCard; readonly conversation: readonly PhoneTurn[] } {
    const { card } = this.#options;
    const written = this.#notes.map((value) => ({ what: WRITTEN_BY_OWNER, value }));
    return {
      card: { ...card, mayAlsoTell: [...card.mayAlsoTell, ...written] },
      conversation: this.#conversation.filter(({ speaker }) => speaker !== "owner_note"),
    };
  }

  #shopSaid(words: string): void {
    const said = renderPrompt(PHONE_SHOP_SAID, { words });
    const cutOff = this.#cutOffAfter;
    this.#cutOffAfter = null;
    this.#conversation.push({ speaker: "shop", words });
    this.#messages.push({
      role: "user",
      content:
        cutOff === null ? said : `${renderPrompt(PHONE_CUT_OFF, { heard: cutOff })}\n${said}`,
    });
  }

  #outcome(): PhoneCallResult["outcome"] {
    if (this.#endedWith === "ask_owner") return "ask_owner";
    if (this.#endedWith === "no_ai") return "takes_no_ai";
    if (this.#ownerTalks) return "owner_took_over";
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
        { ...this.#judged(), agreed },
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
      const outside = this.#outside(draft.commit);
      if (outside.length > 0) return [...outside];
    }
    try {
      const { agreement, facts } = await this.#options.judge.line(
        {
          ...this.#judged(),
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

  #outside(commitment: PhoneCommitment) {
    const ownerAgrees = this.#ownerAnswered.some(
      ({ offer, yes }) => yes && samePhoneCommitment(offer, commitment),
    );
    return ownerAgrees ? [] : phoneScopeProblems(this.#options.card.mayAgreeTo, commitment);
  }

  #mayAskOwner(line: PhoneDraft): line is PhoneDraft & { readonly offer: PhoneCommitment } {
    const { offer, end } = line;
    if (end !== "ask_owner" || !offer) return false;
    if (this.#ownerAnswered.some((one) => samePhoneCommitment(one.offer, offer))) return false;
    return this.#options.ownerIsWatching?.() ?? false;
  }

  #askOwner(
    offer: PhoneCommitment,
    lead: PhoneLead | null,
    held: readonly PhoneHeldLine[],
  ): PhoneReply {
    const shopSaid = this.#conversation.findLast(({ speaker }) => speaker === "shop")?.words ?? "";
    const line = { lead, say: PHONE_ONE_MOMENT.text, commit: null, offer: null, end: null };
    return { ...this.#program(line, held), askOwner: { offer, shopSaid } };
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
      offer: null,
      end: null,
    };
  }

  #fallback(refused: PhoneCommitment | null): PhoneDraft {
    const line = { lead: null, commit: null, offer: null };
    if (this.#booked) return { ...line, say: PHONE_THANKS.text, end: "done" };
    if (this.#agreed && !this.#readBack) return this.#readBackLine(this.#agreed);
    const offer = refused && this.#outside(refused).length > 0 ? refused : null;
    return { ...line, say: PHONE_ASK_OWNER_FIRST.text, offer, end: "ask_owner" };
  }

  #program(line: PhoneDraft, held: readonly PhoneHeldLine[]): PhoneReply {
    this.#speak(line);
    return {
      lead: line.lead,
      say: line.say,
      end: line.end !== null,
      writtenBy: "program",
      held,
      askOwner: null,
    };
  }

  #sayFixed(say: string): string {
    return this.#speak({ lead: null, say, commit: null, offer: null, end: null });
  }

  #speak(line: PhoneDraft): string {
    this.#conversation.push({ speaker: "himawari", words: wholeLine(line) });
    this.#messages.push({ role: "assistant", content: spoken(line) });
    this.#endedWith = line.end;
    return line.say;
  }
}
