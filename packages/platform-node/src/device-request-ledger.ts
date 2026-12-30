import type { PairedDeviceStorePort } from "@himawari-agent/application";

export type NonceAdmission = "accepted" | "replayed" | "full";

type RequestLedgerStore = Pick<PairedDeviceStorePort, "listNonces" | "recordRequests">;

interface UnwrittenDevice {
  lastSeenAt: string;
  readonly nonces: Map<string, string>;
}

export class DeviceRequestLedger {
  readonly #store: RequestLedgerStore;
  readonly #retained = new Map<string, Promise<Map<string, number>>>();
  #unwritten = new Map<string, UnwrittenDevice>();
  #writing: Promise<void> | undefined;
  readonly #onNotWritten: (error: unknown) => void;

  constructor(store: RequestLedgerStore, onNotWritten: (error: unknown) => void = () => undefined) {
    this.#store = store;
    this.#onNotWritten = onNotWritten;
  }

  async admit(input: {
    readonly deviceId: string;
    readonly nonce: string;
    readonly now: Date;
    readonly expiresAt: Date;
    readonly maximumRetained: number;
  }): Promise<NonceAdmission> {
    const retained = await this.#nonces(input.deviceId);
    for (const [nonce, expiresAt] of retained) {
      if (expiresAt > input.now.getTime()) break;
      retained.delete(nonce);
    }
    if (retained.has(input.nonce)) return "replayed";
    if (retained.size >= input.maximumRetained) return "full";
    retained.set(input.nonce, input.expiresAt.getTime());
    this.#note(input.deviceId, input.now.toISOString(), [
      [input.nonce, input.expiresAt.toISOString()],
    ]);
    return "accepted";
  }

  seen(deviceId: string, now: Date): void {
    this.#note(deviceId, now.toISOString(), []);
  }

  forget(deviceId: string): void {
    this.#retained.delete(deviceId);
    this.#unwritten.delete(deviceId);
  }

  async settled(): Promise<void> {
    await this.#writing;
  }

  #nonces(deviceId: string): Promise<Map<string, number>> {
    const known = this.#retained.get(deviceId);
    if (known) return known;
    const loading = this.#store
      .listNonces(deviceId)
      .then((stored) => new Map(stored.map((kept) => [kept.nonce, Date.parse(kept.expiresAt)])));
    this.#retained.set(deviceId, loading);
    loading.catch(() => {
      if (this.#retained.get(deviceId) === loading) this.#retained.delete(deviceId);
    });
    return loading;
  }

  #note(deviceId: string, seenAt: string, nonces: Iterable<readonly [string, string]>): void {
    const device = this.#unwritten.get(deviceId) ?? { lastSeenAt: seenAt, nonces: new Map() };
    if (seenAt > device.lastSeenAt) device.lastSeenAt = seenAt;
    for (const [nonce, expiresAt] of nonces) device.nonces.set(nonce, expiresAt);
    this.#unwritten.set(deviceId, device);
    this.#writing ??= this.#write();
  }

  async #write(): Promise<void> {
    let writing = this.#unwritten;
    try {
      while (this.#unwritten.size > 0) {
        writing = this.#unwritten;
        this.#unwritten = new Map();
        await this.#store.recordRequests(
          [...writing].map(([deviceId, { lastSeenAt, nonces }]) => ({
            deviceId,
            lastSeenAt,
            nonces: [...nonces].map(([nonce, expiresAt]) => ({ nonce, expiresAt })),
          })),
        );
      }
    } catch (error) {
      this.#keepForNextWrite(writing);
      this.#onNotWritten(error);
    } finally {
      this.#writing = undefined;
    }
  }

  #keepForNextWrite(failed: ReadonlyMap<string, UnwrittenDevice>): void {
    for (const [deviceId, { lastSeenAt, nonces }] of failed) {
      const later = this.#unwritten.get(deviceId);
      this.#unwritten.set(deviceId, {
        lastSeenAt: later && later.lastSeenAt > lastSeenAt ? later.lastSeenAt : lastSeenAt,
        nonces: new Map([...nonces, ...(later?.nonces ?? [])]),
      });
    }
  }
}
