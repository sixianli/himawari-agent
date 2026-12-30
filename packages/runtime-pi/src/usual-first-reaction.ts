const KEPT = 20;
const ENOUGH = 5;

const atShare = (sorted: readonly number[], share: number): number =>
  sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * share))] ?? 0;

export class UsualFirstReaction {
  readonly #recent = new Map<string, number[]>();

  heard(modelRef: string, afterMs: number): void {
    this.#recent.set(modelRef, [...(this.#recent.get(modelRef) ?? []), afterMs].slice(-KEPT));
  }

  askAgainAfterMs(
    modelRef: string,
    limits: { readonly otherRouteAfterMs: number; readonly noAnswerAfterMs: number },
  ): number {
    const sorted = [...(this.#recent.get(modelRef) ?? [])].sort((left, right) => left - right);
    if (sorted.length < ENOUGH) return limits.otherRouteAfterMs;
    const unusual = atShare(sorted, 0.9);
    const stillInTime = limits.noAnswerAfterMs - atShare(sorted, 0.5);
    return Math.max(limits.otherRouteAfterMs, Math.min(unusual, stillInTime));
  }
}
