import type { AgentId, OwnerId } from "@himawari-agent/domain";
import type { DataClassification } from "./common.js";
import type { DecisionLedgerWrite } from "./decision-ledger.js";

export const PERCEPTION_SENSES = [
  "hearing",
  "location",
  "body",
  "vision",
  "reading",
  "surroundings",
  "presence",
] as const;
export type PerceptionSense = (typeof PERCEPTION_SENSES)[number];

export const PERCEPTION_ORIGINS = ["owner_spoken", "other"] as const;
export type PerceptionOrigin = (typeof PERCEPTION_ORIGINS)[number];

export const PERCEPTION_CAPTURE_SOURCES = [
  "device_microphone",
  "airpods",
  "wearable_microphone",
  "device_sensor",
  "system_api",
  "share_extension",
  "safari_extension",
  "manual",
] as const;
export type PerceptionCaptureSource = (typeof PERCEPTION_CAPTURE_SOURCES)[number];

export const PERCEPTION_SPEAKER_KINDS = ["owner", "contact", "unknown"] as const;
export type PerceptionSpeakerKind = (typeof PERCEPTION_SPEAKER_KINDS)[number];

export const PERCEPTION_RECORD_STATUSES = ["active", "deleted"] as const;
export type PerceptionRecordStatus = (typeof PERCEPTION_RECORD_STATUSES)[number];

export const PERCEPTION_RECORD_ID_PATTERN = /^perception:[A-Za-z0-9_-]{16,64}$/u;
export const PERCEPTION_EPISODE_ID_PATTERN = /^episode:[0-9a-f]{32}$/u;
export const PERCEPTION_UTTERANCE_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/u;
export const PERCEPTION_TEXT_MAXIMUM = 32 * 1024;
export const PERCEPTION_DEVICE_TIME_MAXIMUM = 64;
export const PERCEPTION_CONFIDENCE_MAXIMUM = 1000;

export type PerceptionFieldRule =
  | {
      readonly kind: "string";
      readonly maximum: number;
      readonly optional?: true;
      readonly search?: true;
    }
  | {
      readonly kind: "integer" | "number";
      readonly minimum: number;
      readonly maximum: number;
      readonly optional?: true;
    }
  | { readonly kind: "boolean"; readonly optional?: true }
  | { readonly kind: "enum"; readonly values: readonly string[]; readonly optional?: true };

export type PerceptionFieldRules = Readonly<Record<string, PerceptionFieldRule>>;

export type PerceptionRetention = "until_deleted" | "surroundings";

export interface PerceptionRecordTypeDefinition {
  readonly sense: PerceptionSense;
  readonly dataClassification: DataClassification;
  readonly retention: PerceptionRetention;
  readonly lowValue: boolean;
  readonly text: "required" | "optional" | "none";
  readonly evidence: PerceptionFieldRules;
}

const text = (maximum: number): PerceptionFieldRule => ({ kind: "string", maximum });
const optionalText = (maximum: number): PerceptionFieldRule => ({
  kind: "string",
  maximum,
  optional: true,
});
const searchText = (maximum: number): PerceptionFieldRule => ({
  kind: "string",
  maximum,
  search: true,
});
const optionalSearchText = (maximum: number): PerceptionFieldRule => ({
  kind: "string",
  maximum,
  optional: true,
  search: true,
});
const oneOf = (...values: string[]): PerceptionFieldRule => ({ kind: "enum", values });
const optionalOneOf = (...values: string[]): PerceptionFieldRule => ({
  kind: "enum",
  values,
  optional: true,
});
const flag: PerceptionFieldRule = { kind: "boolean" };
const optionalFlag: PerceptionFieldRule = { kind: "boolean", optional: true };
const latitude: PerceptionFieldRule = { kind: "number", minimum: -90, maximum: 90 };
const longitude: PerceptionFieldRule = { kind: "number", minimum: -180, maximum: 180 };
const optionalLatitude: PerceptionFieldRule = { ...latitude, optional: true };
const optionalLongitude: PerceptionFieldRule = { ...longitude, optional: true };
const optionalMilliseconds: PerceptionFieldRule = {
  kind: "integer",
  minimum: 0,
  maximum: 9_999_999_999_999,
  optional: true,
};
const URL_MAXIMUM = 2048;

function recordType(
  sense: PerceptionSense,
  textMode: PerceptionRecordTypeDefinition["text"],
  evidence: PerceptionFieldRules,
): PerceptionRecordTypeDefinition {
  const surroundings = sense === "surroundings";
  return Object.freeze({
    sense,
    dataClassification: "private",
    retention: surroundings ? "surroundings" : "until_deleted",
    lowValue: surroundings,
    text: textMode,
    evidence: Object.freeze(evidence),
  });
}

export const PERCEPTION_RECORD_TYPES = Object.freeze({
  "speech.utterance": recordType("hearing", "required", {
    durationMs: { kind: "integer", minimum: 0, maximum: 3_600_000 },
    language: optionalText(16),
    utteranceId: optionalText(64),
    transcriber: optionalOneOf("device", "server", "third_party"),
  }),
  "location.visit": recordType("location", "none", {
    latitude,
    longitude,
    accuracyMeters: { kind: "number", minimum: 0, maximum: 100_000, optional: true },
    arrivedAtMs: optionalMilliseconds,
    departedAtMs: optionalMilliseconds,
    placeName: optionalSearchText(128),
    timeZone: optionalText(64),
  }),
  "location.region": recordType("location", "none", {
    regionId: text(128),
    transition: oneOf("enter", "exit"),
    latitude: optionalLatitude,
    longitude: optionalLongitude,
  }),
  "health.day": recordType("body", "none", {
    asleepMinutes: { kind: "integer", minimum: 0, maximum: 1440, optional: true },
    bedAtMs: optionalMilliseconds,
    wakeAtMs: optionalMilliseconds,
    steps: { kind: "integer", minimum: 0, maximum: 1_000_000, optional: true },
    restingHeartRate: { kind: "integer", minimum: 1, maximum: 300, optional: true },
  }),
  "health.sample": recordType("body", "none", {
    subtype: oneOf("workout"),
    value: { kind: "number", minimum: 0, maximum: 1_000_000_000 },
    unit: text(16),
    startMs: optionalMilliseconds,
    endMs: optionalMilliseconds,
    workoutType: optionalText(64),
  }),
  "photo.asset": recordType("vision", "optional", {
    assetId: text(128),
    latitude: optionalLatitude,
    longitude: optionalLongitude,
  }),
  "photo.screenshot": recordType("vision", "optional", { assetId: text(128) }),
  "camera.capture": recordType("vision", "optional", { assetId: optionalText(128) }),
  "share.item": recordType("vision", "optional", {
    url: optionalText(URL_MAXIMUM),
    title: optionalSearchText(256),
    sourceApp: optionalText(128),
  }),
  "screen.text": recordType("vision", "required", {
    appName: optionalText(128),
    windowTitle: optionalSearchText(256),
  }),
  "web.page": recordType("reading", "optional", {
    url: text(URL_MAXIMUM),
    title: optionalSearchText(256),
  }),
  "message.text": recordType("reading", "required", {
    service: oneOf("sms", "imessage"),
    sender: optionalText(128),
    direction: optionalOneOf("incoming", "outgoing"),
  }),
  "clipboard.item": recordType("reading", "required", { sourceApp: optionalText(128) }),
  "context.now_playing": recordType("surroundings", "none", {
    title: searchText(256),
    artist: optionalSearchText(256),
    app: optionalText(128),
  }),
  "context.connectivity": recordType("surroundings", "none", {
    network: oneOf("wifi", "cellular", "none"),
    bluetoothDevice: optionalText(128),
    carPlay: optionalFlag,
  }),
  "context.power": recordType("surroundings", "none", {
    batteryPercent: { kind: "integer", minimum: 0, maximum: 100 },
    charging: flag,
    lowPowerMode: optionalFlag,
  }),
  "context.focus": recordType("surroundings", "none", {
    active: flag,
    focusName: optionalText(64),
  }),
  "context.app": recordType("surroundings", "none", {
    appName: text(128),
    bundleId: optionalText(256),
  }),
  "home.state": recordType("surroundings", "none", {
    accessoryId: text(128),
    characteristic: text(64),
    value: text(128),
  }),
  "presence.app": recordType("presence", "none", {
    surface: oneOf("iphone", "watch", "mac", "web"),
    visible: flag,
  }),
} as const satisfies Record<string, PerceptionRecordTypeDefinition>);

export type PerceptionRecordType = keyof typeof PERCEPTION_RECORD_TYPES;

export const PERCEPTION_SEARCH_INDEX_RULES = "text-and-named-evidence";

export function perceptionSearchEvidenceText(
  type: PerceptionRecordType,
  evidence: Readonly<Record<string, string | number | boolean>>,
): string {
  const rules = PERCEPTION_RECORD_TYPES[type].evidence as PerceptionFieldRules;
  return Object.entries(rules)
    .flatMap(([name, rule]) => {
      const value = evidence[name];
      return rule.kind === "string" && rule.search && typeof value === "string" && value !== ""
        ? [value]
        : [];
    })
    .join(" · ");
}
export const PERCEPTION_RECORD_TYPE_NAMES = Object.freeze(
  Object.keys(PERCEPTION_RECORD_TYPES) as PerceptionRecordType[],
);
export const PERCEPTION_RETIRED_TYPES: readonly PerceptionRecordType[] = Object.freeze([
  "share.item",
  "web.page",
]);
export const PERCEPTION_UNPRODUCED_TYPES: readonly PerceptionRecordType[] = Object.freeze([
  ...PERCEPTION_RETIRED_TYPES,
  "camera.capture",
  "screen.text",
  "context.now_playing",
  "context.connectivity",
  "context.power",
  "context.focus",
  "context.app",
  "home.state",
  "presence.app",
]);
export const PERCEPTION_PRODUCED_TYPE_NAMES: readonly PerceptionRecordType[] = Object.freeze(
  PERCEPTION_RECORD_TYPE_NAMES.filter((type) => !PERCEPTION_UNPRODUCED_TYPES.includes(type)),
);
export const PERCEPTION_READABLE_TYPE_NAMES: readonly PerceptionRecordType[] = Object.freeze(
  PERCEPTION_RECORD_TYPE_NAMES.filter(
    (type) =>
      PERCEPTION_PRODUCED_TYPE_NAMES.includes(type) || PERCEPTION_RETIRED_TYPES.includes(type),
  ),
);
export const PERCEPTION_PRODUCED_SENSES: readonly PerceptionSense[] = Object.freeze(
  PERCEPTION_SENSES.filter((sense) =>
    PERCEPTION_PRODUCED_TYPE_NAMES.some((type) => PERCEPTION_RECORD_TYPES[type].sense === sense),
  ),
);
export const PERCEPTION_EPISODE_ANCHOR_TYPES: readonly PerceptionRecordType[] = Object.freeze([
  "speech.utterance",
]);
export const PERCEPTION_EPISODE_BOUNDARY_TYPES: readonly PerceptionRecordType[] = Object.freeze([
  "location.visit",
  "location.region",
]);
export const PERCEPTION_EPISODE_DETACHED_TYPES: readonly PerceptionRecordType[] = Object.freeze(
  PERCEPTION_RECORD_TYPE_NAMES.filter((type) => PERCEPTION_RECORD_TYPES[type].sense === "body"),
);

export interface HealthWorkoutView {
  readonly recordId: string;
  readonly startAtMs: number | null;
  readonly endAtMs: number | null;
  readonly minutes: number;
  readonly workoutType: string | null;
}

export interface HealthDayView {
  readonly day: string;
  readonly recordIds: readonly string[];
  readonly asleepMinutes: number | null;
  readonly bedAtMs: number | null;
  readonly wakeAtMs: number | null;
  readonly steps: number | null;
  readonly restingHeartRate: number | null;
  readonly workouts: readonly HealthWorkoutView[];
}

export interface HealthOverview {
  readonly days: readonly HealthDayView[];
  readonly shownDays: number;
  readonly latestDay: string | null;
  readonly sleepMissingDays: number | null;
  readonly uses: readonly PerceptionUse[];
}

export function perceptionTypesOfSense(sense: PerceptionSense): readonly PerceptionRecordType[] {
  return PERCEPTION_RECORD_TYPE_NAMES.filter(
    (type) => PERCEPTION_RECORD_TYPES[type].sense === sense,
  );
}

export const DEVICE_MIRROR_KINDS = Object.freeze({
  calendar_event: Object.freeze({
    title: text(512),
    startsAtMs: { kind: "integer", minimum: 0, maximum: 9_999_999_999_999 },
    endsAtMs: { kind: "integer", minimum: 0, maximum: 9_999_999_999_999 },
    allDay: flag,
    calendarName: optionalText(128),
    location: optionalText(512),
    notes: optionalText(4096),
    attendeeCount: { kind: "integer", minimum: 0, maximum: 10_000, optional: true },
  }),
  reminder: Object.freeze({
    title: text(512),
    completed: flag,
    dueAtMs: optionalMilliseconds,
    listName: optionalText(128),
    notes: optionalText(4096),
  }),
  contact: Object.freeze({
    name: text(256),
    organization: optionalText(256),
    phones: optionalText(1024),
    emails: optionalText(1024),
    birthday: optionalText(16),
  }),
  home_accessory: Object.freeze({
    name: text(128),
    category: text(64),
    room: optionalText(128),
    reachable: optionalFlag,
  }),
} as const satisfies Record<string, PerceptionFieldRules>);

export type DeviceMirrorKind = keyof typeof DEVICE_MIRROR_KINDS;
export const DEVICE_MIRROR_KIND_NAMES = Object.freeze(
  Object.keys(DEVICE_MIRROR_KINDS) as DeviceMirrorKind[],
);
export const DEVICE_MIRROR_EXTERNAL_ID_MAXIMUM = 256;
export const DEVICE_MIRROR_SYNC_ID_PATTERN = /^[A-Za-z0-9_-]{16,64}$/u;

export function validatePerceptionFields(
  rules: PerceptionFieldRules,
  input: unknown,
): Readonly<Record<string, string | number | boolean>> | null {
  if (!input || typeof input !== "object" || Array.isArray(input)) return null;
  const source = input as Record<string, unknown>;
  if (Object.keys(source).some((key) => !Object.hasOwn(rules, key))) return null;
  const ordered: Record<string, string | number | boolean> = {};
  for (const [key, rule] of Object.entries(rules)) {
    const value = source[key];
    if (value === undefined) {
      if (rule.optional) continue;
      return null;
    }
    switch (rule.kind) {
      case "string":
        if (typeof value !== "string" || value.length === 0 || [...value].length > rule.maximum)
          return null;
        break;
      case "integer":
        if (!Number.isSafeInteger(value)) return null;
        if ((value as number) < rule.minimum || (value as number) > rule.maximum) return null;
        break;
      case "number":
        if (typeof value !== "number" || !Number.isFinite(value)) return null;
        if (value < rule.minimum || value > rule.maximum) return null;
        break;
      case "boolean":
        if (typeof value !== "boolean") return null;
        break;
      case "enum":
        if (typeof value !== "string" || !rule.values.includes(value)) return null;
        break;
    }
    ordered[key] = value as string | number | boolean;
  }
  return Object.freeze(ordered);
}

export function resolvePerceptionOrigin(input: {
  readonly type: PerceptionRecordType;
  readonly speakerKind: PerceptionSpeakerKind | null;
  readonly ownerVoiceQualified: boolean;
}): PerceptionOrigin {
  return input.ownerVoiceQualified &&
    PERCEPTION_EPISODE_ANCHOR_TYPES.includes(input.type) &&
    input.speakerKind === "owner"
    ? "owner_spoken"
    : "other";
}

export const UPLOAD_GRANT_PURPOSES = ["perception", "track", "media"] as const;
export type UploadGrantPurpose = (typeof UPLOAD_GRANT_PURPOSES)[number];
export const UPLOAD_BATCH_ID_PATTERN = /^[A-Za-z0-9_-]{16,64}$/u;
export const PERCEPTION_MEDIA_KINDS = ["audio", "image", "screen"] as const;
export type PerceptionMediaKind = (typeof PERCEPTION_MEDIA_KINDS)[number];

export interface PerceptionConfiguration {
  readonly episodeSilenceSeconds: number;
  readonly episodeMaximumSeconds: number;
  readonly uploadGrantTtlSeconds: number;
  readonly warnPermille: number;
  readonly pauseMaximumSeconds: number;
  readonly trackRetentionDays: number;
  readonly surroundingsRetentionDays: number;
  readonly pruneIntervalSeconds: number;
  readonly listPageRows: number;
  readonly previewCharacters: number;
  readonly mediaRetentionDays: number;
  readonly deletionPlanTtlSeconds: number;
  readonly deletionChunk: number;
  readonly deletionMaxIds: number;
  readonly deletionFeedRows: number;
  readonly readMaximumRecords: number;
  readonly readMaximumCharacters: number;
  readonly readMaximumDays: number;
  readonly readMaximumScanned: number;
  readonly extractIntervalSeconds: number;
  readonly extractMaximumAttempts: number;
  readonly extractRetrySeconds: number;
  readonly extractRequestTimeoutSeconds: number;
  readonly extractMaximumOutputTokens: number;
  readonly extractCalendarDays: number;
  readonly extractMaximumCandidates: number;
  readonly extractBatchEpisodes: number;
  readonly actionExpirySeconds: number;
  readonly actionPresenceExpirySeconds: number;
  readonly actionWaitSeconds: number;
  readonly actionReconnectSeconds: number;
  readonly actionRecentSeconds: number;
  readonly actionClaimBatch: number;
  readonly healthBackfillDays: number;
  readonly healthSettleHours: number;
  readonly healthShownDays: number;
  readonly healthShownUses: number;
  readonly healthSleepMissingDays: number;
}

export const PERCEPTION_CONFIGURATION_DEFAULTS: PerceptionConfiguration = Object.freeze({
  episodeSilenceSeconds: 300,
  episodeMaximumSeconds: 3600,
  uploadGrantTtlSeconds: 7 * 24 * 3600,
  warnPermille: 800,
  pauseMaximumSeconds: 24 * 3600,
  trackRetentionDays: 90,
  surroundingsRetentionDays: 30,
  pruneIntervalSeconds: 3600,
  listPageRows: 100,
  previewCharacters: 200,
  mediaRetentionDays: 7,
  deletionPlanTtlSeconds: 600,
  deletionChunk: 200,
  deletionMaxIds: 500,
  deletionFeedRows: 200,
  readMaximumRecords: 50,
  readMaximumCharacters: 8000,
  readMaximumDays: 31,
  readMaximumScanned: 5000,
  extractIntervalSeconds: 60,
  extractMaximumAttempts: 5,
  extractRetrySeconds: 300,
  extractRequestTimeoutSeconds: 120,
  extractMaximumOutputTokens: 2000,
  extractCalendarDays: 21,
  extractMaximumCandidates: 12,
  extractBatchEpisodes: 4,
  actionExpirySeconds: 600,
  actionPresenceExpirySeconds: 120,
  actionWaitSeconds: 20,
  actionReconnectSeconds: 10,
  actionRecentSeconds: 60,
  actionClaimBatch: 20,
  healthBackfillDays: 30,
  healthSettleHours: 6,
  healthShownDays: 30,
  healthShownUses: 20,
  healthSleepMissingDays: 2,
});

export const PERCEPTION_CONFIGURATION_RANGES: Readonly<
  Record<keyof PerceptionConfiguration, readonly [number, number]>
> = Object.freeze({
  episodeSilenceSeconds: [10, 3600],
  episodeMaximumSeconds: [60, 24 * 3600],
  uploadGrantTtlSeconds: [60, 30 * 24 * 3600],
  warnPermille: [1, 999],
  pauseMaximumSeconds: [60, 30 * 24 * 3600],
  trackRetentionDays: [1, 3650],
  surroundingsRetentionDays: [1, 3650],
  pruneIntervalSeconds: [60, 24 * 3600],
  listPageRows: [1, 500],
  previewCharacters: [20, 2000],
  mediaRetentionDays: [1, 90],
  deletionPlanTtlSeconds: [60, 24 * 3600],
  deletionChunk: [1, 5000],
  deletionMaxIds: [1, 5000],
  deletionFeedRows: [1, 1000],
  readMaximumRecords: [1, 500],
  readMaximumCharacters: [200, 200_000],
  readMaximumDays: [1, 366],
  readMaximumScanned: [500, 200_000],
  extractIntervalSeconds: [5, 24 * 3600],
  extractMaximumAttempts: [1, 20],
  extractRetrySeconds: [10, 24 * 3600],
  extractRequestTimeoutSeconds: [5, 600],
  extractMaximumOutputTokens: [200, 16_000],
  extractCalendarDays: [7, 62],
  extractMaximumCandidates: [1, 50],
  extractBatchEpisodes: [1, 50],
  actionExpirySeconds: [30, 86_400],
  actionPresenceExpirySeconds: [30, 3600],
  actionWaitSeconds: [0, 120],
  actionReconnectSeconds: [0, 60],
  actionRecentSeconds: [0, 3600],
  actionClaimBatch: [1, 200],
  healthBackfillDays: [1, 366],
  healthSettleHours: [0, 48],
  healthShownDays: [1, 366],
  healthShownUses: [1, 200],
  healthSleepMissingDays: [1, 366],
});

export const PERCEPTION_RETENTION_KEYS = ["track", "surroundings"] as const;
export type PerceptionRetentionKey = (typeof PERCEPTION_RETENTION_KEYS)[number];
export const PERCEPTION_RETENTION_CONFIGURATION = Object.freeze({
  track: "trackRetentionDays",
  surroundings: "surroundingsRetentionDays",
} as const satisfies Record<PerceptionRetentionKey, keyof PerceptionConfiguration>);

export interface PerceptionScope {
  readonly ownerId: OwnerId;
  readonly agentId: AgentId;
}

export interface PerceptionSettings {
  readonly revision: number;
  readonly disabledSenses: readonly PerceptionSense[];
  readonly pausedFrom: string | null;
  readonly pausedUntil: string | null;
  readonly retentionDays: Readonly<Partial<Record<PerceptionRetentionKey, number>>>;
  readonly limitOverrides: Readonly<Record<string, number>>;
  readonly updatedAt: string | null;
}

export interface PerceptionRecordInput {
  readonly searchTerms?: readonly string[];
  readonly searchVersion?: string;
  readonly id: string;
  readonly type: PerceptionRecordType;
  readonly origin: PerceptionOrigin;
  readonly captureSource: PerceptionCaptureSource;
  readonly occurredAtMs: number;
  readonly occurredAtDevice: string;
  readonly localDay: string;
  readonly confidence: number;
  readonly speakerKind: PerceptionSpeakerKind | null;
  readonly speakerRef: string | null;
  readonly contentRef: string | null;
  readonly dataClassification: DataClassification;
  readonly evidence: Readonly<Record<string, string | number | boolean>>;
  readonly lowValue: boolean;
  readonly audioMilliseconds: number;
}

export type PerceptionIngestOutcome =
  | "stored"
  | "duplicate"
  | "limit_reached"
  | "suppressed_by_deletion";

export interface PerceptionIngestResult {
  readonly outcomes: readonly { readonly id: string; readonly outcome: PerceptionIngestOutcome }[];
  readonly reached: readonly string[];
}

export interface PerceptionRecord {
  readonly id: string;
  readonly deviceId: string;
  readonly type: PerceptionRecordType;
  readonly origin: PerceptionOrigin;
  readonly captureSource: PerceptionCaptureSource;
  readonly occurredAtMs: number;
  readonly receivedAtMs: number;
  readonly occurredAtDevice: string;
  readonly localDay: string;
  readonly confidence: number;
  readonly speakerKind: PerceptionSpeakerKind | null;
  readonly speakerRef: string | null;
  readonly episodeId: string | null;
  readonly contentRef: string | null;
  readonly dataClassification: DataClassification;
  readonly evidence: Readonly<Record<string, string | number | boolean>>;
  readonly status: PerceptionRecordStatus;
}

export interface PerceptionEpisode {
  readonly id: string;
  readonly startedAtMs: number;
  readonly endedAtMs: number;
  readonly localDay: string;
  readonly recordCount: number;
  readonly status: PerceptionRecordStatus;
}

export interface PerceptionEpisodeOverview {
  readonly types: readonly PerceptionRecordType[];
  readonly deviceIds: readonly string[];
  readonly lead: PerceptionRecord | null;
}

export type PerceptionDayRow =
  | {
      readonly kind: "episode";
      readonly atMs: number;
      readonly episode: PerceptionEpisode;
      readonly overview: PerceptionEpisodeOverview;
    }
  | { readonly kind: "record"; readonly atMs: number; readonly record: PerceptionRecord };

export interface PerceptionDayPage {
  readonly rows: readonly PerceptionDayRow[];
  readonly total: number;
  readonly nextCursor: string | null;
}

export interface DeviceMirrorItemInput {
  readonly externalId: string;
  readonly version: number;
  readonly deleted: boolean;
  readonly data: Readonly<Record<string, string | number | boolean>> | null;
}

export interface DeviceMirrorItem extends DeviceMirrorItemInput {
  readonly deviceId: string;
  readonly kind: DeviceMirrorKind;
  readonly updatedAtMs: number;
}

export interface TrackPointInput {
  readonly occurredAtMs: number;
  readonly latitudeE7: number;
  readonly longitudeE7: number;
  readonly accuracyDecimeters: number | null;
  readonly speedCentimetersPerSecond: number | null;
  readonly localDay: string;
}

export interface UploadGrant {
  readonly tokenHash: string;
  readonly deviceId: string;
  readonly purpose: UploadGrantPurpose;
  readonly sha256: string;
  readonly bytes: number;
  readonly recordIdFirst: string | null;
  readonly recordIdLast: string | null;
  readonly batchId: string | null;
  readonly mediaKind: PerceptionMediaKind | null;
  readonly mediaMilliseconds: number | null;
  readonly recordIds: readonly string[];
  readonly createdAt: string;
  readonly expiresAt: string;
  readonly usedAt: string | null;
  readonly result: string | null;
}

export const PERCEPTION_DELETION_TARGET_KINDS = ["records", "episode", "day", "types"] as const;
export type PerceptionDeletionTargetKind = (typeof PERCEPTION_DELETION_TARGET_KINDS)[number];

export interface PerceptionDeletionTarget {
  readonly kind: PerceptionDeletionTargetKind;
  readonly ids: readonly string[];
  readonly episodeId: string | null;
  readonly day: string | null;
  readonly deviceId: string | null;
  readonly types: readonly string[];
}

export interface PerceptionDeletionCounts {
  readonly records: number;
  readonly trackPoints: number;
  readonly media: number;
}

export const PERCEPTION_DELETION_STATUSES = ["planned", "running", "verified"] as const;
export type PerceptionDeletionStatus = (typeof PERCEPTION_DELETION_STATUSES)[number];

export interface PerceptionDeletion {
  readonly id: string;
  readonly status: PerceptionDeletionStatus;
  readonly target: PerceptionDeletionTarget;
  readonly boundMs: number;
  readonly plan: PerceptionDeletionCounts;
  readonly receipt: PerceptionDeletionCounts | null;
  readonly createdAt: string;
  readonly expiresAt: string;
  readonly startedAt: string | null;
  readonly finishedAt: string | null;
  readonly pendingPayloads: number;
}

export interface PerceptionDeletionScope {
  readonly revision: number;
  readonly kind: PerceptionDeletionTargetKind;
  readonly deviceId: string | null;
  readonly day: string | null;
  readonly types: readonly string[];
  readonly recordIds: readonly string[];
  readonly track: boolean;
  readonly boundMs: number;
}

export interface LimitUsageRow {
  readonly key: string;
  readonly deviceId: string;
  readonly periodStart: string;
  readonly used: number;
  readonly warnedAt: string | null;
}

export interface LimitReservation {
  readonly key: string;
  readonly amount: number;
  readonly limit: number | null;
}

export interface PerceptionMediaItem {
  readonly id: string;
  readonly deviceId: string;
  readonly kind: PerceptionMediaKind;
  readonly bytes: number;
  readonly sha256: string;
  readonly milliseconds: number | null;
  readonly receivedAt: string;
  readonly status: "pending" | "processed" | "deleted";
}

export const PERCEPTION_EXTRACTION_STATUSES = [
  "running",
  "done",
  "retry",
  "waiting_budget",
  "failed",
] as const;
export type PerceptionExtractionStatus = (typeof PERCEPTION_EXTRACTION_STATUSES)[number];

export interface PerceptionExtractionState {
  readonly episodeId: string;
  readonly status: PerceptionExtractionStatus;
  readonly attempts: number;
  readonly recordCount: number;
  readonly nextAttemptAt: string | null;
  readonly errorCode: string | null;
  readonly costMicros: number;
  readonly updatedAt: string;
}

export interface PerceptionUse {
  readonly runId: string;
  readonly threadId: string;
  readonly usedAtMs: number;
  readonly messageId: string | null;
  readonly contentRef: string | null;
}

export interface PerceptionStorePort {
  listRecordsBetween(
    input: PerceptionScope & {
      readonly fromMs: number;
      readonly toMs: number;
      readonly types: readonly PerceptionRecordType[] | null;
      readonly after: { readonly atMs: number; readonly id: string } | null;
      readonly limit: number;
    },
  ): Promise<{ readonly records: readonly PerceptionRecord[]; readonly total: number }>;
  readRecords(
    input: PerceptionScope & { readonly ids: readonly string[] },
  ): Promise<readonly PerceptionRecord[]>;
  listEpisodesToExtract(
    input: PerceptionScope & {
      readonly endedBeforeMs: number;
      readonly now: string;
      readonly maximumAttempts: number;
      readonly limit: number;
    },
  ): Promise<readonly PerceptionEpisode[]>;
  readExtraction(
    input: PerceptionScope & { readonly episodeId: string },
  ): Promise<PerceptionExtractionState | undefined>;
  beginExtraction(
    input: PerceptionScope & {
      readonly episodeId: string;
      readonly recordCount: number;
      readonly leaseUntil: string;
      readonly now: string;
    },
  ): Promise<PerceptionExtractionState | undefined>;
  settleExtraction(
    input: PerceptionScope & {
      readonly episodeId: string;
      readonly status: Exclude<PerceptionExtractionStatus, "running">;
      readonly nextAttemptAt: string | null;
      readonly errorCode: string | null;
      readonly costMicros: number;
      readonly now: string;
      readonly decisions: readonly DecisionLedgerWrite[];
    },
  ): Promise<PerceptionExtractionState>;
  recordCommandUtterance(
    input: PerceptionScope & { readonly utteranceId: string; readonly now: string },
  ): Promise<void>;
  recordUse(
    input: PerceptionScope & {
      readonly runId: string;
      readonly toolCallId: string;
      readonly senses: readonly PerceptionSense[];
      readonly usedAtMs: number;
    },
  ): Promise<void>;
  listUses(
    input: PerceptionScope & {
      readonly sense: PerceptionSense;
      readonly sinceMs: number;
      readonly limit: number;
    },
  ): Promise<readonly PerceptionUse[]>;
  commandUtterances(
    input: PerceptionScope & { readonly utteranceIds: readonly string[] },
  ): Promise<readonly string[]>;
  readSettings(input: PerceptionScope): Promise<PerceptionSettings>;
  writeSettings(
    input: PerceptionScope & {
      readonly expectedRevision: number;
      readonly now: string;
      readonly values: Omit<PerceptionSettings, "revision" | "updatedAt">;
      readonly decisions: readonly DecisionLedgerWrite[];
    },
  ): Promise<PerceptionSettings>;
  knownRecordIds(
    input: PerceptionScope & { readonly ids: readonly string[] },
  ): Promise<readonly string[]>;
  releaseContent(input: PerceptionScope & { readonly refs: readonly string[] }): Promise<number>;
  knownMediaDigests(input: { readonly digests: readonly string[] }): Promise<readonly string[]>;
  ingestRecords(
    input: PerceptionScope & {
      readonly deviceId: string;
      readonly now: string;
      readonly periodStart: string;
      readonly records: readonly PerceptionRecordInput[];
      readonly recordLimit: number;
      readonly audioLimit: number;
      readonly recordLimitKey: string;
      readonly audioLimitKey: string;
      readonly episodeSilenceMs: number;
      readonly episodeMaximumMs: number;
      readonly episodeAnchorTypes: readonly PerceptionRecordType[];
      readonly episodeBoundaryTypes: readonly PerceptionRecordType[];
      readonly episodeDetachedTypes: readonly PerceptionRecordType[];
    },
  ): Promise<PerceptionIngestResult>;
  listDay(
    input: PerceptionScope & {
      readonly day: string;
      readonly types: readonly PerceptionRecordType[] | null;
      readonly cursor: string | null;
      readonly limit: number;
    },
  ): Promise<PerceptionDayPage>;
  searchRecords(
    input: PerceptionScope & {
      readonly terms: readonly string[];
      readonly limit: number;
    },
  ): Promise<readonly PerceptionRecord[]>;
  listStaleSearchRecords(
    input: PerceptionScope & {
      readonly version: string;
      readonly limit: number;
      readonly excludeRecordIds?: readonly string[];
    },
  ): Promise<readonly PerceptionRecord[]>;
  replaceSearchTerms(
    input: PerceptionScope & {
      readonly recordId: string;
      readonly version: string;
      readonly terms: readonly string[];
    },
  ): Promise<boolean>;
  countDay(
    input: PerceptionScope & {
      readonly day: string;
      readonly types: readonly PerceptionRecordType[] | null;
    },
  ): Promise<number>;
  readEpisode(
    input: PerceptionScope & {
      readonly episodeId: string;
      readonly cursor: string | null;
      readonly limit: number;
    },
  ): Promise<
    | {
        readonly episode: PerceptionEpisode;
        readonly overview: PerceptionEpisodeOverview;
        readonly records: readonly PerceptionRecord[];
        readonly nextCursor: string | null;
      }
    | undefined
  >;
  setRecordStatus(
    input: PerceptionScope & {
      readonly recordId: string;
      readonly status: PerceptionRecordStatus;
    },
  ): Promise<boolean>;
  syncMirror(
    input: PerceptionScope & {
      readonly deviceId: string;
      readonly kind: DeviceMirrorKind;
      readonly mode: "full" | "delta";
      readonly syncId: string;
      readonly final: boolean;
      readonly now: string;
      readonly items: readonly DeviceMirrorItemInput[];
    },
  ): Promise<{
    readonly applied: number;
    readonly stale: number;
    readonly removed: number;
    readonly active: number;
  }>;
  listMirror(
    input: PerceptionScope & { readonly kind: DeviceMirrorKind; readonly includeDeleted: boolean },
  ): Promise<readonly DeviceMirrorItem[]>;
  insertTrackPoints(
    input: PerceptionScope & {
      readonly deviceId: string;
      readonly now: string;
      readonly periodStart: string;
      readonly limitKey: string;
      readonly limit: number;
      readonly points: readonly TrackPointInput[];
    },
  ): Promise<{
    readonly stored: number;
    readonly duplicates: number;
    readonly limitReached: number;
  }>;
  countTrackPoints(input: PerceptionScope & { readonly day: string }): Promise<number>;
  listTrackPoints(
    input: PerceptionScope & { readonly fromMs: number; readonly toMs: number },
  ): Promise<
    readonly {
      readonly atMs: number;
      readonly latitude: number;
      readonly longitude: number;
      readonly accuracyMeters: number | null;
    }[]
  >;
  latestRecordBefore(
    input: PerceptionScope & { readonly beforeMs: number; readonly type: PerceptionRecordType },
  ): Promise<number | null>;
  namePlaces(
    input: PerceptionScope & {
      readonly recordIds: readonly string[];
      readonly name: string | null;
      readonly now: string;
    },
  ): Promise<number>;
  createUploadGrant(
    input: PerceptionScope & Omit<UploadGrant, "usedAt" | "result" | "createdAt"> & { now: string },
  ): Promise<"created" | "batch_used">;
  readUploadGrant(input: { readonly tokenHash: string }): Promise<UploadGrant | undefined>;
  completeUploadGrant(input: {
    readonly tokenHash: string;
    readonly now: string;
    readonly result: string;
  }): Promise<void>;
  recordMedia(
    input: PerceptionScope & {
      readonly item: Omit<PerceptionMediaItem, "status">;
      readonly recordIds?: readonly string[];
      readonly periodStart: string;
      readonly reservations: readonly LimitReservation[];
    },
  ): Promise<{
    readonly stored: boolean;
    readonly duplicate: boolean;
    readonly reached: string | null;
  }>;
  listMedia(
    input: PerceptionScope & { readonly status: PerceptionMediaItem["status"] },
  ): Promise<readonly PerceptionMediaItem[]>;
  readUsage(
    input: PerceptionScope & { readonly periodStart: string },
  ): Promise<readonly LimitUsageRow[]>;
  reserveUsage(
    input: PerceptionScope & {
      readonly key: string;
      readonly periodStart: string;
      readonly amount: number;
      readonly limit: number | null;
    },
  ): Promise<boolean>;
  reportDeviceUsage(
    input: PerceptionScope & {
      readonly deviceId: string;
      readonly key: string;
      readonly periodStart: string;
      readonly value: number;
    },
  ): Promise<void>;
  markUsageWarned(
    input: PerceptionScope & {
      readonly key: string;
      readonly periodStart: string;
      readonly now: string;
    },
  ): Promise<boolean>;
  prune(
    input: PerceptionScope & {
      readonly now: string;
      readonly trackBeforeMs: number;
      readonly surroundingsBeforeMs: number;
      readonly surroundingsTypes: readonly PerceptionRecordType[];
      readonly mediaBefore: string;
    },
  ): Promise<{
    readonly trackPoints: number;
    readonly records: number;
    readonly grants: number;
    readonly media: number;
  }>;
  planDeletion(
    input: PerceptionScope & {
      readonly id: string;
      readonly target: PerceptionDeletionTarget;
      readonly trackTypes: readonly string[];
      readonly now: string;
      readonly expiresAt: string;
    },
  ): Promise<PerceptionDeletion | "episode_unknown" | "device_unknown">;
  readDeletion(
    input: PerceptionScope & { readonly id: string },
  ): Promise<PerceptionDeletion | undefined>;
  startDeletion(
    input: PerceptionScope & {
      readonly id: string;
      readonly trackTypes: readonly string[];
      readonly now: string;
    },
  ): Promise<PerceptionDeletion | "unknown" | "expired">;
  cleanDeletion(
    input: PerceptionScope & {
      readonly id: string;
      readonly now: string;
      readonly chunk: number;
    },
  ): Promise<{
    readonly deletion: PerceptionDeletion;
    readonly paths: readonly string[];
    readonly progressed: boolean;
  }>;
  openDeletions(input: PerceptionScope): Promise<readonly string[]>;
  readDeletionScopes(
    input: PerceptionScope & { readonly after: number; readonly limit: number },
  ): Promise<{ readonly scopes: readonly PerceptionDeletionScope[]; readonly revision: number }>;
}
