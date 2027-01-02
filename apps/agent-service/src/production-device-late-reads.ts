import {
  DEVICE_ACTION_REGISTRY,
  type DeviceActionLateRead,
  type DeviceActionLateReadPort,
  type DeviceActionOpenRequestPort,
  type DeviceActionRecord,
  type DeviceActionRegistry,
  type OwnerTimeZoneReader,
  ownerLocalTimestamp,
  type RunExecutionSource,
  type RunExecutionSourcePort,
  type RuntimeSteerNote,
} from "@himawari-agent/application";
import {
  DEVICE_LATE_READ_EVENT,
  DEVICE_LATE_READ_JOINED,
  renderPrompt,
} from "@himawari-agent/prompt-catalog";
import type { InboxSourceRegistry, ProductionInbox } from "./production-inbox.js";

export const DEVICE_LATE_READ_EVENT_KIND = "device_late_read";
export const DEVICE_LATE_READ_UNASKED_EVENT_KIND = "device_late_read_unasked";
export const DEVICE_PHOTOS_DIRECTORY = "photos";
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
  readonly bringFiles?: (record: DeviceActionRecord) => Promise<readonly string[]>;
  readonly onFailure: (error: unknown) => void;
}

interface DeviceLateReadTarget {
  readonly inbox: Pick<ProductionInbox, "submit">;
  readonly mainThread: { read(): Promise<string | undefined> };
  readonly answersOwner?: (runId: string) => boolean;
  readonly steerRun?: (runId: string, note: RuntimeSteerNote) => boolean;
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

  opening(requests: DeviceActionOpenRequestPort): DeviceActionOpenRequestPort {
    return {
      requestOpen: async (input) => {
        if (!(await this.#quiet(input.record))) await requests.requestOpen(input);
      },
    };
  }

  async wantedByOwner(record: DeviceActionRecord): Promise<boolean> {
    const target = this.#attached();
    if (!(await this.#options.runs.read(record.runId as RunExecutionSource["runId"]))) return false;
    return !(await this.#asked(record, target)).unasked;
  }

  async #quiet(record: DeviceActionRecord): Promise<boolean> {
    if (record.actionKind !== "READ" || record.approvalId !== null) return false;
    try {
      return (await this.#asked(record, this.#attached())).unasked;
    } catch (error) {
      this.#options.onFailure(error);
      return false;
    }
  }

  #attached(): DeviceLateReadTarget {
    if (!this.#target) throw new Error("DEVICE_LATE_READ_INBOX_NOT_READY");
    return this.#target;
  }

  async #asked(
    record: DeviceActionRecord,
    target: DeviceLateReadTarget,
  ): Promise<{ readonly unasked: boolean; readonly threadId: string | null }> {
    const run = await this.#options.runs.read(record.runId as RunExecutionSource["runId"]);
    if (!run) throw new Error("DEVICE_LATE_READ_RUN_MISSING");
    const inMain = run.threadId === null || run.threadId === (await target.mainThread.read());
    return {
      unasked: inMain && run.sourceType !== "user_message" && !target.answersOwner?.(record.runId),
      threadId: inMain ? null : run.threadId,
    };
  }

  async #submit({ record, evidence, reason }: DeviceActionLateRead): Promise<void> {
    const target = this.#attached();
    const { unasked, threadId } = await this.#asked(record, target);
    const registration = (this.#options.registry ?? DEVICE_ACTION_REGISTRY).get(record.action);
    const files = registration?.bringsFiles
      ? ((await this.#options.bringFiles?.(record)) ?? [])
      : [];
    const externalContent = registration?.resultOrigin !== "owner";
    const summary = renderPrompt(DEVICE_LATE_READ_EVENT, {
      action: record.action,
      at: ownerLocalTimestamp(record.createdAt, this.#options.timeZone.current()),
      result: JSON.stringify({
        state: record.state,
        ...(evidence ? { evidence: registration?.tells?.(evidence) ?? evidence } : {}),
        ...(reason ? { reason } : {}),
        ...(files.length === 0 ? {} : { file: files.join("\n") }),
      }),
    });
    const joined =
      threadId === null &&
      !externalContent &&
      target.steerRun?.(record.runId, {
        ref: `device-late-read:${record.id}`,
        modelContent: renderPrompt(DEVICE_LATE_READ_JOINED, { result: summary }),
        fromSystem: true,
      });
    if (joined) return;
    const sent = await target.inbox.submit({
      sourceKind: unasked ? DEVICE_LATE_READ_UNASKED_EVENT_KIND : DEVICE_LATE_READ_EVENT_KIND,
      sourceRef: record.id,
      sourceVersion: "1",
      summary,
      externalContent,
      threadId,
    });
    if (!sent.accepted) throw new Error(`DEVICE_LATE_READ_SUBMIT_FAILED:${sent.reason}`);
  }
}
