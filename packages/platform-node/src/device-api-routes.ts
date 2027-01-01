import { createHash, randomBytes } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { rm } from "node:fs/promises";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import {
  type AgentThreadGatewayPort,
  ApplicationPortError,
  type AuditLedgerPort,
  type CallPicture,
  type ChatAppConnectionStatus,
  type ChatAppField,
  DEVICE_ACTION_ID_PATTERN,
  DEVICE_ACTION_OPEN_STATES,
  DEVICE_ACTION_RECORD_STATES,
  DEVICE_HARD_LIMIT_KEYS,
  DEVICE_HARD_LIMITS,
  DEVICE_MIRROR_KINDS,
  type DeviceActionService,
  type DeviceConfiguration,
  decideVoiceCommand,
  type GatewayAuthenticationContext,
  type HealthFallbackStatus,
  isVoiceScore,
  type OwnerScreen,
  type OwnerScreenBook,
  type PairedDevice,
  type PairedDeviceScope,
  PERCEPTION_RECORD_TYPES,
  PERCEPTION_SENSES,
  PERCEPTION_TEXT_MAXIMUM,
  PERCEPTION_UTTERANCE_ID_PATTERN,
  PHONE_VOICE_PROOF_PREFIX,
  type PhoneErrandDecision,
  type PhoneErrandNumbers,
  type PhoneErrandView,
  PORT_ERROR_CODES,
  parsePhoneErrandNumbers,
  parsePhoneErrandView,
  secretsInPicture,
  supportedScreen,
  supportedTimeZone,
  TALK_PROOF_PREFIX,
  type ThreadGatewayRequestMessage,
  type UploadGrantPurpose,
  type VaultService,
  VOICE_HEARD_NAME_MAXIMUM_CHARACTERS,
  VOICE_TRIGGERS,
  type VoiceEvidence,
  type VoiceGates,
  type VoiceTrigger,
  wordsLeftToRead,
} from "@himawari-agent/application";
import { CHAT_APP_NAME } from "@himawari-agent/domain";
import {
  CHAT_ATTACHMENTS_PER_MESSAGE,
  CHAT_IMAGE_DATA_URL,
  CHAT_IMAGE_DATA_URL_CHARACTERS,
  DATA_EXPORT_ID_PATTERN,
  HOME_LOCALES,
  parseStandbyFacts,
  parseVoicePictureLabel,
  parseVoicePictureWords,
  type StandbyFact,
  THREAD_GATEWAY_SCHEMA_VERSION,
  type ThreadExecutionEventsSubscription,
  type ThreadGatewayEvent,
  type ThreadGatewaySubscription,
  threadGatewayMessageSchema,
  type VoicePictureLabel,
  type VoicePictureWords,
} from "@himawari-agent/gateway-contracts";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { AccountDeletion } from "./account-deletion.js";
import { type DeviceActionHub, withDeviceActionSignals } from "./device-action-hub.js";
import type { DeviceBrowserChromeTokens } from "./device-browser-chrome.js";
import {
  classifyDeviceGatewayRequest,
  DEVICE_GATEWAY_ERROR_CODES,
  DEVICE_REFERENCE_PLACEHOLDER,
  type DeviceGatewayAuditFailure,
  DeviceGatewayError,
  type DeviceGateways,
  dispatchDeviceGatewayRequest,
} from "./device-gateway.js";
import {
  type DeviceNotificationHub,
  type DevicePresence,
  withDeviceNotifications,
} from "./device-notification-hub.js";
import { type DeviceProgramPort, readProgramVersion } from "./device-program.js";
import { DEVICE_PUSH_ERROR_CODES, DevicePushError, type DevicePushPort } from "./device-push.js";
import { claimedDeviceId, type DeviceSignedRequest } from "./device-request-signature.js";
import {
  DEVICE_SHARE_CONTENT_TYPE,
  DEVICE_SHARE_HEADER_MAXIMUM_BYTES,
  DEVICE_SHARE_PATH,
  DEVICE_SHARE_SIGNATURE_AGE_SECONDS,
  deviceShareMessageId,
  keepDeviceSharePart,
  parseDeviceSharePart,
} from "./device-shares.js";
import type { DeviceSignInService } from "./device-sign-in.js";
import { presentPairedDevice, registerSignInRoutes } from "./device-sign-in-routes.js";
import {
  type AuthenticatedDeviceRequest,
  type DeviceStreamDiagnostic,
  deviceReadProblem,
  PAIRED_DEVICE_ERROR_CODES,
  PairedDeviceError,
  type PairedDeviceService,
} from "./paired-device-service.js";
import type { AuthorizedUpload, PerceptionService } from "./perception-service.js";
import {
  SPEECH_ERROR_CODES,
  SpeechSynthesisError,
  type SpeechSynthesisPort,
} from "./speech-synthesis.js";
import {
  PLAIN_TEXT_MAXIMUM_CHARACTERS,
  parseTextAdmission,
  type TextAdmissionClassification,
} from "./text-admission.js";
import { type ThreadSignalHub, withThreadSignals } from "./thread-signal-hub.js";

const ISO_MILLISECONDS = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u;

const NOTIFICATION_ID = /^[A-Za-z0-9_-]{1,64}$/u;
const SETTLED_MAXIMUM_IDS = 200;

export const DEVICE_API_PREFIX = "/api/device/v1" as const;

const THREAD_ID_SEGMENT = "[A-Za-z0-9][A-Za-z0-9._:-]{0,127}";
const FILE_ID_SEGMENT = "[A-Za-z0-9](?:[A-Za-z0-9._:-]|%3[Aa]){0,127}";
const SEQUENCE_SEGMENT = "[1-9][0-9]{0,14}";
const ACTION_ID_SEGMENT = "dact_[0-9a-f]{32}";
const LOOK_PICTURE_SEGMENT = "[0-9a-f]{64}";
const LOOK_ID = /^[a-z0-9][a-z0-9_-]{0,63}$/u;

export const DEVICE_API_ROUTES = Object.freeze([
  { method: "GET", path: "sign-in", signed: false },
  { method: "POST", path: "sign-in/setup/options", signed: false },
  { method: "POST", path: "sign-in/setup/finish", signed: false },
  { method: "POST", path: "sign-in/options", signed: false },
  { method: "POST", path: "sign-in/finish", signed: false },
  { method: "GET", path: "account", signed: true },
  { method: "POST", path: "account/close", signed: true },
  { method: "GET", path: "devices", signed: true },
  { method: "POST", path: "devices/rename", signed: true },
  { method: "POST", path: "devices/revoke", signed: true },
  { method: "GET", path: "devices/sources", signed: true },
  { method: "POST", path: "devices/sources", signed: true },
  { method: "GET", path: "passkeys", signed: true },
  { method: "POST", path: "passkeys/options", signed: true },
  { method: "POST", path: "passkeys/finish", signed: true },
  { method: "GET", path: "config", signed: true },
  { method: "GET", path: "models", signed: true },
  { method: "GET", path: "models/jobs", signed: true },
  { method: "POST", path: "models/recheck", signed: true },
  { method: "GET", path: "stream", signed: true },
  { method: "POST", path: "messages", signed: true },
  { method: "POST", path: DEVICE_SHARE_PATH, signed: true },
  { method: "POST", path: "utterances/partial", signed: true },
  { method: "GET", path: "threads", signed: true },
  { method: "POST", path: "approvals/challenge", signed: true },
  { method: "POST", path: "approvals/respond", signed: true },
  { method: "POST", path: "push/register", signed: true },
  { method: "POST", path: "companions", signed: true },
  { method: "POST", path: "gateway", signed: true },
  { method: "GET", path: "home", signed: true },
  { method: "POST", path: "home/act", signed: true },
  { method: "POST", path: "payloads/text/new", signed: true },
  { method: "POST", path: "threads", signed: true },
  { method: "GET", path: "threads/{threadId}", signed: true },
  { method: "GET", path: "threads/{threadId}/execution-stream", signed: true },
  { method: "GET", path: "threads/{threadId}/runs/{runId}/execution", signed: true },
  {
    method: "GET",
    path: "threads/{threadId}/runs/{runId}/execution/images/{sequence}",
    signed: true,
  },
  { method: "GET", path: "threads/{threadId}/browser/live", signed: true },
  { method: "GET", path: "phone/calls/{callId}/live", signed: true },
  { method: "GET", path: "threads/{threadId}/voice", signed: true },
  { method: "GET", path: "voice/front", signed: false },
  { method: "GET", path: "threads/{threadId}/program", signed: true },
  { method: "POST", path: "threads/{threadId}/program/open", signed: true },
  { method: "GET", path: "threads/{threadId}/program/connection", signed: true },
  { method: "POST", path: "voice/pictures", signed: true },
  { method: "POST", path: "voice/pictures/words", signed: true },
  { method: "POST", path: "payloads/text", signed: true },
  { method: "POST", path: "attachments", signed: true },
  { method: "POST", path: "files/begin", signed: true },
  { method: "POST", path: "files/chunk", signed: true },
  { method: "POST", path: "files/complete", signed: true },
  { method: "POST", path: "voice-timing", signed: true },
  { method: "GET", path: "voice-timing", signed: true },
  { method: "POST", path: "uploads/begin", signed: true },
  { method: "POST", path: "perception", signed: true, uploadPurpose: "perception" },
  { method: "POST", path: "perception/media", signed: false, uploadPurpose: "media" },
  { method: "POST", path: "track", signed: true, uploadPurpose: "track" },
  { method: "POST", path: "mirror", signed: true },
  { method: "POST", path: "health/fallback", signed: true },
  { method: "POST", path: "health/fallback/delete", signed: true },
  { method: "GET", path: "usage", signed: true },
  { method: "GET", path: "perception/deletions", signed: true },
  { method: "GET", path: "data-export/archive", signed: true },
  { method: "GET", path: "files/content/{fileId}", signed: true },
  { method: "GET", path: "files/sent/{fileId}", signed: true },
  { method: "POST", path: "usage/report", signed: true },
  { method: "POST", path: "read-problems", signed: true },
  { method: "POST", path: "standby/facts", signed: true },
  { method: "GET", path: "actions", signed: true },
  { method: "POST", path: "actions/claim", signed: true },
  { method: "POST", path: "actions/result", signed: true },
  { method: "POST", path: "actions/files/begin", signed: true },
  { method: "POST", path: "actions/files/chunk", signed: true },
  { method: "POST", path: "actions/files/complete", signed: true },
  { method: "POST", path: "actions/phone-errand/step", signed: true },
  { method: "POST", path: "actions/phone-errand/numbers", signed: true },
  { method: "GET", path: "actions/files/content/{actionId}", signed: true },
  { method: "POST", path: "actions/open", signed: true },
  { method: "POST", path: "presence", signed: true },
  { method: "POST", path: "time-zone", signed: true },
  { method: "POST", path: "notifications/settled", signed: true },
  { method: "POST", path: "actions/supported", signed: true },
  { method: "POST", path: "actions/undo", signed: true },
  { method: "GET", path: "vault", signed: true },
  { method: "GET", path: "vault/usage", signed: true },
  { method: "POST", path: "vault/change", signed: true },
  { method: "POST", path: "vault/approve", signed: true },
  { method: "POST", path: "vault/deny", signed: true },
  { method: "GET", path: "vault/codes", signed: true },
  { method: "POST", path: "vault/codes/answer", signed: true },
  { method: "POST", path: "vault/codes/decline", signed: true },
  { method: "GET", path: "browser/sites", signed: true },
  { method: "POST", path: "browser/sites/sign-out", signed: true },
  { method: "GET", path: "browser/kept-sites", signed: true },
  { method: "POST", path: "browser/kept-sites/clear", signed: true },
  { method: "POST", path: "browser/sign-in", signed: true },
  { method: "POST", path: "passwords/said", signed: true },
  { method: "POST", path: "passwords/open", signed: true },
  { method: "POST", path: "passwords/saved", signed: true },
  { method: "POST", path: "passwords/saved/open", signed: true },
  { method: "GET", path: "browser/chrome", signed: true },
  { method: "POST", path: "browser/chrome/token", signed: true },
  { method: "GET", path: "browser/chrome/socket", signed: false },
  { method: "GET", path: "speech", signed: true },
  { method: "POST", path: "speech", signed: true },
  { method: "POST", path: "connections/list", signed: true },
  { method: "POST", path: "connections/authorization", signed: true },
  { method: "POST", path: "connections/authorization/complete", signed: true },
  { method: "POST", path: "connections/disconnect", signed: true },
  { method: "POST", path: "connections/add", signed: true },
  { method: "POST", path: "connections/remove", signed: true },
  { method: "POST", path: "chat-apps/list", signed: true },
  { method: "POST", path: "chat-apps/read", signed: true },
  { method: "POST", path: "chat-apps/connect", signed: true },
  { method: "POST", path: "chat-apps/disconnect", signed: true },
  { method: "POST", path: "services/logo", signed: true },
  { method: "GET", path: "looks", signed: true },
  { method: "POST", path: "looks/choose", signed: true },
  { method: "GET", path: "looks/pictures/{digest}", signed: true },
] as const);

export const DEVICE_UPLOAD_GRANT_HEADER = "himawari-upload-grant" as const;

const DEVICE_UPLOAD_PURPOSES: ReadonlyMap<string, UploadGrantPurpose> = new Map(
  DEVICE_API_ROUTES.flatMap((route) =>
    "uploadPurpose" in route ? [[route.path, route.uploadPurpose] as const] : [],
  ),
);

const DEVICE_ROUTE_PATTERNS = DEVICE_API_ROUTES.map((route) => ({
  method: route.method,
  pattern: new RegExp(
    `^${route.path.replace("{threadId}", THREAD_ID_SEGMENT).replace("{runId}", THREAD_ID_SEGMENT).replace("{callId}", THREAD_ID_SEGMENT).replace("{fileId}", FILE_ID_SEGMENT).replace("{sequence}", SEQUENCE_SEGMENT).replace("{actionId}", ACTION_ID_SEGMENT).replace("{digest}", LOOK_PICTURE_SEGMENT)}$`,
    "u",
  ),
}));

export const DEVICE_PAYLOAD_TEXT_MAXIMUM_REFS = 100;
export const DEVICE_ACTION_VIEW_LIMIT = 100;
const DEVICE_ACTION_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u;
export const DEVICE_PAYLOAD_TEXT_RESPONSE_BYTES = 4 * 1024 * 1024;

export const DEVICE_THREAD_EVENT_TYPES: ReadonlySet<string> = new Set([
  "thread.create",
  "thread.rename",
  "thread.restore",
  "thread.trash",
  "thread.delete_permanently",
  "thread.message.submit",
  "thread.message.submit_configured",
  "thread.message.commit_assistant",
  "thread.run.cancel",
  "thread.task.resolve",
]);

const MESSAGE_ID_PATTERN = /^[A-Za-z0-9_-]{16,64}$/u;
const UTTERANCE_ID_PATTERN = PERCEPTION_UTTERANCE_ID_PATTERN;
const MACHINE_STRING = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u;
const MESSAGE_TEXT_MAXIMUM = PLAIN_TEXT_MAXIMUM_CHARACTERS;
const ATTACHMENT_REQUEST_ID = /^[A-Za-z0-9_-]{16,96}$/u;
const ATTACHMENT_ENVELOPE_BYTES = 1024;
const BASE64_BODY = /^[A-Za-z0-9+/]+={0,2}$/u;
const BASE64_CARRYING_PATHS = new Set([
  "attachments",
  "files/chunk",
  "actions/files/chunk",
  "actions/phone-errand/step",
]);
const ESCAPED_SLASH_CHARACTERS = 2;
const DEVICE_PROOF_PREFIX = "device:";
const SHARE_CONFLICT_ATTEMPTS = 5;
const SHARE_BESIDE_FILE_BYTES = DEVICE_SHARE_HEADER_MAXIMUM_BYTES + CHAT_IMAGE_DATA_URL_CHARACTERS;
export type DeviceTextClassification = TextAdmissionClassification;
const VOICE_KEYS = [
  "trigger",
  "speakerScore",
  "inputRoute",
  "inEar",
  "loudnessScore",
  "heardName",
] as const;
const VOICE_INPUT_ROUTES = ["airpods", "device_microphone", "wearable_microphone"] as const;
export interface UtterancePrefetchPort {
  prepare(input: {
    readonly authentication: GatewayAuthenticationContext;
    readonly deviceId: string;
    readonly utteranceId: string;
    readonly text: string;
  }): Promise<{ readonly prepared: boolean; readonly reason: string | null }>;
  settle(input: {
    readonly deviceId: string;
    readonly utteranceId: string;
    readonly finalText: string;
  }): void;
}

export const VOICE_COMMAND_UNCONFIRMED_CODE = "VOICE_COMMAND_UNCONFIRMED" as const;

function parseVoiceEvidence(value: unknown): VoiceEvidence | null {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return null;
  const voice = value as Record<string, unknown>;
  if (Object.keys(voice).some((key) => !(VOICE_KEYS as readonly string[]).includes(key)))
    return null;
  const { trigger, speakerScore, inputRoute, inEar, loudnessScore, heardName } = voice;
  if (!(VOICE_TRIGGERS as readonly unknown[]).includes(trigger)) return null;
  if (speakerScore !== undefined && !isVoiceScore(speakerScore)) return null;
  if (loudnessScore !== undefined && !isVoiceScore(loudnessScore)) return null;
  if (inEar !== undefined && typeof inEar !== "boolean") return null;
  if (inputRoute !== undefined && !(VOICE_INPUT_ROUTES as readonly unknown[]).includes(inputRoute))
    return null;
  if (heardName !== undefined && (trigger === "hands_on" || !isHeardName(heardName))) return null;
  return {
    trigger: trigger as VoiceTrigger,
    speakerScore: (speakerScore as number | undefined) ?? null,
    inputRoute: (inputRoute as VoiceEvidence["inputRoute"] | undefined) ?? null,
    inEar: (inEar as boolean | undefined) ?? null,
    loudnessScore: (loudnessScore as number | undefined) ?? null,
    heardName: (heardName as string | undefined) ?? null,
  };
}

function isHeardName(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const length = [...value].length;
  return (
    length >= 1 &&
    length <= VOICE_HEARD_NAME_MAXIMUM_CHARACTERS &&
    value.trim() === value &&
    !/[\p{Cc}\p{Cf}]/u.test(value)
  );
}

export interface DeviceApiAuthority {
  readonly agentId: string;
  readonly deploymentId: string;
  readonly authorityEpoch: number;
  readonly fencingToken: number;
}

export type DeviceHomeResolution =
  | {
      readonly ok: true;
      readonly type: string;
      readonly payload: Readonly<Record<string, unknown>>;
      readonly ownerPresence: boolean;
      readonly dataClassification: string;
    }
  | {
      readonly ok: false;
      readonly reason: "binding_invalid" | "item_gone" | "action_not_offered" | "binding_stale";
    };

export interface DeviceHomePort {
  readonly resolveAction: (input: {
    readonly key: string;
    readonly action: string;
    readonly binding: string;
  }) => Promise<DeviceHomeResolution>;
}

export interface DeviceDownload {
  readonly bytes: Uint8Array;
  readonly mediaType: string;
  readonly fileName: string;
}

export interface DeviceFileDownload extends Pick<DeviceDownload, "mediaType" | "fileName"> {
  readonly filePath: string;
  readonly sizeBytes: number;
}

export type DeviceConnectionAuthorizationStart =
  | { readonly kind: "browser"; readonly authorizationUrl: string }
  | {
      readonly kind: "client_required";
      readonly redirectUri: string;
      readonly serverUrl?: string;
      readonly setupUrl?: string | null;
    };

export interface DeviceConnectionTitles {
  readonly en: string;
  readonly ja: string;
}

export interface DeviceConnection {
  readonly name: string;
  readonly title: string;
  readonly titles?: DeviceConnectionTitles;
  readonly status: "disconnected" | "connected" | "needs_reconnect";
  readonly account: string | null;
  readonly connectedAt: string | null;
  readonly added: boolean;
  readonly mark: { readonly light: string; readonly dark: string | null } | null;
  readonly access: readonly DeviceConnectionAccess[] | null;
}

export type DeviceConnectionAccess = "read" | "change" | "send";

export type DeviceConnectionAddOutcome =
  | { readonly outcome: "added"; readonly connection: DeviceConnection }
  | { readonly outcome: "invalid_address" }
  | { readonly outcome: "unreachable" };

export type DeviceConnectionOutcome =
  | "connected"
  | "denied"
  | "expired"
  | "refused"
  | "exchange_failed"
  | "failed";

export interface DeviceBrowserSite {
  readonly host: string;
  readonly signedInAt: string;
}

export type DeviceBrowserSignIn =
  | {
      readonly kind: "filled";
      readonly page: { readonly url: string; readonly title: string } | null;
      readonly filled: readonly string[];
    }
  | { readonly kind: "refused"; readonly code: string };

export interface DeviceBrowserChromeStatus {
  readonly connected: boolean;
  readonly extension: string | null;
  readonly chrome: string | null;
  readonly connectedAt: string | null;
}

export interface DeviceBrowserKeptSite {
  readonly host: string;
  readonly usedAt: string;
}

export interface DeviceBrowserPort {
  chrome(): DeviceBrowserChromeStatus;
  sites(): Promise<readonly DeviceBrowserSite[]>;
  signOut(host: string): Promise<readonly DeviceBrowserSite[]>;
  keptSites(): Promise<readonly DeviceBrowserKeptSite[]>;
  clearKeptSite(host: string): Promise<readonly DeviceBrowserKeptSite[]>;
  clearAllKeptSites(): Promise<readonly DeviceBrowserKeptSite[]>;
  signIn(input: {
    readonly threadId: string;
    readonly values: Readonly<Record<string, string>>;
  }): Promise<DeviceBrowserSignIn>;
}

export const DEVICE_PASSWORD_OPENINGS = ["opened", "wrong_password", "gone", "failed"] as const;
export type DevicePasswordOpening = (typeof DEVICE_PASSWORD_OPENINGS)[number];

export const DEVICE_PASSWORD_OUTCOMES = [
  "filled",
  "filled_and_saved",
  "saved",
  "opened",
  "opened_and_saved",
  "opened_with_saved",
] as const;
export type DevicePasswordOutcome = (typeof DEVICE_PASSWORD_OUTCOMES)[number];

export interface DevicePasswordsPort {
  say(input: {
    readonly threadId: string;
    readonly outcome: DevicePasswordOutcome;
  }): Promise<boolean>;
  open(input: {
    readonly approvalRequestId: string;
    readonly password: string;
  }): Promise<DevicePasswordOpening>;
  askSaved(approvalRequestId: string): Promise<{ readonly requestId: string } | null>;
  openSaved(input: {
    readonly approvalRequestId: string;
    readonly requestId: string;
  }): Promise<DevicePasswordOpening>;
}

const DEVICE_BROWSER_SIGN_IN_FIELDS = ["username", "password"] as const;
const DEVICE_BROWSER_VALUE_CHARACTERS = 4096;
const DEVICE_BROWSER_HOST =
  /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/u;

export interface DeviceConnectionsPort {
  list(): Promise<readonly DeviceConnection[]>;
  begin(input: {
    readonly deviceId: string;
    readonly connection: string;
    readonly callbackScheme: string;
  }): Promise<DeviceConnectionAuthorizationStart | undefined>;
  complete(input: {
    readonly deviceId: string;
    readonly state: string;
  }): Promise<DeviceConnectionOutcome>;
  disconnect(input: { readonly connection: string }): Promise<boolean | undefined>;
  add(input: {
    readonly serverUrl: string;
    readonly title?: string;
    readonly clientId?: string;
    readonly clientSecret?: string;
  }): Promise<DeviceConnectionAddOutcome | undefined>;
  remove(input: { readonly connection: string }): Promise<boolean | undefined>;
}

export interface DeviceChatApp {
  readonly name: string;
  readonly title: string;
  readonly status: "not_connected" | ChatAppConnectionStatus;
}

export type OutsideService =
  | { readonly kind: "app" | "chat_app"; readonly name: string }
  | { readonly kind: "site"; readonly host: string };

export interface ServiceLogo {
  readonly logo: DeviceConnection["mark"];
  readonly pending: boolean;
}

export interface DeviceServiceLogosPort {
  read(service: OutsideService): Promise<ServiceLogo>;
}

export const LOOK_PICTURES = Object.freeze([
  "idle",
  "blink",
  "talk1",
  "talk2",
  "think",
  "hold",
  "listen",
  "ask",
  "cheer",
  "sad",
  "sleep",
] as const);

export type LookPicture = (typeof LOOK_PICTURES)[number];

export interface DeviceLook {
  readonly id: string;
  readonly name: Readonly<Record<"zh" | "en" | "ja", string>>;
  readonly pictures: Readonly<Record<LookPicture, string>> | null;
}

export interface DeviceLooks {
  readonly current: string;
  readonly firstMeeting: boolean;
  readonly looks: readonly DeviceLook[];
}

export interface DeviceLooksPort {
  list(): Promise<DeviceLooks>;
  choose(lookId: string): Promise<DeviceLooks | undefined>;
  picture(digest: string): Promise<Uint8Array | undefined>;
}

export interface DeviceChatAppDetail extends DeviceChatApp {
  readonly fields: readonly ChatAppField[];
  readonly setupUrl: string;
  readonly pairing?: { readonly message: string; readonly expiresAt: string };
  readonly openUrl?: string;
  readonly receiving?: boolean;
  readonly messagesLeft?: number;
}

export type DeviceChatAppConnectOutcome =
  | { readonly outcome: "started"; readonly app: DeviceChatAppDetail }
  | { readonly outcome: "refused_credentials" | "unreachable" };

export interface DeviceChatAppsPort {
  list(): Promise<readonly DeviceChatApp[]>;
  detail(app: string, signal: AbortSignal): Promise<DeviceChatAppDetail | undefined>;
  connect(
    app: string,
    fields: Readonly<Record<string, string>>,
    signal: AbortSignal,
  ): Promise<DeviceChatAppConnectOutcome | undefined>;
  disconnect(app: string, signal: AbortSignal): Promise<boolean | undefined>;
}

const CHAT_APP_FIELD_NAME = /^[A-Za-z][A-Za-z0-9]{0,31}$/u;
const CHAT_APP_FIELD_CHARACTERS = 512;
const CHAT_APP_FIELDS_MAXIMUM = 8;
const CALLBACK_SCHEME_PATTERN = /^[a-z][a-z0-9+-]*(?:\.[a-z0-9+-]+)+$/u;
const CALLBACK_SCHEME_MAXIMUM_LENGTH = 128;
const CONNECTION_NAME_PATTERN = /^[a-z][a-z0-9_]{0,63}$/u;
const DEVICE_CALLBACK_STATE_PATTERN = /^[A-Za-z0-9_-]{16,128}\.[A-Za-z0-9_-]{1,172}$/u;
const ADDED_APP_ADDRESS_MAXIMUM = 2048;
const ADDED_APP_TITLE_MAXIMUM = 80;
const ADDED_APP_CLIENT_MAXIMUM = 512;

export function isDeviceCallbackScheme(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length <= CALLBACK_SCHEME_MAXIMUM_LENGTH &&
    CALLBACK_SCHEME_PATTERN.test(value)
  );
}

export function deviceCallbackState(callbackScheme: string): string {
  return `${randomBytes(24).toString("base64url")}.${Buffer.from(callbackScheme, "utf8").toString("base64url")}`;
}

export function isDeviceCallbackState(value: unknown): value is string {
  return (
    typeof value === "string" &&
    DEVICE_CALLBACK_STATE_PATTERN.test(value) &&
    deviceCallbackSchemeOf(value) !== undefined
  );
}

export function deviceCallbackSchemeOf(state: string | null): string | undefined {
  const parts = state?.split(".") ?? [];
  if (parts.length !== 2 || !parts[1]) return undefined;
  const scheme = Buffer.from(parts[1], "base64url").toString("utf8");
  return isDeviceCallbackScheme(scheme) ? scheme : undefined;
}

export interface DeviceApiRouteOptions {
  readonly handover?: AbortSignal;
  readonly home?: DeviceHomePort;
  readonly signIn?: DeviceSignInService;
  readonly account?: AccountDeletion;
  readonly connections?: (scope: PairedDeviceScope) => DeviceConnectionsPort | undefined;
  readonly chatApps?: (scope: PairedDeviceScope) => DeviceChatAppsPort | undefined;
  readonly looks?: (scope: PairedDeviceScope) => DeviceLooksPort | undefined;
  readonly serviceLogos?: (scope: PairedDeviceScope) => DeviceServiceLogosPort | undefined;
  readonly publicOrigin: URL;
  readonly devices: PairedDeviceService;
  readonly configuration: () => DeviceConfiguration;
  readonly authority: DeviceApiAuthority;
  readonly perception?: PerceptionService;
  readonly vault?: (scope: PairedDeviceScope) => VaultService | undefined;
  readonly browser?: (scope: PairedDeviceScope) => DeviceBrowserPort | undefined;
  readonly passwords?: (scope: PairedDeviceScope) => DevicePasswordsPort | undefined;
  readonly program?: Pick<DeviceProgramPort, "look" | "open">;
  readonly chromeTokens?: DeviceBrowserChromeTokens;
  readonly actions?: {
    readonly service: (scope: PairedDeviceScope) => DeviceActionService | undefined;
    readonly hub: DeviceActionHub;
  };
  readonly threadSignals?: ThreadSignalHub;
  readonly notifications?: {
    readonly hub: DeviceNotificationHub;
    readonly presence: DevicePresence;
    readonly settled: (input: {
      readonly scope: PairedDeviceScope;
      readonly ids: readonly string[];
    }) => Promise<readonly string[]>;
  };
  readonly timeZones: {
    report(input: {
      readonly deviceId: string;
      readonly timeZone: string;
      readonly usedAt: string;
      readonly reportedAt: string;
    }): Promise<unknown>;
    current(): string;
  };
  readonly screens?: Pick<OwnerScreenBook, "report">;
  readonly voiceGates?: () => VoiceGates;
  readonly prefetch?: UtterancePrefetchPort;
  readonly speech?: SpeechSynthesisPort;
  readonly showInVoiceCall?: ShowInVoiceCall;
  readonly readInVoiceCall?: ReadInVoiceCall;
  readonly voiceCalls?: boolean;
  readonly threadGateway: AgentThreadGatewayPort;
  readonly gateways: DeviceGateways;
  readonly audit: AuditLedgerPort;
  readonly onAuditFailed?: (failure: DeviceGatewayAuditFailure) => void;
  readonly nameOperation?: (request: FastifyRequest, operation: string) => void;
  readonly push?: DevicePushPort;
  readonly protectText: (input: {
    readonly authentication: GatewayAuthenticationContext;
    readonly idempotencyKey: string;
    readonly content: string;
    readonly dataClassification?: DeviceTextClassification;
    readonly contentType?: DevicePayloadContentType;
  }) => Promise<string>;
  readonly chatAttachments?: () => DeviceChatAttachments;
  readonly chatFiles?: DeviceChatFiles;
  readonly actionFiles?: DeviceActionFiles;
  readonly phoneErrands?: DevicePhoneErrands;
  readonly chatModels?: DeviceChatModelPort;
  readonly listVoiceTiming?: (limit: number) => Promise<readonly unknown[]>;
  readonly recordVoiceTiming?: (input: {
    readonly authentication: GatewayAuthenticationContext;
    readonly messageId: string;
    readonly runId: string;
    readonly saidAt: string;
    readonly firstTextAt: string;
    readonly firstSoundAt: string | null;
  }) => Promise<"recorded" | "unknown_run">;
  readonly streamThreadEvents: (input: {
    readonly gateway: AgentThreadGatewayPort;
    readonly authentication: GatewayAuthenticationContext;
    readonly subscription: ThreadGatewaySubscription;
    readonly heartbeatMilliseconds: number;
    readonly gone: AbortSignal;
    readonly revalidate: () => Promise<void>;
    readonly include: (event: ThreadGatewayEvent) => boolean;
  }) => AsyncGenerator<string>;
  readonly readPayload?: (input: {
    readonly authentication: GatewayAuthenticationContext;
    readonly payloadRef: string;
  }) => Promise<{
    readonly content: string;
    readonly dataClassification: string;
    readonly contentType: string;
  }>;
  readonly exportArchive?: (input: {
    readonly authentication: GatewayAuthenticationContext;
    readonly exportId: string;
  }) => DeviceFileDownload | undefined;
  readonly readFile?: (input: {
    readonly authentication: GatewayAuthenticationContext;
    readonly fileId: string;
  }) => Promise<DeviceDownload>;
  readonly readSentFile?: (input: {
    readonly authentication: GatewayAuthenticationContext;
    readonly ref: string;
  }) => Promise<DeviceDownload>;
  readonly readExecutionImage?: (input: {
    readonly authentication: GatewayAuthenticationContext;
    readonly threadId: string;
    readonly runId: string;
    readonly sequence: number;
  }) => Promise<{ readonly bytes: Uint8Array; readonly mediaType: string }>;
  readonly streamExecution?: (input: {
    readonly authentication: GatewayAuthenticationContext;
    readonly subscription: ThreadExecutionEventsSubscription;
    readonly heartbeatMilliseconds: number;
    readonly gone: AbortSignal;
    readonly revalidate: () => Promise<void>;
  }) => AsyncGenerator<string>;
  readonly setStreamHeaders: (reply: FastifyReply) => void;
  readonly sendJson: (reply: FastifyReply, statusCode: number, body: unknown) => FastifyReply;
  readonly rejectNotAllowed: () => never;
  readonly rejectBody: (statusCode: number) => never;
  readonly rejectError: (error: PairedDeviceError) => never;
  readonly now?: () => Date;
}

function header(request: FastifyRequest, name: string): string | undefined {
  const value = request.headers[name];
  return typeof value === "string" ? value : undefined;
}

function presentVaultSnapshot(snapshot: Awaited<ReturnType<VaultService["snapshot"]>>) {
  return {
    manifest: snapshot.manifest
      ? { version: snapshot.manifest.version, signature: snapshot.manifest.signature }
      : null,
    items: snapshot.items.map((item) => ({
      id: item.id,
      name: item.name,
      kind: item.kind,
      origins: item.origins,
      fields: item.fields,
      version: item.version,
      backgroundAllowed: item.backgroundAllowed,
      wrappedKey: item.wrappedKey,
      ciphertexts: item.ciphertexts,
      updatedAt: item.updatedAt,
    })),
    pending: snapshot.pending.map((request) => ({
      id: request.id,
      nonce: request.nonce,
      itemIds: request.itemIds,
      itemVersions: request.itemVersions,
      origin: request.origin,
      pageVersion: request.pageVersion,
      ephemeralPublicKey: request.ephemeralPublicKey,
      expiresAt: request.expiresAt,
      createdAt: request.createdAt,
      purpose: request.purpose,
      newLogin: request.newLogin,
    })),
  };
}

function rawQuery(request: FastifyRequest): string {
  const index = request.url.indexOf("?");
  return index < 0 ? "" : request.url.slice(index + 1);
}

const WHOLE_NUMBER = /^(?:0|[1-9]\d{0,15})$/u;

function dataExportRange(query: URLSearchParams): {
  readonly exportId: string;
  readonly offset: number;
  readonly length: number | null;
} | null {
  const keys = [...query.keys()];
  if (
    new Set(keys).size !== keys.length ||
    keys.some((key) => key !== "exportId" && key !== "offset" && key !== "length")
  )
    return null;
  const exportId = query.get("exportId") ?? "";
  const offset = query.get("offset") ?? "0";
  const length = query.get("length");
  if (
    !DATA_EXPORT_ID_PATTERN.test(exportId) ||
    !WHOLE_NUMBER.test(offset) ||
    (length !== null && !WHOLE_NUMBER.test(length))
  )
    return null;
  return { exportId, offset: Number(offset), length: length === null ? null : Number(length) };
}

function downloadDisposition(fileName: string): string {
  const ascii = fileName.replace(/[^\x20-\x7e]|["\\]/gu, "_") || "file";
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(fileName)}`;
}

function requestPath(request: FastifyRequest): string {
  return request.url.split("?", 1)[0] ?? request.url;
}

function isNotFound(error: unknown): boolean {
  return error instanceof ApplicationPortError && error.code === PORT_ERROR_CODES.NOT_FOUND;
}

const HOME_ACT_REPLAY_WINDOW_MS = 10 * 60 * 1000;
const HOME_ACT_REPLAY_LIMIT = 256;

function stableSuffix(deviceId: string, messageId: string): string {
  return createHash("sha256").update(`${deviceId}\n${messageId}`).digest("hex").slice(0, 40);
}

export type DevicePayloadContentType =
  | "text/plain"
  | "text/x-himawari-attachment"
  | "text/x-himawari-image";

export interface DeviceChatModel {
  readonly ref: string;
  readonly name: string;
  readonly provider: string;
  readonly thinkingLevels: readonly string[];
  readonly automatic?: boolean;
  readonly price?: { readonly input: number; readonly output: number };
  readonly priceTier?: "low" | "mid" | "high";
  readonly unavailable?: DeviceChatModelUnavailable;
}

export interface DeviceChatModelUnavailable {
  readonly provider: string;
  readonly httpStatus: number;
  readonly detail: string;
  readonly foundAt: string;
  readonly checkedAt: string;
}

export interface DeviceChatModels {
  readonly defaultRef: string;
  readonly options: readonly DeviceChatModel[];
}

export interface DeviceModelJobExam {
  readonly questions: number;
  readonly finishedAt: string;
  readonly reason: string;
  readonly standings: readonly {
    readonly name: string;
    readonly passed: number;
    readonly medianMs: number;
  }[];
}

export interface DeviceModelJobs {
  readonly automatic: {
    readonly name: string | null;
    readonly thinkingLevel: string | null;
    readonly hardMessagesThinkMore: boolean;
    readonly since: string | null;
    readonly examined: boolean;
  };
  readonly jobs: readonly {
    readonly job: string;
    readonly name: string | null;
    readonly exam: DeviceModelJobExam | null;
  }[];
}

export interface DeviceModelChoice {
  readonly modelRef: string;
  readonly thinkingLevel: string | null;
}

export interface DeviceChatModelPort {
  readonly current: () => Promise<DeviceChatModels>;
  readonly refresh: () => Promise<DeviceChatModels>;
  readonly recheck: (modelRef: string) => Promise<DeviceChatModels>;
  readonly jobs?: () => Promise<DeviceModelJobs>;
  readonly ownerChoice: (scope: PairedDeviceScope) => Promise<DeviceModelChoice | null>;
}

export interface DeviceChatAttachments {
  readonly images: boolean;
}

export interface DeviceChatFileBegin {
  readonly scope: PairedDeviceScope;
  readonly deviceId: string;
  readonly requestId: string;
  readonly threadId: string;
  readonly name: string;
  readonly bytes: number;
  readonly sha256: string;
  readonly image: boolean;
}

export interface DeviceChatFileChunk {
  readonly scope: PairedDeviceScope;
  readonly deviceId: string;
  readonly uploadId: string;
  readonly offset: number;
  readonly data: Uint8Array;
}

export interface DeviceChatFileComplete {
  readonly scope: PairedDeviceScope;
  readonly deviceId: string;
  readonly authentication: GatewayAuthenticationContext;
  readonly uploadId: string;
}

export interface DeviceChatFile {
  readonly ref: string;
  readonly original: string | null;
  readonly name: string;
  readonly bytes: number;
  readonly kind: string;
  readonly placed: boolean;
}

export interface DeviceChatFiles {
  begin(
    input: DeviceChatFileBegin,
  ): Promise<{ readonly uploadId: string; readonly received: number }>;
  chunk(input: DeviceChatFileChunk): Promise<{ readonly received: number }>;
  complete(input: DeviceChatFileComplete): Promise<DeviceChatFile>;
  kept(input: {
    readonly scope: PairedDeviceScope;
    readonly deviceId: string;
    readonly requestId: string;
  }): Promise<DeviceChatFile | null>;
}

export const DEVICE_ACTION_FILE_PARTS = ["sheet", "view", "original"] as const;
export type DeviceActionFilePart = (typeof DEVICE_ACTION_FILE_PARTS)[number];

export interface DeviceActionFileBegin {
  readonly scope: PairedDeviceScope;
  readonly deviceId: string;
  readonly actionId: string;
  readonly part: DeviceActionFilePart;
  readonly name: string;
  readonly bytes: number;
  readonly sha256: string;
}

export interface DeviceActionFiles {
  begin(
    input: DeviceActionFileBegin,
  ): Promise<{ readonly uploadId: string; readonly received: number }>;
  chunk(input: DeviceChatFileChunk): Promise<{ readonly received: number }>;
  complete(input: DeviceChatFileComplete): Promise<DeviceChatFile>;
  handedOver(input: {
    readonly deviceId: string;
    readonly actionId: string;
  }): Promise<{ readonly filePath: string; readonly bytes: number } | undefined>;
}

export type DevicePhoneErrandStep =
  | { readonly kind: "decided"; readonly decision: PhoneErrandDecision }
  | { readonly kind: "not_under_way" }
  | { readonly kind: "cannot_see" }
  | { readonly kind: "no_answer" };

export interface DevicePhoneErrands {
  step(input: {
    readonly deviceId: string;
    readonly actionId: string;
    readonly picture: Uint8Array;
    readonly view: PhoneErrandView;
    readonly signal: AbortSignal;
  }): Promise<DevicePhoneErrandStep>;
  numbers(input: {
    readonly deviceId: string;
    readonly actionId: string;
    readonly numbers: PhoneErrandNumbers;
  }): Promise<boolean>;
}

const CHAT_FILE_UPLOAD_ID = /^[a-f0-9]{40}$/u;
const CHAT_FILE_SHA256 = /^[a-f0-9]{64}$/u;
const CHAT_FILE_NAME_BYTES = 255;
const CHAT_FILE_CHUNK_ENVELOPE_BYTES = 512;
const BASE64_GROUP_BYTES = 3;
const BASE64_GROUP_CHARACTERS = 4;

interface ShownInVoiceCall {
  readonly authentication: GatewayAuthenticationContext;
  readonly deviceId: string;
  readonly callId: string;
}

export type ShowInVoiceCall = (from: ShownInVoiceCall, picture: CallPicture) => boolean;
export type ReadInVoiceCall = (from: ShownInVoiceCall, takenAtMs: number, words: string) => void;

const JPEG_START = Buffer.from([0xff, 0xd8, 0xff]);
const JPEG_END = Buffer.from([0xff, 0xd9]);

function isWholeJpeg(bytes: Buffer): boolean {
  return bytes.subarray(0, 3).equals(JPEG_START) && bytes.subarray(-2).equals(JPEG_END);
}

const CHAT_IMAGE_PREFIX_CHARACTERS = "data:image/jpeg;base64,".length;

function chatImageCharacters(bytes: number): number {
  return (
    CHAT_IMAGE_PREFIX_CHARACTERS + Math.ceil(bytes / BASE64_GROUP_BYTES) * BASE64_GROUP_CHARACTERS
  );
}

export function chatFileChunkBytes(configuration: DeviceConfiguration): number {
  const room = Math.max(
    0,
    configuration.limits["device.request.body_bytes"] - CHAT_FILE_CHUNK_ENVELOPE_BYTES,
  );
  return Math.floor(room / BASE64_GROUP_CHARACTERS) * BASE64_GROUP_BYTES;
}

export function presentDeviceAttachments(
  configuration: DeviceConfiguration,
  chat: DeviceChatAttachments,
  files = false,
) {
  const room = Math.max(
    0,
    configuration.limits["device.request.body_bytes"] - ATTACHMENT_ENVELOPE_BYTES,
  );
  return {
    imageCharacters: chat.images ? Math.min(CHAT_IMAGE_DATA_URL_CHARACTERS, room) : 0,
    perMessage: CHAT_ATTACHMENTS_PER_MESSAGE,
    messageCharacters: MESSAGE_TEXT_MAXIMUM,
    ...(files
      ? {
          fileBytes: configuration.limits["device.upload.file_bytes"],
          chunkBytes: chatFileChunkBytes(configuration),
        }
      : {}),
  };
}

export function presentDeviceLimits(configuration: DeviceConfiguration) {
  return DEVICE_HARD_LIMIT_KEYS.map((key) => ({
    key,
    unit: DEVICE_HARD_LIMITS[key].unit,
    value: configuration.limits[key],
    defaultValue: DEVICE_HARD_LIMITS[key].defaultValue,
    onExceed: DEVICE_HARD_LIMITS[key].onExceed,
  }));
}

export async function presentDevicePerception(
  service: PerceptionService,
  scope: PairedDeviceScope,
) {
  const settings = await service.settings(scope);
  const status = await service.status(scope, settings);
  const usage = await service.usage(scope, settings);
  return {
    recordTextCharacters: PERCEPTION_TEXT_MAXIMUM,
    recordTypes: Object.fromEntries(
      Object.entries(PERCEPTION_RECORD_TYPES).map(([type, { sense, text, evidence }]) => [
        type,
        { sense, text, evidence },
      ]),
    ),
    mirrorKinds: DEVICE_MIRROR_KINDS,
    state: status.state,
    pausedUntil: status.pausedUntil,
    senses: PERCEPTION_SENSES.map((sense) => ({
      sense,
      enabled: status.senses.includes(sense),
    })),
    retentionDays: service.retentionDays(settings),
    healthFallbackDays: service.healthFallbackDays(),
    deletionRevision: (await service.deletionFeed(scope, Number.MAX_SAFE_INTEGER)).revision,
    usageLimits: usage.limits.map(({ key, unit, limit, onReach, state }) => ({
      key,
      unit,
      limit,
      onReach,
      state,
    })),
  };
}

interface HeldDeviceStream {
  readonly path: string;
  readonly stream: Readable;
  readonly connection: NodeJS.EventEmitter & { destroy(): unknown };
  readonly openedAt: number;
}

const REOPEN_NUMBERS = ["lastConnected", "lastStatus", "lastError", "offline", "attempts"] as const;
const DROP_REASON = /^[A-Za-z]{1,24}$/;
const REPORTED_NUMBER = /^-?\d{1,9}$/;

function reopenReport(query: string): Partial<DeviceStreamDiagnostic> {
  const params = new URLSearchParams(query);
  const lastDrop = params.get("lastDrop");
  if (lastDrop === null || !DROP_REASON.test(lastDrop)) return {};
  const report: Record<string, string | number> = { lastDrop };
  for (const key of REOPEN_NUMBERS) {
    const value = params.get(key);
    if (value !== null && REPORTED_NUMBER.test(value)) report[key] = Number(value);
  }
  return report;
}

function holdDeviceStream(
  held: Map<string, HeldDeviceStream[]>,
  deviceId: string,
  path: string,
  stream: Readable,
  maximum: number,
  connection: NodeJS.EventEmitter & { destroy(): unknown },
  report: (diagnostic: DeviceStreamDiagnostic) => void,
): void {
  const open = held.get(deviceId) ?? [];
  const entry: HeldDeviceStream = { path, stream, connection, openedAt: Date.now() };
  const heldSeconds = (since: number) => Math.round((Date.now() - since) / 1000);
  while (open.length >= maximum) {
    const oldest = open.shift();
    if (!oldest) break;
    report({
      event: "device.stream_replaced",
      deviceId,
      path,
      heldSeconds: heldSeconds(oldest.openedAt),
    });
    oldest.stream.destroy();
    oldest.connection.destroy();
  }
  open.push(entry);
  held.set(deviceId, open);
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    report({
      event: "device.stream_closed",
      deviceId,
      path,
      heldSeconds: heldSeconds(entry.openedAt),
    });
    const remaining = (held.get(deviceId) ?? []).filter((other) => other !== entry);
    if (remaining.length > 0) held.set(deviceId, remaining);
    else held.delete(deviceId);
  };
  stream.once("close", release);
  stream.once("error", release);
  connection.once("close", () => {
    release();
    stream.destroy();
  });
}

function whenGone(reply: FastifyReply): AbortSignal {
  const gone = new AbortController();
  reply.raw.once("close", () => gone.abort());
  return gone.signal;
}

function reconnectFrame(reasonCode: string): string {
  return `event: device.reconnect\ndata: ${JSON.stringify({ reasonCode })}\n\n`;
}

export async function* boundedStream(
  source: AsyncGenerator<string>,
  maximumMilliseconds: number,
  handover?: AbortSignal,
): AsyncGenerator<string> {
  const deadline = Date.now() + maximumMilliseconds;
  const iterator = source[Symbol.asyncIterator]();
  try {
    while (true) {
      if (handover?.aborted) {
        yield reconnectFrame("SERVICE_HANDOVER");
        return;
      }
      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        yield reconnectFrame("CONNECTION_MAX_LIFETIME");
        return;
      }
      let timer: ReturnType<typeof setTimeout> | undefined;
      let onHandover: (() => void) | undefined;
      const next = await Promise.race([
        iterator.next(),
        new Promise<"deadline">((resolve) => {
          timer = setTimeout(() => resolve("deadline"), remaining);
        }),
        new Promise<"handover">((resolve) => {
          onHandover = () => resolve("handover");
          handover?.addEventListener("abort", onHandover, { once: true });
        }),
      ]);
      if (timer) clearTimeout(timer);
      if (onHandover) handover?.removeEventListener("abort", onHandover);
      if (next === "deadline" || next === "handover") continue;
      if (next.done) return;
      yield next.value;
    }
  } finally {
    void iterator.return?.(undefined).catch(() => undefined);
  }
}

export function registerDeviceApiRoutes(app: FastifyInstance, options: DeviceApiRouteOptions) {
  const heldStreams = new Map<string, HeldDeviceStream[]>();
  const holdStream = (
    request: FastifyRequest,
    deviceId: string,
    stream: Readable,
    maximum: number,
    connection: NodeJS.EventEmitter & { destroy(): unknown },
  ) => {
    const path = request.url.slice(DEVICE_API_PREFIX.length + 1).split("?")[0] ?? "";
    options.devices.reportStream({
      event: "device.stream_opened",
      deviceId,
      path,
      ...reopenReport(rawQuery(request)),
    });
    holdDeviceStream(heldStreams, deviceId, path, stream, maximum, connection, (diagnostic) =>
      options.devices.reportStream(diagnostic),
    );
  };
  const scope = (authentication: GatewayAuthenticationContext): PairedDeviceScope =>
    ({
      ownerId: authentication.ownerId,
      agentId: options.authority.agentId,
    }) as PairedDeviceScope;
  const now = () => (options.now ?? (() => new Date()))();
  const homeActReplays = new Map<string, { readonly response: unknown; readonly at: number }>();

  app.register(
    async (device) => {
      device.addHook("onRoute", (route) => {
        route.bodyLimit = route.url.endsWith(`/${DEVICE_SHARE_PATH}`)
          ? DEVICE_HARD_LIMITS["device.upload.file_bytes"].maximum + SHARE_BESIDE_FILE_BYTES
          : DEVICE_HARD_LIMITS["device.request.body_bytes"].maximum * ESCAPED_SLASH_CHARACTERS;
      });
      const uploads = new WeakMap<
        FastifyRequest,
        { readonly authorized: AuthorizedUpload; readonly device: AuthenticatedDeviceRequest }
      >();
      const requestBodyLimit = (request: FastifyRequest) => {
        const limit = options.configuration().limits["device.request.body_bytes"];
        const path = requestPath(request).slice(DEVICE_API_PREFIX.length + 1);
        if (path === DEVICE_SHARE_PATH)
          return (
            options.configuration().limits["device.upload.file_bytes"] + SHARE_BESIDE_FILE_BYTES
          );
        return BASE64_CARRYING_PATHS.has(path) ? limit * ESCAPED_SLASH_CHARACTERS : limit;
      };
      const bodyLimit = (request: FastifyRequest) =>
        uploads.get(request)?.authorized.grant.bytes ?? requestBodyLimit(request);
      const tooLarge = (request: FastifyRequest): Error => {
        const upload = uploads.get(request);
        if (upload)
          return new PairedDeviceError(PAIRED_DEVICE_ERROR_CODES.UPLOAD_TOO_LARGE, 413, {
            limit: upload.authorized.grant.bytes,
            key: "device.upload.file_bytes",
          });
        try {
          return options.rejectBody(413);
        } catch (error) {
          return error as Error;
        }
      };
      device.removeAllContentTypeParsers();
      device.addContentTypeParser("*", (request, payload, done) => {
        if (uploads.has(request)) return done(null, payload);
        const chunks: Buffer[] = [];
        payload.on("data", (chunk: Buffer) => chunks.push(chunk));
        payload.once("error", (error) => done(error));
        payload.once("end", () => done(null, Buffer.concat(chunks)));
      });
      device.addHook("preParsing", async (request, _reply, payload) => {
        const limit = bodyLimit(request);
        let received = 0;
        const bounded = new Transform({
          transform(chunk: Buffer, _encoding, callback) {
            received += chunk.length;
            if (received <= limit) return callback(null, chunk);
            callback(tooLarge(request));
          },
        });
        payload.once("error", (error) => bounded.destroy(error));
        return payload.pipe(bounded);
      });
      device.addHook("onRequest", async (request) => {
        const path = requestPath(request).slice(DEVICE_API_PREFIX.length + 1);
        if (
          !DEVICE_ROUTE_PATTERNS.some(
            (route) => route.method === request.method && route.pattern.test(path),
          )
        )
          options.rejectNotAllowed();
        const token = header(request, DEVICE_UPLOAD_GRANT_HEADER);
        const purpose = DEVICE_UPLOAD_PURPOSES.get(path);
        if (token !== undefined) {
          if (!options.perception) options.rejectNotAllowed();
          if (purpose === undefined || request.method !== "POST")
            throw new PairedDeviceError(PAIRED_DEVICE_ERROR_CODES.UPLOAD_GRANT_PATH, 403);
          const authorized = await (options.perception as PerceptionService).authorizeUpload({
            token,
            purpose,
          });
          uploads.set(request, {
            authorized,
            device: await options.devices.authenticateStored(authorized.grant.deviceId),
          });
        }
        if (path === DEVICE_SHARE_PATH) {
          const claimed = claimedDeviceId(header(request, "signature-input"));
          if (claimed !== undefined) await options.devices.authenticateStored(claimed);
          else await authenticate(request);
        }
        const declared = Number(header(request, "content-length") ?? "0");
        if (Number.isFinite(declared) && declared > bodyLimit(request)) throw tooLarge(request);
      });

      const signed = (
        request: FastifyRequest,
      ): DeviceSignedRequest & { readonly body: Uint8Array } => {
        const body = Buffer.isBuffer(request.body) ? request.body : Buffer.alloc(0);
        if (body.length > requestBodyLimit(request)) options.rejectBody(413);
        return {
          method: request.method,
          authority: header(request, "host") ?? "",
          path: requestPath(request),
          rawQuery: rawQuery(request),
          signatureInput: header(request, "signature-input"),
          signature: header(request, "signature"),
          contentDigest: header(request, "content-digest"),
          contentType: header(request, "content-type"),
          body,
        };
      };
      const authenticate = (request: FastifyRequest) =>
        options.devices.authenticate({
          request: signed(request),
          expectedAuthority: options.publicOrigin.host,
        });
      const json = (request: FastifyRequest): Record<string, unknown> => {
        const body = Buffer.isBuffer(request.body) ? request.body : Buffer.alloc(0);
        const type = header(request, "content-type")?.split(";", 1)[0]?.trim().toLowerCase();
        if (type !== "application/json") options.rejectBody(415);
        try {
          const parsed: unknown = JSON.parse(body.toString("utf8"));
          if (parsed && typeof parsed === "object" && !Array.isArray(parsed))
            return parsed as Record<string, unknown>;
        } catch {}
        return options.rejectBody(400);
      };

      device.all("/", async () => options.rejectNotAllowed());
      device.all("/*", async () => options.rejectNotAllowed());

      const signIn = (): DeviceSignInService => options.signIn ?? options.rejectNotAllowed();

      registerSignInRoutes(device, { signIn, json, sendJson: options.sendJson });

      const account = (): AccountDeletion => options.account ?? options.rejectNotAllowed();

      device.get("/account", async (request, reply) => {
        await authenticate(request);
        return options.sendJson(reply, 200, await account().preview());
      });

      device.post("/account/close", async (request, reply) => {
        const authenticated = await authenticate(request);
        only(json(request), []);
        if (!authenticated.confirmed)
          throw new PairedDeviceError(PAIRED_DEVICE_ERROR_CODES.CONFIRMATION_REQUIRED, 403);
        return options.sendJson(reply, 200, await account().close());
      });

      const deviceChange = (body: Record<string, unknown>, extra: readonly string[] = []) => {
        only(body, ["deviceId", "expectedRevision", ...extra]);
        if (
          typeof body["deviceId"] !== "string" ||
          !/^dev_[A-Za-z0-9_-]{22}$/u.test(body["deviceId"]) ||
          !Number.isSafeInteger(body["expectedRevision"]) ||
          (body["expectedRevision"] as number) < 0
        )
          options.rejectBody(400);
        return {
          deviceId: body["deviceId"] as string,
          expectedRevision: body["expectedRevision"] as number,
        };
      };

      device.get("/devices", async (request, reply) => {
        const authenticated = await authenticate(request);
        const devices = await options.devices.list(scope(authenticated.authentication));
        return options.sendJson(reply, 200, {
          thisDeviceId: authenticated.device.id,
          devices: devices
            .filter((listed) => listed.status === "active")
            .map((listed) => ({
              ...presentPairedDevice(listed),
              online: (heldStreams.get(listed.id) ?? []).some((held) => held.path === "stream"),
            })),
          server: {
            origin: options.publicOrigin.origin,
            since: options.signIn ? await options.signIn.firstPasskeyAt() : null,
          },
        });
      });

      device.get("/devices/sources", async (request, reply) => {
        const authenticated = await authenticate(request);
        const within = scope(authenticated.authentication);
        const [devices, messagesKept] = await Promise.all([
          options.devices.sources(within),
          perception().keptMessages(within),
        ]);
        return options.sendJson(reply, 200, { devices, messagesKept });
      });

      device.post("/devices/sources", async (request, reply) => {
        const authenticated = await authenticate(request);
        const recorded = await options.devices.recordSources(authenticated.device, json(request));
        if (!recorded) return options.rejectBody(400);
        return options.sendJson(reply, 200, {});
      });

      device.post("/devices/rename", async (request, reply) => {
        const authenticated = await authenticate(request);
        const body = json(request);
        const target = deviceChange(body, ["name"]);
        if (typeof body["name"] !== "string") options.rejectBody(400);
        const renamed = await options.devices.rename({
          ...scope(authenticated.authentication),
          ...target,
          name: body["name"] as string,
        });
        return options.sendJson(reply, 200, { device: presentPairedDevice(renamed) });
      });

      device.post("/devices/revoke", async (request, reply) => {
        const authenticated = await authenticate(request);
        const target = deviceChange(json(request));
        if (target.deviceId !== authenticated.device.id && !authenticated.confirmed)
          throw new PairedDeviceError(PAIRED_DEVICE_ERROR_CODES.CONFIRMATION_REQUIRED, 403);
        const revoked = await options.devices.revoke({
          ...scope(authenticated.authentication),
          ...target,
        });
        return options.sendJson(reply, 200, { device: presentPairedDevice(revoked) });
      });

      device.get("/passkeys", async (request, reply) => {
        await authenticate(request);
        return options.sendJson(reply, 200, await signIn().passkeyStatus());
      });

      device.post("/passkeys/options", async (request, reply) => {
        const authenticated = await authenticate(request);
        return options.sendJson(
          reply,
          200,
          await signIn().addPasskeyOptions(authenticated.device.id, json(request)),
        );
      });

      device.post("/passkeys/finish", async (request, reply) => {
        const authenticated = await authenticate(request);
        return options.sendJson(
          reply,
          201,
          await signIn().addPasskeyFinish(authenticated.device.id, json(request)),
        );
      });

      device.get("/config", async (request, reply) => {
        const authenticated = await authenticate(request);
        const configuration = options.configuration();
        return options.sendJson(reply, 200, {
          heartbeatSeconds: configuration.heartbeatSeconds,
          connectionMaxSeconds: configuration.connectionMaxSeconds,
          streamConnections: configuration.streamConnections,
          signatureToleranceSeconds: configuration.signatureToleranceSeconds,
          limits: presentDeviceLimits(configuration),
          ...(options.chatAttachments
            ? {
                attachments: presentDeviceAttachments(
                  configuration,
                  options.chatAttachments(),
                  Boolean(options.chatFiles),
                ),
              }
            : {}),
          ...(options.chatModels ? { chatModels: await options.chatModels.current() } : {}),
          ...(options.voiceCalls ? { voiceCalls: true } : {}),
          ...(options.perception
            ? {
                perception: await presentDevicePerception(
                  options.perception,
                  scope(authenticated.authentication),
                ),
              }
            : {}),
        });
      });

      device.get("/models", async (request, reply) => {
        await authenticate(request);
        if (!options.chatModels) return options.rejectNotAllowed();
        return options.sendJson(reply, 200, await options.chatModels.refresh());
      });

      device.get("/models/jobs", async (request, reply) => {
        await authenticate(request);
        if (!options.chatModels?.jobs) return options.rejectNotAllowed();
        return options.sendJson(reply, 200, await options.chatModels.jobs());
      });

      device.post("/models/recheck", async (request, reply) => {
        await authenticate(request);
        if (!options.chatModels) return options.rejectNotAllowed();
        const body = json(request);
        only(body, ["modelRef"]);
        if (typeof body["modelRef"] !== "string" || body["modelRef"].length > 200)
          options.rejectBody(400);
        return options.sendJson(
          reply,
          200,
          await options.chatModels.recheck(body["modelRef"] as string),
        );
      });

      const perception = (): PerceptionService => options.perception ?? options.rejectNotAllowed();
      const only = (body: Record<string, unknown>, keys: readonly string[]) => {
        if (Object.keys(body).some((key) => !keys.includes(key))) options.rejectBody(400);
      };
      const receiveUpload = async (
        request: FastifyRequest,
        reply: FastifyReply,
        upload: {
          readonly authorized: AuthorizedUpload;
          readonly device: AuthenticatedDeviceRequest;
        },
      ) => {
        const service = perception();
        const source = request.body as Readable;
        if (upload.authorized.replay !== null) {
          source.resume();
          return options.sendJson(reply, 200, upload.authorized.replay);
        }
        const encoding = header(request, "content-encoding")?.trim().toLowerCase();
        if (encoding !== undefined && encoding !== "gzip" && encoding !== "identity")
          options.rejectBody(415);
        const file = service.temporaryUploadPath();
        const hash = createHash("sha256");
        let bytes = 0;
        try {
          await pipeline(
            source,
            new Transform({
              transform(chunk: Buffer, _encoding, callback) {
                bytes += chunk.length;
                hash.update(chunk);
                callback(null, chunk);
              },
            }),
            createWriteStream(file, { flags: "wx", mode: 0o600 }),
          );
        } catch (error) {
          await rm(file, { force: true });
          throw error;
        }
        const result = await service.consumeUpload({
          scope: scope(upload.device.authentication),
          authentication: upload.device.authentication,
          grant: upload.authorized.grant,
          upload: { file, bytes, sha256: hash.digest("hex"), gzip: encoding === "gzip" },
        });
        return options.sendJson(reply, 200, result);
      };

      device.post("/uploads/begin", async (request, reply) => {
        const authenticated = await authenticate(request);
        const granted = await perception().beginUpload({
          scope: scope(authenticated.authentication),
          deviceId: authenticated.device.id,
          body: json(request),
        });
        return options.sendJson(reply, 201, {
          grant: granted.grant,
          expiresAt: granted.expiresAt,
          path: `${DEVICE_API_PREFIX}/${granted.path}`,
          header: DEVICE_UPLOAD_GRANT_HEADER,
        });
      });

      device.post("/perception", async (request, reply) => {
        const upload = uploads.get(request);
        if (upload) return receiveUpload(request, reply, upload);
        const authenticated = await authenticate(request);
        const body = json(request);
        only(body, ["records"]);
        return options.sendJson(
          reply,
          200,
          await perception().ingest({
            scope: scope(authenticated.authentication),
            authentication: authenticated.authentication,
            deviceId: authenticated.device.id,
            records: body["records"],
          }),
        );
      });

      device.post("/perception/media", async (request, reply) => {
        const upload = uploads.get(request);
        if (!upload)
          throw new PairedDeviceError(PAIRED_DEVICE_ERROR_CODES.UPLOAD_GRANT_INVALID, 401);
        return receiveUpload(request, reply, upload);
      });

      device.post("/track", async (request, reply) => {
        const upload = uploads.get(request);
        if (upload) return receiveUpload(request, reply, upload);
        const authenticated = await authenticate(request);
        const body = json(request);
        only(body, ["points"]);
        return options.sendJson(
          reply,
          200,
          await perception().track({
            scope: scope(authenticated.authentication),
            deviceId: authenticated.device.id,
            points: body["points"],
          }),
        );
      });

      device.post("/mirror", async (request, reply) => {
        const authenticated = await authenticate(request);
        return options.sendJson(
          reply,
          200,
          await perception().syncMirror({
            scope: scope(authenticated.authentication),
            deviceId: authenticated.device.id,
            body: json(request),
          }),
        );
      });

      const healthFallbackView = (status: HealthFallbackStatus) => ({
        switchedOn: status.switchedOn,
        asOf: status.asOfMs === null ? null : new Date(status.asOfMs).toISOString(),
      });

      device.post("/health/fallback", async (request, reply) => {
        const authenticated = await authenticate(request);
        return options.sendJson(
          reply,
          200,
          healthFallbackView(
            await perception().saveHealthFallback({
              scope: scope(authenticated.authentication),
              body: json(request),
            }),
          ),
        );
      });

      device.post("/health/fallback/delete", async (request, reply) => {
        const authenticated = await authenticate(request);
        only(json(request), []);
        return options.sendJson(
          reply,
          200,
          await perception().deleteHealthFallback(scope(authenticated.authentication)),
        );
      });

      device.get("/usage", async (request, reply) => {
        const authenticated = await authenticate(request);
        return options.sendJson(
          reply,
          200,
          await perception().usage(scope(authenticated.authentication)),
        );
      });

      device.get("/perception/deletions", async (request, reply) => {
        const authenticated = await authenticate(request);
        const query = new URLSearchParams(rawQuery(request));
        const after = query.get("after") ?? "0";
        if (
          [...query.keys()].some((name) => name !== "after") ||
          query.getAll("after").length > 1 ||
          !/^\d{1,15}$/u.test(after)
        )
          return options.rejectBody(400);
        const feed = await perception().deletionFeed(
          scope(authenticated.authentication),
          Number(after),
        );
        const last = feed.scopes.at(-1)?.revision;
        return options.sendJson(reply, 200, {
          revision: last ?? feed.revision,
          latest: feed.revision,
          scopes: feed.scopes.map((entry) => ({
            revision: entry.revision,
            kind: entry.kind,
            deviceId: entry.deviceId,
            day: entry.day,
            types: entry.types,
            recordIds: entry.recordIds,
            includesTrack: entry.track,
            through: new Date(entry.boundMs).toISOString(),
          })),
        });
      });

      const downloadHeaders = (
        reply: FastifyReply,
        download: Pick<DeviceDownload, "fileName" | "mediaType">,
      ): FastifyReply =>
        reply
          .code(200)
          .header("cache-control", "no-store")
          .header("referrer-policy", "no-referrer")
          .header("x-content-type-options", "nosniff")
          .header("content-disposition", downloadDisposition(download.fileName))
          .type(download.mediaType);

      const sendDownload = (reply: FastifyReply, download: DeviceDownload): FastifyReply =>
        downloadHeaders(reply, download).send(Buffer.from(download.bytes));

      device.get("/data-export/archive", async (request, reply) => {
        const authenticated = await authenticate(request);
        const exportArchive = options.exportArchive ?? options.rejectNotAllowed();
        const wanted = dataExportRange(new URLSearchParams(rawQuery(request)));
        if (!wanted) return options.rejectBody(400);
        const download = exportArchive({
          authentication: authenticated.authentication,
          exportId: wanted.exportId,
        });
        if (!download)
          throw new ApplicationPortError(PORT_ERROR_CODES.NOT_FOUND, "Data export was not found");
        const { offset } = wanted;
        const length = Math.min(wanted.length ?? download.sizeBytes, download.sizeBytes - offset);
        if (length < 1) return options.rejectBody(400);
        return downloadHeaders(reply, download)
          .header("content-length", String(length))
          .send(createReadStream(download.filePath, { start: offset, end: offset + length - 1 }));
      });

      device.get("/files/content/:fileId", async (request, reply) => {
        const authenticated = await authenticate(request);
        const readFile = options.readFile ?? options.rejectNotAllowed();
        if (rawQuery(request) !== "") return options.rejectBody(400);
        const fileId = (request.params as { readonly fileId: string }).fileId;
        return sendDownload(
          reply,
          await readFile({ authentication: authenticated.authentication, fileId }),
        );
      });

      device.get("/files/sent/:ref", async (request, reply) => {
        const authenticated = await authenticate(request);
        const readSentFile = options.readSentFile ?? options.rejectNotAllowed();
        if (rawQuery(request) !== "") return options.rejectBody(400);
        const ref = (request.params as { readonly ref: string }).ref;
        return sendDownload(
          reply,
          await readSentFile({ authentication: authenticated.authentication, ref }),
        );
      });

      device.post("/voice/pictures", async (request, reply) => {
        const authenticated = await authenticate(request);
        const { showInVoiceCall } = options;
        if (!showInVoiceCall)
          return options.sendJson(reply, 503, { code: "VOICE_SIGHT_UNAVAILABLE" });
        let label: VoicePictureLabel;
        try {
          label = parseVoicePictureLabel(rawQuery(request));
        } catch {
          return options.rejectBody(400);
        }
        const bytes = Buffer.isBuffer(request.body) ? request.body : Buffer.alloc(0);
        if (header(request, "content-type") !== "image/jpeg" || !isWholeJpeg(bytes))
          return options.rejectBody(415);
        const { callId, ...picture } = label;
        const shown = showInVoiceCall(
          {
            authentication: authenticated.authentication,
            deviceId: authenticated.device.id,
            callId,
          },
          { ...picture, mimeType: "image/jpeg", bytes: new Uint8Array(bytes) },
        );
        if (!shown) return options.sendJson(reply, 409, { code: "VOICE_CALL_NOT_LIVE" });
        return reply.code(204).send();
      });

      device.post("/voice/pictures/words", async (request, reply) => {
        const { authentication, device: shownBy } = await authenticate(request);
        let words: VoicePictureWords;
        try {
          words = parseVoicePictureWords(json(request));
        } catch {
          return options.rejectBody(400);
        }
        const { lines, shownIn } = words;
        const covered = secretsInPicture(lines, words);
        if (shownIn)
          options.readInVoiceCall?.(
            { authentication, deviceId: shownBy.id, callId: shownIn.call },
            shownIn.at,
            wordsLeftToRead(lines, covered),
          );
        return options.sendJson(reply, 200, { covered });
      });

      device.get("/speech", async (request, reply) => {
        await authenticate(request);
        if (!options.speech)
          return options.sendJson(reply, 200, { ready: false, reason: "not_connected" });
        const answer = await options.speech.forOneMoreCall();
        return options.sendJson(
          reply,
          200,
          answer.kind === "enough"
            ? { ready: true }
            : { ready: false, reason: "month_used_up", again: answer.again },
        );
      });

      device.post("/speech", async (request, reply) => {
        await authenticate(request);
        const body = json(request);
        only(body, ["text"]);
        const text = body["text"];
        if (typeof text !== "string") return options.rejectBody(400);
        if (!options.speech) return options.sendJson(reply, 503, { code: "SPEECH_UNAVAILABLE" });
        const abort = new AbortController();
        request.raw.once("close", () => abort.abort());
        let audio: Awaited<ReturnType<SpeechSynthesisPort["synthesize"]>>;
        try {
          audio = await options.speech.synthesize({ text, signal: abort.signal });
        } catch (error) {
          const code =
            error instanceof SpeechSynthesisError ? error.code : SPEECH_ERROR_CODES.UPSTREAM_FAILED;
          request.log.warn(
            {
              event: "speech.failed",
              code,
              ...(error instanceof SpeechSynthesisError && error.upstreamStatus !== undefined
                ? { upstreamStatus: error.upstreamStatus }
                : {}),
            },
            "speech synthesis failed",
          );
          const status =
            code === SPEECH_ERROR_CODES.INPUT_INVALID || code === SPEECH_ERROR_CODES.SENSITIVE_TEXT
              ? 422
              : code === SPEECH_ERROR_CODES.MONTH_USED_UP
                ? 429
                : code === SPEECH_ERROR_CODES.FIRST_AUDIO_TIMEOUT
                  ? 504
                  : 502;
          return options.sendJson(reply, status, { code });
        }
        const started = performance.now();
        let bytes = 0;
        const log = request.log;
        const counted = Readable.from(
          (async function* () {
            let completed = false;
            try {
              for await (const chunk of audio.chunks) {
                bytes += chunk.byteLength;
                yield Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength);
              }
              completed = true;
            } finally {
              log.info(
                {
                  event: "speech.synthesized",
                  completed,
                  characters: audio.characters,
                  firstAudioMs: audio.firstAudioMs,
                  streamMs: Math.round(performance.now() - started),
                  bytes,
                },
                "speech synthesized",
              );
            }
          })(),
        );
        return reply
          .code(200)
          .header("cache-control", "no-store")
          .header("x-himawari-speech-first-audio-ms", String(audio.firstAudioMs))
          .header("x-himawari-speech-sample-rate", String(audio.sampleRate))
          .type(audio.mediaType)
          .send(counted);
      });

      device.post("/usage/report", async (request, reply) => {
        const authenticated = await authenticate(request);
        await perception().reportDeviceUsage({
          scope: scope(authenticated.authentication),
          deviceId: authenticated.device.id,
          body: json(request),
        });
        return options.sendJson(reply, 200, { accepted: true });
      });

      device.post("/read-problems", async (request, reply) => {
        const authenticated = await authenticate(request);
        const problem = deviceReadProblem(authenticated.device.id, json(request));
        if (!problem) options.rejectBody(400);
        options.devices.reportReadProblem(problem, Date.now());
        return options.sendJson(reply, 200, { accepted: true });
      });

      device.post("/standby/facts", async (request, reply) => {
        const authenticated = await authenticate(request);
        let facts: readonly StandbyFact[];
        try {
          facts = parseStandbyFacts(json(request));
        } catch {
          return options.rejectBody(400);
        }
        options.devices.reportStandby(authenticated.device.id, facts);
        return options.sendJson(reply, 200, { accepted: true });
      });

      const actions = (authenticated: AuthenticatedDeviceRequest): DeviceActionService =>
        options.actions?.service(scope(authenticated.authentication)) ?? options.rejectNotAllowed();

      device.get("/actions", async (request, reply) => {
        const authenticated = await authenticate(request);
        const query = new URLSearchParams(rawQuery(request));
        const finishedSince = query.get("finishedSince");
        if (
          [...query.keys()].some((key) => key !== "finishedSince") ||
          (finishedSince !== null &&
            (!DEVICE_ACTION_TIMESTAMP.test(finishedSince) ||
              Number.isNaN(Date.parse(finishedSince))))
        )
          options.rejectBody(400);
        return options.sendJson(reply, 200, {
          actions: await actions(authenticated).views({
            deviceId: authenticated.device.id,
            limit: DEVICE_ACTION_VIEW_LIMIT,
            ...(finishedSince === null
              ? { states: DEVICE_ACTION_OPEN_STATES }
              : { states: DEVICE_ACTION_RECORD_STATES, finishedSince }),
          }),
        });
      });

      device.post("/actions/claim", async (request, reply) => {
        const authenticated = await authenticate(request);
        only(json(request), []);
        return options.sendJson(reply, 200, {
          actions: await actions(authenticated).claim(authenticated.device.id),
        });
      });

      device.post("/presence", async (request, reply) => {
        const authenticated = await authenticate(request);
        if (authenticated.device.kind !== "mac") options.rejectNotAllowed();
        const notifications = options.notifications;
        if (!notifications)
          return options.sendJson(reply, 200, { ok: false, reason: "unavailable" });
        const body = json(request);
        const lastInputAt = body["lastInputAt"];
        if (
          Object.keys(body).some((key) => key !== "lastInputAt") ||
          typeof lastInputAt !== "string" ||
          !ISO_MILLISECONDS.test(lastInputAt)
        )
          options.rejectBody(400);
        const reported = Date.parse(lastInputAt as string);
        if (!Number.isFinite(reported)) options.rejectBody(400);
        const serverTime = now();
        notifications.presence.record(
          authenticated.device.id,
          Math.min(reported, serverTime.getTime()),
        );
        return options.sendJson(reply, 200, { ok: true, serverTime: serverTime.toISOString() });
      });

      device.post("/time-zone", async (request, reply) => {
        const authenticated = await authenticate(request);
        const body = json(request);
        const timeZone = body["timeZone"];
        const usedAt = body["usedAt"];
        const screen = body["screen"];
        if (
          Object.keys(body).some((key) => !["screen", "timeZone", "usedAt"].includes(key)) ||
          !supportedTimeZone(timeZone) ||
          (screen !== undefined && !supportedScreen(screen)) ||
          typeof usedAt !== "string" ||
          !ISO_MILLISECONDS.test(usedAt) ||
          !Number.isFinite(Date.parse(usedAt))
        )
          options.rejectBody(400);
        if (screen !== undefined)
          options.screens?.report({ screen: screen as OwnerScreen, usedAt: usedAt as string });
        await options.timeZones.report({
          deviceId: authenticated.device.id,
          timeZone: timeZone as string,
          usedAt: usedAt as string,
          reportedAt: now().toISOString(),
        });
        return options.sendJson(reply, 200, { timeZone: options.timeZones.current() });
      });

      device.post("/notifications/settled", async (request, reply) => {
        const authenticated = await authenticate(request);
        const notifications = options.notifications;
        if (!notifications) return options.sendJson(reply, 200, { settledIds: [] });
        const body = json(request);
        const ids = body["ids"];
        if (
          Object.keys(body).some((key) => key !== "ids") ||
          !Array.isArray(ids) ||
          ids.length > SETTLED_MAXIMUM_IDS ||
          ids.some((id) => typeof id !== "string" || !NOTIFICATION_ID.test(id))
        )
          options.rejectBody(400);
        return options.sendJson(reply, 200, {
          settledIds: await notifications.settled({
            scope: scope(authenticated.authentication),
            ids: ids as string[],
          }),
        });
      });

      device.post("/actions/open", async (request, reply) => {
        const authenticated = await authenticate(request);
        only(json(request), []);
        return options.sendJson(reply, 200, {
          actions: await actions(authenticated).reopen(authenticated.device.id),
        });
      });

      device.post("/actions/result", async (request, reply) => {
        const authenticated = await authenticate(request);
        const result = await actions(authenticated).report(authenticated.device.id, json(request));
        if ("state" in result)
          return options.sendJson(reply, 200, {
            state: result.state,
            replayed: result.kind === "replayed",
          });
        if (result.kind === "invalid") return options.rejectBody(400);
        return options.sendJson(reply, result.kind === "not_found" ? 404 : 409, {
          code: `DEVICE_ACTION_${result.kind.toUpperCase()}`,
        });
      });

      device.post("/actions/undo", async (request, reply) => {
        const authenticated = await authenticate(request);
        const body = json(request);
        only(body, ["id"]);
        if (typeof body["id"] !== "string" || !DEVICE_ACTION_ID_PATTERN.test(body["id"]))
          return options.rejectBody(400);
        const outcome = await actions(authenticated).undo({
          device: authenticated.device,
          actionId: body["id"],
          ownerPresent: authenticated.confirmed,
        });
        if (outcome.kind === "not_found" || outcome.kind === "not_undoable")
          return options.sendJson(reply, outcome.kind === "not_found" ? 404 : 409, {
            code: `DEVICE_ACTION_${outcome.kind.toUpperCase()}`,
          });
        if (outcome.kind !== "recorded")
          return options.sendJson(reply, 409, { code: "DEVICE_ACTION_NOT_UNDOABLE" });
        return options.sendJson(reply, 200, { id: outcome.actionId, state: outcome.state });
      });

      device.post("/actions/supported", async (request, reply) => {
        const authenticated = await authenticate(request);
        const body = json(request);
        only(body, ["actions"]);
        const kept = await actions(authenticated).reportSupported(
          authenticated.device,
          body["actions"],
        );
        if (!kept) options.rejectBody(400);
        return options.sendJson(reply, 200, { actions: kept });
      });

      const vault = (authenticated: AuthenticatedDeviceRequest): VaultService =>
        options.vault?.(scope(authenticated.authentication)) ?? options.rejectNotAllowed();

      device.get("/vault", async (request, reply) => {
        const authenticated = await authenticate(request);
        const snapshot = await vault(authenticated).snapshot(scope(authenticated.authentication));
        return options.sendJson(reply, 200, presentVaultSnapshot(snapshot));
      });

      device.get("/vault/usage", async (request, reply) => {
        const authenticated = await authenticate(request);
        const itemId = new URLSearchParams(rawQuery(request)).get("itemId");
        const entries = await vault(authenticated).usage(
          scope(authenticated.authentication),
          itemId,
        );
        return options.sendJson(reply, 200, { usage: entries });
      });

      device.post("/vault/change", async (request, reply) => {
        const authenticated = await authenticate(request);
        const manifest = await vault(authenticated).applyDeviceChange(
          scope(authenticated.authentication),
          json(request),
        );
        return options.sendJson(reply, 200, { manifest });
      });

      device.post("/vault/approve", async (request, reply) => {
        const authenticated = await authenticate(request);
        await vault(authenticated).approve(
          scope(authenticated.authentication),
          { deviceId: authenticated.device.id, confirmed: authenticated.confirmed },
          json(request),
        );
        return options.sendJson(reply, 200, { approved: true });
      });

      device.post("/vault/deny", async (request, reply) => {
        const authenticated = await authenticate(request);
        await vault(authenticated).deny(scope(authenticated.authentication), json(request));
        return options.sendJson(reply, 200, { denied: true });
      });

      device.get("/vault/codes", async (request, reply) => {
        const authenticated = await authenticate(request);
        return options.sendJson(reply, 200, {
          requests: vault(authenticated).pendingCodes(scope(authenticated.authentication)),
        });
      });

      device.post("/vault/codes/answer", async (request, reply) => {
        const authenticated = await authenticate(request);
        vault(authenticated).answerCode(scope(authenticated.authentication), json(request));
        return options.sendJson(reply, 200, { answered: true });
      });

      device.post("/vault/codes/decline", async (request, reply) => {
        const authenticated = await authenticate(request);
        vault(authenticated).declineCode(scope(authenticated.authentication), json(request));
        return options.sendJson(reply, 200, { declined: true });
      });

      const browser = (authenticated: AuthenticatedDeviceRequest): DeviceBrowserPort =>
        options.browser?.(scope(authenticated.authentication)) ?? options.rejectNotAllowed();

      device.get("/browser/chrome", async (request, reply) => {
        const authenticated = await authenticate(request);
        if (rawQuery(request) !== "") options.rejectBody(400);
        return options.sendJson(reply, 200, browser(authenticated).chrome());
      });

      device.post("/browser/chrome/token", async (request, reply) => {
        const authenticated = await authenticate(request);
        only(json(request), []);
        browser(authenticated);
        if (authenticated.device.kind !== "mac" || !options.chromeTokens)
          return options.rejectNotAllowed();
        return options.sendJson(
          reply,
          200,
          options.chromeTokens.issue({
            ...scope(authenticated.authentication),
            deviceId: authenticated.device.id,
          }),
        );
      });

      device.get("/phone/calls/:callId/live", async (_request, reply) =>
        options.sendJson(reply.header("upgrade", "websocket"), 426, {
          error: "DEVICE_PHONE_CALL_NEEDS_WEBSOCKET",
        }),
      );

      device.get("/browser/chrome/socket", async (_request, reply) =>
        options.sendJson(reply.header("upgrade", "websocket"), 426, {
          error: "DEVICE_BROWSER_CHROME_NEEDS_WEBSOCKET",
        }),
      );

      device.get("/browser/sites", async (request, reply) => {
        const authenticated = await authenticate(request);
        if (rawQuery(request) !== "") options.rejectBody(400);
        return options.sendJson(reply, 200, { sites: await browser(authenticated).sites() });
      });

      device.post("/browser/sites/sign-out", async (request, reply) => {
        const authenticated = await authenticate(request);
        const body = json(request);
        only(body, ["host"]);
        const host = body["host"];
        if (typeof host !== "string" || !DEVICE_BROWSER_HOST.test(host)) options.rejectBody(400);
        return options.sendJson(reply, 200, {
          sites: await browser(authenticated).signOut(host as string),
        });
      });

      device.get("/browser/kept-sites", async (request, reply) => {
        const authenticated = await authenticate(request);
        if (rawQuery(request) !== "") options.rejectBody(400);
        return options.sendJson(reply, 200, { sites: await browser(authenticated).keptSites() });
      });

      device.post("/browser/kept-sites/clear", async (request, reply) => {
        const authenticated = await authenticate(request);
        const body = json(request);
        only(body, ["host", "everything"]);
        const { host, everything } = body;
        if (everything === true && host === undefined)
          return options.sendJson(reply, 200, {
            sites: await browser(authenticated).clearAllKeptSites(),
          });
        if (everything !== undefined || typeof host !== "string" || !DEVICE_BROWSER_HOST.test(host))
          options.rejectBody(400);
        return options.sendJson(reply, 200, {
          sites: await browser(authenticated).clearKeptSite(host as string),
        });
      });

      device.post("/browser/sign-in", async (request, reply) => {
        const authenticated = await authenticate(request);
        const body = json(request);
        only(body, ["threadId", "values"]);
        const threadId = body["threadId"];
        const raw = body["values"];
        if (typeof threadId !== "string" || !MACHINE_STRING.test(threadId)) options.rejectBody(400);
        if (typeof raw !== "object" || raw === null || Array.isArray(raw)) options.rejectBody(400);
        const entries = Object.entries(raw as Record<string, unknown>);
        if (
          entries.length === 0 ||
          entries.some(
            ([name, value]) =>
              !(DEVICE_BROWSER_SIGN_IN_FIELDS as readonly string[]).includes(name) ||
              typeof value !== "string" ||
              value.length === 0 ||
              value.length > DEVICE_BROWSER_VALUE_CHARACTERS,
          )
        )
          options.rejectBody(400);
        const outcome = await browser(authenticated).signIn({
          threadId: threadId as string,
          values: Object.fromEntries(entries) as Record<string, string>,
        });
        if (outcome.kind === "refused") return options.sendJson(reply, 409, { code: outcome.code });
        return options.sendJson(reply, 200, { page: outcome.page, filled: outcome.filled });
      });

      device.post("/passwords/said", async (request, reply) => {
        const authenticated = await authenticate(request);
        const body = json(request);
        only(body, ["threadId", "outcome"]);
        const { threadId, outcome } = body;
        if (typeof threadId !== "string" || !MACHINE_STRING.test(threadId)) options.rejectBody(400);
        const known = DEVICE_PASSWORD_OUTCOMES.find((name) => name === outcome);
        if (!known) return options.rejectBody(400);
        const passwords =
          options.passwords?.(scope(authenticated.authentication)) ?? options.rejectNotAllowed();
        return options.sendJson(reply, 200, {
          said: await passwords.say({ threadId: threadId as string, outcome: known }),
        });
      });

      device.post("/passwords/open", async (request, reply) => {
        const authenticated = await authenticate(request);
        const body = json(request);
        only(body, ["approvalRequestId", "password"]);
        const { approvalRequestId, password } = body;
        if (typeof approvalRequestId !== "string" || !MACHINE_STRING.test(approvalRequestId))
          options.rejectBody(400);
        if (
          typeof password !== "string" ||
          password.length === 0 ||
          password.length > DEVICE_BROWSER_VALUE_CHARACTERS
        )
          options.rejectBody(400);
        const passwords =
          options.passwords?.(scope(authenticated.authentication)) ?? options.rejectNotAllowed();
        const opening = await passwords.open({
          approvalRequestId: approvalRequestId as string,
          password: password as string,
        });
        return opening === "opened"
          ? options.sendJson(reply, 200, { opened: true })
          : options.sendJson(reply, 409, { code: opening });
      });

      device.post("/passwords/saved", async (request, reply) => {
        const authenticated = await authenticate(request);
        const body = json(request);
        only(body, ["approvalRequestId"]);
        const { approvalRequestId } = body;
        if (typeof approvalRequestId !== "string" || !MACHINE_STRING.test(approvalRequestId))
          return options.rejectBody(400);
        const passwords =
          options.passwords?.(scope(authenticated.authentication)) ?? options.rejectNotAllowed();
        const asked = await passwords.askSaved(approvalRequestId);
        return asked
          ? options.sendJson(reply, 200, { requestId: asked.requestId })
          : options.sendJson(reply, 409, { code: "failed" });
      });

      device.post("/passwords/saved/open", async (request, reply) => {
        const authenticated = await authenticate(request);
        const body = json(request);
        only(body, ["approvalRequestId", "requestId"]);
        const { approvalRequestId, requestId } = body;
        if (typeof approvalRequestId !== "string" || !MACHINE_STRING.test(approvalRequestId))
          return options.rejectBody(400);
        if (typeof requestId !== "string" || !MACHINE_STRING.test(requestId))
          return options.rejectBody(400);
        const passwords =
          options.passwords?.(scope(authenticated.authentication)) ?? options.rejectNotAllowed();
        const opening = await passwords.openSaved({ approvalRequestId, requestId });
        return opening === "opened"
          ? options.sendJson(reply, 200, { opened: true })
          : options.sendJson(reply, 409, { code: opening });
      });

      const connections = (authenticated: AuthenticatedDeviceRequest): DeviceConnectionsPort =>
        options.connections?.(scope(authenticated.authentication)) ?? options.rejectNotAllowed();

      device.post("/connections/list", async (request, reply) => {
        const authenticated = await authenticate(request);
        only(json(request), []);
        return options.sendJson(reply, 200, {
          connections: await connections(authenticated).list(),
        });
      });

      device.post("/connections/authorization", async (request, reply) => {
        const authenticated = await authenticate(request);
        const body = json(request);
        only(body, ["connection", "callbackScheme"]);
        const connection = body["connection"];
        const callbackScheme = body["callbackScheme"];
        if (typeof connection !== "string" || !CONNECTION_NAME_PATTERN.test(connection))
          options.rejectBody(400);
        if (!isDeviceCallbackScheme(callbackScheme)) options.rejectBody(400);
        const started = await connections(authenticated).begin({
          deviceId: authenticated.device.id,
          connection,
          callbackScheme,
        });
        if (!started) return options.rejectNotAllowed();
        return options.sendJson(reply, 200, started);
      });

      device.post("/connections/authorization/complete", async (request, reply) => {
        const authenticated = await authenticate(request);
        const body = json(request);
        only(body, ["state"]);
        const state = body["state"];
        if (!isDeviceCallbackState(state)) options.rejectBody(400);
        const outcome = await connections(authenticated).complete({
          deviceId: authenticated.device.id,
          state,
        });
        return options.sendJson(reply, 200, { outcome });
      });

      device.post("/connections/disconnect", async (request, reply) => {
        const authenticated = await authenticate(request);
        const body = json(request);
        only(body, ["connection"]);
        const connection = body["connection"];
        if (typeof connection !== "string" || !CONNECTION_NAME_PATTERN.test(connection))
          options.rejectBody(400);
        const outcome = await connections(authenticated).disconnect({ connection });
        if (outcome === undefined) return options.rejectNotAllowed();
        return options.sendJson(reply, 200, { disconnected: outcome });
      });

      const optionalText = (value: unknown, maximum: number): string | undefined => {
        if (value === undefined) return undefined;
        if (typeof value !== "string" || value.length > maximum) options.rejectBody(400);
        const trimmed = (value as string).trim();
        return trimmed.length === 0 ? undefined : trimmed;
      };

      device.post("/connections/add", async (request, reply) => {
        const authenticated = await authenticate(request);
        const body = json(request);
        only(body, ["serverUrl", "title", "clientId", "clientSecret"]);
        const serverUrl = optionalText(body["serverUrl"], ADDED_APP_ADDRESS_MAXIMUM);
        const title = optionalText(body["title"], ADDED_APP_TITLE_MAXIMUM);
        const clientId = optionalText(body["clientId"], ADDED_APP_CLIENT_MAXIMUM);
        const secret = optionalText(body["clientSecret"], ADDED_APP_CLIENT_MAXIMUM);
        if (serverUrl === undefined || (secret !== undefined && clientId === undefined))
          options.rejectBody(400);
        if (!authenticated.confirmed)
          return options.sendJson(reply, 403, { code: "DEVICE_OWNER_PRESENCE_REQUIRED" });
        const outcome = await connections(authenticated).add({
          serverUrl: serverUrl as string,
          ...(title === undefined ? {} : { title }),
          ...(clientId === undefined ? {} : { clientId }),
          ...(secret === undefined ? {} : { clientSecret: secret }),
        });
        if (outcome === undefined) return options.rejectNotAllowed();
        return options.sendJson(reply, 200, outcome);
      });

      device.post("/connections/remove", async (request, reply) => {
        const authenticated = await authenticate(request);
        const body = json(request);
        only(body, ["connection"]);
        const connection = body["connection"];
        if (typeof connection !== "string" || !CONNECTION_NAME_PATTERN.test(connection))
          options.rejectBody(400);
        const outcome = await connections(authenticated).remove({ connection });
        if (outcome === undefined) return options.rejectNotAllowed();
        return options.sendJson(reply, 200, { removed: outcome });
      });

      device.post("/services/logo", async (request, reply) => {
        const authenticated = await authenticate(request);
        const logos =
          options.serviceLogos?.(scope(authenticated.authentication)) ?? options.rejectNotAllowed();
        return options.sendJson(reply, 200, await logos.read(outsideService(json(request))));
      });

      const looks = (authenticated: AuthenticatedDeviceRequest): DeviceLooksPort =>
        options.looks?.(scope(authenticated.authentication)) ?? options.rejectNotAllowed();

      device.get("/looks", async (request, reply) => {
        const authenticated = await authenticate(request);
        return options.sendJson(reply, 200, await looks(authenticated).list());
      });

      device.post("/looks/choose", async (request, reply) => {
        const authenticated = await authenticate(request);
        const body = json(request);
        only(body, ["look"]);
        const { look } = body;
        if (typeof look !== "string" || !LOOK_ID.test(look)) return options.rejectBody(400);
        const chosen = await looks(authenticated).choose(look);
        if (!chosen) return options.sendJson(reply, 404, { code: "LOOK_NOT_FOUND" });
        return options.sendJson(reply, 200, chosen);
      });

      device.get("/looks/pictures/:digest", async (request, reply) => {
        const authenticated = await authenticate(request);
        const { digest } = request.params as { readonly digest: string };
        const picture = await looks(authenticated).picture(digest);
        if (!picture) return options.sendJson(reply, 404, { code: "LOOK_PICTURE_NOT_FOUND" });
        return reply
          .code(200)
          .header("cache-control", "private, max-age=31536000, immutable")
          .type("image/webp")
          .send(Buffer.from(picture.buffer, picture.byteOffset, picture.byteLength));
      });

      const outsideService = (body: Readonly<Record<string, unknown>>): OutsideService => {
        only(body, ["kind", "name", "host"]);
        const { kind, name, host } = body;
        if (kind === "site" && name === undefined && typeof host === "string")
          if (DEVICE_BROWSER_HOST.test(host)) return { kind, host };
        if ((kind === "app" || kind === "chat_app") && host === undefined)
          if (typeof name === "string" && CONNECTION_NAME_PATTERN.test(name)) return { kind, name };
        return options.rejectBody(400);
      };

      const chatApps = (authenticated: AuthenticatedDeviceRequest): DeviceChatAppsPort =>
        options.chatApps?.(scope(authenticated.authentication)) ?? options.rejectNotAllowed();
      const chatAppName = (value: unknown): string => {
        if (typeof value !== "string" || !CHAT_APP_NAME.test(value)) options.rejectBody(400);
        return value as string;
      };
      const requestSignal = (reply: FastifyReply): AbortSignal => {
        const controller = new AbortController();
        reply.raw.once("close", () => controller.abort());
        return controller.signal;
      };

      device.post("/chat-apps/list", async (request, reply) => {
        const authenticated = await authenticate(request);
        only(json(request), []);
        return options.sendJson(reply, 200, { apps: await chatApps(authenticated).list() });
      });

      device.post("/chat-apps/read", async (request, reply) => {
        const authenticated = await authenticate(request);
        const body = json(request);
        only(body, ["app"]);
        const detail = await chatApps(authenticated).detail(
          chatAppName(body["app"]),
          requestSignal(reply),
        );
        if (detail === undefined) return options.rejectNotAllowed();
        return options.sendJson(reply, 200, { app: detail });
      });

      device.post("/chat-apps/connect", async (request, reply) => {
        const authenticated = await authenticate(request);
        const body = json(request);
        only(body, ["app", "fields"]);
        const app = chatAppName(body["app"]);
        const given = body["fields"];
        if (given === null || typeof given !== "object" || Array.isArray(given))
          options.rejectBody(400);
        const fields = Object.entries(given as Record<string, unknown>);
        if (
          fields.length > CHAT_APP_FIELDS_MAXIMUM ||
          fields.some(
            ([name, value]) =>
              !CHAT_APP_FIELD_NAME.test(name) ||
              typeof value !== "string" ||
              value.length > CHAT_APP_FIELD_CHARACTERS,
          )
        )
          options.rejectBody(400);
        if (!authenticated.confirmed)
          return options.sendJson(reply, 403, { code: "DEVICE_OWNER_PRESENCE_REQUIRED" });
        const outcome = await chatApps(authenticated).connect(
          app,
          Object.fromEntries(fields) as Record<string, string>,
          requestSignal(reply),
        );
        if (outcome === undefined) return options.rejectNotAllowed();
        return options.sendJson(reply, 200, outcome);
      });

      device.post("/chat-apps/disconnect", async (request, reply) => {
        const authenticated = await authenticate(request);
        const body = json(request);
        only(body, ["app"]);
        const disconnected = await chatApps(authenticated).disconnect(
          chatAppName(body["app"]),
          requestSignal(reply),
        );
        if (disconnected === undefined) return options.rejectNotAllowed();
        return options.sendJson(reply, 200, { disconnected });
      });

      const envelope = (
        authenticated: {
          readonly authentication: GatewayAuthenticationContext;
          readonly device: PairedDevice;
        },
        kind: "query" | "command" | "subscription",
        type: string,
        messageId: string,
      ) => ({
        schemaVersion: THREAD_GATEWAY_SCHEMA_VERSION,
        kind,
        type,
        messageId,
        correlationId: `device:${authenticated.device.id}`,
        causationId: null,
        scope: {
          ownerId: authenticated.authentication.ownerId,
          agentId: options.authority.agentId,
        },
        authority: {
          deploymentId: options.authority.deploymentId,
          authorityEpoch: options.authority.authorityEpoch,
          fencingToken: options.authority.fencingToken,
        },
        actor: { actorType: "owner", actorId: authenticated.authentication.ownerId },
      });

      device.get("/threads", async (request, reply) => {
        const authenticated = await authenticate(request);
        const query = new URLSearchParams(rawQuery(request));
        const afterCursor = query.get("after");
        if (afterCursor !== null && !MACHINE_STRING.test(afterCursor)) options.rejectBody(400);
        const response = await options.threadGateway.request(
          authenticated.authentication,
          threadGatewayMessageSchema.parse({
            ...envelope(
              authenticated,
              "query",
              "thread.list",
              `device-query:${stableSuffix(authenticated.device.id, now().toISOString())}`,
            ),
            payload: {
              statuses: ["active"],
              pinnedOnly: false,
              afterCursor,
              limit: 100,
            },
          }) as ThreadGatewayRequestMessage,
        );
        return options.sendJson(reply, 200, response);
      });

      const threadIdOf = (request: FastifyRequest) => {
        const threadId = requestPath(request)
          .slice(DEVICE_API_PREFIX.length + "/threads/".length)
          .split("/", 1)[0];
        if (!threadId || !MACHINE_STRING.test(threadId)) options.rejectBody(400);
        return threadId as string;
      };

      device.post("/threads", async (request, reply) => {
        const authenticated = await authenticate(request);
        const { authentication } = authenticated;
        const body = json(request);
        if (
          Object.keys(body).some((key) => !["requestId", "answerLocale"].includes(key)) ||
          typeof body["requestId"] !== "string" ||
          !MESSAGE_ID_PATTERN.test(body["requestId"]) ||
          !["zh-CN", "en", "ja"].includes(String(body["answerLocale"]))
        )
          options.rejectBody(400);
        const suffix = stableSuffix(authenticated.device.id, `thread:${body["requestId"]}`);
        const resultRef = await options.protectText({
          authentication,
          idempotencyKey: `device-thread-result:${suffix}`,
          content: "thread-action:create",
        });
        const command = threadGatewayMessageSchema.parse({
          ...envelope(authenticated, "command", "thread.create", `command:thread:${suffix}`),
          idempotencyKey: `device-thread:${suffix}`,
          payload: {
            threadId: `thread-device-${suffix.slice(0, 32)}`,
            answerLocale: body["answerLocale"],
            resultRef,
          },
        }) as ThreadGatewayRequestMessage;
        return options.sendJson(
          reply,
          200,
          await options.threadGateway.request(authentication, command),
        );
      });

      device.post("/threads/*", async (request, reply) => {
        const { authentication } = await authenticate(request);
        const threadId = threadIdOf(request);
        const { program } = options;
        if (!program) return options.rejectNotAllowed();
        if (Object.keys(json(request)).length > 0) options.rejectBody(400);
        const version = readProgramVersion(rawQuery(request));
        if (version === undefined) return options.rejectBody(400);
        const view = await program.open({ authentication, threadId, version });
        return options.sendJson(reply, 200, view);
      });

      device.get("/threads/*", async (request, reply) => {
        const authenticated = await authenticate(request);
        const { authentication } = authenticated;
        const threadId = threadIdOf(request);
        const segments = requestPath(request)
          .slice(DEVICE_API_PREFIX.length + "/threads/".length)
          .split("/");
        if (segments.length === 3 && segments[1] === "browser" && segments[2] === "live")
          return options.sendJson(reply.header("upgrade", "websocket"), 426, {
            error: "DEVICE_BROWSER_LIVE_NEEDS_WEBSOCKET",
          });
        if (segments.length === 2 && segments[1] === "voice")
          return options.sendJson(reply.header("upgrade", "websocket"), 426, {
            error: "DEVICE_VOICE_CALL_NEEDS_WEBSOCKET",
          });
        if (segments.length === 3 && segments[1] === "program")
          return options.sendJson(reply.header("upgrade", "websocket"), 426, {
            error: "DEVICE_PROGRAM_NEEDS_WEBSOCKET",
          });
        if (segments.length === 2 && segments[1] === "program") {
          const { program } = options;
          if (!program) return options.rejectNotAllowed();
          const version = readProgramVersion(rawQuery(request));
          if (version === undefined) return options.rejectBody(400);
          const view = await program.look({ authentication, threadId, version });
          return options.sendJson(reply, 200, view);
        }
        if (segments.length === 2 && segments[1] === "execution-stream") {
          if (!options.streamExecution) return options.rejectNotAllowed();
          const configuration = options.configuration();
          const subscription = threadGatewayMessageSchema.parse({
            ...envelope(
              authenticated,
              "subscription",
              "thread.execution_events",
              `device-execution:${stableSuffix(authenticated.device.id, `${threadId}\n${now().toISOString()}`)}`,
            ),
            payload: { threadId },
          }) as ThreadExecutionEventsSubscription;
          const stream = Readable.from(
            boundedStream(
              options.streamExecution({
                authentication,
                subscription,
                heartbeatMilliseconds: configuration.heartbeatSeconds * 1000,
                gone: whenGone(reply),
                revalidate: async () => {
                  if (!(await options.devices.stillActive(authenticated.device.id)))
                    throw new Error(PAIRED_DEVICE_ERROR_CODES.DEVICE_REVOKED);
                },
              }),
              configuration.connectionMaxSeconds * 1000,
              options.handover,
            ),
          );
          holdStream(
            request,
            authenticated.device.id,
            stream,
            configuration.streamConnections,
            reply.raw,
          );
          try {
            options.setStreamHeaders(reply);
            return reply.send(stream);
          } catch (error) {
            stream.destroy();
            throw error;
          }
        }
        if (segments.length === 6 && segments[3] === "execution" && segments[4] === "images") {
          const readExecutionImage = options.readExecutionImage ?? options.rejectNotAllowed();
          const runId = segments[2] ?? "";
          const sequence = segments[5] ?? "";
          if (
            rawQuery(request) !== "" ||
            !MACHINE_STRING.test(runId) ||
            !new RegExp(`^${SEQUENCE_SEGMENT}$`, "u").test(sequence)
          )
            return options.rejectBody(400);
          const image = await readExecutionImage({
            authentication,
            threadId,
            runId,
            sequence: Number(sequence),
          });
          return reply
            .code(200)
            .header("cache-control", "private, max-age=86400, immutable")
            .header("referrer-policy", "no-referrer")
            .header("x-content-type-options", "nosniff")
            .type(image.mediaType)
            .send(Buffer.from(image.bytes));
        }
        const asked = new URLSearchParams(rawQuery(request));
        const after = asked.get("after") ?? "0";
        if (!/^(0|[1-9][0-9]{0,15})$/u.test(after)) options.rejectBody(400);
        const runs = asked.get("runs");
        if (runs !== null && runs !== "page") options.rejectBody(400);
        const runId = segments.length === 4 ? segments[2] : undefined;
        if (runId !== undefined && !MACHINE_STRING.test(runId)) options.rejectBody(400);
        const query = threadGatewayMessageSchema.parse({
          ...envelope(
            authenticated,
            "query",
            runId === undefined ? "thread.detail" : "thread.execution",
            `device-query:${stableSuffix(authenticated.device.id, `${threadId}\n${runId ?? ""}\n${now().toISOString()}`)}`,
          ),
          payload: {
            threadId,
            ...(runId === undefined ? {} : { runId }),
            afterSequence: Number(after),
            limit: 200,
            ...(runs === null || runId !== undefined ? {} : { runs }),
          },
        }) as ThreadGatewayRequestMessage;
        return options.sendJson(
          reply,
          200,
          await options.threadGateway.request(authentication, query),
        );
      });

      device.post("/payloads/text", async (request, reply) => {
        const { authentication } = await authenticate(request);
        if (!options.readPayload) return options.rejectNotAllowed();
        const body = json(request);
        const refs = body["refs"];
        if (
          Object.keys(body).some((key) => key !== "refs") ||
          !Array.isArray(refs) ||
          refs.length === 0 ||
          refs.some((ref) => typeof ref !== "string" || !MACHINE_STRING.test(ref)) ||
          new Set(refs).size !== refs.length
        )
          options.rejectBody(400);
        if ((refs as string[]).length > DEVICE_PAYLOAD_TEXT_MAXIMUM_REFS) options.rejectBody(413);
        const readPayload = options.readPayload;
        const items: Record<string, unknown> = {};
        const deferred: string[] = [];
        let responseBytes = 0;
        for (const payloadRef of refs as string[]) {
          if (deferred.length > 0) {
            deferred.push(payloadRef);
            continue;
          }
          try {
            const payload = await readPayload({ authentication, payloadRef });
            const item = {
              text: payload.content,
              contentType: payload.contentType,
              dataClassification: payload.dataClassification,
            };
            const bytes = Buffer.byteLength(JSON.stringify(item), "utf8");
            if (responseBytes > 0 && responseBytes + bytes > DEVICE_PAYLOAD_TEXT_RESPONSE_BYTES) {
              deferred.push(payloadRef);
              continue;
            }
            responseBytes += bytes;
            items[payloadRef] = item;
          } catch (error) {
            if (!isNotFound(error)) throw error;
            items[payloadRef] = null;
          }
        }
        return options.sendJson(reply, 200, { items, deferred });
      });

      const submitOwnerMessage = async (input: {
        readonly authenticated: AuthenticatedDeviceRequest;
        readonly messageId: string;
        readonly threadId: string;
        readonly expectedRevision: number;
        readonly text: string;
        readonly proofPrefix: string;
      }) => {
        const { authenticated } = input;
        const { authentication } = authenticated;
        const suffix = stableSuffix(authenticated.device.id, input.messageId);
        const contentRef = await options.protectText({
          authentication,
          idempotencyKey: `device-content:${suffix}`,
          content: input.text,
        });
        const resultRef = await options.protectText({
          authentication,
          idempotencyKey: `device-result:${suffix}`,
          content: "thread-action:submit",
        });
        const idempotencyKey = `device-message:${suffix}`;
        const choice = options.chatModels
          ? await options.chatModels.ownerChoice(scope(authentication))
          : null;
        const command = threadGatewayMessageSchema.parse({
          schemaVersion: THREAD_GATEWAY_SCHEMA_VERSION,
          kind: "command",
          type: choice ? "thread.message.submit_configured" : "thread.message.submit",
          messageId: `command:${suffix}`,
          correlationId: `correlation:${suffix}`,
          causationId: null,
          scope: { ownerId: authentication.ownerId, agentId: options.authority.agentId },
          authority: {
            deploymentId: options.authority.deploymentId,
            authorityEpoch: options.authority.authorityEpoch,
            fencingToken: options.authority.fencingToken,
          },
          actor: { actorType: "owner", actorId: authentication.ownerId },
          idempotencyKey,
          payload: {
            ...(choice ? { modelRef: choice.modelRef, thinkingLevel: choice.thinkingLevel } : {}),
            threadId: input.threadId,
            expectedRevision: input.expectedRevision,
            messageId: `message:${suffix}`,
            turnId: `turn:${suffix}`,
            runId: `run:${suffix}`,
            sessionId: authentication.sessionId,
            contentRef,
            sourceProofRef: `${input.proofPrefix}${authenticated.device.id}`,
            dataClassification: "private",
            occurredAt: now().toISOString(),
            resultRef,
          },
        }) as ThreadGatewayRequestMessage;
        return options.threadGateway.request(authentication, command);
      };

      device.post("/messages", async (request, reply) => {
        const authenticated = await authenticate(request);
        const { authentication } = authenticated;
        const body = json(request);
        if (
          Object.keys(body).some(
            (key) =>
              ![
                "messageId",
                "threadId",
                "expectedRevision",
                "text",
                "utteranceId",
                "voice",
                "spoken",
              ].includes(key),
          ) ||
          (body["spoken"] !== undefined &&
            (body["spoken"] !== true || body["voice"] !== undefined)) ||
          (body["voice"] !== undefined &&
            (body["utteranceId"] === undefined || parseVoiceEvidence(body["voice"]) === null)) ||
          (body["utteranceId"] !== undefined &&
            (typeof body["utteranceId"] !== "string" ||
              !UTTERANCE_ID_PATTERN.test(body["utteranceId"]))) ||
          typeof body["messageId"] !== "string" ||
          !MESSAGE_ID_PATTERN.test(body["messageId"]) ||
          typeof body["threadId"] !== "string" ||
          !MACHINE_STRING.test(body["threadId"]) ||
          !Number.isSafeInteger(body["expectedRevision"]) ||
          (body["expectedRevision"] as number) < 1 ||
          typeof body["text"] !== "string" ||
          body["text"].trim().length === 0 ||
          body["text"].length > MESSAGE_TEXT_MAXIMUM
        )
          options.rejectBody(400);
        let heardByPhone = false;
        if (body["voice"] !== undefined) {
          const evidence = parseVoiceEvidence(body["voice"]) as VoiceEvidence;
          const verdict = decideVoiceCommand(evidence, options.voiceGates?.());
          if (!verdict.accepted)
            return options.sendJson(reply, 409, {
              error: { code: VOICE_COMMAND_UNCONFIRMED_CODE, reason: verdict.reason },
            });
          heardByPhone = evidence.trigger !== "hands_on";
        }
        if (typeof body["utteranceId"] === "string")
          options.prefetch?.settle({
            deviceId: authenticated.device.id,
            utteranceId: body["utteranceId"],
            finalText: body["text"] as string,
          });
        const accepted = await submitOwnerMessage({
          authenticated,
          messageId: body["messageId"] as string,
          threadId: body["threadId"] as string,
          expectedRevision: body["expectedRevision"] as number,
          text: body["text"] as string,
          proofPrefix: heardByPhone
            ? PHONE_VOICE_PROOF_PREFIX
            : body["spoken"] === true
              ? TALK_PROOF_PREFIX
              : DEVICE_PROOF_PREFIX,
        });
        if (typeof body["utteranceId"] === "string" && options.perception)
          await options.perception.recordCommandUtterance(
            scope(authentication),
            body["utteranceId"],
          );
        return options.sendJson(reply, 200, accepted);
      });

      device.post("/voice-timing", async (request, reply) => {
        const { device: paired, authentication } = await authenticate(request);
        if (!options.recordVoiceTiming) return options.rejectNotAllowed();
        const body = json(request);
        only(body, ["messageId", "saidAt", "firstTextAt", "firstSoundAt"]);
        const { messageId, saidAt, firstTextAt, firstSoundAt } = body;
        const instant = (value: unknown): value is string =>
          typeof value === "string" &&
          ISO_MILLISECONDS.test(value) &&
          !Number.isNaN(Date.parse(value));
        if (
          typeof messageId !== "string" ||
          !MESSAGE_ID_PATTERN.test(messageId) ||
          !instant(saidAt) ||
          !instant(firstTextAt) ||
          (firstSoundAt !== null && !instant(firstSoundAt))
        )
          return options.rejectBody(400);
        const outcome = await options.recordVoiceTiming({
          authentication,
          messageId,
          runId: `run:${stableSuffix(paired.id, messageId)}`,
          saidAt,
          firstTextAt,
          firstSoundAt,
        });
        if (outcome === "unknown_run") return options.rejectBody(404);
        return options.sendJson(reply, 200, { recorded: true });
      });

      device.get("/voice-timing", async (request, reply) => {
        await authenticate(request);
        if (!options.listVoiceTiming) return options.rejectNotAllowed();
        const query = new URLSearchParams(rawQuery(request));
        const requested = query.get("limit");
        if (requested !== null && !/^[1-9][0-9]{0,5}$/.test(requested))
          return options.rejectBody(400);
        const limit = Math.min(requested === null ? 20 : Number(requested), 50);
        return options.sendJson(reply, 200, { items: await options.listVoiceTiming(limit) });
      });

      device.post("/attachments", async (request, reply) => {
        const { device: paired, authentication } = await authenticate(request);
        const chat = options.chatAttachments?.();
        if (!chat) return options.rejectNotAllowed();
        const body = json(request);
        only(body, ["requestId", "content", "as"]);
        const { requestId, content } = body;
        const kind = body["as"];
        if (
          typeof requestId !== "string" ||
          !ATTACHMENT_REQUEST_ID.test(requestId) ||
          typeof content !== "string" ||
          content.length === 0 ||
          kind !== "image"
        )
          return options.rejectBody(400);
        if (!chat.images) return options.rejectBody(415);
        const limits = presentDeviceAttachments(options.configuration(), chat);
        if (content.length > limits.imageCharacters) return options.rejectBody(413);
        if (!CHAT_IMAGE_DATA_URL.test(content)) return options.rejectBody(400);
        const ref = await options.protectText({
          authentication,
          idempotencyKey: `device-attachment:${stableSuffix(paired.id, requestId)}`,
          content,
          contentType: "text/x-himawari-image",
        });
        return options.sendJson(reply, 201, { ref });
      });

      const chatFiles = (): DeviceChatFiles => options.chatFiles ?? options.rejectNotAllowed();
      const mainThread = async (authenticated: AuthenticatedDeviceRequest) => {
        const { authentication } = authenticated;
        const suffix = randomBytes(20).toString("hex");
        const snapshot = await options.threadGateway.request(
          authentication,
          threadGatewayMessageSchema.parse({
            schemaVersion: THREAD_GATEWAY_SCHEMA_VERSION,
            kind: "query",
            type: "thread.main",
            messageId: `query:${suffix}`,
            correlationId: `correlation:${suffix}`,
            causationId: null,
            scope: { ownerId: authentication.ownerId, agentId: options.authority.agentId },
            authority: {
              deploymentId: options.authority.deploymentId,
              authorityEpoch: options.authority.authorityEpoch,
              fencingToken: options.authority.fencingToken,
            },
            actor: { actorType: "owner", actorId: authentication.ownerId },
            payload: {},
          }) as ThreadGatewayRequestMessage,
        );
        if (snapshot.type !== "thread.main_snapshot")
          throw new ApplicationPortError(
            PORT_ERROR_CODES.NOT_AUTHORITATIVE,
            "THREAD_MAIN_UNAVAILABLE",
          );
        return snapshot.payload.thread;
      };

      const shares = new Map<string, Promise<unknown>>();
      const oneAtATime = async <T>(key: string, work: () => Promise<T>): Promise<T> => {
        const previous = shares.get(key) ?? Promise.resolve();
        const next = previous.catch(() => undefined).then(work);
        shares.set(key, next);
        try {
          return await next;
        } finally {
          if (shares.get(key) === next) shares.delete(key);
        }
      };

      device.post(`/${DEVICE_SHARE_PATH}`, async (request, reply) => {
        const files = chatFiles();
        const authenticated = await options.devices.authenticate({
          request: signed(request),
          expectedAuthority: options.publicOrigin.host,
          repeatable: { maximumAgeSeconds: DEVICE_SHARE_SIGNATURE_AGE_SECONDS },
        });
        const { device: paired, authentication } = authenticated;
        if (header(request, "content-type") !== DEVICE_SHARE_CONTENT_TYPE)
          return options.rejectBody(415);
        const part = parseDeviceSharePart(request.body as Buffer);
        if (!part) return options.rejectBody(400);
        const chat = options.chatAttachments?.();
        if (!chat) return options.rejectNotAllowed();
        const limits = presentDeviceAttachments(options.configuration(), chat, true);
        if (part.count > limits.perMessage || part.text.length > limits.messageCharacters)
          return options.rejectBody(413);
        if (part.item && part.item.file.length > (limits.fileBytes ?? 0))
          return options.rejectBody(413);
        const picture = part.item?.picture;
        if (picture && !chat.images) return options.rejectBody(415);
        if (picture && chatImageCharacters(picture.length) > limits.imageCharacters)
          return options.rejectBody(413);
        return oneAtATime(`${paired.id}\n${part.shareId}`, async () => {
          let { threadId, revision } = await mainThread(authenticated);
          const text = await keepDeviceSharePart(
            files,
            { scope: scope(authentication), deviceId: paired.id, authentication, threadId },
            part,
          );
          if (text === null) return options.sendJson(reply, 202, { state: "waiting" });
          if (text.length > limits.messageCharacters) return options.rejectBody(413);
          for (let attempt = 0; attempt < SHARE_CONFLICT_ATTEMPTS; attempt += 1) {
            const accepted = await submitOwnerMessage({
              authenticated,
              messageId: deviceShareMessageId(part.shareId),
              threadId,
              expectedRevision: revision,
              text,
              proofPrefix: DEVICE_PROOF_PREFIX,
            });
            if (accepted.type !== "thread.conflict")
              return options.sendJson(reply, 200, { state: "sent", threadId });
            ({ threadId, revision } = await mainThread(authenticated));
          }
          throw new ApplicationPortError(PORT_ERROR_CODES.CONFLICT, "SHARE_THREAD_BUSY");
        });
      });

      const actionFiles = (): DeviceActionFiles =>
        options.actionFiles ?? options.rejectNotAllowed();
      const fileFacts = (input: Readonly<Record<string, unknown>>) => {
        const { name, bytes, sha256 } = input;
        if (
          typeof name !== "string" ||
          name.trim().length === 0 ||
          Buffer.byteLength(name) > CHAT_FILE_NAME_BYTES ||
          !Number.isSafeInteger(bytes) ||
          (bytes as number) < 0 ||
          typeof sha256 !== "string" ||
          !CHAT_FILE_SHA256.test(sha256)
        )
          return undefined;
        return { name, bytes: bytes as number, sha256 };
      };
      const refuseTooLarge = (bytes: number) => {
        const limit = options.configuration().limits["device.upload.file_bytes"];
        if (bytes > limit)
          throw new PairedDeviceError(PAIRED_DEVICE_ERROR_CODES.UPLOAD_TOO_LARGE, 413, {
            limit,
            key: "device.upload.file_bytes",
          });
      };

      device.post("/actions/files/begin", async (request, reply) => {
        const files = actionFiles();
        const { device: paired, authentication } = await authenticate(request);
        const body = json(request);
        only(body, ["actionId", "part", "name", "bytes", "sha256"]);
        const { actionId, part } = body;
        const facts = fileFacts(body);
        if (
          !facts ||
          typeof actionId !== "string" ||
          !DEVICE_ACTION_ID_PATTERN.test(actionId) ||
          !(DEVICE_ACTION_FILE_PARTS as readonly unknown[]).includes(part)
        )
          return options.rejectBody(400);
        refuseTooLarge(facts.bytes);
        const begun = await files.begin({
          scope: scope(authentication),
          deviceId: paired.id,
          actionId,
          part: part as DeviceActionFilePart,
          ...facts,
        });
        return options.sendJson(reply, 201, {
          ...begun,
          chunkBytes: chatFileChunkBytes(options.configuration()),
        });
      });

      device.get("/actions/files/content/:actionId", async (request, reply) => {
        const files = actionFiles();
        const { device: paired } = await authenticate(request);
        if (rawQuery(request) !== "") return options.rejectBody(400);
        const { actionId } = request.params as { readonly actionId: string };
        const file = DEVICE_ACTION_ID_PATTERN.test(actionId)
          ? await files.handedOver({ deviceId: paired.id, actionId })
          : undefined;
        if (!file) throw new PairedDeviceError(PAIRED_DEVICE_ERROR_CODES.FILE_UPLOAD_UNKNOWN, 404);
        return reply
          .code(200)
          .header("cache-control", "no-store")
          .header("x-content-type-options", "nosniff")
          .header("content-length", String(file.bytes))
          .type("application/octet-stream")
          .send(createReadStream(file.filePath));
      });

      device.post("/files/begin", async (request, reply) => {
        const files = chatFiles();
        const { device: paired, authentication } = await authenticate(request);
        const body = json(request);
        only(body, ["requestId", "threadId", "name", "bytes", "sha256", "as"]);
        const { requestId, threadId } = body;
        const facts = fileFacts(body);
        const image = body["as"] === "image";
        if (
          !facts ||
          typeof requestId !== "string" ||
          !ATTACHMENT_REQUEST_ID.test(requestId) ||
          typeof threadId !== "string" ||
          !MACHINE_STRING.test(threadId) ||
          (body["as"] !== undefined && !image)
        )
          return options.rejectBody(400);
        const chat = options.chatAttachments?.();
        if (image && !chat?.images) return options.rejectBody(415);
        if (image && chat) {
          const { imageCharacters } = presentDeviceAttachments(options.configuration(), chat);
          if (chatImageCharacters(facts.bytes) > imageCharacters) return options.rejectBody(413);
        }
        refuseTooLarge(facts.bytes);
        const begun = await files.begin({
          scope: scope(authentication),
          deviceId: paired.id,
          requestId,
          threadId,
          ...facts,
          image,
        });
        return options.sendJson(reply, 201, {
          ...begun,
          chunkBytes: chatFileChunkBytes(options.configuration()),
        });
      });

      const chunkFile =
        (shelf: () => Pick<DeviceChatFiles, "chunk" | "complete">) =>
        async (request: FastifyRequest, reply: FastifyReply) => {
          const files = shelf();
          const { device: paired, authentication } = await authenticate(request);
          const body = json(request);
          only(body, ["uploadId", "offset", "data"]);
          const { uploadId, offset, data } = body;
          if (
            typeof uploadId !== "string" ||
            !CHAT_FILE_UPLOAD_ID.test(uploadId) ||
            !Number.isSafeInteger(offset) ||
            (offset as number) < 0 ||
            typeof data !== "string" ||
            data.length === 0 ||
            !BASE64_BODY.test(data)
          )
            return options.rejectBody(400);
          const chunk = Buffer.from(data, "base64");
          if (chunk.length > chatFileChunkBytes(options.configuration()))
            return options.rejectBody(413);
          return options.sendJson(
            reply,
            200,
            await files.chunk({
              scope: scope(authentication),
              deviceId: paired.id,
              uploadId,
              offset: offset as number,
              data: chunk,
            }),
          );
        };
      device.post("/files/chunk", chunkFile(chatFiles));
      device.post("/actions/files/chunk", chunkFile(actionFiles));

      const phoneErrands = (): DevicePhoneErrands =>
        options.phoneErrands ?? options.rejectNotAllowed();

      device.post("/actions/phone-errand/step", async (request, reply) => {
        const errands = phoneErrands();
        const { device: paired } = await authenticate(request);
        const body = json(request);
        only(body, ["actionId", "picture", "view"]);
        const { actionId, picture } = body;
        const view = parsePhoneErrandView(body["view"]);
        if (
          typeof actionId !== "string" ||
          !DEVICE_ACTION_ID_PATTERN.test(actionId) ||
          typeof picture !== "string" ||
          !BASE64_BODY.test(picture) ||
          view === null
        )
          return options.rejectBody(400);
        const bytes = Buffer.from(picture, "base64");
        if (!isWholeJpeg(bytes)) return options.rejectBody(415);
        const left = new AbortController();
        reply.raw.once("close", () => left.abort());
        const step = await errands.step({
          deviceId: paired.id,
          actionId,
          picture: new Uint8Array(bytes),
          view,
          signal: left.signal,
        });
        if (step.kind === "decided") return options.sendJson(reply, 200, step.decision);
        if (step.kind === "not_under_way")
          return options.sendJson(reply, 409, { code: "PHONE_ERRAND_NOT_UNDER_WAY" });
        return options.sendJson(reply, 503, {
          code: step.kind === "cannot_see" ? "PHONE_ERRAND_CANNOT_SEE" : "PHONE_ERRAND_NO_ANSWER",
        });
      });

      device.post("/actions/phone-errand/numbers", async (request, reply) => {
        const errands = phoneErrands();
        const { device: paired } = await authenticate(request);
        const body = json(request);
        only(body, ["actionId", "numbers"]);
        const { actionId } = body;
        const numbers = parsePhoneErrandNumbers(body["numbers"]);
        if (
          typeof actionId !== "string" ||
          !DEVICE_ACTION_ID_PATTERN.test(actionId) ||
          numbers === null
        )
          return options.rejectBody(400);
        const kept = await errands.numbers({ deviceId: paired.id, actionId, numbers });
        if (!kept) return options.sendJson(reply, 409, { code: "PHONE_ERRAND_NOT_UNDER_WAY" });
        return options.sendJson(reply, 200, { kept });
      });

      const completeFile =
        (shelf: () => Pick<DeviceChatFiles, "chunk" | "complete">) =>
        async (request: FastifyRequest, reply: FastifyReply) => {
          const files = shelf();
          const { device: paired, authentication } = await authenticate(request);
          const body = json(request);
          only(body, ["uploadId"]);
          const { uploadId } = body;
          if (typeof uploadId !== "string" || !CHAT_FILE_UPLOAD_ID.test(uploadId))
            return options.rejectBody(400);
          return options.sendJson(
            reply,
            201,
            await files.complete({
              scope: scope(authentication),
              deviceId: paired.id,
              authentication,
              uploadId,
            }),
          );
        };
      device.post("/files/complete", completeFile(chatFiles));
      device.post("/actions/files/complete", completeFile(actionFiles));

      device.post("/payloads/text/new", async (request, reply) => {
        const { device: paired, authentication } = await authenticate(request);
        const { idempotencyKey, ...text } = json(request);
        const admitted = parseTextAdmission(text, PLAIN_TEXT_MAXIMUM_CHARACTERS);
        if (
          typeof idempotencyKey !== "string" ||
          !MESSAGE_ID_PATTERN.test(idempotencyKey) ||
          !admitted
        )
          return options.rejectBody(400);
        const payloadRef = await options.protectText({
          authentication,
          idempotencyKey: `device-text:${stableSuffix(paired.id, idempotencyKey)}`,
          ...admitted,
        });
        return options.sendJson(reply, 201, { payloadRef });
      });

      device.post("/approvals/challenge", async (request, reply) => {
        const { device: paired } = await authenticate(request);
        return options.sendJson(reply, 201, options.devices.issueConfirmChallenge(paired.id));
      });

      const pushPort = (): DevicePushPort => {
        if (!options.push) throw new DevicePushError(DEVICE_PUSH_ERROR_CODES.NOT_CONFIGURED, 503);
        return options.push;
      };

      device.post("/push/register", async (request, reply) => {
        const authenticated = await authenticate(request);
        return options.sendJson(
          reply,
          200,
          await pushPort().register({
            scope: scope(authenticated.authentication),
            device: authenticated.device,
            body: json(request),
          }),
        );
      });

      device.post("/companions", async (request, reply) => {
        const authenticated = await authenticate(request);
        return options.sendJson(
          reply,
          200,
          await pushPort().linkCompanion({
            scope: scope(authenticated.authentication),
            device: authenticated.device,
            body: json(request),
          }),
        );
      });

      device.post("/approvals/respond", async (request, reply) => {
        const authenticated = await authenticate(request);
        if (!options.gateways.v2)
          throw new DeviceGatewayError(DEVICE_GATEWAY_ERROR_CODES.GATEWAY_UNAVAILABLE, 503);
        const token = await pushPort().takeAction({
          device: authenticated.device,
          confirmed: authenticated.confirmed,
          body: json(request),
        });
        const approval = token.approval;
        if (approval === null)
          throw new DevicePushError(DEVICE_PUSH_ERROR_CODES.ACTION_INVALID, 410);
        const decisions = { approve: "approved", deny: "denied" } as const;
        const reference = token.tokenHash.slice(0, 40);
        try {
          return options.sendJson(
            reply,
            200,
            await dispatchDeviceGatewayRequest({
              request: classifyDeviceGatewayRequest({
                gateway: "v2",
                type: "approval.respond",
                messageId: `notification-action:${reference}`,
                idempotencyKey: `notification-action:${reference}`,
                dataClassification: "private",
                risk: "medium",
                payload: {
                  approvalRequestId: approval.requestId,
                  expectedRevision: approval.revision,
                  decision: decisions[token.action],
                  semanticSnapshotHash: approval.snapshotHash,
                  editedPayloadRef: null,
                  recentAuthenticationRef: DEVICE_REFERENCE_PLACEHOLDER,
                },
              }),
              confirmed: authenticated.confirmed,
              notificationAction: true,
              pairedDeviceId: authenticated.device.id,
              authentication: authenticated.authentication,
              authority: options.authority,
              gateways: options.gateways,
              audit: options.audit,
              ...(options.onAuditFailed ? { onAuditFailed: options.onAuditFailed } : {}),
              now,
            }),
          );
        } catch (error) {
          if (error instanceof ApplicationPortError)
            throw new DevicePushError(DEVICE_PUSH_ERROR_CODES.ACTION_INVALID, 410);
          throw error;
        }
      });

      device.post("/gateway", async (request, reply) => {
        const authenticated = await authenticate(request);
        const classified = classifyDeviceGatewayRequest(json(request));
        options.nameOperation?.(request, classified.entry.type);
        return options.sendJson(
          reply,
          200,
          await dispatchDeviceGatewayRequest({
            request: classified,
            confirmed: authenticated.confirmed,
            pairedDeviceId: authenticated.device.id,
            authentication: authenticated.authentication,
            authority: options.authority,
            gateways: options.gateways,
            audit: options.audit,
            ...(options.onAuditFailed ? { onAuditFailed: options.onAuditFailed } : {}),
            now,
          }),
        );
      });

      device.get("/home", async (request, reply) => {
        const authenticated = await authenticate(request);
        const query = new URLSearchParams(rawQuery(request));
        const locale = query.get("locale");
        if (
          [...query.keys()].some((name) => name !== "locale") ||
          query.getAll("locale").length !== 1 ||
          !(HOME_LOCALES as readonly string[]).includes(locale ?? "")
        )
          return options.rejectBody(400);
        const result = (await dispatchDeviceGatewayRequest({
          request: classifyDeviceGatewayRequest({
            gateway: "v2",
            type: "home.read",
            messageId: `home-${stableSuffix(authenticated.device.id, now().toISOString())}`,
            dataClassification: "private",
            risk: "low",
            payload: { locale },
          }),
          confirmed: authenticated.confirmed,
          pairedDeviceId: authenticated.device.id,
          authentication: authenticated.authentication,
          authority: options.authority,
          gateways: options.gateways,
          audit: options.audit,
          now,
        })) as { readonly payload: unknown };
        return options.sendJson(reply, 200, result.payload);
      });

      device.post("/home/act", async (request, reply) => {
        const authenticated = await authenticate(request);
        const body = json(request);
        const { key, action, binding, requestId } = body;
        if (
          Object.keys(body).some(
            (name) => !["key", "action", "binding", "requestId"].includes(name),
          ) ||
          typeof key !== "string" ||
          typeof action !== "string" ||
          typeof requestId !== "string" ||
          !MACHINE_STRING.test(requestId) ||
          !options.home
        )
          return options.rejectBody(400);
        if (typeof binding !== "string")
          throw new DeviceGatewayError(DEVICE_GATEWAY_ERROR_CODES.HOME_ACTION_INVALID, 400);
        const replayKey = `${authenticated.device.id}\n${requestId}`;
        const replay = homeActReplays.get(replayKey);
        if (replay && now().getTime() - replay.at < HOME_ACT_REPLAY_WINDOW_MS)
          return options.sendJson(reply, 200, replay.response);
        const resolved = await options.home.resolveAction({ key, action, binding });
        if (!resolved.ok)
          throw new DeviceGatewayError(
            resolved.reason === "binding_invalid" || resolved.reason === "action_not_offered"
              ? DEVICE_GATEWAY_ERROR_CODES.HOME_ACTION_INVALID
              : DEVICE_GATEWAY_ERROR_CODES.HOME_ACTION_STALE,
            resolved.reason === "binding_invalid" || resolved.reason === "action_not_offered"
              ? 400
              : 409,
          );
        const suffix = stableSuffix(authenticated.device.id, `home-act:${requestId}`);
        const rememberHomeAct = (target: typeof reply, status: number, response: unknown) => {
          homeActReplays.set(replayKey, { response, at: now().getTime() });
          if (homeActReplays.size > HOME_ACT_REPLAY_LIMIT)
            homeActReplays.delete(homeActReplays.keys().next().value as string);
          return options.sendJson(target, status, response);
        };
        const classified = classifyDeviceGatewayRequest({
          gateway: "v2",
          type: resolved.type,
          messageId: `home-act-${suffix}`,
          idempotencyKey: `home-act-${suffix}`,
          dataClassification: resolved.dataClassification,
          risk: "low",
          payload: resolved.payload,
        });
        return rememberHomeAct(
          reply,
          200,
          await dispatchDeviceGatewayRequest({
            request: { ...classified, tier: resolved.ownerPresence ? "change" : "tighten" },
            confirmed: authenticated.confirmed,
            pairedDeviceId: authenticated.device.id,
            authentication: authenticated.authentication,
            authority: options.authority,
            gateways: options.gateways,
            audit: options.audit,
            auditAction: "device.home.act",
            ...(options.onAuditFailed ? { onAuditFailed: options.onAuditFailed } : {}),
            now,
          }),
        );
      });

      device.post("/utterances/partial", async (request, reply) => {
        const authenticated = await authenticate(request);
        const body = json(request);
        if (
          Object.keys(body).some((key) => !["utteranceId", "text"].includes(key)) ||
          typeof body["utteranceId"] !== "string" ||
          !UTTERANCE_ID_PATTERN.test(body["utteranceId"]) ||
          typeof body["text"] !== "string" ||
          body["text"].trim().length === 0 ||
          body["text"].length > MESSAGE_TEXT_MAXIMUM
        )
          options.rejectBody(400);
        if (!options.prefetch)
          return options.sendJson(reply, 200, { prepared: false, reason: "unavailable" });
        return options.sendJson(
          reply,
          200,
          await options.prefetch.prepare({
            authentication: authenticated.authentication,
            deviceId: authenticated.device.id,
            utteranceId: body["utteranceId"] as string,
            text: body["text"] as string,
          }),
        );
      });

      device.get("/stream", async (request, reply) => {
        const authenticated = await authenticate(request);
        const { authentication } = authenticated;
        const after = new URLSearchParams(rawQuery(request)).get("after");
        if (after !== null && !MACHINE_STRING.test(after)) options.rejectBody(400);
        const configuration = options.configuration();
        const subscription = threadGatewayMessageSchema.parse({
          schemaVersion: THREAD_GATEWAY_SCHEMA_VERSION,
          kind: "subscription",
          type: "thread.events",
          messageId: `device-stream:${stableSuffix(authenticated.device.id, now().toISOString())}`,
          correlationId: `device:${authenticated.device.id}`,
          causationId: null,
          scope: { ownerId: authentication.ownerId, agentId: options.authority.agentId },
          authority: {
            deploymentId: options.authority.deploymentId,
            authorityEpoch: options.authority.authorityEpoch,
            fencingToken: options.authority.fencingToken,
          },
          actor: { actorType: "owner", actorId: authentication.ownerId },
          payload: { afterCursor: after },
        }) as ThreadGatewaySubscription;
        const mac = authenticated.device.kind === "mac";
        const signalled = (source: AsyncGenerator<string>) => {
          const withSignals = options.threadSignals
            ? withThreadSignals(source, options.threadSignals)
            : source;
          const withActions = options.actions
            ? withDeviceActionSignals(withSignals, options.actions.hub, authenticated.device.id)
            : withSignals;
          return mac && options.notifications
            ? withDeviceNotifications(
                withActions,
                options.notifications.hub,
                authenticated.device.id,
              )
            : withActions;
        };
        const stream = Readable.from(
          boundedStream(
            signalled(
              options.streamThreadEvents({
                gateway: options.threadGateway,
                authentication,
                subscription,
                heartbeatMilliseconds: configuration.heartbeatSeconds * 1000,
                gone: whenGone(reply),
                include: (event) => DEVICE_THREAD_EVENT_TYPES.has(event.payload.eventType),
                revalidate: async () => {
                  if (!(await options.devices.stillActive(authenticated.device.id)))
                    throw new Error(PAIRED_DEVICE_ERROR_CODES.DEVICE_REVOKED);
                  options.push?.streamAlive(authenticated.device.id);
                },
              }),
            ),
            configuration.connectionMaxSeconds * 1000,
            options.handover,
          ),
        );
        holdStream(
          request,
          authenticated.device.id,
          stream,
          configuration.streamConnections,
          reply.raw,
        );
        if (!mac) {
          options.push?.streamOpened(authenticated.device.id);
          stream.once("close", () => options.push?.streamClosed(authenticated.device.id));
        }
        try {
          options.setStreamHeaders(reply);
          return reply.send(stream);
        } catch (error) {
          stream.destroy();
          throw error;
        }
      });
    },
    { prefix: DEVICE_API_PREFIX },
  );
}
