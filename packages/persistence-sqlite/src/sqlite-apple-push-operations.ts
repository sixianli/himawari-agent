import type {
  PairedDeviceScope,
  PushAttempt,
  PushAttemptStatus,
  PushOutboxItem,
} from "@himawari-agent/application";
import {
  APPLE_PUSH_ACTIVITY_REF_PATTERN,
  APPLE_PUSH_CONFIGURATION_BOUNDS,
  APPLE_PUSH_ENVIRONMENTS,
  APPLE_PUSH_TOKEN_PATTERN,
  APPLE_PUSH_TOPIC_PATTERN,
  APPLE_PUSH_TYPES,
  type ApplePushActivityRun,
  type ApplePushDue,
  type ApplePushRegistration,
  type ApplePushStorePort,
  type BackgroundWorkActivityRegistration,
  NOTIFICATION_ACTIONS,
  type NotificationAction,
  type NotificationActionToken,
  type NotificationActionTokenResult,
  type PhoneCallActivityRegistration,
} from "@himawari-agent/application/apple-push";
import type Database from "better-sqlite3";
import type { SqliteApplicationFailure } from "./sqlite-durable-operations.js";

type Input<TName extends keyof ApplePushStorePort> = Parameters<ApplePushStorePort[TName]>[0];

const registrationColumns = `r.id, r.owner_id AS ownerId, r.agent_id AS agentId,
  r.device_id AS deviceId, r.push_type AS pushType, r.activity_ref AS activityRef, r.token,
  r.environment, r.topic, r.locale, r.status, r.failure_code AS failureCode,
  r.created_at AS createdAt, r.updated_at AS updatedAt, r.last_delivered_at AS lastDeliveredAt`;

const backgroundColumns = `b.id, b.owner_id AS ownerId, b.agent_id AS agentId,
  b.device_id AS deviceId, b.subthread_id AS subthreadId, b.token, b.environment, b.topic,
  b.locale, b.started_at AS startedAt, b.state_digest AS stateDigest, b.pushed_at AS pushedAt,
  b.created_at AS createdAt, b.updated_at AS updatedAt`;

const ELIGIBLE_ALERT_REGISTRATION = `r.push_type = 'alert' AND r.status = 'active'
  AND EXISTS (SELECT 1 FROM paired_devices d
    WHERE d.id = r.device_id AND d.status = 'active' AND d.companion_of IS NULL)`;

const LOCALES: readonly ApplePushRegistration["locale"][] = ["zh-CN", "en", "ja"];

const ATTEMPT_STATUSES: readonly PushAttemptStatus[] = [
  "pending",
  "sent",
  "suppressed",
  "expired",
  "gone",
  "failed",
];

const TOKEN_HASH = /^[0-9a-f]{64}$/u;

interface TokenRow {
  readonly tokenHash: string;
  readonly ownerId: string;
  readonly agentId: string;
  readonly deviceId: string;
  readonly sourceKey: string;
  readonly action: string;
  readonly ownerPresence: number;
  readonly approvalRequestId: string | null;
  readonly approvalRevision: number | null;
  readonly approvalSnapshotHash: string | null;
  readonly createdAt: string;
  readonly expiresAt: string;
  readonly usedAt: string | null;
}

function valid(value: string): boolean {
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) && new Date(parsed).toISOString() === value;
}

export function disablePushForRevokedDevices(
  database: Database.Database,
  deviceIds: readonly string[],
  now: string,
): void {
  const disable = database.prepare(
    `UPDATE apns_registrations
        SET status = 'disabled', failure_code = 'DEVICE_REVOKED', updated_at = ?
      WHERE device_id = ? AND status = 'active'`,
  );
  const forget = database.prepare("DELETE FROM notification_action_tokens WHERE device_id = ?");
  const forgetActivities = database.prepare(
    "DELETE FROM background_work_activities WHERE device_id = ?",
  );
  const forgetPhoneActivities = database.prepare(
    "DELETE FROM phone_call_activities WHERE device_id = ?",
  );
  for (const deviceId of deviceIds) {
    disable.run(now, deviceId);
    forget.run(deviceId);
    forgetActivities.run(deviceId);
    forgetPhoneActivities.run(deviceId);
  }
}

const DUE_COLUMNS = `SELECT o.source_key AS sourceKey, o.kind, o.source_ref AS sourceRef,
           o.thread_id AS threadId, o.created_at AS itemCreatedAt, o.expires_at AS expiresAt,
           o.defer_until AS deferUntil,
           ${registrationColumns},
           a.status AS attemptStatus, a.attempts AS attemptCount,
           a.next_attempt_at AS nextAttemptAt, a.last_code AS lastCode,
           a.updated_at AS attemptUpdatedAt
         FROM web_push_outbox o
         JOIN apns_registrations r ON r.owner_id = o.owner_id AND r.agent_id = o.agent_id
           AND ${ELIGIBLE_ALERT_REGISTRATION}
         LEFT JOIN web_push_attempts a ON a.owner_id = o.owner_id AND a.agent_id = o.agent_id
           AND a.source_key = o.source_key AND a.channel = 'apns' AND a.subscription_id = r.id`;

type DueRow = ApplePushRegistration & {
  sourceKey: string;
  kind: PushOutboxItem["kind"];
  sourceRef: string;
  threadId: string | null;
  itemCreatedAt: string;
  expiresAt: string;
  deferUntil: string | null;
  attemptStatus: PushAttemptStatus | null;
  attemptCount: number | null;
  nextAttemptAt: string | null;
  lastCode: string | null;
  attemptUpdatedAt: string | null;
};

function dueOf(row: DueRow): ApplePushDue {
  return {
    item: {
      ownerId: row.ownerId,
      agentId: row.agentId,
      sourceKey: row.sourceKey,
      kind: row.kind,
      sourceRef: row.sourceRef,
      threadId: row.threadId,
      createdAt: row.itemCreatedAt,
      expiresAt: row.expiresAt,
      deferUntil: row.deferUntil,
    },
    registration: {
      id: row.id,
      ownerId: row.ownerId,
      agentId: row.agentId,
      deviceId: row.deviceId,
      pushType: row.pushType,
      activityRef: row.activityRef,
      token: row.token,
      environment: row.environment,
      topic: row.topic,
      locale: row.locale,
      status: row.status,
      failureCode: row.failureCode,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      lastDeliveredAt: row.lastDeliveredAt,
    },
    attempt:
      row.attemptStatus === null
        ? null
        : ({
            sourceKey: row.sourceKey,
            subscriptionId: row.id,
            status: row.attemptStatus,
            attempts: row.attemptCount ?? 0,
            nextAttemptAt: row.nextAttemptAt,
            lastCode: row.lastCode,
            updatedAt: row.attemptUpdatedAt ?? row.itemCreatedAt,
          } satisfies PushAttempt),
  };
}

export class SqliteApplePushOperations {
  private readonly database: Database.Database;
  private readonly fail: SqliteApplicationFailure;
  private readonly assertDiskHeadroom: () => void;

  constructor(
    database: Database.Database,
    fail: SqliteApplicationFailure,
    assertDiskHeadroom: () => void,
  ) {
    this.database = database;
    this.fail = fail;
    this.assertDiskHeadroom = assertDiskHeadroom;
  }

  readonly operations = {
    "applePush.saveRegistration": (payload: Input<"saveRegistration">) =>
      this.saveRegistration(payload),
    "applePush.removeRegistration": (payload: Input<"removeRegistration">) =>
      this.removeRegistration(payload),
    "applePush.listRegistrations": (payload: Input<"listRegistrations">) =>
      this.listRegistrations(payload),
    "applePush.markRegistration": (payload: Input<"markRegistration">) =>
      this.markRegistration(payload),
    "applePush.routeOutbox": (payload: Input<"routeOutbox">) => this.routeOutbox(payload),
    "applePush.listDue": (payload: Input<"listDue">) => this.listDue(payload),
    "applePush.listShown": (payload: Input<"listShown">) => this.listShown(payload),
    "applePush.concludeShown": (payload: Input<"concludeShown">) => this.concludeShown(payload),
    "applePush.recordAttempt": (payload: Input<"recordAttempt">) => this.recordAttempt(payload),
    "applePush.issueActionTokens": (payload: Input<"issueActionTokens">) =>
      this.issueActionTokens(payload),
    "applePush.readActionToken": (payload: Input<"readActionToken">) =>
      this.resolveActionToken(payload, false),
    "applePush.consumeActionToken": (payload: Input<"consumeActionToken">) =>
      this.resolveActionToken(payload, true),
    "applePush.setCompanion": (payload: Input<"setCompanion">) => this.setCompanion(payload),
    "applePush.listActivityRuns": (payload: Input<"listActivityRuns">) =>
      this.listActivityRuns(payload),
    "applePush.readActivityRuns": (payload: Input<"readActivityRuns">) =>
      this.readActivityRuns(payload),
    "applePush.saveBackgroundActivity": (payload: Input<"saveBackgroundActivity">) =>
      this.saveBackgroundActivity(payload),
    "applePush.removeBackgroundActivity": (payload: Input<"removeBackgroundActivity">) =>
      this.removeBackgroundActivity(payload),
    "applePush.listBackgroundActivities": (payload: Input<"listBackgroundActivities">) =>
      this.listBackgroundActivities(payload),
    "applePush.markBackgroundActivity": (payload: Input<"markBackgroundActivity">) =>
      this.markBackgroundActivity(payload),
    "applePush.savePhoneActivity": (payload: Input<"savePhoneActivity">) =>
      this.savePhoneActivity(payload),
    "applePush.removePhoneActivity": (payload: Input<"removePhoneActivity">) =>
      this.removePhoneActivity(payload),
    "applePush.listPhoneActivities": (payload: Input<"listPhoneActivities">) =>
      this.listPhoneActivities(payload),
    "applePush.prune": (payload: Input<"prune">) => this.prune(payload),
  };

  private time(value: string): string {
    if (!valid(value)) this.fail("PORT_INVALID_OPERATION", "Apple push time is invalid");
    return value;
  }

  private activeDevice(scope: PairedDeviceScope, deviceId: string) {
    const device = this.database
      .prepare(
        `SELECT id, kind, status, companion_of AS companionOf FROM paired_devices
          WHERE id = ? AND owner_id = ? AND agent_id = ?`,
      )
      .get(deviceId, scope.ownerId, scope.agentId) as
      | { id: string; kind: string; status: string; companionOf: string | null }
      | undefined;
    if (!device) return this.fail("PORT_NOT_FOUND", "Paired device was not found");
    if (device.status !== "active")
      return this.fail("PORT_CONFLICT", "Paired device is not active");
    return device;
  }

  private readRegistration(id: string): ApplePushRegistration {
    const row = this.database
      .prepare(`SELECT ${registrationColumns} FROM apns_registrations r WHERE r.id = ?`)
      .get(id) as ApplePushRegistration | undefined;
    if (!row) return this.fail("PORT_NOT_FOUND", "Apple push registration was not found");
    return Object.freeze(row);
  }

  private saveRegistration(input: Input<"saveRegistration">): ApplePushRegistration {
    this.assertDiskHeadroom();
    const now = this.time(input.now);
    if (
      !/^apn_[A-Za-z0-9_-]{22}$/u.test(input.id) ||
      !APPLE_PUSH_TYPES.includes(input.pushType) ||
      !APPLE_PUSH_ENVIRONMENTS.includes(input.environment) ||
      !APPLE_PUSH_TOKEN_PATTERN.test(input.token) ||
      !APPLE_PUSH_TOPIC_PATTERN.test(input.topic) ||
      !LOCALES.includes(input.locale) ||
      !Number.isSafeInteger(input.activityLimit) ||
      input.activityLimit <
        APPLE_PUSH_CONFIGURATION_BOUNDS.liveActivityRegistrationsPerDevice.minimum ||
      input.activityLimit >
        APPLE_PUSH_CONFIGURATION_BOUNDS.liveActivityRegistrationsPerDevice.maximum ||
      (input.pushType === "liveactivity"
        ? input.activityRef !== "" && !APPLE_PUSH_ACTIVITY_REF_PATTERN.test(input.activityRef)
        : input.activityRef !== "")
    )
      this.fail("PORT_INVALID_OPERATION", "Apple push registration is invalid");
    return this.database.transaction(() => {
      this.activeDevice(input, input.deviceId);
      this.database
        .prepare(
          `INSERT INTO apns_registrations (
            id, owner_id, agent_id, device_id, push_type, activity_ref, token, environment,
            topic, locale, status, failure_code, created_at, updated_at, last_delivered_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', NULL, ?, ?, NULL)
          ON CONFLICT (device_id, push_type, activity_ref) DO UPDATE SET
            token = excluded.token, environment = excluded.environment, topic = excluded.topic,
            locale = excluded.locale, status = 'active', failure_code = NULL,
            updated_at = excluded.updated_at`,
        )
        .run(
          input.id,
          input.ownerId,
          input.agentId,
          input.deviceId,
          input.pushType,
          input.activityRef,
          input.token,
          input.environment,
          input.topic,
          input.locale,
          now,
          now,
        );
      const saved = this.database
        .prepare(
          `SELECT id FROM apns_registrations
            WHERE device_id = ? AND push_type = ? AND activity_ref = ?`,
        )
        .get(input.deviceId, input.pushType, input.activityRef) as { id: string };
      if (input.pushType === "liveactivity" && input.activityRef !== "")
        this.database
          .prepare(
            `DELETE FROM apns_registrations
              WHERE device_id = ? AND push_type = 'liveactivity' AND activity_ref <> ''
                AND id NOT IN (
                  SELECT id FROM apns_registrations
                   WHERE device_id = ? AND push_type = 'liveactivity' AND activity_ref <> ''
                   ORDER BY (id = ?) DESC, updated_at DESC, id DESC LIMIT ?)`,
          )
          .run(input.deviceId, input.deviceId, saved.id, input.activityLimit);
      return this.readRegistration(saved.id);
    })();
  }

  private removeRegistration(input: Input<"removeRegistration">): boolean {
    return (
      this.database
        .prepare(
          `DELETE FROM apns_registrations
            WHERE owner_id = ? AND agent_id = ? AND device_id = ? AND push_type = ?
              AND activity_ref = ?`,
        )
        .run(input.ownerId, input.agentId, input.deviceId, input.pushType, input.activityRef)
        .changes > 0
    );
  }

  private listRegistrations(input: Input<"listRegistrations">): readonly ApplePushRegistration[] {
    if (!APPLE_PUSH_TYPES.includes(input.pushType))
      this.fail("PORT_INVALID_OPERATION", "Apple push type is invalid");
    return (
      this.database
        .prepare(
          `SELECT ${registrationColumns} FROM apns_registrations r
            JOIN paired_devices d ON d.id = r.device_id AND d.status = 'active'
            WHERE r.owner_id = ? AND r.agent_id = ? AND r.push_type = ? AND r.status = 'active'
              AND (? IS NULL OR r.activity_ref = ?)
              AND (? IS NULL OR r.device_id = ?)
              AND (? IS NULL OR d.kind = ?)
            ORDER BY r.created_at, r.id`,
        )
        .all(
          input.ownerId,
          input.agentId,
          input.pushType,
          input.activityRef ?? null,
          input.activityRef ?? null,
          input.deviceId ?? null,
          input.deviceId ?? null,
          input.deviceKind ?? null,
          input.deviceKind ?? null,
        ) as ApplePushRegistration[]
    ).map((row) => Object.freeze(row));
  }

  private markRegistration(input: Input<"markRegistration">): void {
    const now = this.time(input.now);
    if (input.deliveredAt !== null) this.time(input.deliveredAt);
    if (
      !["active", "disabled"].includes(input.status) ||
      (input.failureCode !== null &&
        (input.failureCode.length < 1 || input.failureCode.length > 64))
    )
      this.fail("PORT_INVALID_OPERATION", "Apple push registration state is invalid");
    this.database
      .prepare(
        `UPDATE apns_registrations
            SET status = ?, failure_code = ?, updated_at = ?,
                last_delivered_at = coalesce(?, last_delivered_at)
          WHERE id = ? AND owner_id = ? AND agent_id = ?
            AND (? = 'disabled' OR failure_code IS NOT 'DEVICE_REVOKED')`,
      )
      .run(
        input.status,
        input.failureCode,
        now,
        input.deliveredAt,
        input.registrationId,
        input.ownerId,
        input.agentId,
        input.status,
      );
  }

  private routeOutbox(input: Input<"routeOutbox">): number {
    this.time(input.now);
    return this.database
      .prepare(
        `UPDATE web_push_outbox SET channel = 'apns'
          WHERE owner_id = ? AND agent_id = ? AND channel IS NULL
            AND EXISTS (SELECT 1 FROM apns_registrations r
              WHERE r.owner_id = web_push_outbox.owner_id
                AND r.agent_id = web_push_outbox.agent_id
                AND ${ELIGIBLE_ALERT_REGISTRATION})`,
      )
      .run(input.ownerId, input.agentId).changes;
  }

  private listDue(input: Input<"listDue">): readonly ApplePushDue[] {
    this.time(input.now);
    if (!Number.isSafeInteger(input.limit) || input.limit < 1 || input.limit > 500)
      this.fail("PORT_INVALID_OPERATION", "Apple push limit is invalid");
    return (
      this.database
        .prepare(
          `${DUE_COLUMNS}
         WHERE o.owner_id = ? AND o.agent_id = ? AND o.channel = 'apns'
           AND (o.defer_until IS NULL OR o.defer_until <= ?)
           AND (a.status IS NULL OR (a.status = 'pending'
             AND (a.next_attempt_at IS NULL OR a.next_attempt_at <= ?)))
         ORDER BY o.created_at, o.source_key, r.created_at, r.id
         LIMIT ?`,
        )
        .all(input.ownerId, input.agentId, input.now, input.now, input.limit) as DueRow[]
    ).map(dueOf);
  }

  private listShown(input: Input<"listShown">): readonly ApplePushDue[] {
    this.time(input.since);
    if (!Number.isSafeInteger(input.limit) || input.limit < 1 || input.limit > 500)
      this.fail("PORT_INVALID_OPERATION", "Apple push limit is invalid");
    return (
      this.database
        .prepare(
          `${DUE_COLUMNS}
         WHERE o.owner_id = ? AND o.agent_id = ? AND o.channel = 'apns'
           AND a.status = 'sent' AND a.last_code IS NULL AND a.updated_at >= ?
         ORDER BY a.updated_at DESC, o.source_key, r.id
         LIMIT ?`,
        )
        .all(input.ownerId, input.agentId, input.since, input.limit) as DueRow[]
    ).map(dueOf);
  }

  private concludeShown(input: Input<"concludeShown">): boolean {
    const now = this.time(input.now);
    if (!/^[A-Z][A-Z0-9_]{2,63}$/u.test(input.code))
      this.fail("PORT_INVALID_OPERATION", "Apple push conclusion is invalid");
    return (
      this.database
        .prepare(
          `UPDATE web_push_attempts SET last_code = ?, updated_at = ?
            WHERE owner_id = ? AND agent_id = ? AND source_key = ? AND channel = 'apns'
              AND subscription_id = ? AND status = 'sent' AND last_code IS NULL`,
        )
        .run(input.code, now, input.ownerId, input.agentId, input.sourceKey, input.registrationId)
        .changes > 0
    );
  }

  private recordAttempt(input: Input<"recordAttempt">): boolean {
    const now = this.time(input.now);
    if (input.nextAttemptAt !== null) this.time(input.nextAttemptAt);
    if (
      !ATTEMPT_STATUSES.includes(input.status) ||
      !Number.isSafeInteger(input.attempts) ||
      input.attempts < 0 ||
      input.attempts > 100 ||
      input.tag.length < 1 ||
      input.tag.length > 64
    )
      this.fail("PORT_INVALID_OPERATION", "Apple push attempt is invalid");
    return this.database.transaction(() => {
      const recorded =
        this.database
          .prepare(
            `INSERT INTO web_push_attempts (
              owner_id, agent_id, source_key, channel, push_type, subscription_id, status,
              attempts, next_attempt_at, last_code, updated_at
            ) SELECT ?, ?, ?, 'apns', 'alert', ?, ?, ?, ?, ?, ?
              WHERE EXISTS (SELECT 1 FROM web_push_outbox
                WHERE owner_id = ? AND agent_id = ? AND source_key = ?)
            ON CONFLICT (owner_id, agent_id, source_key, channel, subscription_id) DO UPDATE SET
              status = excluded.status, attempts = excluded.attempts,
              next_attempt_at = excluded.next_attempt_at, last_code = excluded.last_code,
              updated_at = excluded.updated_at
            WHERE web_push_attempts.status = 'pending'`,
          )
          .run(
            input.ownerId,
            input.agentId,
            input.sourceKey,
            input.registrationId,
            input.status,
            input.attempts,
            input.nextAttemptAt,
            input.lastCode,
            now,
            input.ownerId,
            input.agentId,
            input.sourceKey,
          ).changes > 0;
      if (recorded && input.status === "sent")
        this.database
          .prepare(
            `INSERT INTO web_push_feedback (
              owner_id, agent_id, source_key, tag, kind, source_ref, thread_id, channel,
              first_sent_at, devices, opened_at, dismissed_at, updated_at
            ) SELECT owner_id, agent_id, source_key, ?, kind, source_ref, thread_id, 'apns',
                ?, 1, NULL, NULL, ?
              FROM web_push_outbox WHERE owner_id = ? AND agent_id = ? AND source_key = ?
            ON CONFLICT (owner_id, agent_id, source_key) DO UPDATE SET
              devices = min(100, web_push_feedback.devices + 1), updated_at = excluded.updated_at`,
          )
          .run(input.tag, now, now, input.ownerId, input.agentId, input.sourceKey);
      return recorded;
    })();
  }

  private issueActionTokens(input: Input<"issueActionTokens">): void {
    this.assertDiskHeadroom();
    const now = this.time(input.now);
    const expiresAt = this.time(input.expiresAt);
    if (
      expiresAt <= now ||
      input.sourceKey.length < 1 ||
      input.sourceKey.length > 256 ||
      input.tokens.length < 1 ||
      input.tokens.length > 4 ||
      input.tokens.some(
        (token) =>
          !TOKEN_HASH.test(token.tokenHash) ||
          !NOTIFICATION_ACTIONS.includes(token.action) ||
          (token.approval !== null &&
            (!Number.isSafeInteger(token.approval.revision) || token.approval.revision < 1)),
      )
    )
      this.fail("PORT_INVALID_OPERATION", "Notification action token is invalid");
    this.database.transaction(() => {
      this.activeDevice(input, input.deviceId);
      this.database
        .prepare(
          `DELETE FROM notification_action_tokens
            WHERE owner_id = ? AND agent_id = ? AND source_key = ? AND device_id = ?
              AND used_at IS NULL`,
        )
        .run(input.ownerId, input.agentId, input.sourceKey, input.deviceId);
      const insert = this.database.prepare(
        `INSERT INTO notification_action_tokens (
          token_hash, owner_id, agent_id, device_id, source_key, action, owner_presence,
          approval_request_id, approval_revision, approval_snapshot_hash, created_at, expires_at,
          used_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)`,
      );
      for (const token of input.tokens)
        insert.run(
          token.tokenHash,
          input.ownerId,
          input.agentId,
          input.deviceId,
          input.sourceKey,
          token.action,
          token.ownerPresence ? 1 : 0,
          token.approval?.requestId ?? null,
          token.approval?.revision ?? null,
          token.approval?.snapshotHash ?? null,
          now,
          expiresAt,
        );
    })();
  }

  private resolveActionToken(
    input: Input<"consumeActionToken">,
    consume: boolean,
  ): NotificationActionTokenResult {
    const now = this.time(input.now);
    if (!TOKEN_HASH.test(input.tokenHash)) return { kind: "rejected", reason: "unknown" };
    const resolve = this.database.transaction((): NotificationActionTokenResult => {
      const row = this.database
        .prepare(
          `SELECT token_hash AS tokenHash, owner_id AS ownerId, agent_id AS agentId,
             device_id AS deviceId, source_key AS sourceKey, action,
             owner_presence AS ownerPresence,
             approval_request_id AS approvalRequestId, approval_revision AS approvalRevision,
             approval_snapshot_hash AS approvalSnapshotHash, created_at AS createdAt,
             expires_at AS expiresAt, used_at AS usedAt
           FROM notification_action_tokens WHERE token_hash = ?`,
        )
        .get(input.tokenHash) as TokenRow | undefined;
      if (!row) return { kind: "rejected", reason: "unknown" };
      const presenter = this.database
        .prepare(
          `SELECT status, companion_of AS companionOf, owner_id AS ownerId, agent_id AS agentId
             FROM paired_devices WHERE id = ?`,
        )
        .get(input.deviceId) as
        | { status: string; companionOf: string | null; ownerId: string; agentId: string }
        | undefined;
      if (
        !presenter ||
        presenter.ownerId !== row.ownerId ||
        presenter.agentId !== row.agentId ||
        (input.deviceId !== row.deviceId && presenter.companionOf !== row.deviceId)
      )
        return { kind: "rejected", reason: "other_device" };
      const issued = this.database
        .prepare("SELECT status FROM paired_devices WHERE id = ?")
        .get(row.deviceId) as { status: string } | undefined;
      if (presenter.status !== "active" || issued?.status !== "active")
        return { kind: "rejected", reason: "device_inactive" };
      if (row.usedAt !== null) return { kind: "rejected", reason: "used" };
      if (now >= row.expiresAt) return { kind: "rejected", reason: "expired" };
      let usedAt: string | null = null;
      if (consume) {
        const changed = this.database
          .prepare(
            `UPDATE notification_action_tokens SET used_at = ?
              WHERE token_hash = ? AND used_at IS NULL AND expires_at > ?`,
          )
          .run(now, input.tokenHash, now).changes;
        if (changed !== 1) return { kind: "rejected", reason: "used" };
        usedAt = now;
      }
      const token: NotificationActionToken = Object.freeze({
        tokenHash: row.tokenHash,
        ownerId: row.ownerId as NotificationActionToken["ownerId"],
        agentId: row.agentId as NotificationActionToken["agentId"],
        deviceId: row.deviceId,
        sourceKey: row.sourceKey,
        action: row.action as NotificationAction,
        ownerPresence: row.ownerPresence === 1,
        approval:
          row.approvalRequestId === null
            ? null
            : Object.freeze({
                requestId: row.approvalRequestId,
                revision: row.approvalRevision as number,
                snapshotHash: row.approvalSnapshotHash as string,
              }),
        createdAt: row.createdAt,
        expiresAt: row.expiresAt,
        usedAt,
      });
      return { kind: "accepted", token };
    });
    return consume ? resolve.immediate() : resolve();
  }

  private setCompanion(input: Input<"setCompanion">) {
    return this.database.transaction(() => {
      const read = this.database.prepare(
        `SELECT id, kind, status, companion_of AS companionOf FROM paired_devices
          WHERE id = ? AND owner_id = ? AND agent_id = ?`,
      );
      const watch = read.get(input.deviceId, input.ownerId, input.agentId) as
        | { id: string; kind: string; status: string; companionOf: string | null }
        | undefined;
      const host = read.get(input.companionOf, input.ownerId, input.agentId) as
        | { id: string; kind: string; status: string }
        | undefined;
      if (!watch || !host || watch.status === "revoked" || host.status !== "active")
        return "not_found" as const;
      if (watch.kind !== "watch" || host.kind !== "iphone") return "not_a_watch" as const;
      if (watch.companionOf === host.id) return "already_linked" as const;
      if (watch.companionOf !== null) return "linked_elsewhere" as const;
      this.database
        .prepare("UPDATE paired_devices SET companion_of = ?, revision = revision + 1 WHERE id = ?")
        .run(host.id, watch.id);
      return "linked" as const;
    })();
  }

  private listActivityRuns(input: Input<"listActivityRuns">): readonly ApplePushActivityRun[] {
    this.time(input.createdAfter);
    this.time(input.createdBefore);
    if (!Number.isSafeInteger(input.limit) || input.limit < 1 || input.limit > 500)
      this.fail("PORT_INVALID_OPERATION", "Apple push limit is invalid");
    return this.database
      .prepare(
        `SELECT id AS runId, thread_id AS threadId, status, created_at AS createdAt,
           updated_at AS updatedAt
         FROM runs
         WHERE owner_id = ? AND agent_id = ? AND thread_id IS NOT NULL
           AND status NOT IN ('completed', 'failed', 'cancelled')
           AND NOT EXISTS (SELECT 1 FROM threads hidden
             WHERE hidden.id = runs.thread_id AND hidden.origin = 'think')
           AND NOT EXISTS (SELECT 1 FROM subthreads sub WHERE sub.thread_id = runs.thread_id)
           AND created_at > ? AND created_at <= ?
         ORDER BY created_at, id LIMIT ?`,
      )
      .all(
        input.ownerId,
        input.agentId,
        input.createdAfter,
        input.createdBefore,
        input.limit,
      ) as ApplePushActivityRun[];
  }

  private readActivityRuns(input: Input<"readActivityRuns">): readonly ApplePushActivityRun[] {
    if (input.runIds.length > 500)
      this.fail("PORT_INVALID_OPERATION", "Apple push limit is invalid");
    const read = this.database.prepare(
      `SELECT id AS runId, thread_id AS threadId, status, created_at AS createdAt,
         updated_at AS updatedAt
       FROM runs WHERE owner_id = ? AND agent_id = ? AND id = ? AND thread_id IS NOT NULL`,
    );
    return [...new Set(input.runIds)].flatMap((runId) => {
      const run = read.get(input.ownerId, input.agentId, runId) as ApplePushActivityRun | undefined;
      return run ? [run] : [];
    });
  }

  private saveBackgroundActivity(
    input: Input<"saveBackgroundActivity">,
  ): BackgroundWorkActivityRegistration {
    this.assertDiskHeadroom();
    const now = this.time(input.now);
    if (input.startedAt !== null) this.time(input.startedAt);
    if (
      !/^bwa_[A-Za-z0-9_-]{22}$/u.test(input.id) ||
      (input.subthreadId !== "" && !APPLE_PUSH_ACTIVITY_REF_PATTERN.test(input.subthreadId)) ||
      (input.token === null
        ? input.subthreadId === ""
        : !APPLE_PUSH_TOKEN_PATTERN.test(input.token)) ||
      !APPLE_PUSH_ENVIRONMENTS.includes(input.environment) ||
      !APPLE_PUSH_TOPIC_PATTERN.test(input.topic) ||
      !LOCALES.includes(input.locale) ||
      !Number.isSafeInteger(input.activityLimit) ||
      input.activityLimit <
        APPLE_PUSH_CONFIGURATION_BOUNDS.liveActivityRegistrationsPerDevice.minimum ||
      input.activityLimit >
        APPLE_PUSH_CONFIGURATION_BOUNDS.liveActivityRegistrationsPerDevice.maximum
    )
      this.fail("PORT_INVALID_OPERATION", "Background work activity registration is invalid");
    return this.database.transaction(() => {
      this.activeDevice(input, input.deviceId);
      this.database
        .prepare(
          `INSERT INTO background_work_activities (
            id, owner_id, agent_id, device_id, subthread_id, token, environment, topic, locale,
            started_at, state_digest, pushed_at, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?, ?)
          ON CONFLICT (device_id, subthread_id) DO UPDATE SET
            token = COALESCE(excluded.token, background_work_activities.token),
            environment = excluded.environment, topic = excluded.topic, locale = excluded.locale,
            started_at = COALESCE(excluded.started_at, background_work_activities.started_at),
            updated_at = excluded.updated_at`,
        )
        .run(
          input.id,
          input.ownerId,
          input.agentId,
          input.deviceId,
          input.subthreadId,
          input.token,
          input.environment,
          input.topic,
          input.locale,
          input.startedAt,
          now,
          now,
        );
      const saved = this.database
        .prepare(`SELECT ${backgroundColumns} FROM background_work_activities b
            WHERE b.device_id = ? AND b.subthread_id = ?`)
        .get(input.deviceId, input.subthreadId) as BackgroundWorkActivityRegistration;
      if (input.subthreadId !== "")
        this.database
          .prepare(
            `DELETE FROM background_work_activities
              WHERE device_id = ? AND subthread_id <> ''
                AND id NOT IN (
                  SELECT id FROM background_work_activities
                   WHERE device_id = ? AND subthread_id <> ''
                   ORDER BY (id = ?) DESC, updated_at DESC, id DESC LIMIT ?)`,
          )
          .run(input.deviceId, input.deviceId, saved.id, input.activityLimit);
      return Object.freeze(saved);
    })();
  }

  private removeBackgroundActivity(input: Input<"removeBackgroundActivity">): boolean {
    return (
      this.database
        .prepare(
          `DELETE FROM background_work_activities
            WHERE owner_id = ? AND agent_id = ? AND device_id = ? AND subthread_id = ?`,
        )
        .run(input.ownerId, input.agentId, input.deviceId, input.subthreadId).changes > 0
    );
  }

  private listBackgroundActivities(
    input: Input<"listBackgroundActivities">,
  ): readonly BackgroundWorkActivityRegistration[] {
    return (
      this.database
        .prepare(
          `SELECT ${backgroundColumns} FROM background_work_activities b
            JOIN paired_devices d ON d.id = b.device_id AND d.status = 'active'
            WHERE b.owner_id = ? AND b.agent_id = ?
            ORDER BY b.created_at, b.id`,
        )
        .all(input.ownerId, input.agentId) as BackgroundWorkActivityRegistration[]
    ).map((row) => Object.freeze(row));
  }

  private markBackgroundActivity(input: Input<"markBackgroundActivity">): void {
    const pushedAt = this.time(input.pushedAt);
    this.database
      .prepare(
        `UPDATE background_work_activities
            SET state_digest = COALESCE(?, state_digest), pushed_at = ?
          WHERE id = ? AND owner_id = ? AND agent_id = ?`,
      )
      .run(input.stateDigest, pushedAt, input.registrationId, input.ownerId, input.agentId);
  }

  private savePhoneActivity(input: Input<"savePhoneActivity">): void {
    this.assertDiskHeadroom();
    const now = this.time(input.updatedAt);
    if (
      (input.callId !== "" && !APPLE_PUSH_ACTIVITY_REF_PATTERN.test(input.callId)) ||
      !APPLE_PUSH_TOKEN_PATTERN.test(input.token) ||
      !APPLE_PUSH_ENVIRONMENTS.includes(input.environment) ||
      !APPLE_PUSH_TOPIC_PATTERN.test(input.topic) ||
      !LOCALES.includes(input.locale)
    )
      this.fail("PORT_INVALID_OPERATION", "Phone call activity registration is invalid");
    this.database.transaction(() => {
      this.activeDevice(input, input.deviceId);
      this.database
        .prepare(
          `INSERT INTO phone_call_activities (
            device_id, call_id, owner_id, agent_id, token, environment, topic, locale, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT (device_id, call_id) DO UPDATE SET
            token = excluded.token, environment = excluded.environment, topic = excluded.topic,
            locale = excluded.locale, updated_at = excluded.updated_at`,
        )
        .run(
          input.deviceId,
          input.callId,
          input.ownerId,
          input.agentId,
          input.token,
          input.environment,
          input.topic,
          input.locale,
          now,
        );
    })();
  }

  private removePhoneActivity(input: Input<"removePhoneActivity">): boolean {
    return (
      this.database
        .prepare(
          `DELETE FROM phone_call_activities
            WHERE owner_id = ? AND agent_id = ? AND device_id = ? AND call_id = ?`,
        )
        .run(input.ownerId, input.agentId, input.deviceId, input.callId).changes > 0
    );
  }

  private listPhoneActivities(
    input: Input<"listPhoneActivities">,
  ): readonly PhoneCallActivityRegistration[] {
    return (
      this.database
        .prepare(
          `SELECT a.device_id AS deviceId, a.call_id AS callId, a.owner_id AS ownerId,
              a.agent_id AS agentId, a.token, a.environment, a.topic, a.locale,
              a.updated_at AS updatedAt
            FROM phone_call_activities a
            JOIN paired_devices d ON d.id = a.device_id AND d.status = 'active'
            WHERE a.owner_id = ? AND a.agent_id = ?
            ORDER BY a.device_id, a.call_id`,
        )
        .all(input.ownerId, input.agentId) as PhoneCallActivityRegistration[]
    ).map((row) => Object.freeze(row));
  }

  private prune(input: Input<"prune">): number {
    this.time(input.expiredBefore);
    if (!Number.isSafeInteger(input.limit) || input.limit < 1 || input.limit > 500)
      this.fail("PORT_INVALID_OPERATION", "Apple push limit is invalid");
    return this.database
      .prepare(
        `DELETE FROM notification_action_tokens WHERE token_hash IN (
          SELECT token_hash FROM notification_action_tokens
          WHERE owner_id = ? AND agent_id = ? AND expires_at < ?
          ORDER BY expires_at LIMIT ?)`,
      )
      .run(input.ownerId, input.agentId, input.expiredBefore, input.limit).changes;
  }
}
