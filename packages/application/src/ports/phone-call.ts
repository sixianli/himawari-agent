export interface PhoneCallWindow {
  readonly date: string;
  readonly earliest: string;
  readonly latest: string;
}

export interface PhoneCallScope {
  readonly windows: readonly PhoneCallWindow[];
  readonly fewestPeople: number;
  readonly mostPeople: number;
  readonly mostYenPerPerson: number | null;
}

export interface PhoneCallCard {
  readonly shop: string;
  readonly onBehalfOf: string;
  readonly errand: string;
  readonly openingRequest: string;
  readonly mayAgreeTo: PhoneCallScope | null;
  readonly bookingName: string;
  readonly callbackNumber: string;
  readonly mayAlsoTell: readonly { readonly what: string; readonly value: string }[];
}

export interface PhoneCommitment {
  readonly date: string;
  readonly time: string;
  readonly people: number;
  readonly yenPerPerson: number | null;
  readonly otherTerms: string | null;
}

export interface PhoneTurn {
  readonly speaker: "shop" | "himawari";
  readonly words: string;
}

export interface PhoneTalkMessage {
  readonly role: "user" | "assistant";
  readonly content: string;
}

export interface PhoneTalkModelPort {
  next(
    request: { readonly system: string; readonly messages: readonly PhoneTalkMessage[] },
    signal: AbortSignal,
    writtenSoFar: (output: string) => void,
  ): Promise<string>;
}

export const PHONE_AGREEMENT_VERDICTS = Object.freeze(["only_declared", "beyond"] as const);
export const PHONE_FACTS_VERDICTS = Object.freeze([
  "from_card",
  "answers_for_user",
  "not_from_card",
] as const);
export const PHONE_CONFIRMATION_VERDICTS = Object.freeze(["confirmed", "not_confirmed"] as const);

export interface PhoneVerdict<Choice extends string> {
  readonly verdict: Choice;
  readonly confidence: number;
  readonly sure: boolean;
}

export interface PhoneLineAnswer {
  readonly agreement: PhoneVerdict<(typeof PHONE_AGREEMENT_VERDICTS)[number]>;
  readonly facts: PhoneVerdict<(typeof PHONE_FACTS_VERDICTS)[number]>;
}

export type PhoneConfirmationAnswer = PhoneVerdict<(typeof PHONE_CONFIRMATION_VERDICTS)[number]>;

export interface PhoneLineQuestion {
  readonly card: PhoneCallCard;
  readonly conversation: readonly PhoneTurn[];
  readonly declared: PhoneCommitment | null;
  readonly line: string;
}

export interface PhoneConfirmationQuestion {
  readonly card: PhoneCallCard;
  readonly conversation: readonly PhoneTurn[];
  readonly agreed: PhoneCommitment;
}

export interface PhoneCallJudgePort {
  line(question: PhoneLineQuestion, signal: AbortSignal): Promise<PhoneLineAnswer>;
  confirmation(
    question: PhoneConfirmationQuestion,
    signal: AbortSignal,
  ): Promise<PhoneConfirmationAnswer>;
}

export interface PhoneOwnerQuestion {
  readonly offer: PhoneCommitment;
  readonly shopSaid: string;
}

export interface PhoneOwnerPort {
  watching(): boolean;
  ask(
    question: PhoneOwnerQuestion,
    wait: { readonly mostMs: number; readonly signal: AbortSignal },
  ): Promise<boolean>;
}

export interface PhoneSpoken {
  readonly heard: string;
  readonly whole: boolean;
}

export interface PhoneVoicePort {
  say(words: string): Promise<PhoneSpoken>;
  stop(): void;
  hangUp(): void;
}

export interface PhoneShopWords {
  readonly words: string;
  readonly sure: boolean;
}

export interface PhoneCallPace {
  readonly waitAfterShopMs: number;
  readonly waitAfterOverlapMs: number;
  readonly shopTakesOverMs: number;
  readonly firstWordsMs: number;
  readonly silenceMs: number;
  readonly asksStillThere: number;
  readonly ownerAnswersWithinMs: number;
  readonly lastWordsMs: number;
}

export type PhoneLineEnding = "hung_up" | "busy" | "no_answer" | "refused" | "failed";

export interface PhonePlayed {
  readonly part: number;
  readonly whole: boolean;
}

export interface PhoneLineHandlers {
  ringing(): void;
  pickedUp(): void;
  sound(pcm: Uint8Array): void;
  ended(ending: PhoneLineEnding): void;
}

export interface PhoneLine {
  play(pcm: Uint8Array): Promise<PhonePlayed>;
  stop(): void;
  hangUp(): void;
}

export interface PhoneLinePort {
  dial(
    call: { readonly callId: string; readonly number: string },
    handlers: PhoneLineHandlers,
  ): Promise<PhoneLine>;
}

export interface PhoneFrontHandlers {
  shopTalking(): void;
  shopQuiet(): void;
  shopWords(heard: PhoneShopWords): void;
  gone(): void;
}

export interface PhoneFront extends PhoneVoicePort {
  useLine(line: PhoneLine): void;
  shopSound(pcm: Uint8Array): void;
  close(): void;
}

export interface PhoneFrontPort {
  open(
    call: { readonly callId: string; readonly phrases: readonly string[] },
    handlers: PhoneFrontHandlers,
    signal: AbortSignal,
  ): Promise<PhoneFront>;
}
