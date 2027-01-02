import {
  TOOL_RESULT_DEVICE_ACTION_USAGE_ACCESS_ASK,
  TOOL_RESULT_DEVICE_ACTION_USAGE_ALARM_LIST,
  TOOL_RESULT_DEVICE_ACTION_USAGE_CALENDAR_CHANGE,
  TOOL_RESULT_DEVICE_ACTION_USAGE_CALENDAR_READ,
  TOOL_RESULT_DEVICE_ACTION_USAGE_CONTACT_SEARCH,
  TOOL_RESULT_DEVICE_ACTION_USAGE_CONTACT_UPDATE,
  TOOL_RESULT_DEVICE_ACTION_USAGE_DEVICE_REMINDER,
  TOOL_RESULT_DEVICE_ACTION_USAGE_DEVICE_REMINDER_COMPLETE,
  TOOL_RESULT_DEVICE_ACTION_USAGE_DEVICE_REMINDER_READ,
  TOOL_RESULT_DEVICE_ACTION_USAGE_DEVICE_STATUS,
  TOOL_RESULT_DEVICE_ACTION_USAGE_FILES_CHANGE,
  TOOL_RESULT_DEVICE_ACTION_USAGE_FILES_DELETE,
  TOOL_RESULT_DEVICE_ACTION_USAGE_FILES_FIND,
  TOOL_RESULT_DEVICE_ACTION_USAGE_FILES_OPEN,
  TOOL_RESULT_DEVICE_ACTION_USAGE_FILES_SAVE,
  TOOL_RESULT_DEVICE_ACTION_USAGE_HEALTH_READ,
  TOOL_RESULT_DEVICE_ACTION_USAGE_HOME_CONTROL,
  TOOL_RESULT_DEVICE_ACTION_USAGE_HOME_READ,
  TOOL_RESULT_DEVICE_ACTION_USAGE_LOCATION_CURRENT,
  TOOL_RESULT_DEVICE_ACTION_USAGE_MAC_APP_ALLOW,
  TOOL_RESULT_DEVICE_ACTION_USAGE_MAC_APP_CHANGE,
  TOOL_RESULT_DEVICE_ACTION_USAGE_MAC_APP_COMMIT,
  TOOL_RESULT_DEVICE_ACTION_USAGE_MAC_APP_FINISH,
  TOOL_RESULT_DEVICE_ACTION_USAGE_MAC_APP_LIST,
  TOOL_RESULT_DEVICE_ACTION_USAGE_MAC_APP_LOOK,
  TOOL_RESULT_DEVICE_ACTION_USAGE_MAC_APP_OPEN,
  TOOL_RESULT_DEVICE_ACTION_USAGE_MESSAGES_FIND,
  TOOL_RESULT_DEVICE_ACTION_USAGE_PHONE_APPS_LOOK_UP,
  TOOL_RESULT_DEVICE_ACTION_USAGE_PHOTOS_FIND,
  TOOL_RESULT_DEVICE_ACTION_USAGE_PHOTOS_OPEN,
} from "@himawari-agent/prompt-catalog";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils.js";
import type { ActionKind } from "../ports/authorization.js";
import type { DeviceActionCard } from "../ports/device-actions.js";
import { PAIRED_DEVICE_KINDS, type PairedDeviceKind } from "../ports/paired-devices.js";
import type { DeviceMirrorKind, PerceptionSense } from "../ports/perception.js";
import { PUSH_LOCALES } from "../ports/push-outbox.js";
import {
  PHONE_APP_TARGET,
  PHONE_ERRAND_ACTION,
  PHONE_ERRAND_APP_CHARACTERS,
  PHONE_ERRAND_GOAL_CHARACTERS,
  PHONE_ERRAND_MINUTES_AT_MOST,
  phoneErrandTold,
} from "./phone-errand.js";

export const HEALTH_READ_STEPS = ["total", "day", "hour", "sample"] as const;
export const HEALTH_READ_KINDS_MAXIMUM = 50;
export const HEALTH_KIND_MAXIMUM = 64;
export const PHOTO_KINDS = ["photo", "screenshot", "video"] as const;
export const PHOTO_SEARCH_TERMS_MAXIMUM = 20;
export const PHOTO_SEARCH_TERM_MAXIMUM = 64;
export const PHOTO_SKIP_MAXIMUM = 1_000_000;
export const MESSAGE_SEARCH_TERMS_MAXIMUM = 20;
export const MESSAGE_SEARCH_TERM_MAXIMUM = 128;
export const MESSAGE_CHAT_ID_MAXIMUM = 256;
export const MESSAGE_WAIT_SECONDS = 259_200;
export const MESSAGE_SKIP_MAXIMUM = 1_000_000;
export const FILE_SEARCH_TERMS_MAXIMUM = 20;
export const FILE_SEARCH_TERM_MAXIMUM = 64;
export const FILE_SKIP_MAXIMUM = 1_000_000;
export const FILE_ID_MAXIMUM = 1200;
export const FILE_PATH_MAXIMUM = 1024;
export const FILE_NAME_MAXIMUM = 255;
export const DEVICE_ACTION_LOCALES = PUSH_LOCALES;
export type DeviceActionLocale = (typeof DEVICE_ACTION_LOCALES)[number];
export type DeviceActionDetail = Readonly<Record<DeviceActionLocale, string>>;

export type DeviceActionLabel =
  | DeviceActionDetail
  | ((args: DeviceActionArguments) => DeviceActionDetail);

export function deviceActionLabel(
  label: DeviceActionLabel,
  args: DeviceActionArguments,
): DeviceActionDetail {
  return typeof label === "function" ? label(args) : label;
}

export const DEVICE_ACTION_NAME_PATTERN = /^[a-z][a-z0-9_]*(?:\.[a-z][a-z0-9_]*)+$/u;

export type DeviceActionField =
  | {
      readonly type: "string";
      readonly required: boolean;
      readonly maxLength: number;
      readonly format?: "local_time" | "date";
      readonly values?: readonly string[];
    }
  | {
      readonly type: "integer";
      readonly required: boolean;
      readonly minimum: number;
      readonly maximum: number;
    }
  | {
      readonly type: "number";
      readonly required: boolean;
      readonly minimum: number;
      readonly maximum: number;
    }
  | { readonly type: "boolean"; readonly required: boolean }
  | {
      readonly type: "string_list";
      readonly required: boolean;
      readonly maxItems: number;
      readonly maxLength: number;
    };

export type DeviceActionParameters = Readonly<Record<string, DeviceActionField>>;
export type DeviceActionArguments = Readonly<Record<string, unknown>>;

export const DEVICE_ACTION_READ_BACK_KINDS = [
  "none",
  "read_item",
  "confirm_absent",
  "read_state",
] as const;
export type DeviceActionReadBack = (typeof DEVICE_ACTION_READ_BACK_KINDS)[number];

export type DeviceActionTargetData = Readonly<Record<string, string | number | boolean>>;

export interface DeviceActionContext {
  readonly target: DeviceActionTargetData | null;
  readonly localTime: (milliseconds: number) => string;
}

export interface DeviceActionUndoPlan {
  readonly action: string;
  readonly arguments: DeviceActionArguments;
}

export type DeviceActionUndo = (
  args: DeviceActionArguments,
  evidence: Readonly<Record<string, unknown>>,
) => DeviceActionUndoPlan | null;

export interface DeviceActionTarget {
  readonly mirrorKind: DeviceMirrorKind | null;
  readonly idKey: string;
  readonly listedBy?: { readonly action: string; readonly list: string };
}

export interface DeviceActionFirstUse {
  readonly type: string;
  readonly named: string;
  readonly permission: (name: string) => DeviceActionDetail;
}

export interface DeviceActionRegistration {
  readonly name: string;
  readonly schemaVersion: number;
  readonly deviceKinds: readonly PairedDeviceKind[];
  readonly parameters: DeviceActionParameters;
  readonly target: DeviceActionTarget | null;
  readonly actionKind: ActionKind;
  readonly escalation:
    | ((args: DeviceActionArguments, context: DeviceActionContext) => ActionKind | null)
    | null;
  readonly ownerPresence: (args: DeviceActionArguments, context: DeviceActionContext) => boolean;
  readonly asksEachTime?: (args: DeviceActionArguments) => boolean;
  readonly asksFirst?: DeviceActionFirstUse;
  readonly takesMinutes?: string;
  readonly tells?: (
    evidence: Readonly<Record<string, unknown>>,
  ) => Readonly<Record<string, unknown>>;
  readonly recipients: ((args: DeviceActionArguments) => readonly string[]) | null;
  readonly resultOrigin: "owner" | "external";
  readonly readBack: DeviceActionReadBack;
  readonly snapshotBefore: boolean;
  readonly reversible: boolean;
  readonly undo?: DeviceActionUndo;
  readonly usage?: string;
  readonly readsSense?: PerceptionSense;
  readonly answersWithoutDevice?: boolean | ((args: DeviceActionArguments) => boolean);
  readonly waitsSeconds?: (args: DeviceActionArguments) => number | null;
  readonly bringsFiles?: boolean;
  readonly sendsFile?: string;
  readonly undoOnly?: boolean;
  readonly asksAccess?: string;
  readonly abilityTitle?: DeviceActionDetail;
  readonly followsAbility?: string;
  readonly title: DeviceActionDetail;
  readonly card?: (args: DeviceActionArguments) => DeviceActionCard;
  readonly confirmLabel: DeviceActionLabel;
  readonly declineLabel: DeviceActionDetail;
  readonly detail: (
    args: DeviceActionArguments,
    context: DeviceActionContext,
  ) => DeviceActionDetail;
}

export function answersWithoutDevice(
  registration: DeviceActionRegistration,
  args: DeviceActionArguments,
): boolean {
  const { answersWithoutDevice: answers } = registration;
  return typeof answers === "function" ? answers(args) : answers === true;
}

const LOCAL_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/u;
const DATE = /^\d{4}-\d{2}-\d{2}$/u;

function realLocalTime(value: string): boolean {
  const parsed = Date.parse(`${value.length === 10 ? `${value}T00:00` : value}:00.000Z`);
  return Number.isFinite(parsed) && new Date(parsed).toISOString().slice(0, value.length) === value;
}

function fieldProblem(field: DeviceActionField, value: unknown): boolean {
  switch (field.type) {
    case "string":
      return (
        typeof value !== "string" ||
        value.length === 0 ||
        [...value].length > field.maxLength ||
        value !== value.normalize("NFC") ||
        (field.values !== undefined && !field.values.includes(value)) ||
        (field.format === "local_time" && !(LOCAL_TIME.test(value) && realLocalTime(value))) ||
        (field.format === "date" && !(DATE.test(value) && realLocalTime(value)))
      );
    case "integer":
      return (
        !Number.isSafeInteger(value) ||
        (value as number) < field.minimum ||
        (value as number) > field.maximum
      );
    case "number":
      return (
        typeof value !== "number" ||
        !Number.isFinite(value) ||
        value < field.minimum ||
        value > field.maximum
      );
    case "boolean":
      return typeof value !== "boolean";
    case "string_list":
      return (
        !Array.isArray(value) ||
        value.length > field.maxItems ||
        new Set(value).size !== value.length ||
        value.some(
          (item) =>
            typeof item !== "string" ||
            item.length === 0 ||
            [...item].length > field.maxLength ||
            item !== item.normalize("NFC"),
        )
      );
  }
}

export function validateDeviceActionArguments(
  parameters: DeviceActionParameters,
  input: DeviceActionArguments,
): DeviceActionArguments | undefined {
  if (Object.keys(input).some((name) => !Object.hasOwn(parameters, name))) return undefined;
  const result: Record<string, unknown> = {};
  for (const name of Object.keys(parameters).sort()) {
    const field = parameters[name] as DeviceActionField;
    const value = input[name];
    if (value === undefined) {
      if (field.required) return undefined;
      continue;
    }
    if (fieldProblem(field, value)) return undefined;
    result[name] = field.type === "string_list" ? Object.freeze([...(value as string[])]) : value;
  }
  return Object.freeze(result);
}

export function deviceActionFingerprint(name: string, args: DeviceActionArguments): string {
  const canonical = JSON.stringify(
    Object.keys(args)
      .sort()
      .map((key) => {
        const value = args[key];
        return [key, Array.isArray(value) ? [...(value as string[])].sort() : value];
      }),
  );
  return bytesToHex(sha256(utf8ToBytes(`${name}\n${canonical}`)));
}

export function describeDeviceActionParameters(
  parameters: DeviceActionParameters,
): Readonly<Record<string, unknown>> {
  return Object.freeze(
    Object.fromEntries(
      Object.keys(parameters)
        .sort()
        .map((name) => {
          const field = parameters[name] as DeviceActionField;
          const { type, required, ...limits } = field;
          return [
            name,
            Object.freeze({
              type,
              required,
              ...Object.fromEntries(
                Object.keys(limits)
                  .sort()
                  .map((key) => [key, (limits as Record<string, unknown>)[key]]),
              ),
            }),
          ];
        }),
    ),
  );
}

const CALENDAR_FIELDS = [
  "title",
  "start",
  "end",
  "allDay",
  "calendar",
  "location",
  "notes",
] as const;
const CALENDAR_CHANGEABLE = ["title", "start", "end", "location", "notes"] as const;
const CONTACT_FIELDS = ["givenName", "familyName", "phones", "emails", "organization"] as const;

function recordOf(value: unknown): Readonly<Record<string, unknown>> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Readonly<Record<string, unknown>>)
    : null;
}

function undoCreatedItem(action: string, idKey: string): DeviceActionUndo {
  return (_args, evidence) => {
    const id = evidence[idKey];
    return typeof id === "string" && id !== "" ? { action, arguments: { [idKey]: id } } : null;
  };
}

function undoRestoring(
  action: string,
  idKey: string,
  fields: readonly string[],
  occurrence: boolean,
): DeviceActionUndo {
  return (args, evidence) => {
    const before = recordOf(evidence["before"]);
    const id = args[idKey];
    if (!before || typeof id !== "string") return null;
    const changed = fields.filter((field) => args[field] !== undefined);
    if (changed.length === 0 || changed.some((field) => before[field] === undefined)) return null;
    return {
      action,
      arguments: {
        [idKey]: id,
        ...(occurrence && args["occurrenceStart"] !== undefined
          ? { occurrenceStart: args["occurrenceStart"] }
          : {}),
        ...Object.fromEntries(changed.map((field) => [field, before[field]])),
      },
    };
  };
}

const undoDeletedEvent: DeviceActionUndo = (args, evidence) => {
  const before = recordOf(evidence["before"]);
  if (!before || args["occurrenceStart"] !== undefined) return null;
  const restored = Object.fromEntries(
    CALENDAR_FIELDS.filter((field) => before[field] !== undefined).map((field) => [
      field,
      before[field],
    ]),
  );
  return { action: "calendar.create", arguments: restored };
};

export class DeviceActionRegistry {
  readonly #byName: ReadonlyMap<string, DeviceActionRegistration>;

  constructor(registrations: readonly DeviceActionRegistration[]) {
    const byName = new Map<string, DeviceActionRegistration>();
    for (const registration of registrations) {
      if (
        !DEVICE_ACTION_NAME_PATTERN.test(registration.name) ||
        registration.name.length > 64 ||
        !Number.isSafeInteger(registration.schemaVersion) ||
        registration.schemaVersion < 1 ||
        registration.deviceKinds.length === 0 ||
        registration.deviceKinds.some((kind) => !PAIRED_DEVICE_KINDS.includes(kind)) ||
        DEVICE_ACTION_LOCALES.some(
          (locale) =>
            (
              (registration.confirmLabel && deviceActionLabel(registration.confirmLabel, {}))?.[
                locale
              ] ?? ""
            ).trim().length === 0 ||
            (registration.title?.[locale] ?? "").trim().length === 0 ||
            (registration.declineLabel?.[locale] ?? "").trim().length === 0,
        ) ||
        byName.has(registration.name)
      )
        throw new Error(`DEVICE_ACTION_REGISTRATION_INVALID ${registration.name}`);
      byName.set(registration.name, Object.freeze({ ...registration }));
    }
    for (const registration of byName.values()) {
      const sent = registration.sendsFile;
      if (sent !== undefined && registration.parameters[sent]?.type !== "string")
        throw new Error(`DEVICE_ACTION_REGISTRATION_INVALID ${registration.name}`);
      const lister = registration.target?.listedBy;
      if (lister && byName.get(lister.action)?.actionKind !== "READ")
        throw new Error(`DEVICE_ACTION_REGISTRATION_INVALID ${registration.name}`);
    }
    this.#byName = byName;
  }

  get(name: string): DeviceActionRegistration | undefined {
    return this.#byName.get(name);
  }

  names(): readonly string[] {
    return [...this.#byName.keys()].sort();
  }

  kindOf(
    registration: DeviceActionRegistration,
    args: DeviceActionArguments,
    context: DeviceActionContext,
  ): ActionKind {
    return registration.escalation?.(args, context) ?? registration.actionKind;
  }

  supportedBy(kind: PairedDeviceKind, reported: readonly string[]): readonly string[] {
    return this.names().filter(
      (name) =>
        reported.includes(name) &&
        (this.#byName.get(name) as DeviceActionRegistration).deviceKinds.includes(kind),
    );
  }
}

const text = (maxLength: number, required = true) =>
  ({ type: "string", required, maxLength }) as const;
const localTime = (required = true) =>
  ({ type: "string", required, maxLength: 16, format: "local_time" }) as const;
const choice = (values: readonly string[], required = false) =>
  ({
    type: "string",
    required,
    maxLength: Math.max(...values.map((value) => value.length)),
    values,
  }) as const;
const flag = () => ({ type: "boolean", required: false }) as const;
const searchTerms = () =>
  ({
    type: "string_list",
    required: false,
    maxItems: PHOTO_SEARCH_TERMS_MAXIMUM,
    maxLength: PHOTO_SEARCH_TERM_MAXIMUM,
  }) as const;
const messageTerms = () =>
  ({
    type: "string_list",
    required: false,
    maxItems: MESSAGE_SEARCH_TERMS_MAXIMUM,
    maxLength: MESSAGE_SEARCH_TERM_MAXIMUM,
  }) as const;
const listed = (value: unknown) => (value as readonly string[] | undefined) ?? [];
const never = () => false;

export const HOME_ROUTINE_CATEGORIES: readonly string[] = Object.freeze([
  "air_purifier",
  "fan",
  "humidifier",
  "light",
  "outlet",
  "speaker",
  "switch",
  "television",
  "thermostat",
  "window_covering",
]);

function joined(parts: readonly (string | false | undefined)[], separator: string): string {
  return parts
    .filter((part): part is string => typeof part === "string" && part.length > 0)
    .join(separator);
}

function shownTime(value: string): string {
  return value.replace("T", " ");
}

function period(start: string, end: string | undefined): string {
  if (end === undefined) return start;
  return `${start}–${end.slice(0, 10) === start.slice(0, 10) ? end.slice(11) : end}`;
}

function changes(
  args: DeviceActionArguments,
  labels: Readonly<Record<string, DeviceActionDetail>>,
  locale: DeviceActionLocale,
): string {
  return Object.keys(labels)
    .filter((key) => args[key] !== undefined)
    .map((key) => {
      const value = args[key];
      const shown = Array.isArray(value)
        ? value.join(locale === "en" ? ", " : "、")
        : typeof value === "string"
          ? value.replace(/^(\d{4}-\d{2}-\d{2})T/u, "$1 ")
          : String(value);
      return `${(labels[key] as DeviceActionDetail)[locale]}${locale === "en" ? ": " : "："}${shown}`;
    })
    .join(locale === "en" ? "; " : "；");
}

function detail(build: (locale: DeviceActionLocale) => string): DeviceActionDetail {
  return Object.freeze({ "zh-CN": build("zh-CN"), en: build("en"), ja: build("ja") });
}

const label = (zh: string, en: string, ja: string): DeviceActionDetail =>
  Object.freeze({ "zh-CN": zh, en, ja });

const CALENDAR_LABELS = Object.freeze({
  title: label("标题", "title", "タイトル"),
  start: label("开始", "start", "開始"),
  end: label("结束", "end", "終了"),
  location: label("地点", "location", "場所"),
  notes: label("备注", "notes", "メモ"),
});

const REMINDER_LABELS = Object.freeze({
  due: label("到期", "due", "期限"),
  notes: label("备注", "notes", "メモ"),
  list: label("列表", "list", "リスト"),
});

const CONTACT_LABELS = Object.freeze({
  givenName: label("名", "given name", "名"),
  familyName: label("姓", "family name", "姓"),
  phones: label("电话", "phones", "電話"),
  emails: label("邮箱", "emails", "メール"),
  organization: label("公司", "organization", "会社"),
});

const HOME_LABELS = Object.freeze({
  on: label("开关", "power", "電源"),
  level: label("亮度或开合", "level", "レベル"),
  targetTemperature: label("目标温度", "target temperature", "設定温度"),
  locked: label("上锁", "locked", "施錠"),
});

function named(context: DeviceActionContext, key: string): string {
  return String(context.target?.[key] ?? "");
}

function eventPeriod(context: DeviceActionContext): string {
  const start = context.target?.["startsAtMs"];
  const end = context.target?.["endsAtMs"];
  if (typeof start !== "number") return "";
  return period(
    context.localTime(start),
    typeof end === "number" ? context.localTime(end) : undefined,
  );
}

function invites(context: DeviceActionContext): boolean {
  const known = context.target?.["attendeeCount"];
  return typeof known === "number" && known > 0;
}

const ONLY_CHANGE = label("只改这一次", "this occurrence only", "この回だけ");
const ONLY_DELETE = label("只删这一次", "this occurrence only", "この回だけ");

function occurrence(
  args: DeviceActionArguments,
  context: DeviceActionContext,
  locale: DeviceActionLocale,
  only: DeviceActionDetail,
): string {
  const single = args["occurrenceStart"];
  if (typeof single !== "string") return eventPeriod(context);
  const shown = shownTime(single);
  return locale === "en" ? `${shown} (${only.en})` : `${shown}（${only[locale]}）`;
}

function homeSafety(_args: DeviceActionArguments, context: DeviceActionContext): boolean {
  return !HOME_ROUTINE_CATEGORIES.includes(named(context, "category"));
}

const APPLE_DEVICES: readonly PairedDeviceKind[] = ["iphone", "mac"];
const CALENDAR_TARGET: DeviceActionTarget = {
  mirrorKind: "calendar_event",
  idKey: "eventId",
  listedBy: { action: "calendar.read", list: "events" },
};
const PHONE_AND_WATCH: readonly PairedDeviceKind[] = ["iphone", "watch"];
const HOME_TARGET: DeviceActionTarget = {
  mirrorKind: "home_accessory",
  idKey: "accessoryId",
  listedBy: { action: "home.read", list: "accessories" },
};
const MAC: readonly PairedDeviceKind[] = ["mac"];
const MAC_APP_STEPS = ["click", "type", "shortcut"] as const;
const MAC_APP_CONSEQUENCES = {
  spends: "PURCHASE_OR_FUNDS",
  sends: "COMMUNICATE",
  deletes: "DELETE",
  unsure: "COMMUNICATE",
} as const satisfies Readonly<Record<string, ActionKind>>;
const MAC_APP_STEP_PARAMETERS: DeviceActionParameters = Object.freeze({
  job: text(64),
  app: text(200),
  step: choice(MAC_APP_STEPS, true),
  element: text(200, false),
  label: text(200, false),
  text: text(4000, false),
  keys: { type: "string_list", required: false, maxItems: 5, maxLength: 20 },
});

function macAppStep(args: DeviceActionArguments): DeviceActionDetail {
  const app = String(args["app"]);
  const place = typeof args["label"] === "string" ? args["label"] : "";
  const written = typeof args["text"] === "string" ? args["text"] : "";
  const keys = Array.isArray(args["keys"]) ? args["keys"].join("+") : "";
  return detail((locale) => {
    if (locale === "en") {
      if (args["step"] === "type")
        return joined([joined([`Type in ${app}`, place && `(${place})`], " "), written], ": ");
      if (args["step"] === "shortcut") return `Press ${keys} in ${app}`;
      return place ? `Click "${place}" in ${app}` : `Click something without a name in ${app}`;
    }
    if (locale === "ja") {
      if (args["step"] === "type")
        return joined([joined([`${app} に入力`, place && `（${place}）`], ""), written], "：");
      if (args["step"] === "shortcut") return `${app} で ${keys} を押す`;
      return place ? `${app} の「${place}」をクリック` : `${app} の名前のない項目をクリック`;
    }
    if (args["step"] === "type")
      return joined([joined([`在 ${app} 里填字`, place && `（${place}）`], ""), written], "：");
    if (args["step"] === "shortcut") return `在 ${app} 里按 ${keys}`;
    return place ? `点 ${app} 里的“${place}”` : `点 ${app} 里一处没写名字的地方`;
  });
}

const undoMacAppChange: DeviceActionUndo = (_args, evidence) => {
  const copy = recordOf(evidence["done"])?.["copy"];
  return typeof copy === "string" && copy !== ""
    ? { action: "mac_app.put_back", arguments: { copy } }
    : null;
};

const FILE_FIELDS = Object.freeze({
  listedBy: { action: "files.find", list: "files" },
  mirrorKind: null,
  idKey: "fileId",
}) satisfies DeviceActionTarget;
const FOLDER_FIELDS = Object.freeze({
  listedBy: { action: "files.find", list: "folders" },
  mirrorKind: null,
  idKey: "folderId",
}) satisfies DeviceActionTarget;

const undoFileChange =
  (kind: "saved" | "changed" | "deleted"): DeviceActionUndo =>
  (args, evidence) => {
    const before = recordOf(evidence["before"]);
    const changeId = before?.["changeId"];
    const name = before?.["name"] ?? args["name"];
    if (typeof changeId !== "string" || typeof name !== "string") return null;
    return { action: "files.undo", arguments: { changeId, name, kind } };
  };

function openingFolder(
  args: DeviceActionArguments,
  plain: DeviceActionDetail,
  opening: DeviceActionDetail,
): DeviceActionDetail {
  return args["allowChange"] === true ? opening : plain;
}

function folderAsked(
  args: DeviceActionArguments,
  folder: string,
  wish: DeviceActionDetail,
  plain: DeviceActionDetail,
): DeviceActionDetail {
  if (args["allowChange"] !== true) return plain;
  return label(
    `“${folder}”现在“只能看”。${wish["zh-CN"]}`,
    `"${folder}" is view only now. ${wish.en}`,
    `「${folder}」は今「見るだけ」です。${wish.ja}`,
  );
}

function savedPlace(args: DeviceActionArguments, context: DeviceActionContext): string {
  return joined([named(context, "name"), args["path"] as string | undefined], "/");
}

export const DEVICE_ACTION_REGISTRATIONS: readonly DeviceActionRegistration[] = Object.freeze([
  {
    name: "alarm.list",
    schemaVersion: 1,
    deviceKinds: ["iphone"],
    parameters: {},
    target: null,
    actionKind: "READ",
    escalation: null,
    ownerPresence: never,
    recipients: null,
    resultOrigin: "owner",
    readBack: "none",
    snapshotBefore: false,
    reversible: true,
    usage: TOOL_RESULT_DEVICE_ACTION_USAGE_ALARM_LIST.text,
    title: label("读取闹钟", "Read alarms", "アラームを読む"),
    confirmLabel: label("读取", "Read", "読み取る"),
    declineLabel: label("不读", "Don't read", "読まない"),
    detail: () =>
      label(
        "读取 Himawari 设的闹钟",
        "Read the alarms Himawari set",
        "Himawari が設定したアラームを読む",
      ),
  },
  {
    name: "access.ask",
    schemaVersion: 1,
    deviceKinds: ["iphone", "mac"],
    parameters: { access: text(64) },
    target: null,
    actionKind: "READ",
    escalation: null,
    ownerPresence: never,
    recipients: null,
    resultOrigin: "owner",
    readBack: "none",
    snapshotBefore: false,
    reversible: true,
    asksAccess: "access",
    usage: TOOL_RESULT_DEVICE_ACTION_USAGE_ACCESS_ASK.text,
    title: label("请你给一样权限", "Ask you for access", "アクセスの許可をお願い"),
    confirmLabel: label("继续", "Continue", "続ける"),
    declineLabel: label("先不给", "Not now", "今はしない"),
    detail: () =>
      label(
        "在这台设备上请你给一样权限",
        "Ask you for access on this device",
        "このデバイスでアクセスの許可をお願いする",
      ),
  },
  {
    name: "location.current",
    schemaVersion: 1,
    deviceKinds: ["iphone"],
    parameters: {},
    target: null,
    actionKind: "READ",
    escalation: null,
    ownerPresence: never,
    recipients: null,
    resultOrigin: "owner",
    readBack: "none",
    snapshotBefore: false,
    reversible: true,
    usage: TOOL_RESULT_DEVICE_ACTION_USAGE_LOCATION_CURRENT.text,
    title: label("读取现在的位置", "Read current location", "現在地を読む"),
    confirmLabel: label("读取", "Read", "読み取る"),
    declineLabel: label("不读", "Don't read", "読まない"),
    detail: () =>
      label(
        "在这台 iPhone 上定一次位，读出你现在在哪",
        "Locate this iPhone once to read where you are now",
        "この iPhone で一度測位して現在地を読む",
      ),
  },
  {
    name: "health.read",
    schemaVersion: 1,
    deviceKinds: ["iphone"],
    parameters: {
      from: localTime(),
      to: localTime(),
      kinds: {
        type: "string_list",
        required: false,
        maxItems: HEALTH_READ_KINDS_MAXIMUM,
        maxLength: HEALTH_KIND_MAXIMUM,
      },
      each: choice(HEALTH_READ_STEPS),
    },
    target: null,
    actionKind: "READ",
    escalation: null,
    ownerPresence: never,
    recipients: null,
    resultOrigin: "owner",
    readBack: "none",
    snapshotBefore: false,
    reversible: true,
    usage: TOOL_RESULT_DEVICE_ACTION_USAGE_HEALTH_READ.text,
    readsSense: "body",
    answersWithoutDevice: true,
    title: label("读取健康数据", "Read health data", "ヘルスケアのデータを読む"),
    confirmLabel: label("读取", "Read", "読み取る"),
    declineLabel: label("不读", "Don't read", "読まない"),
    detail: (args) =>
      detail((locale) => {
        const when = period(shownTime(String(args["from"])), shownTime(String(args["to"])));
        if (locale === "en") return `Read Health on this iPhone: ${when}`;
        if (locale === "ja") return `この iPhone のヘルスケアを読む：${when}`;
        return `读这台 iPhone 的健康数据：${when}`;
      }),
  },
  {
    name: "photos.find",
    schemaVersion: 1,
    deviceKinds: ["iphone"],
    parameters: {
      from: localTime(false),
      to: localTime(false),
      asked: text(200),
      near: text(120, false),
      words: searchTerms(),
      scenes: searchTerms(),
      kind: choice(PHOTO_KINDS),
      skip: { type: "integer", required: false, minimum: 0, maximum: PHOTO_SKIP_MAXIMUM },
    },
    target: null,
    actionKind: "READ",
    escalation: null,
    ownerPresence: never,
    recipients: null,
    resultOrigin: "external",
    readBack: "none",
    snapshotBefore: false,
    reversible: true,
    usage: TOOL_RESULT_DEVICE_ACTION_USAGE_PHOTOS_FIND.text,
    readsSense: "vision",
    bringsFiles: true,
    title: label("找照片", "Find photos", "写真を探す"),
    abilityTitle: label("找照片、看照片", "Find and look at photos", "写真を探す・見る"),
    confirmLabel: label("找", "Find", "探す"),
    declineLabel: label("不找", "Don't find", "探さない"),
    detail: (args) =>
      detail((locale) => {
        const { asked } = args;
        if (locale === "en") return `Find photos on this iPhone: ${asked}`;
        if (locale === "ja") return `この iPhone の写真を探す：${asked}`;
        return `在这台 iPhone 的照片里找：${asked}`;
      }),
  },
  {
    name: PHONE_ERRAND_ACTION,
    schemaVersion: 1,
    deviceKinds: ["iphone"],
    parameters: {
      app: text(PHONE_ERRAND_APP_CHARACTERS),
      goal: text(PHONE_ERRAND_GOAL_CHARACTERS),
      minutes: {
        type: "integer",
        required: true,
        minimum: 1,
        maximum: PHONE_ERRAND_MINUTES_AT_MOST,
      },
      again: { type: "boolean", required: false },
    },
    target: null,
    actionKind: "READ",
    escalation: null,
    ownerPresence: never,
    asksFirst: {
      type: PHONE_APP_TARGET,
      named: "app",
      permission: (app) =>
        label(
          `用你的手机操作“${app}”，只看只查`,
          `Use “${app}” on your phone, only to look things up`,
          `iPhone の「${app}」を操作して調べる（見るだけ）`,
        ),
    },
    takesMinutes: "minutes",
    tells: phoneErrandTold,
    recipients: null,
    resultOrigin: "external",
    readBack: "none",
    snapshotBefore: false,
    reversible: true,
    usage: TOOL_RESULT_DEVICE_ACTION_USAGE_PHONE_APPS_LOOK_UP.text,
    title: label("用手机里的 App 查", "Look it up in a phone app", "iPhone のアプリで調べる"),
    abilityTitle: label(
      "用手机里的 App 看和查",
      "Look things up in your phone apps",
      "iPhone のアプリで見る・調べる",
    ),
    confirmLabel: label("只这一次", "Just This Once", "今回だけ"),
    declineLabel: label("不用", "Not Now", "使わない"),
    detail: (args) =>
      detail((locale) => {
        const { app, goal } = args;
        if (locale === "en") return `In “${app}” on this iPhone: ${goal}`;
        if (locale === "ja") return `この iPhone の「${app}」で調べる：${goal}`;
        return `在这台 iPhone 的“${app}”里查：${goal}`;
      }),
  },
  {
    name: "photos.open",
    schemaVersion: 1,
    deviceKinds: ["iphone"],
    parameters: { photoId: text(128) },
    target: null,
    actionKind: "READ",
    escalation: null,
    ownerPresence: never,
    recipients: null,
    resultOrigin: "external",
    readBack: "none",
    snapshotBefore: false,
    reversible: true,
    usage: TOOL_RESULT_DEVICE_ACTION_USAGE_PHOTOS_OPEN.text,
    readsSense: "vision",
    bringsFiles: true,
    title: label("看照片", "Look at a photo", "写真を見る"),
    followsAbility: "photos.find",
    confirmLabel: label("看", "Look", "見る"),
    declineLabel: label("不看", "Don't look", "見ない"),
    detail: () =>
      label(
        "取这台 iPhone 上挑中的一张照片的原图",
        "Get the original of one chosen photo on this iPhone",
        "この iPhone で選んだ写真1枚の元の画像を取り出す",
      ),
  },
  {
    name: "messages.find",
    schemaVersion: 1,
    deviceKinds: ["mac"],
    parameters: {
      words: messageTerms(),
      people: messageTerms(),
      from: localTime(false),
      to: localTime(false),
      chatId: text(MESSAGE_CHAT_ID_MAXIMUM, false),
      skip: { type: "integer", required: false, minimum: 0, maximum: MESSAGE_SKIP_MAXIMUM },
      waitForMac: { type: "boolean", required: false },
    },
    target: null,
    actionKind: "READ",
    escalation: null,
    ownerPresence: never,
    recipients: null,
    resultOrigin: "external",
    readBack: "none",
    snapshotBefore: false,
    reversible: true,
    usage: TOOL_RESULT_DEVICE_ACTION_USAGE_MESSAGES_FIND.text,
    answersWithoutDevice: (args) => args["waitForMac"] !== true,
    waitsSeconds: (args) => (args["waitForMac"] === true ? MESSAGE_WAIT_SECONDS : null),
    title: label("找信息", "Find messages", "メッセージを探す"),
    confirmLabel: label("找", "Find", "探す"),
    declineLabel: label("不找", "Don't find", "探さない"),
    detail: (args) =>
      detail((locale) => {
        const sought = [...listed(args["people"]), ...listed(args["words"])].join(
          locale === "en" ? ", " : "、",
        );
        if (locale === "en") return joined(["Look in Messages on this Mac", sought], ": ");
        if (locale === "ja") return joined(["この Mac の“メッセージ”の中を探す", sought], "：");
        return joined(["在这台 Mac 的“信息”里找", sought], "：");
      }),
  },
  {
    name: "files.find",
    schemaVersion: 1,
    deviceKinds: APPLE_DEVICES,
    parameters: {
      words: {
        type: "string_list",
        required: false,
        maxItems: FILE_SEARCH_TERMS_MAXIMUM,
        maxLength: FILE_SEARCH_TERM_MAXIMUM,
      },
      types: {
        type: "string_list",
        required: false,
        maxItems: FILE_SEARCH_TERMS_MAXIMUM,
        maxLength: FILE_SEARCH_TERM_MAXIMUM,
      },
      from: localTime(false),
      to: localTime(false),
      folderId: text(128, false),
      skip: { type: "integer", required: false, minimum: 0, maximum: FILE_SKIP_MAXIMUM },
    },
    target: null,
    actionKind: "READ",
    escalation: null,
    ownerPresence: never,
    recipients: null,
    resultOrigin: "external",
    readBack: "none",
    snapshotBefore: false,
    reversible: true,
    usage: TOOL_RESULT_DEVICE_ACTION_USAGE_FILES_FIND.text,
    title: label("找文件", "Find files", "ファイルを探す"),
    abilityTitle: label("找文件、看文件", "Find and read files", "ファイルを探す・見る"),
    confirmLabel: label("找", "Find", "探す"),
    declineLabel: label("不找", "Don't find", "探さない"),
    detail: (args) =>
      detail((locale) => {
        const words = (args["words"] as readonly string[] | undefined) ?? [];
        const sought = words.join(locale === "en" ? ", " : "、");
        if (locale === "en") return joined(["Look in the folders you choose", sought], ": ");
        if (locale === "ja") return joined(["選んだフォルダの中を探す", sought], "：");
        return joined(["在你选的文件夹里找", sought], "：");
      }),
  },
  {
    name: "files.open",
    schemaVersion: 1,
    deviceKinds: APPLE_DEVICES,
    parameters: { fileId: text(FILE_ID_MAXIMUM) },
    target: FILE_FIELDS,
    actionKind: "READ",
    escalation: null,
    ownerPresence: never,
    recipients: null,
    resultOrigin: "external",
    readBack: "none",
    snapshotBefore: false,
    reversible: true,
    usage: TOOL_RESULT_DEVICE_ACTION_USAGE_FILES_OPEN.text,
    bringsFiles: true,
    title: label("看文件", "Read a file", "ファイルを見る"),
    followsAbility: "files.find",
    confirmLabel: label("看", "Read", "見る"),
    declineLabel: label("不看", "Don't read", "見ない"),
    detail: (_args, context) => {
      const name = named(context, "name");
      const folder = named(context, "folder");
      return label(
        `取“${folder}”里的“${name}”`,
        `Get "${name}" from "${folder}"`,
        `「${folder}」の「${name}」を取り出す`,
      );
    },
  },
  {
    name: "files.save",
    schemaVersion: 1,
    deviceKinds: APPLE_DEVICES,
    parameters: {
      folderId: text(128),
      path: text(FILE_PATH_MAXIMUM, false),
      name: text(FILE_NAME_MAXIMUM),
      file: text(FILE_PATH_MAXIMUM),
      replace: flag(),
      allowChange: flag(),
    },
    target: FOLDER_FIELDS,
    actionKind: "CREATE_OR_UPDATE",
    escalation: null,
    ownerPresence: never,
    asksEachTime: (args) => args["replace"] === true || args["allowChange"] === true,
    recipients: null,
    resultOrigin: "owner",
    readBack: "read_item",
    snapshotBefore: true,
    reversible: true,
    undo: undoFileChange("saved"),
    usage: TOOL_RESULT_DEVICE_ACTION_USAGE_FILES_SAVE.text,
    sendsFile: "file",
    title: label("存文件", "Save a file", "ファイルを保存"),
    followsAbility: "files.find",
    confirmLabel: (args) =>
      openingFolder(
        args,
        args["replace"] === true
          ? label("盖掉", "Replace", "置き換える")
          : label("存进去", "Save", "保存"),
        label("改成“能看能改”，存进去", "Allow changes and save", "「見る・変更」にして保存"),
      ),
    declineLabel: label("不存", "Don't save", "保存しない"),
    detail: (args, context) => {
      const name = String(args["name"]);
      const place = savedPlace(args, context);
      const replacing = args["replace"] === true;
      return folderAsked(
        args,
        named(context, "name"),
        replacing
          ? label(
              `要让我用新的盖掉里面的“${name}”吗？原来的先留一份。`,
              `Can I replace "${name}" in it with the new one? I'll keep a copy of the old one first.`,
              `中の「${name}」を新しいもので置き換えてもいいですか？元のものは先に控えを残します。`,
            )
          : label(
              `要让我把“${name}”存进去吗？`,
              `Can I save "${name}" there?`,
              `「${name}」を保存してもいいですか？`,
            ),
        replacing
          ? label(
              `用新的盖掉“${place}”里的“${name}”，原来的先留一份`,
              `Replace "${name}" in "${place}" with the new one, keeping a copy of the old one first`,
              `「${place}」の「${name}」を新しいもので置き換える。元のものは先に控えを残す`,
            )
          : label(
              `把“${name}”存进“${place}”`,
              `Save "${name}" to "${place}"`,
              `「${name}」を「${place}」に保存`,
            ),
      );
    },
  },
  {
    name: "files.change",
    schemaVersion: 1,
    deviceKinds: APPLE_DEVICES,
    parameters: {
      fileId: text(FILE_ID_MAXIMUM),
      version: text(64),
      file: text(FILE_PATH_MAXIMUM),
      allowChange: flag(),
    },
    target: FILE_FIELDS,
    actionKind: "CREATE_OR_UPDATE",
    escalation: null,
    ownerPresence: never,
    asksEachTime: (args) => args["allowChange"] === true,
    recipients: null,
    resultOrigin: "owner",
    readBack: "read_item",
    snapshotBefore: true,
    reversible: true,
    undo: undoFileChange("changed"),
    usage: TOOL_RESULT_DEVICE_ACTION_USAGE_FILES_CHANGE.text,
    sendsFile: "file",
    title: label("改文件", "Change a file", "ファイルを変更"),
    followsAbility: "files.find",
    confirmLabel: (args) =>
      openingFolder(
        args,
        label("改", "Change", "変更"),
        label("改成“能看能改”，照改", "Allow changes and go ahead", "「見る・変更」にして変更"),
      ),
    declineLabel: label("不改", "Don't change", "変更しない"),
    detail: (args, context) => {
      const name = named(context, "name");
      const folder = named(context, "folder");
      return folderAsked(
        args,
        folder,
        label(
          `要让我改里面的“${name}”吗？原来的先留一份。`,
          `Can I change "${name}" in it? I'll keep a copy of the old one first.`,
          `中の「${name}」を変更してもいいですか？元のものは先に控えを残します。`,
        ),
        label(
          `改“${folder}”里的“${name}”，原来的先留一份`,
          `Change "${name}" in "${folder}", keeping a copy of the old one first`,
          `「${folder}」の「${name}」を変更。元のものは先に控えを残す`,
        ),
      );
    },
  },
  {
    name: "files.delete",
    schemaVersion: 1,
    deviceKinds: APPLE_DEVICES,
    parameters: { fileId: text(FILE_ID_MAXIMUM), allowChange: flag() },
    target: FILE_FIELDS,
    actionKind: "DELETE",
    escalation: null,
    ownerPresence: never,
    asksEachTime: () => true,
    recipients: null,
    resultOrigin: "owner",
    readBack: "confirm_absent",
    snapshotBefore: true,
    reversible: true,
    undo: undoFileChange("deleted"),
    usage: TOOL_RESULT_DEVICE_ACTION_USAGE_FILES_DELETE.text,
    title: label("删文件", "Delete a file", "ファイルを削除"),
    followsAbility: "files.find",
    confirmLabel: (args) =>
      openingFolder(
        args,
        label("删掉", "Delete", "削除"),
        label("改成“能看能改”，删掉", "Allow changes and delete", "「見る・変更」にして削除"),
      ),
    declineLabel: label("不删", "Don't delete", "削除しない"),
    detail: (args, context) => {
      const name = named(context, "name");
      const folder = named(context, "folder");
      return folderAsked(
        args,
        folder,
        label(
          `要让我删掉里面的“${name}”吗？`,
          `Can I delete "${name}" in it?`,
          `中の「${name}」を削除してもいいですか？`,
        ),
        label(
          `删掉“${folder}”里的“${name}”`,
          `Delete "${name}" from "${folder}"`,
          `「${folder}」の「${name}」を削除`,
        ),
      );
    },
  },
  {
    name: "files.undo",
    schemaVersion: 1,
    deviceKinds: APPLE_DEVICES,
    parameters: {
      changeId: text(128),
      name: text(FILE_NAME_MAXIMUM),
      kind: choice(["saved", "changed", "deleted"], true),
    },
    target: null,
    actionKind: "CREATE_OR_UPDATE",
    escalation: null,
    ownerPresence: never,
    recipients: null,
    resultOrigin: "owner",
    readBack: "read_state",
    snapshotBefore: false,
    reversible: true,
    undoOnly: true,
    title: label("撤回对文件的改动", "Undo a file change", "ファイルの変更を元に戻す"),
    followsAbility: "files.find",
    confirmLabel: label("撤回", "Undo", "元に戻す"),
    declineLabel: label("不撤回", "Don't undo", "元に戻さない"),
    detail: ({ name, kind }) =>
      kind === "saved"
        ? label(
            `拿掉刚存进去的“${name}”`,
            `Take back "${name}", which was just saved`,
            `保存したばかりの「${name}」を取り除く`,
          )
        : kind === "deleted"
          ? label(
              `把删掉的“${name}”放回去`,
              `Put back the deleted "${name}"`,
              `削除した「${name}」を戻す`,
            )
          : label(
              `把“${name}”换回原来的`,
              `Put back the old "${name}"`,
              `「${name}」を元の内容に戻す`,
            ),
  },
  {
    name: "device.status",
    schemaVersion: 1,
    deviceKinds: ["iphone"],
    parameters: {},
    target: null,
    actionKind: "READ",
    escalation: null,
    ownerPresence: never,
    recipients: null,
    resultOrigin: "owner",
    readBack: "none",
    snapshotBefore: false,
    reversible: true,
    usage: TOOL_RESULT_DEVICE_ACTION_USAGE_DEVICE_STATUS.text,
    title: label("读取设备状态", "Read device status", "端末の状態を読む"),
    confirmLabel: label("读取", "Read", "読み取る"),
    declineLabel: label("不读", "Don't read", "読まない"),
    detail: () =>
      label(
        "读这台 iPhone 的电量、联网方式和声音输出",
        "Read this iPhone's battery, network and audio output",
        "この iPhone の電池、通信、音声出力を読む",
      ),
  },
  {
    name: "alarm.set",
    schemaVersion: 1,
    deviceKinds: ["iphone"],
    parameters: { time: localTime(), label: text(120, false) },
    target: null,
    actionKind: "CREATE_OR_UPDATE",
    escalation: null,
    ownerPresence: never,
    recipients: null,
    resultOrigin: "owner",
    readBack: "read_item",
    snapshotBefore: false,
    reversible: true,
    title: label("设闹钟", "Set alarms", "アラームを設定"),
    confirmLabel: label("设闹钟", "Set alarm", "アラームを設定"),
    declineLabel: label("不设", "Don't set", "設定しない"),
    detail: (args) =>
      detail((locale) => {
        const at = shownTime(String(args["time"]));
        const name = args["label"] as string | undefined;
        if (locale === "en") return joined([`Set alarm: ${at}`, name && `"${name}"`], " ");
        if (locale === "ja") return joined([`アラームを設定：${at}`, name && `「${name}」`], " ");
        return joined([`设闹钟：${at}`, name && `“${name}”`], " ");
      }),
  },
  {
    name: "calendar.read",
    schemaVersion: 1,
    deviceKinds: APPLE_DEVICES,
    parameters: { from: localTime(), to: localTime() },
    target: null,
    actionKind: "READ",
    escalation: null,
    ownerPresence: never,
    recipients: null,
    resultOrigin: "owner",
    readBack: "none",
    snapshotBefore: false,
    reversible: true,
    usage: TOOL_RESULT_DEVICE_ACTION_USAGE_CALENDAR_READ.text,
    title: label("读取日程", "Read events", "予定を読む"),
    confirmLabel: label("读取", "Read", "読み取る"),
    declineLabel: label("不读", "Don't read", "読まない"),
    detail: (args) =>
      detail((locale) => {
        const when = period(shownTime(String(args["from"])), shownTime(String(args["to"])));
        if (locale === "en") return `Read events: ${when}`;
        if (locale === "ja") return `予定を読む：${when}`;
        return `读取日程：${when}`;
      }),
  },
  {
    name: "calendar.create",
    schemaVersion: 1,
    deviceKinds: APPLE_DEVICES,
    parameters: {
      title: text(200),
      start: localTime(),
      end: localTime(),
      allDay: flag(),
      calendar: text(120, false),
      location: text(200, false),
      notes: text(2000, false),
    },
    target: null,
    actionKind: "CREATE_OR_UPDATE",
    escalation: null,
    ownerPresence: never,
    recipients: null,
    resultOrigin: "owner",
    readBack: "read_item",
    snapshotBefore: false,
    reversible: true,
    undo: undoCreatedItem("calendar.delete", "eventId"),
    title: label("新建日程", "Create events", "予定を作成"),
    confirmLabel: label("加进日历", "Add", "追加"),
    declineLabel: label("不加", "Don't add", "追加しない"),
    detail: (args) =>
      detail((locale) => {
        const when = period(shownTime(String(args["start"])), shownTime(String(args["end"])));
        if (locale === "en") return `Create event "${args["title"]}": ${when}`;
        if (locale === "ja") return `予定「${args["title"]}」を作成：${when}`;
        return `新建日程“${args["title"]}”：${when}`;
      }),
  },
  {
    name: "calendar.delete",
    schemaVersion: 1,
    deviceKinds: APPLE_DEVICES,
    parameters: { eventId: text(256), occurrenceStart: localTime(false) },
    target: CALENDAR_TARGET,
    usage: TOOL_RESULT_DEVICE_ACTION_USAGE_CALENDAR_CHANGE.text,
    actionKind: "DELETE",
    escalation: null,
    ownerPresence: (_args, context) => invites(context),
    recipients: null,
    resultOrigin: "owner",
    readBack: "confirm_absent",
    snapshotBefore: true,
    reversible: true,
    undo: undoDeletedEvent,
    title: label("删除日程", "Delete events", "予定を削除"),
    confirmLabel: label("删掉", "Delete", "削除"),
    declineLabel: label("不删", "Don't delete", "削除しない"),
    detail: (args, context) =>
      detail((locale) => {
        const title = named(context, "title");
        const at = occurrence(args, context, locale, ONLY_DELETE);
        if (locale === "en") return joined([`Delete event "${title}"`, at], ": ");
        if (locale === "ja") return joined([`予定「${title}」を削除`, at], "：");
        return joined([`删除日程“${title}”`, at], "：");
      }),
  },
  {
    name: "calendar.update",
    schemaVersion: 1,
    deviceKinds: APPLE_DEVICES,
    parameters: {
      eventId: text(256),
      occurrenceStart: localTime(false),
      title: text(200, false),
      start: localTime(false),
      end: localTime(false),
      location: text(200, false),
      notes: text(2000, false),
    },
    target: CALENDAR_TARGET,
    usage: TOOL_RESULT_DEVICE_ACTION_USAGE_CALENDAR_CHANGE.text,
    actionKind: "CREATE_OR_UPDATE",
    escalation: (_args, context) => (invites(context) ? "COMMUNICATE" : null),
    ownerPresence: (_args, context) => invites(context),
    recipients: null,
    resultOrigin: "owner",
    readBack: "read_item",
    snapshotBefore: true,
    reversible: true,
    undo: undoRestoring("calendar.update", "eventId", CALENDAR_CHANGEABLE, true),
    title: label("修改日程", "Change events", "予定を変更"),
    confirmLabel: label("改掉", "Change", "変更"),
    declineLabel: label("不改", "Don't change", "変更しない"),
    detail: (args, context) =>
      detail((locale) => {
        const title = named(context, "title");
        const at = occurrence(args, context, locale, ONLY_CHANGE);
        const changed = changes(args, CALENDAR_LABELS, locale);
        if (locale === "en")
          return joined([joined([`Change event "${title}"`, at && `(${at})`], " "), changed], ": ");
        if (locale === "ja")
          return joined([joined([`予定「${title}」`, at && `（${at}）`], ""), changed], "を変更：");
        return joined([joined([`修改日程“${title}”`, at && `（${at}）`], ""), changed], "：");
      }),
  },
  {
    name: "contact.search",
    schemaVersion: 1,
    deviceKinds: APPLE_DEVICES,
    parameters: { query: text(100) },
    target: null,
    actionKind: "READ",
    escalation: null,
    ownerPresence: never,
    recipients: null,
    resultOrigin: "owner",
    readBack: "none",
    snapshotBefore: false,
    reversible: true,
    usage: TOOL_RESULT_DEVICE_ACTION_USAGE_CONTACT_SEARCH.text,
    title: label("查找联系人", "Find contacts", "連絡先を探す"),
    confirmLabel: label("查找", "Find", "探す"),
    declineLabel: label("不查", "Don't find", "探さない"),
    detail: (args) =>
      detail((locale) => {
        if (locale === "en") return `Find contacts: ${args["query"]}`;
        if (locale === "ja") return `連絡先を探す：${args["query"]}`;
        return `查找联系人：${args["query"]}`;
      }),
  },
  {
    name: "contact.update",
    schemaVersion: 1,
    deviceKinds: APPLE_DEVICES,
    parameters: {
      contactId: text(256),
      givenName: text(100, false),
      familyName: text(100, false),
      phones: { type: "string_list", required: false, maxItems: 20, maxLength: 64 },
      emails: { type: "string_list", required: false, maxItems: 20, maxLength: 254 },
      organization: text(200, false),
    },
    target: {
      mirrorKind: "contact",
      idKey: "contactId",
      listedBy: { action: "contact.search", list: "contacts" },
    },
    usage: TOOL_RESULT_DEVICE_ACTION_USAGE_CONTACT_UPDATE.text,
    actionKind: "CREATE_OR_UPDATE",
    escalation: null,
    ownerPresence: never,
    recipients: null,
    resultOrigin: "owner",
    readBack: "read_item",
    snapshotBefore: true,
    reversible: true,
    undo: undoRestoring("contact.update", "contactId", CONTACT_FIELDS, false),
    title: label("修改联系人", "Change contacts", "連絡先を変更"),
    confirmLabel: label("改掉", "Change", "変更"),
    declineLabel: label("不改", "Don't change", "変更しない"),
    detail: (args, context) =>
      detail((locale) => {
        const name = named(context, "name");
        const changed = changes(args, CONTACT_LABELS, locale);
        if (locale === "en") return joined([`Update contact "${name}"`, changed], ": ");
        if (locale === "ja") return joined([`連絡先「${name}」を更新`, changed], "：");
        return joined([`修改联系人“${name}”`, changed], "：");
      }),
  },
  {
    name: "device_reminder.complete",
    schemaVersion: 1,
    deviceKinds: APPLE_DEVICES,
    parameters: { reminderId: text(256) },
    target: {
      mirrorKind: "reminder",
      idKey: "reminderId",
      listedBy: { action: "device_reminder.read", list: "reminders" },
    },
    actionKind: "CREATE_OR_UPDATE",
    escalation: null,
    ownerPresence: never,
    recipients: null,
    resultOrigin: "owner",
    readBack: "read_item",
    snapshotBefore: false,
    reversible: true,
    usage: TOOL_RESULT_DEVICE_ACTION_USAGE_DEVICE_REMINDER_COMPLETE.text,
    title: label(
      "在“提醒事项”里标成完成",
      "Mark done in Reminders",
      "「リマインダー」で完了にする",
    ),
    confirmLabel: label("标成完成", "Mark done", "完了にする"),
    declineLabel: label("先不标", "Not yet", "まだしない"),
    detail: (_args, context) =>
      detail((locale) => {
        const title = named(context, "title");
        if (locale === "en") return `In Reminders, mark as done: ${title}`;
        if (locale === "ja") return `「リマインダー」で完了にする：${title}`;
        return `在“提醒事项”里标成完成：${title}`;
      }),
  },
  {
    name: "device_reminder.create",
    schemaVersion: 1,
    deviceKinds: APPLE_DEVICES,
    parameters: {
      title: text(200),
      due: localTime(false),
      notes: text(2000, false),
      list: text(120, false),
    },
    target: null,
    actionKind: "CREATE_OR_UPDATE",
    escalation: null,
    ownerPresence: never,
    recipients: null,
    resultOrigin: "owner",
    readBack: "read_item",
    snapshotBefore: false,
    reversible: true,
    usage: TOOL_RESULT_DEVICE_ACTION_USAGE_DEVICE_REMINDER.text,
    title: label("在“提醒事项”里新建", "Create in Reminders", "「リマインダー」に作成"),
    confirmLabel: label("新建", "Create", "作成"),
    declineLabel: label("不建", "Don't create", "作成しない"),
    detail: (args) =>
      detail((locale) => {
        const rest = changes(args, REMINDER_LABELS, locale);
        if (locale === "en") return joined([`In Reminders, create: ${args["title"]}`, rest], "; ");
        if (locale === "ja")
          return joined([`「リマインダー」に作成：${args["title"]}`, rest], "；");
        return joined([`在“提醒事项”里新建：${args["title"]}`, rest], "；");
      }),
  },
  {
    name: "device_reminder.read",
    schemaVersion: 1,
    deviceKinds: APPLE_DEVICES,
    parameters: {
      query: text(200, false),
      list: text(120, false),
      includeCompleted: { type: "boolean", required: false },
    },
    target: null,
    actionKind: "READ",
    escalation: null,
    ownerPresence: never,
    recipients: null,
    resultOrigin: "owner",
    readBack: "none",
    snapshotBefore: false,
    reversible: true,
    usage: TOOL_RESULT_DEVICE_ACTION_USAGE_DEVICE_REMINDER_READ.text,
    title: label("读取“提醒事项”", "Read Reminders", "「リマインダー」を読む"),
    confirmLabel: label("读取", "Read", "読み取る"),
    declineLabel: label("不读", "Don't read", "読まない"),
    detail: (args) =>
      detail((locale) => {
        const where = (args["list"] as string | undefined) ?? "";
        if (locale === "en") return joined(["Read Reminders", where], ": ");
        if (locale === "ja") return joined(["「リマインダー」を読む", where], "：");
        return joined(["读取“提醒事项”", where], "：");
      }),
  },
  {
    name: "home.control",
    schemaVersion: 1,
    deviceKinds: PHONE_AND_WATCH,
    parameters: {
      accessoryId: text(256),
      on: flag(),
      level: { type: "integer", required: false, minimum: 0, maximum: 100 },
      targetTemperature: { type: "number", required: false, minimum: 5, maximum: 40 },
      locked: flag(),
    },
    target: HOME_TARGET,
    usage: TOOL_RESULT_DEVICE_ACTION_USAGE_HOME_CONTROL.text,
    actionKind: "CREATE_OR_UPDATE",
    escalation: (args, context) => (homeSafety(args, context) ? "PHYSICAL_SAFETY" : null),
    ownerPresence: homeSafety,
    recipients: null,
    resultOrigin: "owner",
    readBack: "read_state",
    snapshotBefore: false,
    reversible: false,
    title: label("控制家居", "Control home accessories", "家の機器を操作"),
    confirmLabel: label("照做", "Do it", "実行"),
    declineLabel: label("不做", "Don't", "しない"),
    detail: (args, context) =>
      detail((locale) => {
        const name = joined([named(context, "room"), named(context, "name")], " ");
        const changed = changes(args, HOME_LABELS, locale);
        if (locale === "en") return joined([`Control "${name}"`, changed], ": ");
        if (locale === "ja") return joined([`「${name}」を操作`, changed], "：");
        return joined([`控制“${name}”`, changed], "：");
      }),
  },
  {
    name: "home.read",
    schemaVersion: 1,
    deviceKinds: PHONE_AND_WATCH,
    parameters: { accessoryId: text(256, false), room: text(120, false) },
    target: HOME_TARGET,
    usage: TOOL_RESULT_DEVICE_ACTION_USAGE_HOME_READ.text,
    actionKind: "READ",
    escalation: null,
    ownerPresence: never,
    recipients: null,
    resultOrigin: "owner",
    readBack: "none",
    snapshotBefore: false,
    reversible: true,
    title: label("读取家居状态", "Read home state", "家の状態を読む"),
    confirmLabel: label("读取", "Read", "読み取る"),
    declineLabel: label("不读", "Don't read", "読まない"),
    detail: (args, context) =>
      detail((locale) => {
        const where = named(context, "name") || ((args["room"] as string | undefined) ?? "");
        if (locale === "en") return joined(["Read home state", where], ": ");
        if (locale === "ja") return joined(["家の状態を読む", where], "：");
        return joined(["读取家居状态", where], "：");
      }),
  },
  {
    name: "mac_app.allow",
    schemaVersion: 1,
    deviceKinds: MAC,
    parameters: { bundleId: text(200), app: text(200), task: text(300) },
    target: null,
    actionKind: "CREDENTIAL_OR_ACCESS",
    escalation: null,
    ownerPresence: never,
    recipients: null,
    resultOrigin: "owner",
    readBack: "none",
    snapshotBefore: false,
    reversible: false,
    usage: TOOL_RESULT_DEVICE_ACTION_USAGE_MAC_APP_ALLOW.text,
    title: label("用你 Mac 上的软件", "Use an app on your Mac", "Mac のアプリを使う"),
    card: (args) => {
      const [name, task] = [String(args["app"]), String(args["task"])];
      return {
        title: label(
          `要用你 Mac 上的 ${name}`,
          `Use ${name} on your Mac?`,
          `Mac の ${name} を使います`,
        ),
        body: label(task, task, task),
        macApp: { bundleId: String(args["bundleId"]), name },
      };
    },
    confirmLabel: label("只这一次", "Just this once", "今回だけ"),
    declineLabel: label("不用", "Don't", "使わない"),
    detail: (args) =>
      label(
        `用你 Mac 上的 ${args["app"]}：${args["task"]}`,
        `Use ${args["app"]} on your Mac: ${args["task"]}`,
        `Mac の ${args["app"]} を使う：${args["task"]}`,
      ),
  },
  {
    name: "mac_app.change",
    schemaVersion: 1,
    deviceKinds: MAC,
    parameters: MAC_APP_STEP_PARAMETERS,
    target: null,
    actionKind: "CREATE_OR_UPDATE",
    escalation: null,
    ownerPresence: never,
    recipients: null,
    resultOrigin: "external",
    readBack: "none",
    snapshotBefore: false,
    reversible: true,
    undo: undoMacAppChange,
    usage: TOOL_RESULT_DEVICE_ACTION_USAGE_MAC_APP_CHANGE.text,
    title: label("在 Mac 软件里改东西", "Change things in a Mac app", "Mac のアプリで変更"),
    confirmLabel: label("照做", "Do it", "実行"),
    declineLabel: label("不做", "Don't", "しない"),
    detail: macAppStep,
  },
  {
    name: "mac_app.commit",
    schemaVersion: 1,
    deviceKinds: MAC,
    parameters: {
      ...MAC_APP_STEP_PARAMETERS,
      consequence: choice(Object.keys(MAC_APP_CONSEQUENCES), true),
    },
    target: null,
    actionKind: "COMMUNICATE",
    escalation: (args) =>
      MAC_APP_CONSEQUENCES[args["consequence"] as keyof typeof MAC_APP_CONSEQUENCES] ?? null,
    ownerPresence: never,
    recipients: null,
    resultOrigin: "external",
    readBack: "none",
    snapshotBefore: false,
    reversible: false,
    usage: TOOL_RESULT_DEVICE_ACTION_USAGE_MAC_APP_COMMIT.text,
    title: label(
      "在 Mac 软件里做撤不回的一步",
      "Take a step in a Mac app that can't be undone",
      "Mac のアプリで取り消せない操作",
    ),
    confirmLabel: label("照做", "Do it", "実行"),
    declineLabel: label("不做", "Don't", "しない"),
    detail: macAppStep,
  },
  {
    name: "mac_app.finish",
    schemaVersion: 1,
    deviceKinds: MAC,
    parameters: { job: text(64) },
    target: null,
    actionKind: "READ",
    escalation: null,
    ownerPresence: never,
    recipients: null,
    resultOrigin: "owner",
    readBack: "none",
    snapshotBefore: false,
    reversible: true,
    usage: TOOL_RESULT_DEVICE_ACTION_USAGE_MAC_APP_FINISH.text,
    title: label("用完 Mac 软件", "Finish with a Mac app", "Mac のアプリを終える"),
    confirmLabel: label("收好", "Finish", "終える"),
    declineLabel: label("不收", "Don't", "しない"),
    detail: () =>
      label("用完了，把 Mac 软件还给你", "Done with the Mac app", "Mac のアプリの操作を終える"),
  },
  {
    name: "mac_app.list",
    schemaVersion: 1,
    deviceKinds: MAC,
    parameters: { query: text(100, false) },
    target: null,
    actionKind: "READ",
    escalation: null,
    ownerPresence: never,
    recipients: null,
    resultOrigin: "owner",
    readBack: "none",
    snapshotBefore: false,
    reversible: true,
    usage: TOOL_RESULT_DEVICE_ACTION_USAGE_MAC_APP_LIST.text,
    title: label("看 Mac 上有哪些软件", "See which apps are on your Mac", "Mac のアプリ一覧を見る"),
    confirmLabel: label("看", "Look", "見る"),
    declineLabel: label("不看", "Don't", "見ない"),
    detail: () =>
      label(
        "看你 Mac 上装了哪些软件",
        "See which apps are on your Mac",
        "Mac に入っているアプリを見る",
      ),
  },
  {
    name: "mac_app.look",
    schemaVersion: 1,
    deviceKinds: MAC,
    parameters: { job: text(64), query: text(100, false) },
    target: null,
    actionKind: "READ",
    escalation: null,
    ownerPresence: never,
    recipients: null,
    resultOrigin: "external",
    readBack: "none",
    snapshotBefore: false,
    reversible: true,
    usage: TOOL_RESULT_DEVICE_ACTION_USAGE_MAC_APP_LOOK.text,
    title: label("看 Mac 软件的窗口", "Read a Mac app's window", "Mac のアプリの画面を読む"),
    confirmLabel: label("看", "Look", "見る"),
    declineLabel: label("不看", "Don't", "見ない"),
    detail: () =>
      label("看它正在用的那个窗口", "Read the window it is using", "操作中のウィンドウを読む"),
  },
  {
    name: "mac_app.open",
    schemaVersion: 1,
    deviceKinds: MAC,
    parameters: { bundleId: text(200), app: text(200), fileId: text(FILE_ID_MAXIMUM, false) },
    target: FILE_FIELDS,
    actionKind: "READ",
    escalation: null,
    ownerPresence: never,
    recipients: null,
    resultOrigin: "external",
    readBack: "none",
    snapshotBefore: false,
    reversible: true,
    usage: TOOL_RESULT_DEVICE_ACTION_USAGE_MAC_APP_OPEN.text,
    title: label(
      "在后台打开 Mac 软件",
      "Open a Mac app in the background",
      "Mac のアプリをバックグラウンドで開く",
    ),
    confirmLabel: label("打开", "Open", "開く"),
    declineLabel: label("不打开", "Don't", "開かない"),
    detail: (args, context) =>
      detail((locale) => {
        const what = joined([String(args["app"]), named(context, "name")], "，");
        if (locale === "en") return `Open in the background: ${what}`;
        if (locale === "ja") return `バックグラウンドで開く：${what}`;
        return `在后台打开：${what}`;
      }),
  },
  {
    name: "mac_app.put_back",
    schemaVersion: 1,
    deviceKinds: MAC,
    parameters: { copy: text(64) },
    target: null,
    actionKind: "CREATE_OR_UPDATE",
    escalation: null,
    ownerPresence: never,
    recipients: null,
    resultOrigin: "owner",
    readBack: "none",
    snapshotBefore: false,
    reversible: true,
    title: label("把文件放回去", "Put a file back", "ファイルを元に戻す"),
    confirmLabel: label("放回去", "Put back", "戻す"),
    declineLabel: label("不放", "Don't", "戻さない"),
    detail: () =>
      label("把文件放回改之前的样子", "Put the file back as it was", "ファイルを変更前に戻す"),
  },
]);

export const DEVICE_ACTION_REGISTRY = new DeviceActionRegistry(DEVICE_ACTION_REGISTRATIONS);
