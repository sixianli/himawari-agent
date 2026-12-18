import type {
  OwnerTimeZoneChange,
  OwnerTimeZoneReader,
  OwnerTimeZoneScope,
  OwnerTimeZoneStorePort,
} from "../ports/owner-time-zones.js";

const UNKNOWN_TIME_ZONE = "UTC";

export interface OwnerTimeZoneMove {
  readonly from: string | null;
  readonly to: string;
  readonly deviceId: string | null;
  readonly effectiveFrom: string;
}

function instantOf(value: string | number): number {
  return typeof value === "number" ? value : Date.parse(value);
}

export function supportedTimeZone(value: unknown): value is string {
  if (typeof value !== "string" || value.length === 0 || value.length > 64) return false;
  try {
    return new Intl.DateTimeFormat("en", { timeZone: value }).resolvedOptions().timeZone !== "";
  } catch {
    return false;
  }
}

export function fixedTimeZone(timeZone: string): OwnerTimeZoneReader {
  return Object.freeze({
    current: () => timeZone,
    at: () => timeZone,
    known: () => true,
  });
}

export class OwnerTimeZoneBook implements OwnerTimeZoneReader {
  readonly #store: Pick<OwnerTimeZoneStorePort, "report">;
  readonly #scope: OwnerTimeZoneScope;
  #changes: readonly OwnerTimeZoneChange[];
  readonly #listeners: Array<(move: OwnerTimeZoneMove) => void> = [];

  private constructor(
    store: Pick<OwnerTimeZoneStorePort, "report">,
    scope: OwnerTimeZoneScope,
    changes: readonly OwnerTimeZoneChange[],
  ) {
    this.#store = store;
    this.#scope = scope;
    this.#changes = changes;
  }

  static async open(input: {
    readonly store: OwnerTimeZoneStorePort;
    readonly scope: OwnerTimeZoneScope;
    readonly configured: string | undefined;
    readonly now: string;
  }): Promise<OwnerTimeZoneBook> {
    if (input.configured !== undefined)
      await input.store.seed({ ...input.scope, timeZone: input.configured, recordedAt: input.now });
    return new OwnerTimeZoneBook(input.store, input.scope, await input.store.changes(input.scope));
  }

  known(): boolean {
    return this.#changes.length > 0;
  }

  current(): string {
    return this.#changes.at(-1)?.timeZone ?? UNKNOWN_TIME_ZONE;
  }

  at(instant: string | number): string {
    const at = instantOf(instant);
    if (!Number.isFinite(at)) return this.current();
    for (let index = this.#changes.length - 1; index >= 0; index -= 1) {
      const change = this.#changes[index] as OwnerTimeZoneChange;
      if (Date.parse(change.effectiveFrom) <= at) return change.timeZone;
    }
    return this.#changes[0]?.timeZone ?? UNKNOWN_TIME_ZONE;
  }

  onMove(listener: (move: OwnerTimeZoneMove) => void): void {
    this.#listeners.push(listener);
  }

  async report(input: {
    readonly deviceId: string;
    readonly timeZone: string;
    readonly usedAt: string;
    readonly reportedAt: string;
  }): Promise<OwnerTimeZoneMove | null> {
    const result = await this.#store.report({ ...this.#scope, ...input });
    if (!result.change) return null;
    this.#changes = Object.freeze([...this.#changes, result.change]);
    const move = Object.freeze({
      from: result.previous?.timeZone ?? null,
      to: result.change.timeZone,
      deviceId: result.change.deviceId,
      effectiveFrom: result.change.effectiveFrom,
    });
    for (const listener of this.#listeners) listener(move);
    return move;
  }
}
