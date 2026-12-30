import type {
  AddPasskeyResult,
  DeviceRequestNonce,
  DeviceRequestRecord,
  DeviceSources,
  OwnerPasskey,
  PairedDevice,
  PairedDeviceRequester,
  PairedDeviceScope,
  PairedDeviceStorePort,
  SharingDevice,
  SignInDeviceResult,
} from "@himawari-agent/application";
import type Database from "better-sqlite3";
import { disablePushForRevokedDevices } from "./sqlite-apple-push-operations.ts";
import type { SqliteApplicationFailure } from "./sqlite-durable-operations.js";

type Input<TName extends keyof PairedDeviceStorePort> = Parameters<PairedDeviceStorePort[TName]>[0];

const deviceColumns = `id, owner_id AS ownerId, agent_id AS agentId, revision, kind, name,
  release_channel AS releaseChannel, device_public_key AS devicePublicKey,
  confirm_public_key AS confirmPublicKey, status, supported_actions AS supportedActions,
  web_device_id AS webDeviceId, web_session_id AS webSessionId, paired_at AS pairedAt, confirmed_at AS confirmedAt,
  revoked_at AS revokedAt, last_seen_at AS lastSeenAt`;

export const INTERNAL_SESSION_NEVER_RECENTLY_AUTHENTICATED = "1970-01-01T00:00:00.000Z";

type DeviceRow = Omit<PairedDevice, "supportedActions"> & { readonly supportedActions: string };

const passkeyColumns = `credential_id AS credentialId, owner_id AS ownerId, agent_id AS agentId,
  public_key AS publicKey, sign_count AS signCount, transports, backed_up AS backedUp,
  created_at AS createdAt, last_used_at AS lastUsedAt`;

type PasskeyRow = Omit<OwnerPasskey, "transports" | "backedUp"> & {
  readonly transports: string;
  readonly backedUp: number;
};

function toPasskey(row: PasskeyRow): OwnerPasskey {
  return Object.freeze({
    ...row,
    transports: Object.freeze(JSON.parse(row.transports) as string[]),
    backedUp: row.backedUp === 1,
  });
}

const BASE64URL = /^[A-Za-z0-9_-]+$/u;

function toDevice(row: DeviceRow): PairedDevice {
  return Object.freeze({
    ...row,
    supportedActions: Object.freeze(JSON.parse(row.supportedActions) as string[]),
  });
}

function validTime(value: string): boolean {
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) && new Date(parsed).toISOString() === value;
}

export class SqlitePairedDeviceOperations {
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

  execute(operation: string, payload: unknown): unknown {
    switch (operation) {
      case "pairedDevices.listPasskeys":
        return this.listPasskeys(payload as PairedDeviceScope);
      case "pairedDevices.readPasskey":
        return this.readPasskey(payload as string);
      case "pairedDevices.signInDevice":
        return this.signInDevice(payload as Input<"signInDevice">);
      case "pairedDevices.addPasskey":
        return this.addPasskey(payload as Input<"addPasskey">);
      case "pairedDevices.readDevice":
        return this.readDevice(payload as string);
      case "pairedDevices.listDevices":
        return this.listDevices(payload as PairedDeviceScope);
      case "pairedDevices.renameDevice":
        return this.renameDevice(payload as Input<"renameDevice">);
      case "pairedDevices.recordSources":
        return this.recordSources(payload as Input<"recordSources">);
      case "pairedDevices.listSources":
        return this.listSources(payload as PairedDeviceScope);
      case "pairedDevices.revokeDevice":
        return this.revokeDevice(payload as Input<"revokeDevice">);
      case "pairedDevices.readRequester":
        return this.readRequester(payload as string);
      case "pairedDevices.listNonces":
        return this.listNonces(payload as string);
      case "pairedDevices.recordRequests":
        return this.recordRequests(payload as Input<"recordRequests">);
      case "pairedDevices.readSetupCodeLock":
        return this.readSetupCodeLock(payload as PairedDeviceScope);
      case "pairedDevices.recordWrongSetupCode":
        return this.recordWrongSetupCode(payload as Input<"recordWrongSetupCode">);
      case "pairedDevices.clearWrongSetupCodes":
        return this.clearWrongSetupCodes(payload as PairedDeviceScope);
      default:
        return this.fail("PORT_INVALID_OPERATION", `Unknown paired device operation ${operation}`);
    }
  }

  private time(value: string): string {
    if (!validTime(value)) this.fail("PORT_INVALID_OPERATION", "Paired device time is invalid");
    return value;
  }

  private listPasskeys(input: PairedDeviceScope): readonly OwnerPasskey[] {
    return (
      this.database
        .prepare(
          `SELECT ${passkeyColumns} FROM owner_passkeys
            WHERE owner_id = ? AND agent_id = ? ORDER BY created_at, credential_id`,
        )
        .all(input.ownerId, input.agentId) as PasskeyRow[]
    ).map(toPasskey);
  }

  private readPasskey(credentialId: string): OwnerPasskey | undefined {
    const row = this.database
      .prepare(`SELECT ${passkeyColumns} FROM owner_passkeys WHERE credential_id = ?`)
      .get(credentialId) as PasskeyRow | undefined;
    return row ? toPasskey(row) : undefined;
  }

  private signInDevice(input: Input<"signInDevice">): SignInDeviceResult {
    this.assertDiskHeadroom();
    const now = this.time(input.now);
    const { device, passkey } = input;
    if (
      !BASE64URL.test(passkey.credentialId) ||
      !Number.isSafeInteger(passkey.signCount) ||
      passkey.signCount < 0 ||
      !/^sha256:[0-9a-f]{64}$/u.test(device.webAuthenticationRef) ||
      (passkey.kind === "created" &&
        (!/^[0-9a-f]{64}$/u.test(passkey.setupCodeHash) || !BASE64URL.test(passkey.publicKey)))
    )
      this.fail("PORT_INVALID_OPERATION", "Sign-in input is invalid");
    return this.database.transaction((): SignInDeviceResult => {
      const existing = this.readPasskey(passkey.credentialId);
      if (passkey.kind === "created") {
        if (existing) return { kind: "passkey_exists" };
        if (
          this.database
            .prepare("SELECT 1 FROM sign_in_setup_code_uses WHERE code_hash = ?")
            .get(passkey.setupCodeHash)
        )
          return { kind: "setup_code_used" };
        this.database
          .prepare(
            `INSERT INTO owner_passkeys
               (credential_id, owner_id, agent_id, public_key, sign_count, transports, backed_up,
                created_at, last_used_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            passkey.credentialId,
            input.ownerId,
            input.agentId,
            passkey.publicKey,
            passkey.signCount,
            JSON.stringify(passkey.transports),
            passkey.backedUp ? 1 : 0,
            now,
            now,
          );
        this.database
          .prepare(
            `INSERT INTO sign_in_setup_code_uses (code_hash, owner_id, agent_id, credential_id, used_at)
             VALUES (?, ?, ?, ?, ?)`,
          )
          .run(passkey.setupCodeHash, input.ownerId, input.agentId, passkey.credentialId, now);
      } else {
        if (!existing || existing.ownerId !== input.ownerId || existing.agentId !== input.agentId)
          return { kind: "passkey_unknown" };
        this.database
          .prepare(
            `UPDATE owner_passkeys SET sign_count = ?, backed_up = ?, last_used_at = ?
              WHERE credential_id = ?`,
          )
          .run(passkey.signCount, passkey.backedUp ? 1 : 0, now, passkey.credentialId);
      }
      this.database
        .prepare(
          `INSERT INTO devices (id, owner_id, revision, label, status, first_seen_at, last_seen_at)
           VALUES (?, ?, 0, ?, 'active', ?, ?)`,
        )
        .run(device.webDeviceId, input.ownerId, device.name, now, now);
      this.database
        .prepare(
          `INSERT INTO product_sessions
             (id, owner_id, device_id, revision, authentication_ref, status,
              first_authenticated_at, last_active_at, recent_authenticated_at, revoked_at)
           VALUES (?, ?, ?, 0, ?, 'active', ?, ?, ?, NULL)`,
        )
        .run(
          device.webSessionId,
          input.ownerId,
          device.webDeviceId,
          device.webAuthenticationRef,
          now,
          now,
          INTERNAL_SESSION_NEVER_RECENTLY_AUTHENTICATED,
        );
      this.database
        .prepare(
          `INSERT INTO paired_devices
             (id, owner_id, agent_id, revision, kind, name, release_channel, device_public_key,
              confirm_public_key, status, supported_actions, web_device_id, web_session_id,
              paired_at, confirmed_at)
           VALUES (?, ?, ?, 0, ?, ?, ?, ?, ?, 'active', '[]', ?, ?, ?, ?)`,
        )
        .run(
          device.id,
          input.ownerId,
          input.agentId,
          device.kind,
          device.name,
          device.releaseChannel,
          device.devicePublicKey,
          device.confirmPublicKey,
          device.webDeviceId,
          device.webSessionId,
          now,
          now,
        );
      return { kind: "signed_in", device: this.requireDevice(device.id) };
    })();
  }

  private addPasskey(input: Input<"addPasskey">): AddPasskeyResult {
    this.assertDiskHeadroom();
    const now = this.time(input.now);
    const { passkey } = input;
    if (
      !BASE64URL.test(passkey.credentialId) ||
      !BASE64URL.test(passkey.publicKey) ||
      !Number.isSafeInteger(passkey.signCount) ||
      passkey.signCount < 0
    )
      this.fail("PORT_INVALID_OPERATION", "Passkey input is invalid");
    return this.database.transaction((): AddPasskeyResult => {
      const device = this.readDevice(input.deviceId);
      if (
        !device ||
        device.status !== "active" ||
        device.ownerId !== input.ownerId ||
        device.agentId !== input.agentId
      )
        return { kind: "device_inactive" };
      if (this.readPasskey(passkey.credentialId)) return { kind: "passkey_exists" };
      this.database
        .prepare(
          `INSERT INTO owner_passkeys
             (credential_id, owner_id, agent_id, public_key, sign_count, transports, backed_up,
              created_at, last_used_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          passkey.credentialId,
          input.ownerId,
          input.agentId,
          passkey.publicKey,
          passkey.signCount,
          JSON.stringify(passkey.transports),
          passkey.backedUp ? 1 : 0,
          now,
          now,
        );
      const added = this.readPasskey(passkey.credentialId);
      if (!added) return this.fail("PORT_NOT_FOUND", "Passkey was not found");
      return { kind: "added", passkey: added };
    })();
  }

  private readDevice(deviceId: string): PairedDevice | undefined {
    const row = this.database
      .prepare(`SELECT ${deviceColumns} FROM paired_devices WHERE id = ?`)
      .get(deviceId) as DeviceRow | undefined;
    return row ? toDevice(row) : undefined;
  }

  private requireDevice(deviceId: string): PairedDevice {
    const device = this.readDevice(deviceId);
    if (!device) return this.fail("PORT_NOT_FOUND", "Paired device was not found");
    return device;
  }

  private listDevices(input: PairedDeviceScope): readonly PairedDevice[] {
    return (
      this.database
        .prepare(
          `SELECT ${deviceColumns} FROM paired_devices
            WHERE owner_id = ? AND agent_id = ?
            ORDER BY paired_at DESC, id`,
        )
        .all(input.ownerId, input.agentId) as DeviceRow[]
    ).map(toDevice);
  }

  private scoped(
    input: PairedDeviceScope & { readonly deviceId: string; readonly expectedRevision?: number },
  ): PairedDevice {
    const device = this.readDevice(input.deviceId);
    if (!device || device.ownerId !== input.ownerId || device.agentId !== input.agentId)
      return this.fail("PORT_NOT_FOUND", "Paired device was not found");
    if (input.expectedRevision !== undefined && device.revision !== input.expectedRevision)
      return this.fail("PORT_CONFLICT", "Paired device changed");
    return device;
  }

  private recordSources(input: Input<"recordSources">): void {
    this.assertDiskHeadroom();
    const sources = JSON.stringify(input.sources);
    this.database
      .prepare(
        `UPDATE paired_devices SET sources = ?
          WHERE id = ? AND owner_id = ? AND agent_id = ? AND status = 'active'
            AND sources IS NOT ?`,
      )
      .run(sources, input.deviceId, input.ownerId, input.agentId, sources);
  }

  private listSources(input: PairedDeviceScope): readonly SharingDevice[] {
    const rows = this.database
      .prepare(
        `SELECT id AS deviceId, name, sources FROM paired_devices
          WHERE owner_id = ? AND agent_id = ? AND status = 'active' AND sources IS NOT NULL
          ORDER BY paired_at, id`,
      )
      .all(input.ownerId, input.agentId) as {
      readonly deviceId: string;
      readonly name: string;
      readonly sources: string;
    }[];
    return rows.map((row) => ({ ...row, sources: JSON.parse(row.sources) as DeviceSources }));
  }

  private renameDevice(input: Input<"renameDevice">): PairedDevice {
    const name = input.name.trim();
    if (name.length === 0 || [...name].length > 64)
      this.fail("PORT_INVALID_OPERATION", "Paired device name is invalid");
    return this.database.transaction(() => {
      const device = this.scoped(input);
      if (device.status === "revoked")
        return this.fail("PORT_CONFLICT", "A revoked device cannot be renamed");
      this.database
        .prepare("UPDATE paired_devices SET name = ?, revision = revision + 1 WHERE id = ?")
        .run(name, device.id);
      if (device.webDeviceId)
        this.database
          .prepare("UPDATE devices SET label = ?, revision = revision + 1 WHERE id = ?")
          .run(name, device.webDeviceId);
      return this.requireDevice(device.id);
    })();
  }

  private revokeDevice(input: Input<"revokeDevice">): PairedDevice {
    const now = this.time(input.now);
    return this.database.transaction(() => {
      const device = this.scoped(input);
      if (device.status === "revoked") return device;
      this.database
        .prepare(
          `UPDATE paired_devices SET status = 'revoked', revoked_at = ?, revision = revision + 1
            WHERE id = ?`,
        )
        .run(now, device.id);
      this.database.prepare("DELETE FROM device_request_nonces WHERE device_id = ?").run(device.id);
      disablePushForRevokedDevices(this.database, [device.id], now);
      this.database.prepare("DELETE FROM device_upload_grants WHERE device_id = ?").run(device.id);
      if (device.webDeviceId !== null) {
        this.database
          .prepare(
            `UPDATE product_sessions
                SET status = 'revoked', revoked_at = ?, revision = revision + 1
              WHERE device_id = ? AND status = 'active'`,
          )
          .run(now, device.webDeviceId);
        this.database
          .prepare(
            `UPDATE devices SET status = 'revoked', revision = revision + 1
              WHERE id = ? AND status = 'active'`,
          )
          .run(device.webDeviceId);
      }
      return this.requireDevice(device.id);
    })();
  }

  private readRequester(deviceId: string): PairedDeviceRequester | undefined {
    const device = this.readDevice(deviceId);
    if (!device) return undefined;
    const session = this.database
      .prepare(
        `SELECT id, owner_id AS ownerId, device_id AS deviceId,
            authentication_ref AS authenticationRef, status
          FROM product_sessions WHERE id = ?`,
      )
      .get(device.webSessionId) as PairedDeviceRequester["session"] | undefined;
    return Object.freeze({ device, session: session ?? null });
  }

  private listNonces(deviceId: string): readonly DeviceRequestNonce[] {
    return this.database
      .prepare(
        `SELECT nonce, expires_at AS expiresAt FROM device_request_nonces
          WHERE device_id = ? ORDER BY expires_at`,
      )
      .all(deviceId) as DeviceRequestNonce[];
  }

  private recordRequests(devices: readonly DeviceRequestRecord[]): void {
    this.database.transaction(() => {
      const expire = this.database.prepare(
        "DELETE FROM device_request_nonces WHERE device_id = ? AND expires_at <= ?",
      );
      const keep = this.database.prepare(
        `INSERT INTO device_request_nonces (device_id, nonce, expires_at)
         SELECT id, ?, ? FROM paired_devices WHERE id = ? AND status <> 'revoked'
         ON CONFLICT (device_id, nonce) DO NOTHING`,
      );
      const touch = this.database.prepare(
        `UPDATE paired_devices SET last_seen_at = ?
          WHERE id = ? AND (last_seen_at IS NULL OR last_seen_at < ?)`,
      );
      for (const { deviceId, lastSeenAt, nonces } of devices) {
        const seenAt = this.time(lastSeenAt);
        expire.run(deviceId, seenAt);
        for (const { nonce, expiresAt } of nonces) keep.run(nonce, this.time(expiresAt), deviceId);
        touch.run(seenAt, deviceId, seenAt);
      }
    })();
  }

  private readSetupCodeLock(input: PairedDeviceScope): string | undefined {
    const row = this.database
      .prepare(
        `SELECT locked_until AS lockedUntil FROM sign_in_setup_code_attempts
          WHERE owner_id = ? AND agent_id = ?`,
      )
      .get(input.ownerId, input.agentId) as { lockedUntil: string | null } | undefined;
    return row?.lockedUntil ?? undefined;
  }

  private recordWrongSetupCode(input: Input<"recordWrongSetupCode">): {
    readonly lockedUntil?: string;
  } {
    const lockedUntil = this.time(input.lockedUntil);
    if (!Number.isSafeInteger(input.wrongAttemptLimit) || input.wrongAttemptLimit < 1)
      this.fail("PORT_INVALID_OPERATION", "Setup code attempt limit is invalid");
    return this.database.transaction(() => {
      const row = this.database
        .prepare(
          `INSERT INTO sign_in_setup_code_attempts (owner_id, agent_id, wrong_attempts, locked_until)
           VALUES (?, ?, 1, NULL)
           ON CONFLICT (owner_id, agent_id) DO UPDATE SET wrong_attempts = wrong_attempts + 1
           RETURNING wrong_attempts AS wrongAttempts`,
        )
        .get(input.ownerId, input.agentId) as { wrongAttempts: number };
      if (row.wrongAttempts < input.wrongAttemptLimit) return Object.freeze({});
      this.database
        .prepare(
          `UPDATE sign_in_setup_code_attempts SET wrong_attempts = 0, locked_until = ?
            WHERE owner_id = ? AND agent_id = ?`,
        )
        .run(lockedUntil, input.ownerId, input.agentId);
      return Object.freeze({ lockedUntil });
    })();
  }

  private clearWrongSetupCodes(input: PairedDeviceScope): void {
    this.database
      .prepare("DELETE FROM sign_in_setup_code_attempts WHERE owner_id = ? AND agent_id = ?")
      .run(input.ownerId, input.agentId);
  }
}
