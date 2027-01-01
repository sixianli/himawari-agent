import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import {
  DEVICE_MESSAGES_STATES,
  type DeviceConfiguration,
  type DeviceFolder,
  type DeviceMessagesState,
  type DeviceSources,
  type GatewayAuthenticationContext,
  type PairedDevice,
  type PairedDeviceRequester,
  type PairedDeviceScope,
  type PairedDeviceStorePort,
  type SharingDevice,
} from "@himawari-agent/application";
import { normalizeDeviceName, type StandbyFact } from "@himawari-agent/gateway-contracts";
import { DeviceRequestLedger } from "./device-request-ledger.js";
import {
  DEVICE_SIGNATURE_ERROR_CODES,
  DeviceSignatureError,
  type DeviceSignedRequest,
  publicKeyFromSpkiBase64,
  verifyDeviceRequest,
} from "./device-request-signature.js";

export const PAIRED_DEVICE_ERROR_CODES = Object.freeze({
  PAIRING_REQUEST_INVALID: "DEVICE_PAIRING_REQUEST_INVALID",
  ACCOUNT_CLOSED: "DEVICE_ACCOUNT_CLOSED",
  ACCOUNT_ERASING: "DEVICE_ACCOUNT_ERASING",
  SETUP_CODE_INVALID: "DEVICE_SETUP_CODE_INVALID",
  SETUP_CODE_EXPIRED: "DEVICE_SETUP_CODE_EXPIRED",
  SETUP_CODE_ATTEMPTS: "DEVICE_SETUP_CODE_ATTEMPTS",
  SIGN_IN_FLOW_EXPIRED: "DEVICE_SIGN_IN_FLOW_EXPIRED",
  PASSKEY_REJECTED: "DEVICE_PASSKEY_REJECTED",
  CONFIRMATION_REQUIRED: "DEVICE_CONFIRMATION_REQUIRED",
  DEVICE_PENDING: "DEVICE_PENDING",
  DEVICE_REVOKED: "DEVICE_REVOKED",
  OWNER_INACTIVE: "DEVICE_OWNER_INACTIVE",
  NONCE_REPLAYED: "DEVICE_NONCE_REPLAYED",
  NONCE_STORE_FULL: "DEVICE_NONCE_STORE_FULL",
  PATH_NOT_ALLOWED: "DEVICE_PATH_NOT_ALLOWED",
  BODY_TOO_LARGE: "DEVICE_BODY_TOO_LARGE",
  REQUEST_INVALID: "DEVICE_REQUEST_INVALID",
  BATCH_TOO_LARGE: "DEVICE_BATCH_TOO_LARGE",
  UPLOAD_GRANT_INVALID: "DEVICE_UPLOAD_GRANT_INVALID",
  UPLOAD_GRANT_EXPIRED: "DEVICE_UPLOAD_GRANT_EXPIRED",
  UPLOAD_GRANT_PATH: "DEVICE_UPLOAD_GRANT_PATH",
  UPLOAD_DIGEST_MISMATCH: "DEVICE_UPLOAD_DIGEST_MISMATCH",
  UPLOAD_TOO_LARGE: "DEVICE_UPLOAD_TOO_LARGE",
  UPLOAD_EXPANDED_TOO_LARGE: "DEVICE_UPLOAD_EXPANDED_TOO_LARGE",
  UPLOAD_BATCH_USED: "DEVICE_UPLOAD_BATCH_USED",
  UPLOAD_IN_PROGRESS: "DEVICE_UPLOAD_IN_PROGRESS",
  FILE_UPLOAD_UNKNOWN: "DEVICE_FILE_UPLOAD_UNKNOWN",
  FILE_UPLOAD_CONFLICT: "DEVICE_FILE_UPLOAD_CONFLICT",
  FILE_UPLOAD_OFFSET: "DEVICE_FILE_UPLOAD_OFFSET",
  FILE_UPLOAD_INCOMPLETE: "DEVICE_FILE_UPLOAD_INCOMPLETE",
  FILE_THREAD_UNKNOWN: "DEVICE_FILE_THREAD_UNKNOWN",
  FILE_IMAGE_UNREADABLE: "DEVICE_FILE_IMAGE_UNREADABLE",
  LIMIT_REACHED: "DEVICE_LIMIT_REACHED",
  SETTINGS_INVALID: "PERCEPTION_SETTINGS_INVALID",
  CHALLENGE_INVALID: "DEVICE_CHALLENGE_INVALID",
} as const);

export type PairedDeviceErrorCode =
  (typeof PAIRED_DEVICE_ERROR_CODES)[keyof typeof PAIRED_DEVICE_ERROR_CODES];

export class PairedDeviceError extends Error {
  readonly code: PairedDeviceErrorCode;
  readonly statusCode: number;
  readonly details: Readonly<Record<string, number | string>>;

  constructor(
    code: PairedDeviceErrorCode,
    statusCode: number,
    details: Readonly<Record<string, number | string>> = {},
  ) {
    super(code);
    this.name = "PairedDeviceError";
    this.code = code;
    this.statusCode = statusCode;
    this.details = details;
  }
}

export interface PairedDeviceServiceOptions {
  readonly store: PairedDeviceStorePort;
  readonly configuration: () => DeviceConfiguration;
  readonly ownerActive: (scope: PairedDeviceScope) => Promise<boolean>;
  readonly ownerSubject?: (scope: PairedDeviceScope) => Promise<string | undefined>;
  readonly now?: () => Date;
  readonly randomBytes?: (size: number) => Buffer;
  readonly onWarning?: (warning: PairedDeviceWarning) => void;
  readonly prepareRevoke?: (deviceId: string) => Promise<(() => Promise<void>) | undefined>;
}

export type PairedDeviceWarning =
  | {
      readonly event: "device.nonce_store_full";
      readonly deviceId: string;
      readonly retained: number;
    }
  | { readonly event: "device.requests_not_recorded"; readonly code: string }
  | DeviceStreamDiagnostic
  | DeviceReadProblem
  | DeviceStandbyFact;

export type DeviceStandbyFact = StandbyFact & {
  readonly event: "device.standby";
  readonly deviceId: string;
};

export const DEVICE_READ_PROBLEM_SOURCES = [
  "perception_upload",
  "mirror_upload",
  "health",
  "contacts",
] as const;

export interface DeviceReadProblem {
  readonly event: "device.read_failed";
  readonly deviceId: string;
  readonly source: (typeof DEVICE_READ_PROBLEM_SOURCES)[number];
  readonly code: string;
  readonly failures: number;
  readonly sinceSeconds: number;
}

const READ_PROBLEM_CODE = /^[A-Z][A-Z0-9_]{0,63}$/u;
const READ_PROBLEM_MAXIMUM_COUNT = 1_000_000;
const READ_PROBLEM_MAXIMUM_SECONDS = 366 * 86_400;

export function deviceReadProblem(
  deviceId: string,
  body: Readonly<Record<string, unknown>>,
): DeviceReadProblem | undefined {
  const { source, code, failures, sinceSeconds } = body;
  if (
    Object.keys(body).some(
      (key) => !["source", "code", "failures", "sinceSeconds"].includes(key),
    ) ||
    !(DEVICE_READ_PROBLEM_SOURCES as readonly unknown[]).includes(source) ||
    typeof code !== "string" ||
    !READ_PROBLEM_CODE.test(code) ||
    !Number.isSafeInteger(failures) ||
    (failures as number) < 1 ||
    (failures as number) > READ_PROBLEM_MAXIMUM_COUNT ||
    !Number.isSafeInteger(sinceSeconds) ||
    (sinceSeconds as number) < 0 ||
    (sinceSeconds as number) > READ_PROBLEM_MAXIMUM_SECONDS
  )
    return undefined;
  return {
    event: "device.read_failed",
    deviceId,
    source: source as DeviceReadProblem["source"],
    code,
    failures: failures as number,
    sinceSeconds: sinceSeconds as number,
  };
}

const FOLDERS_PER_DEVICE = 200;
const FOLDER_NAME_CHARACTERS = 255;

function deviceFolder(value: unknown): DeviceFolder | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const { name, canChange, ...rest } = value as Record<string, unknown>;
  return typeof name === "string" &&
    name.trim() !== "" &&
    [...name].length <= FOLDER_NAME_CHARACTERS &&
    typeof canChange === "boolean" &&
    Object.keys(rest).length === 0
    ? { name, canChange }
    : undefined;
}

function deviceSources(value: unknown): DeviceSources | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const { messages, folders, ...rest } = value as Record<string, unknown>;
  if (
    !(DEVICE_MESSAGES_STATES as readonly unknown[]).includes(messages) ||
    !Array.isArray(folders) ||
    folders.length > FOLDERS_PER_DEVICE ||
    Object.keys(rest).length > 0
  )
    return undefined;
  const kept = folders.flatMap((folder) => deviceFolder(folder) ?? []);
  return kept.length === folders.length
    ? { messages: messages as DeviceMessagesState, folders: kept }
    : undefined;
}

export interface DeviceStreamDiagnostic {
  readonly event: "device.stream_opened" | "device.stream_closed" | "device.stream_replaced";
  readonly deviceId: string;
  readonly path: string;
  readonly heldSeconds?: number;
  readonly lastDrop?: string;
  readonly lastConnected?: number;
  readonly lastStatus?: number;
  readonly lastError?: number;
  readonly offline?: number;
  readonly attempts?: number;
}

const WARNING_INTERVAL_MILLISECONDS = 60_000;
const REQUESTS_NOT_RECORDED = "device.requests_not_recorded";

export interface AuthenticatedDeviceRequest {
  readonly device: PairedDevice;
  readonly confirmed: boolean;
  readonly authentication: GatewayAuthenticationContext;
}

const CHALLENGE_RANDOM_BYTES = 12;
const CHALLENGE_MAC_BYTES = 18;
const CHALLENGE_BYTES = 4 + CHALLENGE_RANDOM_BYTES + CHALLENGE_MAC_BYTES;

function usableSession({
  device,
  session,
}: PairedDeviceRequester): PairedDeviceRequester["session"] {
  return session?.status === "active" && session.ownerId === device.ownerId ? session : null;
}

export class PairedDeviceService {
  readonly #options: PairedDeviceServiceOptions;
  readonly #warnedAt = new Map<string, number>();
  readonly #ledger: DeviceRequestLedger;
  readonly #challengeKey: Buffer;

  constructor(options: PairedDeviceServiceOptions) {
    this.#options = options;
    this.#challengeKey = (options.randomBytes ?? randomBytes)(32);
    this.#ledger = new DeviceRequestLedger(options.store, (error) => this.#reportUnrecorded(error));
  }

  settled(): Promise<void> {
    return this.#ledger.settled();
  }

  #reportUnrecorded(error: unknown): void {
    const now = this.#now().getTime();
    const warned = this.#warnedAt.get(REQUESTS_NOT_RECORDED);
    if (warned !== undefined && now - warned < WARNING_INTERVAL_MILLISECONDS) return;
    this.#warnedAt.set(REQUESTS_NOT_RECORDED, now);
    this.#options.onWarning?.({
      event: REQUESTS_NOT_RECORDED,
      code: (error as { readonly code?: string } | undefined)?.code ?? "UNKNOWN",
    });
  }

  reportStream(diagnostic: DeviceStreamDiagnostic): void {
    this.#options.onWarning?.(diagnostic);
  }

  reportReadProblem(problem: DeviceReadProblem, now: number): void {
    const key = `${problem.deviceId}:read:${problem.source}`;
    const warned = this.#warnedAt.get(key);
    if (warned !== undefined && now - warned < WARNING_INTERVAL_MILLISECONDS) return;
    this.#warnedAt.set(key, now);
    this.#options.onWarning?.(problem);
  }

  reportStandby(deviceId: string, facts: readonly StandbyFact[]): void {
    for (const fact of facts)
      this.#options.onWarning?.({ ...fact, event: "device.standby", deviceId });
  }

  #now(): Date {
    return (this.#options.now ?? (() => new Date()))();
  }

  #random(size: number): Buffer {
    return (this.#options.randomBytes ?? randomBytes)(size);
  }

  list(scope: PairedDeviceScope): Promise<readonly PairedDevice[]> {
    return this.#options.store.listDevices(scope);
  }

  rename(
    scope: PairedDeviceScope & {
      readonly deviceId: string;
      readonly expectedRevision: number;
      readonly name: string;
    },
  ): Promise<PairedDevice> {
    const name = normalizeDeviceName(scope.name);
    if (name === null)
      throw new PairedDeviceError(PAIRED_DEVICE_ERROR_CODES.PAIRING_REQUEST_INVALID, 400);
    return this.#options.store.renameDevice({ ...scope, name });
  }

  sources(scope: PairedDeviceScope): Promise<readonly SharingDevice[]> {
    return this.#options.store.listSources(scope);
  }

  async recordSources(device: PairedDevice, reported: unknown): Promise<boolean> {
    const sources = deviceSources(reported);
    if (!sources) return false;
    await this.#options.store.recordSources({
      ownerId: device.ownerId,
      agentId: device.agentId,
      deviceId: device.id,
      sources,
    });
    return true;
  }

  async revoke(
    scope: PairedDeviceScope & { readonly deviceId: string; readonly expectedRevision: number },
  ): Promise<PairedDevice> {
    const afterRevoke = await this.#options.prepareRevoke?.(scope.deviceId).catch(() => undefined);
    const device = await this.#options.store.revokeDevice({
      ...scope,
      now: this.#now().toISOString(),
    });
    this.#warnedAt.delete(device.id);
    this.#ledger.forget(device.id);
    await afterRevoke?.().catch(() => undefined);
    return device;
  }

  #challengeMac(deviceId: string, head: Buffer): Buffer {
    return createHmac("sha256", this.#challengeKey)
      .update(deviceId)
      .update("\n")
      .update(head)
      .digest()
      .subarray(0, CHALLENGE_MAC_BYTES);
  }

  issueConfirmChallenge(deviceId: string): {
    readonly challenge: string;
    readonly expiresAt: string;
  } {
    const now = this.#now();
    const expiresAtSeconds =
      Math.floor(now.getTime() / 1000) + this.#options.configuration().signatureToleranceSeconds;
    const head = Buffer.alloc(4 + CHALLENGE_RANDOM_BYTES);
    head.writeUInt32BE(expiresAtSeconds, 0);
    this.#random(CHALLENGE_RANDOM_BYTES).copy(head, 4);
    return Object.freeze({
      challenge: Buffer.concat([head, this.#challengeMac(deviceId, head)]).toString("base64url"),
      expiresAt: new Date(expiresAtSeconds * 1000).toISOString(),
    });
  }

  #challengeValid(deviceId: string, challenge: string, now: Date): boolean {
    const bytes = Buffer.from(challenge, "base64url");
    if (bytes.length !== CHALLENGE_BYTES || bytes.toString("base64url") !== challenge) return false;
    const head = bytes.subarray(0, 4 + CHALLENGE_RANDOM_BYTES);
    const mac = bytes.subarray(4 + CHALLENGE_RANDOM_BYTES);
    if (!timingSafeEqual(mac, this.#challengeMac(deviceId, head))) return false;
    return Math.floor(now.getTime() / 1000) <= head.readUInt32BE(0);
  }

  async authenticate(input: {
    readonly request: DeviceSignedRequest;
    readonly expectedAuthority: string;
    readonly requireConfirm?: boolean;
    readonly repeatable?: { readonly maximumAgeSeconds: number };
  }): Promise<AuthenticatedDeviceRequest> {
    const configuration = this.#options.configuration();
    const now = this.#now();
    let requester: PairedDeviceRequester | undefined;
    const verified = await verifyDeviceRequest({
      request: input.request,
      expectedAuthority: input.expectedAuthority,
      toleranceSeconds: configuration.signatureToleranceSeconds,
      ...(input.repeatable ? { maximumAgeSeconds: input.repeatable.maximumAgeSeconds } : {}),
      now,
      requireConfirm: input.requireConfirm ?? false,
      lookupKeys: async (deviceId) => {
        requester = await this.#options.store.readRequester(deviceId);
        if (!requester) return undefined;
        const { device } = requester;
        await this.#assertOwnerActive(device);
        return {
          device: publicKeyFromSpkiBase64(device.devicePublicKey),
          confirm: publicKeyFromSpkiBase64(device.confirmPublicKey),
        };
      },
    });
    const known = requester as PairedDeviceRequester | undefined;
    if (!known) throw new DeviceSignatureError(DEVICE_SIGNATURE_ERROR_CODES.KEY_UNKNOWN);
    const current = known.device;
    if (verified.confirmed && !this.#challengeValid(current.id, verified.nonce, now))
      throw new PairedDeviceError(PAIRED_DEVICE_ERROR_CODES.CHALLENGE_INVALID, 401);
    const session = this.#activeSession(known);
    const nonce = input.repeatable
      ? "repeatable"
      : await this.#ledger.admit({
          deviceId: current.id,
          nonce: verified.nonce,
          now,
          expiresAt: new Date(now.getTime() + 2 * configuration.signatureToleranceSeconds * 1000),
          maximumRetained: configuration.limits["device.nonce.retained"],
        });
    if (nonce === "repeatable") this.#ledger.seen(current.id, now);
    if (nonce === "replayed")
      throw new PairedDeviceError(PAIRED_DEVICE_ERROR_CODES.NONCE_REPLAYED, 401);
    if (nonce === "full") {
      const warned = this.#warnedAt.get(current.id);
      if (warned === undefined || now.getTime() - warned >= WARNING_INTERVAL_MILLISECONDS) {
        this.#warnedAt.set(current.id, now.getTime());
        this.#options.onWarning?.({
          event: "device.nonce_store_full",
          deviceId: current.id,
          retained: configuration.limits["device.nonce.retained"],
        });
      }
      throw new PairedDeviceError(PAIRED_DEVICE_ERROR_CODES.NONCE_STORE_FULL, 429);
    }
    const authentication: GatewayAuthenticationContext = {
      subjectId: current.ownerId,
      ownerId: current.ownerId,
      deviceId: session.deviceId,
      authenticatedAt: now.toISOString(),
      authenticationRef: session.authenticationRef,
      sessionId: session.id,
    };
    const externalSubjectRef = verified.confirmed
      ? await this.#options.ownerSubject?.({ ownerId: current.ownerId, agentId: current.agentId })
      : undefined;
    return Object.freeze({
      device: current,
      confirmed: verified.confirmed,
      authentication: Object.freeze(
        externalSubjectRef
          ? {
              ...authentication,
              recentAuthenticationEvidence: Object.freeze({
                source: "device_confirmation_key" as const,
                externalSubjectRef,
                ownerId: session.ownerId,
                deviceId: session.deviceId,
                authenticationRef: session.authenticationRef,
                authenticatedAt: now.toISOString(),
                expiresAt: new Date(
                  now.getTime() + configuration.signatureToleranceSeconds * 1000,
                ).toISOString(),
              }),
            }
          : authentication,
      ),
    });
  }

  async authenticateStored(deviceId: string): Promise<AuthenticatedDeviceRequest> {
    const now = this.#now();
    const known = await this.#options.store.readRequester(deviceId);
    if (!known) throw new PairedDeviceError(PAIRED_DEVICE_ERROR_CODES.DEVICE_REVOKED, 403);
    const { device } = known;
    await this.#assertOwnerActive(device);
    const session = this.#activeSession(known);
    this.#ledger.seen(device.id, now);
    return Object.freeze({
      device,
      confirmed: false,
      authentication: Object.freeze({
        subjectId: device.ownerId,
        ownerId: device.ownerId,
        deviceId: session.deviceId,
        authenticatedAt: now.toISOString(),
        authenticationRef: session.authenticationRef,
        sessionId: session.id,
      }),
    });
  }

  async stillActive(deviceId: string): Promise<boolean> {
    const known = await this.#options.store.readRequester(deviceId);
    if (known?.device.status !== "active" || !usableSession(known)) return false;
    const { ownerId, agentId } = known.device;
    return this.#options.ownerActive({ ownerId, agentId });
  }

  async #assertOwnerActive({ ownerId, agentId }: PairedDevice): Promise<void> {
    if (!(await this.#options.ownerActive({ ownerId, agentId })))
      throw new PairedDeviceError(PAIRED_DEVICE_ERROR_CODES.OWNER_INACTIVE, 403);
  }

  #activeSession(known: PairedDeviceRequester): NonNullable<PairedDeviceRequester["session"]> {
    const { device } = known;
    if (device.status === "revoked")
      throw new PairedDeviceError(PAIRED_DEVICE_ERROR_CODES.DEVICE_REVOKED, 403);
    if (device.status !== "active" || device.webSessionId === null)
      throw new PairedDeviceError(PAIRED_DEVICE_ERROR_CODES.DEVICE_PENDING, 403);
    const session = usableSession(known);
    if (!session) throw new PairedDeviceError(PAIRED_DEVICE_ERROR_CODES.DEVICE_REVOKED, 403);
    return session;
  }
}
