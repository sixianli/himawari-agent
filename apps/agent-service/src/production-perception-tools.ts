import type { OwnerTimeZoneReader, RuntimeProjectionImage } from "@himawari-agent/application";
import {
  type DataClassification,
  type HealthFallbackDay,
  highestClassification,
  isModelVisible,
  type PairedDevice,
  PERCEPTION_PRODUCED_SENSES,
  PERCEPTION_PRODUCED_TYPE_NAMES,
  PERCEPTION_READABLE_TYPE_NAMES,
  PERCEPTION_RECORD_TYPE_NAMES,
  PERCEPTION_RECORD_TYPES,
  type PerceptionConfiguration,
  type PerceptionRecord,
  type PerceptionRecordType,
  type PerceptionScope,
  type PerceptionSense,
  type PerceptionStorePort,
  perceptionTypesOfSense,
  type RuntimeToolDescriptor,
  type RuntimeToolInvocation,
  zonedTime,
} from "@himawari-agent/application";
import type { ToolFailureCode } from "@himawari-agent/application/tool-failures";
import {
  ownerTimeZoneForModel,
  PERCEPTION_DATA_NOTICE,
  renderPrompt,
  TOOL_DEVICE_ACTION,
  TOOL_DEVICE_ACTION_ACTION,
  TOOL_DEVICE_ACTION_ARGUMENTS,
  TOOL_DEVICE_ACTION_DEVICE,
  TOOL_PERCEPTION_READ,
  TOOL_PERCEPTION_READ_DETAIL,
  TOOL_PERCEPTION_READ_FROM,
  TOOL_PERCEPTION_READ_KINDS,
  TOOL_PERCEPTION_READ_QUERY,
  TOOL_PERCEPTION_READ_TO,
  TOOL_RESULT_DEVICE_ACTION_ACCESS_OFF,
  TOOL_RESULT_DEVICE_ACTION_AWAITING_DEVICE,
  TOOL_RESULT_DEVICE_ACTION_DESCRIBE,
  TOOL_RESULT_DEVICE_ACTION_EXPIRED,
  TOOL_RESULT_DEVICE_ACTION_FAILED,
  TOOL_RESULT_DEVICE_ACTION_INVALID,
  TOOL_RESULT_DEVICE_ACTION_NO_DEVICE,
  TOOL_RESULT_DEVICE_ACTION_QUEUED,
  TOOL_RESULT_DEVICE_ACTION_REJECTED,
  TOOL_RESULT_DEVICE_ACTION_RESULT_UNKNOWN,
  TOOL_RESULT_DEVICE_ACTION_SUCCEEDED,
  TOOL_RESULT_DEVICE_ACTION_UNAVAILABLE,
  TOOL_RESULT_DEVICE_ACTION_UNKNOWN,
  TOOL_RESULT_DEVICE_ACTION_UNSUPPORTED,
  TOOL_RESULT_DEVICE_ACTION_WAITING_ACCESS,
  TOOL_RESULT_DEVICE_ACTION_WAITING_OWNER,
  TOOL_RESULT_FILES_CHANGED_SINCE,
  TOOL_RESULT_FILES_FOLDER_GONE,
  TOOL_RESULT_FILES_LOCKED,
  TOOL_RESULT_FILES_NAME_TAKEN,
  TOOL_RESULT_FILES_NO_FOLDER,
  TOOL_RESULT_FILES_NONE,
  TOOL_RESULT_FILES_NOT_FETCHED,
  TOOL_RESULT_FILES_PARTIAL,
  TOOL_RESULT_FILES_SOURCE_MISSING,
  TOOL_RESULT_FILES_SWITCHED_OFF,
  TOOL_RESULT_FILES_UNREACHABLE,
  TOOL_RESULT_FILES_VIEW_ONLY,
  TOOL_RESULT_HEALTH_FALLBACK,
  TOOL_RESULT_HEALTH_NO_FALLBACK,
  TOOL_RESULT_HEALTH_SWITCHED_OFF,
  TOOL_RESULT_HEALTH_UNREADABLE_FAILED,
  TOOL_RESULT_HEALTH_UNREADABLE_LOCKED,
  TOOL_RESULT_HEALTH_UNREADABLE_OFFLINE,
  TOOL_RESULT_MESSAGES_NONE,
  TOOL_RESULT_MESSAGES_NOT_ALLOWED,
  TOOL_RESULT_MESSAGES_PARTIAL,
  TOOL_RESULT_MESSAGES_RECENT,
  TOOL_RESULT_MESSAGES_SWITCHED_OFF,
  TOOL_RESULT_PERCEPTION_READ_EMPTY,
  TOOL_RESULT_PERCEPTION_READ_HIDDEN,
  TOOL_RESULT_PERCEPTION_READ_INVALID,
  TOOL_RESULT_PERCEPTION_READ_TRUNCATED,
  TOOL_RESULT_PERCEPTION_READ_UNAVAILABLE,
  TOOL_RESULT_PERCEPTION_READ_UNEXAMINED,
  TOOL_RESULT_PERCEPTION_READ_UNKNOWN_KINDS,
  TOOL_RESULT_PHOTOS_FILE_NOT_KEPT,
  TOOL_RESULT_PHOTOS_LOCKED,
  TOOL_RESULT_PHOTOS_NONE,
  TOOL_RESULT_PHOTOS_NOT_SEEN,
  TOOL_RESULT_PHOTOS_PARTIAL,
  TOOL_RESULT_PHOTOS_SHEET,
  TOOL_RESULT_PHOTOS_SHEET_NOT_SEEN,
  TOOL_RESULT_PHOTOS_SWITCHED_OFF,
} from "@himawari-agent/prompt-catalog";
import type { DeviceActionBrought, DeviceActionPicture } from "./production-device-action-files.js";
import type { PhotoLook } from "./production-photo-look.js";
import { localTimeText } from "./production-reminder-writer.js";

export const PERCEPTION_READ_CAPABILITY_REF = "perception.read";
export const DEVICE_ACTION_CAPABILITY_REF = "device.action";
export const DEVICE_ACTION_DESCRIBE = "describe";
export const PERCEPTION_READ_DETAILS = ["summary", "full"] as const;

const READ_ARGUMENTS = ["kinds", "from", "to", "query", "detail"];
const ACTION_ARGUMENTS = ["action", "device", "arguments"];
const LOCAL_TIME = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2}))?$/u;
const DAY_MS = 86_400_000;
const SCAN_PAGE = 500;
const LOOK_BACK_DAYS = 7;
const DAY_LENGTH = "2026-01-01".length;

export const DEVICE_ACTION_STATES = [
  "queued",
  "succeeded",
  "failed",
  "result_unknown",
  "expired",
  "rejected",
  "waiting_owner",
] as const;
export type DeviceActionState = (typeof DEVICE_ACTION_STATES)[number];

const DEVICE_ACTION_NOTES: Readonly<Record<DeviceActionState, string>> = Object.freeze({
  queued: TOOL_RESULT_DEVICE_ACTION_QUEUED.text,
  succeeded: TOOL_RESULT_DEVICE_ACTION_SUCCEEDED.text,
  failed: TOOL_RESULT_DEVICE_ACTION_FAILED.text,
  result_unknown: TOOL_RESULT_DEVICE_ACTION_RESULT_UNKNOWN.text,
  expired: TOOL_RESULT_DEVICE_ACTION_EXPIRED.text,
  rejected: TOOL_RESULT_DEVICE_ACTION_REJECTED.text,
  waiting_owner: TOOL_RESULT_DEVICE_ACTION_WAITING_OWNER.text,
});

export function deviceActionNote(state: DeviceActionState, awaitingDevice = false): string {
  return state === "queued" && awaitingDevice
    ? TOOL_RESULT_DEVICE_ACTION_AWAITING_DEVICE.text
    : DEVICE_ACTION_NOTES[state];
}

export function perceptionToolDescriptors(): readonly RuntimeToolDescriptor[] {
  return [
    {
      name: "device_action",
      capabilityRef: DEVICE_ACTION_CAPABILITY_REF,
      description: TOOL_DEVICE_ACTION.text,
      parameters: {
        type: "object",
        properties: {
          action: { type: "string", description: TOOL_DEVICE_ACTION_ACTION.text },
          device: { type: "string", description: TOOL_DEVICE_ACTION_DEVICE.text },
          arguments: { type: "object", description: TOOL_DEVICE_ACTION_ARGUMENTS.text },
        },
        required: ["action"],
        additionalProperties: false,
      },
    },
    {
      name: "perception_read",
      capabilityRef: PERCEPTION_READ_CAPABILITY_REF,
      description: TOOL_PERCEPTION_READ.text,
      parameters: {
        type: "object",
        properties: {
          kinds: {
            type: "array",
            items: { type: "string" },
            description: TOOL_PERCEPTION_READ_KINDS.text,
          },
          from: { type: "string", description: TOOL_PERCEPTION_READ_FROM.text },
          to: { type: "string", description: TOOL_PERCEPTION_READ_TO.text },
          query: { type: "string", description: TOOL_PERCEPTION_READ_QUERY.text },
          detail: {
            type: "string",
            enum: [...PERCEPTION_READ_DETAILS],
            description: TOOL_PERCEPTION_READ_DETAIL.text,
          },
        },
        required: ["from", "to"],
        additionalProperties: false,
      },
    },
  ];
}

export interface DeviceActionDefinition {
  readonly name: string;
  readonly reads: boolean;
  readonly confirm: boolean;
  readonly parameters: Readonly<Record<string, unknown>>;
  readonly usage?: string;
  readonly readsSense?: PerceptionSense;
  readonly answersWithoutDevice?: boolean;
  readonly bringsFiles?: boolean;
  readonly sendsFile?: string;
  readonly outsideContent?: boolean;
}

export interface DeviceActionRequest {
  readonly invocation: RuntimeToolInvocation;
  readonly device: PairedDevice;
  readonly action: DeviceActionDefinition;
  readonly arguments: Readonly<Record<string, unknown>>;
  readonly signal?: AbortSignal;
}

export interface DeviceActionOutcome {
  readonly state: DeviceActionState;
  readonly awaitingDevice?: boolean;
  readonly waitingAccess?: string;
  readonly card?: string;
  readonly reason?: string;
  readonly evidence?: Readonly<Record<string, unknown>>;
  readonly brought?: DeviceActionBrought;
}

export interface ProductionPerceptionToolsOptions {
  readonly scope: PerceptionScope;
  readonly store: Pick<
    PerceptionStorePort,
    "listRecordsBetween" | "readHealthFallback" | "readSettings"
  >;
  readonly devices: (scope: PerceptionScope) => Promise<readonly PairedDevice[]>;
  readonly readText: (contentRef: string) => Promise<string | undefined>;
  readonly configuration: () => PerceptionConfiguration;
  readonly actions?: () => readonly DeviceActionDefinition[];
  readonly offered?: (device: PairedDevice) => Promise<readonly string[]>;
  readonly turnedOff?: (device: PairedDevice) => Promise<readonly string[]>;
  readonly perform?: (request: DeviceActionRequest) => Promise<DeviceActionOutcome>;
  readonly handOver?: (bytes: Uint8Array) => Promise<string>;
  readonly acceptsImages?: (modelRef: string) => Promise<boolean>;
  readonly lookAtPhotos?: PhotoLook;
  readonly timeZone: OwnerTimeZoneReader;
  readonly now: () => string;
  readonly recordUse?: (use: {
    readonly runId: string;
    readonly toolCallId: string;
    readonly senses: readonly PerceptionSense[];
  }) => Promise<void>;
}

export class PerceptionToolError extends Error {
  readonly code: ToolFailureCode;
  readonly note: string;
  constructor(code: ToolFailureCode, note: string) {
    super(code);
    this.name = "PerceptionToolError";
    this.code = code;
    this.note = note;
  }
}

export interface PerceptionToolHooks {
  readonly signal?: AbortSignal;
  readonly authorize: () => Promise<void>;
  readonly holdInTrial: () => Promise<void>;
  readonly markExternalContent: () => Promise<void>;
  readonly saveFile: (file: {
    readonly name: string;
    readonly bytes: Uint8Array;
  }) => Promise<string>;
  readonly keepPicture: (file: {
    readonly name: string;
    readonly bytes: Uint8Array;
  }) => Promise<{ readonly card: string; readonly image?: RuntimeProjectionImage }>;
  readonly readFile: (path: string) => Promise<Uint8Array>;
}

export interface PerceptionToolResult {
  readonly value: unknown;
  readonly contentClassification?: DataClassification;
  readonly images?: readonly RuntimeProjectionImage[];
  readonly displayImages?: readonly DeviceActionPicture[];
}

function localInstant(value: string, timeZone: string, endOfDay: boolean): number | null {
  const match = LOCAL_TIME.exec(value.trim());
  if (!match) return null;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const probe = new Date(Date.UTC(year, month - 1, day));
  if (
    probe.getUTCFullYear() !== year ||
    probe.getUTCMonth() !== month - 1 ||
    probe.getUTCDate() !== day
  )
    return null;
  const timed = match[4] !== undefined;
  const hours = timed ? Number(match[4]) : 0;
  const minutes = timed ? Number(match[5]) : 0;
  if (hours > 23 || minutes > 59) return null;
  const start = Date.parse(zonedTime({ year, month, day }, hours * 60 + minutes, timeZone));
  if (timed) return endOfDay ? start + 59_999 : start;
  if (!endOfDay) return start;
  const next = new Date(Date.UTC(year, month - 1, day + 1));
  return (
    Date.parse(
      zonedTime(
        { year: next.getUTCFullYear(), month: next.getUTCMonth() + 1, day: next.getUTCDate() },
        0,
        timeZone,
      ),
    ) - 1
  );
}

function sortedEvidence(
  evidence: PerceptionRecord["evidence"],
): Readonly<Record<string, string | number | boolean>> {
  return Object.fromEntries(
    Object.keys(evidence)
      .sort()
      .map((key) => [key, evidence[key] as string | number | boolean]),
  );
}

export class ProductionPerceptionTools {
  readonly #options: ProductionPerceptionToolsOptions;
  readonly #zone: OwnerTimeZoneReader;

  constructor(options: ProductionPerceptionToolsOptions) {
    this.#options = options;
    this.#zone = options.timeZone;
  }
  get #timeZone(): string {
    return this.#zone.current();
  }

  run(
    invocation: RuntimeToolInvocation,
    hooks: PerceptionToolHooks,
  ): Promise<PerceptionToolResult> {
    return invocation.capabilityRef === PERCEPTION_READ_CAPABILITY_REF
      ? this.#read(invocation, hooks)
      : this.#action(invocation, hooks);
  }

  #kinds(raw: unknown): readonly PerceptionRecordType[] | null | undefined {
    if (raw === undefined) return null;
    if (!Array.isArray(raw) || raw.length === 0) return undefined;
    const types = new Set<PerceptionRecordType>();
    for (const kind of raw) {
      if ((PERCEPTION_READABLE_TYPE_NAMES as readonly unknown[]).includes(kind))
        types.add(kind as PerceptionRecordType);
      else if ((PERCEPTION_PRODUCED_SENSES as readonly unknown[]).includes(kind)) {
        for (const type of perceptionTypesOfSense(kind as PerceptionSense))
          if (PERCEPTION_READABLE_TYPE_NAMES.includes(type)) types.add(type);
      } else return undefined;
    }
    return PERCEPTION_RECORD_TYPE_NAMES.filter((type) => types.has(type));
  }

  async #read(
    invocation: RuntimeToolInvocation,
    hooks: PerceptionToolHooks,
  ): Promise<PerceptionToolResult> {
    const args = invocation.arguments;
    const configuration = this.#options.configuration();
    const invalid = () =>
      new PerceptionToolError(
        "PERCEPTION_READ_INPUT_INVALID",
        renderPrompt(TOOL_RESULT_PERCEPTION_READ_INVALID, {
          days: String(configuration.readMaximumDays),
        }),
      );
    const detail = args["detail"] ?? "summary";
    const query = args["query"];
    if (
      Object.keys(args).some((name) => !READ_ARGUMENTS.includes(name)) ||
      typeof args["from"] !== "string" ||
      typeof args["to"] !== "string" ||
      !(PERCEPTION_READ_DETAILS as readonly unknown[]).includes(detail) ||
      (query !== undefined && (typeof query !== "string" || query.trim().length === 0))
    )
      throw invalid();
    const fromMs = localInstant(args["from"], this.#timeZone, false);
    const toMs = localInstant(args["to"], this.#timeZone, true);
    if (
      fromMs === null ||
      toMs === null ||
      toMs < fromMs ||
      toMs - fromMs > configuration.readMaximumDays * DAY_MS
    )
      throw invalid();
    const types = this.#kinds(args["kinds"]);
    if (types === undefined)
      return {
        value: {
          records: [],
          availableKinds: [...PERCEPTION_PRODUCED_SENSES, ...PERCEPTION_PRODUCED_TYPE_NAMES],
          note: TOOL_RESULT_PERCEPTION_READ_UNKNOWN_KINDS.text,
        },
      };
    const needle = typeof query === "string" ? query.trim().toLowerCase() : null;
    const listed: Record<string, unknown>[] = [];
    const shown: PerceptionRecord[] = [];
    let characters = 0;
    let hidden = 0;
    let matchedBeyond = 0;
    let examined = 0;
    let total = 0;
    let after: { readonly atMs: number; readonly id: string } | null = null;
    let full = false;
    for (;;) {
      const scanLimit = Math.min(SCAN_PAGE, configuration.readMaximumScanned - examined);
      const page = await this.#options.store.listRecordsBetween({
        ...this.#options.scope,
        fromMs,
        toMs,
        types,
        after,
        limit: scanLimit,
      });
      total = page.total;
      for (const record of page.records) {
        examined += 1;
        if (!isModelVisible(record.dataClassification)) {
          hidden += 1;
          continue;
        }
        if (full && needle === null) {
          matchedBeyond += 1;
          continue;
        }
        const text =
          record.contentRef === null ? undefined : await this.#options.readText(record.contentRef);
        if (needle !== null && !(text ?? "").toLowerCase().includes(needle)) continue;
        const body =
          text === undefined
            ? undefined
            : detail === "full"
              ? text
              : [...text].slice(0, configuration.previewCharacters).join("");
        const entry = {
          id: record.id,
          kind: record.type,
          at: localTimeText(new Date(record.occurredAtMs).toISOString(), this.#timeZone),
          origin: record.origin,
          source: record.captureSource,
          ...(record.speakerKind === null ? {} : { speaker: record.speakerKind }),
          ...(body === undefined ? {} : { text: body }),
          ...(body !== undefined && text !== undefined && body.length < text.length
            ? { more: true }
            : {}),
          evidence: sortedEvidence(record.evidence),
        };
        const size = [...JSON.stringify(entry)].length;
        if (
          full ||
          listed.length >= configuration.readMaximumRecords ||
          characters + size > configuration.readMaximumCharacters
        ) {
          full = true;
          matchedBeyond += 1;
          continue;
        }
        characters += size;
        listed.push(entry);
        shown.push(record);
      }
      const last = page.records.at(-1);
      if (
        !last ||
        page.records.length < scanLimit ||
        (full && needle !== null) ||
        examined >= configuration.readMaximumScanned
      )
        break;
      after = { atMs: last.occurredAtMs, id: last.id };
    }
    const unexamined = total - examined;
    const notes: string[] = [];
    const nothing = listed.length === 0 && matchedBeyond === 0 && unexamined === 0;
    if (nothing) notes.push(TOOL_RESULT_PERCEPTION_READ_EMPTY.text);
    const known = nothing ? await this.#known(fromMs, types) : undefined;
    if (needle === null && matchedBeyond + unexamined > 0)
      notes.push(
        renderPrompt(TOOL_RESULT_PERCEPTION_READ_TRUNCATED, {
          remaining: String(matchedBeyond + unexamined),
        }),
      );
    if (needle !== null && matchedBeyond > 0)
      notes.push(
        renderPrompt(TOOL_RESULT_PERCEPTION_READ_TRUNCATED, { remaining: String(matchedBeyond) }),
      );
    if (needle !== null && unexamined > 0)
      notes.push(
        renderPrompt(TOOL_RESULT_PERCEPTION_READ_UNEXAMINED, { unexamined: String(unexamined) }),
      );
    if (hidden > 0)
      notes.push(renderPrompt(TOOL_RESULT_PERCEPTION_READ_HIDDEN, { hidden: String(hidden) }));
    if (shown.some((record) => record.origin === "other")) await hooks.markExternalContent();
    await this.#used(
      invocation,
      shown.map((record) => PERCEPTION_RECORD_TYPES[record.type].sense),
    );
    return {
      value: {
        ...(listed.length > 0 ? { notice: PERCEPTION_DATA_NOTICE.text } : {}),
        timeZone: ownerTimeZoneForModel(this.#zone),
        records: listed,
        ...(known ? { known } : {}),
        ...(notes.length > 0 ? { note: notes.join("\n") } : {}),
      },
      contentClassification: highestClassification(
        invocation.dataClassification,
        shown.map((record) => record.dataClassification),
      ),
    };
  }

  async #known(
    beforeMs: number,
    types: readonly PerceptionRecordType[] | null,
  ): Promise<Record<string, unknown>> {
    const devices = (await this.#options.devices(this.#options.scope))
      .filter(({ status }) => status === "active")
      .sort((left, right) => (left.id < right.id ? -1 : left.id > right.id ? 1 : 0))
      .map((device) => ({
        kind: device.kind,
        lastSeen:
          device.lastSeenAt === null ? null : localTimeText(device.lastSeenAt, this.#timeZone),
      }));
    let lastRecordBefore: string | null = null;
    for (let day = 1; day <= LOOK_BACK_DAYS && lastRecordBefore === null; day += 1) {
      let after: { readonly atMs: number; readonly id: string } | null = null;
      for (;;) {
        const page = await this.#options.store.listRecordsBetween({
          ...this.#options.scope,
          fromMs: beforeMs - day * DAY_MS,
          toMs: beforeMs - (day - 1) * DAY_MS - 1,
          types,
          after,
          limit: SCAN_PAGE,
        });
        const last = page.records.at(-1);
        if (last) {
          lastRecordBefore = localTimeText(
            new Date(last.occurredAtMs).toISOString(),
            this.#timeZone,
          );
          after = { atMs: last.occurredAtMs, id: last.id };
        }
        if (!last || page.records.length < SCAN_PAGE) break;
      }
    }
    return { devices, lastRecordBefore, lookedBackDays: LOOK_BACK_DAYS };
  }

  async #used(invocation: RuntimeToolInvocation, senses: readonly PerceptionSense[]) {
    if (senses.length === 0 || !this.#options.recordUse) return;
    await this.#options.recordUse({
      runId: invocation.runId,
      toolCallId: invocation.toolCallId,
      senses: [...new Set(senses)],
    });
  }

  async #action(
    invocation: RuntimeToolInvocation,
    hooks: PerceptionToolHooks,
  ): Promise<PerceptionToolResult> {
    const args = invocation.arguments;
    const action = args["action"];
    const device = args["device"];
    const parameters = args["arguments"] ?? {};
    if (
      Object.keys(args).some((name) => !ACTION_ARGUMENTS.includes(name)) ||
      typeof action !== "string" ||
      action.length === 0 ||
      (device !== undefined && typeof device !== "string") ||
      typeof parameters !== "object" ||
      parameters === null ||
      Array.isArray(parameters)
    )
      throw new PerceptionToolError(
        "DEVICE_ACTION_INPUT_INVALID",
        TOOL_RESULT_DEVICE_ACTION_INVALID.text,
      );
    const devices = (await this.#options.devices(this.#options.scope))
      .filter(({ status }) => status === "active")
      .sort((left, right) => (left.id < right.id ? -1 : left.id > right.id ? 1 : 0));
    const registry = [...(this.#options.actions?.() ?? [])].sort((left, right) =>
      left.name < right.name ? -1 : left.name > right.name ? 1 : 0,
    );
    const allowed = new Map<string, readonly string[]>();
    for (const target of devices)
      allowed.set(
        target.id,
        this.#options.offered ? await this.#options.offered(target) : target.supportedActions,
      );
    const turnedOff = new Map<string, readonly string[]>();
    for (const target of devices)
      turnedOff.set(target.id, [...((await this.#options.turnedOff?.(target)) ?? [])].sort());
    const offered = (target: PairedDevice) =>
      registry.filter(({ name }) =>
        [...(allowed.get(target.id) ?? []), ...(turnedOff.get(target.id) ?? [])].includes(name),
      );
    if (action === DEVICE_ACTION_DESCRIBE) {
      if (devices.length === 0)
        return {
          value: { devices: [], actions: [], note: TOOL_RESULT_DEVICE_ACTION_NO_DEVICE.text },
        };
      const used = new Set(devices.flatMap((target) => offered(target).map(({ name }) => name)));
      return {
        value: {
          devices: devices.map((target) => ({
            device: target.id,
            name: target.name,
            kind: target.kind,
            actions: offered(target).map(({ name }) => name),
            ...(turnedOff.get(target.id)?.length ? { turnedOff: turnedOff.get(target.id) } : {}),
            ...(target.access
              ? {
                  access: target.access.map(({ id, name, state }) => ({
                    id,
                    name: name["zh-CN"],
                    state,
                  })),
                }
              : {}),
          })),
          actions: registry
            .filter(({ name }) => used.has(name))
            .map(({ name, confirm, parameters: shape, usage }) => ({
              name,
              confirm,
              parameters: shape,
              ...(usage === undefined ? {} : { usage }),
            })),
          note: TOOL_RESULT_DEVICE_ACTION_DESCRIBE.text,
        },
      };
    }
    if (devices.length === 0)
      return { value: { done: false, note: TOOL_RESULT_DEVICE_ACTION_NO_DEVICE.text } };
    const definition = registry.find(({ name }) => name === action);
    const capable = devices.filter((target) => target.supportedActions.includes(action));
    if (!definition)
      return {
        value: {
          done: false,
          availableActions: registry
            .filter(({ name }) =>
              devices.some((target) => (allowed.get(target.id) ?? []).includes(name)),
            )
            .map(({ name }) => name),
          note: TOOL_RESULT_DEVICE_ACTION_UNKNOWN.text,
        },
      };
    const target =
      device === undefined
        ? (capable.find(({ id }) => (allowed.get(id) ?? []).includes(action)) ?? capable[0])
        : devices.find(({ id }) => id === device);
    if (!target || !target.supportedActions.includes(action))
      return {
        value: {
          done: false,
          note:
            capable.length === 0
              ? TOOL_RESULT_DEVICE_ACTION_NO_DEVICE.text
              : TOOL_RESULT_DEVICE_ACTION_UNSUPPORTED.text,
        },
      };
    if (!this.#options.perform)
      throw new PerceptionToolError(
        "DEVICE_ACTION_UNAVAILABLE",
        TOOL_RESULT_DEVICE_ACTION_UNAVAILABLE.text,
      );
    const senseIsOff = async () =>
      definition.readsSense !== undefined &&
      (await this.#options.store.readSettings(this.#options.scope)).disabledSenses.includes(
        definition.readsSense,
      );
    if (!target.access && (await senseIsOff())) return switchedOff(target, definition);
    if (definition.confirm) await hooks.holdInTrial();
    const request: DeviceActionRequest = {
      invocation,
      device: target,
      action: definition,
      arguments: await this.#handedOver(
        definition,
        parameters as Readonly<Record<string, unknown>>,
        hooks,
      ),
      ...(hooks.signal ? { signal: hooks.signal } : {}),
    };
    const outcome = await this.#options.perform(request);
    if (outcome.waitingAccess !== undefined)
      return {
        value: {
          done: false,
          state: "waiting_access",
          device: target.id,
          ...(outcome.card === undefined ? {} : { card: outcome.card }),
          note: renderPrompt(TOOL_RESULT_DEVICE_ACTION_WAITING_ACCESS, {
            name: outcome.waitingAccess,
          }),
        },
      };
    const explained =
      outcome.state === "failed" && target.access !== undefined && target.access !== null;
    if (
      !explained &&
      ["succeeded", ...FALLBACK_STATES].includes(outcome.state) &&
      (await senseIsOff())
    )
      return switchedOff(target, definition);
    if (outcome.state === "succeeded" && definition.readsSense !== undefined)
      await this.#used(invocation, [definition.readsSense]);
    if (outcome.state === "succeeded" && definition.outsideContent)
      await hooks.markExternalContent();
    if (action === MESSAGES_FIND) return this.#messages(request, outcome, hooks);
    if (action.startsWith(FILE_ACTIONS)) return this.#files(request, outcome, hooks);
    if (definition.bringsFiles) return this.#brought(request, outcome, hooks);
    if (definition.answersWithoutDevice && FALLBACK_STATES.includes(outcome.state))
      return this.#healthFallback(request, outcome);
    return {
      value: {
        done: outcome.state === "succeeded",
        state: outcome.state,
        device: target.id,
        ...(outcome.card === undefined ? {} : { card: outcome.card }),
        ...(outcome.reason === undefined ? {} : { reason: outcome.reason }),
        ...(outcome.evidence === undefined ? {} : { evidence: outcome.evidence }),
        note: deviceActionNote(outcome.state, outcome.awaitingDevice),
      },
    };
  }

  async #handedOver(
    { sendsFile }: DeviceActionDefinition,
    args: Readonly<Record<string, unknown>>,
    hooks: PerceptionToolHooks,
  ): Promise<Readonly<Record<string, unknown>>> {
    const file = sendsFile === undefined ? undefined : args[sendsFile];
    if (sendsFile === undefined || typeof file !== "string") return args;
    if (!this.#options.handOver)
      throw new PerceptionToolError(
        "DEVICE_ACTION_UNAVAILABLE",
        TOOL_RESULT_DEVICE_ACTION_UNAVAILABLE.text,
      );
    let bytes: Uint8Array;
    try {
      bytes = await hooks.readFile(file);
    } catch {
      throw new PerceptionToolError(
        "DEVICE_ACTION_FILE_UNREADABLE",
        TOOL_RESULT_FILES_SOURCE_MISSING.text,
      );
    }
    return { ...args, [sendsFile]: await this.#options.handOver(bytes) };
  }

  async #messages(
    request: DeviceActionRequest,
    outcome: DeviceActionOutcome,
    hooks: PerceptionToolHooks,
  ): Promise<PerceptionToolResult> {
    const refused = knownReason(MESSAGE_REASONS, request.device, outcome.reason);
    const head = {
      done: outcome.state === "succeeded",
      device: request.device.id,
      ...(outcome.reason === undefined ? {} : { reason: outcome.reason }),
    };
    if (refused) return { value: { ...head, ...refused } };
    if (request.arguments["waitForMac"] !== true && FALLBACK_STATES.includes(outcome.state)) {
      const days = this.#options.configuration().messagesRetentionDays;
      const recent = await this.#recentMessages(request, days);
      if (recent.messages.length > 0) await hooks.markExternalContent();
      return {
        value: {
          ...head,
          state: "mac_unreadable",
          recent,
          note: renderPrompt(TOOL_RESULT_MESSAGES_RECENT, { days: String(days) }),
        },
      };
    }
    const done = outcome.evidence?.["done"] as Readonly<Record<string, unknown>> | undefined;
    const notes = [deviceActionNote(outcome.state, outcome.awaitingDevice)];
    if (typeof done?.["searchedBackTo"] === "string")
      notes.push(renderPrompt(TOOL_RESULT_MESSAGES_PARTIAL, { back: done["searchedBackTo"] }));
    else if (done?.["found"] === 0) notes.push(TOOL_RESULT_MESSAGES_NONE.text);
    return {
      value: {
        ...head,
        state: outcome.state,
        ...(outcome.evidence === undefined ? {} : { evidence: outcome.evidence }),
        note: notes.join("\n"),
      },
    };
  }

  async #recentMessages({ arguments: asked }: DeviceActionRequest, days: number) {
    const configuration = this.#options.configuration();
    const nowMs = Date.parse(this.#options.now());
    const edge = (value: unknown, endOfDay: boolean) =>
      typeof value === "string" ? localInstant(value, this.#timeZone, endOfDay) : null;
    const fromMs = Math.max(edge(asked["from"], false) ?? 0, nowMs - days * DAY_MS);
    const toMs = Math.min(edge(asked["to"], true) ?? nowMs, nowMs);
    const words = textsOf(asked["words"]).map(foldedText);
    const people = textsOf(asked["people"]);
    const addresses = people.map(addressKey).filter((key) => key !== null);
    const messages: Record<string, unknown>[] = [];
    let characters = 0;
    let truncated = false;
    for (let end = toMs; end >= fromMs && !truncated; end -= DAY_MS) {
      const newestFirst = (
        await this.#messageRecords(Math.max(fromMs, end - DAY_MS + 1), end)
      ).reverse();
      for (const record of newestFirst) {
        const sender = record.evidence["sender"];
        const from = typeof sender === "string" ? sender : "";
        if (addresses.length > 0 && !addresses.some((key) => key === addressKey(from))) continue;
        const said = record.contentRef && (await this.#options.readText(record.contentRef));
        if (!said) continue;
        if (words.length > 0 && !words.some((word) => foldedText(said).includes(word))) continue;
        const shown = [...said].slice(0, MESSAGE_CHARACTERS).join("");
        const entry = {
          at: localTimeText(new Date(record.occurredAtMs).toISOString(), this.#timeZone),
          ...(record.evidence["direction"] === "outgoing" ? { fromMe: true } : { from }),
          text: shown,
          ...(shown === said ? {} : { cut: true }),
        };
        characters += [...JSON.stringify(entry)].length;
        if (
          messages.length >= configuration.readMaximumRecords ||
          characters > configuration.readMaximumCharacters
        ) {
          truncated = true;
          break;
        }
        messages.push(entry);
      }
    }
    const unmatched = people.filter((person) => addressKey(person) === null);
    return {
      days,
      since: localTimeText(new Date(nowMs - days * DAY_MS).toISOString(), this.#timeZone),
      messages,
      truncated,
      ...(unmatched.length === 0 ? {} : { peopleNotMatched: unmatched }),
    };
  }

  async #messageRecords(fromMs: number, toMs: number): Promise<PerceptionRecord[]> {
    const found: PerceptionRecord[] = [];
    let after: { readonly atMs: number; readonly id: string } | null = null;
    for (;;) {
      const page = await this.#options.store.listRecordsBetween({
        ...this.#options.scope,
        fromMs,
        toMs,
        types: ["message.text"],
        after,
        limit: SCAN_PAGE,
      });
      found.push(
        ...page.records.filter(({ dataClassification }) => isModelVisible(dataClassification)),
      );
      const last = page.records.at(-1);
      if (!last || page.records.length < SCAN_PAGE) return found;
      after = { atMs: last.occurredAtMs, id: last.id };
    }
  }

  async #files(
    request: DeviceActionRequest,
    outcome: DeviceActionOutcome,
    hooks: PerceptionToolHooks,
  ): Promise<PerceptionToolResult> {
    const known = knownReason(FILE_REASONS, request.device, outcome.reason);
    const notes = [known?.note ?? deviceActionNote(outcome.state, outcome.awaitingDevice)];
    const succeeded = outcome.state === "succeeded";
    const done = outcome.evidence?.["done"] as Readonly<Record<string, unknown>> | undefined;
    if (succeeded && typeof done?.["found"] === "number")
      notes.push(...filesSearched(done, done["found"]));
    const saved: string[] = [];
    if (succeeded && request.action.bringsFiles) {
      for (const original of outcome.brought?.originals ?? [])
        try {
          saved.push(await hooks.saveFile(original));
        } catch {}
      if (saved.length === 0) notes.push(TOOL_RESULT_FILES_NOT_FETCHED.text);
    }
    return {
      value: {
        done: succeeded,
        state: known?.state ?? outcome.state,
        device: request.device.id,
        ...(outcome.reason === undefined ? {} : { reason: outcome.reason }),
        ...(outcome.evidence === undefined ? {} : { evidence: outcome.evidence }),
        ...(saved.length === 0 ? {} : { file: saved.join("\n") }),
        note: notes.join("\n"),
      },
    };
  }

  async #brought(
    request: DeviceActionRequest,
    outcome: DeviceActionOutcome,
    hooks: PerceptionToolHooks,
  ): Promise<PerceptionToolResult> {
    const device = request.device.id;
    if (outcome.reason === PHOTOS_SWITCHED_OFF) return switchedOff(request.device, request.action);
    const notes: string[] = [];
    if (outcome.reason === PHOTOS_LOCKED) notes.push(TOOL_RESULT_PHOTOS_LOCKED.text);
    else notes.push(deviceActionNote(outcome.state, outcome.awaitingDevice));
    const { sheets, pictures, originals } = outcome.brought ?? NOTHING_BROUGHT;
    const modelRef = request.invocation.context?.modelRef ?? "";
    const [sheet] = sheets;
    const looked =
      sheet === undefined
        ? null
        : await this.#options
            .lookAtPhotos?.({ modelRef, asked: photosAsked(request), sheet })
            .catch(() => null);
    const done = outcome.evidence?.["done"] as Readonly<Record<string, unknown>> | undefined;
    if (outcome.state === "succeeded" && typeof done?.["found"] === "number") {
      const unread = Number(done["unread"] ?? 0);
      if (unread > 0)
        notes.push(renderPrompt(TOOL_RESULT_PHOTOS_PARTIAL, { unread: String(unread) }));
      else if (done["found"] === 0 && !PHOTOS_NOT_ALL_SEARCHED.some((key) => key in done))
        notes.push(TOOL_RESULT_PHOTOS_NONE.text);
      if (sheet !== undefined)
        notes.push((looked ? TOOL_RESULT_PHOTOS_SHEET : TOOL_RESULT_PHOTOS_SHEET_NOT_SEEN).text);
    }
    const seen = pictures.length > 0 && (await this.#options.acceptsImages?.(modelRef)) === true;
    if (done?.["originalMissing"] === true) notes.push(TOOL_RESULT_PHOTOS_FILE_NOT_KEPT.text);
    if (pictures.length > 0 && !seen) notes.push(TOOL_RESULT_PHOTOS_NOT_SEEN.text);
    const files: string[] = [];
    const closer: RuntimeProjectionImage[] = [];
    for (const original of originals)
      try {
        const kept = await hooks.keepPicture(original);
        files.push(kept.card);
        if (kept.image) closer.push(kept.image);
      } catch {
        notes.push(TOOL_RESULT_PHOTOS_FILE_NOT_KEPT.text);
      }
    return {
      value: {
        done: outcome.state === "succeeded",
        state: outcome.reason === PHOTOS_LOCKED ? "phone_unreadable" : outcome.state,
        device,
        ...(outcome.reason === undefined ? {} : { reason: outcome.reason }),
        ...(outcome.evidence === undefined ? {} : { evidence: outcome.evidence }),
        ...(looked ? { looked } : {}),
        ...(files.length === 0 ? {} : { file: files.join("\n") }),
        note: notes.join("\n"),
      },
      ...(seen ? { images: closer.length === pictures.length ? closer : pictures } : {}),
      ...(pictures.length > 0 ? { displayImages: pictures } : {}),
    };
  }

  async #healthFallback(
    request: DeviceActionRequest,
    outcome: DeviceActionOutcome,
  ): Promise<PerceptionToolResult> {
    const day = (value: unknown) => String(value).slice(0, DAY_LENGTH);
    const { switchedOn, asOfMs, days } = await this.#options.store.readHealthFallback({
      ...this.#options.scope,
      fromDay: day(request.arguments["from"]),
      toDay: day(request.arguments["to"]),
    });
    if (outcome.reason === HEALTH_SWITCHED_OFF || (outcome.state !== "failed" && !switchedOn))
      return switchedOff(request.device, request.action);
    const reason = unreadableReason(outcome);
    const head = {
      done: false,
      state: "phone_unreadable",
      device: request.device.id,
      ...(outcome.reason === undefined ? {} : { reason: outcome.reason }),
    };
    if (asOfMs === null)
      return {
        value: { ...head, note: renderPrompt(TOOL_RESULT_HEALTH_NO_FALLBACK, { reason }) },
      };
    const kinds = request.arguments["kinds"];
    const asked = Array.isArray(kinds) && kinds.length > 0 ? new Set<unknown>(kinds) : null;
    const listed: HealthFallbackDay[] = [];
    let characters = 0;
    let truncated = false;
    for (const entry of days) {
      const figures = Object.fromEntries(
        Object.entries(entry.figures).filter(([kind]) => asked === null || asked.has(kind)),
      );
      if (Object.keys(figures).length === 0) continue;
      const shown = { day: entry.day, figures };
      characters += JSON.stringify(shown).length;
      if (listed.length > 0 && characters > this.#options.configuration().readMaximumCharacters) {
        truncated = true;
        break;
      }
      listed.push(shown);
    }
    if (listed.length > 0) await this.#used(request.invocation, ["body"]);
    const asOf = localTimeText(new Date(asOfMs).toISOString(), this.#timeZone);
    return {
      value: {
        ...head,
        fallback: { asOf, days: listed, truncated },
        note: renderPrompt(TOOL_RESULT_HEALTH_FALLBACK, { reason, asOf }),
      },
    };
  }
}

const MESSAGES_FIND = "messages.find";
const MESSAGE_CHARACTERS = 600;
interface KnownReason {
  readonly note: string;
  readonly state?: string;
  readonly withCards?: string;
}
const MESSAGE_REASONS: ReadonlyMap<string, KnownReason> = new Map([
  [
    "MESSAGES_SWITCHED_OFF",
    {
      note: TOOL_RESULT_MESSAGES_SWITCHED_OFF.text,
      state: "switched_off",
      withCards: TOOL_RESULT_DEVICE_ACTION_ACCESS_OFF.text,
    },
  ],
  [
    "MESSAGES_NOT_ALLOWED",
    {
      note: TOOL_RESULT_MESSAGES_NOT_ALLOWED.text,
      state: "mac_unreadable",
      withCards: TOOL_RESULT_DEVICE_ACTION_ACCESS_OFF.text,
    },
  ],
]);

function knownReason(
  reasons: ReadonlyMap<string, KnownReason>,
  device: DeviceActionRequest["device"],
  reason: string | undefined,
): Omit<KnownReason, "withCards"> | undefined {
  const known = reason === undefined ? undefined : reasons.get(reason);
  if (!known) return undefined;
  const { withCards, ...olderApp } = known;
  return device.access && withCards ? { ...olderApp, note: withCards } : olderApp;
}

const COMPARED_DIGITS = 9;

const textsOf = (value: unknown): readonly string[] =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];

const foldedText = (value: string) => value.normalize("NFKC").toLowerCase().replaceAll(/\s/gu, "");

function addressKey(value: string): string | null {
  const plain = foldedText(value);
  if (plain.includes("@")) return plain;
  if (/\p{L}/u.test(plain)) return null;
  const digits = plain.replaceAll(/\D/gu, "");
  return digits === "" ? null : digits.slice(-COMPARED_DIGITS);
}

const FILE_ACTIONS = "files.";
const FILE_REASONS: ReadonlyMap<string, KnownReason> = new Map<string, KnownReason>([
  [
    "FILES_SWITCHED_OFF",
    {
      note: TOOL_RESULT_FILES_SWITCHED_OFF.text,
      state: "switched_off",
      withCards: TOOL_RESULT_DEVICE_ACTION_ACCESS_OFF.text,
    },
  ],
  ["FILES_LOCKED", { note: TOOL_RESULT_FILES_LOCKED.text, state: "phone_unreadable" }],
  [
    "FILES_UNREACHABLE",
    {
      note: TOOL_RESULT_FILES_UNREACHABLE.text,
      state: "phone_unreadable",
      withCards: TOOL_RESULT_FILES_FOLDER_GONE.text,
    },
  ],
  [
    "FILES_NO_FOLDER",
    {
      note: TOOL_RESULT_FILES_NO_FOLDER.text,
      withCards: TOOL_RESULT_DEVICE_ACTION_ACCESS_OFF.text,
    },
  ],
  ["FILES_VIEW_ONLY", { note: TOOL_RESULT_FILES_VIEW_ONLY.text }],
  ["FILES_NAME_TAKEN", { note: TOOL_RESULT_FILES_NAME_TAKEN.text }],
  ["FILES_CHANGED_SINCE", { note: TOOL_RESULT_FILES_CHANGED_SINCE.text }],
  ["FILES_NOT_FETCHED", { note: TOOL_RESULT_FILES_NOT_FETCHED.text }],
]);
const HEALTH_LOCKED = "HEALTH_LOCKED";
const HEALTH_SWITCHED_OFF = "HEALTH_SWITCHED_OFF";
const PHOTOS_NOT_ALL_SEARCHED = ["placeNotFound", "unknownScenes", "withoutPlace"] as const;
const PHOTOS_LOCKED = "PHOTOS_LOCKED";
const NOTHING_BROUGHT: DeviceActionBrought = { sheets: [], pictures: [], originals: [] };
const PHOTOS_SWITCHED_OFF = "PHOTOS_SWITCHED_OFF";
const FALLBACK_STATES: readonly DeviceActionState[] = [
  "queued",
  "failed",
  "result_unknown",
  "expired",
];

function filesSearched(done: Readonly<Record<string, unknown>>, found: number): readonly string[] {
  const folders = Array.isArray(done["folders"]) ? (done["folders"] as unknown[]) : [];
  const gaps = {
    unread: Number(done["unread"] ?? 0),
    notDownloaded: Number(done["notDownloaded"] ?? 0),
    noText: Number(done["noText"] ?? 0),
    unreachable: (
      folders as ({ readonly unreachable?: unknown; readonly unfinished?: unknown } | null)[]
    ).filter((folder) => folder?.unreachable === true || folder?.unfinished === true).length,
  };
  if (Object.values(gaps).some((count) => count > 0))
    return [
      renderPrompt(TOOL_RESULT_FILES_PARTIAL, {
        unread: String(gaps.unread),
        notDownloaded: String(gaps.notDownloaded),
        noText: String(gaps.noText),
        unreachable: String(gaps.unreachable),
      }),
    ];
  return found === 0 ? [TOOL_RESULT_FILES_NONE.text] : [];
}

function photosAsked({ arguments: { asked, words, scenes, near } }: DeviceActionRequest): string {
  return JSON.stringify({ asked, words, scenes, near });
}

function switchedOff(
  { id, access }: DeviceActionRequest["device"],
  { answersWithoutDevice }: DeviceActionDefinition,
): PerceptionToolResult {
  const olderApp = answersWithoutDevice
    ? TOOL_RESULT_HEALTH_SWITCHED_OFF.text
    : TOOL_RESULT_PHOTOS_SWITCHED_OFF.text;
  return {
    value: {
      done: false,
      state: "switched_off",
      device: id,
      note: access ? TOOL_RESULT_DEVICE_ACTION_ACCESS_OFF.text : olderApp,
    },
  };
}

function unreadableReason(outcome: DeviceActionOutcome): string {
  if (outcome.state !== "failed") return TOOL_RESULT_HEALTH_UNREADABLE_OFFLINE.text;
  return outcome.reason === HEALTH_LOCKED
    ? TOOL_RESULT_HEALTH_UNREADABLE_LOCKED.text
    : TOOL_RESULT_HEALTH_UNREADABLE_FAILED.text;
}

export function perceptionReadUnavailable(): {
  readonly errorCode: ToolFailureCode;
  readonly note: string;
} {
  return {
    errorCode: "PERCEPTION_READ_UNAVAILABLE",
    note: TOOL_RESULT_PERCEPTION_READ_UNAVAILABLE.text,
  };
}
