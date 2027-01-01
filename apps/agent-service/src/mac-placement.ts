import type {
  DeviceNotificationDeliver,
  DeviceNotificationHub,
  DevicePresence,
} from "@himawari-agent/platform-node";

export const MAC_PLACEMENT_LIMIT = 100;
export const MAC_PRESENCE_WINDOW_SECONDS = 300;

export const PLACED_ON_MAC = "PLACED_ON_MAC";

export interface NotificationPlacement {
  adopt(id: string, expiresAtMilliseconds: number): void;
  place(
    notification: DeviceNotificationDeliver,
    expiresAtMilliseconds: number,
    onlyOn: string | null,
  ): boolean;
  holds(id: string): boolean;
  withdraw(id: string): void;
  withdrawExpired(nowMilliseconds: number): void;
  heldCount(): number;
}

export interface MacPlacementOptions {
  readonly hub: DeviceNotificationHub;
  readonly presence: DevicePresence;
  readonly windowMilliseconds: () => number;
  readonly nowMilliseconds: () => number;
}

export class MacPlacement implements NotificationPlacement {
  readonly #options: MacPlacementOptions;
  readonly #placed = new Map<
    string,
    { readonly devices: readonly string[] | "unknown"; readonly expiresAt: number }
  >();

  constructor(options: MacPlacementOptions) {
    this.#options = options;
  }

  adopt(id: string, expiresAt: number): void {
    if (!this.#placed.has(id)) this.#placed.set(id, { devices: "unknown", expiresAt });
  }

  holds(id: string): boolean {
    return this.#placed.has(id);
  }

  place(
    notification: DeviceNotificationDeliver,
    expiresAtMilliseconds: number,
    onlyOn: string | null,
  ): boolean {
    if (this.#placed.has(notification.id)) return true;
    const { hub, presence } = this.#options;
    const devices = presence
      .recent(
        this.#options.nowMilliseconds(),
        onlyOn === null ? this.#options.windowMilliseconds() : Number.POSITIVE_INFINITY,
      )
      .filter((deviceId) => (onlyOn ?? deviceId) === deviceId && hub.connected(deviceId))
      .slice(0, 1);
    if (devices.length === 0) return false;
    if (this.#placed.size >= MAC_PLACEMENT_LIMIT) return false;
    for (const deviceId of devices)
      hub.send(deviceId, { event: "notification.deliver", data: notification });
    this.#placed.set(notification.id, { devices, expiresAt: expiresAtMilliseconds });
    return true;
  }

  withdraw(id: string): void {
    const placed = this.#placed.get(id);
    if (!placed) return;
    this.#placed.delete(id);
    const frame = { event: "notification.withdraw", data: { id } } as const;
    if (placed.devices === "unknown") this.#options.hub.sendToAll(frame);
    else for (const deviceId of placed.devices) this.#options.hub.send(deviceId, frame);
  }

  heldCount(): number {
    return this.#placed.size;
  }

  withdrawExpired(now: number): void {
    for (const [id, placed] of [...this.#placed]) if (now >= placed.expiresAt) this.withdraw(id);
  }
}
