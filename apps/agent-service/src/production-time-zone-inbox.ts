import {
  type OwnerTimeZoneMove,
  type OwnerTimeZoneReader,
  ownerLocalTimestamp,
} from "@himawari-agent/application";
import {
  renderPrompt,
  TIME_ZONE_CHANGED_EVENT,
  TIME_ZONE_PINNED_REMINDER_LINE,
  TIME_ZONE_PINNED_REMINDERS,
} from "@himawari-agent/prompt-catalog";
import type { InboxSourceRegistry, ProductionInbox } from "./production-inbox.js";
import type { ListedReminder } from "./production-reminder-writer.js";

export const TIME_ZONE_CHANGED_EVENT_KIND = "time_zone_changed";
const TIME_ZONE_CHANGED_PRIORITY = 5;
const UNKNOWN = "未知";
const PINNED_NOTICE_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

export interface ProductionTimeZoneInboxOptions {
  readonly timeZone: OwnerTimeZoneReader & {
    onMove(listener: (move: OwnerTimeZoneMove) => void): void;
  };
  readonly deviceName: (deviceId: string) => Promise<string | undefined>;
  readonly reminders?: (
    windowMs: number,
  ) => Promise<{ readonly reminders: readonly ListedReminder[] }>;
  readonly onFailure: (error: unknown) => void;
}

export function followOwnerTimeZone(
  timeZone: { onMove(listener: (move: OwnerTimeZoneMove) => void): void },
  followers: readonly (() => Promise<unknown>)[],
  onFailure: (error: unknown) => void,
): () => Promise<void> {
  let running: Promise<void> = Promise.resolve();
  const follow = () => {
    running = running.then(async () => {
      for (const follower of followers) await follower().catch(onFailure);
    });
    return running;
  };
  timeZone.onMove(() => void follow());
  return follow;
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

  async #pinned(to: string): Promise<string> {
    const listed = this.#options.reminders
      ? (await this.#options.reminders(PINNED_NOTICE_WINDOW_MS)).reminders
      : [];
    const pinned = listed.filter((reminder) => !reminder.floating);
    if (pinned.length === 0) return "";
    return (
      TIME_ZONE_PINNED_REMINDERS.text +
      pinned
        .map((reminder) => {
          const there = reminder.timeZone ?? this.#options.timeZone.at(reminder.createdAt);
          return renderPrompt(TIME_ZONE_PINNED_REMINDER_LINE, {
            text: reminder.text,
            there: `${ownerLocalTimestamp(reminder.dueAt, there)}（${there}）`,
            here: ownerLocalTimestamp(reminder.dueAt, to),
          });
        })
        .join("")
    );
  }

  async moved(move: OwnerTimeZoneMove): Promise<void> {
    if (move.from === null) return;
    const inbox = this.#inbox;
    if (!inbox) throw new Error("TIME_ZONE_INBOX_NOT_READY");
    const device = move.deviceId ? await this.#options.deviceName(move.deviceId) : undefined;
    const result = await inbox.submit({
      sourceKind: TIME_ZONE_CHANGED_EVENT_KIND,
      sourceRef: `${move.to}@${move.effectiveFrom}`,
      sourceVersion: "1",
      summary: renderPrompt(TIME_ZONE_CHANGED_EVENT, {
        from: move.from,
        to: move.to,
        device: device ?? UNKNOWN,
        at: ownerLocalTimestamp(move.effectiveFrom, move.to),
        pinned: await this.#pinned(move.to),
      }),
      externalContent: false,
      threadId: null,
    });
    if (!result.accepted) throw new Error(`TIME_ZONE_INBOX_SUBMIT_FAILED:${result.reason}`);
  }
}
