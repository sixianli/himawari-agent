export type StandingRequestChange = "add" | "replace" | "withdraw";

export interface StandingRequestQuestion {
  readonly change: StandingRequestChange;
  readonly ownerMessage: string;
  readonly quote: string;
  readonly himawariBefore: string | null;
  readonly rule: string | null;
  readonly existing: string | null;
}

export type StandingRequestConfirmation = "confirmed" | "not_confirmed" | "unanswered";
