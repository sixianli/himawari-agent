import type { AgentId, OwnerId } from "@himawari-agent/domain";
import type { ProductSessionRecord } from "./identity.js";

export const PAIRED_DEVICE_KINDS = ["iphone", "watch", "mac"] as const;
export type PairedDeviceKind = (typeof PAIRED_DEVICE_KINDS)[number];

export const PAIRED_DEVICE_RELEASE_CHANNELS = [
  "direct",
  "testflight",
  "app_store",
  "mac_direct",
] as const;
export type PairedDeviceReleaseChannel = (typeof PAIRED_DEVICE_RELEASE_CHANNELS)[number];

export const PAIRED_DEVICE_STATUSES = ["pending", "active", "revoked"] as const;
export type PairedDeviceStatus = (typeof PAIRED_DEVICE_STATUSES)[number];

export interface PairedDeviceScope {
  readonly ownerId: OwnerId;
  readonly agentId: AgentId;
}

export const DEVICE_ACCESS_STATES = ["not_asked", "denied", "off", "allowed", "unknown"] as const;

export interface DeviceAccessState {
  readonly id: string;
  readonly name: Readonly<Record<string, string>>;
  readonly state: (typeof DEVICE_ACCESS_STATES)[number];
}

export interface PairedDevice extends PairedDeviceScope {
  readonly id: string;
  readonly revision: number;
  readonly kind: PairedDeviceKind;
  readonly name: string;
  readonly releaseChannel: PairedDeviceReleaseChannel;
  readonly devicePublicKey: string;
  readonly confirmPublicKey: string;
  readonly status: PairedDeviceStatus;
  readonly supportedActions: readonly string[];
  readonly access?: readonly DeviceAccessState[] | null;
  readonly webDeviceId: string | null;
  readonly webSessionId: string | null;
  readonly pairedAt: string;
  readonly confirmedAt: string | null;
  readonly revokedAt: string | null;
  readonly lastSeenAt: string | null;
}

export const DEVICE_MESSAGES_STATES = ["on", "off", "not_allowed"] as const;
export type DeviceMessagesState = (typeof DEVICE_MESSAGES_STATES)[number];

export interface DeviceFolder {
  readonly name: string;
  readonly canChange: boolean;
}

export interface DeviceSources {
  readonly messages: DeviceMessagesState;
  readonly folders: readonly DeviceFolder[];
}

export interface SharingDevice {
  readonly deviceId: string;
  readonly name: string;
  readonly sources: DeviceSources;
}

export interface OwnerPasskey extends PairedDeviceScope {
  readonly credentialId: string;
  readonly publicKey: string;
  readonly signCount: number;
  readonly transports: readonly string[];
  readonly backedUp: boolean;
  readonly createdAt: string;
  readonly lastUsedAt: string | null;
}

export interface SignedInDeviceInput {
  readonly id: string;
  readonly kind: PairedDeviceKind;
  readonly name: string;
  readonly releaseChannel: PairedDeviceReleaseChannel;
  readonly devicePublicKey: string;
  readonly confirmPublicKey: string;
  readonly webDeviceId: string;
  readonly webSessionId: string;
  readonly webAuthenticationRef: string;
}

export type SignInPasskeyInput =
  | {
      readonly kind: "created";
      readonly setupCodeHash: string;
      readonly credentialId: string;
      readonly publicKey: string;
      readonly signCount: number;
      readonly transports: readonly string[];
      readonly backedUp: boolean;
    }
  | {
      readonly kind: "used";
      readonly credentialId: string;
      readonly signCount: number;
      readonly backedUp: boolean;
    };

export interface AddedPasskeyInput {
  readonly credentialId: string;
  readonly publicKey: string;
  readonly signCount: number;
  readonly transports: readonly string[];
  readonly backedUp: boolean;
}

export type AddPasskeyResult =
  | { readonly kind: "added"; readonly passkey: OwnerPasskey }
  | { readonly kind: "passkey_exists" }
  | { readonly kind: "device_inactive" };

export type SignInDeviceResult =
  | { readonly kind: "signed_in"; readonly device: PairedDevice }
  | { readonly kind: "setup_code_used" }
  | { readonly kind: "passkey_unknown" }
  | { readonly kind: "passkey_exists" };

export interface PairedDeviceRequester {
  readonly device: PairedDevice;
  readonly session: Pick<
    ProductSessionRecord,
    "id" | "ownerId" | "deviceId" | "authenticationRef" | "status"
  > | null;
}

export interface DeviceRequestNonce {
  readonly nonce: string;
  readonly expiresAt: string;
}

export interface DeviceRequestRecord {
  readonly deviceId: string;
  readonly lastSeenAt: string;
  readonly nonces: readonly DeviceRequestNonce[];
}

export interface PairedDeviceStorePort {
  listPasskeys(input: PairedDeviceScope): Promise<readonly OwnerPasskey[]>;
  readPasskey(credentialId: string): Promise<OwnerPasskey | undefined>;
  signInDevice(
    input: PairedDeviceScope & {
      readonly now: string;
      readonly passkey: SignInPasskeyInput;
      readonly device: SignedInDeviceInput;
    },
  ): Promise<SignInDeviceResult>;
  addPasskey(
    input: PairedDeviceScope & {
      readonly now: string;
      readonly deviceId: string;
      readonly passkey: AddedPasskeyInput;
    },
  ): Promise<AddPasskeyResult>;
  readDevice(deviceId: string): Promise<PairedDevice | undefined>;
  listDevices(input: PairedDeviceScope): Promise<readonly PairedDevice[]>;
  renameDevice(
    input: PairedDeviceScope & {
      readonly deviceId: string;
      readonly expectedRevision: number;
      readonly name: string;
    },
  ): Promise<PairedDevice>;
  revokeDevice(
    input: PairedDeviceScope & {
      readonly deviceId: string;
      readonly expectedRevision: number;
      readonly now: string;
    },
  ): Promise<PairedDevice>;
  recordSources(
    input: PairedDeviceScope & { readonly deviceId: string; readonly sources: DeviceSources },
  ): Promise<void>;
  listSources(input: PairedDeviceScope): Promise<readonly SharingDevice[]>;
  readRequester(deviceId: string): Promise<PairedDeviceRequester | undefined>;
  listNonces(deviceId: string): Promise<readonly DeviceRequestNonce[]>;
  recordRequests(devices: readonly DeviceRequestRecord[]): Promise<void>;
  readSetupCodeLock(input: PairedDeviceScope): Promise<string | undefined>;
  recordWrongSetupCode(
    input: PairedDeviceScope & {
      readonly wrongAttemptLimit: number;
      readonly lockedUntil: string;
    },
  ): Promise<{ readonly lockedUntil?: string }>;
  clearWrongSetupCodes(input: PairedDeviceScope): Promise<void>;
}
