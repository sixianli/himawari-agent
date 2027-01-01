import { createHash, randomBytes } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, readdir, rename, rm } from "node:fs/promises";
import path from "node:path";
import { StringDecoder } from "node:string_decoder";
import { createGunzip } from "node:zlib";
import type { OwnerTimeZoneReader } from "@himawari-agent/application";
import {
  ApplicationPortError,
  type DayPlace,
  DEVICE_MIRROR_EXTERNAL_ID_MAXIMUM,
  DEVICE_MIRROR_KIND_NAMES,
  DEVICE_MIRROR_KINDS,
  DEVICE_MIRROR_SYNC_ID_PATTERN,
  type DecisionLedgerWrite,
  type DeviceConfiguration,
  type DeviceMirrorItemInput,
  type DeviceMirrorKind,
  type GatewayAuthenticationContext,
  HEALTH_FALLBACK_KINDS_MAXIMUM,
  HEALTH_KIND_PATTERN,
  HEALTH_LABEL_MAXIMUM,
  HEALTH_UNIT_MAXIMUM,
  type HealthFallbackDay,
  type HealthFallbackStatus,
  type HealthFigure,
  type HealthOverview,
  isOwnerSpoken,
  isUsageLimitKey,
  isVoiceScore,
  LIMIT_CHANGE_REASON_CODE,
  ownerDayBounds,
  ownerLocalDay,
  ownerLocalInstant,
  PERCEPTION_CAPTURE_SOURCES,
  PERCEPTION_CONFIDENCE_MAXIMUM,
  PERCEPTION_CONFIGURATION_RANGES,
  PERCEPTION_DELETION_TARGET_KINDS,
  PERCEPTION_DEVICE_TIME_MAXIMUM,
  PERCEPTION_EPISODE_ANCHOR_TYPES,
  PERCEPTION_EPISODE_BOUNDARY_TYPES,
  PERCEPTION_EPISODE_ID_PATTERN,
  PERCEPTION_MEDIA_KINDS,
  PERCEPTION_RECORD_ID_PATTERN,
  PERCEPTION_RECORD_TYPE_NAMES,
  PERCEPTION_RECORD_TYPES,
  PERCEPTION_RETENTION_CONFIGURATION,
  PERCEPTION_RETENTION_KEYS,
  PERCEPTION_SENSES,
  PERCEPTION_SPEAKER_KINDS,
  PERCEPTION_TEXT_MAXIMUM,
  PERCEPTION_UTTERANCE_ID_PATTERN,
  type PerceptionCaptureSource,
  type PerceptionConfiguration,
  type PerceptionDayPage,
  type PerceptionDeletion,
  type PerceptionDeletionScope,
  type PerceptionDeletionTarget,
  type PerceptionIngestOutcome,
  type PerceptionMediaKind,
  type PerceptionRecord,
  type PerceptionRecordInput,
  type PerceptionRecordType,
  type PerceptionRetention,
  type PerceptionRetentionKey,
  type PerceptionScope,
  type PerceptionSense,
  type PerceptionSettings,
  type PerceptionSpeakerKind,
  type PerceptionStorePort,
  PORT_ERROR_CODES,
  perceptionSearchEvidenceText,
  perceptionTypesOfSense,
  placesDuring,
  resolvePerceptionOrigin,
  routeThrough,
  type TrackPointInput,
  UPLOAD_BATCH_ID_PATTERN,
  UPLOAD_GRANT_PURPOSES,
  type UploadGrant,
  type UploadGrantPurpose,
  USAGE_LIMIT_KEYS,
  USAGE_LIMITS,
  type UsageLimitKey,
  type UsageLimitView,
  usageLimitState,
  type VoiceGates,
  validatePerceptionFields,
  visitsOf,
} from "@himawari-agent/application";
import type { Coordinate } from "@himawari-agent/domain";
import { PAIRED_DEVICE_ERROR_CODES, PairedDeviceError } from "./paired-device-service.js";

export type PerceptionOutcome = PerceptionIngestOutcome | "sense_off" | "paused";

export interface PerceptionStatus {
  readonly state: "sensing" | "paused" | "off";
  readonly pausedUntil: string | null;
  readonly senses: readonly PerceptionSense[];
  readonly day: string;
  readonly todayCount: number;
}

export type PerceptionSettingsChange =
  | { readonly kind: "sense"; readonly sense: PerceptionSense; readonly enabled: boolean }
  | { readonly kind: "pause"; readonly until: string }
  | { readonly kind: "resume" }
  | {
      readonly kind: "retention";
      readonly key: PerceptionRetentionKey;
      readonly days: number | null;
    }
  | { readonly kind: "limit"; readonly key: string; readonly value: number | null };

export interface PerceptionLimitWarning {
  readonly event: "perception.limit_near" | "perception.limit_reached";
  readonly key: string;
  readonly used: number;
  readonly limit: number;
}

export interface PerceptionServiceOptions {
  readonly store: PerceptionStorePort;
  readonly deviceConfiguration: () => DeviceConfiguration;
  readonly configuration: () => PerceptionConfiguration;
  readonly timeZone: OwnerTimeZoneReader;
  readonly protectText: (input: {
    readonly authentication: GatewayAuthenticationContext;
    readonly idempotencyKey: string;
    readonly content: string;
    readonly dataClassification: "private" | "restricted";
  }) => Promise<string>;
  readonly uploadDirectory: string;
  readonly voiceGates?: () => VoiceGates;
  readonly searchIndex?: {
    readonly version: string;
    readonly rebuildBatch: number;
    readonly termLimit: number;
    readonly readText: (contentRef: string) => Promise<string | undefined>;
    readonly document: (scope: PerceptionScope, text: string) => Promise<readonly string[]>;
    readonly query: (scope: PerceptionScope, text: string) => Promise<readonly string[]>;
  };
  readonly proactiveUsage?: {
    readonly limit: () => number;
    readonly usedSince: (scope: PerceptionScope, since: string) => Promise<number>;
  };
  readonly onLimitWarning?: (warning: PerceptionLimitWarning) => void;
  readonly now?: () => Date;
  readonly randomBytes?: (size: number) => Buffer;
}

export interface ReceivedUpload {
  readonly file: string;
  readonly bytes: number;
  readonly sha256: string;
  readonly gzip: boolean;
}

export interface AuthorizedUpload {
  readonly grant: UploadGrant;
  readonly replay: Readonly<Record<string, unknown>> | null;
}

const DEVICE_TIME_PATTERN =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/u;
const SHA256_PATTERN = /^[0-9a-f]{64}$/u;
const RECORD_PAGE = 500;
const PLACE_NAME_MAXIMUM = 64;
const DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/u;
const RECORD_KEYS = [
  "id",
  "type",
  "captureSource",
  "occurredAt",
  "confidence",
  "text",
  "speaker",
  "evidence",
];
const POINT_KEYS = [
  "occurredAt",
  "latitude",
  "longitude",
  "accuracyMeters",
  "speedMetersPerSecond",
];

function invalid(reason: string): never {
  throw new PairedDeviceError(PAIRED_DEVICE_ERROR_CODES.REQUEST_INVALID, 400, { reason });
}

function plainObject(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function onlyKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  return Object.keys(value).every((key) => keys.includes(key));
}

function digest(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

interface ParsedRecord {
  readonly sense: PerceptionSense;
  readonly text: string | null;
  readonly input: Omit<PerceptionRecordInput, "contentRef">;
}

export class PerceptionService {
  readonly #options: PerceptionServiceOptions;
  readonly #consuming = new Set<string>();
  readonly #placing = new Set<string>();
  readonly #queues = new Map<string, Promise<void>>();
  readonly #prunedAt = new Map<string, number>();

  constructor(options: PerceptionServiceOptions) {
    this.#options = options;
  }

  #now(): Date {
    return (this.#options.now ?? (() => new Date()))();
  }

  #incoming(): string {
    return path.join(this.#options.uploadDirectory, "incoming");
  }

  #media(): string {
    return path.join(this.#options.uploadDirectory, "media");
  }

  async prepareDirectories(): Promise<void> {
    await mkdir(this.#incoming(), { recursive: true });
    await mkdir(this.#media(), { recursive: true });
    for (const name of await readdir(this.#incoming()))
      await rm(path.join(this.#incoming(), name), { force: true });
  }

  temporaryUploadPath(): string {
    return path.join(
      this.#incoming(),
      (this.#options.randomBytes ?? randomBytes)(16).toString("hex"),
    );
  }

  healthFallbackDays(): number {
    return this.#options.configuration().healthFallbackDays;
  }

  #healthFromDay(now: Date): string {
    const today = ownerLocalDay(now.getTime(), this.#options.timeZone.current());
    const kept = this.healthFallbackDays() - 1;
    return new Date(Date.parse(today) - kept * 86_400_000).toISOString().slice(0, 10);
  }

  async healthOverview(scope: PerceptionScope): Promise<HealthOverview> {
    const configuration = this.#options.configuration();
    const now = this.#now();
    const fallback = await this.#options.store.readHealthFallback({
      ...this.#scope(scope),
      fromDay: this.#healthFromDay(now),
      toDay: ownerLocalDay(now.getTime(), this.#options.timeZone.current()),
    });
    return Object.freeze({
      fallback: Object.freeze({
        switchedOn: fallback.switchedOn,
        asOfMs: fallback.asOfMs,
        keptDays: configuration.healthFallbackDays,
      }),
      days: fallback.days,
      uses: await this.#options.store.listUses({
        ...this.#scope(scope),
        sense: "body",
        sinceMs: 0,
        limit: configuration.healthShownUses,
      }),
    });
  }

  async keptMessages(
    scope: PerceptionScope,
  ): Promise<{ readonly days: number; readonly any: boolean }> {
    const { total } = await this.#options.store.listRecordsBetween({
      ...this.#scope(scope),
      fromMs: 0,
      toMs: this.#now().getTime(),
      types: ["message.text"],
      after: null,
      limit: 1,
    });
    return { days: this.#options.configuration().messagesRetentionDays, any: total > 0 };
  }

  async saveHealthFallback(input: {
    readonly scope: PerceptionScope;
    readonly body: Record<string, unknown>;
  }): Promise<HealthFallbackStatus> {
    const { body } = input;
    const now = this.#now();
    if (
      !onlyKeys(body, ["switchedOn", "readAt", "days"]) ||
      typeof body["switchedOn"] !== "boolean"
    )
      return invalid("health_shape");
    const switchedOn = body["switchedOn"];
    const days = body["days"];
    const fromDay = this.#healthFromDay(now);
    const write = (asOfMs: number | null, kept: readonly HealthFallbackDay[]) =>
      this.#options.store.writeHealthFallback({
        ...this.#scope(input.scope),
        now: now.toISOString(),
        switchedOn,
        asOfMs,
        days: kept,
        fromDay,
      });
    if (!switchedOn)
      return body["readAt"] === undefined && days === undefined
        ? write(null, [])
        : invalid("health_off");
    const skew = this.#options.deviceConfiguration().signatureToleranceSeconds * 1000;
    const readAt = body["readAt"];
    const asOfMs =
      typeof readAt === "string" && DEVICE_TIME_PATTERN.test(readAt) ? Date.parse(readAt) : NaN;
    if (!Number.isFinite(asOfMs) || asOfMs < 0 || asOfMs > now.getTime() + skew)
      return invalid("health_read_at");
    if (!Array.isArray(days) || days.length > this.#options.configuration().healthFallbackDays + 1)
      return invalid("health_days");
    const parsed = days.map((raw) => this.#healthDay(raw));
    if (new Set(parsed.map(({ day }) => day)).size !== parsed.length) return invalid("health_days");
    if ((await this.settings(input.scope)).disabledSenses.includes("body"))
      throw new PairedDeviceError(PAIRED_DEVICE_ERROR_CODES.REQUEST_INVALID, 409, {
        reason: "sense_off",
      });
    return write(
      asOfMs,
      parsed.filter(({ day }) => day >= fromDay),
    );
  }

  #healthDay(raw: unknown): HealthFallbackDay {
    const entry = plainObject(raw);
    const figures = plainObject(entry?.["figures"]);
    const day = entry?.["day"];
    if (
      !entry ||
      !figures ||
      !onlyKeys(entry, ["day", "figures"]) ||
      typeof day !== "string" ||
      !DAY_PATTERN.test(day) ||
      new Date(Date.parse(`${day}T00:00:00.000Z`) || 0).toISOString().slice(0, 10) !== day ||
      Object.keys(figures).length > HEALTH_FALLBACK_KINDS_MAXIMUM
    )
      return invalid("health_day");
    return Object.freeze({
      day,
      figures: Object.freeze(
        Object.fromEntries(
          Object.entries(figures).map(([kind, value]) => [kind, this.#healthFigure(kind, value)]),
        ),
      ),
    });
  }

  async #records(
    scope: PerceptionScope,
    type: PerceptionRecordType,
    fromMs: number,
    toMs: number,
  ): Promise<readonly PerceptionRecord[]> {
    const records: PerceptionRecord[] = [];
    let after: { atMs: number; id: string } | null = null;
    for (;;) {
      const page = await this.#options.store.listRecordsBetween({
        ...this.#scope(scope),
        fromMs: Math.max(0, fromMs),
        toMs,
        types: [type],
        after,
        limit: RECORD_PAGE,
      });
      records.push(...page.records);
      const last = page.records.at(-1);
      if (!last || page.records.length < RECORD_PAGE) return records;
      after = { atMs: last.occurredAtMs, id: last.id };
    }
  }

  #dayBounds(day: string): { readonly startMs: number; readonly endMs: number } {
    const timeZone = this.#options.timeZone.current();
    const startMs = DAY_PATTERN.test(day) ? ownerLocalInstant(day, timeZone) : null;
    if (startMs === null) return invalid("day");
    return {
      startMs,
      endMs: Date.parse(ownerDayBounds(new Date(startMs).toISOString(), timeZone).end),
    };
  }

  async #visits(scope: PerceptionScope, startMs: number, endMs: number) {
    const before = await this.#options.store.latestRecordBefore({
      ...this.#scope(scope),
      beforeMs: startMs,
      type: "location.visit",
    });
    return visitsOf(await this.#records(scope, "location.visit", before ?? startMs, endMs - 1));
  }

  async dayPlaces(
    scope: PerceptionScope,
    asked: string | null,
  ): Promise<{
    readonly day: string;
    readonly places: readonly DayPlace[];
    readonly route: readonly Coordinate[];
  }> {
    const status = await this.status(scope);
    const day = asked ?? status.day;
    const bounds = this.#dayBounds(day);
    const [visits, track] = await Promise.all([
      this.#visits(scope, bounds.startMs, bounds.endMs),
      this.#options.store.listTrackPoints({
        ...this.#scope(scope),
        fromMs: bounds.startMs,
        toMs: bounds.endMs,
      }),
    ]);
    const places = placesDuring(visits, {
      ...bounds,
      ongoing: day === status.day && status.senses.includes("location"),
    });
    return Object.freeze({ day, places, route: routeThrough(places, track, bounds) });
  }

  async placeDays(
    scope: PerceptionScope,
    asked: string | null,
  ): Promise<{
    readonly days: readonly { readonly day: string; readonly places: number }[];
    readonly nextBefore: string | null;
  }> {
    const timeZone = this.#options.timeZone.current();
    const latestBefore = (beforeMs: number) =>
      this.#options.store.latestRecordBefore({
        ...this.#scope(scope),
        beforeMs,
        type: "location.visit",
      });
    const days: { day: string; places: number }[] = [];
    let endMs = this.#dayBounds(asked ?? ownerLocalDay(this.#now().getTime(), timeZone)).startMs;
    while (days.length === 0) {
      let startMs = endMs;
      const windows: { day: string; startMs: number; endMs: number }[] = [];
      while (windows.length < this.#options.configuration().listPageRows) {
        const day = ownerLocalDay(startMs - 1, timeZone);
        const bounds = this.#dayBounds(day);
        windows.push({ day, ...bounds });
        startMs = bounds.startMs;
      }
      const visits = await this.#visits(scope, startMs, endMs);
      for (const window of windows) {
        const places = placesDuring(visits, { ...window, ongoing: false }).length;
        if (places > 0) days.push({ day: window.day, places });
      }
      const earlier = await latestBefore(startMs);
      if (earlier === null) return Object.freeze({ days, nextBefore: null });
      endMs = days.length > 0 ? startMs : this.#dayBounds(ownerLocalDay(earlier, timeZone)).endMs;
    }
    return Object.freeze({ days, nextBefore: ownerLocalDay(endMs, timeZone) });
  }

  async namePlace(
    scope: PerceptionScope,
    recordIds: readonly string[],
    name: string | null,
  ): Promise<void> {
    const wanted = name === null ? null : name.trim();
    if (
      recordIds.length === 0 ||
      recordIds.length > this.#options.configuration().deletionMaxIds ||
      new Set(recordIds).size !== recordIds.length ||
      !recordIds.every((id) => PERCEPTION_RECORD_ID_PATTERN.test(id))
    )
      return invalid("records");
    if (wanted !== null && (wanted === "" || wanted.length > PLACE_NAME_MAXIMUM))
      return invalid("name");
    await this.#options.store.namePlaces({
      ...this.#scope(scope),
      recordIds,
      name: wanted,
      now: this.#now().toISOString(),
    });
    await this.rebuildSearchIndex(scope);
  }

  #healthFigure(kind: string, raw: unknown): HealthFigure {
    const figure = plainObject(raw);
    if (!figure || !HEALTH_KIND_PATTERN.test(kind)) return invalid("health_figure");
    const { value, unit, label } = figure;
    const short = (text: unknown, maximum: number): text is string =>
      typeof text === "string" && text.length > 0 && text.length <= maximum;
    if (onlyKeys(figure, ["label"]) && short(label, HEALTH_LABEL_MAXIMUM))
      return Object.freeze({ label });
    if (
      onlyKeys(figure, ["value", "unit"]) &&
      typeof value === "number" &&
      Number.isFinite(value) &&
      short(unit, HEALTH_UNIT_MAXIMUM)
    )
      return Object.freeze({ value, unit });
    return invalid("health_figure");
  }

  deleteHealthFallback(scope: PerceptionScope): Promise<{ readonly days: number }> {
    return this.#options.store.deleteHealthFallback(this.#scope(scope));
  }

  settings(scope: PerceptionScope): Promise<PerceptionSettings> {
    return this.#options.store.readSettings(this.#scope(scope));
  }

  async reserveModelCost(scope: PerceptionScope, amountMicros: number): Promise<boolean> {
    const settings = await this.settings(scope);
    return this.#options.store.reserveUsage({
      ...this.#scope(scope),
      key: "perception.model_cost.daily",
      periodStart: ownerDayBounds(this.#now().toISOString(), this.#options.timeZone.current())
        .start,
      amount: amountMicros,
      limit: this.#limit(settings, "perception.model_cost.daily"),
    });
  }

  #scope(scope: PerceptionScope): PerceptionScope {
    return { ownerId: scope.ownerId, agentId: scope.agentId };
  }

  #limit(settings: PerceptionSettings, key: UsageLimitKey): number | null {
    return settings.limitOverrides[key] ?? USAGE_LIMITS[key].defaultLimit;
  }

  #serverLimit(settings: PerceptionSettings, key: UsageLimitKey): number {
    return this.#limit(settings, key) ?? Number.MAX_SAFE_INTEGER;
  }

  retentionDays(settings: PerceptionSettings): Readonly<Record<PerceptionRetentionKey, number>> {
    const configuration = this.#options.configuration();
    return Object.freeze({
      track:
        settings.retentionDays.track ?? configuration[PERCEPTION_RETENTION_CONFIGURATION.track],
      surroundings:
        settings.retentionDays.surroundings ??
        configuration[PERCEPTION_RETENTION_CONFIGURATION.surroundings],
    });
  }

  async status(scope: PerceptionScope, read?: PerceptionSettings): Promise<PerceptionStatus> {
    const now = this.#now();
    const settings = read ?? (await this.settings(scope));
    const senses = PERCEPTION_SENSES.filter((sense) => !settings.disabledSenses.includes(sense));
    const paused = settings.pausedUntil !== null && settings.pausedUntil > now.toISOString();
    const day = ownerLocalDay(now.getTime(), this.#options.timeZone.current());
    return Object.freeze({
      state: senses.length === 0 ? "off" : paused ? "paused" : "sensing",
      pausedUntil: paused ? settings.pausedUntil : null,
      senses: Object.freeze(senses),
      day,
      todayCount: await this.#options.store.countDay({ ...this.#scope(scope), day, types: null }),
    });
  }

  async changeSettings(
    scope: PerceptionScope,
    expectedRevision: number,
    change: PerceptionSettingsChange,
  ): Promise<PerceptionSettings> {
    const store = this.#options.store;
    const current = await this.settings(scope);
    const now = this.#now();
    const refuse = (reason: string): never => {
      throw new PairedDeviceError(PAIRED_DEVICE_ERROR_CODES.SETTINGS_INVALID, 400, { reason });
    };
    let values: Omit<PerceptionSettings, "revision" | "updatedAt"> = {
      disabledSenses: current.disabledSenses,
      pausedFrom: current.pausedFrom,
      pausedUntil: current.pausedUntil,
      retentionDays: current.retentionDays,
      limitOverrides: current.limitOverrides,
    };
    const decisions: DecisionLedgerWrite[] = [];
    switch (change.kind) {
      case "sense": {
        if (!PERCEPTION_SENSES.includes(change.sense)) refuse("sense");
        const disabled = new Set(current.disabledSenses);
        if (change.enabled) disabled.delete(change.sense);
        else disabled.add(change.sense);
        values = {
          ...values,
          disabledSenses: PERCEPTION_SENSES.filter((sense) => disabled.has(sense)),
        };
        break;
      }
      case "pause": {
        const until = Date.parse(change.until);
        const maximum = now.getTime() + this.#options.configuration().pauseMaximumSeconds * 1000;
        if (
          !Number.isFinite(until) ||
          new Date(until).toISOString() !== change.until ||
          until <= now.getTime() ||
          until > maximum
        )
          refuse("pause_until");
        values = { ...values, pausedFrom: now.toISOString(), pausedUntil: change.until };
        break;
      }
      case "resume":
        values = { ...values, pausedFrom: null, pausedUntil: null };
        break;
      case "retention": {
        if (!PERCEPTION_RETENTION_KEYS.includes(change.key)) refuse("retention_key");
        const retention = { ...current.retentionDays };
        if (change.days === null) delete retention[change.key];
        else {
          const [minimum, maximum] =
            PERCEPTION_CONFIGURATION_RANGES[PERCEPTION_RETENTION_CONFIGURATION[change.key]];
          if (!Number.isSafeInteger(change.days) || change.days < minimum || change.days > maximum)
            refuse("retention_days");
          retention[change.key] = change.days;
        }
        values = { ...values, retentionDays: retention };
        break;
      }
      case "limit": {
        if (!isUsageLimitKey(change.key)) return refuse("limit_key");
        const definition = USAGE_LIMITS[change.key];
        if (!definition.adjustable) refuse("limit_fixed");
        if (
          change.value !== null &&
          (!Number.isSafeInteger(change.value) ||
            change.value < definition.minimum ||
            change.value > definition.maximum)
        )
          refuse("limit_value");
        const overrides = { ...current.limitOverrides };
        if (change.value === null) delete overrides[change.key];
        else overrides[change.key] = change.value;
        const from = this.#limit(current, change.key);
        const to = change.value ?? definition.defaultLimit;
        values = { ...values, limitOverrides: overrides };
        if (from !== to)
          decisions.push({
            id: `limit-change:${digest(
              `${scope.ownerId}\n${scope.agentId}\n${change.key}\n${expectedRevision}`,
            ).slice(0, 32)}`,
            ownerId: scope.ownerId,
            agentId: scope.agentId,
            kind: "limit_change",
            decidedAt: now.toISOString(),
            outcome: "changed",
            reasonCode: LIMIT_CHANGE_REASON_CODE,
            subjectRef: `limit:${change.key}`,
            inputs: { memoryIds: [], ruleIds: [], limitChange: { key: change.key, from, to } },
            reasonRef: null,
            contentRef: null,
            costMicros: 0,
            durationMs: 0,
          });
        break;
      }
    }
    return store.writeSettings({
      ...this.#scope(scope),
      expectedRevision,
      now: now.toISOString(),
      values,
      decisions,
    });
  }

  #parseRecord(raw: unknown, now: number, timeZone: string): ParsedRecord {
    const record = plainObject(raw);
    if (!record || !onlyKeys(record, RECORD_KEYS)) return invalid("record_shape");
    const { id, type, captureSource, occurredAt, confidence, text, speaker } = record;
    if (typeof id !== "string" || !PERCEPTION_RECORD_ID_PATTERN.test(id)) return invalid("id");
    if (
      typeof type !== "string" ||
      !(PERCEPTION_RECORD_TYPE_NAMES as readonly string[]).includes(type)
    )
      return invalid("type");
    const definition = PERCEPTION_RECORD_TYPES[type as PerceptionRecordType];
    if (
      typeof captureSource !== "string" ||
      !(PERCEPTION_CAPTURE_SOURCES as readonly string[]).includes(captureSource)
    )
      return invalid("capture_source");
    if (
      typeof occurredAt !== "string" ||
      occurredAt.length > PERCEPTION_DEVICE_TIME_MAXIMUM ||
      !DEVICE_TIME_PATTERN.test(occurredAt)
    )
      return invalid("occurred_at");
    const occurredAtMs = Date.parse(occurredAt);
    const skew = this.#options.deviceConfiguration().signatureToleranceSeconds * 1000;
    if (!Number.isFinite(occurredAtMs) || occurredAtMs < 0 || occurredAtMs > now + skew)
      return invalid("occurred_at");
    if (
      !Number.isSafeInteger(confidence) ||
      (confidence as number) < 0 ||
      (confidence as number) > PERCEPTION_CONFIDENCE_MAXIMUM
    )
      return invalid("confidence");
    if (definition.text === "none" ? text !== undefined : false) return invalid("text");
    if (definition.text === "required" && text === undefined) return invalid("text");
    if (
      text !== undefined &&
      (typeof text !== "string" || text.length === 0 || text.length > PERCEPTION_TEXT_MAXIMUM)
    )
      return invalid("text");
    let speakerKind: PerceptionSpeakerKind | null = null;
    let speakerRef: string | null = null;
    let speakerScore: number | null = null;
    if (speaker !== undefined) {
      const parsed = plainObject(speaker);
      if (
        definition.sense !== "hearing" ||
        !parsed ||
        !onlyKeys(parsed, ["kind", "contactRef", "score"]) ||
        !(PERCEPTION_SPEAKER_KINDS as readonly unknown[]).includes(parsed["kind"]) ||
        (parsed["score"] !== undefined && !isVoiceScore(parsed["score"]))
      )
        return invalid("speaker");
      speakerKind = parsed["kind"] as PerceptionSpeakerKind;
      speakerScore = (parsed["score"] as number | undefined) ?? null;
      const contactRef = parsed["contactRef"];
      if ((contactRef !== undefined) !== (speakerKind === "contact")) return invalid("speaker");
      if (contactRef !== undefined) {
        if (typeof contactRef !== "string" || contactRef.length < 1 || contactRef.length > 128)
          return invalid("speaker");
        speakerRef = contactRef;
      }
    }
    const evidence = validatePerceptionFields(definition.evidence, record["evidence"]);
    if (!evidence) return invalid("evidence");
    const audio = type === "speech.utterance" ? Number(evidence["durationMs"]) : 0;
    return {
      sense: definition.sense,
      text: (text as string | undefined) ?? null,
      input: {
        id,
        type: type as PerceptionRecordType,
        origin: resolvePerceptionOrigin({
          type: type as PerceptionRecordType,
          speakerKind,
          ownerVoiceQualified: isOwnerSpoken(speakerScore, this.#options.voiceGates?.()),
        }),
        captureSource: captureSource as PerceptionCaptureSource,
        occurredAtMs,
        occurredAtDevice: occurredAt,
        localDay: ownerLocalDay(occurredAtMs, timeZone),
        confidence: confidence as number,
        speakerKind,
        speakerRef,
        dataClassification: definition.dataClassification,
        evidence,
        lowValue: definition.lowValue,
        audioMilliseconds: audio,
      },
    };
  }

  async ingest(input: {
    readonly scope: PerceptionScope;
    readonly authentication: GatewayAuthenticationContext;
    readonly deviceId: string;
    readonly records: unknown;
    readonly idRange?: { readonly first: string; readonly last: string };
  }): Promise<{
    readonly outcomes: readonly { readonly id: string; readonly outcome: PerceptionOutcome }[];
    readonly reached: readonly string[];
  }> {
    const scope = this.#scope(input.scope);
    const limits = this.#options.deviceConfiguration().limits;
    if (!Array.isArray(input.records) || input.records.length === 0) return invalid("records");
    if (input.records.length > limits["device.perception.batch_records"])
      throw new PairedDeviceError(PAIRED_DEVICE_ERROR_CODES.BATCH_TOO_LARGE, 413, {
        limit: limits["device.perception.batch_records"],
        key: "device.perception.batch_records",
      });
    const now = this.#now();
    const timeZone = this.#options.timeZone.current();
    const parsed = input.records.map((raw) => this.#parseRecord(raw, now.getTime(), timeZone));
    if (new Set(parsed.map((record) => record.input.id)).size !== parsed.length)
      return invalid("duplicate_id");
    if (
      input.idRange &&
      parsed.some(
        ({ input: record }) =>
          record.id < (input.idRange?.first ?? "") || record.id > (input.idRange?.last ?? ""),
      )
    )
      return invalid("id_range");
    const settings = await this.settings(scope);
    const pausedFrom = settings.pausedFrom === null ? null : Date.parse(settings.pausedFrom);
    const pausedUntil = settings.pausedUntil === null ? null : Date.parse(settings.pausedUntil);
    const blocked = new Map<string, PerceptionOutcome>();
    for (const record of parsed) {
      if (settings.disabledSenses.includes(record.sense)) blocked.set(record.input.id, "sense_off");
      else if (
        pausedFrom !== null &&
        pausedUntil !== null &&
        record.input.occurredAtMs >= pausedFrom &&
        record.input.occurredAtMs < pausedUntil
      )
        blocked.set(record.input.id, "paused");
    }
    const candidates = parsed.filter((record) => !blocked.has(record.input.id));
    const known = new Set(
      await this.#options.store.knownRecordIds({
        ...scope,
        ids: candidates.map((record) => record.input.id),
      }),
    );
    const prepared: PerceptionRecordInput[] = [];
    const bounds = ownerDayBounds(now.toISOString(), timeZone);
    const configuration = this.#options.configuration();
    const stored = await this.#exclusive(`ingest:${scope.ownerId}\n${scope.agentId}`, async () => {
      try {
        for (const record of candidates) {
          const contentRef =
            record.text === null || known.has(record.input.id)
              ? null
              : await this.#options.protectText({
                  authentication: input.authentication,
                  idempotencyKey: `perception-content:${digest(record.input.id).slice(0, 40)}`,
                  content: record.text,
                  dataClassification: record.input.dataClassification,
                });
          const indexText = [
            record.text ?? "",
            perceptionSearchEvidenceText(record.input.type, record.input.evidence),
          ]
            .filter((part) => part !== "")
            .join(" ");
          const searchTerms =
            indexText === "" || known.has(record.input.id) || !this.#options.searchIndex
              ? undefined
              : await this.#options.searchIndex
                  .document(scope, indexText)
                  .then((terms) => terms.slice(0, this.#options.searchIndex?.termLimit))
                  .catch(() => undefined);
          prepared.push({
            ...record.input,
            contentRef,
            ...(searchTerms && this.#options.searchIndex
              ? { searchTerms, searchVersion: this.#options.searchIndex.version }
              : {}),
          });
        }
        return prepared.length === 0
          ? { outcomes: [], reached: [] }
          : await this.#options.store.ingestRecords({
              ...scope,
              deviceId: input.deviceId,
              now: now.toISOString(),
              periodStart: bounds.start,
              records: prepared,
              recordLimitKey: "perception.records.daily",
              recordLimit: this.#serverLimit(settings, "perception.records.daily"),
              audioLimitKey: "perception.audio.daily",
              audioLimit: this.#serverLimit(settings, "perception.audio.daily"),
              episodeSilenceMs: configuration.episodeSilenceSeconds * 1000,
              episodeMaximumMs: configuration.episodeMaximumSeconds * 1000,
              episodeAnchorTypes: PERCEPTION_EPISODE_ANCHOR_TYPES,
              episodeBoundaryTypes: PERCEPTION_EPISODE_BOUNDARY_TYPES,
            });
      } finally {
        await this.#options.store.releaseContent({
          ...scope,
          refs: prepared.flatMap(({ contentRef }) => (contentRef === null ? [] : [contentRef])),
        });
      }
    });
    const outcome = new Map<string, PerceptionOutcome>([
      ...blocked,
      ...stored.outcomes.map(({ id, outcome: result }) => [id, result] as const),
    ]);
    await this.#afterWrite(scope, settings, bounds.start, [
      "perception.records.daily",
      "perception.audio.daily",
    ]);
    return Object.freeze({
      outcomes: Object.freeze(
        parsed.map(({ input: record }) =>
          Object.freeze({ id: record.id, outcome: outcome.get(record.id) as PerceptionOutcome }),
        ),
      ),
      reached: stored.reached,
    });
  }

  async #afterWrite(
    scope: PerceptionScope,
    settings: PerceptionSettings,
    periodStart: string,
    keys: readonly UsageLimitKey[],
  ): Promise<void> {
    const now = this.#now();
    const configuration = this.#options.configuration();
    const rows = await this.#options.store.readUsage({ ...scope, periodStart });
    for (const key of keys) {
      const limit = this.#limit(settings, key);
      const row = rows.find((item) => item.key === key && item.deviceId === "");
      if (limit === null || !row || row.warnedAt !== null) continue;
      const state = usageLimitState(row.used, limit, configuration.warnPermille);
      if (state === "ok") continue;
      if (
        await this.#options.store.markUsageWarned({
          ...scope,
          key,
          periodStart,
          now: now.toISOString(),
        })
      )
        this.#options.onLimitWarning?.({
          event: state === "stopped" ? "perception.limit_reached" : "perception.limit_near",
          key,
          used: row.used,
          limit,
        });
    }
    const scopeKey = `${scope.ownerId}\n${scope.agentId}`;
    const pruned = this.#prunedAt.get(scopeKey);
    if (pruned !== undefined && now.getTime() - pruned < configuration.pruneIntervalSeconds * 1000)
      return;
    this.#prunedAt.set(scopeKey, now.getTime());
    await this.prune(scope);
  }

  #deletionInvalid(reason: string): never {
    throw new ApplicationPortError(
      PORT_ERROR_CODES.INVALID_OPERATION,
      "PERCEPTION_DELETION_INVALID",
      { reason },
    );
  }

  #deletionTarget(raw: unknown): PerceptionDeletionTarget {
    const input = plainObject(raw);
    const maximum = this.#options.configuration().deletionMaxIds;
    if (!input) return this.#deletionInvalid("target");
    const kind = input["kind"];
    const ids = input["ids"];
    const types = input["types"];
    const episodeId = input["episodeId"];
    const day = input["day"];
    const deviceId = input["deviceId"];
    if (
      !onlyKeys(input, ["kind", "ids", "episodeId", "day", "deviceId", "types"]) ||
      typeof kind !== "string" ||
      !(PERCEPTION_DELETION_TARGET_KINDS as readonly string[]).includes(kind) ||
      !Array.isArray(ids) ||
      !Array.isArray(types) ||
      (episodeId !== null && typeof episodeId !== "string") ||
      (day !== null && typeof day !== "string") ||
      (deviceId !== null &&
        (typeof deviceId !== "string" || !/^[A-Za-z0-9_.:-]{1,64}$/u.test(deviceId)))
    )
      return this.#deletionInvalid("target_shape");
    const target = {
      kind: kind as PerceptionDeletionTarget["kind"],
      ids: ids as string[],
      episodeId: episodeId as string | null,
      day: day as string | null,
      deviceId: deviceId as string | null,
      types: types as string[],
    };
    const only = (
      expected: Partial<Record<"ids" | "episodeId" | "day" | "types" | "deviceId", boolean>>,
    ) =>
      target.ids.length > 0 === (expected.ids ?? false) &&
      (target.episodeId !== null) === (expected.episodeId ?? false) &&
      (target.day !== null) === (expected.day ?? false) &&
      target.types.length > 0 === (expected.types ?? false) &&
      (expected.deviceId === true || target.deviceId === null);
    switch (target.kind) {
      case "records":
        if (
          !only({ ids: true }) ||
          target.ids.length > maximum ||
          new Set(target.ids).size !== target.ids.length ||
          !target.ids.every((id) => typeof id === "string" && PERCEPTION_RECORD_ID_PATTERN.test(id))
        )
          return this.#deletionInvalid("records");
        break;
      case "episode":
        if (
          !only({ episodeId: true }) ||
          !PERCEPTION_EPISODE_ID_PATTERN.test(target.episodeId ?? "")
        )
          return this.#deletionInvalid("episode");
        break;
      case "day":
        if (
          !only({ day: true, deviceId: true }) ||
          !DAY_PATTERN.test(target.day ?? "") ||
          Number.isNaN(Date.parse(`${target.day}T00:00:00.000Z`)) ||
          new Date(`${target.day}T00:00:00.000Z`).toISOString().slice(0, 10) !== target.day
        )
          return this.#deletionInvalid("day");
        break;
      case "types":
        if (
          !only({ types: true, deviceId: true }) ||
          target.types.length > PERCEPTION_RECORD_TYPE_NAMES.length ||
          new Set(target.types).size !== target.types.length ||
          !target.types.every((type) =>
            (PERCEPTION_RECORD_TYPE_NAMES as readonly string[]).includes(type),
          )
        )
          return this.#deletionInvalid("types");
        break;
    }
    return Object.freeze({
      ...target,
      ids: Object.freeze([...target.ids].sort()),
      types: Object.freeze([...target.types].sort()),
    });
  }

  #trackTypes(): readonly string[] {
    return perceptionTypesOfSense("location");
  }

  async planDeletion(scope: PerceptionScope, rawTarget: unknown): Promise<PerceptionDeletion> {
    const target = this.#deletionTarget(rawTarget);
    const now = this.#now();
    const planned = await this.#options.store.planDeletion({
      ...this.#scope(scope),
      id: randomBytes(16).toString("hex"),
      target,
      trackTypes: this.#trackTypes(),
      now: now.toISOString(),
      expiresAt: new Date(
        now.getTime() + this.#options.configuration().deletionPlanTtlSeconds * 1000,
      ).toISOString(),
    });
    if (typeof planned === "string") return this.#deletionInvalid(planned);
    return planned;
  }

  async readDeletion(scope: PerceptionScope, id: string): Promise<PerceptionDeletion | undefined> {
    return this.#options.store.readDeletion({ ...this.#scope(scope), id });
  }

  async deleteRecords(scope: PerceptionScope, id: string): Promise<PerceptionDeletion> {
    const checked = this.#scope(scope);
    const started = await this.#options.store.startDeletion({
      ...checked,
      id,
      trackTypes: this.#trackTypes(),
      now: this.#now().toISOString(),
    });
    if (started === "unknown" || started === "expired")
      throw new ApplicationPortError(
        started === "unknown" ? PORT_ERROR_CODES.NOT_FOUND : PORT_ERROR_CODES.CONFLICT,
        started === "unknown" ? "PERCEPTION_DELETION_UNKNOWN" : "PERCEPTION_DELETION_PLAN_EXPIRED",
      );
    return this.#finishDeletion(checked, id);
  }

  async #finishDeletion(scope: PerceptionScope, id: string): Promise<PerceptionDeletion> {
    return this.#exclusive(`deletion:${id}`, async () => {
      for (;;) {
        const step = await this.#options.store.cleanDeletion({
          ...scope,
          id,
          now: this.#now().toISOString(),
          chunk: this.#options.configuration().deletionChunk,
        });
        for (const file of step.paths) await rm(file, { force: true });
        if (step.deletion.status !== "running" || !step.progressed) {
          await this.#sweepMedia();
          return step.deletion;
        }
      }
    });
  }

  async resumeDeletions(scope: PerceptionScope): Promise<number> {
    const checked = this.#scope(scope);
    const open = await this.#options.store.openDeletions(checked);
    for (const id of open) await this.#finishDeletion(checked, id);
    return open.length;
  }

  async deletionFeed(
    scope: PerceptionScope,
    after: number,
  ): Promise<{ readonly scopes: readonly PerceptionDeletionScope[]; readonly revision: number }> {
    return this.#options.store.readDeletionScopes({
      ...this.#scope(scope),
      after,
      limit: this.#options.configuration().deletionFeedRows,
    });
  }

  async search(input: {
    readonly scope: PerceptionScope;
    readonly query: string;
    readonly limit: number;
  }) {
    const scope = this.#scope(input.scope);
    await this.#ensureSearchIndex(scope);
    const terms = this.#options.searchIndex
      ? await this.#options.searchIndex.query(scope, input.query)
      : [];
    return terms.length === 0
      ? []
      : this.#options.store.searchRecords({ ...scope, terms, limit: input.limit });
  }

  #searchIndexReady = new Map<string, Promise<void>>();

  #ensureSearchIndex(scope: PerceptionScope): Promise<void> {
    const key = `${scope.ownerId}\n${scope.agentId}`;
    const cached = this.#searchIndexReady.get(key);
    if (cached) return cached;
    const pending = this.rebuildSearchIndex(scope).then(
      () => undefined,
      (error: unknown) => {
        this.#searchIndexReady.delete(key);
        throw error;
      },
    );
    this.#searchIndexReady.set(key, pending);
    return pending;
  }

  async rebuildSearchIndex(scope: PerceptionScope): Promise<number> {
    const index = this.#options.searchIndex;
    if (!index) return 0;
    const owned = this.#scope(scope);
    let rebuilt = 0;
    const failed: string[] = [];
    for (;;) {
      const stale = await this.#options.store.listStaleSearchRecords({
        ...owned,
        version: index.version,
        limit: index.rebuildBatch,
        excludeRecordIds: failed,
      });
      if (stale.length === 0) return rebuilt;
      for (const record of stale) {
        try {
          let text: string | undefined;
          if (record.contentRef !== null) {
            text = await index.readText(record.contentRef);
            if (text === undefined) throw new Error("PERCEPTION_INDEX_TEXT_MISSING");
          }
          const indexText = [text ?? "", perceptionSearchEvidenceText(record.type, record.evidence)]
            .filter((part) => part !== "")
            .join(" ");
          const terms =
            indexText === ""
              ? []
              : (await index.document(owned, indexText)).slice(0, index.termLimit);
          await this.#options.store.replaceSearchTerms({
            ...owned,
            recordId: record.id,
            version: index.version,
            terms,
          });
          rebuilt += 1;
        } catch {
          failed.push(record.id);
        }
      }
    }
  }

  async prune(scope: PerceptionScope) {
    const now = this.#now();
    const settings = await this.settings(scope);
    const retention = this.retentionDays(settings);
    const day = 86_400_000;
    const checked = this.#scope(scope);
    const deletionId = randomBytes(16).toString("hex");
    const expiring = (kept: PerceptionRetention, days: number) => ({
      types: PERCEPTION_RECORD_TYPE_NAMES.filter(
        (type) => PERCEPTION_RECORD_TYPES[type].retention === kept,
      ),
      beforeMs: now.getTime() - days * day,
    });
    const { removingContent, ...pruned } = await this.#options.store.prune({
      ...checked,
      now: now.toISOString(),
      trackBeforeMs: now.getTime() - retention.track * day,
      expiring: [
        expiring("surroundings", retention.surroundings),
        expiring("messages", this.#options.configuration().messagesRetentionDays),
      ],
      deletionId,
      mediaBefore: new Date(
        now.getTime() - this.#options.configuration().mediaRetentionDays * day,
      ).toISOString(),
      healthFromDay: this.#healthFromDay(now),
    });
    if (removingContent) await this.#finishDeletion(checked, deletionId);
    else await this.#sweepMedia();
    return pruned;
  }

  async syncMirror(input: {
    readonly scope: PerceptionScope;
    readonly deviceId: string;
    readonly body: Record<string, unknown>;
  }) {
    const { body } = input;
    const limit = this.#options.deviceConfiguration().limits["device.mirror.batch_items"];
    if (
      !onlyKeys(body, ["kind", "mode", "syncId", "final", "items"]) ||
      typeof body["kind"] !== "string" ||
      !(DEVICE_MIRROR_KIND_NAMES as readonly string[]).includes(body["kind"]) ||
      (body["mode"] !== "full" && body["mode"] !== "delta") ||
      typeof body["syncId"] !== "string" ||
      !DEVICE_MIRROR_SYNC_ID_PATTERN.test(body["syncId"]) ||
      typeof body["final"] !== "boolean" ||
      !Array.isArray(body["items"])
    )
      return invalid("mirror_shape");
    if (body["items"].length > limit)
      throw new PairedDeviceError(PAIRED_DEVICE_ERROR_CODES.BATCH_TOO_LARGE, 413, {
        limit,
        key: "device.mirror.batch_items",
      });
    const kind = body["kind"] as DeviceMirrorKind;
    const items = body["items"].map((raw): DeviceMirrorItemInput => {
      const item = plainObject(raw);
      if (
        !item ||
        !onlyKeys(item, ["externalId", "version", "deleted", "data"]) ||
        typeof item["externalId"] !== "string" ||
        item["externalId"].length < 1 ||
        item["externalId"].length > DEVICE_MIRROR_EXTERNAL_ID_MAXIMUM ||
        !Number.isSafeInteger(item["version"]) ||
        (item["version"] as number) < 0 ||
        (item["deleted"] !== undefined && typeof item["deleted"] !== "boolean")
      )
        return invalid("mirror_item");
      const deleted = item["deleted"] === true;
      if (deleted !== (item["data"] === undefined)) return invalid("mirror_item");
      const data = deleted
        ? null
        : validatePerceptionFields(DEVICE_MIRROR_KINDS[kind], item["data"]);
      if (!deleted && data === null) return invalid("mirror_data");
      return {
        externalId: item["externalId"],
        version: item["version"] as number,
        deleted,
        data,
      };
    });
    if (new Set(items.map((item) => item.externalId)).size !== items.length)
      return invalid("mirror_duplicate");
    return this.#options.store.syncMirror({
      ...this.#scope(input.scope),
      deviceId: input.deviceId,
      kind,
      mode: body["mode"],
      syncId: body["syncId"],
      final: body["final"],
      now: this.#now().toISOString(),
      items,
    });
  }

  async track(input: {
    readonly scope: PerceptionScope;
    readonly deviceId: string;
    readonly points: unknown;
  }) {
    const scope = this.#scope(input.scope);
    const limit = this.#options.deviceConfiguration().limits["device.track.batch_points"];
    if (!Array.isArray(input.points) || input.points.length === 0) return invalid("points");
    if (input.points.length > limit)
      throw new PairedDeviceError(PAIRED_DEVICE_ERROR_CODES.BATCH_TOO_LARGE, 413, {
        limit,
        key: "device.track.batch_points",
      });
    const now = this.#now();
    const timeZone = this.#options.timeZone.current();
    const skew = this.#options.deviceConfiguration().signatureToleranceSeconds * 1000;
    const optional = (value: unknown, maximum: number): number | null | undefined => {
      if (value === undefined) return null;
      return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= maximum
        ? value
        : undefined;
    };
    const points = input.points.map((raw): TrackPointInput => {
      const point = plainObject(raw);
      if (!point || !onlyKeys(point, POINT_KEYS)) return invalid("point_shape");
      const { occurredAt, latitude, longitude } = point;
      const accuracy = optional(point["accuracyMeters"], 100_000);
      const speed = optional(point["speedMetersPerSecond"], 1_000_000);
      const occurredAtMs = typeof occurredAt === "string" ? Date.parse(occurredAt) : Number.NaN;
      if (
        typeof occurredAt !== "string" ||
        !DEVICE_TIME_PATTERN.test(occurredAt) ||
        !Number.isFinite(occurredAtMs) ||
        occurredAtMs < 0 ||
        occurredAtMs > now.getTime() + skew ||
        typeof latitude !== "number" ||
        !(latitude >= -90 && latitude <= 90) ||
        typeof longitude !== "number" ||
        !(longitude >= -180 && longitude <= 180) ||
        accuracy === undefined ||
        speed === undefined
      )
        return invalid("point");
      return {
        occurredAtMs,
        latitudeE7: Math.round(latitude * 1e7),
        longitudeE7: Math.round(longitude * 1e7),
        accuracyDecimeters: accuracy === null ? null : Math.round(accuracy * 10),
        speedCentimetersPerSecond: speed === null ? null : Math.round(speed * 100),
        localDay: ownerLocalDay(occurredAtMs, timeZone),
      };
    });
    const settings = await this.settings(scope);
    const bounds = ownerDayBounds(now.toISOString(), timeZone);
    const result = await this.#options.store.insertTrackPoints({
      ...scope,
      deviceId: input.deviceId,
      now: now.toISOString(),
      periodStart: bounds.start,
      limitKey: "perception.track.daily",
      limit: this.#serverLimit(settings, "perception.track.daily"),
      points,
    });
    await this.#afterWrite(scope, settings, bounds.start, ["perception.track.daily"]);
    return result;
  }

  async beginUpload(input: {
    readonly scope: PerceptionScope;
    readonly deviceId: string;
    readonly body: Record<string, unknown>;
  }): Promise<{ readonly grant: string; readonly expiresAt: string; readonly path: string }> {
    const { body } = input;
    const limits = this.#options.deviceConfiguration().limits;
    const purpose = body["purpose"];
    if (
      !onlyKeys(body, [
        "purpose",
        "sha256",
        "bytes",
        "recordIdFirst",
        "recordIdLast",
        "batchId",
        "mediaKind",
        "durationMs",
        "recordIds",
      ]) ||
      typeof purpose !== "string" ||
      !(UPLOAD_GRANT_PURPOSES as readonly string[]).includes(purpose) ||
      typeof body["sha256"] !== "string" ||
      !SHA256_PATTERN.test(body["sha256"]) ||
      !Number.isSafeInteger(body["bytes"]) ||
      (body["bytes"] as number) < 1
    )
      return invalid("upload_shape");
    if ((body["bytes"] as number) > limits["device.upload.file_bytes"])
      throw new PairedDeviceError(PAIRED_DEVICE_ERROR_CODES.UPLOAD_TOO_LARGE, 413, {
        limit: limits["device.upload.file_bytes"],
        key: "device.upload.file_bytes",
      });
    const records = purpose === "perception";
    const first = body["recordIdFirst"];
    const last = body["recordIdLast"];
    const batchId = body["batchId"];
    const mediaKind = body["mediaKind"];
    const duration = body["durationMs"];
    if (
      records
        ? typeof first !== "string" ||
          typeof last !== "string" ||
          !PERCEPTION_RECORD_ID_PATTERN.test(first) ||
          !PERCEPTION_RECORD_ID_PATTERN.test(last) ||
          first > last ||
          batchId !== undefined
        : first !== undefined ||
          last !== undefined ||
          typeof batchId !== "string" ||
          !UPLOAD_BATCH_ID_PATTERN.test(batchId)
    )
      return invalid("upload_binding");
    if (
      purpose === "media"
        ? !(PERCEPTION_MEDIA_KINDS as readonly unknown[]).includes(mediaKind) ||
          (mediaKind === "audio"
            ? !Number.isSafeInteger(duration) ||
              (duration as number) < 0 ||
              (duration as number) > 86_400_000
            : duration !== undefined)
        : mediaKind !== undefined || duration !== undefined
    )
      return invalid("upload_media");
    const linked = body["recordIds"];
    if (
      linked !== undefined &&
      (purpose !== "media" ||
        !Array.isArray(linked) ||
        linked.length > limits["device.perception.batch_records"] ||
        !linked.every((id) => typeof id === "string" && PERCEPTION_RECORD_ID_PATTERN.test(id)) ||
        new Set(linked).size !== linked.length)
    )
      return invalid("upload_record_ids");
    const now = this.#now();
    const token = (this.#options.randomBytes ?? randomBytes)(32).toString("base64url");
    const expiresAt = new Date(
      now.getTime() + this.#options.configuration().uploadGrantTtlSeconds * 1000,
    ).toISOString();
    const created = await this.#options.store.createUploadGrant({
      ...this.#scope(input.scope),
      tokenHash: digest(token),
      deviceId: input.deviceId,
      purpose: purpose as UploadGrantPurpose,
      sha256: body["sha256"],
      bytes: body["bytes"] as number,
      recordIdFirst: records ? (first as string) : null,
      recordIdLast: records ? (last as string) : null,
      batchId: records ? null : (batchId as string),
      mediaKind: purpose === "media" ? (mediaKind as PerceptionMediaKind) : null,
      mediaMilliseconds: mediaKind === "audio" ? (duration as number) : null,
      recordIds: Object.freeze([...((linked as string[] | undefined) ?? [])].sort()),
      now: now.toISOString(),
      expiresAt,
    });
    if (created === "batch_used")
      throw new PairedDeviceError(PAIRED_DEVICE_ERROR_CODES.UPLOAD_BATCH_USED, 409);
    return Object.freeze({
      grant: token,
      expiresAt,
      path:
        purpose === "perception"
          ? "perception"
          : purpose === "track"
            ? "track"
            : "perception/media",
    });
  }

  async authorizeUpload(input: {
    readonly token: string;
    readonly purpose: UploadGrantPurpose | null;
  }): Promise<AuthorizedUpload> {
    const grant = /^[A-Za-z0-9_-]{43}$/u.test(input.token)
      ? await this.#options.store.readUploadGrant({ tokenHash: digest(input.token) })
      : undefined;
    if (!grant) throw new PairedDeviceError(PAIRED_DEVICE_ERROR_CODES.UPLOAD_GRANT_INVALID, 401);
    if (input.purpose !== grant.purpose)
      throw new PairedDeviceError(PAIRED_DEVICE_ERROR_CODES.UPLOAD_GRANT_PATH, 403);
    if (grant.result !== null)
      return Object.freeze({ grant, replay: Object.freeze(JSON.parse(grant.result)) });
    if (grant.expiresAt <= this.#now().toISOString())
      throw new PairedDeviceError(PAIRED_DEVICE_ERROR_CODES.UPLOAD_GRANT_EXPIRED, 401);
    return Object.freeze({ grant, replay: null });
  }

  async #exclusive<TResult>(key: string, run: () => Promise<TResult>): Promise<TResult> {
    const previous = this.#queues.get(key) ?? Promise.resolve();
    const current = previous.then(run, run);
    const settled = current.then(
      () => undefined,
      () => undefined,
    );
    this.#queues.set(key, settled);
    try {
      return await current;
    } finally {
      if (this.#queues.get(key) === settled) this.#queues.delete(key);
    }
  }

  async #sweepMedia(): Promise<void> {
    const names = (await readdir(this.#media())).filter((name) => /^[0-9a-f]{64}$/u.test(name));
    const known = new Set(await this.#options.store.knownMediaDigests({ digests: names }));
    for (const name of names)
      if (!known.has(name))
        await this.#exclusive(`media:${name}`, async () => {
          const kept = await this.#options.store.knownMediaDigests({ digests: [name] });
          if (kept.length === 0) await rm(path.join(this.#media(), name), { force: true });
        });
  }

  async #lines(upload: ReceivedUpload, maximumLines: number, key: string): Promise<unknown[]> {
    const limits = this.#options.deviceConfiguration().limits;
    const cap = limits["device.upload.expanded_bytes"];
    const lineCap = limits["device.request.body_bytes"];
    const tooLong = (): never => {
      throw new PairedDeviceError(PAIRED_DEVICE_ERROR_CODES.UPLOAD_EXPANDED_TOO_LARGE, 413, {
        limit: lineCap,
        key: "device.request.body_bytes",
      });
    };
    const source = createReadStream(upload.file);
    const expanded = upload.gzip ? source.pipe(createGunzip()) : source;
    source.once("error", (error) => expanded.destroy(error));
    const decoder = new StringDecoder("utf8");
    const lines: unknown[] = [];
    const take = (line: string) => {
      if (line.trim().length === 0) return;
      if (Buffer.byteLength(line) > lineCap) tooLong();
      if (lines.length >= maximumLines)
        throw new PairedDeviceError(PAIRED_DEVICE_ERROR_CODES.BATCH_TOO_LARGE, 413, {
          limit: maximumLines,
          key,
        });
      try {
        lines.push(JSON.parse(line));
      } catch {
        invalid("upload_line");
      }
    };
    let bytes = 0;
    let pending = "";
    try {
      for await (const chunk of expanded as AsyncIterable<Buffer>) {
        bytes += chunk.length;
        if (bytes > cap)
          throw new PairedDeviceError(PAIRED_DEVICE_ERROR_CODES.UPLOAD_EXPANDED_TOO_LARGE, 413, {
            limit: cap,
            key: "device.upload.expanded_bytes",
          });
        const parts = (pending + decoder.write(chunk)).split("\n");
        pending = parts.pop() ?? "";
        if (Buffer.byteLength(pending) > lineCap) tooLong();
        for (const part of parts) take(part);
      }
      take(pending + decoder.end());
    } catch (error) {
      if (error instanceof PairedDeviceError) throw error;
      return invalid("upload_encoding");
    } finally {
      expanded.destroy();
      source.destroy();
    }
    return lines;
  }

  async consumeUpload(input: {
    readonly scope: PerceptionScope;
    readonly authentication: GatewayAuthenticationContext;
    readonly grant: UploadGrant;
    readonly upload: ReceivedUpload;
  }): Promise<Readonly<Record<string, unknown>>> {
    const { grant, upload } = input;
    const scope = this.#scope(input.scope);
    if (this.#consuming.has(grant.tokenHash)) {
      await rm(upload.file, { force: true });
      throw new PairedDeviceError(PAIRED_DEVICE_ERROR_CODES.UPLOAD_IN_PROGRESS, 409);
    }
    this.#consuming.add(grant.tokenHash);
    try {
      const again = await this.#options.store.readUploadGrant({ tokenHash: grant.tokenHash });
      if (!again) throw new PairedDeviceError(PAIRED_DEVICE_ERROR_CODES.UPLOAD_GRANT_INVALID, 401);
      if (again.result !== null) return Object.freeze(JSON.parse(again.result));
      if (upload.bytes !== grant.bytes || upload.sha256 !== grant.sha256)
        throw new PairedDeviceError(PAIRED_DEVICE_ERROR_CODES.UPLOAD_DIGEST_MISMATCH, 422);
      const limits = this.#options.deviceConfiguration().limits;
      let result: Record<string, unknown>;
      if (grant.purpose === "perception") {
        const ingested = await this.ingest({
          scope,
          authentication: input.authentication,
          deviceId: grant.deviceId,
          records: await this.#lines(
            upload,
            limits["device.perception.batch_records"],
            "device.perception.batch_records",
          ),
          idRange: { first: grant.recordIdFirst as string, last: grant.recordIdLast as string },
        });
        const counts: Record<string, number> = {};
        for (const { outcome } of ingested.outcomes) counts[outcome] = (counts[outcome] ?? 0) + 1;
        result = { purpose: grant.purpose, counts, reached: ingested.reached };
      } else if (grant.purpose === "track") {
        result = {
          purpose: grant.purpose,
          ...(await this.track({
            scope,
            deviceId: grant.deviceId,
            points: await this.#lines(
              upload,
              limits["device.track.batch_points"],
              "device.track.batch_points",
            ),
          })),
        };
      } else {
        if (upload.gzip) return invalid("upload_encoding");
        const settings = await this.settings(scope);
        const now = this.#now();
        const bounds = ownerDayBounds(now.toISOString(), this.#options.timeZone.current());
        const final = path.join(this.#media(), grant.sha256);
        const image = grant.mediaKind === "image" || grant.mediaKind === "screen";
        const stored = await this.#exclusive(`media:${grant.sha256}`, async () => {
          this.#placing.add(grant.sha256);
          try {
            await rename(upload.file, final);
            const outcome = await this.#options.store.recordMedia({
              ...scope,
              periodStart: bounds.start,
              recordIds: grant.recordIds,
              item: {
                id: `media:${grant.sha256}`,
                deviceId: grant.deviceId,
                kind: grant.mediaKind as PerceptionMediaKind,
                bytes: grant.bytes,
                sha256: grant.sha256,
                milliseconds: grant.mediaMilliseconds,
                receivedAt: now.toISOString(),
              },
              reservations: [
                {
                  key: "perception.media.daily_bytes",
                  amount: grant.bytes,
                  limit: this.#limit(settings, "perception.media.daily_bytes"),
                },
                ...(image
                  ? [
                      {
                        key: "perception.images.daily",
                        amount: 1,
                        limit: this.#limit(settings, "perception.images.daily"),
                      },
                    ]
                  : []),
                ...(grant.mediaMilliseconds === null
                  ? []
                  : [
                      {
                        key: "perception.server_asr.daily",
                        amount: grant.mediaMilliseconds,
                        limit: this.#limit(settings, "perception.server_asr.daily"),
                      },
                    ]),
              ],
            });
            if (!outcome.stored && !outcome.duplicate) await rm(final, { force: true });
            return outcome;
          } catch (error) {
            const kept = await this.#options.store
              .knownMediaDigests({ digests: [grant.sha256] })
              .catch(() => [grant.sha256]);
            if (kept.length === 0) await rm(final, { force: true });
            throw error;
          }
        });
        await this.#afterWrite(scope, settings, bounds.start, [
          "perception.media.daily_bytes",
          "perception.images.daily",
          "perception.server_asr.daily",
        ]);
        result = {
          purpose: grant.purpose,
          stored: stored.stored,
          duplicate: stored.duplicate,
          reached: stored.reached === null ? [] : [stored.reached],
        };
      }
      await this.#options.store.completeUploadGrant({
        tokenHash: grant.tokenHash,
        now: this.#now().toISOString(),
        result: JSON.stringify(result),
      });
      return Object.freeze(result);
    } finally {
      this.#consuming.delete(grant.tokenHash);
      await rm(upload.file, { force: true });
    }
  }

  async reportDeviceUsage(input: {
    readonly scope: PerceptionScope;
    readonly deviceId: string;
    readonly body: Record<string, unknown>;
  }): Promise<void> {
    const reported = USAGE_LIMIT_KEYS.filter((key) => USAGE_LIMITS[key].counter === "device");
    if (!onlyKeys(input.body, reported) || Object.keys(input.body).length === 0)
      return invalid("usage_report");
    const bounds = ownerDayBounds(this.#now().toISOString(), this.#options.timeZone.current());
    for (const key of reported) {
      const value = input.body[key];
      if (value === undefined) continue;
      const definition = USAGE_LIMITS[key];
      if (
        !Number.isSafeInteger(value) ||
        (value as number) < 0 ||
        (definition.unit === "percent" && (value as number) > 100)
      )
        return invalid("usage_report");
    }
    for (const key of reported) {
      const value = input.body[key];
      if (value === undefined) continue;
      await this.#options.store.reportDeviceUsage({
        ...this.#scope(input.scope),
        deviceId: input.deviceId,
        key,
        periodStart: bounds.start,
        value: value as number,
      });
    }
  }

  async usage(
    scope: PerceptionScope,
    read?: PerceptionSettings,
  ): Promise<{
    readonly day: string;
    readonly resetsAt: string;
    readonly warnPermille: number;
    readonly limits: readonly UsageLimitView[];
  }> {
    const now = this.#now();
    const bounds = ownerDayBounds(now.toISOString(), this.#options.timeZone.current());
    const settings = read ?? (await this.settings(scope));
    const rows = await this.#options.store.readUsage({
      ...this.#scope(scope),
      periodStart: bounds.start,
    });
    const { warnPermille } = this.#options.configuration();
    const limits: UsageLimitView[] = [];
    for (const key of USAGE_LIMIT_KEYS) {
      const definition = USAGE_LIMITS[key];
      const own = rows.filter((row) => row.key === key);
      let limit = this.#limit(settings, key);
      let used = own.find((row) => row.deviceId === "")?.used ?? 0;
      const devices = own
        .filter((row) => row.deviceId !== "")
        .map((row) => Object.freeze({ deviceId: row.deviceId, used: row.used }));
      if (definition.counter === "device")
        used = devices.reduce((most, device) => Math.max(most, device.used), 0);
      if (definition.counter === "proactive") {
        if (!this.#options.proactiveUsage) continue;
        limit = this.#options.proactiveUsage.limit();
        used = await this.#options.proactiveUsage.usedSince(this.#scope(scope), bounds.start);
      }
      limits.push(
        Object.freeze({
          key,
          unit: definition.unit,
          limit,
          defaultLimit: definition.defaultLimit,
          minimum: definition.minimum,
          maximum: definition.maximum,
          adjustable: definition.adjustable,
          used,
          devices: Object.freeze(devices),
          resetsAt: bounds.end,
          onReach: definition.onReach,
          state: usageLimitState(used, limit, warnPermille),
        }),
      );
    }
    return Object.freeze({
      day: bounds.day,
      resetsAt: bounds.end,
      warnPermille,
      limits: Object.freeze(limits),
    });
  }

  async countDayBySense(
    scope: PerceptionScope,
    day: string,
  ): Promise<readonly { readonly sense: PerceptionSense; readonly count: number }[]> {
    if (!DAY_PATTERN.test(day)) return invalid("day");
    return Object.freeze(
      await Promise.all(
        PERCEPTION_SENSES.map(async (sense) =>
          Object.freeze({
            sense,
            count: await this.#options.store.countDay({
              ...this.#scope(scope),
              day,
              types: [...perceptionTypesOfSense(sense)],
            }),
          }),
        ),
      ),
    );
  }

  async listDay(input: {
    readonly scope: PerceptionScope;
    readonly day: string | null;
    readonly sense: string | null;
    readonly types: readonly string[] | null;
    readonly cursor: string | null;
  }): Promise<PerceptionDayPage & { readonly day: string }> {
    const day = input.day ?? ownerLocalDay(this.#now().getTime(), this.#options.timeZone.current());
    if (!DAY_PATTERN.test(day)) return invalid("day");
    let types: PerceptionRecordType[] | null = null;
    if (input.sense !== null) {
      if (!(PERCEPTION_SENSES as readonly string[]).includes(input.sense)) return invalid("sense");
      types = [...perceptionTypesOfSense(input.sense as PerceptionSense)];
    }
    if (input.types !== null) {
      if (
        input.types.length === 0 ||
        input.types.some(
          (type) => !(PERCEPTION_RECORD_TYPE_NAMES as readonly string[]).includes(type),
        )
      )
        return invalid("types");
      const requested = input.types as PerceptionRecordType[];
      types = types === null ? requested : types.filter((type) => requested.includes(type));
    }
    const page = await this.#options.store.listDay({
      ...this.#scope(input.scope),
      day,
      types,
      cursor: input.cursor,
      limit: this.#options.configuration().listPageRows,
    });
    return Object.freeze({ ...page, day });
  }

  readEpisode(input: {
    readonly scope: PerceptionScope;
    readonly episodeId: string;
    readonly cursor: string | null;
  }) {
    return this.#options.store.readEpisode({
      ...this.#scope(input.scope),
      episodeId: input.episodeId,
      cursor: input.cursor,
      limit: this.#options.configuration().listPageRows,
    });
  }

  async recordCommandUtterance(scope: PerceptionScope, utteranceId: string): Promise<void> {
    if (!PERCEPTION_UTTERANCE_ID_PATTERN.test(utteranceId)) return invalid("utteranceId");
    await this.#options.store.recordCommandUtterance({
      ...this.#scope(scope),
      utteranceId,
      now: this.#now().toISOString(),
    });
  }
}
