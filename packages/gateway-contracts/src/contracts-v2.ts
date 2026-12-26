import { DATA_CLASSIFICATIONS } from "./contracts.js";
import {
  developerScreenQueryPayloadSchema,
  developerScreenSnapshotPayloadSchema,
} from "./developer-screens.js";
import {
  array,
  booleanValue,
  boundedString,
  ContractValidationError,
  codePointString,
  describeSchema,
  enumeration,
  gmailMessageId,
  type InferSchema,
  integer,
  literal,
  machineString,
  modelRefString,
  nullable,
  object,
  optional,
  parseJson,
  proactiveSourceName,
  type Schema,
  timestamp,
} from "./validation.js";

export const MEMORY_SOURCE_REF_MAX_LENGTH = 512;
export const GATEWAY_V2_SCHEMA_VERSION = "gateway.v2" as const;
export const GATEWAY_V2_MESSAGE_TYPES = [
  "thread.message.submit",
  "approval.respond",
  "approval.allowance.set",
  "approval.allowance.days.set",
  "approval.allowance.revoke",
  "search.authorization.set",
  "search.authorization.read",
  "search.authorization.snapshot",
  "push.kind.set",
  "push.status.read",
  "push.status.snapshot",
  "proactive.overview.read",
  "proactive.overview.snapshot",
  "proactive.settings.set",
  "proactive.pause",
  "proactive.insight.respond",
  "proactive.decision.rate",
  "proactive.audit.respond",
  "proactive.review.read",
  "proactive.review.snapshot",
  "proactive.review.rate",
  "proactive.review.checkup",
  "proactive.source.manage",
  "proactive.account.disconnect",
  "proactive.account.set_default",
  "proactive.sources.read",
  "proactive.sources.snapshot",
  "proactive.source.settings.set",
  "proactive.source.switch_off",
  "owner.preferences.read",
  "owner.preferences.snapshot",
  "owner.preferences.set",
  "quiet_hours.read",
  "quiet_hours.snapshot",
  "quiet_hours.set",
  "sensitive.interceptions.read",
  "sensitive.interceptions.snapshot",
  "sensitive.interceptions.clear",
  "memory.overview.read",
  "memory.overview.snapshot",
  "memory.basis.read",
  "memory.basis.snapshot",
  "memory.classify.read",
  "memory.classify.snapshot",
  "memory.import.duplicates.read",
  "memory.import.duplicates.snapshot",
  "memory.import.preview.read",
  "memory.import.preview.snapshot",
  "decision.chain.read",
  "decision.chain.snapshot",
  "decision.email.read",
  "decision.email.snapshot",
  "decision.spoken.read",
  "decision.spoken.snapshot",
  "decision.spoken.rate",
  "decision.stats.read",
  "decision.stats.snapshot",
  "memory.batch.undo",
  "memory.reminder.respond",
  "memory.reminder.create",
  "memory.rules.read",
  "memory.rules.snapshot",
  "memory.search.read",
  "memory.search.snapshot",
  "memory.rule.respond",
  "memory.review.read",
  "memory.review.snapshot",
  "memory.review.respond",
  "memory.review.reportMissed",
  "memory.create",
  "memory.category.set",
  "memory.settings.set",
  "memory.page.viewed",
  "memory.person.respond",
  "memory.import.commit",
  "memory.import.paste",
  "memory.import.undo",
  "memory.external.respond",
  "memory.external.undo",
  "memory.mcpSync.projectDecide",
  "memory.mcpSync.attentionResolve",
  "memory.mutate",
  "grant.revoke",
  "capability.review",
  "capability.install.approve",
  "capability.update.respond",
  "capability.disable",
  "capability.rollback",
  "thread.list",
  "approval.list",
  "approval.detail",
  "capability.list",
  "capability.detail",
  "grant.list",
  "grant.detail",
  "collection.snapshot",
  "approval.snapshot",
  "capability.snapshot",
  "grant.snapshot",
  "device.list.read",
  "device.list.snapshot",
  "device.rename",
  "device.revoke",
  "device.abilities.read",
  "device.abilities.snapshot",
  "device.ability.set",
  "perception.status.read",
  "perception.status.snapshot",
  "perception.day.read",
  "perception.day.snapshot",
  "perception.episode.read",
  "perception.episode.snapshot",
  "perception.usage.read",
  "perception.usage.snapshot",
  "perception.health.read",
  "perception.health.snapshot",
  "perception.places.read",
  "perception.places.snapshot",
  "perception.place_days.read",
  "perception.place_days.snapshot",
  "perception.place.name",
  "perception.settings.change",
  "perception.deletion.plan",
  "perception.deletion.read",
  "perception.deletion.snapshot",
  "perception.records.delete",
  "timers.read",
  "timers.snapshot",
  "timers.change",
  "mailbox.read",
  "mailbox.snapshot",
  "mailbox.mails.read",
  "mailbox.mails.snapshot",
  "mailbox.mail.read",
  "mailbox.mail.snapshot",
  "mailbox.change",
  "mailbox.signature.change",
  "mailbox.address.change",
  "actions.read",
  "actions.snapshot",
  "actions.change",
  "actions.hold.set",
  "skills.read",
  "skills.snapshot",
  "skills.detail.read",
  "skills.detail.snapshot",
  "skills.diff.read",
  "skills.diff.snapshot",
  "skills.export.read",
  "skills.export.snapshot",
  "skills.trial.read",
  "skills.trial.snapshot",
  "skills.change",
  "skills.import.read",
  "skills.import.snapshot",
  "skills.import",
  "skills.package.change",
  "server.status.read",
  "server.status.snapshot",
  "developer.screen.read",
  "developer.screen.snapshot",
  "app.report.submit",
  "app.diagnostic.submit",
  "app.scroll.submit",
  "home.read",
  "home.snapshot",
  "search.ask.read",
  "search.ask.snapshot",
  "data.export.start",
  "data.export.cancel",
  "data.export.status.read",
  "data.export.status.snapshot",
  "chat.deletion.days.read",
  "chat.deletion.days.snapshot",
  "chat.deletion.preview.read",
  "chat.deletion.preview.snapshot",
  "chat.deletion.mentions.read",
  "chat.deletion.mentions.snapshot",
  "chat.deletion.trash.read",
  "chat.deletion.trash.snapshot",
  "chat.deletion.delete",
  "chat.deletion.restore",
  "chat.deletion.purge",
  "files.list.read",
  "files.section.read",
  "files.list.snapshot",
  "files.section.snapshot",
  "files.versions.read",
  "files.versions.snapshot",
  "files.diff.read",
  "files.diff.snapshot",
  "files.held.read",
  "files.held.snapshot",
  "projects.list.read",
  "projects.list.snapshot",
  "projects.page.read",
  "projects.page.snapshot",
  "projects.check.read",
  "projects.check.snapshot",
  "projects.changes.read",
  "projects.changes.snapshot",
  "projects.files.read",
  "projects.files.snapshot",
  "projects.output.read",
  "projects.output.snapshot",
  "projects.line.read",
  "projects.line.snapshot",
  "projects.line.changes.read",
  "projects.line.changes.snapshot",
  "projects.line.output.read",
  "projects.line.output.snapshot",
  "projects.github.read",
  "projects.github.snapshot",
  "projects.merge",
  "projects.auto_merge.set",
  "login.devices.read",
  "login.devices.snapshot",
  "login.device.revoke",
  "mcp.connections.read",
  "mcp.connections.snapshot",
  "mcp.connection.change",
  "mcp.connection.memories.read",
  "mcp.connection.memories.snapshot",
  "waiting.read",
  "waiting.snapshot",
  "waiting.agent.read",
  "waiting.agent.snapshot",
  "waiting.handled.read",
  "waiting.handled.snapshot",
  "waiting.batch.read",
  "waiting.batch.snapshot",
  "mcp.grants.read",
  "mcp.grants.snapshot",
  "mcp.grant.approve",
  "mcp.grant.deny",
  "login.devices.revoke_others",
  "stream.event",
] as const;

export type GatewayV2MessageType = (typeof GATEWAY_V2_MESSAGE_TYPES)[number];

const classificationSchema = enumeration(DATA_CLASSIFICATIONS);
const riskSchema = enumeration(["low", "medium", "high", "critical"]);
const actorSchema = object({
  actorType: enumeration(["owner", "client", "scheduler", "external_adapter", "system"]),
  actorId: machineString,
});
const scopeSchema = object({ ownerId: machineString, agentId: machineString });
const authoritySchema = object({
  deploymentId: machineString,
  authorityEpoch: integer(1),
  fencingToken: integer(1),
});

function envelope<const TKind extends string, const TType extends string>(
  kind: TKind,
  type: TType,
) {
  return {
    schemaVersion: literal(GATEWAY_V2_SCHEMA_VERSION),
    kind: literal(kind),
    type: literal(type),
    messageId: machineString,
    correlationId: machineString,
    causationId: nullable(machineString),
    dataClassification: classificationSchema,
    risk: riskSchema,
    authorizationRef: nullable(machineString),
    scope: scopeSchema,
    authority: authoritySchema,
    actor: actorSchema,
  } as const;
}

function commandEnvelope<const TType extends string>(type: TType) {
  return { ...envelope("command", type), idempotencyKey: machineString } as const;
}

export const submitThreadMessageCommandSchema = object({
  ...commandEnvelope("thread.message.submit"),
  payload: object({
    threadId: machineString,
    messageId: machineString,
    contentRef: machineString,
    clientCreatedAt: timestamp,
  }),
});

export const APPROVAL_PURCHASE_SITE_MAX_CHARACTERS = 253;
export const APPROVAL_PURCHASE_PAGE_MAX_CHARACTERS = 2_048;
export const APPROVAL_PURCHASE_TEXT_MAX_CHARACTERS = 500;

const approvalPurchaseSchema = object({
  site: boundedString(APPROVAL_PURCHASE_SITE_MAX_CHARACTERS),
  page: boundedString(APPROVAL_PURCHASE_PAGE_MAX_CHARACTERS),
  shop: boundedString(APPROVAL_PURCHASE_TEXT_MAX_CHARACTERS),
  items: array(
    object({
      what: boundedString(APPROVAL_PURCHASE_TEXT_MAX_CHARACTERS),
      quote: boundedString(APPROVAL_PURCHASE_TEXT_MAX_CHARACTERS),
    }),
  ),
  total: boundedString(APPROVAL_PURCHASE_TEXT_MAX_CHARACTERS),
  paidWith: boundedString(APPROVAL_PURCHASE_TEXT_MAX_CHARACTERS),
});

export const respondApprovalV2CommandSchema = object({
  ...commandEnvelope("approval.respond"),
  payload: object({
    approvalRequestId: machineString,
    expectedRevision: integer(1),
    decision: enumeration(["approved", "denied", "owner_opens"]),
    semanticSnapshotHash: machineString,
    editedPayloadRef: nullable(machineString),
    recentAuthenticationRef: nullable(machineString),
    purchase: optional(nullable(approvalPurchaseSchema)),
  }),
});

export const APPROVAL_ALLOWANCE_SCOPES = ["this_task", "days", "always"] as const;

export const APPROVAL_ALLOWANCE_INTENT_PREFIX = "owner-scope:";
export const APPROVAL_ALLOWANCE_DAYS_MINIMUM = 1;
export const APPROVAL_ALLOWANCE_DAYS_MAXIMUM = 90;
export const APPROVAL_ALLOWANCE_DAYS_DEFAULT = 7;

export const approvalAllowanceSetCommandSchema = object({
  ...commandEnvelope("approval.allowance.set"),
  payload: object({
    approvalRequestId: machineString,
    allowFor: enumeration(APPROVAL_ALLOWANCE_SCOPES),
    days: nullable(integer(APPROVAL_ALLOWANCE_DAYS_MINIMUM, APPROVAL_ALLOWANCE_DAYS_MAXIMUM)),
  }),
});

export const approvalAllowanceDaysSetCommandSchema = object({
  ...commandEnvelope("approval.allowance.days.set"),
  payload: object({
    days: integer(APPROVAL_ALLOWANCE_DAYS_MINIMUM, APPROVAL_ALLOWANCE_DAYS_MAXIMUM),
  }),
});

export const approvalAllowanceRevokeCommandSchema = object({
  ...commandEnvelope("approval.allowance.revoke"),
  payload: object({
    allowanceId: machineString,
  }),
});

const searchRecipientsSchema: Schema<readonly string[]> = {
  parse(input, path = "$") {
    const recipients = array(boundedString(512)).parse(input, path);
    if (
      recipients.length > 8 ||
      new Set(recipients).size !== recipients.length ||
      recipients.some((value) => !/^https:\/\/[a-z0-9.-]+$/.test(value))
    )
      throw new ContractValidationError(path, "expected distinct https origins");
    return recipients;
  },
};
const searchAuthorizationCommandSchema = object({
  ...commandEnvelope("search.authorization.set"),
  payload: object({
    expectedRevision: integer(0),
    enabled: booleanValue,
    recipients: searchRecipientsSchema,
  }),
});
const searchAuthorizationQuerySchema = object({
  ...envelope("query", "search.authorization.read"),
  payload: object({}),
});
const searchAuthorizationSnapshotSchema = object({
  ...envelope("snapshot", "search.authorization.snapshot"),
  payload: object({
    revision: integer(0),
    enabled: booleanValue,
    providersChanged: booleanValue,
    available: booleanValue,
    recipients: searchRecipientsSchema,
    generatedAt: timestamp,
  }),
});

const pushKindSchema = enumeration(["reminder", "approval", "run"]);
const pushKindCommandSchema = object({
  ...commandEnvelope("push.kind.set"),
  payload: object({ kind: pushKindSchema, enabled: booleanValue }),
});
const pushStatusQuerySchema = object({
  ...envelope("query", "push.status.read"),
  payload: object({}),
});
const pushStatusSnapshotSchema = object({
  ...envelope("snapshot", "push.status.snapshot"),
  payload: object({
    kinds: array(pushKindSchema),
    generatedAt: timestamp,
  }),
});

const proactiveTextSchema = (maximum: number): Schema<string> => ({
  parse(input, path = "$") {
    if (input === "") return "";
    return boundedString(maximum).parse(input, path);
  },
});
const proactiveClockSchema: Schema<string> = {
  describe: () => ({ type: "string", pattern: "^(?:[01]\\d|2[0-3]):[0-5]\\d$" }),
  parse(input, path = "$") {
    if (typeof input !== "string" || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(input))
      throw new ContractValidationError(path, "expected an HH:MM clock time");
    return input;
  },
};
const proactiveDaysSchema: Schema<readonly number[]> = {
  describe: () => ({
    type: "array",
    items: { type: "integer", minimum: 0, maximum: 6 },
    minItems: 1,
    uniqueItems: true,
    description:
      "0=Sunday … 6=Saturday, the day a period starts on: the night from Friday 23:00 to Saturday 09:00 is 5",
  }),
  parse(input, path = "$") {
    const days = array(integer(0, 6)).parse(input, path);
    if (days.length < 1 || new Set(days).size !== days.length)
      throw new ContractValidationError(path, "expected distinct weekdays");
    return days;
  },
};
const quietPeriodSchema = object({
  days: proactiveDaysSchema,
  start: proactiveClockSchema,
  end: proactiveClockSchema,
});
const QUIET_PERIOD_LIMIT = 8;
const quietPeriodsSchema: Schema<readonly InferSchema<typeof quietPeriodSchema>[]> = {
  describe: () => ({
    type: "array",
    items: describeSchema(quietPeriodSchema),
    maxItems: QUIET_PERIOD_LIMIT,
  }),
  parse(input, path = "$") {
    const periods = array(quietPeriodSchema).parse(input, path);
    if (periods.length > QUIET_PERIOD_LIMIT)
      throw new ContractValidationError(path, `expected at most ${QUIET_PERIOD_LIMIT} periods`);
    if (periods.some(({ start, end }) => start === end))
      throw new ContractValidationError(path, "expected a period with different start and end");
    return periods;
  },
};
const proactiveRatingSchema = enumeration(["useful", "unneeded", "missed"]);
const proactiveCountsSchema = object({
  fetched: integer(0),
  skipped: integer(0),
  judged: integer(0),
  act: integer(0),
  know: integer(0),
  check: integer(0),
  ignore: integer(0),
  floorRaised: integer(0),
  pushed: integer(0),
});
const proactiveOverviewQuerySchema = object({
  ...envelope("query", "proactive.overview.read"),
  payload: object({}),
});
const proactiveOverviewSnapshotSchema = object({
  ...envelope("snapshot", "proactive.overview.snapshot"),
  payload: object({
    source: proactiveSourceName,
    connection: object({
      status: enumeration(["disconnected", "connected", "needs_reconnect"]),
      account: nullable(boundedString(320)),
      connectedAt: nullable(timestamp),
    }),
    accounts: array(
      object({
        key: machineString,
        account: nullable(boundedString(320)),
        status: enumeration(["connected", "needs_reconnect"]),
        isDefault: booleanValue,
        connectedAt: timestamp,
      }),
    ),
    enabled: booleanValue,
    quietHours: quietPeriodsSchema,
    dailyLimitReached: booleanValue,
    insights: array(
      object({
        id: machineString,
        result: enumeration(["act", "know", "check"]),
        floorRaised: booleanValue,
        summary: proactiveTextSchema(500),
        reason: proactiveTextSchema(500),
        basis: enumeration(["model", "daily_limit"]),
        from: proactiveTextSchema(320),
        subject: proactiveTextSchema(500),
        link: proactiveTextSchema(512),
        dueAt: nullable(timestamp),
        priority: nullable(enumeration(["high", "medium", "low"])),
        status: enumeration(["open", "replied", "done", "muted"]),
        pushed: booleanValue,
        rating: nullable(proactiveRatingSchema),
        updatedAt: timestamp,
      }),
    ),
    audit: object({
      active: booleanValue,
      since: timestamp,
      items: array(
        object({
          messageId: machineString,
          from: proactiveTextSchema(320),
          subject: proactiveTextSchema(500),
          link: proactiveTextSchema(512),
          rating: nullable(proactiveRatingSchema),
        }),
      ),
      pending: integer(0),
    }),
    decisions: array(
      object({
        id: machineString,
        checkedAt: timestamp,
        verdict: enumeration([
          "pushed",
          "silent",
          "deferred",
          "failed",
          "capped",
          "capped_daily",
          "needs_owner",
        ]),
        reasonCode: machineString,
        counts: proactiveCountsSchema,
        rating: nullable(proactiveRatingSchema),
      }),
    ),
    metrics: object({
      spoke: integer(0),
      hits: integer(0),
      misfires: integer(0),
      missed: integer(0),
      reviewed: integer(0),
    }),
    generatedAt: timestamp,
  }),
});
const ownerPreferencesSchema = {
  name: nullable(boundedString(40)),
  locale: nullable(enumeration(["zh-CN", "en", "ja"])),
  accent: nullable(enumeration(["violet", "blue", "teal", "amber", "rose", "graphite"])),
  theme: nullable(enumeration(["light", "dark", "system"])),
  modelRef: nullable(modelRefString),
  thinkingLevel: nullable(enumeration(["off", "minimal", "low", "medium", "high", "xhigh", "max"])),
};
const ownerPreferencesQuerySchema = object({
  ...envelope("query", "owner.preferences.read"),
  payload: object({}),
});
const ownerPreferencesSnapshotSchema = object({
  ...envelope("snapshot", "owner.preferences.snapshot"),
  payload: object({
    ...ownerPreferencesSchema,
    revision: integer(0),
    updatedAt: nullable(timestamp),
  }),
});
const ownerPreferencesSetCommandSchema = object({
  ...commandEnvelope("owner.preferences.set"),
  payload: object({ ...ownerPreferencesSchema, expectedRevision: integer(0) }),
});
const quietClock = proactiveClockSchema;
const quietHoursQuerySchema = object({
  ...envelope("query", "quiet_hours.read"),
  payload: object({}),
});
const quietHoursSnapshotSchema = object({
  ...envelope("snapshot", "quiet_hours.snapshot"),
  payload: object({
    version: boundedString(64),
    editable: booleanValue,
    enabled: booleanValue,
    start: nullable(quietClock),
    end: nullable(quietClock),
    periods: quietPeriodsSchema,
    classes: array(machineString),
    rules: array(object({ ruleId: boundedString(64), summary: boundedString(2000) })),
  }),
});
const quietHoursSetPayloadSchema = object({
  expectedVersion: boundedString(64),
  enabled: booleanValue,
  periods: quietPeriodsSchema,
});
const sameHoursEveryDayPayloadSchema = object({
  expectedVersion: boundedString(64),
  enabled: booleanValue,
  start: quietClock,
  end: quietClock,
});
const EVERY_WEEKDAY = Object.freeze([0, 1, 2, 3, 4, 5, 6]);
const quietHoursChangeSchema: Schema<InferSchema<typeof quietHoursSetPayloadSchema>> = {
  describe: () => ({
    anyOf: [
      describeSchema(quietHoursSetPayloadSchema),
      describeSchema(sameHoursEveryDayPayloadSchema),
    ],
  }),
  parse(input, path = "$") {
    const sameEveryDay =
      typeof input === "object" && input !== null && Object.hasOwn(input, "start");
    if (!sameEveryDay) return quietHoursSetPayloadSchema.parse(input, path);
    const { expectedVersion, enabled, start, end } = sameHoursEveryDayPayloadSchema.parse(
      input,
      path,
    );
    return quietHoursSetPayloadSchema.parse(
      { expectedVersion, enabled, periods: [{ days: EVERY_WEEKDAY, start, end }] },
      path,
    );
  },
};
const quietHoursSetCommandSchema = object({
  ...commandEnvelope("quiet_hours.set"),
  payload: quietHoursChangeSchema,
});
export const DEVICE_KINDS = ["iphone", "watch", "mac"] as const;
export const DEVICE_STATUSES = ["pending", "active", "revoked"] as const;
export const DEVICE_LIMIT_KEYS = [
  "device.request.body_bytes",
  "device.upload.file_bytes",
  "device.upload.expanded_bytes",
  "device.perception.batch_records",
  "device.mirror.batch_items",
  "device.track.batch_points",
  "device.prefetch.cache.entries",
  "device.prefetch.cache.bytes",
  "perception.extract.max_chars",
  "device.nonce.retained",
] as const;
export const DEVICE_RELEASE_CHANNELS = ["direct", "testflight", "app_store", "mac_direct"] as const;
export const DEVICE_NAME_MAX_LENGTH = 64;
const deviceIdSchema: Schema<string> = {
  parse(input, path = "$") {
    if (typeof input !== "string" || !/^dev_[A-Za-z0-9_-]{22}$/u.test(input))
      throw new ContractValidationError(path, "expected a device id");
    return input;
  },
};
function isHiddenNameCharacter(code: number): boolean {
  return (
    code < 0x20 ||
    (code >= 0x7f && code <= 0x9f) ||
    (code >= 0x200b && code <= 0x200f) ||
    (code >= 0x202a && code <= 0x202e) ||
    (code >= 0x2060 && code <= 0x2064) ||
    (code >= 0x2066 && code <= 0x2069) ||
    code === 0xfeff ||
    (code >= 0xe0000 && code <= 0xe007f)
  );
}
const HIDDEN_NAME_CHARACTER = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;
const deviceNameSchema: Schema<string> = {
  parse(input, path = "$") {
    if (typeof input !== "string")
      throw new ContractValidationError(path, "expected a device name");
    const trimmed = input.trim();
    const characters = [...trimmed];
    if (
      characters.length < 1 ||
      characters.length > DEVICE_NAME_MAX_LENGTH ||
      HIDDEN_NAME_CHARACTER.test(trimmed)
    )
      throw new ContractValidationError(
        path,
        `expected a 1-${DEVICE_NAME_MAX_LENGTH} character device name`,
      );
    return trimmed;
  },
};
export function normalizeDeviceName(input: unknown): string | null {
  try {
    return deviceNameSchema.parse(input);
  } catch {
    return null;
  }
}
export const DEVICE_ABILITY_CHOICES = ["do", "ask", "never"] as const;
const deviceAbilitiesQuerySchema = object({
  ...envelope("query", "device.abilities.read"),
  payload: object({}),
});
const deviceAbilitiesSnapshotSchema = object({
  ...envelope("snapshot", "device.abilities.snapshot"),
  payload: object({
    abilities: array(
      object({
        abilityId: machineString,
        deviceId: deviceIdSchema,
        deviceName: deviceNameSchema,
        action: machineString,
        title: object({
          "zh-CN": boundedString(120),
          en: boundedString(120),
          ja: boundedString(120),
        }),
        choice: enumeration(DEVICE_ABILITY_CHOICES),
        choices: array(enumeration(DEVICE_ABILITY_CHOICES)),
        until: nullable(timestamp),
      }),
    ),
    generatedAt: timestamp,
  }),
});
const deviceAbilitySetCommandSchema = object({
  ...commandEnvelope("device.ability.set"),
  payload: object({
    abilityId: machineString,
    choice: enumeration(DEVICE_ABILITY_CHOICES),
  }),
});
const deviceListQuerySchema = object({
  ...envelope("query", "device.list.read"),
  payload: object({}),
});
const deviceListSnapshotSchema = object({
  ...envelope("snapshot", "device.list.snapshot"),
  payload: object({
    devices: array(
      object({
        id: deviceIdSchema,
        revision: integer(0),
        kind: enumeration(DEVICE_KINDS),
        name: deviceNameSchema,
        releaseChannel: enumeration(DEVICE_RELEASE_CHANNELS),
        status: enumeration(DEVICE_STATUSES),
        pairedAt: timestamp,
        lastSeenAt: nullable(timestamp),
      }),
    ),
    limits: array(
      object({
        key: enumeration(DEVICE_LIMIT_KEYS),
        unit: boundedString(32),
        value: integer(0),
      }),
    ),
    generatedAt: timestamp,
  }),
});
const deviceRevisionTargetShape = {
  deviceId: deviceIdSchema,
  expectedRevision: integer(0),
};
const deviceRevokeCommandSchema = object({
  ...commandEnvelope("device.revoke"),
  payload: object(deviceRevisionTargetShape),
});
const deviceRenameCommandSchema = object({
  ...commandEnvelope("device.rename"),
  payload: object({ ...deviceRevisionTargetShape, name: deviceNameSchema }),
});
export const PERCEPTION_STATES = ["sensing", "paused", "off"] as const;
export const PERCEPTION_SETTINGS_CHANGE_KINDS = [
  "sense",
  "pause",
  "resume",
  "retention",
  "limit",
] as const;
export const PERCEPTION_ROW_KINDS = ["episode", "record"] as const;
export const PERCEPTION_SUMMARY_SOURCES = ["recorded", "model", "none"] as const;
export const USAGE_LIMIT_STATES = ["ok", "near", "stopped"] as const;
const perceptionDaySchema: Schema<string> = {
  parse(input, path = "$") {
    if (typeof input !== "string" || !/^\d{4}-\d{2}-\d{2}$/u.test(input))
      throw new ContractValidationError(path, "expected a calendar day");
    return input;
  },
};
const perceptionCursorSchema = boundedString(256);
const perceptionRecordViewSchema = object({
  id: machineString,
  type: machineString,
  sense: machineString,
  origin: machineString,
  captureSource: machineString,
  occurredAt: timestamp,
  deviceId: machineString,
  speakerKind: nullable(machineString),
  text: nullable(boundedString(32 * 1024)),
  textTruncated: booleanValue,
  evidence: array(object({ name: machineString, value: boundedString(512) })),
});
const perceptionEpisodeViewSchema = object({
  id: machineString,
  startedAt: timestamp,
  endedAt: timestamp,
  recordCount: integer(0),
  senses: array(machineString),
  types: array(machineString),
  deviceIds: array(machineString),
  preview: nullable(boundedString(32 * 1024)),
  previewTruncated: booleanValue,
  summary: nullable(boundedString(2048)),
  summarySource: enumeration(PERCEPTION_SUMMARY_SOURCES),
});
const perceptionStatusQuerySchema = object({
  ...envelope("query", "perception.status.read"),
  payload: object({}),
});
const perceptionStatusSnapshotSchema = object({
  ...envelope("snapshot", "perception.status.snapshot"),
  payload: object({
    state: enumeration(PERCEPTION_STATES),
    pausedUntil: nullable(timestamp),
    senses: array(machineString),
    day: perceptionDaySchema,
    todayCount: integer(0),
    availableSenses: array(machineString),
    retention: array(
      object({
        key: machineString,
        days: integer(1),
        defaultDays: integer(1),
        minDays: integer(1),
        maxDays: integer(1),
      }),
    ),
    pauseMaximumSeconds: integer(1),
    revision: integer(0),
    generatedAt: timestamp,
  }),
});
const perceptionDayQuerySchema = object({
  ...envelope("query", "perception.day.read"),
  payload: object({
    day: nullable(perceptionDaySchema),
    sense: nullable(machineString),
    types: nullable(array(machineString)),
    cursor: nullable(perceptionCursorSchema),
  }),
});
const perceptionDaySnapshotSchema = object({
  ...envelope("snapshot", "perception.day.snapshot"),
  payload: object({
    day: perceptionDaySchema,
    total: integer(0),
    senseCounts: array(object({ sense: machineString, count: integer(0) })),
    rows: array(
      object({
        kind: enumeration(PERCEPTION_ROW_KINDS),
        at: timestamp,
        episode: nullable(perceptionEpisodeViewSchema),
        record: nullable(perceptionRecordViewSchema),
      }),
    ),
    nextCursor: nullable(perceptionCursorSchema),
    generatedAt: timestamp,
  }),
});
const perceptionEpisodeQuerySchema = object({
  ...envelope("query", "perception.episode.read"),
  payload: object({ episodeId: machineString, cursor: nullable(perceptionCursorSchema) }),
});
const perceptionEpisodeSnapshotSchema = object({
  ...envelope("snapshot", "perception.episode.snapshot"),
  payload: object({
    episode: nullable(perceptionEpisodeViewSchema),
    records: array(perceptionRecordViewSchema),
    nextCursor: nullable(perceptionCursorSchema),
    generatedAt: timestamp,
  }),
});
const perceptionHealthQuerySchema = object({
  ...envelope("query", "perception.health.read"),
  payload: object({}),
});
const perceptionHealthForInstalledAppsShape = {
  days: array(
    object({
      day: perceptionDaySchema,
      recordIds: array(machineString),
      asleepMinutes: nullable(integer(0, 1440)),
      bedAt: nullable(timestamp),
      wakeAt: nullable(timestamp),
      steps: nullable(integer(0)),
      restingHeartRate: nullable(integer(1, 300)),
      workouts: array(
        object({
          recordId: machineString,
          startAt: nullable(timestamp),
          endAt: nullable(timestamp),
          minutes: numberInRange(0, 1_000_000_000),
          workoutType: nullable(boundedString(64)),
        }),
      ),
    }),
  ),
  shownDays: integer(1),
  latestDay: nullable(perceptionDaySchema),
  sleepMissingDays: nullable(integer(1)),
};
const perceptionHealthSnapshotSchema = object({
  ...envelope("snapshot", "perception.health.snapshot"),
  payload: object({
    fallback: object({
      switchedOn: booleanValue,
      asOf: nullable(timestamp),
      keptDays: integer(1),
    }),
    ...perceptionHealthForInstalledAppsShape,
    uses: array(
      object({
        runId: machineString,
        threadId: machineString,
        messageId: nullable(machineString),
        words: nullable(boundedString(32 * 1024)),
        usedAt: timestamp,
      }),
    ),
    generatedAt: timestamp,
  }),
});
export const PERCEPTION_PLACE_NAME_MAXIMUM = 64;
const coordinateSchema = object({
  latitude: numberInRange(-90, 90),
  longitude: numberInRange(-180, 180),
});
const perceptionPlacesQuerySchema = object({
  ...envelope("query", "perception.places.read"),
  payload: object({ day: nullable(perceptionDaySchema) }),
});
const perceptionPlacesSnapshotSchema = object({
  ...envelope("snapshot", "perception.places.snapshot"),
  payload: object({
    day: perceptionDaySchema,
    places: array(
      object({
        recordIds: array(machineString),
        name: nullable(boundedString(512)),
        renamed: booleanValue,
        latitude: numberInRange(-90, 90),
        longitude: numberInRange(-180, 180),
        accuracyMeters: nullable(numberInRange(0, 100_000)),
        arrivedAt: nullable(timestamp),
        departedAt: nullable(timestamp),
        timeZone: nullable(boundedString(64)),
      }),
    ),
    route: array(coordinateSchema),
    generatedAt: timestamp,
  }),
});
const perceptionPlaceDaysQuerySchema = object({
  ...envelope("query", "perception.place_days.read"),
  payload: object({ before: nullable(perceptionDaySchema) }),
});
const perceptionPlaceDaysSnapshotSchema = object({
  ...envelope("snapshot", "perception.place_days.snapshot"),
  payload: object({
    days: array(object({ day: perceptionDaySchema, places: integer(1) })),
    nextBefore: nullable(perceptionDaySchema),
    generatedAt: timestamp,
  }),
});
const perceptionPlaceNameCommandSchema = object({
  ...commandEnvelope("perception.place.name"),
  payload: object({
    recordIds: array(machineString),
    name: nullable(boundedString(PERCEPTION_PLACE_NAME_MAXIMUM)),
  }),
});
const perceptionUsageQuerySchema = object({
  ...envelope("query", "perception.usage.read"),
  payload: object({}),
});
const perceptionUsageSnapshotSchema = object({
  ...envelope("snapshot", "perception.usage.snapshot"),
  payload: object({
    day: perceptionDaySchema,
    resetsAt: timestamp,
    warnPermille: integer(1, 999),
    limits: array(
      object({
        key: machineString,
        unit: machineString,
        limit: nullable(integer(0)),
        defaultLimit: nullable(integer(0)),
        minimum: integer(0),
        maximum: integer(0),
        adjustable: booleanValue,
        used: integer(0),
        devices: array(object({ deviceId: machineString, used: integer(0) })),
        resetsAt: timestamp,
        onReach: machineString,
        state: enumeration(USAGE_LIMIT_STATES),
      }),
    ),
    revision: integer(0),
    generatedAt: timestamp,
  }),
});
const perceptionSettingsChangeCommandSchema = object({
  ...commandEnvelope("perception.settings.change"),
  payload: object({
    expectedRevision: integer(0),
    kind: enumeration(PERCEPTION_SETTINGS_CHANGE_KINDS),
    sense: nullable(machineString),
    enabled: nullable(booleanValue),
    until: nullable(timestamp),
    key: nullable(machineString),
    value: nullable(integer(0)),
  }),
});
export const PERCEPTION_DELETION_STATUSES = ["planned", "running", "verified"] as const;
export const PERCEPTION_DELETION_TARGET_KINDS = ["records", "episode", "day", "types"] as const;
const perceptionDeletionCountsSchema = object({
  records: integer(0),
  trackPoints: integer(0),
  media: integer(0),
});
const perceptionDeletionPlanQuerySchema = object({
  ...envelope("query", "perception.deletion.plan"),
  payload: object({
    kind: enumeration(PERCEPTION_DELETION_TARGET_KINDS),
    ids: array(machineString),
    episodeId: nullable(machineString),
    day: nullable(perceptionDaySchema),
    deviceId: nullable(machineString),
    types: array(machineString),
  }),
});
const perceptionDeletionReadQuerySchema = object({
  ...envelope("query", "perception.deletion.read"),
  payload: object({ planId: machineString }),
});
const perceptionDeletionSnapshotSchema = object({
  ...envelope("snapshot", "perception.deletion.snapshot"),
  payload: object({
    planId: nullable(machineString),
    status: nullable(enumeration(PERCEPTION_DELETION_STATUSES)),
    plan: nullable(perceptionDeletionCountsSchema),
    deleted: nullable(perceptionDeletionCountsSchema),
    expiresAt: nullable(timestamp),
    pendingPayloads: integer(0),
    deletionRevision: integer(0),
    keptElsewhere: array(machineString),
    generatedAt: timestamp,
  }),
});
const perceptionRecordsDeleteCommandSchema = object({
  ...commandEnvelope("perception.records.delete"),
  payload: object({ planId: machineString }),
});
const timersQuerySchema = object({
  ...envelope("query", "timers.read"),
  payload: object({}),
});
const timersSnapshotSchema = object({
  ...envelope("snapshot", "timers.snapshot"),
  payload: object({
    timers: array(
      object({
        timerId: machineString,
        kind: enumeration(["reminder", "follow_up", "recurring", "condition"]),
        title: nullable(codePointString(20)),
        task: codePointString(4000, { allowLineBreaks: true }),
        ownerWords: nullable(codePointString(4000, { allowLineBreaks: true })),
        schedule: codePointString(200),
        createdBy: enumeration(["owner", "agreed", "self"]),
        status: enumeration(["active", "paused", "cancelled", "finished"]),
        nextAt: nullable(timestamp),
        lastAt: nullable(timestamp),
        runCount: integer(0),
        spentMicros: integer(0),
        runBudgetMicros: nullable(integer(1)),
        lastResult: nullable(
          object({ text: codePointString(2000, { allowLineBreaks: true }), at: timestamp }),
        ),
        createdAt: timestamp,
        condition: nullable(codePointString(2000, { allowLineBreaks: true })),
        checkEveryMinutes: nullable(integer(1)),
      }),
    ),
    generatedAt: timestamp,
  }),
});
const timersChangeCommandSchema = object({
  ...commandEnvelope("timers.change"),
  payload: object({
    timerId: machineString,
    action: enumeration(["pause", "resume", "cancel"]),
  }),
});
export const MAILBOX_LIST_LIMIT = 50;
export const MAILBOX_TEXT_LIMIT = 200_000;
export const MAILBOX_NAME_LIMIT = 60;
const mailboxQuerySchema = object({
  ...envelope("query", "mailbox.read"),
  payload: object({}),
});
const mailboxSnapshotSchema = object({
  ...envelope("snapshot", "mailbox.snapshot"),
  payload: object({
    address: codePointString(320),
    paused: booleanValue,
    domain: codePointString(253),
    domainExpiresAt: nullable(timestamp),
    ownerMailboxes: array(object({ address: codePointString(320) })),
    signature: nullable(
      object({
        onBehalfOf: nullable(codePointString(MAILBOX_NAME_LIMIT)),
        line: codePointString(300),
      }),
    ),
    accounts: array(
      object({
        site: codePointString(253),
        address: codePointString(320),
        closed: booleanValue,
        passwordKept: booleanValue,
      }),
    ),
    generatedAt: timestamp,
  }),
});
const mailboxMailSummary = {
  mailId: machineString,
  sender: enumeration(["owner", "site", "other", "himawari", "delivery"]),
  from: nullable(codePointString(1000)),
  to: codePointString(4000),
  subject: nullable(codePointString(2000)),
  receivedAt: timestamp,
};
const mailboxMailsQuerySchema = object({
  ...envelope("query", "mailbox.mails.read"),
  payload: object({
    direction: enumeration(["received", "sent"]),
    before: nullable(machineString),
  }),
});
const mailboxMailsSnapshotSchema = object({
  ...envelope("snapshot", "mailbox.mails.snapshot"),
  payload: object({
    mails: array(object(mailboxMailSummary)),
    more: nullable(machineString),
  }),
});
const mailboxMailQuerySchema = object({
  ...envelope("query", "mailbox.mail.read"),
  payload: object({ mailId: machineString }),
});
const mailboxMailSnapshotSchema = object({
  ...envelope("snapshot", "mailbox.mail.snapshot"),
  payload: object({
    ...mailboxMailSummary,
    text: nullable(codePointString(MAILBOX_TEXT_LIMIT, { allowLineBreaks: true })),
    complete: booleanValue,
    files: array(object({ name: codePointString(1000), bytes: integer(0) })),
  }),
});
const mailboxChangeCommandSchema = object({
  ...commandEnvelope("mailbox.change"),
  payload: object({ action: enumeration(["pause", "resume"]) }),
});
const mailboxSignatureChangeCommandSchema = object({
  ...commandEnvelope("mailbox.signature.change"),
  payload: object({ onBehalfOf: nullable(codePointString(MAILBOX_NAME_LIMIT)) }),
});
const mailboxAddressChangeCommandSchema = object({
  ...commandEnvelope("mailbox.address.change"),
  payload: object({
    address: codePointString(320),
    action: enumeration(["close", "open"]),
  }),
});
export const ACTION_LIST_LIMIT = 50;
export const ACTION_ENTRY_STATES = [
  "waiting",
  "running",
  "done",
  "not_done",
  "unknown",
  "withdrawn",
] as const;
export const ACTION_ENTRY_FILE_CHANGES = ["created", "modified", "deleted"] as const;
export const ACTION_ENTRY_UNDO = [
  "withdrawable",
  "available",
  "try",
  "none",
  "undoing",
  "undone",
  "changed",
  "gone",
  "failed",
] as const;
export const ACTION_ENTRY_BASES = ["approved", "rule", "allowance", "option", "policy"] as const;
export const ACTION_OPEN_SCREENS = ["timer"] as const;
const actionWording = (limit: number, options?: { readonly allowLineBreaks?: boolean }) =>
  object({
    zh: codePointString(limit, options),
    en: codePointString(limit, options),
    ja: codePointString(limit, options),
  });
const actionEntrySchema = object({
  entryId: machineString,
  threadId: machineString,
  threadTitle: nullable(codePointString(200)),
  tool: machineString,
  detail: object({
    zh: codePointString(600),
    en: codePointString(600),
    ja: codePointString(600),
  }),
  title: nullable(codePointString(300)),
  preview: nullable(codePointString(2000, { allowLineBreaks: true })),
  state: enumeration(ACTION_ENTRY_STATES),
  undo: enumeration(ACTION_ENTRY_UNDO),
  basis: nullable(enumeration(ACTION_ENTRY_BASES)),
  errorCode: nullable(machineString),
  createdAt: timestamp,
  settledAt: nullable(timestamp),
  holdUntil: nullable(timestamp),
  undoneAt: nullable(timestamp),
  runId: machineString,
  file: nullable(
    object({
      fileId: machineString,
      change: enumeration(ACTION_ENTRY_FILE_CHANGES),
    }),
  ),
  name: nullable(actionWording(80)),
  thing: nullable(
    object({
      text: actionWording(2001, { allowLineBreaks: true }),
      before: nullable(actionWording(2001, { allowLineBreaks: true })),
      facts: array(
        object({
          label: actionWording(80),
          value: nullable(actionWording(401)),
          at: nullable(timestamp),
        }),
      ),
      live: booleanValue,
      open: nullable(object({ screen: enumeration(ACTION_OPEN_SCREENS), id: machineString })),
    }),
  ),
  source: nullable(object({ label: actionWording(120), at: timestamp })),
  reason: nullable(object({ text: codePointString(201), owner: booleanValue })),
  grant: nullable(actionWording(400)),
  undoAction: nullable(
    object({ label: actionWording(80), destructive: booleanValue, done: actionWording(120) }),
  ),
});
export const ACTION_LIST_KINDS = ["payments"] as const;
const actionsQuerySchema = object({
  ...envelope("query", "actions.read"),
  payload: object({
    threadId: nullable(machineString),
    before: nullable(object({ createdAt: timestamp, entryId: machineString })),
    only: optional(enumeration(ACTION_LIST_KINDS)),
  }),
});
const actionsSnapshotSchema = object({
  ...envelope("snapshot", "actions.snapshot"),
  payload: object({
    entries: array(actionEntrySchema),
    more: booleanValue,
    holdSeconds: integer(0),
    holdChoices: array(integer(0)),
    generatedAt: timestamp,
  }),
});
const actionsChangeCommandSchema = object({
  ...commandEnvelope("actions.change"),
  payload: object({
    entryIds: array(machineString),
    action: enumeration(["undo", "withdraw", "try_undo"]),
  }),
});
const actionsHoldSetCommandSchema = object({
  ...commandEnvelope("actions.hold.set"),
  payload: object({ seconds: integer(0) }),
});
export const SERVER_STATUS_OVERALL = ["healthy", "degraded", "not_ready", "not_live"] as const;
export const SERVER_STATUS_DEPENDENCY = ["healthy", "degraded", "blocked", "unavailable"] as const;
export const MEMORY_BACKGROUND_STATES = [
  "normal",
  "paused",
  "backlog",
  "retrying",
  "gave_up",
  "not_running",
] as const;
export const MEMORY_BACKGROUND_WORK = ["memory-episode", "memory-dream", "memory-cascade"] as const;
export const MEMORY_BACKGROUND_DREAM_STATES = ["off", "waiting", "due"] as const;
export const HOME_KEY_MAXIMUM = 160;
export const HOME_BINDING_MAXIMUM = 2048;
export const HOME_ITEM_KINDS = ["heads_up", "approval", "done", "running", "problem"] as const;
export const HOME_SENTENCE_BASES = ["recorded", "catalog", "none"] as const;
export const HOME_RANKS = ["rule", "deadline", "awaiting", "recency"] as const;
export const HOME_TARGET_TYPES = ["mail", "memory", "thread", "approval", "connection"] as const;
export const HOME_ORIGIN_TYPES = ["mail", "memory", "conversation", "connection"] as const;
export const HOME_SOURCE_NAMES = [
  "mail",
  "reminders",
  "approvals",
  "done",
  "runs",
  "upcoming",
  "waiting",
] as const;
export const HOME_LOCALES = ["zh-CN", "en", "ja"] as const;
export const HOME_ACTIONS = [
  "done",
  "mute",
  "dismiss",
  "snooze",
  "cancel",
  "approved",
  "denied",
  "reconnect",
] as const;
export const HOME_LABEL_BASES = ["catalog"] as const;
export const HOME_POLARITIES = ["positive", "negative", "neutral"] as const;
const homeQuerySchema = object({
  ...envelope("query", "home.read"),
  payload: object({ locale: enumeration(HOME_LOCALES) }),
});
const homeSnapshotSchema = object({
  ...envelope("snapshot", "home.snapshot"),
  payload: object({
    items: array(
      object({
        key: boundedString(HOME_KEY_MAXIMUM),
        kind: enumeration(HOME_ITEM_KINDS),
        awaitsOwner: booleanValue,
        sentence: nullable(boundedString(2000)),
        sentenceBasis: enumeration(HOME_SENTENCE_BASES),
        target: object({
          type: enumeration(HOME_TARGET_TYPES),
          id: nullable(machineString),
          threadId: nullable(machineString),
          link: nullable(boundedString(512)),
        }),
        source: object({
          type: enumeration(HOME_ORIGIN_TYPES),
          from: nullable(boundedString(320)),
          label: nullable(boundedString(500)),
          threadId: nullable(machineString),
          decisionId: nullable(machineString),
          at: timestamp,
        }),
        deadline: nullable(timestamp),
        createdAt: timestamp,
        actions: array(
          object({
            action: enumeration(HOME_ACTIONS),
            label: boundedString(64),
            labelBasis: enumeration(HOME_LABEL_BASES),
            polarity: enumeration(HOME_POLARITIES),
            ownerPresence: booleanValue,
            reviewLabel: nullable(boundedString(64)),
            binding: nullable(boundedString(HOME_BINDING_MAXIMUM)),
          }),
        ),
        rank: enumeration(HOME_RANKS),
        dataClassification: classificationSchema,
      }),
    ),
    awaitingCount: integer(0),
    awaitingTruncated: booleanValue,
    incompleteSources: array(enumeration(HOME_SOURCE_NAMES)),
    upcoming: array(
      object({
        reminderId: machineString,
        memoryId: machineString,
        text: boundedString(2000),
        dueAt: timestamp,
        repeat: enumeration(["none", "yearly"]),
        sourceThreadId: nullable(machineString),
        dataClassification: classificationSchema,
      }),
    ),
    revision: machineString,
    generatedAt: timestamp,
  }),
});
export const SEARCH_ASK_STATES = ["answered", "not_found", "suggestions"] as const;
export const SEARCH_BASIS_KINDS = ["memory", "conversation", "perception"] as const;
const searchAskQuerySchema = object({
  ...envelope("query", "search.ask.read"),
  payload: object({ query: nullable(boundedString(500)), locale: enumeration(HOME_LOCALES) }),
});
const searchAskSnapshotSchema = object({
  ...envelope("snapshot", "search.ask.snapshot"),
  payload: object({
    state: enumeration(SEARCH_ASK_STATES),
    query: nullable(boundedString(500)),
    answer: nullable(boundedString(2000)),
    notFoundText: nullable(boundedString(200)),
    basis: array(
      object({
        kind: enumeration(SEARCH_BASIS_KINDS),
        label: boundedString(200),
        recordId: nullable(machineString),
        memoryId: nullable(machineString),
        threadId: nullable(machineString),
        at: timestamp,
      }),
    ),
    asks: array(boundedString(500)),
    generatedAt: timestamp,
  }),
});
const serverStatusQuerySchema = object({
  ...envelope("query", "server.status.read"),
  payload: object({}),
});
const serverStatusSnapshotSchema = object({
  ...envelope("snapshot", "server.status.snapshot"),
  payload: object({
    live: booleanValue,
    ready: booleanValue,
    status: enumeration(SERVER_STATUS_OVERALL),
    dependencies: array(
      object({
        name: machineString,
        required: booleanValue,
        status: enumeration(SERVER_STATUS_DEPENDENCY),
        reasonCode: nullable(machineString),
        since: nullable(timestamp),
        alertedAt: nullable(timestamp),
      }),
    ),
    deployment: nullable(
      object({
        name: {
          parse(input: unknown, path = "$") {
            if (typeof input !== "string" || !/^\d{4}-\d{2}-\d{2}-[0-9a-z]{3,40}$/u.test(input))
              throw new ContractValidationError(path, "expected a release directory name");
            return input;
          },
        },
        installedAt: nullable(timestamp),
      }),
    ),
    host: nullable(
      object({
        cpuCores: integer(1),
        cpuUsedPercent: numberInRange(0, 100),
        loadAverage: numberInRange(0, 100_000),
        memoryTotalBytes: integer(1),
        memoryAvailableBytes: integer(0),
        uptimeSeconds: integer(0),
        serviceStartedAt: timestamp,
      }),
    ),
    disk: nullable(
      object({
        availableBytes: integer(0),
        totalBytes: integer(1),
      }),
    ),
    memoryBackground: nullable(
      object({
        state: enumeration(MEMORY_BACKGROUND_STATES),
        since: nullable(timestamp),
        alertedAt: nullable(timestamp),
        checkEveryMs: integer(1),
        lateAfterMs: integer(1),
        lastPassAt: nullable(timestamp),
        nextPassAt: nullable(timestamp),
        working: nullable(enumeration(MEMORY_BACKGROUND_WORK)),
        workingSince: nullable(timestamp),
        queue: array(
          object({
            name: enumeration(["memory-episode", "memory-cascade"] as const),
            count: integer(0),
            oldestAt: nullable(timestamp),
            more: booleanValue,
            late: booleanValue,
          }),
        ),
        dream: nullable(
          object({
            state: enumeration(MEMORY_BACKGROUND_DREAM_STATES),
            dueSince: nullable(timestamp),
            lastCompletedAt: nullable(timestamp),
            ownerMessagesSince: integer(0),
            ownerMessagesNeeded: integer(0),
            late: booleanValue,
          }),
        ),
        retries: array(
          object({
            name: enumeration(MEMORY_BACKGROUND_WORK),
            failures: integer(1),
            failedAt: timestamp,
            retryAt: timestamp,
            code: machineString,
            charged: booleanValue,
          }),
        ),
        completedLastDay: integer(0),
        gaveUpLastDay: integer(0),
        gaveUpAfterAttempts: integer(1),
        checkedAt: timestamp,
      }),
    ),
    generatedAt: timestamp,
  }),
});
export const APP_REPORT_KINDS = [
  "crash",
  "hang",
  "server_unreachable",
  "launch_to_usable",
] as const;
export type AppReportKind = (typeof APP_REPORT_KINDS)[number];
export const APP_REPORT_MAXIMUM_ENTRIES = 100;
const appReportSubmitCommandSchema = object({
  ...commandEnvelope("app.report.submit"),
  payload: object({
    platform: enumeration(["ios", "macos"]),
    appVersion: boundedString(40),
    appBuild: boundedString(40),
    osVersion: boundedString(40),
    entries: array(
      object({
        entryId: machineString,
        kind: enumeration(APP_REPORT_KINDS),
        occurredAt: timestamp,
        durationMs: nullable(integer(0)),
      }),
    ),
  }),
});
export const APP_DIAGNOSTIC_KINDS = ["crash", "hang"] as const;
export const APP_DIAGNOSTIC_MAXIMUM_ENTRIES = 10;
export const APP_CALL_STACK_MAXIMUM_LENGTH = 65536;
const appDiagnosticSubmitCommandSchema = object({
  ...commandEnvelope("app.diagnostic.submit"),
  payload: object({
    platform: enumeration(["ios", "macos"]),
    appVersion: boundedString(40),
    appBuild: boundedString(40),
    osVersion: boundedString(40),
    entries: array(
      object({
        entryId: machineString,
        kind: enumeration(APP_DIAGNOSTIC_KINDS),
        occurredAt: timestamp,
        durationMs: nullable(integer(0)),
        callStack: boundedString(APP_CALL_STACK_MAXIMUM_LENGTH),
      }),
    ),
  }),
});
export const APP_SCROLL_SOURCES = ["metrickit", "app"] as const;
export const APP_SCROLL_MAXIMUM_ENTRIES = 100;
export const APP_SCROLL_MAXIMUM_HITCH_RATIO = 1000;
const appScrollSubmitCommandSchema = object({
  ...commandEnvelope("app.scroll.submit"),
  payload: object({
    platform: enumeration(["ios", "macos"]),
    appVersion: boundedString(40),
    appBuild: boundedString(40),
    osVersion: boundedString(40),
    entries: array(
      object({
        entryId: machineString,
        source: enumeration(APP_SCROLL_SOURCES),
        screen: nullable(machineString),
        periodStart: timestamp,
        periodEnd: timestamp,
        scrollMs: nullable(integer(0)),
        hitchMs: nullable(integer(0)),
        hitchRatioMsPerS: numberInRange(0, APP_SCROLL_MAXIMUM_HITCH_RATIO),
      }),
    ),
  }),
});
const developerScreenQuerySchema = object({
  ...envelope("query", "developer.screen.read"),
  payload: developerScreenQueryPayloadSchema,
});
const developerScreenSnapshotSchema = object({
  ...envelope("snapshot", "developer.screen.snapshot"),
  payload: developerScreenSnapshotPayloadSchema,
});
export const DATA_EXPORT_STATES = [
  "none",
  "running",
  "ready",
  "failed",
  "cancelled",
  "expired",
] as const;
export const DATA_EXPORT_STAGES = ["files", "chats", "actions", "memory", "finishing"] as const;
const patternString = (pattern: RegExp, expected: string): Schema<string> => ({
  parse(input, path = "$") {
    if (typeof input !== "string" || !pattern.test(input))
      throw new ContractValidationError(path, expected);
    return input;
  },
});
export const DATA_EXPORT_ID_PATTERN = /^data-export:[A-Za-z0-9_-]{22}$/u;
const dataExportIdSchema = patternString(DATA_EXPORT_ID_PATTERN, "expected a data export id");
const dataExportStartCommandSchema = object({
  ...commandEnvelope("data.export.start"),
  payload: object({}),
});
const dataExportCancelCommandSchema = object({
  ...commandEnvelope("data.export.cancel"),
  payload: object({ exportId: dataExportIdSchema }),
});
const dataExportStatusQuerySchema = object({
  ...envelope("query", "data.export.status.read"),
  payload: object({ exportId: nullable(dataExportIdSchema) }),
});
const dataExportStatusSnapshotObjectSchema = object({
  ...envelope("snapshot", "data.export.status.snapshot"),
  payload: object({
    exportId: nullable(dataExportIdSchema),
    state: enumeration(DATA_EXPORT_STATES),
    startedAt: nullable(timestamp),
    finishedAt: nullable(timestamp),
    failureCode: nullable(machineString),
    progress: nullable(
      object({
        textsRead: integer(0),
        textsTotal: integer(0),
        stage: enumeration(DATA_EXPORT_STAGES),
      }),
    ),
    result: nullable(
      object({
        fileName: boundedString(128),
        sizeBytes: integer(1),
        sha256: patternString(/^[0-9a-f]{64}$/u, "expected a SHA-256 hex digest"),
        messages: integer(0),
        files: integer(0),
        actions: integer(0),
        memories: integer(0),
        rules: integer(0),
        withheld: integer(0),
        leftOut: integer(0),
        expiresAt: timestamp,
      }),
    ),
    generatedAt: timestamp,
  }),
});
const dataExportStatusSnapshotSchema: Schema<
  ReturnType<typeof dataExportStatusSnapshotObjectSchema.parse>
> = {
  parse(input, path = "$") {
    const snapshot = dataExportStatusSnapshotObjectSchema.parse(input, path);
    if ((snapshot.payload.exportId === null) !== (snapshot.payload.state === "none"))
      throw new ContractValidationError(
        `${path}.payload.exportId`,
        "expected an export id exactly when there is an export",
      );
    const progress = snapshot.payload.progress;
    if (progress) {
      if (snapshot.payload.state !== "running")
        throw new ContractValidationError(
          `${path}.payload.progress`,
          "expected progress only while the export is running",
        );
      if (progress.textsRead > progress.textsTotal)
        throw new ContractValidationError(
          `${path}.payload.progress.textsRead`,
          "expected texts read to be at most the total",
        );
    }
    return snapshot;
  },
};
export const FILE_LIST_KINDS = [
  "document",
  "code",
  "web",
  "image",
  "pdf",
  "data",
  "other",
] as const;
export const FILE_LIST_ORIGINS = ["uploaded", "generated"] as const;
export const FILE_LIST_SECTIONS = ["finished", "photos", "files", "working"] as const;
export const FILE_ITEM_SECTIONS = ["photos", "files", "working"] as const;
export const FILE_LIST_PAGE_LIMIT = 100;
const fileListCursorSchema: Schema<string> = {
  parse(input, path = "$") {
    if (typeof input !== "string" || !/^[A-Za-z0-9_-]{1,512}$/u.test(input))
      throw new ContractValidationError(path, "expected a file list cursor");
    return input;
  },
};
export const CHAT_DELETION_ID_PATTERN = /^chat-deletion:[A-Za-z0-9_-]{22}$/u;
export const CHAT_DELETION_KEPT_KINDS = ["reminder", "rule", "timer"] as const;
const chatDeletionIdSchema = patternString(CHAT_DELETION_ID_PATTERN, "expected a chat deletion id");
const chatDeletionMessagesSchema: Schema<readonly string[]> = {
  describe: () => describeSchema(array(machineString)),
  parse(input, path = "$") {
    const messageIds = array(machineString).parse(input, path);
    if (messageIds.length === 0 || new Set(messageIds).size !== messageIds.length)
      throw new ContractValidationError(path, "expected at least one message, each named once");
    return messageIds;
  },
};
const localDay = patternString(/^\d{4}-\d{2}-\d{2}$/u, "expected a calendar day");
const chatDeletionDaysSchema = object({
  dates: array(localDay),
  timeZone: boundedString(64),
  until: timestamp,
});
const chatDeletionRoundsShape = object({
  threadId: nullable(machineString),
  messageIds: array(machineString),
  days: nullable(chatDeletionDaysSchema),
});
export type ChatDeletionRounds = ReturnType<typeof chatDeletionRoundsShape.parse>;
export const chatDeletionRoundsSchema: Schema<ChatDeletionRounds> = {
  describe: () => describeSchema(chatDeletionRoundsShape),
  parse(input, path = "$") {
    const rounds = chatDeletionRoundsShape.parse(input, path);
    const { messageIds, days } = rounds;
    if (new Set(messageIds).size !== messageIds.length)
      throw new ContractValidationError(path, "expected each message named once");
    if (days === null ? messageIds.length === 0 : days.dates.length === 0)
      throw new ContractValidationError(path, "expected messages, or days");
    return rounds;
  },
};
const chatDeletionDaysQuerySchema = object({
  ...envelope("query", "chat.deletion.days.read"),
  payload: object({}),
});
const chatDeletionDaysSnapshotSchema = object({
  ...envelope("snapshot", "chat.deletion.days.snapshot"),
  payload: object({
    days: array(object({ date: localDay, rounds: integer(1) })),
    timeZone: boundedString(64),
    generatedAt: timestamp,
  }),
});
const chatDeletionPreviewQuerySchema = object({
  ...envelope("query", "chat.deletion.preview.read"),
  payload: object({ rounds: chatDeletionRoundsSchema }),
});
const chatDeletionPreviewSnapshotSchema = object({
  ...envelope("snapshot", "chat.deletion.preview.snapshot"),
  payload: object({
    rounds: integer(1),
    running: booleanValue,
    memories: array(object({ memoryId: machineString, text: boundedString(65_536) })),
    files: array(
      object({
        name: boundedString(1024),
        kind: enumeration(FILE_LIST_KINDS),
        sizeBytes: integer(0),
      }),
    ),
    kept: array(
      object({ kind: enumeration(CHAT_DELETION_KEPT_KINDS), text: boundedString(65_536) }),
    ),
    trashDays: integer(1),
    generatedAt: timestamp,
  }),
});
const chatDeletionMentionsQuerySchema = object({
  ...envelope("query", "chat.deletion.mentions.read"),
  payload: object({ rounds: chatDeletionRoundsSchema }),
});
const chatDeletionMentionsSnapshotSchema = object({
  ...envelope("snapshot", "chat.deletion.mentions.snapshot"),
  payload: object({
    mentions: array(
      object({
        threadId: machineString,
        messageIds: chatDeletionMessagesSchema,
        saidAt: timestamp,
        quote: boundedString(1024),
      }),
    ),
    generatedAt: timestamp,
  }),
});
const chatDeletionTrashQuerySchema = object({
  ...envelope("query", "chat.deletion.trash.read"),
  payload: object({}),
});
const chatDeletionTrashSnapshotSchema = object({
  ...envelope("snapshot", "chat.deletion.trash.snapshot"),
  payload: object({
    deletions: array(
      object({
        deletionId: chatDeletionIdSchema,
        threadId: machineString,
        rounds: integer(1),
        memories: integer(0),
        files: integer(0),
        saidFrom: timestamp,
        saidUntil: timestamp,
        deletedAt: timestamp,
        purgeAt: timestamp,
      }),
    ),
    generatedAt: timestamp,
  }),
});
const chatDeletionDeleteCommandSchema = object({
  ...commandEnvelope("chat.deletion.delete"),
  payload: object({
    deletionId: chatDeletionIdSchema,
    rounds: chatDeletionRoundsSchema,
    forgetMemories: booleanValue,
    deleteFiles: booleanValue,
  }),
});
const chatDeletionRestoreCommandSchema = object({
  ...commandEnvelope("chat.deletion.restore"),
  payload: object({ deletionId: chatDeletionIdSchema }),
});
const chatDeletionPurgeCommandSchema = object({
  ...commandEnvelope("chat.deletion.purge"),
  payload: object({ deletionId: chatDeletionIdSchema }),
});
const filesListQuerySchema = object({
  ...envelope("query", "files.list.read"),
  payload: object({
    kind: nullable(enumeration(FILE_LIST_KINDS)),
    origin: nullable(enumeration(FILE_LIST_ORIGINS)),
    before: nullable(fileListCursorSchema),
    limit: integer(1, FILE_LIST_PAGE_LIMIT),
    search: nullable(boundedString(200)),
  }),
});
const filesSectionQuerySchema = object({
  ...envelope("query", "files.section.read"),
  payload: object({
    section: nullable(enumeration(FILE_LIST_SECTIONS)),
    before: nullable(fileListCursorSchema),
    limit: integer(1, FILE_LIST_PAGE_LIMIT),
    search: nullable(boundedString(200)),
  }),
});
const fileListItemSchema = object({
  fileId: machineString,
  threadId: machineString,
  threadTitle: nullable(boundedString(256)),
  name: boundedString(256),
  title: nullable(boundedString(256)),
  section: enumeration(FILE_ITEM_SECTIONS),
  kind: enumeration(FILE_LIST_KINDS),
  origin: enumeration(FILE_LIST_ORIGINS),
  mediaType: boundedString(128),
  sizeBytes: integer(0),
  version: integer(1),
  createdAt: timestamp,
  deleted: booleanValue,
  contentPath: nullable(boundedString(512)),
});
const filesListSnapshotSchema = object({
  ...envelope("snapshot", "files.list.snapshot"),
  payload: object({
    files: array(fileListItemSchema),
    nextCursor: nullable(fileListCursorSchema),
    generatedAt: timestamp,
  }),
});
const filesSectionSnapshotSchema = object({
  ...envelope("snapshot", "files.section.snapshot"),
  payload: object({
    files: array(fileListItemSchema),
    nextCursor: nullable(fileListCursorSchema),
    generatedAt: timestamp,
  }),
});
const filesVersionsQuerySchema = object({
  ...envelope("query", "files.versions.read"),
  payload: object({ fileId: machineString }),
});
const filesVersionsSnapshotSchema = object({
  ...envelope("snapshot", "files.versions.snapshot"),
  payload: object({
    fileId: machineString,
    versions: array(fileListItemSchema),
    generatedAt: timestamp,
  }),
});
export const FILE_DIFF_KINDS = ["lines", "side_by_side", "too_large", "unavailable"] as const;
export const FILE_DIFF_LINE_CHANGES = ["context", "added", "removed"] as const;
const fileDiffTextSchema: Schema<string> = {
  describe: () => ({ type: "string" }),
  parse(input, path = "$") {
    if (typeof input !== "string") throw new ContractValidationError(path, "expected a string");
    return input;
  },
};
const filesDiffQuerySchema = object({
  ...envelope("query", "files.diff.read"),
  payload: object({ fileId: machineString, baseFileId: nullable(machineString) }),
});
const fileDiffLineSchema = object({
  change: enumeration(FILE_DIFF_LINE_CHANGES),
  oldNumber: nullable(integer(1)),
  newNumber: nullable(integer(1)),
  parts: array(object({ text: fileDiffTextSchema, changed: booleanValue })),
});
const fileDiffHunkSchema = object({
  oldStart: integer(0),
  oldLines: integer(0),
  newStart: integer(0),
  newLines: integer(0),
  lines: array(fileDiffLineSchema),
});
const fileDiffLineFields = {
  kind: enumeration(FILE_DIFF_KINDS),
  added: integer(0),
  removed: integer(0),
  beforeLineCount: integer(0),
  afterLineCount: integer(0),
  hunks: array(fileDiffHunkSchema),
};
const filesDiffSnapshotSchema = object({
  ...envelope("snapshot", "files.diff.snapshot"),
  payload: object({
    fileId: machineString,
    after: fileListItemSchema,
    before: nullable(fileListItemSchema),
    ...fileDiffLineFields,
    generatedAt: timestamp,
  }),
});
export const SKILL_ORIGINS = ["owner", "bundled"] as const;
export const SKILL_ARCHIVE_FORMATS = ["skill", "plugin"] as const;
export const SKILL_IMPORT_FORMATS = ["skill", "agent-plugins", "claude", "codex"] as const;
export const SKILL_IMPORT_STATES = ["new", "changed", "same"] as const;
export const SKILL_IMPORT_LEFT_OUT = [
  "automatic-command",
  "command",
  "agent",
  "interface",
  "local-program",
] as const;
export const SKILL_CHANGE_ACTIONS = ["enable", "disable", "restore", "delete"] as const;
export const SKILL_TRIAL_STATES = [
  "running",
  "better",
  "not_better",
  "not_needed",
  "not_read",
  "undecided",
] as const;
export const SKILL_TRIAL_OUTCOMES = ["passed", "failed", "unverified"] as const;
const skillFileSchema = object({
  path: codePointString(512),
  text: nullable(fileDiffTextSchema),
  sizeBytes: integer(0),
});
const skillConnectionsSchema = array(
  object({ name: codePointString(200), url: codePointString(2048) }),
);
const skillItemFields = {
  name: machineString,
  title: codePointString(200),
  description: codePointString(1024),
  origin: enumeration(SKILL_ORIGINS),
  enabled: booleanValue,
  broken: booleanValue,
  version: nullable(integer(1)),
};
const skillsQuerySchema = object({
  ...envelope("query", "skills.read"),
  payload: object({}),
});
const skillsSnapshotSchema = object({
  ...envelope("snapshot", "skills.snapshot"),
  payload: object({ skills: array(object(skillItemFields)), generatedAt: timestamp }),
});
const skillsDetailQuerySchema = object({
  ...envelope("query", "skills.detail.read"),
  payload: object({ name: machineString }),
});
const skillsDetailSnapshotSchema = object({
  ...envelope("snapshot", "skills.detail.snapshot"),
  payload: object({
    ...skillItemFields,
    hasBundled: booleanValue,
    quotes: array(
      object({ text: codePointString(2000, { allowLineBreaks: true }), saidAt: timestamp }),
    ),
    reads: integer(0),
    lastReadAt: nullable(timestamp),
    files: array(skillFileSchema),
    versions: array(
      object({
        version: integer(1),
        reason: nullable(codePointString(300, { allowLineBreaks: true })),
        createdAt: timestamp,
        current: booleanValue,
      }),
    ),
    trial: nullable(
      object({
        state: enumeration(SKILL_TRIAL_STATES),
        checks: array(
          object({
            text: codePointString(200, { allowLineBreaks: true }),
            candidate: nullable(integer(0)),
            baseline: integer(0),
            tasks: integer(1),
          }),
        ),
      }),
    ),
    package: nullable(
      object({
        name: codePointString(200),
        title: codePointString(200),
        version: nullable(codePointString(64)),
        skills: array(machineString),
        connections: skillConnectionsSchema,
      }),
    ),
    generatedAt: timestamp,
  }),
});
const skillTrialMadeSchema = object({
  conclusion: nullable(codePointString(20_000, { allowLineBreaks: true })),
  files: array(
    object({
      path: codePointString(4096),
      text: nullable(fileDiffTextSchema),
      sizeBytes: integer(0),
    }),
  ),
  checks: array(
    object({
      text: codePointString(200, { allowLineBreaks: true }),
      outcome: enumeration(SKILL_TRIAL_OUTCOMES),
      reason: codePointString(2000, { allowLineBreaks: true }),
    }),
  ),
});
const skillsTrialQuerySchema = object({
  ...envelope("query", "skills.trial.read"),
  payload: object({ name: machineString }),
});
const skillsTrialSnapshotSchema = object({
  ...envelope("snapshot", "skills.trial.snapshot"),
  payload: object({
    name: machineString,
    tasks: array(
      object({
        objective: codePointString(4000, { allowLineBreaks: true }),
        candidate: nullable(skillTrialMadeSchema),
        baseline: nullable(skillTrialMadeSchema),
      }),
    ),
    generatedAt: timestamp,
  }),
});
const skillFileChangeSchema = object({
  path: codePointString(512),
  text: nullable(fileDiffTextSchema),
  ...fileDiffLineFields,
});
const skillsDiffQuerySchema = object({
  ...envelope("query", "skills.diff.read"),
  payload: object({ name: machineString, version: integer(1) }),
});
const skillsDiffSnapshotSchema = object({
  ...envelope("snapshot", "skills.diff.snapshot"),
  payload: object({
    name: machineString,
    version: integer(1),
    files: array(skillFileChangeSchema),
    generatedAt: timestamp,
  }),
});
const base64String: Schema<string> = {
  parse(input, path = "$") {
    if (typeof input !== "string" || !/^[A-Za-z0-9+/]+={0,2}$/u.test(input))
      throw new ContractValidationError(path, "expected base64");
    return input;
  },
};
const skillsExportQuerySchema = object({
  ...envelope("query", "skills.export.read"),
  payload: object({ name: machineString, format: enumeration(SKILL_ARCHIVE_FORMATS) }),
});
const skillsExportSnapshotSchema = object({
  ...envelope("snapshot", "skills.export.snapshot"),
  payload: object({
    name: machineString,
    format: enumeration(SKILL_ARCHIVE_FORMATS),
    fileName: codePointString(200),
    archiveBase64: base64String,
    generatedAt: timestamp,
  }),
});
const skillsImportQuerySchema = object({
  ...envelope("query", "skills.import.read"),
  payload: object({ archiveBase64: base64String }),
});
const skillsImportSnapshotSchema = object({
  ...envelope("snapshot", "skills.import.snapshot"),
  payload: object({
    digest: machineString,
    problem: nullable(codePointString(500)),
    package: nullable(
      object({
        format: enumeration(SKILL_IMPORT_FORMATS),
        name: codePointString(200),
        title: codePointString(200),
        version: nullable(codePointString(64)),
        skills: array(
          object({
            name: machineString,
            title: codePointString(200),
            description: codePointString(2000, { allowLineBreaks: true }),
            state: enumeration(SKILL_IMPORT_STATES),
            replaces: nullable(codePointString(200)),
            files: array(skillFileSchema),
            changes: array(skillFileChangeSchema),
          }),
        ),
        unreadable: array(object({ name: codePointString(200), problem: codePointString(500) })),
        connections: skillConnectionsSchema,
        leftOut: array(object({ kind: enumeration(SKILL_IMPORT_LEFT_OUT), count: integer(1) })),
      }),
    ),
    generatedAt: timestamp,
  }),
});
const skillsImportCommandSchema = object({
  ...commandEnvelope("skills.import"),
  payload: object({ archiveBase64: base64String, digest: machineString }),
});
const skillsPackageChangeCommandSchema = object({
  ...commandEnvelope("skills.package.change"),
  payload: object({ package: codePointString(200), enabled: booleanValue }),
});
const skillsChangeCommandSchema = object({
  ...commandEnvelope("skills.change"),
  payload: object({
    name: machineString,
    action: enumeration(SKILL_CHANGE_ACTIONS),
    version: nullable(integer(1)),
  }),
});
export const FILE_HELD_CHANGE_KINDS = ["modified", "deleted"] as const;
export const FILE_HELD_STATES = [
  "pending",
  "applied",
  "dropped",
  "changed",
  "replaced",
  "expired",
] as const;
const filesHeldQuerySchema = object({
  ...envelope("query", "files.held.read"),
  payload: object({ approvalRequestId: machineString }),
});
const filesHeldSnapshotSchema = object({
  ...envelope("snapshot", "files.held.snapshot"),
  payload: object({
    approvalRequestId: machineString,
    change: enumeration(FILE_HELD_CHANGE_KINDS),
    state: enumeration(FILE_HELD_STATES),
    current: nullable(fileListItemSchema),
    proposedSizeBytes: nullable(integer(0)),
    expiresAt: timestamp,
    kind: enumeration(FILE_DIFF_KINDS),
    added: integer(0),
    removed: integer(0),
    beforeLineCount: integer(0),
    afterLineCount: integer(0),
    hunks: array(fileDiffHunkSchema),
    generatedAt: timestamp,
  }),
});
export const PROJECT_STATES = [
  "not_started",
  "working",
  "checking",
  "over_budget",
  "stuck",
  "stopped",
  "unfinished",
  "asking",
  "waiting_merge",
  "merging",
  "waiting",
  "done",
] as const;
export const PROJECT_REQUIREMENT_OUTCOMES = ["met", "unmet", "unchecked"] as const;
export const PROJECT_CHANGED_FILE_KINDS = ["lines", "binary", "too_large"] as const;
export const PROJECT_COMMAND_STATES = ["running", "done", "failed"] as const;
export const PROJECT_PLACE_KINDS = ["directory", "text", "binary", "too_large", "missing"] as const;
export const PROJECT_PULL_STATES = ["open", "merged", "closed"] as const;
export const PROJECT_PULL_CHECKS = ["none", "running", "passed", "failed", "not_started"] as const;
export const PROJECT_PULL_CHECK_STATES = ["running", "passed", "failed", "not_started"] as const;
export const PROJECT_EVIDENCE_KINDS = ["screenshot", "command_output", "text", "file"] as const;
const projectRequirementsSchema = array(
  object({
    text: boundedString(4096),
    outcome: nullable(enumeration(PROJECT_REQUIREMENT_OUTCOMES)),
    reason: nullable(boundedString(16_384)),
    check: nullable(object({ checkId: machineString, number: integer(1) })),
  }),
);
const projectChecksSchema = array(
  object({
    name: boundedString(1024),
    url: nullable(boundedString(2048)),
    state: enumeration(PROJECT_PULL_CHECK_STATES),
  }),
);
const projectPullSchema = nullable(
  object({
    number: integer(1),
    title: boundedString(1024),
    url: boundedString(2048),
    state: enumeration(PROJECT_PULL_STATES),
    checks: enumeration(PROJECT_PULL_CHECKS),
    items: projectChecksSchema,
    lookedAt: timestamp,
    mergeCommit: nullable(boundedString(64)),
  }),
);
const projectLineShape = {
  title: boundedString(256),
  state: enumeration(PROJECT_STATES),
  after: nullable(boundedString(256)),
  repairsMain: booleanValue,
  updatedAt: timestamp,
};
const projectSummaryShape = {
  projectId: machineString,
  name: boundedString(256),
  state: enumeration(PROJECT_STATES),
  updatedAt: timestamp,
};
const projectsListQuerySchema = object({
  ...envelope("query", "projects.list.read"),
  payload: object({}),
});
const projectsListSnapshotSchema = object({
  ...envelope("snapshot", "projects.list.snapshot"),
  payload: object({ projects: array(object(projectSummaryShape)), generatedAt: timestamp }),
});
const projectsPageQuerySchema = object({
  ...envelope("query", "projects.page.read"),
  payload: object({ projectId: machineString }),
});
const projectsPageSnapshotSchema = object({
  ...envelope("snapshot", "projects.page.snapshot"),
  payload: object({
    ...projectSummaryShape,
    threadId: nullable(machineString),
    program: nullable(boundedString(256)),
    requirements: projectRequirementsSchema,
    lines: array(object({ threadId: nullable(machineString), ...projectLineShape })),
    versions: array(
      object({
        number: integer(1),
        title: boundedString(256),
        backTo: nullable(integer(1)),
        createdAt: timestamp,
        program: nullable(boundedString(256)),
        threadId: machineString,
      }),
    ),
    opens: nullable(object({ threadId: machineString, version: nullable(integer(1)) })),
    github: nullable(
      object({
        repository: boundedString(256),
        url: boundedString(2048),
        madeHere: booleanValue,
        autoMerge: booleanValue,
        pull: projectPullSchema,
      }),
    ),
    spentMicros: integer(0),
    orderSpentMicros: integer(0),
    budgetMicros: nullable(integer(0)),
    generatedAt: timestamp,
  }),
});
const projectsCheckQuerySchema = object({
  ...envelope("query", "projects.check.read"),
  payload: object({ projectId: machineString, checkId: machineString, number: integer(1) }),
});
const projectsCheckSnapshotSchema = object({
  ...envelope("snapshot", "projects.check.snapshot"),
  payload: object({
    projectId: machineString,
    checkId: machineString,
    number: integer(1),
    text: boundedString(4096),
    outcome: nullable(enumeration(PROJECT_REQUIREMENT_OUTCOMES)),
    reason: nullable(boundedString(16_384)),
    evidence: array(
      object({
        kind: enumeration(PROJECT_EVIDENCE_KINDS),
        title: fileDiffTextSchema,
        text: nullable(fileDiffTextSchema),
        images: array(object({ mediaType: boundedString(128), data: boundedString(16_000_000) })),
      }),
    ),
    generatedAt: timestamp,
  }),
});
const projectPathSchema: Schema<string> = {
  parse(input, path = "$") {
    if (
      typeof input !== "string" ||
      input.length > 4096 ||
      (input !== "" &&
        input.split("/").some((part) => part === "" || part === "." || part === "..")) ||
      input.includes("\u0000")
    )
      throw new ContractValidationError(path, "expected a path inside the project");
    return input;
  },
};
const projectChangedFilesSchema = array(
  object({
    path: fileDiffTextSchema,
    previousPath: nullable(fileDiffTextSchema),
    kind: enumeration(PROJECT_CHANGED_FILE_KINDS),
    added: integer(0),
    removed: integer(0),
    hunks: array(fileDiffHunkSchema),
  }),
);
const projectCommandsSchema = array(
  object({
    id: machineString,
    text: fileDiffTextSchema,
    output: fileDiffTextSchema,
    state: enumeration(PROJECT_COMMAND_STATES),
  }),
);
const projectsChangesQuerySchema = object({
  ...envelope("query", "projects.changes.read"),
  payload: object({ projectId: machineString, version: nullable(integer(1)) }),
});
const projectsChangesSnapshotSchema = object({
  ...envelope("snapshot", "projects.changes.snapshot"),
  payload: object({
    projectId: machineString,
    version: nullable(integer(1)),
    since: nullable(integer(1)),
    files: projectChangedFilesSchema,
    generatedAt: timestamp,
  }),
});
const projectLineKey = { projectId: machineString, threadId: machineString };
const projectsLineQuerySchema = object({
  ...envelope("query", "projects.line.read"),
  payload: object(projectLineKey),
});
const projectsLineSnapshotSchema = object({
  ...envelope("snapshot", "projects.line.snapshot"),
  payload: object({
    ...projectLineKey,
    ...projectLineShape,
    branch: nullable(boundedString(1024)),
    requirements: projectRequirementsSchema,
    pull: projectPullSchema,
    conflict: nullable(
      object({
        theirs: boundedString(4096),
        ours: boundedString(4096),
        together: nullable(boundedString(4096)),
        question: nullable(boundedString(4096)),
        choices: array(boundedString(4096)),
      }),
    ),
    fixes: array(object({ checks: array(boundedString(1024)), fixed: booleanValue })),
    generatedAt: timestamp,
  }),
});
const projectsLineChangesQuerySchema = object({
  ...envelope("query", "projects.line.changes.read"),
  payload: object(projectLineKey),
});
const projectsLineChangesSnapshotSchema = object({
  ...envelope("snapshot", "projects.line.changes.snapshot"),
  payload: object({
    ...projectLineKey,
    files: projectChangedFilesSchema,
    generatedAt: timestamp,
  }),
});
const projectsLineOutputQuerySchema = object({
  ...envelope("query", "projects.line.output.read"),
  payload: object(projectLineKey),
});
const projectsLineOutputSnapshotSchema = object({
  ...envelope("snapshot", "projects.line.output.snapshot"),
  payload: object({ ...projectLineKey, commands: projectCommandsSchema, generatedAt: timestamp }),
});
const projectsGithubQuerySchema = object({
  ...envelope("query", "projects.github.read"),
  payload: object({ projectId: machineString }),
});
const projectsGithubSnapshotSchema = object({
  ...envelope("snapshot", "projects.github.snapshot"),
  payload: object({
    projectId: machineString,
    repository: boundedString(256),
    url: boundedString(2048),
    checks: enumeration(PROJECT_PULL_CHECKS),
    items: projectChecksSchema,
    merged: array(
      object({
        number: integer(1),
        title: boundedString(1024),
        url: boundedString(2048),
        version: nullable(integer(1)),
        mergedAt: timestamp,
      }),
    ),
    generatedAt: timestamp,
  }),
});
const projectsMergeCommandSchema = object({
  ...commandEnvelope("projects.merge"),
  payload: object({ ...projectLineKey, number: integer(1), headCommit: boundedString(64) }),
});
const projectsAutoMergeCommandSchema = object({
  ...commandEnvelope("projects.auto_merge.set"),
  payload: object({ projectId: machineString, on: booleanValue }),
});
const projectsOutputQuerySchema = object({
  ...envelope("query", "projects.output.read"),
  payload: object({ projectId: machineString }),
});
const projectsOutputSnapshotSchema = object({
  ...envelope("snapshot", "projects.output.snapshot"),
  payload: object({
    projectId: machineString,
    commands: projectCommandsSchema,
    generatedAt: timestamp,
  }),
});
const projectsFilesQuerySchema = object({
  ...envelope("query", "projects.files.read"),
  payload: object({
    projectId: machineString,
    version: nullable(integer(1)),
    path: projectPathSchema,
  }),
});
const projectsFilesSnapshotSchema = object({
  ...envelope("snapshot", "projects.files.snapshot"),
  payload: object({
    projectId: machineString,
    version: nullable(integer(1)),
    path: projectPathSchema,
    kind: enumeration(PROJECT_PLACE_KINDS),
    sizeBytes: integer(0),
    text: nullable(fileDiffTextSchema),
    entries: array(
      object({ name: fileDiffTextSchema, directory: booleanValue, sizeBytes: integer(0) }),
    ),
    generatedAt: timestamp,
  }),
});
const loginDevicesQuerySchema = object({
  ...envelope("query", "login.devices.read"),
  payload: object({}),
});
const loginDevicesSnapshotSchema = object({
  ...envelope("snapshot", "login.devices.snapshot"),
  payload: object({
    devices: array(
      object({
        deviceId: machineString,
        label: boundedString(80),
        firstSeenAt: timestamp,
        lastSeenAt: timestamp,
        current: booleanValue,
      }),
    ),
    generatedAt: timestamp,
  }),
});
export const GATEWAY_ERROR_REASON_CODES = Object.freeze([
  "LOGIN_DEVICES_STILL_CHANGING",
  "CHAT_DELETION_ROUND_RUNNING",
] as const);
export type GatewayErrorReasonCode = (typeof GATEWAY_ERROR_REASON_CODES)[number];
export const isGatewayErrorReasonCode = (value: string): value is GatewayErrorReasonCode =>
  (GATEWAY_ERROR_REASON_CODES as readonly string[]).includes(value);
const loginDevicesRevokeOthersCommandSchema = object({
  ...commandEnvelope("login.devices.revoke_others"),
  payload: object({ recentAuthenticationRef: nullable(machineString) }),
});
const loginDeviceRevokeCommandSchema = object({
  ...commandEnvelope("login.device.revoke"),
  payload: object({
    deviceId: machineString,
    recentAuthenticationRef: nullable(machineString),
  }),
});
export const EXTERNAL_PROPOSAL_TEXT_MAXIMUM = 2000;
export const MCP_CONNECTION_STATUS_NAMES = ["active", "paused", "revoked"] as const;
export const MCP_CONNECTION_PUSH_POLICY_NAMES = ["ask", "direct"] as const;
export const MCP_CONNECTION_CAPABILITY_NAMES = ["command_hooks", "mcp", "scheduled_tasks"] as const;
export const MCP_OAUTH_REGISTRATION_NAMES = ["dynamic", "metadata_document"] as const;
export const MCP_CONNECTION_LIMIT_KEYS = [
  "mcp.connections",
  "mcp.connection.name_characters",
  "mcp.request.body_bytes",
  "mcp.reads_per_minute",
  "mcp.hook_reads_per_minute",
] as const;
export const MCP_CONNECTION_NAME_CHARACTERS = 64;
export const MCP_PROJECT_NAME_CHARACTERS = 256;
export const MCP_PROJECT_APPROVAL_NAMES = ["pending", "approved", "declined"] as const;
const mcpConnectionNameSchema: Schema<string> = {
  parse(input, path = "$") {
    if (typeof input !== "string")
      throw new ContractValidationError(path, "expected a connection name");
    const trimmed = input.trim();
    const characters = [...trimmed];
    if (
      characters.length < 1 ||
      characters.length > MCP_CONNECTION_NAME_CHARACTERS ||
      characters.some((character) => isHiddenNameCharacter(character.codePointAt(0) ?? 0))
    )
      throw new ContractValidationError(
        path,
        `expected a 1-${MCP_CONNECTION_NAME_CHARACTERS} character connection name`,
      );
    return trimmed;
  },
};
const mcpConnectionCapabilitiesSchema: Schema<
  readonly (typeof MCP_CONNECTION_CAPABILITY_NAMES)[number][]
> = {
  parse(input, path = "$") {
    const values = array(enumeration(MCP_CONNECTION_CAPABILITY_NAMES)).parse(input, path);
    if (new Set(values).size !== values.length)
      throw new ContractValidationError(path, "expected each capability once");
    return values;
  },
};
const mcpUsageDaySchema = patternString(/^\d{4}-\d{2}-\d{2}$/u, "expected a YYYY-MM-DD day");
const mcpConnectionUsageSchema = object({
  reads: integer(0),
  readsByTool: array(object({ tool: boundedString(64), calls: integer(0) })),
  delivered: integer(0),
  empty: integer(0),
  autoReads: integer(0),
  autoDelivered: integer(0),
  modelReads: integer(0),
  memoryPushes: integer(0),
  ruleProposals: integer(0),
  ruleProposalsRateLimited: integer(0),
  failed: integer(0),
  rateLimited: integer(0),
});
const mcpConnectionsQuerySchema = object({
  ...envelope("query", "mcp.connections.read"),
  payload: object({}),
});
const mcpConnectionsSnapshotSchema = object({
  ...envelope("snapshot", "mcp.connections.snapshot"),
  payload: object({
    address: boundedString(2048),
    connections: array(
      object({
        id: machineString,
        name: mcpConnectionNameSchema,
        capabilities: mcpConnectionCapabilitiesSchema,
        pushPolicy: enumeration(MCP_CONNECTION_PUSH_POLICY_NAMES),
        status: enumeration(MCP_CONNECTION_STATUS_NAMES),
        reportedClient: nullable(boundedString(64)),
        createdAt: timestamp,
        updatedAt: timestamp,
        registration: nullable(enumeration(MCP_OAUTH_REGISTRATION_NAMES)),
        clientHost: nullable(boundedString(256)),
        lastSeenAt: nullable(timestamp),
        minute: object({ reads: integer(0), hookReads: integer(0) }),
        usage: mcpConnectionUsageSchema,
        savedMemories: integer(0),
        projects: array(
          object({
            projectId: machineString,
            name: nullable(codePointString(MCP_PROJECT_NAME_CHARACTERS)),
            approval: enumeration(MCP_PROJECT_APPROVAL_NAMES),
            notes: integer(0),
          }),
        ),
      }),
    ),
    window: object({ fromDay: mcpUsageDaySchema, toDay: mcpUsageDaySchema, days: integer(1) }),
    limits: array(
      object({
        key: enumeration(MCP_CONNECTION_LIMIT_KEYS),
        value: integer(0),
        used: nullable(integer(0)),
      }),
    ),
    generatedAt: timestamp,
  }),
});
const mcpConnectionMemoriesCursorSchema = object({
  decidedAt: timestamp,
  batchId: machineString,
  position: integer(1),
});
const mcpConnectionMemoriesQuerySchema = object({
  ...envelope("query", "mcp.connection.memories.read"),
  payload: object({
    connectionId: machineString,
    after: nullable(mcpConnectionMemoriesCursorSchema),
  }),
});
const mcpConnectionMemoriesSnapshotSchema = object({
  ...envelope("snapshot", "mcp.connection.memories.snapshot"),
  payload: object({
    connectionId: machineString,
    items: array(
      object({
        memoryId: machineString,
        text: boundedString(EXTERNAL_PROPOSAL_TEXT_MAXIMUM),
        batchId: machineString,
        batchSize: integer(1),
        savedAt: timestamp,
      }),
    ),
    next: nullable(mcpConnectionMemoriesCursorSchema),
    generatedAt: timestamp,
  }),
});
export const WAITING_PREVIEWS = 2;
export const WAITING_BATCH_OUTCOMES = ["saved", "declined"] as const;
const waitingAgentFields = {
  connectionId: machineString,
  name: boundedString(MCP_CONNECTION_NAME_CHARACTERS),
};
const waitingProjectFields = {
  connectionId: machineString,
  connectionName: boundedString(MCP_CONNECTION_NAME_CHARACTERS),
  projectId: machineString,
  projectName: nullable(codePointString(MCP_PROJECT_NAME_CHARACTERS)),
};
const waitingQuerySchema = object({
  ...envelope("query", "waiting.read"),
  payload: object({}),
});
const waitingSnapshotSchema = object({
  ...envelope("snapshot", "waiting.snapshot"),
  payload: object({
    count: integer(0),
    agents: array(
      object({
        ...waitingAgentFields,
        total: integer(1),
        through: integer(1),
        previews: array(boundedString(EXTERNAL_PROPOSAL_TEXT_MAXIMUM)),
        receivedAt: timestamp,
      }),
    ),
    projects: array(object({ ...waitingProjectFields, notes: integer(1), createdAt: timestamp })),
    generatedAt: timestamp,
  }),
});
const waitingAgentQuerySchema = object({
  ...envelope("query", "waiting.agent.read"),
  payload: object({
    connectionId: machineString,
    after: integer(0),
    through: nullable(integer(1)),
  }),
});
const waitingAgentSnapshotSchema = object({
  ...envelope("snapshot", "waiting.agent.snapshot"),
  payload: object({
    ...waitingAgentFields,
    total: integer(0),
    through: integer(0),
    items: array(
      object({
        proposalId: machineString,
        text: boundedString(EXTERNAL_PROPOSAL_TEXT_MAXIMUM),
        receivedAt: timestamp,
      }),
    ),
    next: nullable(integer(1)),
    generatedAt: timestamp,
  }),
});
const waitingHandledQuerySchema = object({
  ...envelope("query", "waiting.handled.read"),
  payload: object({}),
});
const waitingBatchFields = {
  batchId: machineString,
  ...waitingAgentFields,
  saved: integer(0),
  declined: integer(0),
  decidedAt: timestamp,
};
const waitingHandledSnapshotSchema = object({
  ...envelope("snapshot", "waiting.handled.snapshot"),
  payload: object({
    batches: array(object(waitingBatchFields)),
    projects: array(
      object({
        ...waitingProjectFields,
        approval: enumeration(["approved", "declined"]),
        decidedAt: timestamp,
      }),
    ),
    generatedAt: timestamp,
  }),
});
const waitingBatchQuerySchema = object({
  ...envelope("query", "waiting.batch.read"),
  payload: object({ batchId: machineString, after: integer(0) }),
});
const waitingBatchSnapshotSchema = object({
  ...envelope("snapshot", "waiting.batch.snapshot"),
  payload: object({
    ...waitingBatchFields,
    items: array(
      object({
        proposalId: machineString,
        text: nullable(boundedString(EXTERNAL_PROPOSAL_TEXT_MAXIMUM)),
        outcome: enumeration(WAITING_BATCH_OUTCOMES),
      }),
    ),
    next: nullable(integer(1)),
    generatedAt: timestamp,
  }),
});
const mcpConnectionChangeCommandSchema = object({
  ...commandEnvelope("mcp.connection.change"),
  payload: object({
    connectionId: machineString,
    name: nullable(mcpConnectionNameSchema),
    capabilities: nullable(mcpConnectionCapabilitiesSchema),
    pushPolicy: nullable(enumeration(MCP_CONNECTION_PUSH_POLICY_NAMES)),
    status: nullable(enumeration(MCP_CONNECTION_STATUS_NAMES)),
  }),
});
const mcpGrantsQuerySchema = object({
  ...envelope("query", "mcp.grants.read"),
  payload: object({}),
});
const mcpGrantsSnapshotSchema = object({
  ...envelope("snapshot", "mcp.grants.snapshot"),
  payload: object({
    grants: array(
      object({
        id: machineString,
        clientName: boundedString(128),
        registration: enumeration(MCP_OAUTH_REGISTRATION_NAMES),
        clientHost: boundedString(256),
        redirectHost: boundedString(256),
        localRedirect: booleanValue,
        wantsWrite: booleanValue,
        existingConnection: nullable(
          object({
            id: machineString,
            name: mcpConnectionNameSchema,
            pushPolicy: enumeration(MCP_CONNECTION_PUSH_POLICY_NAMES),
          }),
        ),
        createdAt: timestamp,
        expiresAt: timestamp,
      }),
    ),
    defaults: object({
      pushPolicy: enumeration(MCP_CONNECTION_PUSH_POLICY_NAMES),
    }),
    generatedAt: timestamp,
  }),
});
const mcpGrantApproveCommandSchema = object({
  ...commandEnvelope("mcp.grant.approve"),
  payload: object({
    grantId: machineString,
    name: nullable(mcpConnectionNameSchema),
    pushPolicy: nullable(enumeration(MCP_CONNECTION_PUSH_POLICY_NAMES)),
    write: booleanValue,
  }),
});
const mcpGrantDenyCommandSchema = object({
  ...commandEnvelope("mcp.grant.deny"),
  payload: object({ grantId: machineString }),
});
const proactiveSettingsSetCommandSchema = object({
  ...commandEnvelope("proactive.settings.set"),
  payload: object({ enabled: booleanValue }),
});
const proactivePauseCommandSchema = object({
  ...commandEnvelope("proactive.pause"),
  payload: object({}),
});
const proactiveInsightRespondCommandSchema = object({
  ...commandEnvelope("proactive.insight.respond"),
  payload: object({
    insightId: machineString,
    action: enumeration(["done", "mute", "reopen", "rate"]),
    rating: nullable(proactiveRatingSchema),
  }),
});
const proactiveDecisionRateCommandSchema = object({
  ...commandEnvelope("proactive.decision.rate"),
  payload: object({ decisionId: machineString, rating: nullable(proactiveRatingSchema) }),
});
const proactiveMessageIdsSchema: Schema<readonly string[]> = {
  parse(input, path = "$") {
    const ids = array(machineString).parse(input, path);
    if (ids.length < 1 || ids.length > 500)
      throw new ContractValidationError(path, "expected 1 to 500 message ids");
    return ids;
  },
};
const proactiveAuditRespondCommandSchema = object({
  ...commandEnvelope("proactive.audit.respond"),
  payload: object({
    action: enumeration(["review", "rate"]),
    messageIds: proactiveMessageIdsSchema,
    rating: nullable(proactiveRatingSchema),
  }),
});
const proactiveReviewKinds = [
  "proactive",
  "memory_candidate",
  "consolidation",
  "context_truncation",
  "retrieval_degrade",
  "external_read",
  "rule_review",
  "memory_review",
  "mail",
  "checkup",
] as const;
export const MEMORY_CHECKUP_REASONS = [
  "conflict",
  "unused",
  "low_confidence",
  "source_unavailable",
] as const;
export const MEMORY_CHECKUP_ACTIONS = ["confirm", "delete", "merge"] as const;
const proactiveReviewCheckupSchema = object({
  reason: enumeration(MEMORY_CHECKUP_REASONS),
  action: nullable(enumeration(MEMORY_CHECKUP_ACTIONS)),
  memoryId: machineString,
  relatedMemoryId: nullable(machineString),
  relatedText: proactiveTextSchema(200),
  keptMemoryId: nullable(machineString),
});
const proactiveReviewItemSchema = object({
  key: machineString,
  source: enumeration(["ledger", "mail", "checkup"]),
  kind: enumeration(proactiveReviewKinds),
  outcome: machineString,
  decidedAt: timestamp,
  acted: booleanValue,
  rating: nullable(proactiveRatingSchema),
  text: proactiveTextSchema(200),
  textHidden: booleanValue,
  category: nullable(machineString),
  fetched: nullable(integer(0)),
  checkup: nullable(proactiveReviewCheckupSchema),
});
const proactiveReviewQuerySchema = object({
  ...envelope("query", "proactive.review.read"),
  payload: object({}),
});
const proactiveReviewSnapshotSchema = object({
  ...envelope("snapshot", "proactive.review.snapshot"),
  payload: object({
    day: timestamp,
    capacity: integer(1),
    sampled: integer(0),
    notSampled: integer(0),
    hiddenByModel: integer(0),
    items: array(proactiveReviewItemSchema),
    folded: object({ total: integer(0), items: array(proactiveReviewItemSchema) }),
    memoryUnusedDays: integer(1),
    generatedAt: timestamp,
  }),
});
const proactiveReviewRatingsSchema: Schema<
  readonly {
    readonly key: string;
    readonly rating: InferSchema<typeof proactiveRatingSchema> | null;
  }[]
> = {
  parse(input, path = "$") {
    const ratings = array(
      object({ key: machineString, rating: nullable(proactiveRatingSchema) }),
    ).parse(input, path);
    if (ratings.length < 1 || ratings.length > 50)
      throw new ContractValidationError(path, "expected 1 to 50 ratings");
    if (new Set(ratings.map(({ key }) => key)).size !== ratings.length)
      throw new ContractValidationError(path, "expected distinct review keys");
    return ratings;
  },
};
const proactiveReviewRateCommandSchema = object({
  ...commandEnvelope("proactive.review.rate"),
  payload: object({ ratings: proactiveReviewRatingsSchema }),
});
const proactiveReviewCheckupCommandSchema = object({
  ...commandEnvelope("proactive.review.checkup"),
  payload: {
    parse(input, path = "$.payload") {
      const payload = object({
        key: machineString,
        action: enumeration([...MEMORY_CHECKUP_ACTIONS, "undo"]),
        keep: nullable(machineString),
      }).parse(input, path);
      if ((payload.action === "merge") !== (payload.keep !== null))
        throw new ContractValidationError(`${path}.keep`, "must be present only for a merge");
      return payload;
    },
  },
});
const proactiveSourceManageCommandSchema = object({
  ...commandEnvelope("proactive.source.manage"),
  payload: object({
    source: proactiveSourceName,
    action: enumeration(["disconnect", "clear_records"]),
  }),
});
const proactiveAccountDisconnectCommandSchema = object({
  ...commandEnvelope("proactive.account.disconnect"),
  payload: object({ source: proactiveSourceName, accountKey: machineString }),
});
const proactiveAccountSetDefaultCommandSchema = object({
  ...commandEnvelope("proactive.account.set_default"),
  payload: object({ source: proactiveSourceName, accountKey: machineString }),
});
const proactiveSafetyLimitShape = {
  limit: integer(1),
  defaultLimit: integer(1),
  minimum: integer(1),
  maximum: integer(1),
};
const proactiveSourcesQuerySchema = object({
  ...envelope("query", "proactive.sources.read"),
  payload: object({}),
});
const proactiveSourcesSnapshotSchema = object({
  ...envelope("snapshot", "proactive.sources.snapshot"),
  payload: object({
    sources: array(
      object({
        source: proactiveSourceName,
        intake: enumeration(["reader", "written_by_program"]),
        trust: enumeration(["owner", "external"]),
        enabled: booleanValue,
        perDay: object({
          ...proactiveSafetyLimitShape,
          used: integer(0),
          resetsAt: timestamp,
          onReach: literal("hold_until_reset"),
        }),
        perCheck: object({
          ...proactiveSafetyLimitShape,
          onReach: literal("hold_until_next_check"),
        }),
        dailyLimitReached: booleanValue,
        updatedAt: nullable(timestamp),
      }),
    ),
    generatedAt: timestamp,
  }),
});
const proactiveSourceSettingsSetCommandSchema = object({
  ...commandEnvelope("proactive.source.settings.set"),
  payload: object({
    source: proactiveSourceName,
    enabled: booleanValue,
    perDay: integer(1),
    perCheck: integer(1),
  }),
});
const proactiveSourceSwitchOffCommandSchema = object({
  ...commandEnvelope("proactive.source.switch_off"),
  payload: object({ source: proactiveSourceName }),
});

const sensitiveInterceptionCursorSchema = object({
  firstSeenAt: timestamp,
  id: machineString,
});
const sensitiveInterceptionsQuerySchema = object({
  ...envelope("query", "sensitive.interceptions.read"),
  payload: object({ before: nullable(sensitiveInterceptionCursorSchema) }),
});
const sensitiveInterceptionsSnapshotSchema = object({
  ...envelope("snapshot", "sensitive.interceptions.snapshot"),
  payload: object({
    counts: object({ masked: integer(0), withheld: integer(0), notSaved: integer(0) }),
    items: array(
      object({
        id: machineString,
        threadId: nullable(machineString),
        source: enumeration([
          "chat",
          "background",
          "embedding",
          "tool_result",
          "mail",
          "memory_capture",
        ]),
        purpose: nullable(machineString),
        part: enumeration([
          "system",
          "owner_message",
          "assistant_message",
          "tool_call",
          "tool_result",
          "embedding_input",
          "file",
          "command_output",
          "web_page",
          "mail",
          "memory_candidate",
          "memory_source",
        ]),
        category: enumeration([
          "machine-secret",
          "password",
          "verification-code",
          "bank-card",
          "identity-number",
        ]),
        outcome: enumeration(["masked", "withheld", "not_saved"]),
        firstSeenAt: timestamp,
        lastSeenAt: timestamp,
        seenCount: integer(1),
      }),
    ),
    next: nullable(sensitiveInterceptionCursorSchema),
    generatedAt: timestamp,
  }),
});
const sensitiveInterceptionsClearCommandSchema = object({
  ...commandEnvelope("sensitive.interceptions.clear"),
  payload: object({}),
});

function numberInRange(minimum: number, maximum: number): Schema<number> {
  return {
    parse(input, path = "$") {
      if (
        typeof input !== "number" ||
        !Number.isFinite(input) ||
        input < minimum ||
        input > maximum
      )
        throw new ContractValidationError(path, `expected a number from ${minimum} to ${maximum}`);
      return input;
    },
  };
}
export const MEMORY_CATEGORY_NAMES = [
  "identity",
  "preference",
  "relationship",
  "goal",
  "project",
  "rule",
  "health",
  "finance",
  "event",
  "other",
] as const;
export const MEMORY_SENSITIVE_CATEGORY_NAMES = ["health", "finance"] as const;
export const MEMORY_EXTERNAL_CATEGORY_NAMES = MEMORY_CATEGORY_NAMES.filter(
  (category): category is Exclude<(typeof MEMORY_CATEGORY_NAMES)[number], "rule"> =>
    category !== "rule",
);
export const MEMORY_EXTERNAL_RESPOND_MAXIMUM = 1000;
export const MEMORY_TRASH_RETENTION_DAYS = 7;
export const MEMORY_CHANGE_BATCH_KIND_NAMES = ["dream", "cascade"] as const;

export const MEMORY_CHANGE_BATCH_ITEM_ACTIONS = [
  "created",
  "updated",
  "trashed",
  "stale",
  "unsure",
] as const;

export const MEMORY_CHANGE_BATCH_RULE_ACTIONS = ["updated", "suspended", "unsure"] as const;

export const MEMORY_HISTORY_KIND_NAMES = [
  "created",
  "updated",
  "reaffirmed",
  "edited",
  "restored",
] as const;
export const MEMORY_IMPORT_SOURCE_NAMES = ["codex", "assistant", "himawari"] as const;
const memoryLabelSchema = boundedString(32);
const memoryNameSchema = boundedString(64);
export const MEMORY_PROFILE_KINDS = [
  "rules",
  "identity",
  "preference",
  "relationship",
  "goal",
  "project",
] as const;
const memoryOverviewQuerySchema = object({
  ...envelope("query", "memory.overview.read"),
  payload: object({}),
});
const memoryBasisQuerySchema = object({
  ...envelope("query", "memory.basis.read"),
  payload: object({ memoryId: machineString }),
});
const memoryBasisSnapshotSchema = object({
  ...envelope("snapshot", "memory.basis.snapshot"),
  payload: object({
    memoryId: machineString,
    nodes: array(
      object({
        memoryId: machineString,
        changeId: nullable(machineString),
        action: nullable(enumeration(["merge", "supersede", "archive", "reflect", "hold"])),
        changedAt: nullable(timestamp),
        decisionRecordId: nullable(machineString),
        basisMemoryIds: array(machineString),
        repeated: booleanValue,
        truncated: booleanValue,
      }),
    ),
    complete: booleanValue,
  }),
});
export const MEMORY_CLASSIFY_MAXIMUM = 500;
const memoryClassifyRefsSchema = array(machineString);
const memoryClassifyQuerySchema = object({
  ...envelope("query", "memory.classify.read"),
  payload: object({
    contentRefs: {
      parse(input, path = "$.payload.contentRefs") {
        const refs = memoryClassifyRefsSchema.parse(input, path);
        if (refs.length < 1 || refs.length > MEMORY_CLASSIFY_MAXIMUM)
          throw new ContractValidationError(path, "must hold 1 to 500 refs");
        return refs;
      },
    },
  }),
});
const memoryClassifySnapshotSchema = object({
  ...envelope("snapshot", "memory.classify.snapshot"),
  payload: object({
    items: array(
      object({
        contentRef: machineString,
        category: enumeration(MEMORY_CATEGORY_NAMES),
        failed: booleanValue,
      }),
    ),
  }),
});
export const MEMORY_IMPORT_DUPLICATES_MAXIMUM = 500;
const memoryImportDuplicatesQuerySchema = object({
  ...envelope("query", "memory.import.duplicates.read"),
  payload: object({
    contentRefs: {
      parse(input, path = "$.payload.contentRefs") {
        const refs = memoryClassifyRefsSchema.parse(input, path);
        if (refs.length < 1 || refs.length > MEMORY_IMPORT_DUPLICATES_MAXIMUM)
          throw new ContractValidationError(path, "must hold 1 to 500 refs");
        return refs;
      },
    },
  }),
});
const memoryImportDuplicatesSnapshotSchema = object({
  ...envelope("snapshot", "memory.import.duplicates.snapshot"),
  payload: object({
    items: array(
      object({
        contentRef: machineString,
        verdict: enumeration(["same", "unsure", "different", "skipped"]),
        memoryId: nullable(machineString),
      }),
    ),
  }),
});
export const MEMORY_IMPORT_PREVIEW_FILES_MAXIMUM = 10;
export const MEMORY_IMPORT_PREVIEW_FILE_NAME_MAXIMUM = 128;
export const MEMORY_IMPORT_PREVIEW_ITEMS_MAXIMUM = 500;
export const MEMORY_IMPORT_PREVIEW_FILE_STATES = ["read", "empty", "unreadable"] as const;
export const MEMORY_IMPORT_PREVIEW_FLAGS = [
  "duplicate",
  "secret",
  "unclassified",
  "similar",
  "unchecked",
  "coding",
] as const;
const memoryImportPreviewQuerySchema = object({
  ...envelope("query", "memory.import.preview.read"),
  payload: object({
    source: enumeration(MEMORY_IMPORT_SOURCE_NAMES),
    files: {
      parse(input, path = "$.payload.files") {
        const files = array(
          object({
            name: boundedString(MEMORY_IMPORT_PREVIEW_FILE_NAME_MAXIMUM),
            contentRef: machineString,
          }),
        ).parse(input, path);
        if (files.length < 1 || files.length > MEMORY_IMPORT_PREVIEW_FILES_MAXIMUM)
          throw new ContractValidationError(path, "must hold 1 to 10 files");
        return files;
      },
    },
  }),
});
const memoryImportPreviewSnapshotSchema = object({
  ...envelope("snapshot", "memory.import.preview.snapshot"),
  payload: object({
    files: array(
      object({
        name: boundedString(MEMORY_IMPORT_PREVIEW_FILE_NAME_MAXIMUM),
        state: enumeration(MEMORY_IMPORT_PREVIEW_FILE_STATES),
        found: integer(0),
      }),
    ),
    found: integer(0),
    items: array(
      object({
        contentRef: machineString,
        text: boundedString(500),
        from: boundedString(MEMORY_IMPORT_PREVIEW_FILE_NAME_MAXIMUM + 200),
        category: enumeration(MEMORY_CATEGORY_NAMES),
        subCategory: nullable(memoryLabelSchema),
        flag: nullable(enumeration(MEMORY_IMPORT_PREVIEW_FLAGS)),
        selectable: booleanValue,
        checked: booleanValue,
      }),
    ),
  }),
});
const decisionChainQuerySchema = object({
  ...envelope("query", "decision.chain.read"),
  payload: object({ decisionId: machineString }),
});
const decisionChainSectionState = enumeration([
  "recorded",
  "none",
  "not_recorded",
  "not_applicable",
]);
const decisionChainReadState = enumeration(["off", "ok", "partial", "failed", "not_recorded"]);
const decisionChainSnapshotSchema = object({
  ...envelope("snapshot", "decision.chain.snapshot"),
  payload: object({
    decisionId: machineString,
    decision: object({
      kind: enumeration([
        "proactive",
        "memory_candidate",
        "consolidation",
        "context_truncation",
        "retrieval_degrade",
        "external_read",
        "rule_review",
        "web_push",
        "memory_review",
        "limit_change",
        "delivery_timing",
        "proposal",
        "device_action",
      ]),
      decidedAt: timestamp,
      outcome: boundedString(64),
      reasonCode: boundedString(64),
      rating: nullable(enumeration(["useful", "unneeded", "missed"])),
      ratedAt: nullable(timestamp),
    }),
    inputs: enumeration(["recorded", "not_recorded"]),
    rules: object({
      state: decisionChainSectionState,
      items: array(
        object({
          ruleId: boundedString(256),
          revision: nullable(integer(0)),
          current: booleanValue,
          kind: enumeration(["push_quiet_hours", "unknown"]),
          origin: nullable(enumeration(["owner_setting", "built_in"])),
          source: nullable(boundedString(256)),
          status: nullable(enumeration(["active", "needs_review", "suspended", "retired"])),
          changedAt: nullable(timestamp),
          wording: nullable(
            object({
              summary: boundedString(200),
              quietHours: array(
                object({
                  days: array(integer(0)),
                  start: boundedString(5),
                  end: boundedString(5),
                }),
              ),
            }),
          ),
          tests: object({
            state: enumeration(["passed", "failed", "none", "unavailable"]),
            total: integer(0),
            failedAt: nullable(integer(1)),
          }),
          mailCount: integer(0),
        }),
      ),
    }),
    mails: nullable(
      object({
        judged: nullable(integer(0)),
        related: nullable(integer(0)),
        relatedRead: decisionChainReadState,
        summaries: nullable(
          object({
            count: integer(0),
            read: enumeration(["off", "ok", "partial", "failed"]),
          }),
        ),
      }),
    ),
    memories: object({
      state: decisionChainSectionState,
      recall: nullable(decisionChainReadState),
      total: integer(0),
      truncated: booleanValue,
      items: array(
        object({
          memoryId: machineString,
          state: enumeration(["visible", "hidden", "missing"]),
          text: nullable(boundedString(2000)),
          status: nullable(enumeration(["active", "archived", "trashed"])),
          inference: booleanValue,
          tentative: booleanValue,
          usedByModel: booleanValue,
          changedSinceDecision: booleanValue,
          supersededBy: nullable(
            object({ memoryId: machineString, text: nullable(boundedString(2000)) }),
          ),
          source: object({
            threadId: nullable(machineString),
            messageId: nullable(machineString),
            quote: nullable(boundedString(2000)),
            refs: array(boundedString(MEMORY_SOURCE_REF_MAX_LENGTH)),
            importBatchId: nullable(machineString),
            firstSourceDeleted: booleanValue,
          }),
          basis: object({
            nodes: array(
              object({
                memoryId: machineString,
                text: nullable(boundedString(500)),
                action: nullable(enumeration(["merge", "supersede", "archive", "reflect", "hold"])),
                changedAt: nullable(timestamp),
                basisMemoryIds: array(machineString),
                repeated: booleanValue,
                truncated: booleanValue,
              }),
            ),
            complete: booleanValue,
          }),
        }),
      ),
    }),
  }),
});
const decisionEmailQuerySchema = object({
  ...envelope("query", "decision.email.read"),
  payload: object({ messageId: gmailMessageId }),
});
const decisionEmailSnapshotSchema = object({
  ...envelope("snapshot", "decision.email.snapshot"),
  payload: object({
    messageId: gmailMessageId,
    mail: nullable(
      object({
        decisionId: machineString,
        threadId: boundedString(256),
        outcome: enumeration(["act", "know", "check", "ignore", "skipped"]),
        skipReason: nullable(enumeration(["category", "sensitive", "own_mail"])),
        processedAt: timestamp,
        rating: nullable(enumeration(["useful", "unneeded", "missed"])),
        decidedAt: nullable(timestamp),
        ruleIds: nullable(array(boundedString(256))),
        memoryIds: nullable(array(boundedString(256))),
        relatedMessages: nullable(integer(0)),
      }),
    ),
  }),
});
export const DECISION_STATS_SPANS = ["week", "four_weeks"] as const;
const spokenRatingSchema = enumeration(["useful", "unneeded"]);
const decisionSpokenQuerySchema = object({
  ...envelope("query", "decision.spoken.read"),
  payload: object({ messageId: machineString }),
});
const decisionSpokenSnapshotSchema = object({
  ...envelope("snapshot", "decision.spoken.snapshot"),
  payload: object({
    messageId: machineString,
    rating: nullable(spokenRatingSchema),
    decisions: array(
      object({
        decisionId: machineString,
        decidedAt: timestamp,
        pushed: booleanValue,
        reason: nullable(boundedString(1000)),
        cause: object({
          kind: boundedString(64),
          at: timestamp,
          summary: nullable(boundedString(4000)),
          memoryId: nullable(machineString),
        }),
      }),
    ),
  }),
});
const decisionSpokenRateCommandSchema = object({
  ...commandEnvelope("decision.spoken.rate"),
  payload: object({ messageId: machineString, rating: nullable(spokenRatingSchema) }),
});
const decisionStatsPeriodSchema = object({
  start: timestamp,
  end: timestamp,
  spoken: integer(0),
  rated: integer(0),
  useful: integer(0),
  unneeded: integer(0),
});
const decisionStatsRecallSchema = object({
  at: timestamp,
  correct: integer(0),
  asked: integer(0),
});
const decisionStatsQuerySchema = object({
  ...envelope("query", "decision.stats.read"),
  payload: object({ span: enumeration(DECISION_STATS_SPANS) }),
});
const decisionStatsSnapshotSchema = object({
  ...envelope("snapshot", "decision.stats.snapshot"),
  payload: object({
    span: enumeration(DECISION_STATS_SPANS),
    minimumSamples: integer(1),
    current: decisionStatsPeriodSchema,
    previous: decisionStatsPeriodSchema,
    recall: nullable(decisionStatsRecallSchema),
    previousRecall: nullable(decisionStatsRecallSchema),
    generatedAt: timestamp,
  }),
});
const memoryOverviewSnapshotSchema = object({
  ...envelope("snapshot", "memory.overview.snapshot"),
  payload: object({
    memories: array(
      object({
        memoryId: machineString,
        revision: integer(1),
        text: boundedString(2000),
        dataClassification: classificationSchema,
        inference: booleanValue,
        sourceThreadId: nullable(machineString),
        sourceMessageId: nullable(machineString),
        sourceRefs: array(boundedString(MEMORY_SOURCE_REF_MAX_LENGTH)),
        updatedAt: timestamp,
        supersededBy: nullable(machineString),
        validTo: nullable(boundedString(32)),
        tentative: booleanValue,
        category: enumeration(MEMORY_CATEGORY_NAMES),
        subCategory: nullable(memoryLabelSchema),
        status: enumeration(["active", "archived", "trashed"]),
        recordedAt: timestamp,
        lastUsedAt: nullable(timestamp),
        importBatchId: nullable(machineString),
        savedBy: nullable(boundedString(MCP_CONNECTION_NAME_CHARACTERS)),
        importance: integer(0, 1000),
        profilePin: nullable(enumeration(["on", "off"])),
        stance: nullable(boundedString(16)),
        history: array(
          object({
            historyId: integer(1),
            kind: enumeration(MEMORY_HISTORY_KIND_NAMES),
            text: boundedString(2000),
            stance: nullable(boundedString(16)),
            quote: nullable(boundedString(2000)),
            sourceThreadId: nullable(machineString),
            sourceDeleted: booleanValue,
            at: timestamp,
          }),
        ),
      }),
    ),
    changeBatches: array(
      object({
        batchId: machineString,
        kind: enumeration(MEMORY_CHANGE_BATCH_KIND_NAMES),
        finishedAt: timestamp,
        undone: booleanValue,
        because: nullable(
          object({
            text: nullable(boundedString(2000)),
            trashed: booleanValue,
          }),
        ),
        items: array(
          object({
            memoryId: machineString,
            action: enumeration(MEMORY_CHANGE_BATCH_ITEM_ACTIONS),
            text: nullable(boundedString(2000)),
            beforeText: nullable(boundedString(2000)),
            undone: booleanValue,
          }),
        ),
        rules: array(
          object({
            ruleId: machineString,
            action: enumeration(MEMORY_CHANGE_BATCH_RULE_ACTIONS),
            summary: boundedString(200),
            beforeSummary: nullable(boundedString(200)),
            undone: booleanValue,
          }),
        ),
      }),
    ),
    reminders: array(
      object({
        reminderId: machineString,
        text: boundedString(2000),
        dueAt: timestamp,
        remindAt: timestamp,
        sourceThreadId: nullable(machineString),
      }),
    ),
    upcoming: array(
      object({
        reminderId: machineString,
        memoryId: machineString,
        text: boundedString(2000),
        dueAt: timestamp,
        repeat: enumeration(["none", "yearly"]),
        sourceThreadId: nullable(machineString),
      }),
    ),
    cancelled: array(
      object({
        reminderId: machineString,
        text: boundedString(2000),
        dueAt: timestamp,
        repeat: enumeration(["none", "yearly"]),
      }),
    ),
    people: array(
      object({
        personId: machineString,
        name: memoryNameSchema,
        aliases: array(memoryNameSchema),
        relation: nullable(memoryLabelSchema),
        reverseRelation: nullable(memoryLabelSchema),
        links: array(object({ personId: machineString, relation: memoryLabelSchema })),
        memoryIds: array(machineString),
      }),
    ),
    personSuggestions: array(
      object({
        suggestionId: machineString,
        personId: machineString,
        candidateId: machineString,
        createdAt: timestamp,
      }),
    ),
    imports: array(
      object({
        batchId: machineString,
        source: enumeration(MEMORY_IMPORT_SOURCE_NAMES),
        itemCount: integer(1),
        createdAt: timestamp,
        undone: booleanValue,
      }),
    ),
    capturePaused: booleanValue,
    manualAddReady: booleanValue,
    lastViewedAt: nullable(timestamp),
    profileUsage: object({
      used: integer(0),
      limit: integer(1),
      pinned: integer(0),
      queued: array(machineString),
    }),
    profile: array(
      object({
        kind: enumeration(MEMORY_PROFILE_KINDS),
        lines: array(
          object({
            memoryId: machineString,
            text: boundedString(2000),
            updatedAt: timestamp,
          }),
        ),
      }),
    ),
    generatedAt: timestamp,
  }),
});
const memoryBatchUndoCommandSchema = object({
  ...commandEnvelope("memory.batch.undo"),
  payload: object({ batchId: machineString }),
});
const memoryReminderRespondCommandSchema = object({
  ...commandEnvelope("memory.reminder.respond"),
  payload: object({
    reminderId: machineString,
    action: enumeration(["dismiss", "snooze", "cancel", "restore"]),
  }),
});
const memoryReminderCreateCommandSchema = object({
  ...commandEnvelope("memory.reminder.create"),
  payload: object({
    contentRef: machineString,
    due: boundedString(16),
    repeat: enumeration(["none", "yearly"]),
  }),
});
export const OWNER_RULE_ACTIONS = ["undo", "confirm", "reconfirm"] as const;
export const RETIRED_OWNER_RULE_ACTIONS = ["ask_first", "allow_directly"] as const;
export const MEMORY_SEARCH_RESULT_KINDS = ["memory", "rule"] as const;
const memorySearchQuerySchema = object({
  ...envelope("query", "memory.search.read"),
  payload: object({ query: boundedString(500) }),
});
const memorySearchSnapshotSchema = object({
  ...envelope("snapshot", "memory.search.snapshot"),
  payload: object({
    query: boundedString(500),
    results: array(
      object({
        kind: enumeration(MEMORY_SEARCH_RESULT_KINDS),
        memoryId: machineString,
        text: boundedString(2000),
        category: enumeration(MEMORY_CATEGORY_NAMES),
        tentative: booleanValue,
        updatedAt: timestamp,
      }),
    ),
    generatedAt: timestamp,
  }),
});
const memoryRulesQuerySchema = object({
  ...envelope("query", "memory.rules.read"),
  payload: object({}),
});
const memoryRulesSnapshotSchema = object({
  ...envelope("snapshot", "memory.rules.snapshot"),
  payload: object({
    rules: array(
      object({
        ruleId: machineString,
        type: boundedString(64),
        summary: boundedString(200),
        status: enumeration(["active", "needs_review", "suspended"]),
        enforced: booleanValue,
        updatedAt: timestamp,
        quote: nullable(boundedString(500)),
        quoteSuperseded: booleanValue,
        quoteLatestMemoryId: nullable(machineString),
        sourceMemoryId: nullable(machineString),
        changes: integer(0),
        lastUsed: nullable(
          object({ at: timestamp, kind: machineString, decisionId: machineString }),
        ),
      }),
    ),
    allowances: array(
      object({
        allowanceId: machineString,
        allowFor: enumeration(APPROVAL_ALLOWANCE_SCOPES),
        title: boundedString(120),
        operation: machineString,
        recipients: array(boundedString(512)),
        threadId: nullable(machineString),
        threadTitle: nullable(boundedString(120)),
        expiresAt: nullable(timestamp),
        createdAt: timestamp,
      }),
    ),
    allowanceDays: integer(APPROVAL_ALLOWANCE_DAYS_MINIMUM, APPROVAL_ALLOWANCE_DAYS_MAXIMUM),
    generatedAt: timestamp,
  }),
});
const memoryRuleRespondCommandSchema = object({
  ...commandEnvelope("memory.rule.respond"),
  payload: object({
    target: machineString,
    action: enumeration([...OWNER_RULE_ACTIONS, ...RETIRED_OWNER_RULE_ACTIONS]),
  }),
});
export const MEMORY_REVIEW_REASONS = [
  "memory_edited",
  "memory_superseded",
  "memory_removed",
  "memory_restored",
  "memory_reclassified",
  "owner_reported",
] as const;
export const MEMORY_REVIEW_ACTIONS = ["dismiss"] as const;
const memoryReviewQuerySchema = object({
  ...envelope("query", "memory.review.read"),
  payload: object({}),
});
const memoryReviewSnapshotSchema = object({
  ...envelope("snapshot", "memory.review.snapshot"),
  payload: object({
    memories: array(
      object({
        memoryId: machineString,
        text: nullable(boundedString(200)),
        upstreamMemoryId: machineString,
        upstreamText: nullable(boundedString(200)),
        reason: enumeration(MEMORY_REVIEW_REASONS),
        depth: integer(1),
        truncated: booleanValue,
        flaggedAt: timestamp,
      }),
    ),
    agreement: object({
      handled: integer(0),
      agreed: integer(0),
      missed: integer(0),
      openMemories: integer(0),
    }),
    generatedAt: timestamp,
  }),
});
const memoryReviewRespondCommandSchema = object({
  ...commandEnvelope("memory.review.respond"),
  payload: object({
    target: machineString,
    action: enumeration(MEMORY_REVIEW_ACTIONS),
  }),
});
const memoryReviewReportMissedCommandSchema = object({
  ...commandEnvelope("memory.review.reportMissed"),
  payload: object({
    memoryId: machineString,
    upstreamMemoryId: machineString,
  }),
});
const memoryCreateCommandSchema = object({
  ...commandEnvelope("memory.create"),
  payload: object({
    contentRef: machineString,
    category: enumeration(MEMORY_CATEGORY_NAMES),
    subCategory: nullable(memoryLabelSchema),
    pinned: booleanValue,
  }),
});
const memoryCategorySetCommandSchema = object({
  ...commandEnvelope("memory.category.set"),
  payload: object({
    memoryId: machineString,
    expectedRevision: integer(0),
    category: enumeration(MEMORY_CATEGORY_NAMES),
  }),
});
const memorySettingsSetCommandSchema = object({
  ...commandEnvelope("memory.settings.set"),
  payload: object({ capturePaused: booleanValue }),
});
const memoryPageViewedCommandSchema = object({
  ...commandEnvelope("memory.page.viewed"),
  payload: object({}),
});
const memoryPersonRespondCommandSchema = object({
  ...commandEnvelope("memory.person.respond"),
  payload: object({ suggestionId: machineString, merge: booleanValue }),
});
const memoryImportItemsSchema = array(
  object({
    contentRef: machineString,
    category: enumeration(MEMORY_CATEGORY_NAMES),
    subCategory: nullable(memoryLabelSchema),
  }),
);
const memoryImportCommitCommandSchema = object({
  ...commandEnvelope("memory.import.commit"),
  payload: object({
    batchId: machineString,
    source: enumeration(MEMORY_IMPORT_SOURCE_NAMES),
    items: {
      parse(input, path = "$.payload.items") {
        const items = memoryImportItemsSchema.parse(input, path);
        if (items.length < 1 || items.length > 500)
          throw new ContractValidationError(path, "must hold 1 to 500 items");
        return items;
      },
    },
  }),
});
export const MEMORY_IMPORT_PASTE_TEXT_MAXIMUM = 50_000;
const memoryImportPasteCommandSchema = object({
  ...commandEnvelope("memory.import.paste"),
  payload: object({
    batchId: machineString,
    text: codePointString(MEMORY_IMPORT_PASTE_TEXT_MAXIMUM, { allowLineBreaks: true }),
  }),
});
const memoryImportUndoCommandSchema = object({
  ...commandEnvelope("memory.import.undo"),
  payload: object({ batchId: machineString }),
});
const memoryExternalRespondPayloadSchema = object({
  connectionId: machineString,
  through: integer(1),
  total: integer(1, MEMORY_EXTERNAL_RESPOND_MAXIMUM),
  keep: booleanValue,
  except: array(machineString),
});
const memoryExternalRespondCommandSchema = object({
  ...commandEnvelope("memory.external.respond"),
  payload: {
    parse(input, path = "$.payload") {
      const payload = memoryExternalRespondPayloadSchema.parse(input, path);
      if (new Set(payload.except).size !== payload.except.length)
        throw new ContractValidationError(`${path}.except`, "must not repeat a proposal");
      if (payload.except.length > 0 && !payload.keep)
        throw new ContractValidationError(`${path}.except`, "only a kept batch can leave some out");
      if (payload.except.length >= payload.total)
        throw new ContractValidationError(`${path}.except`, "must leave at least one to keep");
      return payload;
    },
  },
});
const memoryExternalUndoCommandSchema = object({
  ...commandEnvelope("memory.external.undo"),
  payload: object({ batchId: machineString, askAgain: booleanValue }),
});
const memoryMcpSyncProjectDecideCommandSchema = object({
  ...commandEnvelope("memory.mcpSync.projectDecide"),
  payload: object({
    connectionId: machineString,
    projectId: machineString,
    approve: booleanValue,
  }),
});
const memoryMcpSyncAttentionResolveCommandSchema = object({
  ...commandEnvelope("memory.mcpSync.attentionResolve"),
  payload: object({
    attentionId: machineString,
    decision: enumeration(["release", "keep"]),
  }),
});

const memoryMutationPayloadSchema = object({
  memoryId: machineString,
  action: enumeration([
    "correct",
    "archive",
    "delete",
    "restore",
    "confirm",
    "recover",
    "pin",
    "unpin",
    "restore_version",
  ]),
  expectedRevision: integer(0),
  contentRef: nullable(machineString),
  historyId: nullable(integer(1)),
});

export const mutateMemoryCommandSchema = object({
  ...commandEnvelope("memory.mutate"),
  payload: {
    parse(input, path = "$.payload") {
      const payload = memoryMutationPayloadSchema.parse(input, path);
      if (
        (payload.action === "correct" && payload.contentRef === null) ||
        (payload.action !== "correct" && payload.contentRef !== null)
      ) {
        throw new ContractValidationError(
          `${path}.contentRef`,
          "must be present only for a correction",
        );
      }
      if ((payload.action === "restore_version") !== (payload.historyId !== null)) {
        throw new ContractValidationError(
          `${path}.historyId`,
          "must be present only for restoring a version",
        );
      }
      return payload;
    },
  },
});

export const revokeGrantCommandSchema = object({
  ...commandEnvelope("grant.revoke"),
  payload: object({
    grantId: machineString,
    expectedRevision: integer(1),
    reasonCode: machineString,
  }),
});

export const reviewCapabilityCommandSchema = object({
  ...commandEnvelope("capability.review"),
  payload: object({ capabilityRef: machineString, expectedRevision: integer(1) }),
});

export const approveCapabilityInstallationCommandSchema = object({
  ...commandEnvelope("capability.install.approve"),
  payload: object({
    capabilityRef: machineString,
    expectedRevision: integer(1),
    approvalRef: machineString,
  }),
});

const capabilityUpdateResponsePayloadSchema = object({
  capabilityRef: machineString,
  expectedRevision: integer(1),
  decision: enumeration(["approved", "denied"]),
  approvalRef: nullable(machineString),
});

export const respondCapabilityUpdateCommandSchema = object({
  ...commandEnvelope("capability.update.respond"),
  payload: {
    parse(input, path = "$.payload") {
      const payload = capabilityUpdateResponsePayloadSchema.parse(input, path);
      if ((payload.decision === "approved") !== (payload.approvalRef !== null)) {
        throw new ContractValidationError(
          `${path}.approvalRef`,
          "must be present exactly when the update is approved",
        );
      }
      return payload;
    },
  },
});

export const disableCapabilityCommandSchema = object({
  ...commandEnvelope("capability.disable"),
  payload: object({
    capabilityRef: machineString,
    expectedRevision: integer(1),
    reasonCode: machineString,
    recentAuthenticationRef: nullable(machineString),
  }),
});

export const rollbackCapabilityCommandSchema = object({
  ...commandEnvelope("capability.rollback"),
  payload: object({
    capabilityRef: machineString,
    expectedRevision: integer(1),
    reasonCode: machineString,
    recentAuthenticationRef: nullable(machineString),
  }),
});

const pagePayload = {
  afterCursor: nullable(machineString),
  limit: integer(1, 500),
} as const;

export const listThreadsQuerySchema = object({
  ...envelope("query", "thread.list"),
  payload: object(pagePayload),
});

export const listApprovalsQuerySchema = object({
  ...envelope("query", "approval.list"),
  payload: object({
    status: nullable(enumeration(["pending", "approved", "denied", "expired"])),
    ...pagePayload,
  }),
});

export const approvalDetailQuerySchema = object({
  ...envelope("query", "approval.detail"),
  payload: object({ approvalRequestId: machineString }),
});

export const capabilityListQuerySchema = object({
  ...envelope("query", "capability.list"),
  payload: object({
    lifecycle: nullable(
      enumeration([
        "discovered",
        "review_required",
        "installation_proposed",
        "installation_approved",
        "active",
        "update_proposed",
        "update_approved",
        "disabled",
        "revoked",
        "uninstalled",
      ]),
    ),
    ...pagePayload,
  }),
});

export const capabilityDetailQuerySchema = object({
  ...envelope("query", "capability.detail"),
  payload: object({ capabilityRef: machineString }),
});

export const grantListQuerySchema = object({
  ...envelope("query", "grant.list"),
  payload: object({ includeRevoked: booleanValue, ...pagePayload }),
});

export const grantDetailQuerySchema = object({
  ...envelope("query", "grant.detail"),
  payload: object({ grantId: machineString }),
});

export const collectionSnapshotSchema = object({
  ...envelope("snapshot", "collection.snapshot"),
  payload: object({
    category: enumeration([
      "threads",
      "messages",
      "approvals",
      "tasks",
      "inbox",
      "memories",
      "trace",
      "sessions",
      "devices",
      "capabilities",
      "grants",
      "workspaces",
      "suggestions",
      "improvements",
      "delegations",
    ]),
    itemRefs: array(machineString),
    nextCursor: nullable(machineString),
    snapshotRef: machineString,
    generatedAt: timestamp,
  }),
});

const frequencySnapshotSchema = object({
  count: integer(1),
  intervalMs: nullable(integer(1)),
});

const approvalDisplayText = (maximum: number): Schema<string> => ({
  parse(input, path = "$") {
    if (
      typeof input !== "string" ||
      input.length === 0 ||
      [...input].length > maximum ||
      [...input].some((character) => {
        const code = character.charCodeAt(0);
        return (code < 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d) || code === 0x7f;
      })
    )
      throw new ContractValidationError(
        path,
        `expected a 1-${maximum} character string without control characters other than tab, newline and carriage return`,
      );
    return input;
  },
});

export const APPROVAL_DISPLAY_BODY_MAX_CHARACTERS = 20_001;
export const APPROVAL_DISPLAY_TITLE_MAX_CHARACTERS = 301;
export const APPROVAL_PAGE_URL_MAX_CHARACTERS = 500;
export const APPROVAL_CARD_LABEL_MAX_CHARACTERS = 40;
export const APPROVAL_CARD_TEXT_MAX_CHARACTERS = 4001;

const approvalDisplaySchema = object({
  displayTitle: nullable(approvalDisplayText(APPROVAL_DISPLAY_TITLE_MAX_CHARACTERS)),
  bodyPreview: nullable(approvalDisplayText(APPROVAL_DISPLAY_BODY_MAX_CHARACTERS)),
  askedBecause: object({
    kind: enumeration(["rule", "no_rule_allows"]),
    ruleId: nullable(machineString),
    ruleText: nullable(approvalDisplayText(2001)),
  }),
  origin: nullable(
    object({
      threadId: machineString,
      threadTitle: nullable(approvalDisplayText(121)),
      task: nullable(approvalDisplayText(129)),
      subthread: nullable(approvalDisplayText(21)),
      chatApp: nullable(approvalDisplayText(64)),
    }),
  ),
  card: nullable(
    object({
      rows: array(
        object({
          label: boundedString(APPROVAL_CARD_LABEL_MAX_CHARACTERS),
          value: approvalDisplayText(APPROVAL_CARD_TEXT_MAX_CHARACTERS),
        }),
      ),
      warnings: array(approvalDisplayText(APPROVAL_CARD_TEXT_MAX_CHARACTERS)),
      fields: array(
        object({
          label: approvalDisplayText(APPROVAL_CARD_TEXT_MAX_CHARACTERS),
          value: approvalDisplayText(APPROVAL_CARD_TEXT_MAX_CHARACTERS),
        }),
      ),
      confirm: boundedString(20),
      decline: boundedString(20),
      newLogin: nullable(object({ name: boundedString(253), username: approvalDisplayText(320) })),
    }),
  ),
  handOver: nullable(
    object({
      browser: enumeration(["owner", "public"]),
      spot: nullable(boundedString(16)),
      signIn: nullable(
        object({
          host: boundedString(253),
          fields: array(enumeration(["username", "password"])),
        }),
      ),
    }),
  ),
  purchase: nullable(approvalPurchaseSchema),
  macChrome: nullable(
    object({
      state: enumeration(["connected", "away"]),
      site: boundedString(253),
      url: boundedString(APPROVAL_PAGE_URL_MAX_CHARACTERS),
    }),
  ),
});

export const approvalSnapshotSchema = object({
  ...envelope("snapshot", "approval.snapshot"),
  payload: object({
    approvalRequestId: machineString,
    revision: integer(1),
    status: enumeration(["pending", "approved", "denied", "expired"]),
    deliveryState: enumeration(["deliverable", "queued_no_ui"]),
    semanticSnapshotHash: machineString,
    finalRisk: riskSchema,
    recentAuthenticationRequired: booleanValue,
    recentAuthenticationRef: nullable(machineString),
    requestedAt: timestamp,
    expiresAt: timestamp,
    decidedAt: nullable(timestamp),
    grantId: nullable(machineString),
    display: nullable(approvalDisplaySchema),
    intent: object({
      intentId: machineString,
      threadId: machineString,
      runId: machineString,
      actionKind: enumeration([
        "READ",
        "CREATE_OR_UPDATE",
        "DELETE",
        "COMMUNICATE",
        "PURCHASE_OR_FUNDS",
        "CREDENTIAL_OR_ACCESS",
        "PRODUCTION_OR_RECOVERY",
        "PUBLICATION",
        "LEGAL_COMMITMENT",
        "PHYSICAL_SAFETY",
        "INSTALL_OR_EXECUTE_CODE",
      ]),
      capabilityRef: machineString,
      capabilityVersion: machineString,
      operation: machineString,
      targetRefs: array(boundedString()),
      resourceRefs: array(boundedString()),
      dataClassification: classificationSchema,
      disclosure: enumeration(["none", "same_owner", "named_recipients", "public"]),
      recipientRefs: array(boundedString(512)),
      sideEffect: enumeration(["none", "reversible", "irreversible"]),
      estimatedCostMicros: integer(0),
      frequency: frequencySnapshotSchema,
      credentialOrAccessChange: booleanValue,
      reversible: booleanValue,
      idempotencyKey: machineString,
      deterministicFactCodes: array(machineString),
      modelReasonCode: machineString,
      requestedAt: timestamp,
      expiresAt: timestamp,
    }),
    trueResultRef: nullable(machineString),
    generatedAt: timestamp,
  }),
});

const runtimeQualificationSnapshotSchema = object({
  platform: enumeration(["darwin", "linux", "other"]),
  runtimeIdentity: boundedString(512),
  productionSuitable: booleanValue,
  reasonCodes: array(machineString),
  checkedAt: timestamp,
});

const updateAssessmentSnapshotSchema = object({
  fromVersion: machineString,
  toVersion: machineString,
  disposition: enumeration(["automatic", "approval_required"]),
  risk: riskSchema,
  sourceIdentityChanged: booleanValue,
  integrityChanged: booleanValue,
  semanticMajorChanged: booleanValue,
  runtimeKindChanged: booleanValue,
  executableIdentityChanged: booleanValue,
  executableCodeChanged: booleanValue,
  expansions: array(boundedString(512)),
  contractions: array(boundedString(512)),
  compatibilityPreserved: booleanValue,
  reasonCodes: array(machineString),
});

export const capabilitySnapshotSchema = object({
  ...envelope("snapshot", "capability.snapshot"),
  payload: object({
    capabilityRef: machineString,
    revision: integer(1),
    lifecycle: enumeration([
      "discovered",
      "review_required",
      "installation_proposed",
      "installation_approved",
      "active",
      "update_proposed",
      "update_approved",
      "disabled",
      "revoked",
      "uninstalled",
    ]),
    displayName: boundedString(512),
    sourceType: enumeration([
      "builtin",
      "tool",
      "skill",
      "package",
      "mcp",
      "program",
      "remote_api",
      "adapter",
    ]),
    sourceLocator: boundedString(),
    sourceIdentity: boundedString(512),
    version: machineString,
    integrity: machineString,
    signatureStatus: enumeration(["verified", "not_applicable", "invalid", "unknown"]),
    signerRef: nullable(machineString),
    operations: array(machineString),
    permissionRefs: array(machineString),
    dataClassifications: array(classificationSchema),
    networkScopes: array(boundedString(512)),
    filesystemScopes: array(boundedString(2048)),
    secretRefs: array(machineString),
    isolation: enumeration(["trusted_process", "worker", "sandbox", "remote"]),
    currency: boundedString(16),
    maxMicrosPerInvocation: integer(0),
    healthStatus: enumeration(["healthy", "degraded", "unhealthy", "unknown"]),
    healthCheckedAt: nullable(timestamp),
    reviewedBy: nullable(machineString),
    reviewedAt: nullable(timestamp),
    approvalRefs: array(machineString),
    dependencyTaskRefs: array(machineString),
    runtimeQualification: nullable(runtimeQualificationSnapshotSchema),
    pendingVersion: nullable(machineString),
    updateAssessment: nullable(updateAssessmentSnapshotSchema),
    rollbackVersion: nullable(machineString),
    rollbackAvailable: booleanValue,
    lastInvalidation: nullable(
      object({
        lifecycle: enumeration(["disabled"]),
        cancelledScheduledJobs: integer(0),
        occurredAt: timestamp,
      }),
    ),
    lastTransition: nullable(
      object({
        fromVersion: machineString,
        toVersion: machineString,
        outcome: enumeration(["activated", "rolled_back", "rejected"]),
        occurredAt: timestamp,
        externalEffectsRolledBack: literal(false),
        productStateRolledBack: literal(false),
      }),
    ),
    generatedAt: timestamp,
  }),
});

const grantDetailLinesSchema = array(boundedString(300));
const grantDetailSchema = object({
  "zh-CN": grantDetailLinesSchema,
  en: grantDetailLinesSchema,
  ja: grantDetailLinesSchema,
});

export const grantSnapshotSchema = object({
  ...envelope("snapshot", "grant.snapshot"),
  payload: object({
    grantId: machineString,
    revision: integer(1),
    kind: enumeration(["one_time", "long_term"]),
    status: enumeration(["active", "exhausted", "expired", "revoked"]),
    capabilityRef: machineString,
    capabilityVersion: machineString,
    operations: array(machineString),
    exactResourceRef: nullable(boundedString()),
    resourceIdentities: array(boundedString()),
    resourcePrefixes: array(boundedString()),
    maxDataClassification: classificationSchema,
    disclosure: enumeration(["none", "same_owner", "named_recipients", "public"]),
    sideEffects: array(enumeration(["none", "reversible", "irreversible"])),
    recipientRefs: array(boundedString(512)),
    maxCostMicrosPerUse: integer(0),
    maxFrequency: frequencySnapshotSchema,
    validFrom: timestamp,
    expiresAt: timestamp,
    uses: integer(0),
    maxUses: integer(1),
    spentCostMicros: integer(0),
    maxTotalCostMicros: integer(0),
    sourceApprovalRequestId: machineString,
    revokedAt: nullable(timestamp),
    revocationReasonCode: nullable(machineString),
    affectedTaskRefs: array(machineString),
    label: nullable(approvalDisplayText(301)),
    detail: grantDetailSchema,
    generatedAt: timestamp,
  }),
});

export const streamEventV2Schema = object({
  ...envelope("event", "stream.event"),
  payload: object({
    cursor: machineString,
    retentionStartCursor: machineString,
    eventId: machineString,
    scopeKind: enumeration(["agent", "thread", "run", "job", "inbox", "memory", "identity"]),
    scopeId: machineString,
    sequence: integer(1),
    occurredAt: timestamp,
    eventType: machineString,
    payloadRef: nullable(machineString),
  }),
});

const schemasByType = {
  "thread.message.submit": submitThreadMessageCommandSchema,
  "approval.respond": respondApprovalV2CommandSchema,
  "approval.allowance.set": approvalAllowanceSetCommandSchema,
  "approval.allowance.days.set": approvalAllowanceDaysSetCommandSchema,
  "approval.allowance.revoke": approvalAllowanceRevokeCommandSchema,
  "search.authorization.set": searchAuthorizationCommandSchema,
  "search.authorization.read": searchAuthorizationQuerySchema,
  "search.authorization.snapshot": searchAuthorizationSnapshotSchema,
  "push.kind.set": pushKindCommandSchema,
  "push.status.read": pushStatusQuerySchema,
  "push.status.snapshot": pushStatusSnapshotSchema,
  "proactive.overview.read": proactiveOverviewQuerySchema,
  "proactive.overview.snapshot": proactiveOverviewSnapshotSchema,
  "proactive.settings.set": proactiveSettingsSetCommandSchema,
  "proactive.pause": proactivePauseCommandSchema,
  "proactive.insight.respond": proactiveInsightRespondCommandSchema,
  "proactive.decision.rate": proactiveDecisionRateCommandSchema,
  "proactive.audit.respond": proactiveAuditRespondCommandSchema,
  "proactive.review.read": proactiveReviewQuerySchema,
  "proactive.review.snapshot": proactiveReviewSnapshotSchema,
  "proactive.review.rate": proactiveReviewRateCommandSchema,
  "proactive.review.checkup": proactiveReviewCheckupCommandSchema,
  "proactive.source.manage": proactiveSourceManageCommandSchema,
  "proactive.account.disconnect": proactiveAccountDisconnectCommandSchema,
  "proactive.account.set_default": proactiveAccountSetDefaultCommandSchema,
  "proactive.sources.read": proactiveSourcesQuerySchema,
  "proactive.sources.snapshot": proactiveSourcesSnapshotSchema,
  "proactive.source.settings.set": proactiveSourceSettingsSetCommandSchema,
  "proactive.source.switch_off": proactiveSourceSwitchOffCommandSchema,
  "owner.preferences.read": ownerPreferencesQuerySchema,
  "owner.preferences.snapshot": ownerPreferencesSnapshotSchema,
  "owner.preferences.set": ownerPreferencesSetCommandSchema,
  "quiet_hours.read": quietHoursQuerySchema,
  "quiet_hours.snapshot": quietHoursSnapshotSchema,
  "quiet_hours.set": quietHoursSetCommandSchema,
  "device.list.read": deviceListQuerySchema,
  "device.list.snapshot": deviceListSnapshotSchema,
  "device.rename": deviceRenameCommandSchema,
  "device.revoke": deviceRevokeCommandSchema,
  "device.abilities.read": deviceAbilitiesQuerySchema,
  "device.abilities.snapshot": deviceAbilitiesSnapshotSchema,
  "device.ability.set": deviceAbilitySetCommandSchema,
  "perception.status.read": perceptionStatusQuerySchema,
  "perception.status.snapshot": perceptionStatusSnapshotSchema,
  "perception.day.read": perceptionDayQuerySchema,
  "perception.day.snapshot": perceptionDaySnapshotSchema,
  "perception.episode.read": perceptionEpisodeQuerySchema,
  "perception.episode.snapshot": perceptionEpisodeSnapshotSchema,
  "perception.usage.read": perceptionUsageQuerySchema,
  "perception.usage.snapshot": perceptionUsageSnapshotSchema,
  "perception.health.read": perceptionHealthQuerySchema,
  "perception.health.snapshot": perceptionHealthSnapshotSchema,
  "perception.places.read": perceptionPlacesQuerySchema,
  "perception.places.snapshot": perceptionPlacesSnapshotSchema,
  "perception.place_days.read": perceptionPlaceDaysQuerySchema,
  "perception.place_days.snapshot": perceptionPlaceDaysSnapshotSchema,
  "perception.place.name": perceptionPlaceNameCommandSchema,
  "perception.settings.change": perceptionSettingsChangeCommandSchema,
  "perception.deletion.plan": perceptionDeletionPlanQuerySchema,
  "perception.deletion.read": perceptionDeletionReadQuerySchema,
  "perception.deletion.snapshot": perceptionDeletionSnapshotSchema,
  "perception.records.delete": perceptionRecordsDeleteCommandSchema,
  "timers.read": timersQuerySchema,
  "timers.snapshot": timersSnapshotSchema,
  "timers.change": timersChangeCommandSchema,
  "mailbox.read": mailboxQuerySchema,
  "mailbox.snapshot": mailboxSnapshotSchema,
  "mailbox.mails.read": mailboxMailsQuerySchema,
  "mailbox.mails.snapshot": mailboxMailsSnapshotSchema,
  "mailbox.mail.read": mailboxMailQuerySchema,
  "mailbox.mail.snapshot": mailboxMailSnapshotSchema,
  "mailbox.change": mailboxChangeCommandSchema,
  "mailbox.signature.change": mailboxSignatureChangeCommandSchema,
  "mailbox.address.change": mailboxAddressChangeCommandSchema,
  "actions.read": actionsQuerySchema,
  "actions.snapshot": actionsSnapshotSchema,
  "actions.change": actionsChangeCommandSchema,
  "actions.hold.set": actionsHoldSetCommandSchema,
  "skills.read": skillsQuerySchema,
  "skills.snapshot": skillsSnapshotSchema,
  "skills.detail.read": skillsDetailQuerySchema,
  "skills.detail.snapshot": skillsDetailSnapshotSchema,
  "skills.diff.read": skillsDiffQuerySchema,
  "skills.diff.snapshot": skillsDiffSnapshotSchema,
  "skills.export.read": skillsExportQuerySchema,
  "skills.export.snapshot": skillsExportSnapshotSchema,
  "skills.trial.read": skillsTrialQuerySchema,
  "skills.trial.snapshot": skillsTrialSnapshotSchema,
  "skills.change": skillsChangeCommandSchema,
  "skills.import.read": skillsImportQuerySchema,
  "skills.import.snapshot": skillsImportSnapshotSchema,
  "skills.import": skillsImportCommandSchema,
  "skills.package.change": skillsPackageChangeCommandSchema,
  "server.status.read": serverStatusQuerySchema,
  "server.status.snapshot": serverStatusSnapshotSchema,
  "developer.screen.read": developerScreenQuerySchema,
  "app.report.submit": appReportSubmitCommandSchema,
  "app.scroll.submit": appScrollSubmitCommandSchema,
  "app.diagnostic.submit": appDiagnosticSubmitCommandSchema,
  "developer.screen.snapshot": developerScreenSnapshotSchema,
  "home.read": homeQuerySchema,
  "home.snapshot": homeSnapshotSchema,
  "search.ask.read": searchAskQuerySchema,
  "search.ask.snapshot": searchAskSnapshotSchema,
  "data.export.start": dataExportStartCommandSchema,
  "data.export.cancel": dataExportCancelCommandSchema,
  "data.export.status.read": dataExportStatusQuerySchema,
  "data.export.status.snapshot": dataExportStatusSnapshotSchema,
  "chat.deletion.days.read": chatDeletionDaysQuerySchema,
  "chat.deletion.days.snapshot": chatDeletionDaysSnapshotSchema,
  "chat.deletion.preview.read": chatDeletionPreviewQuerySchema,
  "chat.deletion.preview.snapshot": chatDeletionPreviewSnapshotSchema,
  "chat.deletion.mentions.read": chatDeletionMentionsQuerySchema,
  "chat.deletion.mentions.snapshot": chatDeletionMentionsSnapshotSchema,
  "chat.deletion.trash.read": chatDeletionTrashQuerySchema,
  "chat.deletion.trash.snapshot": chatDeletionTrashSnapshotSchema,
  "chat.deletion.delete": chatDeletionDeleteCommandSchema,
  "chat.deletion.restore": chatDeletionRestoreCommandSchema,
  "chat.deletion.purge": chatDeletionPurgeCommandSchema,
  "files.list.read": filesListQuerySchema,
  "files.section.read": filesSectionQuerySchema,
  "files.list.snapshot": filesListSnapshotSchema,
  "files.section.snapshot": filesSectionSnapshotSchema,
  "files.versions.read": filesVersionsQuerySchema,
  "files.versions.snapshot": filesVersionsSnapshotSchema,
  "files.diff.read": filesDiffQuerySchema,
  "files.diff.snapshot": filesDiffSnapshotSchema,
  "files.held.read": filesHeldQuerySchema,
  "files.held.snapshot": filesHeldSnapshotSchema,
  "projects.list.read": projectsListQuerySchema,
  "projects.list.snapshot": projectsListSnapshotSchema,
  "projects.page.read": projectsPageQuerySchema,
  "projects.page.snapshot": projectsPageSnapshotSchema,
  "projects.check.read": projectsCheckQuerySchema,
  "projects.check.snapshot": projectsCheckSnapshotSchema,
  "projects.changes.read": projectsChangesQuerySchema,
  "projects.changes.snapshot": projectsChangesSnapshotSchema,
  "projects.files.read": projectsFilesQuerySchema,
  "projects.files.snapshot": projectsFilesSnapshotSchema,
  "projects.output.read": projectsOutputQuerySchema,
  "projects.output.snapshot": projectsOutputSnapshotSchema,
  "projects.line.read": projectsLineQuerySchema,
  "projects.line.snapshot": projectsLineSnapshotSchema,
  "projects.line.changes.read": projectsLineChangesQuerySchema,
  "projects.line.changes.snapshot": projectsLineChangesSnapshotSchema,
  "projects.line.output.read": projectsLineOutputQuerySchema,
  "projects.line.output.snapshot": projectsLineOutputSnapshotSchema,
  "projects.github.read": projectsGithubQuerySchema,
  "projects.github.snapshot": projectsGithubSnapshotSchema,
  "projects.merge": projectsMergeCommandSchema,
  "projects.auto_merge.set": projectsAutoMergeCommandSchema,
  "login.devices.read": loginDevicesQuerySchema,
  "login.devices.snapshot": loginDevicesSnapshotSchema,
  "login.device.revoke": loginDeviceRevokeCommandSchema,
  "mcp.connections.read": mcpConnectionsQuerySchema,
  "mcp.connections.snapshot": mcpConnectionsSnapshotSchema,
  "mcp.connection.change": mcpConnectionChangeCommandSchema,
  "mcp.connection.memories.read": mcpConnectionMemoriesQuerySchema,
  "mcp.connection.memories.snapshot": mcpConnectionMemoriesSnapshotSchema,
  "waiting.read": waitingQuerySchema,
  "waiting.snapshot": waitingSnapshotSchema,
  "waiting.agent.read": waitingAgentQuerySchema,
  "waiting.agent.snapshot": waitingAgentSnapshotSchema,
  "waiting.handled.read": waitingHandledQuerySchema,
  "waiting.handled.snapshot": waitingHandledSnapshotSchema,
  "waiting.batch.read": waitingBatchQuerySchema,
  "waiting.batch.snapshot": waitingBatchSnapshotSchema,
  "mcp.grants.read": mcpGrantsQuerySchema,
  "mcp.grants.snapshot": mcpGrantsSnapshotSchema,
  "mcp.grant.approve": mcpGrantApproveCommandSchema,
  "mcp.grant.deny": mcpGrantDenyCommandSchema,
  "login.devices.revoke_others": loginDevicesRevokeOthersCommandSchema,
  "sensitive.interceptions.read": sensitiveInterceptionsQuerySchema,
  "sensitive.interceptions.snapshot": sensitiveInterceptionsSnapshotSchema,
  "sensitive.interceptions.clear": sensitiveInterceptionsClearCommandSchema,
  "memory.overview.read": memoryOverviewQuerySchema,
  "memory.overview.snapshot": memoryOverviewSnapshotSchema,
  "memory.basis.read": memoryBasisQuerySchema,
  "memory.basis.snapshot": memoryBasisSnapshotSchema,
  "memory.classify.read": memoryClassifyQuerySchema,
  "memory.classify.snapshot": memoryClassifySnapshotSchema,
  "memory.import.duplicates.read": memoryImportDuplicatesQuerySchema,
  "memory.import.duplicates.snapshot": memoryImportDuplicatesSnapshotSchema,
  "memory.import.preview.read": memoryImportPreviewQuerySchema,
  "memory.import.preview.snapshot": memoryImportPreviewSnapshotSchema,
  "decision.chain.read": decisionChainQuerySchema,
  "decision.chain.snapshot": decisionChainSnapshotSchema,
  "decision.email.read": decisionEmailQuerySchema,
  "decision.email.snapshot": decisionEmailSnapshotSchema,
  "decision.spoken.read": decisionSpokenQuerySchema,
  "decision.spoken.snapshot": decisionSpokenSnapshotSchema,
  "decision.spoken.rate": decisionSpokenRateCommandSchema,
  "decision.stats.read": decisionStatsQuerySchema,
  "decision.stats.snapshot": decisionStatsSnapshotSchema,
  "memory.batch.undo": memoryBatchUndoCommandSchema,
  "memory.reminder.respond": memoryReminderRespondCommandSchema,
  "memory.reminder.create": memoryReminderCreateCommandSchema,
  "memory.rules.read": memoryRulesQuerySchema,
  "memory.rules.snapshot": memoryRulesSnapshotSchema,
  "memory.search.read": memorySearchQuerySchema,
  "memory.search.snapshot": memorySearchSnapshotSchema,
  "memory.rule.respond": memoryRuleRespondCommandSchema,
  "memory.review.read": memoryReviewQuerySchema,
  "memory.review.snapshot": memoryReviewSnapshotSchema,
  "memory.review.respond": memoryReviewRespondCommandSchema,
  "memory.review.reportMissed": memoryReviewReportMissedCommandSchema,
  "memory.create": memoryCreateCommandSchema,
  "memory.category.set": memoryCategorySetCommandSchema,
  "memory.settings.set": memorySettingsSetCommandSchema,
  "memory.page.viewed": memoryPageViewedCommandSchema,
  "memory.person.respond": memoryPersonRespondCommandSchema,
  "memory.import.commit": memoryImportCommitCommandSchema,
  "memory.import.paste": memoryImportPasteCommandSchema,
  "memory.import.undo": memoryImportUndoCommandSchema,
  "memory.external.respond": memoryExternalRespondCommandSchema,
  "memory.external.undo": memoryExternalUndoCommandSchema,
  "memory.mcpSync.projectDecide": memoryMcpSyncProjectDecideCommandSchema,
  "memory.mcpSync.attentionResolve": memoryMcpSyncAttentionResolveCommandSchema,
  "memory.mutate": mutateMemoryCommandSchema,
  "grant.revoke": revokeGrantCommandSchema,
  "capability.review": reviewCapabilityCommandSchema,
  "capability.install.approve": approveCapabilityInstallationCommandSchema,
  "capability.update.respond": respondCapabilityUpdateCommandSchema,
  "capability.disable": disableCapabilityCommandSchema,
  "capability.rollback": rollbackCapabilityCommandSchema,
  "thread.list": listThreadsQuerySchema,
  "approval.list": listApprovalsQuerySchema,
  "approval.detail": approvalDetailQuerySchema,
  "capability.list": capabilityListQuerySchema,
  "capability.detail": capabilityDetailQuerySchema,
  "grant.list": grantListQuerySchema,
  "grant.detail": grantDetailQuerySchema,
  "collection.snapshot": collectionSnapshotSchema,
  "approval.snapshot": approvalSnapshotSchema,
  "capability.snapshot": capabilitySnapshotSchema,
  "grant.snapshot": grantSnapshotSchema,
  "stream.event": streamEventV2Schema,
} as const satisfies Record<GatewayV2MessageType, Schema<unknown>>;

type SchemaByType = typeof schemasByType;

export type GatewayV2Message = InferSchema<SchemaByType[keyof SchemaByType]>;
export type GatewayV2Command = Extract<GatewayV2Message, { kind: "command" }>;
export type GatewayV2Query = Extract<GatewayV2Message, { kind: "query" }>;
export type GatewayV2Snapshot = Extract<GatewayV2Message, { kind: "snapshot" }>;
export type GatewayV2Event = Extract<GatewayV2Message, { kind: "event" }>;

function readType(input: unknown): GatewayV2MessageType {
  if (input === null || typeof input !== "object" || Array.isArray(input)) {
    throw new ContractValidationError("$", "expected a Gateway v2 message object");
  }
  return enumeration(GATEWAY_V2_MESSAGE_TYPES).parse(
    (input as { readonly type?: unknown }).type,
    "$.type",
  );
}

function parseGatewayV2Message(input: unknown): GatewayV2Message {
  const parsed = schemasByType[readType(input)].parse(input, "$") as GatewayV2Message;
  if (
    parsed.kind === "command" &&
    (parsed.risk === "high" || parsed.risk === "critical") &&
    parsed.authorizationRef === null
  ) {
    throw new ContractValidationError(
      "$.authorizationRef",
      "high and critical risk commands require an authorization reference",
    );
  }
  return parsed;
}

export const gatewayV2MessageSchema = Object.freeze({
  schemaVersion: GATEWAY_V2_SCHEMA_VERSION,
  parse(input: unknown): GatewayV2Message {
    return parseGatewayV2Message(input);
  },
  parseJson(json: string): GatewayV2Message {
    return parseJson({ parse: parseGatewayV2Message }, json);
  },
  serialize(message: GatewayV2Message): string {
    return JSON.stringify(parseGatewayV2Message(message));
  },
});

export function gatewayV2PayloadSchema(type: string): Schema<unknown> | undefined {
  if (!Object.hasOwn(schemasByType, type)) return undefined;
  const schema = schemasByType[type as keyof SchemaByType] as Schema<unknown> & {
    readonly shape?: { readonly payload?: Schema<unknown> };
  };
  return schema.shape?.payload;
}
