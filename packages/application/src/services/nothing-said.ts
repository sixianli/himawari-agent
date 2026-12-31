export const NOTHING_SAID = "himawari:nothing-said";
export const PASSED_OVER = "himawari:passed-over";
export const CALL_HUNG_UP = "himawari:call-hung-up";

const QUIET_ANSWERS: ReadonlyMap<string, { readonly unshown: true; readonly passedOver?: true }> =
  new Map([
    [NOTHING_SAID, { unshown: true }],
    [CALL_HUNG_UP, { unshown: true }],
    [PASSED_OVER, { unshown: true, passedOver: true }],
  ]);

export function quietAnswer(words: string) {
  return QUIET_ANSWERS.get(words) ?? {};
}
