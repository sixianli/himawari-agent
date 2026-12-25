export const OWNER_INTENT_VERDICTS = Object.freeze(["explicit", "not_explicit", "unsure"] as const);
export type OwnerIntentVerdict = (typeof OWNER_INTENT_VERDICTS)[number];

export const OUTSIDE_EFFECT_VERDICTS = Object.freeze(["none", "some"] as const);
export type OutsideEffectVerdict = (typeof OUTSIDE_EFFECT_VERDICTS)[number];

export interface OutsideEffectAnswer {
  readonly verdict: OutsideEffectVerdict;
  readonly confidence: number;
}

export interface OwnerIntentCheckRequest {
  readonly now: string;
  readonly ownerWords: readonly string[];
  readonly action: {
    readonly tool: string;
    readonly capabilityRef: string;
    readonly operation: string;
    readonly parameters: unknown;
    readonly outsideEffectUnknown?: true;
    readonly usesSignIn?: true;
  };
}

export interface OwnerIntentCheckPort {
  check(request: OwnerIntentCheckRequest, signal?: AbortSignal): Promise<unknown>;
}

export interface OwnerIntentAnswer {
  readonly verdict: OwnerIntentVerdict;
  readonly confidence: number;
  readonly quote: string | null;
  readonly outsideEffect?: OutsideEffectAnswer;
}
