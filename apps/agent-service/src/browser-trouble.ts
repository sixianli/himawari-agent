export interface BrowserSightReport {
  readonly phase: string;
  readonly why?: string;
  readonly attempt?: number;
  readonly ms?: number;
  readonly openedMs?: number;
  readonly driver?: string | null;
  readonly restarted?: boolean;
}

export interface BrowserTrouble {
  readonly event: "browser.trouble";
  readonly kind: "slow" | "unanswered" | "failed" | "stopped" | "broke";
  readonly why?: string;
  readonly ms?: number;
}

const RIGHT_TO_FAIL = new Set(["not_allowed", "no_such_site"]);

export function browserTrouble(
  state: BrowserSightReport,
  blankLimitMs: number,
): BrowserTrouble | null {
  const { phase, why, ms } = state;
  const event = "browser.trouble" as const;
  const facts = { ...(why ? { why } : {}), ...(ms === undefined ? {} : { ms }) };
  if (state.restarted || why === "stopped") return { event, kind: "stopped", ...facts };
  if (phase === "unanswered") return { event, kind: "unanswered", ...facts };
  if (phase === "failed")
    return why && RIGHT_TO_FAIL.has(why) ? null : { event, kind: "failed", ...facts };
  if (state.openedMs !== undefined && state.openedMs > blankLimitMs)
    return { event, kind: "slow", ms: state.openedMs };
  return null;
}

export function onceEach(
  blankLimitMs: number,
  tell: (trouble: BrowserTrouble) => void,
): (state: BrowserSightReport) => void {
  let told = "";
  return (state) => {
    const trouble = browserTrouble(state, blankLimitMs);
    const now = trouble ? JSON.stringify(trouble) : "";
    if (trouble && now !== told) tell(trouble);
    told = now;
  };
}
