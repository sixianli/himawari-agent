import {
  DEVICE_ACTION_REGISTRY,
  type DeviceActionLateRead,
  type DeviceActionLateReadPort,
  type DeviceActionRegistry,
  type OwnerTimeZoneReader,
  ownerLocalTimestamp,
  type RunExecutionSource,
  type RunExecutionSourcePort,
} from "@himawari-agent/application";
import { DEVICE_LATE_READ_EVENT, renderPrompt } from "@himawari-agent/prompt-catalog";
import type { InboxSourceRegistry, ProductionInbox } from "./production-inbox.js";

export const DEVICE_LATE_READ_EVENT_KIND = "device_late_read";
export const DEVICE_LATE_READ_UNASKED_EVENT_KIND = "device_late_read_unasked";
const SOURCES = [
  { kind: DEVICE_LATE_READ_EVENT_KIND, describe: "你替用户在设备上读的结果，晚到了", priority: 1 },
  {
    kind: DEVICE_LATE_READ_UNASKED_EVENT_KIND,
    describe: "你自己在设备上读的结果，晚到了",
    priority: 5,
  },
] as const;

export interface ProductionDeviceLateReadsOptions {
  readonly runs: RunExecutionSourcePort;
  readonly timeZone: OwnerTimeZoneReader;
  readonly registry?: DeviceActionRegistry;
  readonly onFailure: (error: unknown) => void;
}

interface DeviceLateReadTarget {
  readonly inbox: Pick<ProductionInbox, "submit">;
  readonly mainThread: { read(): Promise<string | undefined> };
}

export class ProductionDeviceLateReads implements DeviceActionLateReadPort {
  readonly #options: ProductionDeviceLateReadsOptions;
  #target: DeviceLateReadTarget | undefined;

  constructor(options: ProductionDeviceLateReadsOptions) {
    this.#options = options;
  }

  registerSources(registry: InboxSourceRegistry): void {
    for (const source of SOURCES)
      registry.register({ ...source, externalContent: false, fromOwner: false, verbatim: true });
  }

  attach(target: DeviceLateReadTarget): void {
    this.#target = target;
  }

  async arrived(late: DeviceActionLateRead): Promise<void> {
    try {
      await this.#submit(late);
    } catch (error) {
      this.#options.onFailure(error);
    }
  }

  async #submit({ record, evidence, reason }: DeviceActionLateRead): Promise<void> {
    const target = this.#target;
    if (!target) throw new Error("DEVICE_LATE_READ_INBOX_NOT_READY");
    const run = await this.#options.runs.read(record.runId as RunExecutionSource["runId"]);
    if (!run) throw new Error("DEVICE_LATE_READ_RUN_MISSING");
    const inMain = run.threadId === null || run.threadId === (await target.mainThread.read());
    const registration = (this.#options.registry ?? DEVICE_ACTION_REGISTRY).get(record.action);
    const sent = await target.inbox.submit({
      sourceKind:
        inMain && run.sourceType !== "user_message"
          ? DEVICE_LATE_READ_UNASKED_EVENT_KIND
          : DEVICE_LATE_READ_EVENT_KIND,
      sourceRef: record.id,
      sourceVersion: "1",
      summary: renderPrompt(DEVICE_LATE_READ_EVENT, {
        action: record.action,
        at: ownerLocalTimestamp(record.createdAt, this.#options.timeZone.current()),
        result: JSON.stringify({
          state: record.state,
          ...(evidence ? { evidence } : {}),
          ...(reason ? { reason } : {}),
        }),
      }),
      externalContent: registration?.resultOrigin !== "owner",
      threadId: inMain ? null : run.threadId,
    });
    if (!sent.accepted) throw new Error(`DEVICE_LATE_READ_SUBMIT_FAILED:${sent.reason}`);
  }
}
