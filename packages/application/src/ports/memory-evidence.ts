import type { StandingRequestConfirmation } from "./standing-request.js";

export interface MemoryEvidenceTurn {
  readonly from: "user" | "himawari";
  readonly text: string;
}

export type MemoryEvidenceQuestion =
  | {
      readonly asks: "meaning";
      readonly ownerMessage: string;
      readonly saidOn: string;
      readonly quote: string;
      readonly himawariBefore: string | null;
      readonly memory: string;
    }
  | {
      readonly asks: "store_file";
      readonly conversation: readonly MemoryEvidenceTurn[];
      readonly fileName: string;
      readonly passage: string | null;
    }
  | {
      readonly asks: "passage";
      readonly fileName: string;
      readonly fileStart: string;
      readonly passage: string;
      readonly memory: string;
    };

export type MemoryEvidenceAnswer = StandingRequestConfirmation;

export interface MemoryEvidenceDecisionPort {
  yesPermille(question: MemoryEvidenceQuestion, signal: AbortSignal): Promise<number>;
}
