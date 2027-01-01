import { randomBytes } from "node:crypto";
import {
  type AgentThreadGatewayPort,
  type AuditLedgerPort,
  type CallPicture,
  type ChatAppConnectionStatus,
  type ChatAppField,
  DEVICE_HARD_LIMIT_KEYS,
  DEVICE_HARD_LIMITS,
  type DeviceActionService,
  type DeviceConfiguration,
  type GatewayAuthenticationContext,
  type OwnerScreenBook,
  type PairedDeviceScope,
  type PhoneErrandDecision,
  type PhoneErrandNumbers,
  type PhoneErrandView,
  type VaultService,
  type VoiceGates,
} from "@himawari-agent/application";
import {
  CHAT_IMAGE_DATA_URL_CHARACTERS,
  type ThreadExecutionEventsSubscription,
  type ThreadGatewayEvent,
  type ThreadGatewaySubscription,
} from "@himawari-agent/gateway-contracts";
import type { FastifyReply, FastifyRequest } from "fastify";
import type { AccountDeletion } from "../account-deletion.js";
import type { DeviceActionHub } from "../device-action-hub.js";
import type { DeviceBrowserChromeTokens } from "../device-browser-chrome.js";
import type { DeviceGatewayAuditFailure, DeviceGateways } from "../device-gateway.js";
import type { DeviceNotificationHub, DevicePresence } from "../device-notification-hub.js";
import type { DeviceProgramPort } from "../device-program.js";
import type { DevicePushPort } from "../device-push.js";
import { DEVICE_SHARE_HEADER_MAXIMUM_BYTES } from "../device-shares.js";
import type { DeviceSignInService } from "../device-sign-in.js";
import type { LookFrame } from "../look-cutting.js";
import type { PairedDeviceError, PairedDeviceService } from "../paired-device-service.js";
import type { PerceptionService } from "../perception-service.js";
import type { SpeechSynthesisPort } from "../speech-synthesis.js";
import type { TextAdmissionClassification } from "../text-admission.js";
import type { ThreadSignalHub } from "../thread-signal-hub.js";

export const DEVICE_API_PREFIX = "/api/device/v1" as const;
export const DEVICE_PAYLOAD_TEXT_RESPONSE_BYTES = 4 * 1024 * 1024;
export const MACHINE_STRING = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u;
export const ESCAPED_SLASH_CHARACTERS = 2;
export const SHARE_BESIDE_FILE_BYTES =
  DEVICE_SHARE_HEADER_MAXIMUM_BYTES + CHAT_IMAGE_DATA_URL_CHARACTERS;
export type DeviceTextClassification = TextAdmissionClassification;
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
  readonly madeAt?: string;
}

export interface DeviceLooks {
  readonly current: string;
  readonly firstMeeting: boolean;
  readonly looks: readonly DeviceLook[];
  readonly making: { readonly company: string } | null;
}

export const LOOK_PROBLEMS = Object.freeze({
  UNAVAILABLE: "LOOK_MAKER_UNAVAILABLE",
  BUSY: "LOOK_BEING_DRAWN",
  MONTH_USED_UP: "LOOK_MONTH_USED_UP",
  NOT_ALLOWED: "LOOK_NOT_ALLOWED",
  UNREADABLE: "LOOK_PHOTO_UNREADABLE",
  NOT_DRAWN: "LOOK_NOT_DRAWN",
  GONE: "LOOK_NOT_FOUND",
} as const);

export type LookProblemCode = (typeof LOOK_PROBLEMS)[keyof typeof LOOK_PROBLEMS];
export type LookRefusal = "someone_elses_character" | "real_person" | "sexual" | "gory";

export class LookProblem extends Error {
  readonly code: LookProblemCode;
  readonly refusal: LookRefusal | undefined;

  constructor(code: LookProblemCode, refusal?: LookRefusal) {
    super(code);
    this.name = "LookProblem";
    this.code = code;
    this.refusal = refusal;
  }
}

export interface DeviceFreshLook {
  readonly look: DeviceLook;
  readonly frame: LookFrame;
}

export interface DeviceLooksPort {
  list(): Promise<DeviceLooks>;
  choose(lookId: string): Promise<DeviceLooks | undefined>;
  make(photo: Uint8Array, signal: AbortSignal): Promise<DeviceFreshLook>;
  remove(lookId: string): Promise<DeviceLooks | undefined>;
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

export const CALLBACK_SCHEME_PATTERN = /^[a-z][a-z0-9+-]*(?:\.[a-z0-9+-]+)+$/u;
export const CALLBACK_SCHEME_MAXIMUM_LENGTH = 128;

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

export function header(request: FastifyRequest, name: string): string | undefined {
  const value = request.headers[name];
  return typeof value === "string" ? value : undefined;
}

export function rawQuery(request: FastifyRequest): string {
  const index = request.url.indexOf("?");
  return index < 0 ? "" : request.url.slice(index + 1);
}

export function requestPath(request: FastifyRequest): string {
  return request.url.split("?", 1)[0] ?? request.url;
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

export interface ShownInVoiceCall {
  readonly authentication: GatewayAuthenticationContext;
  readonly deviceId: string;
  readonly callId: string;
}

export type ShowInVoiceCall = (from: ShownInVoiceCall, picture: CallPicture) => boolean;
export type ReadInVoiceCall = (from: ShownInVoiceCall, takenAtMs: number, words: string) => void;

export function presentDeviceLimits(configuration: DeviceConfiguration) {
  return DEVICE_HARD_LIMIT_KEYS.map((key) => ({
    key,
    unit: DEVICE_HARD_LIMITS[key].unit,
    value: configuration.limits[key],
    defaultValue: DEVICE_HARD_LIMITS[key].defaultValue,
    onExceed: DEVICE_HARD_LIMITS[key].onExceed,
  }));
}
