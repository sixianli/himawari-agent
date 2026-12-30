import type { DeviceRequestNonce, DeviceRequestRecord } from "@himawari-agent/application";
import { describe, expect, it } from "vitest";
import { DeviceRequestLedger } from "../src/device-request-ledger.ts";

const START = Date.parse("2026-12-30T00:00:00.000Z");
const at = (milliseconds: number) => new Date(START + milliseconds);

class DiskInMemory {
  readonly nonces = new Map<string, DeviceRequestNonce[]>();
  readonly lastSeen = new Map<string, string>();
  readonly writes: (readonly DeviceRequestRecord[])[] = [];
  readFails = false;
  #held: { readonly finish: (failed: boolean) => void } | undefined;
  holding = false;

  async listNonces(deviceId: string) {
    if (this.readFails) throw new Error("DISK_READ_FAILED");
    return this.nonces.get(deviceId) ?? [];
  }

  async recordRequests(devices: readonly DeviceRequestRecord[]) {
    this.writes.push(devices);
    if (this.holding) {
      const failed = await new Promise<boolean>((finish) => {
        this.#held = { finish };
      });
      if (failed) throw new Error("DISK_WRITE_FAILED");
    }
    for (const { deviceId, lastSeenAt, nonces } of devices) {
      this.lastSeen.set(deviceId, lastSeenAt);
      this.nonces.set(deviceId, [...(this.nonces.get(deviceId) ?? []), ...nonces]);
    }
  }

  finishWrite({ failed = false, holdNext = false } = {}) {
    this.holding = holdNext;
    this.#held?.finish(failed);
    this.#held = undefined;
  }
}

function admission(ledger: DeviceRequestLedger, nonce: string, milliseconds = 0, limit = 100) {
  return ledger.admit({
    deviceId: "device:1",
    nonce,
    now: at(milliseconds),
    expiresAt: at(milliseconds + 120_000),
    maximumRetained: limit,
  });
}

describe("DeviceRequestLedger", () => {
  it("answers before the disk has finished writing", async () => {
    const disk = new DiskInMemory();
    disk.holding = true;
    const ledger = new DeviceRequestLedger(disk);
    expect(await admission(ledger, "a")).toBe("accepted");
    expect(await admission(ledger, "a")).toBe("replayed");
    expect(disk.nonces.size).toBe(0);
    disk.finishWrite();
    await ledger.settled();
    expect(disk.nonces.get("device:1")).toEqual([
      { nonce: "a", expiresAt: "2026-12-30T00:02:00.000Z" },
    ]);
  });

  it("writes everything that arrived during one write in a single next write", async () => {
    const disk = new DiskInMemory();
    disk.holding = true;
    const ledger = new DeviceRequestLedger(disk);
    await admission(ledger, "first");
    const nonces = Array.from({ length: 40 }, (_, index) => `later-${index}`);
    await Promise.all(nonces.map((nonce, index) => admission(ledger, nonce, index)));
    ledger.seen("device:1", at(9_000));
    disk.finishWrite();
    await ledger.settled();
    expect(disk.writes).toHaveLength(2);
    expect(disk.nonces.get("device:1")).toHaveLength(41);
    expect(disk.lastSeen.get("device:1")).toBe("2026-12-30T00:00:09.000Z");
  });

  it("rejects what an earlier process already accepted", async () => {
    const disk = new DiskInMemory();
    const before = new DeviceRequestLedger(disk);
    await admission(before, "a");
    await before.settled();
    const after = new DeviceRequestLedger(disk);
    expect(await Promise.all([admission(after, "a"), admission(after, "b")])).toEqual([
      "replayed",
      "accepted",
    ]);
  });

  it("refuses new requests at the limit and opens again once the old ones expire", async () => {
    const ledger = new DeviceRequestLedger(new DiskInMemory());
    expect(await admission(ledger, "a", 0, 2)).toBe("accepted");
    expect(await admission(ledger, "b", 1_000, 2)).toBe("accepted");
    expect(await admission(ledger, "c", 2_000, 2)).toBe("full");
    expect(await admission(ledger, "d", 120_000, 2)).toBe("accepted");
    expect(await admission(ledger, "e", 120_000, 2)).toBe("full");
  });

  it("reports a failed write and saves it together with the next request", async () => {
    const disk = new DiskInMemory();
    disk.holding = true;
    const failures: unknown[] = [];
    const ledger = new DeviceRequestLedger(disk, (error) => failures.push(error));
    await admission(ledger, "a");
    disk.finishWrite({ failed: true });
    await ledger.settled();
    expect(failures).toEqual([new Error("DISK_WRITE_FAILED")]);
    expect(disk.nonces.size).toBe(0);
    await admission(ledger, "b", 5_000);
    await ledger.settled();
    expect(disk.nonces.get("device:1")?.map(({ nonce }) => nonce)).toEqual(["a", "b"]);
    expect(disk.lastSeen.get("device:1")).toBe("2026-12-30T00:00:05.000Z");
  });

  it("lets nothing through while it cannot read what was accepted before", async () => {
    const disk = new DiskInMemory();
    disk.readFails = true;
    const ledger = new DeviceRequestLedger(disk);
    await expect(admission(ledger, "a")).rejects.toThrow("DISK_READ_FAILED");
    disk.readFails = false;
    expect(await admission(ledger, "a")).toBe("accepted");
  });
});
