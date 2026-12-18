import {
  type OwnerTimeZoneMove,
  type OwnerTimeZoneReader,
  ownerLocalTimestamp,
} from "@himawari-agent/application";
import { renderPrompt, TIME_ZONE_CHANGED_EVENT } from "@himawari-agent/prompt-catalog";
import type { InboxSourceRegistry, ProductionInbox } from "./production-inbox.js";

export const TIME_ZONE_CHANGED_EVENT_KIND = "time_zone_changed";
const TIME_ZONE_CHANGED_PRIORITY = 5;
const UNKNOWN = "未知";

export interface ProductionTimeZoneInboxOptions {
  readonly timeZone: OwnerTimeZoneReader & {
    onMove(listener: (move: OwnerTimeZoneMove) => void): void;
  };
  readonly deviceName: (deviceId: string) => Promise<string | undefined>;
  readonly onFailure: (error: unknown) => void;
}

export class ProductionTimeZoneInbox {
  readonly #options: ProductionTimeZoneInboxOptions;
  #inbox: Pick<ProductionInbox, "submit"> | undefined;

  constructor(options: ProductionTimeZoneInboxOptions) {
    this.#options = options;
    options.timeZone.onMove((move) => {
      void this.moved(move).catch((error: unknown) => options.onFailure(error));
    });
  }

  registerSource(registry: InboxSourceRegistry): void {
    registry.register({
      kind: TIME_ZONE_CHANGED_EVENT_KIND,
      describe: "用户手里设备的时区变了",
      label: {
        zh: "你的时区变了后",
        en: "After your time zone changed",
        ja: "タイムゾーンが変わったあと",
      },
      externalContent: false,
      fromOwner: false,
      priority: TIME_ZONE_CHANGED_PRIORITY,
    });
  }

  attach(inbox: Pick<ProductionInbox, "submit">): void {
    this.#inbox = inbox;
  }

  async moved(move: OwnerTimeZoneMove): Promise<void> {
    const inbox = this.#inbox;
    if (!inbox) throw new Error("TIME_ZONE_INBOX_NOT_READY");
    const device = move.deviceId ? await this.#options.deviceName(move.deviceId) : undefined;
    const result = await inbox.submit({
      sourceKind: TIME_ZONE_CHANGED_EVENT_KIND,
      sourceRef: `${move.to}@${move.effectiveFrom}`,
      sourceVersion: "1",
      summary: renderPrompt(TIME_ZONE_CHANGED_EVENT, {
        from: move.from ?? UNKNOWN,
        to: move.to,
        device: device ?? UNKNOWN,
        at: ownerLocalTimestamp(move.effectiveFrom, move.to),
      }),
      externalContent: false,
      threadId: null,
    });
    if (!result.accepted) throw new Error(`TIME_ZONE_INBOX_SUBMIT_FAILED:${result.reason}`);
  }
}
