import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import {
  APPROVAL_HAND_OVER_SIGN_IN_FIELDS,
  ApplicationPortError,
  type ApprovalDisplayInput,
  type ApprovalHandOver,
  type ApprovalHandOverInput,
  type ApprovalPurchase,
  moneyIn,
  type OutgoingContent,
  OWN_COMPUTER_PLACE,
  OWNER_MAC_PLACE,
  type OwnerScreenBook,
  type OwnerTimeZoneReader,
  PORT_ERROR_CODES,
  type ProductConfiguration,
  purchaseClaimsOf,
  type RuntimeToolDescriptor,
  type RuntimeToolInvocation,
  type SubmissionCard,
  type ToolPlace,
  VaultError,
  type VaultScope,
  type VaultService,
  type VaultTotpCode,
  vaultOrigin,
} from "@himawari-agent/application";
import {
  reportedToolFailure,
  type ToolFailureCode,
} from "@himawari-agent/application/tool-failures";
import { registrableSite } from "@himawari-agent/platform-node";
import {
  TOOL_BROWSER,
  TOOL_BROWSER_ACCEPTS,
  TOOL_BROWSER_ACCOUNT,
  TOOL_BROWSER_ACTION,
  TOOL_BROWSER_BECAUSE,
  TOOL_BROWSER_CARD,
  TOOL_BROWSER_ENTRIES,
  TOOL_BROWSER_FIELDS,
  TOOL_BROWSER_FILE,
  TOOL_BROWSER_ITEM,
  TOOL_BROWSER_KEY,
  TOOL_BROWSER_MAIL,
  TOOL_BROWSER_NUMBER,
  TOOL_BROWSER_OFFSET,
  TOOL_BROWSER_ORDER,
  TOOL_BROWSER_PURCHASE,
  TOOL_BROWSER_PURPOSE,
  TOOL_BROWSER_REASON,
  TOOL_BROWSER_REF,
  TOOL_BROWSER_SEND,
  TOOL_BROWSER_SHOW,
  TOOL_BROWSER_SUBMIT,
  TOOL_BROWSER_TERMS,
  TOOL_BROWSER_TEXT,
  TOOL_BROWSER_URL,
  TOOL_BROWSER_WHERE,
  TOOL_RESULT_BROWSER_CARD_DIFFERS,
  TOOL_RESULT_BROWSER_CARD_NOT_CHECKED,
  TOOL_RESULT_BROWSER_CARD_OWNERS_STEP,
  TOOL_RESULT_BROWSER_CARD_PAGE_INSTRUCTS,
  TOOL_RESULT_BROWSER_CARD_WANTED,
  TOOL_RESULT_BROWSER_CLOSE_ON_MAC,
  TOOL_RESULT_BROWSER_CLOSED,
  TOOL_RESULT_BROWSER_FILE_NOT_READ,
  TOOL_RESULT_BROWSER_FILE_ON_MAC,
  TOOL_RESULT_BROWSER_FILE_WANTED,
  TOOL_RESULT_BROWSER_FILES,
  TOOL_RESULT_BROWSER_LEFT_FOR_OWNER,
  TOOL_RESULT_BROWSER_MAC_CHROME_GONE,
  TOOL_RESULT_BROWSER_MAC_CHROME_OUTDATED,
  TOOL_RESULT_BROWSER_MAC_DECLINED,
  TOOL_RESULT_BROWSER_MAC_LEFT,
  TOOL_RESULT_BROWSER_MAC_NO_WAY_BACK,
  TOOL_RESULT_BROWSER_MAC_OPENED,
  TOOL_RESULT_BROWSER_MAC_SIGN_IN,
  TOOL_RESULT_BROWSER_MAC_STILL_WAITING,
  TOOL_RESULT_BROWSER_MAC_STOPPED,
  TOOL_RESULT_BROWSER_MAIL_REFUSED,
  TOOL_RESULT_BROWSER_NO_PAGE,
  TOOL_RESULT_BROWSER_NO_PAYMENT_WAITING,
  TOOL_RESULT_BROWSER_NOT_ON_PHONE,
  TOOL_RESULT_BROWSER_ON_PHONE,
  TOOL_RESULT_BROWSER_OWN_ACCOUNT_STEP,
  TOOL_RESULT_BROWSER_OWN_ACCOUNT_WANTED,
  TOOL_RESULT_BROWSER_OWN_NETWORK,
  TOOL_RESULT_BROWSER_OWNER_CAME,
  TOOL_RESULT_BROWSER_PAGE_REOPENED,
  TOOL_RESULT_BROWSER_PAGE_TAKEN,
  TOOL_RESULT_BROWSER_PAY_BUTTON,
  TOOL_RESULT_BROWSER_PAYMENT_AMOUNT_DIFFERS,
  TOOL_RESULT_BROWSER_PAYMENT_CHANGED,
  TOOL_RESULT_BROWSER_PAYMENT_NOT_PLACED,
  TOOL_RESULT_BROWSER_PAYMENT_OWNERS_STEP,
  TOOL_RESULT_BROWSER_PAYMENT_PRESSED,
  TOOL_RESULT_BROWSER_PAYMENT_SETTLED,
  TOOL_RESULT_BROWSER_PAYMENT_UNCONFIRMED,
  TOOL_RESULT_BROWSER_POP_UP,
  TOOL_RESULT_BROWSER_PURCHASE_NOT_READY,
  TOOL_RESULT_BROWSER_REFUSED,
  TOOL_RESULT_BROWSER_REFUSED_LATELY,
  TOOL_RESULT_BROWSER_SCREENSHOT_NOT_SHOWN,
  TOOL_RESULT_BROWSER_SCREENSHOT_SHOWN,
  TOOL_RESULT_BROWSER_SCREENSHOT_TEXT_ONLY,
  TOOL_RESULT_BROWSER_SCREENSHOT_UNSAVED,
  TOOL_RESULT_BROWSER_SECRET_ON_PAGE,
  TOOL_RESULT_BROWSER_SIGN_UP_LEFT,
  TOOL_RESULT_BROWSER_SIGN_UP_REFUSED,
  TOOL_RESULT_BROWSER_SIGN_UP_SENT,
  TOOL_RESULT_BROWSER_SITE_NOT_ALLOWED,
  TOOL_RESULT_BROWSER_SITE_NOT_OPENED,
  TOOL_RESULT_BROWSER_STEP_FAILED,
  TOOL_RESULT_BROWSER_SUBMITTED,
  TOOL_RESULT_BROWSER_UNAVAILABLE,
  TOOL_RESULT_BROWSER_UNFILLED,
  TOOL_RESULT_BROWSER_UNFINISHED,
  TOOL_RESULT_BROWSER_USER_IN_CONTROL,
  TOOL_RESULT_BROWSER_VAULT_ASK_AGAIN,
  TOOL_RESULT_BROWSER_VAULT_DECLINED,
  TOOL_RESULT_BROWSER_VAULT_REFUSED,
} from "@himawari-agent/prompt-catalog";
import {
  ANY_PUBLIC_SITE,
  BROWSER_PROGRAM,
  USER_COMPUTER_REQUEST_BYTES,
  UserComputerClient,
  type UserComputerLiveChannel,
  type UserComputerLiveOpening,
} from "@himawari-agent/runtime-sandbox/computers";
import {
  BrowserPayments,
  type BrowserPurchaseCheck,
  notPlacedDisplay,
  type PaymentRefusal,
  PaymentRefused,
  type PaymentResponse,
  paidDisplay,
} from "./browser-payment.js";
import {
  type BrowserOwnMailbox,
  type SignUpFields,
  type SignUpPasswordField,
  signUpCard,
  signUpFieldsOf,
  signUpLeftForOwner,
  signUpOwnerFinishesRow,
  signUpPurpose,
} from "./browser-sign-up.js";
import {
  type BrowserEntry,
  type BrowserField,
  type BrowserSubmissionCheck,
  fieldLabel,
  judgeSubmission,
  replacesWaitingCard,
  SubmissionCards,
  submissionCardOf,
  submissionDisplay,
  submissionPage,
  wordsOf,
} from "./browser-submission.js";
import {
  type BrowserTabRecord,
  BrowserTabs,
  type BrowserTabTurn,
  browserSession,
} from "./browser-tabs.js";
import { type BrowserSightReport, type BrowserTrouble, onceEach } from "./browser-trouble.js";
import { BrowserFileError, type BrowserUpload } from "./production-browser-files.js";
import {
  handOverDisplay,
  type LeftHandOver,
  type LeftHandOvers,
} from "./production-browser-hand-overs.js";
import { type BrowserMemory, ProcessBrowserMemory } from "./production-browser-memory.js";
import {
  type MacChromeBridge,
  MacChromeError,
  type MacChromeStatus,
} from "./production-mac-chrome.js";
import {
  isMacChromeAsk,
  MAC_CHROME_BECAUSE,
  MAC_TASK_CHARACTERS,
  type MacChromeAsk,
  type MacChromeBecause,
  type MacChromeWaits,
  macAwayDisplay,
  macChromeDisplay,
  macChromeTitle,
} from "./production-mac-chrome-cards.js";
import type { PurchaseOrder, PurchaseRecord, PurchaseRecords } from "./production-purchases.js";
import { THREAD_ARTIFACT_COPY_LIMIT_BYTES } from "./production-thread-artifacts.js";
import type { ReplacedCard } from "./production-waiting-cards.js";

export const BROWSER_CAPABILITY_REF = "browser.use";
export const BROWSER_SITE_TARGET = "browser-site";
export const BROWSER_CARD_STEP = "browser:card";
export const BROWSER_PURCHASE_TARGET = "browser-purchase";
export const BROWSER_SIGN_IN_STEP = "browser:signed-in-site";
const MAC_CHROME_SITE_TARGET = "mac-chrome-site";
const MAC_SIGN_IN_STEP = "browser:mac-chrome-site";

export interface BrowserSignIn {
  readonly site: string;
  readonly onMac: boolean;
}

export function browserSignInAsk({ site, onMac }: BrowserSignIn) {
  return {
    step: `${onMac ? MAC_SIGN_IN_STEP : BROWSER_SIGN_IN_STEP}:${site}`,
    targets: [{ type: onMac ? MAC_CHROME_SITE_TARGET : BROWSER_SITE_TARGET, ref: site }],
  };
}

function macSiteOf(host: string): string {
  return host.replace(/^www\./u, "");
}

function withinSite(host: string, site: string): boolean {
  return host === site || host.endsWith(`.${site}`);
}

function addTo(sites: Map<string, Set<string>>, runId: string, site: string): void {
  sites.set(runId, (sites.get(runId) ?? new Set()).add(site));
}

const MODEL_ACTIONS = [
  "open",
  "read",
  "click",
  "type",
  "fill",
  "submit",
  "pay",
  "check_payment",
  "press",
  "back",
  "screenshot",
  "close",
  "sign_in",
  "ask_code",
  "sign_up",
  "mail_code",
  "mail_link",
  "hand_over",
] as const;
type ModelAction = (typeof MODEL_ACTIONS)[number];
const OFFLINE_ACTIONS: readonly ModelAction[] = ["read", "screenshot"];
const LOOKING_ACTIONS: readonly ModelAction[] = ["open", "read", "screenshot", "back"];
const IGNORED_ARGUMENTS: readonly string[] = ["browser", "hosts"];
const ON_MAC = "mac";
const OWN_ACCOUNT = "himawari";
const HAND_OVER_BROWSER = "public";
const ARGUMENTS: Readonly<Record<ModelAction, readonly string[]>> = Object.freeze({
  open: ["action", "url", "show", "where", "because", "purpose", "account"],
  read: ["action", "offset", "show"],
  click: ["action", "ref", "file"],
  type: ["action", "ref", "text", "submit"],
  fill: ["action", "entries", "card"],
  submit: ["action", "entries", "ref", "card"],
  pay: ["action", "ref", "purchase", "terms"],
  check_payment: ["action", "order"],
  press: ["action", "key"],
  back: ["action"],
  screenshot: ["action", "send"],
  close: ["action"],
  sign_in: ["action", "item", "fields", "submit", "purpose"],
  ask_code: ["action", "ref", "submit", "purpose"],
  sign_up: ["action", "entries", "fields", "accepts", "ref", "card"],
  mail_code: ["action", "mail", "number", "ref", "submit"],
  mail_link: ["action", "mail", "number"],
  hand_over: ["action", "reason", "fields", "ref", "card"],
});
const isAppSignInField = (name: string): name is ApprovalHandOverInput["name"] =>
  (APPROVAL_HAND_OVER_SIGN_IN_FIELDS as readonly string[]).includes(name);
const APP_SIGN_IN_VALUE_CHARACTERS = 4096;
const DEVICE_REQUEST_MS = 60_000;
const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;
const NOT_LET_IN: ReadonlySet<string> = new Set(["refused", "unanswered"]);
const HAND_OVER_REASON_CHARACTERS = 300;
const VAULT_ACTIONS: readonly ModelAction[] = ["sign_in", "ask_code"];
const OWN_ACCOUNT_ACTIONS: readonly ModelAction[] = ["sign_up", "mail_code", "mail_link"];
const TERMS_LIMIT = 5;
const BROWSER_ON_MAC_CHROME = "BROWSER_ON_MAC_CHROME";
const MAC_CHROME_ACTIONS = new Set([
  "open",
  "read",
  "click",
  "type",
  "fill",
  "press",
  "back",
  "screenshot",
  "status",
]);
const VAULT_FIELD_NAMES = ["username", "password", "code"] as const;
type VaultFieldName = (typeof VAULT_FIELD_NAMES)[number];
type FilledFieldName = VaultFieldName | SignUpPasswordField;
const REF = /^(?:f[1-9][0-9]{0,2})?e[1-9][0-9]{0,5}$/u;
const POP_UP_REF = /^d[1-3]$/u;
const HIDDEN_MARK = "[hidden]";
const DEFAULT_TOTP_PERIOD_SECONDS = 30;
const HOST_NAME = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/u;
const CLICK_NEEDS_APPROVAL = "BROWSER_CLICK_NEEDS_APPROVAL";
const OWNER_IN_CONTROL = "BROWSER_USER_IN_CONTROL";
const SIGNED_IN_SITE = "BROWSER_SIGNED_IN_SITE";
const SITE_NOT_ALLOWED = "BROWSER_SITE_NOT_ALLOWED";
const MAC_CHROME_GONE = "BROWSER_MAC_CHROME_GONE";
const ELEMENT_CHARACTERS = 200;
const LAST_PAGES_LIMIT = 64;
const DETAIL_CHARACTERS = 1_500;
const STEP_FAILURES = new Set(["BROWSER_ACTION_FAILED", "BROWSER_REF_UNKNOWN"]);
const FILE_ENVELOPE_BYTES = 4096;
const FILE_PATH_CHARACTERS = 1_024;
const BASE64_SHARE = 3 / 4;

const NEARBY_CHARACTERS = 600;
const BROWSER_INPUT_INVALID = "BROWSER_INPUT_INVALID";
export const BROWSER_PAYMENT_CHANGED = "BROWSER_PAYMENT_CHANGED";
const TERMS_URL_CHARACTERS = 2_048;
const TERMS_CHARACTERS = 400_000;
const PRESSING_ACTIONS: readonly ModelAction[] = ["click", "press", "type", "submit", "sign_up"];

interface LastPage {
  readonly page: { readonly url: string; readonly title: string };
  readonly text: string;
  readonly focused?: string;
}

function elementIn(text: string, ref: unknown): string | undefined {
  if (typeof ref !== "string" || !(REF.test(ref) || POP_UP_REF.test(ref))) return undefined;
  const found = text.indexOf(`[${ref} `);
  const end = found < 0 ? -1 : text.indexOf("]", found);
  if (end < 0) return undefined;
  return text.slice(found + ref.length + 2, Math.min(end, found + ELEMENT_CHARACTERS));
}

function labelOf(described: string): string {
  return /^[^"]*"(?:[^"\\]|\\.)*"/u.exec(described)?.[0] ?? described;
}

function refsIn(text: string, words: string): readonly string[] {
  return [...text.matchAll(/\[((?:f[1-9][0-9]*)?e[1-9][0-9]*) /gu)].flatMap(([, ref]) =>
    ref !== undefined && labelOf(elementIn(text, ref) ?? "") === words ? [ref] : [],
  );
}

function nearbyIn(text: string, ref: unknown): string | undefined {
  if (typeof ref !== "string") return undefined;
  const found = text.indexOf(`[${ref} `);
  if (found < 0) return undefined;
  const start = Math.max(0, found - NEARBY_CHARACTERS / 2);
  return text.slice(start, start + NEARBY_CHARACTERS);
}

function entriesOf(raw: unknown): readonly BrowserEntry[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const entries = raw as readonly Readonly<Record<string, unknown>>[];
  const valid = entries.every(
    (entry) =>
      entry !== null &&
      typeof entry === "object" &&
      Object.keys(entry).length === 2 &&
      typeof entry["ref"] === "string" &&
      REF.test(entry["ref"]) &&
      (typeof entry["text"] === "string" || typeof entry["checked"] === "boolean"),
  );
  const refs = new Set(entries.map((entry) => entry?.["ref"]));
  return valid && refs.size === entries.length ? (raw as readonly BrowserEntry[]) : undefined;
}

function orderOf(raw: unknown): PurchaseOrder | undefined {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const { number, total, cancel, ...rest } = raw as Record<string, unknown>;
  const said = (value: unknown): value is string =>
    typeof value === "string" && value.trim() !== "" && value.length <= ELEMENT_CHARACTERS;
  if (Object.keys(rest).length > 0 || !said(number) || !said(total)) return undefined;
  if (cancel !== undefined && !said(cancel)) return undefined;
  return moneyIn(total).length === 1
    ? {
        number: number.trim(),
        total: total.trim(),
        ...(cancel === undefined ? {} : { cancel: cancel.trim() }),
      }
    : undefined;
}

function browserStepOf(
  signedIn: boolean,
  args: RuntimeToolInvocation["arguments"],
  last: LastPage | undefined,
  element: string | undefined,
  upload: BrowserUpload | undefined,
): BrowserStep {
  const { entries, ...plainArguments } = args;
  const filled = entriesOf(entries);
  const text = last?.text ?? "";
  const nearby = nearbyIn(text, args["ref"] ?? filled?.[0]?.ref ?? last?.focused);
  return {
    signedIn,
    givesFile: upload !== undefined,
    parameters: {
      ...plainArguments,
      ...(filled
        ? {
            fields: filled.map(({ ref, ...put }) => ({
              field: elementIn(text, ref) ?? ref,
              ...put,
            })),
          }
        : {}),
      ...(nearby ? { nearby } : {}),
      ...(last ? { page: { url: last.page.url, title: last.page.title } } : {}),
      ...(element ? { element } : {}),
      ...(upload ? { upload: { name: upload.name, bytes: upload.bytes.byteLength } } : {}),
    },
  };
}

function outgoingOf(
  action: ModelAction,
  args: RuntimeToolInvocation["arguments"],
  sites: readonly string[],
): OutgoingContent | undefined {
  const url = args["url"];
  if (action === "open" && typeof url === "string")
    return { kind: "web_address", to: new URL(url).hostname, content: url };
  const written = writtenOf(action, args);
  const to = sites[0];
  return typeof written === "string" && written.trim().length > 0 && to !== undefined
    ? { kind: "typed_text", to, content: written }
    : undefined;
}

function writtenOf(action: ModelAction, args: RuntimeToolInvocation["arguments"]): unknown {
  if (action === "type") return args["text"];
  if (action === "press") return characterOf(args["key"]);
  if (action === "fill" || action === "submit" || action === "sign_up")
    return (entriesOf(args["entries"]) ?? []).flatMap(({ text }) => text ?? []).join("\n");
  return undefined;
}

function characterOf(key: unknown): string | undefined {
  if (typeof key !== "string") return undefined;
  const pressed = key.split("+").findLast((part) => part.length > 0) ?? key;
  return Array.from(pressed).length === 1 ? pressed : undefined;
}

export type BrowserLocale = "zh-CN" | "en" | "ja";

export interface BrowserComputerExecInput {
  readonly ownerId: string;
  readonly argv: readonly string[];
  readonly stdin?: Uint8Array;
  readonly allowedDomains: readonly string[];
  readonly deadlineAt: string;
  readonly maxOutputBytes: number;
  readonly computer: "browser";
  readonly signal?: AbortSignal;
}

export interface BrowserComputerExecResult {
  readonly exitCode: number;
  readonly stdout: Uint8Array;
  readonly stderr: Uint8Array;
  readonly truncated: boolean;
}

export interface BrowserComputer {
  exec(input: BrowserComputerExecInput): Promise<BrowserComputerExecResult>;
}

export interface BrowserStep {
  readonly signedIn: boolean;
  readonly givesFile: boolean;
  readonly parameters: Readonly<Record<string, unknown>>;
}

export interface BrowserToolHooks {
  readonly sendOut: (outgoing: OutgoingContent) => Promise<{ readonly approved: boolean }>;
  readonly refuseSecrets: (outgoing: OutgoingContent) => Promise<void>;
  readonly authorizeSites: (
    sites: readonly string[],
    display: () => Promise<ApprovalDisplayInput>,
    step: BrowserStep,
  ) => Promise<"card_wanted" | undefined>;
  readonly useSignIn: (
    signIn: BrowserSignIn,
    display: () => Promise<ApprovalDisplayInput>,
    parameters: Readonly<Record<string, unknown>>,
  ) => Promise<"declined" | undefined>;
  readonly standsOnMac: (site: string) => Promise<boolean>;
  readonly waitForMac: (
    site: string,
    display: () => Promise<ApprovalDisplayInput>,
  ) => Promise<void>;
  readonly approveCard: (
    site: string,
    signedIn: boolean,
    display: () => Promise<ApprovalDisplayInput>,
  ) => Promise<void>;
  readonly approvePayment: (
    purchase: ApprovalPurchase,
    step: string,
    display: () => Promise<ApprovalDisplayInput>,
  ) => Promise<void>;
  readonly settlePayment: (
    step: string,
    outcome: { readonly state: "not_done" | "unknown"; readonly errorCode: string },
  ) => Promise<void>;
  readonly confirmPayment: (
    pressed: Pick<PurchaseRecord, "runId" | "toolCallId" | "step">,
    outcome: { readonly state: "done" | "not_done"; readonly display: ApprovalDisplayInput },
  ) => Promise<void>;
  readonly leaveForOwner: (
    handOver: ApprovalHandOver,
    display: () => Promise<ApprovalDisplayInput>,
  ) => Promise<void>;
  readonly tellBeforeOwnerWait: () => void;
  readonly markExternalContent: () => Promise<void>;
  readonly markPlace: (place: ToolPlace) => Promise<void>;
  readonly saveDownload: (download: {
    readonly name: string;
    readonly bytes: Uint8Array;
  }) => Promise<string>;
  readonly readUpload: (file: string) => Promise<BrowserUpload>;
  readonly signal?: AbortSignal;
}

export interface BrowserToolResult {
  readonly value: unknown;
  readonly images?: readonly { readonly mimeType: string; readonly data: string }[];
  readonly displayImages?: readonly { readonly mimeType: string; readonly data: string }[];
}

export interface BrowserVault {
  readonly scope: VaultScope;
  readonly service: Pick<
    VaultService,
    | "newLoginId"
    | "requestNewLogin"
    | "requestRelease"
    | "recordFill"
    | "requestCode"
    | "listForModel"
  >;
}

export interface ProductionBrowserToolsOptions {
  readonly ownerId: string;
  readonly computer: BrowserComputer;
  readonly maxOutputBytes: number;
  readonly maxTextChars: number;
  readonly responseReserveMs: number;
  readonly stepImageQuality: number;
  readonly navigationTimeoutMs: number;
  readonly actionTimeoutMs: number;
  readonly settleMs: number;
  readonly slowAfterMs: number;
  readonly reopenAfterMs: number;
  readonly giveUpAfterMs: number;
  readonly maxDownloadBytes: number;
  readonly leftHandOvers: Pick<LeftHandOvers, "waiting" | "waitingForMac">;
  readonly publicKeepMs: number;
  readonly refusalKeepMs: number;
  readonly acceptsImages: (modelRef: string) => boolean | Promise<boolean>;
  readonly now: () => number;
  readonly readLocale?: () => Promise<BrowserLocale | null>;
  readonly timeZone: Pick<OwnerTimeZoneReader, "current">;
  readonly screen: Pick<OwnerScreenBook, "current">;
  readonly memory?: BrowserMemory;
  readonly vault?: BrowserVault;
  readonly ownMailbox?: () => BrowserOwnMailbox | undefined;
  readonly macChrome?: Pick<MacChromeBridge, "connected" | "exec" | "release">;
  readonly macWaits: Pick<MacChromeWaits, "again">;
  readonly onTrouble?: (trouble: BrowserTrouble) => void;
  readonly submissionCheck?: BrowserSubmissionCheck;
  readonly purchaseCheck?: BrowserPurchaseCheck;
  readonly purchases: PurchaseRecords;
  readonly replaceWaitingCard?: (replaced: ReplacedCard) => Promise<unknown>;
  readonly runFinished: (runId: string) => Promise<boolean>;
}

export class BrowserToolError extends Error {
  readonly code: ToolFailureCode;
  readonly note: string;
  readonly detail: string | undefined;
  constructor(code: ToolFailureCode, note: string, detail?: string, state?: ProgramState) {
    super(code);
    this.code = code;
    this.detail = detail;
    const facts = [
      ...(detail ? [detail.slice(0, DETAIL_CHARACTERS)] : []),
      ...(state ? [`browser: ${JSON.stringify(stateForModel(state))}`] : []),
    ];
    this.note = facts.length > 0 ? `${note}（${facts.join("；")}）` : note;
  }
}

const askAgain = () =>
  new BrowserToolError("VAULT_ASK_AGAIN", TOOL_RESULT_BROWSER_VAULT_ASK_AGAIN.text);

const invalid = (detail: string) =>
  new BrowserToolError(BROWSER_INPUT_INVALID, TOOL_RESULT_BROWSER_UNAVAILABLE.text, detail);

const QUOTED_WORDS = Object.freeze({
  type: "object",
  properties: { what: { type: "string" }, quote: { type: "string" } },
  required: ["what", "quote"],
  additionalProperties: false,
});

export function browserToolDescriptors(): readonly RuntimeToolDescriptor[] {
  return [
    {
      name: "browser",
      showsWebPages: true,
      capabilityRef: BROWSER_CAPABILITY_REF,
      description: TOOL_BROWSER.text,
      parameters: {
        type: "object",
        properties: {
          action: {
            type: "string",
            enum: [...MODEL_ACTIONS],
            description: TOOL_BROWSER_ACTION.text,
          },
          url: { type: "string", description: TOOL_BROWSER_URL.text },
          where: { type: "string", enum: [ON_MAC], description: TOOL_BROWSER_WHERE.text },
          because: {
            type: "string",
            enum: [...MAC_CHROME_BECAUSE],
            description: TOOL_BROWSER_BECAUSE.text,
          },
          account: {
            type: "string",
            enum: [OWN_ACCOUNT],
            description: TOOL_BROWSER_ACCOUNT.text,
          },
          ref: { type: "string", description: TOOL_BROWSER_REF.text },
          text: { type: "string", description: TOOL_BROWSER_TEXT.text },
          submit: { type: "boolean", description: TOOL_BROWSER_SUBMIT.text },
          entries: {
            type: "array",
            items: {
              type: "object",
              properties: {
                ref: { type: "string" },
                text: { type: "string" },
                checked: { type: "boolean" },
              },
              required: ["ref"],
              additionalProperties: false,
            },
            description: TOOL_BROWSER_ENTRIES.text,
          },
          card: {
            type: "object",
            properties: {
              title: { type: "string" },
              rows: {
                type: "array",
                items: {
                  type: "object",
                  properties: { label: { type: "string" }, value: { type: "string" } },
                  required: ["label", "value"],
                  additionalProperties: false,
                },
              },
              shares: { type: "array", items: { type: "string" } },
              also: { type: "array", items: { type: "string" } },
              replaces: { type: "boolean" },
            },
            required: ["title", "rows", "shares", "also"],
            additionalProperties: false,
            description: TOOL_BROWSER_CARD.text,
          },
          purchase: {
            type: "object",
            properties: {
              shop: { type: "string" },
              items: { type: "array", items: QUOTED_WORDS },
              total: { type: "string" },
              paidWith: QUOTED_WORDS,
              shipping: QUOTED_WORDS,
              arrives: QUOTED_WORDS,
              returns: QUOTED_WORDS,
            },
            required: ["shop", "items", "total", "paidWith"],
            additionalProperties: false,
            description: TOOL_BROWSER_PURCHASE.text,
          },
          terms: { type: "string", description: TOOL_BROWSER_TERMS.text },
          order: {
            type: "object",
            properties: {
              number: { type: "string" },
              total: { type: "string" },
              cancel: { type: "string" },
            },
            required: ["number", "total"],
            additionalProperties: false,
            description: TOOL_BROWSER_ORDER.text,
          },
          key: { type: "string", description: TOOL_BROWSER_KEY.text },
          show: { type: "boolean", description: TOOL_BROWSER_SHOW.text },
          send: { type: "boolean", description: TOOL_BROWSER_SEND.text },
          offset: { type: "integer", minimum: 0, description: TOOL_BROWSER_OFFSET.text },
          file: { type: "string", description: TOOL_BROWSER_FILE.text },
          item: { type: "string", description: TOOL_BROWSER_ITEM.text },
          fields: {
            type: "object",
            properties: {
              username: { type: "string" },
              username_again: { type: "string" },
              password: { type: "string" },
              password_again: { type: "string" },
              code: { type: "string" },
            },
            additionalProperties: false,
            description: TOOL_BROWSER_FIELDS.text,
          },
          purpose: { type: "string", description: TOOL_BROWSER_PURPOSE.text },
          reason: { type: "string", description: TOOL_BROWSER_REASON.text },
          mail: { type: "string", description: TOOL_BROWSER_MAIL.text },
          number: { type: "integer", minimum: 1, description: TOOL_BROWSER_NUMBER.text },
          accepts: {
            type: "array",
            items: { type: "string" },
            description: TOOL_BROWSER_ACCEPTS.text,
          },
        },
        required: ["action"],
        additionalProperties: false,
      },
    },
  ];
}

function siteOf(raw: unknown): { readonly host: string } | null {
  if (typeof raw !== "string") return null;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  if (url.username || url.password) return null;
  const host = url.hostname.toLowerCase();
  if (!HOST_NAME.test(host)) return null;
  return { host };
}

const TITLES: Readonly<Record<BrowserLocale, (sites: string) => string>> = Object.freeze({
  "zh-CN": (sites: string) => `用浏览器访问 ${sites}`,
  en: (sites: string) => `Use the browser on ${sites}`,
  ja: (sites: string) => `ブラウザで ${sites} を使う`,
});

const SIGNED_IN_TITLES: Readonly<Record<BrowserLocale, (site: string) => string>> = Object.freeze({
  "zh-CN": (site: string) => `用你登录着的 ${site}`,
  en: (site: string) => `Use ${site}, where you are signed in`,
  ja: (site: string) => `ログイン中の ${site} を使う`,
});

const SIGNED_IN_BODIES: Readonly<Record<BrowserLocale, string>> = Object.freeze({
  "zh-CN": "Himawari 会看到你账号里的内容。花钱、提交、发给别人之前还会再问你。",
  en: "Himawari will see what is in your account. It still asks before paying, submitting or sending.",
  ja: "アカウントの内容が Himawari に見えます。支払い・送信・提出の前には改めて確認します。",
});

const BODIES: Readonly<Record<ModelAction, Readonly<Record<BrowserLocale, string>>>> =
  Object.freeze({
    open: { "zh-CN": "打开", en: "Open", ja: "開く" },
    read: { "zh-CN": "读页面", en: "Read the page", ja: "ページを読む" },
    click: { "zh-CN": "点击", en: "Click", ja: "クリック" },
    type: { "zh-CN": "输入", en: "Type", ja: "入力" },
    fill: { "zh-CN": "填写", en: "Fill in", ja: "まとめて入力" },
    submit: { "zh-CN": "填写并提交", en: "Fill in and submit", ja: "入力して送信" },
    pay: { "zh-CN": "付款", en: "Pay", ja: "支払う" },
    check_payment: { "zh-CN": "核对付款", en: "Check a payment", ja: "支払いを確認" },
    press: { "zh-CN": "按键", en: "Press a key", ja: "キーを押す" },
    back: { "zh-CN": "后退", en: "Go back", ja: "戻る" },
    screenshot: { "zh-CN": "截图", en: "Screenshot", ja: "スクリーンショット" },
    close: { "zh-CN": "关掉网页", en: "Close the page", ja: "ページを閉じる" },
    sign_in: { "zh-CN": "用保险箱登录", en: "Sign in from the vault", ja: "金庫でログイン" },
    ask_code: { "zh-CN": "填验证码", en: "Enter a code", ja: "コードを入力" },
    sign_up: { "zh-CN": "注册账号", en: "Sign up", ja: "アカウント登録" },
    mail_code: {
      "zh-CN": "填邮件里的验证码",
      en: "Enter the mailed code",
      ja: "メールのコードを入力",
    },
    mail_link: {
      "zh-CN": "打开邮件里的链接",
      en: "Open the mailed link",
      ja: "メールのリンクを開く",
    },
    hand_over: { "zh-CN": "请你接手", en: "Take over", ja: "代わって操作" },
  });

const UPLOAD_BODY: Readonly<Record<BrowserLocale, string>> = Object.freeze({
  "zh-CN": "把文件交给网页",
  en: "Give the page a file",
  ja: "ファイルをページに渡す",
});

interface ProgramDownload {
  readonly id?: string;
  readonly name: string;
  readonly bytes?: number;
  readonly problem?: string;
}

interface ProgramState extends BrowserSightReport {
  readonly site?: string;
  readonly status?: number;
  readonly onPhone?: boolean;
}

function stateForModel({ phase, site, status, why, attempt, ms, onPhone }: ProgramState) {
  const waited = ms !== undefined && phase !== "opening";
  return {
    phase,
    ...(site ? { site } : {}),
    ...(status === undefined ? {} : { status }),
    ...(why ? { why } : {}),
    ...(attempt === undefined ? {} : { tries: attempt }),
    ...(waited ? { waitedSeconds: Math.round(ms / 1000) } : {}),
    ownerSees: (onPhone ? TOOL_RESULT_BROWSER_ON_PHONE : TOOL_RESULT_BROWSER_NOT_ON_PHONE).text,
  };
}

interface ProgramResponse extends PaymentResponse {
  readonly state?: ProgramState;
  readonly ok: boolean;
  readonly tabs?: readonly BrowserTabRecord[];
  readonly page?: { readonly url: string; readonly title: string };
  readonly text?: string;
  readonly truncated?: boolean;
  readonly nextOffset?: number;
  readonly popUp?: boolean;
  readonly downloads?: readonly ProgramDownload[];
  readonly data?: string;
  readonly unfinished?: string;
  readonly blockedHosts?: readonly string[];
  readonly screenshot?: { readonly mimeType: string; readonly data: string };
  readonly stepImage?: { readonly mimeType: string; readonly data: string };
  readonly secretOnPage?: boolean;
  readonly origin?: string;
  readonly pageVersion?: string;
  readonly maximumLength?: number | null;
  readonly hrefs?: Readonly<Record<string, string | null>>;
  readonly filled?: readonly string[];
  readonly unfilled?: readonly { readonly ref: string; readonly problem: string }[];
  readonly focused?: string;
  readonly described?: Readonly<Record<string, string | null>>;
  readonly inControl?: boolean;
  readonly operatedSeconds?: number;
  readonly sites?: unknown;
  readonly signedIn?: unknown;
  readonly kept?: unknown;
  readonly signedInSite?: string;
  readonly withheld?: boolean;
  readonly error?: { readonly code: string; readonly detail?: string };
}

interface ReportedStep {
  readonly invocation: RuntimeToolInvocation;
  readonly action: ModelAction;
  readonly session: string;
  readonly turn: BrowserTabTurn;
  readonly onMac: boolean;
  readonly deadline: string;
  readonly hooks: BrowserToolHooks;
}

interface CardStep extends ReportedStep {
  readonly sites: readonly string[];
}

const PAYMENT_REFUSALS: Readonly<
  Record<PaymentRefusal, readonly [code: ToolFailureCode, note: string]>
> = Object.freeze({
  numbers: ["BROWSER_PURCHASE_NUMBERS", TOOL_RESULT_BROWSER_PURCHASE_NOT_READY.text],
  not_on_page: ["BROWSER_PURCHASE_NOT_ON_PAGE", TOOL_RESULT_BROWSER_PURCHASE_NOT_READY.text],
  differs: ["BROWSER_PURCHASE_DIFFERS", TOOL_RESULT_BROWSER_PURCHASE_NOT_READY.text],
  closed: ["BROWSER_PURCHASE_CLOSED", TOOL_RESULT_BROWSER_PURCHASE_NOT_READY.text],
  not_paying: ["BROWSER_PURCHASE_NOT_PAYING", TOOL_RESULT_BROWSER_PURCHASE_NOT_READY.text],
  not_a_purchase: ["BROWSER_PAYMENT_NOT_A_PURCHASE", TOOL_RESULT_BROWSER_PAYMENT_OWNERS_STEP.text],
  charges_again: ["BROWSER_PAYMENT_CHARGES_AGAIN", TOOL_RESULT_BROWSER_PAYMENT_OWNERS_STEP.text],
  not_stored: ["BROWSER_PAYMENT_NOT_STORED", TOOL_RESULT_BROWSER_PAYMENT_OWNERS_STEP.text],
  shop_terms: ["BROWSER_PAYMENT_SHOP_TERMS", TOOL_RESULT_BROWSER_PAYMENT_OWNERS_STEP.text],
  page_instructs: ["BROWSER_CARD_PAGE_INSTRUCTS", TOOL_RESULT_BROWSER_CARD_PAGE_INSTRUCTS.text],
  not_checked: ["BROWSER_CARD_NOT_CHECKED", TOOL_RESULT_BROWSER_CARD_NOT_CHECKED.text],
  changed: [BROWSER_PAYMENT_CHANGED, TOOL_RESULT_BROWSER_PAYMENT_CHANGED.text],
  unconfirmed: ["BROWSER_PAYMENT_UNCONFIRMED", TOOL_RESULT_BROWSER_PAYMENT_UNCONFIRMED.text],
});

function paymentError(error: unknown): unknown {
  if (!(error instanceof PaymentRefused)) return error;
  const [code, note] = PAYMENT_REFUSALS[error.refusal];
  return new BrowserToolError(code, note, error.detail);
}

const CARD_KEEPING_ACTIONS: readonly ModelAction[] = [
  "read",
  "screenshot",
  "submit",
  ...OWN_ACCOUNT_ACTIONS,
];
const SIGN_UP_REFUSED = [
  "BROWSER_SIGN_UP_REFUSED",
  TOOL_RESULT_BROWSER_SIGN_UP_REFUSED.text,
] as const;
const CARD_REFUSALS = Object.freeze({
  differs: ["BROWSER_CARD_DIFFERS", TOOL_RESULT_BROWSER_CARD_DIFFERS.text],
  owners_step: ["BROWSER_CARD_OWNERS_STEP", TOOL_RESULT_BROWSER_CARD_OWNERS_STEP.text],
  page_instructs: ["BROWSER_CARD_PAGE_INSTRUCTS", TOOL_RESULT_BROWSER_CARD_PAGE_INSTRUCTS.text],
  not_checked: ["BROWSER_CARD_NOT_CHECKED", TOOL_RESULT_BROWSER_CARD_NOT_CHECKED.text],
} as const);

export interface BrowserSignedInSite {
  readonly host: string;
  readonly signedInAt: string;
}

interface SiteAt {
  readonly host: string;
  readonly at: string;
}

export interface BrowserKeptSite {
  readonly host: string;
  readonly usedAt: string;
}

export interface BrowserAppSignInResult {
  readonly page: { readonly url: string; readonly title: string } | null;
  readonly filled: readonly string[];
}

interface HeldCodes {
  readonly codes: readonly VaultTotpCode[];
  readonly period: number;
}

interface SignUp {
  readonly mailbox: BrowserOwnMailbox;
  readonly fields: SignUpFields;
  readonly site: string;
  readonly address: string;
  readonly terms: readonly string[];
}

const NO_SIGN_UP_FIELDS: SignUpFields = Object.freeze({ addresses: [], passwords: {} });
const SIGN_UP_SHARES_ADDRESS = "Himawari 自己的邮箱地址";

const mailRefused = (why: string) =>
  new BrowserToolError("BROWSER_MAIL_REFUSED", TOOL_RESULT_BROWSER_MAIL_REFUSED.text, why);

const vaultRefused = (code: ToolFailureCode, detail?: string) =>
  new BrowserToolError(code, TOOL_RESULT_BROWSER_VAULT_REFUSED.text, detail);

export function currentTotp(held: HeldCodes, nowSeconds: number): string | null {
  const live = held.codes.filter(({ at }) => at <= nowSeconds && nowSeconds < at + held.period);
  return live.at(-1)?.code ?? null;
}

function totpPeriod(codes: readonly VaultTotpCode[]): number {
  const sorted = [...codes].sort((left, right) => left.at - right.at);
  const gaps = sorted.slice(1).map((code, index) => code.at - (sorted[index] as VaultTotpCode).at);
  const gap = gaps.find((value) => value > 0);
  return gap ?? DEFAULT_TOTP_PERIOD_SECONDS;
}

function namedRefs(
  fields: Readonly<Partial<Record<FilledFieldName, string>>>,
): readonly { readonly name: string; readonly ref: string }[] {
  return Object.entries(fields).map(([name, ref]) => ({ name, ref }));
}

function maskValues(value: string, secrets: readonly string[]): string {
  let masked = value;
  for (const secret of secrets) {
    const variants = new Set([
      secret,
      encodeURIComponent(secret),
      Buffer.from(secret, "utf8").toString("base64"),
      Buffer.from(secret, "utf8").toString("base64url"),
      Buffer.from(secret, "utf8").toString("hex"),
      JSON.stringify(secret).slice(1, -1),
    ]);
    for (const variant of [...variants].sort((left, right) => right.length - left.length))
      if (variant.length > 0) masked = masked.split(variant).join(HIDDEN_MARK);
  }
  return masked;
}

function taskOf({ context, runId }: RuntimeToolInvocation): string {
  return context?.threadId ?? `run:${runId}`;
}

function ownTabFor(
  action: ModelAction,
  args: RuntimeToolInvocation["arguments"],
): boolean | undefined {
  const { account } = args;
  if (account !== undefined && (account !== OWN_ACCOUNT || args["where"] !== undefined))
    throw invalid("account");
  if (action === "mail_link") return true;
  return action === "open" ? account === OWN_ACCOUNT : undefined;
}

function pageTaken(): BrowserToolError {
  return new BrowserToolError("BROWSER_PAGE_TAKEN", TOOL_RESULT_BROWSER_PAGE_TAKEN.text);
}

export function deviceBrowserLive(input: {
  readonly ownerId: string;
  readonly agentId: string;
  readonly threads: {
    threadVisible(input: { ownerId: string; agentId: string; threadId: string }): Promise<boolean>;
  };
  readonly computers: Pick<UserComputerClient, "live">;
  readonly leftHandOvers: Pick<LeftHandOvers, "read">;
  readonly control: { readonly limitMs: number; readonly warnMs: number };
  readonly openingAgain: ProductionBrowserTools["openingAgain"];
  readonly onMac?: (session: string) => boolean;
  readonly noticeTrouble?: (state: BrowserSightReport) => void;
  readonly shownSession?: (threadId: string) => Promise<string>;
}) {
  const shownSession =
    input.shownSession ?? ((threadId: string) => Promise.resolve(browserSession(threadId)));
  return async (request: {
    readonly authentication: { readonly ownerId: string };
    readonly threadId: string;
    readonly card?: string;
    readonly maxWidth: number;
    readonly maxHeight: number;
    readonly quality: number;
  }): Promise<UserComputerLiveChannel> => {
    if (request.authentication.ownerId !== input.ownerId)
      throw new ApplicationPortError(
        PORT_ERROR_CODES.NOT_AUTHORITATIVE,
        "BROWSER_LIVE_SCOPE_MISMATCH",
      );
    const { ownerId, agentId } = input;
    if (!(await input.threads.threadVisible({ ownerId, agentId, threadId: request.threadId })))
      throw new ApplicationPortError(PORT_ERROR_CODES.NOT_FOUND, "BROWSER_LIVE_NOT_FOUND");
    const left =
      request.card === undefined ? undefined : await input.leftHandOvers.read(request.card);
    if (request.card !== undefined && left?.threadId !== request.threadId)
      throw new ApplicationPortError(PORT_ERROR_CODES.NOT_FOUND, "BROWSER_LIVE_CARD_NOT_FOUND");
    const again = left ? await input.openingAgain(left) : undefined;
    const session = again?.session ?? (await shownSession(request.threadId));
    if (input.onMac?.(session)) return endedLive(BROWSER_ON_MAC_CHROME);
    const channel = input.computers.live({
      ownerId,
      ...(again ? { open: again.open } : {}),
      session,
      maxWidth: request.maxWidth,
      maxHeight: request.maxHeight,
      quality: request.quality,
      controlLimitMs: input.control.limitMs,
      controlWarnMs: input.control.warnMs,
      maxFileBytes: THREAD_ARTIFACT_COPY_LIMIT_BYTES,
    });
    channel.onMessage(({ type, state }) => {
      if (type === "state") input.noticeTrouble?.(state as BrowserSightReport);
    });
    return channel;
  };
}

function endedLive(reason: string): UserComputerLiveChannel {
  let closed = false;
  return {
    send: () => undefined,
    onMessage: (listener) => {
      queueMicrotask(() => {
        if (!closed) listener({ type: "end", reason });
      });
    },
    onClose: (listener) => {
      queueMicrotask(listener);
    },
    close: () => {
      closed = true;
    },
  };
}

export function deviceBrowser(input: {
  readonly ownerId: string;
  readonly agentId: string;
  readonly threads: {
    threadVisible(input: { ownerId: string; agentId: string; threadId: string }): Promise<boolean>;
  };
  readonly tools: Pick<
    ProductionBrowserTools,
    | "signedInSites"
    | "signOutSite"
    | "keptSites"
    | "clearKeptSite"
    | "clearAllKeptSites"
    | "signInFromApp"
  >;
  readonly chrome?: () => MacChromeStatus;
}) {
  const refused = (error: unknown) => {
    if (error instanceof BrowserToolError) return { kind: "refused" as const, code: error.code };
    throw error;
  };
  return {
    chrome: () =>
      input.chrome?.() ?? { connected: false, extension: null, chrome: null, connectedAt: null },
    sites: () => input.tools.signedInSites(),
    signOut: (host: string) => input.tools.signOutSite(host),
    keptSites: () => input.tools.keptSites(),
    clearKeptSite: (host: string) => input.tools.clearKeptSite(host),
    clearAllKeptSites: () => input.tools.clearAllKeptSites(),
    signIn: async (request: {
      readonly threadId: string;
      readonly values: Readonly<Record<string, string>>;
    }) => {
      const { ownerId, agentId } = input;
      if (!(await input.threads.threadVisible({ ownerId, agentId, threadId: request.threadId })))
        return { kind: "refused" as const, code: "BROWSER_SIGN_IN_NOT_PENDING" };
      try {
        const result = await input.tools.signInFromApp(request.threadId, request.values);
        return { kind: "filled" as const, ...result };
      } catch (error) {
        return refused(error);
      }
    },
  };
}

const SCREENSHOT_TITLE_CHARACTERS = 40;

function screenshotName(title: string, mimeType: string): string {
  const page = [...title.trim()].slice(0, SCREENSHOT_TITLE_CHARACTERS).join("").trim();
  return `${page || "screenshot"}.${mimeType === "image/jpeg" ? "jpg" : "png"}`;
}

function noteOf(response: ProgramResponse, more: readonly string[] = []): Record<string, unknown> {
  const notes = [
    ...(response.popUp ? [TOOL_RESULT_BROWSER_POP_UP.text] : []),
    ...(response.unfinished ? [TOOL_RESULT_BROWSER_UNFINISHED.text] : []),
    ...(response.state?.phase === "refused"
      ? [TOOL_RESULT_BROWSER_REFUSED.text, TOOL_RESULT_BROWSER_OWN_NETWORK.text]
      : []),
    ...(response.downloads?.length ? [TOOL_RESULT_BROWSER_FILES.text] : []),
    ...(response.unfilled?.length ? [TOOL_RESULT_BROWSER_UNFILLED.text] : []),
    ...(response.secretOnPage ? [TOOL_RESULT_BROWSER_SECRET_ON_PAGE.text] : []),
    ...more,
  ];
  return {
    ...(response.unfilled ? { unfilled: response.unfilled } : {}),
    ...(response.state ? { browser: stateForModel(response.state) } : {}),
    ...(response.unfinished ? { unfinished: response.unfinished } : {}),
    ...(notes.length > 0 ? { note: notes.join("\n") } : {}),
  };
}

function textOf(response: ProgramResponse): Record<string, unknown> {
  if (response.text === undefined) return {};
  return {
    text: response.text,
    truncated: response.truncated,
    ...(response.nextOffset === undefined ? {} : { nextOffset: response.nextOffset }),
  };
}

function sitesIn(sites: unknown, when: "signedInAt" | "usedAt"): readonly SiteAt[] {
  if (!Array.isArray(sites))
    throw new BrowserToolError("BROWSER_FAILED", TOOL_RESULT_BROWSER_UNAVAILABLE.text, "sites");
  return sites.flatMap((site: unknown) => {
    if (typeof site !== "object" || site === null) return [];
    const { host, [when]: at } = site as Record<string, unknown>;
    if (typeof host !== "string" || !HOST_NAME.test(host)) return [];
    if (typeof at !== "string" || Number.isNaN(Date.parse(at))) return [];
    return [{ host, at }];
  });
}

const MAC_TABS_MEMORY = "mac-tabs";

interface MacTab {
  readonly session: string;
  readonly task: string;
  readonly run: string;
  readonly usedAt: number;
  readonly ask: MacChromeAsk;
}

function isMacTab(stored: unknown): stored is MacTab {
  if (typeof stored !== "object" || stored === null) return false;
  const { session, task, run, usedAt, ask } = stored as Partial<Record<keyof MacTab, unknown>>;
  return (
    [session, task, run].every((id) => typeof id === "string") &&
    typeof usedAt === "number" &&
    isMacChromeAsk(ask)
  );
}

export class ProductionBrowserTools {
  readonly #options: ProductionBrowserToolsOptions;
  readonly #sites = new Map<string, string | null>();
  readonly #lastPages = new Map<string, LastPage>();
  readonly #heldCodes = new Map<string, HeldCodes>();
  readonly #signingIn = new Set<string>();
  readonly #macRuns = new Set<string>();
  readonly #onMac = new Map<string, MacTab>();
  readonly #mayUse = new Map<string, Set<string>>();
  readonly #mayUseOnMac = new Map<string, Set<string>>();
  readonly #handedBack = new Map<string, string>();
  readonly #awaiting = new Map<string, readonly Pick<BrowserTabTurn, "session" | "own">[]>();
  readonly #macBack = new Map<string, { readonly approvalId: string; readonly site: string }>();
  readonly #movedToMac = new Map<string, Set<string>>();
  readonly #macDeclined = new Map<string, Set<string>>();
  readonly #landed = new Set<string>();
  readonly #signedInAt = new Map<string, string>();
  readonly #memory: BrowserMemory;
  #restored: Promise<void> | undefined;
  readonly #cards = new SubmissionCards();
  readonly #tabs: BrowserTabs;
  readonly #payments: BrowserPayments;
  readonly #stopping = new AsyncLocalStorage<AbortSignal | undefined>();
  readonly noticeTrouble: (state: BrowserSightReport) => void;

  constructor(options: ProductionBrowserToolsOptions) {
    this.#memory = options.memory ?? new ProcessBrowserMemory();
    if (
      !Number.isSafeInteger(options.maxOutputBytes) ||
      options.maxOutputBytes < 1 ||
      !Number.isSafeInteger(options.maxTextChars) ||
      options.maxTextChars < 1 ||
      !Number.isSafeInteger(options.responseReserveMs) ||
      options.responseReserveMs < 0 ||
      !Number.isSafeInteger(options.stepImageQuality) ||
      options.stepImageQuality < 1 ||
      options.stepImageQuality > 100 ||
      !Number.isSafeInteger(options.navigationTimeoutMs) ||
      options.navigationTimeoutMs < 1 ||
      !Number.isSafeInteger(options.actionTimeoutMs) ||
      options.actionTimeoutMs < 1 ||
      !Number.isSafeInteger(options.settleMs) ||
      options.settleMs < 1 ||
      !Number.isSafeInteger(options.slowAfterMs) ||
      options.slowAfterMs < 1 ||
      !Number.isSafeInteger(options.reopenAfterMs) ||
      options.reopenAfterMs < 1 ||
      !Number.isSafeInteger(options.giveUpAfterMs) ||
      options.giveUpAfterMs <= options.reopenAfterMs ||
      !Number.isSafeInteger(options.maxDownloadBytes) ||
      options.maxDownloadBytes < 1 ||
      !Number.isSafeInteger(options.publicKeepMs) ||
      options.publicKeepMs < 1 ||
      !Number.isSafeInteger(options.refusalKeepMs) ||
      options.refusalKeepMs < 1
    )
      throw new Error("BROWSER_TOOL_LIMITS_INVALID");
    this.#options = options;
    this.#payments = new BrowserPayments({
      check: options.purchaseCheck,
      records: options.purchases,
      now: options.now,
    });
    this.noticeTrouble = onceEach(options.slowAfterMs, (trouble) => options.onTrouble?.(trouble));
    this.#tabs = new BrowserTabs({
      finished: options.runFinished,
      open: (task, deadline) => this.#openTabs(task, deadline),
      now: options.now,
    });
  }

  async shownSession(threadId: string): Promise<string> {
    await this.restore();
    return this.#tabs.shown(threadId, this.#deviceDeadline());
  }

  async turnOf(
    invocation: RuntimeToolInvocation,
    opening: boolean,
    own?: boolean,
  ): Promise<BrowserTabTurn> {
    const turn = await this.#tabs.take({
      task: taskOf(invocation),
      run: invocation.runId,
      opening,
      ...(own === undefined ? {} : { own }),
      deadline: invocation.executionDeadlineAt as string,
    });
    if (!turn) throw new BrowserToolError("BROWSER_NO_PAGE", TOOL_RESULT_BROWSER_NO_PAGE.text);
    return turn;
  }

  async #openTabs(task: string, deadline: string): Promise<readonly BrowserTabRecord[]> {
    const answer: Pick<ProgramResponse, "tabs"> = await this.#exec(
      { action: "tabs", task, ...this.#limits(deadline) },
      deadline,
    ).catch((error: unknown) => {
      if (error instanceof BrowserToolError && error.code === BROWSER_INPUT_INVALID) return {};
      throw error;
    });
    const macTabs: readonly BrowserTabRecord[] = [...this.#onMac.values()].filter(
      (tab) => tab.task === task,
    );
    const cloudTabs = (answer.tabs ?? []).filter(({ session }) => !this.#onMac.has(session));
    return [...macTabs, ...cloudTabs].map(({ session, run, usedAt, own = false }) => ({
      session,
      run,
      usedAt,
      own,
    }));
  }

  restore(): Promise<void> {
    this.#restored ??= this.#memory.read(MAC_TABS_MEMORY).then(
      (stored) => {
        const tabs = stored?.["tabs"];
        if (!Array.isArray(tabs)) return;
        for (const tab of tabs) if (isMacTab(tab)) this.#onMac.set(tab.session, tab);
      },
      (error: unknown) => {
        this.#restored = undefined;
        throw error;
      },
    );
    return this.#restored;
  }

  run(invocation: RuntimeToolInvocation, hooks: BrowserToolHooks): Promise<BrowserToolResult> {
    return this.#stopping.run(hooks.signal, () =>
      this.#run(invocation, hooks).catch(async (error: unknown) => {
        if (error instanceof BrowserToolError && error.code === MAC_CHROME_GONE)
          throw await this.#macGone(invocation.runId, error);
        if (
          !(error instanceof BrowserToolError) ||
          error.code !== OWNER_IN_CONTROL ||
          invocation.arguments["action"] === "hand_over"
        )
          throw error;
        return this.#afterOwner(invocation, error);
      }),
    );
  }

  async #afterOwner(
    invocation: RuntimeToolInvocation,
    refused: BrowserToolError,
  ): Promise<BrowserToolResult> {
    const { action } = invocation.arguments;
    const own = ownTabFor(action as ModelAction, invocation.arguments);
    const turn = await this.turnOf(invocation, false, own).catch(() => {
      throw refused;
    });
    const { session } = turn;
    const deadline = invocation.executionDeadlineAt as string;
    const response = await this.#exec(
      {
        action: "hand_back",
        ...turn,
        mayUse: this.#allowed(invocation.runId),
        ...this.#limits(deadline),
      },
      deadline,
    );
    if (response.inControl || !response.page) throw refused;
    this.#arrive(session, response);
    this.#rememberPage(session, response.page, "");
    return {
      value: {
        outcome: "handed_back",
        operatedSeconds: response.operatedSeconds ?? 0,
        page: response.page,
        note: TOOL_RESULT_BROWSER_OWNER_CAME.text,
      },
    };
  }

  async #run(
    invocation: RuntimeToolInvocation,
    hooks: BrowserToolHooks,
  ): Promise<BrowserToolResult> {
    if (invocation.capabilityRef !== BROWSER_CAPABILITY_REF) throw invalid("capability");
    const args = invocation.arguments;
    const action = args["action"] as ModelAction;
    if (!(MODEL_ACTIONS as readonly unknown[]).includes(action)) throw invalid("action");
    if (
      Object.keys(args).some(
        (name) => !ARGUMENTS[action].includes(name) && !IGNORED_ARGUMENTS.includes(name),
      )
    )
      throw invalid("arguments");
    const deadline = invocation.executionDeadlineAt;
    if (!deadline || !Number.isFinite(Date.parse(deadline))) throw invalid("deadline");
    const request = this.#request(action, args);
    await this.restore();
    if (action === "close") return this.#closePage(invocation, deadline);
    const own = ownTabFor(action, args);
    const macAsk = action === "open" && !own ? await this.#macAskOf(invocation, hooks) : undefined;
    const turn = await this.turnOf(invocation, action === "open" || action === "mail_link", own);
    if (OWN_ACCOUNT_ACTIONS.includes(action) && !turn.own)
      throw new BrowserToolError(
        "BROWSER_OWN_ACCOUNT_WANTED",
        TOOL_RESULT_BROWSER_OWN_ACCOUNT_WANTED.text,
      );
    const { session } = turn;
    const onMac = action === "open" ? macAsk !== undefined : this.#onMac.has(session);
    await hooks.markPlace(onMac ? OWNER_MAC_PLACE : OWN_COMPUTER_PLACE);
    if (macAsk && this.#waitsForMac(invocation.runId))
      return this.#leaveForMac(invocation, session, macAsk, hooks);
    await this.#settleTab(turn, onMac, macAsk);
    if (onMac) this.#macRuns.add(invocation.runId);
    if (onMac && (action === "hand_over" || VAULT_ACTIONS.includes(action)))
      return {
        value: {
          outcome: "ask_owner",
          where: OWNER_MAC_PLACE,
          note: TOOL_RESULT_BROWSER_MAC_SIGN_IN.text,
        },
      };
    let sites: readonly string[] = [];
    for (const name of ["show", "send"])
      if (args[name] !== undefined && typeof args[name] !== "boolean") throw invalid(name);
    if (action === "open") {
      const target = siteOf(args["url"]);
      if (!target) throw invalid("url");
      sites = [target.host];
    } else if (action !== "mail_link" && !OFFLINE_ACTIONS.includes(action)) {
      const current = this.#sites.get(session) ?? (await this.#currentSite(turn, deadline));
      sites = current ? [current] : [];
    }
    if (!CARD_KEEPING_ACTIONS.includes(action))
      this.#cards.movedOn(session, action === "hand_over");
    if (action === "hand_over") return this.#handOver(invocation, turn, sites, hooks);
    const step: CardStep = { invocation, action, session, turn, onMac, deadline, hooks, sites };
    this.#refusePayButton(action, args, session);
    if (action === "pay" || action === "check_payment") {
      if (onMac)
        throw new BrowserToolError(
          "BROWSER_PAYMENT_ON_MAC",
          TOOL_RESULT_BROWSER_PAYMENT_OWNERS_STEP.text,
        );
      if (sites.length === 0)
        throw new BrowserToolError("BROWSER_NO_PAGE", TOOL_RESULT_BROWSER_NO_PAGE.text);
      try {
        return await (action === "pay" ? this.#pay(step) : this.#checkPayment(step));
      } catch (error) {
        throw paymentError(error);
      }
    }
    if (args["card"] !== undefined || action === "submit" || action === "sign_up")
      return this.#submit(step);
    if (action === "mail_code") return this.#fillMailCode(step);
    if (action === "mail_link") return this.#openMailLink(step);
    const file = args["file"] as string | undefined;
    if (file !== undefined && onMac)
      throw new BrowserToolError("BROWSER_FILE_ON_MAC", TOOL_RESULT_BROWSER_FILE_ON_MAC.text);
    const upload = file === undefined ? undefined : await this.#readUpload(file, hooks);
    if (VAULT_ACTIONS.includes(action)) {
      if (sites.length === 0)
        throw new BrowserToolError("BROWSER_NO_PAGE", TOOL_RESULT_BROWSER_NO_PAGE.text);
      return this.#vaultAction(step);
    }
    const linkOnly = !onMac && action === "click" && !upload;
    const last = this.#lastPages.get(session);
    const element = elementIn(last?.text ?? "", action === "press" ? last?.focused : args["ref"]);
    const judged = browserStepOf(this.#signedInAt.has(session), args, last, element, upload);
    const landed = this.#landed.has(this.#stepKey(invocation));
    const outgoing = landed ? undefined : outgoingOf(action, args, sites);
    const sentOut = outgoing ? await hooks.sendOut(outgoing) : undefined;
    const authorize = async () => {
      const display = this.#display(action, sites, onMac, element, upload);
      if ((await hooks.authorizeSites(sites, display, judged)) === "card_wanted")
        throw new BrowserToolError(
          "BROWSER_CARD_WANTED",
          turn.own
            ? TOOL_RESULT_BROWSER_OWN_ACCOUNT_STEP.text
            : TOOL_RESULT_BROWSER_CARD_WANTED.text,
        );
    };
    const onlyLooks = LOOKING_ACTIONS.includes(action);
    if (sites.length > 0 && !onlyLooks && !linkOnly && !landed && !sentOut?.approved)
      await authorize();
    const sent = upload && !landed ? await this.#sendFile(upload, turn, deadline) : undefined;
    const whole = { ...request, ...(sent ? { upload: sent } : {}) };
    let response: ProgramResponse;
    try {
      response = await this.#act(step, { ...whole, ...(linkOnly ? { linkOnly: true } : {}) });
    } catch (error) {
      if (!linkOnly || !(error instanceof BrowserToolError) || error.code !== CLICK_NEEDS_APPROVAL)
        throw error;
      await authorize();
      response = await this.#act(step, whole);
    }
    return this.#report(step, response);
  }

  #stepKey({ runId, toolCallId }: RuntimeToolInvocation): string {
    return `${runId}:${toolCallId}`;
  }

  #allowed(runId: string, onMac = false): readonly string[] {
    return [...((onMac ? this.#mayUseOnMac : this.#mayUse).get(runId) ?? [])];
  }

  #allow(runId: string, site: string, onMac = false): void {
    addTo(onMac ? this.#mayUseOnMac : this.#mayUse, runId, site);
  }

  #arrive(session: string, response: ProgramResponse): void {
    if (!response.page) return;
    this.#sites.set(session, siteOf(response.page.url)?.host ?? null);
    if (response.signedInSite) this.#signedInAt.set(session, response.signedInSite);
    else this.#signedInAt.delete(session);
  }

  #leftInFront({ invocation, session, onMac }: ReportedStep, { action }: Record<string, unknown>) {
    const left = this.#handedBack.get(invocation.runId);
    this.#handedBack.delete(invocation.runId);
    return !onMac && action !== "open" && left === session;
  }

  #waitsForMac(runId: string): boolean {
    return !this.#macBack.has(runId) && !this.#macConnected();
  }

  async #macAskOf(
    { runId, arguments: args }: RuntimeToolInvocation,
    hooks: BrowserToolHooks,
  ): Promise<MacChromeAsk | undefined> {
    const { url, where, because, purpose } = args;
    if (where !== undefined && where !== ON_MAC) throw invalid("where");
    const target = siteOf(url);
    if (!target) throw invalid("url");
    const site = macSiteOf(target.host);
    const among = (sites: Map<string, Set<string>>) =>
      [...(sites.get(runId) ?? [])].some((one) => withinSite(site, one));
    if (among(this.#macDeclined))
      throw new BrowserToolError("BROWSER_MAC_DECLINED", TOOL_RESULT_BROWSER_MAC_DECLINED.text);
    if (where === ON_MAC) {
      if (!(MAC_CHROME_BECAUSE as readonly unknown[]).includes(because)) throw invalid("because");
      if (
        typeof purpose !== "string" ||
        purpose.trim().length === 0 ||
        [...purpose].length > MAC_TASK_CHARACTERS
      )
        throw invalid("purpose");
      if (because === "refused") addTo(this.#movedToMac, runId, site);
      return {
        site,
        url: url as string,
        task: purpose.trim(),
        because: because as MacChromeBecause,
      };
    }
    if (among(this.#movedToMac))
      throw new BrowserToolError(
        "BROWSER_MAC_NO_WAY_BACK",
        TOOL_RESULT_BROWSER_MAC_NO_WAY_BACK.text,
      );
    if (!this.#macConnected() || !(await hooks.standsOnMac(site))) return undefined;
    return { site, url: url as string, task: url as string, because: "refused" };
  }

  async #leaveForMac(
    invocation: RuntimeToolInvocation,
    session: string,
    ask: MacChromeAsk,
    hooks: BrowserToolHooks,
  ): Promise<BrowserToolResult> {
    await this.#moveToCloud(session);
    const threadId = invocation.context?.threadId;
    const waiting = threadId ? await this.#options.leftHandOvers.waitingForMac(threadId) : [];
    if (!waiting.includes(ask.site))
      await hooks.waitForMac(ask.site, async () => macAwayDisplay(await this.#locale(), ask));
    return {
      value: { outcome: "left", site: ask.site, note: TOOL_RESULT_BROWSER_MAC_LEFT.text },
    };
  }

  async #macGone(runId: string, gone: BrowserToolError): Promise<BrowserToolError> {
    const back = this.#macBack.get(runId);
    if (!back) return gone;
    await this.#options.macWaits.again(back.approvalId);
    return new BrowserToolError(MAC_CHROME_GONE, TOOL_RESULT_BROWSER_MAC_STILL_WAITING.text);
  }

  async #useSignIn(step: ReportedStep, site: string): Promise<void> {
    const { invocation, onMac, hooks, session } = step;
    const { runId, arguments: args } = invocation;
    if (this.#mayEnter(runId, site, onMac)) return;
    const url = args["url"] ?? this.#lastPages.get(session)?.page.url;
    const ask = onMac ? this.#onMac.get(session)?.ask : undefined;
    const answer = await hooks.useSignIn(
      { site, onMac },
      async () => {
        const locale = await this.#locale();
        if (ask) return macChromeDisplay(locale, { ...ask, site });
        return {
          displayTitle: SIGNED_IN_TITLES[locale](site),
          bodyPreview: SIGNED_IN_BODIES[locale],
          origin: null,
        };
      },
      {
        site,
        ...(typeof url === "string" ? { page: url } : {}),
      },
    );
    if (answer === "declined") {
      addTo(this.#macDeclined, runId, site);
      await this.#moveToCloud(session);
      throw new BrowserToolError("BROWSER_MAC_DECLINED", TOOL_RESULT_BROWSER_MAC_DECLINED.text);
    }
    this.#allow(runId, site, onMac);
  }

  #send(
    { invocation, turn, onMac, deadline }: ReportedStep,
    asked: Record<string, unknown>,
  ): Promise<ProgramResponse> {
    const limits = this.#limits(deadline);
    const mayUse = this.#allowed(invocation.runId, onMac);
    return this.#exec(
      {
        ...asked,
        ...turn,
        mayUse,
        ...limits,
        ...(onMac
          ? { timeoutMs: limits.giveUpAfterMs, allowedHosts: this.#macHosts(invocation.runId) }
          : {
              keepMs: this.#options.publicKeepMs,
              refusalKeepMs: this.#options.refusalKeepMs,
            }),
        maxDownloadBytes: this.#options.maxDownloadBytes,
        stepImageQuality: this.#options.stepImageQuality,
      },
      deadline,
      onMac,
    );
  }

  async #landedOn(step: ReportedStep, response: ProgramResponse): Promise<ProgramResponse> {
    const key = this.#stepKey(step.invocation);
    if (!response.withheld || !response.signedInSite) {
      this.#landed.delete(key);
      return response;
    }
    this.#landed.add(key);
    this.#arrive(step.session, response);
    await this.#useSignIn(step, response.signedInSite);
    return this.#act(step, { action: "read" });
  }

  #mayEnter(runId: string, site: string, onMac: boolean): boolean {
    const allowed = this.#allowed(runId, onMac);
    return onMac ? allowed.some((one) => withinSite(site, one)) : allowed.includes(site);
  }

  #macHosts(runId: string): readonly string[] {
    return [...new Set(this.#allowed(runId, true).flatMap((site) => [site, `www.${site}`]))];
  }

  async #act(step: ReportedStep, request: Record<string, unknown>): Promise<ProgramResponse> {
    const { invocation, session, onMac } = step;
    const key = this.#stepKey(invocation);
    if (onMac) {
      const site = siteOf(request["url"])?.host ?? this.#sites.get(session);
      if (site) await this.#useSignIn(step, macSiteOf(site));
    }
    for (;;) {
      let response: ProgramResponse;
      try {
        response = await this.#send(step, this.#landed.has(key) ? { action: "read" } : request);
      } catch (error) {
        const refusedHost =
          onMac && error instanceof BrowserToolError && error.code === SITE_NOT_ALLOWED
            ? error.detail
            : undefined;
        if (
          refusedHost !== undefined &&
          !this.#macHosts(invocation.runId).includes(refusedHost) &&
          this.#mayEnter(invocation.runId, refusedHost, onMac)
        ) {
          this.#allow(invocation.runId, refusedHost, onMac);
          continue;
        }
        if (
          !(error instanceof BrowserToolError) ||
          error.code !== SIGNED_IN_SITE ||
          error.detail === undefined ||
          this.#allowed(invocation.runId, onMac).includes(error.detail)
        )
          throw error;
        if (!this.#leftInFront(step, request)) await this.#useSignIn(step, error.detail);
        else this.#allow(invocation.runId, error.detail);
        continue;
      }
      return this.#landedOn(step, response);
    }
  }

  async #submit(step: CardStep): Promise<BrowserToolResult> {
    const { invocation, action, session, turn, sites, hooks } = step;
    const { runId, toolCallId, arguments: args } = invocation;
    if (this.#landed.has(this.#stepKey(invocation)))
      return this.#report(
        step,
        await this.#act(step, { action: "read" }),
        action === "submit" ? [TOOL_RESULT_BROWSER_SUBMITTED.text] : [],
      );
    const card = submissionCardOf(args["card"]);
    if (!card) throw invalid("card");
    const written = entriesOf(args["entries"] ?? []);
    if (!written) throw invalid("entries");
    const signUp = action === "sign_up" ? await this.#signUpOf(args, written, sites) : undefined;
    const entries: readonly BrowserEntry[] = [
      ...written,
      ...(signUp?.fields.addresses.map((ref) => ({ ref, text: signUp.address })) ?? []),
    ];
    const press = action === "fill" ? null : (args["ref"] as string);
    const around = press ?? entries[0]?.ref;
    if (around === undefined) throw invalid("entries");
    const [site] = sites;
    if (site === undefined)
      throw new BrowserToolError("BROWSER_NO_PAGE", TOOL_RESULT_BROWSER_NO_PAGE.text);
    const words = entries.map(wordsOf);
    const describe = [...entries.map(({ ref }) => ref), ...(press === null ? [] : [press])];
    const locale = await this.#locale();
    let shownCard = card;
    const exec = (request: Record<string, unknown>) => this.#act(step, request);
    const fieldsOn = ({ described }: ProgramResponse): readonly BrowserField[] => {
      if (!described)
        throw new BrowserToolError(
          "BROWSER_MAC_CHROME_OUTDATED",
          TOOL_RESULT_BROWSER_MAC_CHROME_OUTDATED.text,
        );
      const missing = describe.find((ref) => typeof described[ref] !== "string");
      if (missing !== undefined)
        throw new BrowserToolError(
          "BROWSER_REF_UNKNOWN",
          TOOL_RESULT_BROWSER_STEP_FAILED.text,
          missing,
        );
      return entries.map((entry) => ({
        field: described[entry.ref] as string,
        words: wordsOf(entry),
        ...(entry.checked === undefined ? {} : { checked: entry.checked }),
      }));
    };
    const judge = async (response: ProgramResponse, filled: boolean) => {
      const fields = fieldsOn(response);
      const finding = await judgeSubmission(
        this.#options.submissionCheck,
        {
          card: signUp
            ? { ...shownCard, shares: [SIGN_UP_SHARES_ADDRESS, ...shownCard.shares] }
            : shownCard,
          fields,
          signsUp: signUp !== undefined,
          press: press === null ? null : (response.described?.[press] ?? null),
          filled,
          page: submissionPage(
            response.page ?? { url: "", title: "" },
            response.text ?? "",
            around,
          ),
        },
        this.#stopping.getStore(),
      );
      if (finding === "go" || finding === "owner_finishes")
        return { fields, ownerFinishes: finding === "owner_finishes" };
      if (finding === "owners_step" && signUp) throw new BrowserToolError(...SIGN_UP_REFUSED);
      if (finding === "owners_step" && turn.own)
        throw new BrowserToolError(
          "BROWSER_CARD_OWNERS_STEP",
          TOOL_RESULT_BROWSER_OWN_ACCOUNT_STEP.text,
        );
      const [code, note] = CARD_REFUSALS[finding];
      throw new BrowserToolError(code, note);
    };
    const approve = async (display: ApprovalDisplayInput) => {
      this.#cards.show(runId, toolCallId, display);
      await hooks.approveCard(site, this.#signedInAt.has(session), async () => display);
      this.#cards.agree(session, runId, site, card, words);
    };
    const shown = this.#cards.shown(runId, toolCallId);
    if (shown) await approve(shown);
    const outgoing = outgoingOf(action, args, sites);
    if (outgoing) await hooks.refuseSecrets(outgoing);
    const before = await exec({
      action: "read",
      describe,
      around,
      ...(signUp?.terms.length ? { hrefs: signUp.terms } : {}),
    });
    if (signUp)
      shownCard = signUpCard(locale, card, {
        address: signUp.address,
        makesPassword: signUp.fields.passwords.password !== undefined,
        terms: signUp.terms.map((ref) => {
          const url = before.hrefs?.[ref];
          if (typeof url !== "string") throw invalid("accepts");
          return url;
        }),
      });
    const { fields, ownerFinishes } = await judge(before, entries.length === 0);
    if (ownerFinishes && this.#cards.covers(session, runId, site, card, words))
      hooks.tellBeforeOwnerWait();
    if (!this.#cards.covers(session, runId, site, card, words)) {
      const threadId = invocation.context?.threadId;
      if (threadId && replacesWaitingCard(args["card"]))
        await this.#options.replaceWaitingCard?.({
          threadId,
          runId,
          capabilityRef: BROWSER_CAPABILITY_REF,
          target: { type: BROWSER_SITE_TARGET, ref: site },
        });
      const kind = signUp ? "signUp" : press === null ? "fill" : "submit";
      const newLogin =
        signUp?.fields.passwords.password === undefined
          ? undefined
          : { name: sites[0] as string, username: signUp.address };
      const agreed = ownerFinishes
        ? { ...shownCard, rows: [...shownCard.rows, signUpOwnerFinishesRow(locale)] }
        : shownCard;
      await approve(submissionDisplay(locale, site, agreed, fields, kind, newLogin));
    }
    if (entries.length > 0) {
      const filled = await exec({ action: "fill", entries, describe, around });
      if (press === null || filled.unfilled) return this.#report(step, filled);
      if (!signUp) await judge(filled, true);
    }
    if (signUp) {
      if (signUp.fields.passwords.password !== undefined)
        await this.#fillNewPassword(step, signUp, signUpPurpose(locale, site)).catch(
          (error: unknown) => {
            this.#cards.movedOn(session, true);
            throw error;
          },
        );
      const ready = await exec({ action: "read", describe, around });
      const last = await judge(ready, true);
      await signUp.mailbox.startRegistration(signUp.site);
      if (ownerFinishes || last.ownerFinishes) {
        const button = fieldLabel(ready.described?.[press as string] ?? "");
        return this.#leavePage(step, {
          reason: signUpLeftForOwner(locale, site, button),
          spot: press as string,
          note: TOOL_RESULT_BROWSER_SIGN_UP_LEFT.text,
        });
      }
    }
    this.#cards.pressed(session);
    return this.#report(step, await exec({ action: "click", ref: press }), [
      signUp ? TOOL_RESULT_BROWSER_SIGN_UP_SENT.text : TOOL_RESULT_BROWSER_SUBMITTED.text,
    ]);
  }

  #ownMailbox(): BrowserOwnMailbox {
    const mailbox = this.#options.ownMailbox?.();
    if (!mailbox)
      throw new BrowserToolError(
        "BROWSER_OWN_MAILBOX_UNAVAILABLE",
        TOOL_RESULT_BROWSER_UNAVAILABLE.text,
      );
    return mailbox;
  }

  #siteOfPage(sites: readonly string[]): string {
    const site = sites[0] === undefined ? null : registrableSite(sites[0]);
    if (site === null)
      throw new BrowserToolError("BROWSER_NO_PAGE", TOOL_RESULT_BROWSER_NO_PAGE.text);
    return site;
  }

  async #signUpOf(
    args: RuntimeToolInvocation["arguments"],
    written: readonly BrowserEntry[],
    sites: readonly string[],
  ): Promise<SignUp> {
    const mailbox = this.#ownMailbox();
    const fields =
      args["fields"] === undefined
        ? NO_SIGN_UP_FIELDS
        : signUpFieldsOf(args["fields"], (ref) => REF.test(ref));
    if (!fields) throw invalid("fields");
    const filled = [
      ...written.map(({ ref }) => ref),
      ...fields.addresses,
      ...Object.values(fields.passwords),
    ];
    if (filled.length === 0 || new Set(filled).size !== filled.length) throw invalid("entries");
    const terms = args["accepts"] ?? [];
    if (
      !Array.isArray(terms) ||
      terms.length > TERMS_LIMIT ||
      terms.some((ref) => typeof ref !== "string" || !REF.test(ref))
    )
      throw invalid("accepts");
    const site = this.#siteOfPage(sites);
    const registering = await mailbox.addressToRegister(site);
    if (registering.kind !== "ready") throw mailRefused(registering.kind);
    return { mailbox, fields, site, terms, address: registering.address };
  }

  async #fillNewPassword(step: CardStep, signUp: SignUp, purpose: string): Promise<void> {
    const vault = this.#options.vault;
    if (!vault) throw vaultRefused("VAULT_UNAVAILABLE");
    const { invocation, turn, deadline, sites } = step;
    const fields = signUp.fields.passwords;
    const { origin, pageVersion, maximumLength } = await this.#checkForm(
      namedRefs(fields),
      turn,
      deadline,
    );
    if (registrableSite(new URL(origin).hostname) !== signUp.site)
      throw vaultRefused("VAULT_PAGE_CHANGED");
    const secrets = await this.#released(() =>
      vault.service.requestNewLogin({
        ...vault.scope,
        runId: invocation.runId,
        name: sites[0] as string,
        username: signUp.address,
        origin,
        pageVersion,
        purpose,
        maximumLength,
      }),
    );
    let filled = false;
    try {
      const made = secrets.items[0]?.fields.get("password")?.toString("utf8");
      if (!made) throw vaultRefused("VAULT_FIELD_MISSING", "password");
      await this.#exec(
        {
          action: "vault_fill",
          fields,
          values: Object.fromEntries(Object.keys(fields).map((name) => [name, made])),
          origin,
          pageVersion,
          submit: false,
          ...turn,
          ...this.#limits(deadline),
        },
        deadline,
      ).catch((error: unknown) => {
        throw this.#vaultProgramError(error, [made]);
      });
      filled = true;
    } finally {
      await vault.service
        .recordFill(vault.scope, secrets, filled ? "filled" : "failed")
        .catch(() => undefined);
      secrets.wipe();
    }
  }

  async #released(ask: () => ReturnType<VaultService["requestRelease"]>) {
    try {
      const outcome = await ask();
      if (outcome.kind === "ask_again") throw askAgain();
      if (outcome.kind !== "approved")
        throw new BrowserToolError(
          outcome.kind === "denied" ? "VAULT_DENIED" : "VAULT_EXPIRED",
          TOOL_RESULT_BROWSER_VAULT_DECLINED.text,
        );
      return outcome.secrets;
    } catch (error) {
      throw this.#vaultServiceError(error);
    }
  }

  async #mailed(
    args: RuntimeToolInvocation["arguments"],
    kind: "code" | "link",
    site: string | null,
  ): Promise<string> {
    const { mail, number } = args;
    if (typeof mail !== "string" || mail.length === 0) throw invalid("mail");
    if (!Number.isSafeInteger(number) || (number as number) < 1) throw invalid("number");
    const secret = await this.#ownMailbox().siteSecret({
      site,
      mailId: mail,
      kind,
      number: number as number,
    });
    if (secret.kind !== "found") throw mailRefused(secret.kind);
    return secret.value;
  }

  async #fillMailCode(step: CardStep): Promise<BrowserToolResult> {
    const { ref, submit } = step.invocation.arguments;
    if (typeof ref !== "string" || !REF.test(ref)) throw invalid("ref");
    if (submit !== undefined && typeof submit !== "boolean") throw invalid("submit");
    const args = step.invocation.arguments;
    const code = await this.#mailed(args, "code", this.#siteOfPage(step.sites));
    const { origin, pageVersion } = await this.#checkForm(
      [{ name: "code", ref }],
      step.turn,
      step.deadline,
    );
    return this.#vaultFill({ code }, { code: ref }, { origin, pageVersion, submit }, step);
  }

  async #openMailLink(step: CardStep): Promise<BrowserToolResult> {
    const link = await this.#mailed(step.invocation.arguments, "link", null);
    if (!link.startsWith("https://") || !siteOf(link)) throw mailRefused("not_https");
    return this.#report(step, await this.#act(step, { action: "open", url: link, secret: true }));
  }

  #refusePayButton(
    action: ModelAction,
    args: RuntimeToolInvocation["arguments"],
    session: string,
  ): void {
    if (!PRESSING_ACTIONS.includes(action)) return;
    const last = this.#lastPages.get(session);
    const element = elementIn(last?.text ?? "", action === "press" ? last?.focused : args["ref"]);
    if (last && this.#payments.isPayButton(session, last.page.url, element))
      throw new BrowserToolError("BROWSER_PAY_BUTTON", TOOL_RESULT_BROWSER_PAY_BUTTON.text);
  }

  async #pay(step: ReportedStep): Promise<BrowserToolResult> {
    const { invocation, session, hooks } = step;
    const { runId, toolCallId, arguments: args } = invocation;
    if (this.#landed.has(this.#stepKey(invocation)))
      return this.#report(step, await this.#act(step, { action: "read" }), [
        TOOL_RESULT_BROWSER_PAYMENT_PRESSED.text,
      ]);
    const claims = purchaseClaimsOf(args["purchase"]);
    if (!claims) throw invalid("purchase");
    const terms = args["terms"];
    if (typeof terms !== "string" || (terms !== "" && siteOf(terms) === null))
      throw invalid("terms");
    if (terms.length > TERMS_URL_CHARACTERS) throw invalid("terms");
    if (terms !== "")
      await hooks.refuseSecrets({
        kind: "web_address",
        to: new URL(terms).hostname,
        content: terms,
      });
    const response = await this.#payments.pay({
      browser: session,
      runId,
      toolCallId,
      ref: args["ref"] as string,
      claims,
      terms: terms === "" ? null : terms,
      locale: () => this.#locale(),
      signal: this.#stopping.getStore(),
      exec: (request) => this.#act(step, request),
      press: (request) => this.#send(step, request),
      readTerms: (url) => this.#readTerms(step, url),
      approve: (purchase, name, display) =>
        hooks.approvePayment(purchase, name, async () => display),
      settle: hooks.settlePayment,
    });
    return this.#report(step, await this.#landedOn(step, response), [
      TOOL_RESULT_BROWSER_PAYMENT_PRESSED.text,
    ]);
  }

  async #readTerms({ invocation, deadline }: ReportedStep, url: string): Promise<string> {
    const read = (request: Record<string, unknown>) =>
      this.#exec(
        {
          ...request,
          session: browserSession("shop-terms"),
          mayUse: this.#allowed(invocation.runId),
          keepMs: this.#options.publicKeepMs,
          refusalKeepMs: this.#options.refusalKeepMs,
          ...this.#limits(deadline),
        },
        deadline,
      );
    let part = await read({ action: "open", url });
    let text = part.text ?? "";
    while (part.nextOffset !== undefined && text.length < TERMS_CHARACTERS) {
      part = await read({ action: "read", offset: part.nextOffset });
      text += part.text ?? "";
    }
    return text;
  }

  async #checkPayment(step: CardStep): Promise<BrowserToolResult> {
    const { invocation, session, sites, hooks } = step;
    const raw = invocation.arguments["order"];
    const order = raw === undefined ? null : orderOf(raw);
    if (order === undefined) throw invalid("order");
    const record = await this.#payments.pressed(session, sites[0] as string);
    if (!record)
      throw new BrowserToolError(
        "BROWSER_NO_PAYMENT_WAITING",
        TOOL_RESULT_BROWSER_NO_PAYMENT_WAITING.text,
      );
    const quotes = order
      ? [order.number, order.total, ...(order.cancel === undefined ? [] : [order.cancel])]
      : [];
    const seen = await this.#act(step, {
      action: "read",
      ...(order ? { quotes } : {}),
    });
    if (order === null) {
      const outcome = await this.#payments.notPlaced(
        record,
        {
          url: seen.page?.url ?? "",
          title: seen.page?.title ?? "",
          above: "",
          below: seen.text ?? "",
        },
        this.#stopping.getStore(),
      );
      if (outcome !== "not_placed") throw new PaymentRefused("unconfirmed", outcome);
      await hooks.confirmPayment(record, {
        state: "not_done",
        display: notPlacedDisplay(await this.#locale(), record.purchase),
      });
      return this.#report(step, seen, [TOOL_RESULT_BROWSER_PAYMENT_NOT_PLACED.text]);
    }
    const missing = quotes.filter((_, index) => !seen.quoted?.[index]);
    if (missing.length > 0) throw new PaymentRefused("not_on_page", missing.join(" / "));
    const { same, paid } = await this.#payments.placed(record, order);
    const display = paidDisplay(await this.#locale(), record.purchase, paid, same);
    await hooks.confirmPayment(record, { state: "done", display });
    return this.#report(step, seen, [
      same
        ? TOOL_RESULT_BROWSER_PAYMENT_SETTLED.text
        : `${TOOL_RESULT_BROWSER_PAYMENT_AMOUNT_DIFFERS.text}（${display.bodyPreview}）`,
    ]);
  }

  async #report(
    { invocation, action, session, turn, onMac, deadline, hooks }: ReportedStep,
    response: ProgramResponse,
    notes: readonly string[] = [],
  ): Promise<BrowserToolResult> {
    this.#arrive(session, response);
    if (response.page)
      this.#rememberPage(
        session,
        response.page,
        response.text,
        invocation.arguments["offset"] !== undefined,
        response.focused,
      );
    if (response.text !== undefined) await hooks.markExternalContent();
    const files = await this.#bringFiles(response.downloads ?? [], turn, deadline, hooks);
    const value: Record<string, unknown> = {
      page: response.page,
      ...textOf(response),
      ...(files.length > 0 ? { files } : {}),
      blockedHosts: response.blockedHosts ?? [],
      ...noteOf(
        response,
        onMac && action === "open" && this.#onMac.get(session)?.ask.because === "refused"
          ? [...notes, TOOL_RESULT_BROWSER_MAC_OPENED.text]
          : notes,
      ),
      ...(onMac ? { where: OWNER_MAC_PLACE } : {}),
    };
    const shown = response.stepImage
      ? {
          displayImages: [{ mimeType: response.stepImage.mimeType, data: response.stepImage.data }],
        }
      : {};
    if (action !== "screenshot" || !response.screenshot) return { value, ...shown };
    const picture = response.screenshot;
    const kept =
      invocation.arguments["send"] === true
        ? await this.#keepScreenshot(picture, response.page?.title ?? "", hooks)
        : undefined;
    const canSee = await this.#options.acceptsImages(invocation.context?.modelRef ?? "");
    return {
      value: {
        ...value,
        ...(kept ? { files: [...files, kept] } : {}),
        note: [
          value["note"],
          canSee ? undefined : TOOL_RESULT_BROWSER_SCREENSHOT_TEXT_ONLY.text,
          kept === undefined
            ? TOOL_RESULT_BROWSER_SCREENSHOT_NOT_SHOWN.text
            : "saved" in kept
              ? TOOL_RESULT_BROWSER_SCREENSHOT_SHOWN.text
              : TOOL_RESULT_BROWSER_SCREENSHOT_UNSAVED.text,
        ]
          .filter(Boolean)
          .join("\n"),
      },
      ...(canSee ? { images: [{ mimeType: picture.mimeType, data: picture.data }] } : {}),
      ...shown,
    };
  }

  async #keepScreenshot(
    picture: { readonly mimeType: string; readonly data: string },
    title: string,
    hooks: BrowserToolHooks,
  ): Promise<Record<string, string>> {
    const name = screenshotName(title, picture.mimeType);
    return this.#keepFile(name, async () => Buffer.from(picture.data, "base64"), hooks);
  }

  async #keepFile(
    name: string,
    read: () => Promise<Uint8Array>,
    hooks: BrowserToolHooks,
  ): Promise<Record<string, string>> {
    try {
      return { name, saved: await hooks.saveDownload({ name, bytes: await read() }) };
    } catch (error) {
      this.#stopping.getStore()?.throwIfAborted();
      const code =
        error instanceof Error && "code" in error && typeof error.code === "string"
          ? error.code
          : "BROWSER_DOWNLOAD_FAILED";
      return { name, problem: `not saved: ${code}` };
    }
  }

  async #bringFiles(
    downloads: readonly ProgramDownload[],
    turn: BrowserTabTurn,
    deadline: string,
    hooks: BrowserToolHooks,
  ): Promise<readonly Record<string, string>[]> {
    const files: Record<string, string>[] = [];
    for (const { id, name, bytes, problem } of downloads) {
      if (problem || id === undefined || bytes === undefined) {
        files.push({ name, problem: problem ?? "failed" });
        continue;
      }
      files.push(
        await this.#keepFile(name, () => this.#bringFile(id, bytes, turn, deadline), hooks),
      );
    }
    return files;
  }

  async #bringFile(
    id: string,
    size: number,
    turn: BrowserTabTurn,
    deadline: string,
  ): Promise<Uint8Array> {
    const content = Buffer.alloc(size);
    const length = Math.floor(this.#options.maxOutputBytes * BASE64_SHARE) - FILE_ENVELOPE_BYTES;
    let offset = 0;
    do {
      const part = await this.#exec(
        {
          action: "download",
          id,
          offset,
          length,
          ...turn,
          ...this.#limits(deadline),
        },
        deadline,
      );
      const data = Buffer.from(part.data ?? "", "base64");
      if (data.length === 0 && offset < size)
        throw new BrowserToolError(
          "BROWSER_DOWNLOAD_INCOMPLETE",
          TOOL_RESULT_BROWSER_UNAVAILABLE.text,
        );
      data.copy(content, offset);
      offset += data.length;
    } while (offset < size);
    return content;
  }

  async #readUpload(file: string, hooks: BrowserToolHooks): Promise<BrowserUpload> {
    try {
      return await hooks.readUpload(file);
    } catch (error) {
      if (!(error instanceof BrowserFileError)) throw error;
      throw new BrowserToolError(
        "BROWSER_FILE_NOT_READ",
        TOOL_RESULT_BROWSER_FILE_NOT_READ.text,
        `${error.code}: ${file}`,
      );
    }
  }

  async #sendFile(
    { name, bytes }: BrowserUpload,
    turn: BrowserTabTurn,
    deadline: string,
  ): Promise<string> {
    const id = randomUUID().replaceAll("-", "");
    const length =
      Math.floor(
        Math.min(
          this.#options.maxOutputBytes * BASE64_SHARE,
          USER_COMPUTER_REQUEST_BYTES * BASE64_SHARE * BASE64_SHARE,
        ),
      ) - FILE_ENVELOPE_BYTES;
    let offset = 0;
    do {
      const data = Buffer.from(bytes.subarray(offset, offset + length)).toString("base64");
      await this.#exec(
        {
          action: "upload",
          id,
          name,
          offset,
          data,
          ...turn,
          ...this.#limits(deadline),
        },
        deadline,
      );
      offset += length;
    } while (offset < bytes.byteLength);
    return id;
  }

  async #handOver(
    invocation: RuntimeToolInvocation,
    turn: BrowserTabTurn,
    sites: readonly string[],
    hooks: BrowserToolHooks,
  ): Promise<BrowserToolResult> {
    const reason = invocation.arguments["reason"];
    if (
      typeof reason !== "string" ||
      reason.trim().length === 0 ||
      reason.length > HAND_OVER_REASON_CHARACTERS
    )
      throw invalid("reason");
    const spot = invocation.arguments["ref"];
    if (spot !== undefined && (typeof spot !== "string" || !REF.test(spot))) throw invalid("ref");
    const card = submissionCardOf(invocation.arguments["card"]);
    if (invocation.arguments["card"] !== undefined && !card) throw invalid("card");
    if (sites.length === 0)
      throw new BrowserToolError("BROWSER_NO_PAGE", TOOL_RESULT_BROWSER_NO_PAGE.text);
    const signIn =
      invocation.arguments["fields"] === undefined
        ? undefined
        : await this.#signInForm(invocation, turn);
    return this.#leavePage(
      { turn, hooks, deadline: invocation.executionDeadlineAt as string },
      { reason, spot, card, signIn, note: TOOL_RESULT_BROWSER_LEFT_FOR_OWNER.text },
    );
  }

  async #leavePage(
    { turn, hooks, deadline }: Pick<CardStep, "turn" | "hooks" | "deadline">,
    left: {
      readonly reason: string;
      readonly note: string;
      readonly spot?: string | undefined;
      readonly card?: SubmissionCard | undefined;
      readonly signIn?: ApprovalHandOver["signIn"];
    },
  ): Promise<BrowserToolResult> {
    const { reason, note, spot, card, signIn } = left;
    const { page } = await this.#exec(
      { action: "status", ...turn, ...this.#limits(deadline) },
      deadline,
    );
    if (!page) throw new BrowserToolError("BROWSER_NO_PAGE", TOOL_RESULT_BROWSER_NO_PAGE.text);
    const clears = card !== undefined && !turn.own && !this.#signedInAt.has(turn.session);
    const seenAt = new Date(this.#options.now()).toISOString();
    await hooks.leaveForOwner(
      {
        browser: HAND_OVER_BROWSER,
        url: page.url,
        ...(turn.own ? { own: turn.own } : {}),
        ...(clears ? { clears: new URL(page.url).hostname } : {}),
        ...(spot ? { spot } : {}),
        ...(signIn ? { signIn, reason } : {}),
      },
      async () =>
        handOverDisplay(await this.#locale(), {
          reason,
          page,
          seenAt,
          timeZone: this.#options.timeZone.current(),
          card,
          clears,
          ...(signIn
            ? { signIn: { host: signIn.host, stored: await this.#loginStored(signIn.host) } }
            : {}),
        }),
    );
    await this.#askOwner(turn, true, deadline).catch(() => undefined);
    return { value: { outcome: "left", page, note } };
  }

  async #loginStored(host: string): Promise<boolean> {
    const vault = this.#options.vault;
    if (!vault) return false;
    return (await vault.service.listForModel(vault.scope)).some(({ sites }) =>
      sites.some((site) => new URL(site).hostname === host),
    );
  }

  async #askOwner(
    turn: Pick<BrowserTabTurn, "session" | "own">,
    waiting: boolean,
    deadline: string,
  ): Promise<void> {
    await this.#exec(
      { action: "ask_owner", waiting, ...turn, ...this.#limits(deadline) },
      deadline,
    );
  }

  async awaitsApproval(invocation: RuntimeToolInvocation): Promise<void> {
    const { runId } = invocation;
    const threadId = invocation.context?.threadId;
    if (!threadId) return;
    const deadline = this.#deviceDeadline();
    for (const own of [false, true]) {
      const session = await this.#tabs.leftBy(threadId, runId, own, deadline);
      if (session === null || this.#onMac.has(session)) continue;
      const page = { session, ...(own ? { own } : {}) };
      this.#awaiting.set(runId, [...(this.#awaiting.get(runId) ?? []), page]);
      await this.#holdForApproval(page, true, deadline);
    }
  }

  #holdForApproval(
    page: Pick<BrowserTabTurn, "session" | "own">,
    waiting: boolean,
    deadline: string,
  ): Promise<unknown> {
    return this.#exec(
      { action: "ask_owner", approval: true, waiting, ...page, ...this.#limits(deadline) },
      deadline,
    );
  }

  approvalOver(runId: string): void {
    const pages = this.#awaiting.get(runId) ?? [];
    this.#awaiting.delete(runId);
    for (const page of pages)
      void this.#holdForApproval(page, false, this.#deviceDeadline()).catch(() => undefined);
  }

  async ownerDeclined({ threadId, runId, handOver }: Omit<LeftHandOver, "id">): Promise<void> {
    const deadline = this.#deviceDeadline();
    const own = handOver.own === true;
    const session = await this.#tabs.leftBy(threadId, runId, own, deadline);
    if (session !== null)
      await this.#askOwner({ session, ...(own ? { own } : {}) }, false, deadline);
  }

  async openingAgain({ threadId, runId, handOver }: Omit<LeftHandOver, "id">): Promise<{
    readonly session: string;
    readonly open: UserComputerLiveOpening;
  }> {
    await this.restore();
    const deadline = this.#deviceDeadline();
    const { session, run, task, own } = await this.#tabs.giveTabTo(
      runId,
      threadId,
      handOver.own === true,
      deadline,
    );
    await this.#moveToCloud(session);
    const open = {
      url: handOver.url,
      run,
      task,
      ...(own ? { own } : {}),
      place: await this.#place(),
      ...this.#stepLimits(this.#options.navigationTimeoutMs),
      maxTextChars: this.#options.maxTextChars,
    };
    return { session, open };
  }

  #deviceDeadline(): string {
    return new Date(this.#options.now() + DEVICE_REQUEST_MS).toISOString();
  }

  async #place() {
    return {
      locale: await this.#locale(),
      timeZone: this.#options.timeZone.current(),
      screen: this.#options.screen.current(),
    };
  }

  async #signInForm(
    invocation: RuntimeToolInvocation,
    turn: BrowserTabTurn,
  ): Promise<NonNullable<ApprovalHandOver["signIn"]>> {
    const raw = invocation.arguments["fields"];
    if (turn.own) throw invalid("fields");
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) throw invalid("fields");
    const entries = Object.entries(raw as Record<string, unknown>);
    if (entries.length === 0) throw invalid("fields");
    const refs = entries.map(([name, ref]) => {
      if (!isAppSignInField(name)) throw invalid("fields");
      if (typeof ref !== "string" || !REF.test(ref)) throw invalid(`fields.${name}`);
      return { name, ref };
    });
    const deadline = invocation.executionDeadlineAt as string;
    const { origin } = await this.#checkForm(refs, turn, deadline);
    const { described = {} } = await this.#exec(
      {
        action: "read",
        describe: refs.map(({ ref }) => ref),
        ...turn,
        ...this.#limits(deadline),
      },
      deadline,
    );
    return {
      host: new URL(origin).hostname,
      fields: refs.map(({ name, ref }) => ({ name, ref, words: labelOf(described[ref] ?? "") })),
    };
  }

  async #checkForm(
    fields: readonly { readonly name: string; readonly ref: string }[],
    turn: BrowserTabTurn,
    deadline: string,
  ): Promise<{
    readonly origin: string;
    readonly pageVersion: string;
    readonly maximumLength: number | null;
  }> {
    const checked = await this.#exec(
      {
        action: "vault_check",
        fields: Object.fromEntries(fields.map(({ name, ref }) => [name, ref])),
        ...turn,
        ...this.#limits(deadline),
      },
      deadline,
    ).catch((error: unknown) => {
      throw this.#vaultProgramError(error);
    });
    const origin = vaultOrigin(checked.origin);
    if (!origin || !checked.pageVersion) throw vaultRefused("VAULT_PAGE_NOT_HTTPS");
    return {
      origin,
      pageVersion: checked.pageVersion,
      maximumLength: checked.maximumLength ?? null,
    };
  }

  async #formOnPage(
    {
      url,
      signIn,
    }: ApprovalHandOver & { readonly signIn: NonNullable<ApprovalHandOver["signIn"]> },
    turn: BrowserTabTurn,
    deadline: string,
  ): Promise<readonly { readonly name: string; readonly ref: string }[]> {
    const { fields } = signIn;
    const exec = (request: Record<string, unknown>) =>
      this.#exec({ ...request, ...turn, ...this.#limits(deadline) }, deadline);
    const { page } = await exec({ action: "status" });
    if (page?.url === url) {
      const { described } = await exec({
        action: "read",
        describe: fields.map(({ ref }) => ref),
      }).catch((error: unknown) => {
        if (error instanceof BrowserToolError && error.code === "BROWSER_PAGE_REOPENED")
          return { described: undefined };
        throw error;
      });
      if (fields.every(({ ref, words }) => labelOf(described?.[ref] ?? "") === words))
        return fields;
    }
    const { text = "" } = await exec({ action: "open", url });
    return fields.map(({ name, words }) => {
      const [ref, ...others] = refsIn(text, words);
      if (ref === undefined || others.length > 0)
        throw new BrowserToolError(
          "BROWSER_SIGN_IN_FORM_CHANGED",
          TOOL_RESULT_BROWSER_UNAVAILABLE.text,
          name,
        );
      return { name, ref };
    });
  }

  async signInFromApp(
    threadId: string,
    values: Readonly<Record<string, unknown>>,
  ): Promise<BrowserAppSignInResult> {
    const left = (await this.#options.leftHandOvers.waiting(threadId)).find(
      ({ handOver }) => handOver.signIn !== undefined,
    );
    const signIn = left?.handOver.signIn;
    if (!left || !signIn || this.#signingIn.has(left.id))
      throw new BrowserToolError(
        "BROWSER_SIGN_IN_NOT_PENDING",
        TOOL_RESULT_BROWSER_UNAVAILABLE.text,
      );
    const names = signIn.fields.map(({ name }) => name).sort();
    if (Object.keys(values).sort().join("\n") !== names.join("\n")) throw invalid("values");
    const typed: Partial<Record<VaultFieldName, string>> = {};
    for (const name of names) {
      const value = values[name];
      if (
        typeof value !== "string" ||
        value.length === 0 ||
        value.length > APP_SIGN_IN_VALUE_CHARACTERS
      )
        throw invalid(`values.${name}`);
      typed[name] = value;
    }
    const secrets = Object.values(typed).filter((value): value is string => Boolean(value));
    const deadline = this.#deviceDeadline();
    this.#signingIn.add(left.id);
    try {
      const turn = await this.#tabs.giveTabTo(left.runId, threadId, false, deadline);
      const { session } = turn;
      const fields = await this.#formOnPage({ ...left.handOver, signIn }, turn, deadline);
      const { origin, pageVersion } = await this.#checkForm(fields, turn, deadline);
      if (new URL(origin).hostname !== signIn.host) throw vaultRefused("VAULT_PAGE_CHANGED");
      const response = await this.#exec(
        {
          action: "vault_fill",
          fields: Object.fromEntries(fields.map(({ name, ref }) => [name, ref])),
          values: typed,
          origin,
          pageVersion,
          submit: true,
          ...turn,
          ...this.#limits(deadline),
        },
        deadline,
      );
      this.#arrive(session, response);
      if (response.page) this.#rememberPage(session, response.page, "");
      return {
        page: response.page
          ? {
              url: maskValues(response.page.url, secrets),
              title: maskValues(response.page.title, secrets),
            }
          : null,
        filled: response.filled ?? names,
      };
    } catch (error) {
      throw this.#vaultProgramError(error, secrets);
    } finally {
      this.#signingIn.delete(left.id);
    }
  }

  async signedInSites(): Promise<readonly BrowserSignedInSite[]> {
    return (await this.#siteRequest({ action: "sites" })).signedIn;
  }

  async signOutSite(host: string): Promise<readonly BrowserSignedInSite[]> {
    if (!HOST_NAME.test(host)) throw invalid("host");
    return (await this.#siteRequest({ action: "sign_out", host })).signedIn;
  }

  async keptSites(): Promise<readonly BrowserKeptSite[]> {
    return (await this.#siteRequest({ action: "sites" })).kept;
  }

  async clearKeptSite(host: string): Promise<readonly BrowserKeptSite[]> {
    if (!HOST_NAME.test(host)) throw invalid("host");
    return (await this.#siteRequest({ action: "sign_out", host })).kept;
  }

  async clearAllKeptSites(): Promise<readonly BrowserKeptSite[]> {
    return (await this.#siteRequest({ action: "sign_out", everything: true })).kept;
  }

  async warm(): Promise<void> {
    const deadline = this.#deviceDeadline();
    await this.#exec({ action: "warm", ...this.#limits(deadline) }, deadline);
  }

  async #siteRequest(request: Record<string, unknown>): Promise<{
    readonly signedIn: readonly BrowserSignedInSite[];
    readonly kept: readonly BrowserKeptSite[];
  }> {
    const deadline = this.#deviceDeadline();
    const { signedIn, kept } = await this.#exec(
      { ...request, keepMs: this.#options.publicKeepMs, ...this.#limits(deadline) },
      deadline,
    );
    return {
      signedIn: sitesIn(signedIn, "signedInAt").map(({ host, at }) => ({ host, signedInAt: at })),
      kept: sitesIn(kept, "usedAt").map(({ host, at }) => ({ host, usedAt: at })),
    };
  }

  #request(action: ModelAction, args: RuntimeToolInvocation["arguments"]) {
    const ref = args["ref"];
    const text = args["text"];
    const submit = args["submit"];
    const key = args["key"];
    const offset = args["offset"];
    switch (action) {
      case "open":
        if (typeof args["url"] !== "string") throw invalid("url");
        return { action, url: args["url"] };
      case "click":
        if (typeof ref !== "string") throw invalid("ref");
        if (
          args["file"] !== undefined &&
          (typeof args["file"] !== "string" ||
            args["file"].trim() === "" ||
            args["file"].length > FILE_PATH_CHARACTERS ||
            !REF.test(ref))
        )
          throw invalid("file");
        return { action, ref };
      case "type":
        if (typeof ref !== "string" || typeof text !== "string") throw invalid("ref/text");
        if (submit !== undefined && typeof submit !== "boolean") throw invalid("submit");
        return { action, ref, text, ...(submit === undefined ? {} : { submit }) };
      case "fill":
        if (!entriesOf(args["entries"])?.length) throw invalid("entries");
        return { action, entries: args["entries"] };
      case "submit":
      case "sign_up":
        if (typeof ref !== "string" || !(REF.test(ref) || POP_UP_REF.test(ref)))
          throw invalid("ref");
        return { action };
      case "pay":
        if (typeof ref !== "string" || !REF.test(ref)) throw invalid("ref");
        return { action };
      case "press":
        if (typeof key !== "string") throw invalid("key");
        return { action, key };
      case "read":
        if (offset === undefined) return { action };
        if (!Number.isSafeInteger(offset) || (offset as number) < 0) throw invalid("offset");
        return { action, offset };
      case "sign_in":
      case "ask_code":
        return { action };
      default:
        return { action };
    }
  }

  async #vaultAction(step: CardStep): Promise<BrowserToolResult> {
    const { invocation, action, turn, deadline, hooks } = step;
    if (turn.own && action === "ask_code") throw invalid("action");
    const vault = this.#options.vault;
    if (!vault) throw vaultRefused("VAULT_UNAVAILABLE");
    const args = invocation.arguments;
    const purpose = args["purpose"];
    if (typeof purpose !== "string" || purpose.trim().length === 0) throw invalid("purpose");
    const submit = args["submit"];
    if (submit !== undefined && typeof submit !== "boolean") throw invalid("submit");
    const fields = this.#vaultFields(action, args);
    const { origin, pageVersion } = await this.#checkForm(namedRefs(fields), turn, deadline);
    if (action === "ask_code") {
      hooks.tellBeforeOwnerWait();
      let outcome: Awaited<ReturnType<BrowserVault["service"]["requestCode"]>>;
      try {
        outcome = await vault.service.requestCode({ ...vault.scope, origin, purpose });
      } catch (error) {
        throw this.#vaultServiceError(error);
      }
      if (outcome.kind === "ask_again") throw askAgain();
      if (outcome.kind !== "answered")
        throw new BrowserToolError(
          outcome.kind === "declined" ? "VAULT_CODE_DECLINED" : "VAULT_CODE_EXPIRED",
          TOOL_RESULT_BROWSER_VAULT_DECLINED.text,
        );
      return this.#vaultFill({ code: outcome.code }, fields, { origin, pageVersion, submit }, step);
    }
    const item = args["item"];
    if (typeof item !== "string" || item.length === 0) throw invalid("item");
    if (turn.own) {
      const username = await this.#ownMailbox().addressForSite(this.#siteOfPage(step.sites));
      if (item !== vault.service.newLoginId({ ...vault.scope, origin, username }))
        throw vaultRefused("VAULT_ORIGIN_NOT_ALLOWED");
    }
    const heldKey = JSON.stringify([invocation.runId, item, origin]);
    const onlyCode = Object.keys(fields).length === 1 && fields["code"] !== undefined;
    const held = this.#heldCodes.get(heldKey);
    const heldCode = held ? currentTotp(held, Math.floor(this.#options.now() / 1000)) : null;
    if (onlyCode && heldCode !== null)
      return this.#vaultFill({ code: heldCode }, fields, { origin, pageVersion, submit }, step);
    hooks.tellBeforeOwnerWait();
    const secrets = await this.#released(() =>
      vault.service.requestRelease({
        ...vault.scope,
        runId: invocation.runId,
        itemIds: [item],
        origin,
        pageVersion,
        purpose,
        background: false,
      }),
    );
    let filled = false;
    try {
      const released = secrets.items[0];
      const values: Partial<Record<VaultFieldName, string>> = {};
      if (released && released.totp.length > 0) {
        this.#forgetExpiredCodes();
        this.#heldCodes.set(heldKey, {
          codes: released.totp,
          period: totpPeriod(released.totp),
        });
      }
      for (const name of VAULT_FIELD_NAMES) {
        if (fields[name] === undefined) continue;
        const value =
          name === "code"
            ? (() => {
                const current = this.#heldCodes.get(heldKey);
                return current
                  ? currentTotp(current, Math.floor(this.#options.now() / 1000))
                  : null;
              })()
            : (released?.fields.get(name)?.toString("utf8") ?? null);
        if (value === null || value.length === 0) throw vaultRefused("VAULT_FIELD_MISSING", name);
        values[name] = value;
      }
      const result = await this.#vaultFill(values, fields, { origin, pageVersion, submit }, step);
      filled = true;
      return result;
    } finally {
      await vault.service
        .recordFill(vault.scope, secrets, filled ? "filled" : "failed")
        .catch(() => undefined);
      secrets.wipe();
    }
  }

  #forgetExpiredCodes(): void {
    const now = Math.floor(this.#options.now() / 1000);
    for (const [key, held] of this.#heldCodes)
      if (held.codes.every(({ at }) => at + held.period <= now)) this.#heldCodes.delete(key);
  }

  #vaultFields(
    action: ModelAction,
    args: RuntimeToolInvocation["arguments"],
  ): Partial<Record<VaultFieldName, string>> {
    if (action === "ask_code") {
      const ref = args["ref"];
      if (typeof ref !== "string" || !REF.test(ref)) throw invalid("ref");
      return { code: ref };
    }
    const raw = args["fields"];
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) throw invalid("fields");
    const entries = Object.entries(raw as Record<string, unknown>);
    if (entries.length === 0) throw invalid("fields");
    const fields: Partial<Record<VaultFieldName, string>> = {};
    for (const [name, ref] of entries) {
      if (!(VAULT_FIELD_NAMES as readonly string[]).includes(name)) throw invalid("fields");
      if (typeof ref !== "string" || !REF.test(ref)) throw invalid(`fields.${name}`);
      fields[name as VaultFieldName] = ref;
    }
    return fields;
  }

  async #vaultFill(
    values: Partial<Record<VaultFieldName, string>>,
    fields: Partial<Record<VaultFieldName, string>>,
    expected: { readonly origin: string; readonly pageVersion: string; readonly submit: unknown },
    step: ReportedStep,
  ): Promise<BrowserToolResult> {
    const { invocation, session, turn, deadline, hooks } = step;
    if (!turn.own) this.#allow(invocation.runId, new URL(expected.origin).hostname);
    const secrets = Object.values(values).filter((value): value is string => Boolean(value));
    let response: ProgramResponse;
    try {
      response = await this.#exec(
        {
          action: "vault_fill",
          fields,
          values,
          origin: expected.origin,
          pageVersion: expected.pageVersion,
          ...(expected.submit === undefined ? {} : { submit: expected.submit }),
          ...turn,
          mayUse: this.#allowed(invocation.runId),
          ...this.#limits(deadline),
        },
        deadline,
      );
    } catch (error) {
      throw this.#vaultProgramError(error, secrets);
    }
    this.#arrive(session, response);
    if (response.page) this.#rememberPage(session, response.page, "");
    if (response.text !== undefined) await hooks.markExternalContent();
    return {
      value: {
        page: response.page
          ? {
              url: maskValues(response.page.url, secrets),
              title: maskValues(response.page.title, secrets),
            }
          : undefined,
        filled: response.filled ?? Object.keys(fields),
        ...(response.text === undefined
          ? {}
          : textOf({ ...response, text: maskValues(response.text, secrets) })),
        blockedHosts: response.blockedHosts ?? [],
        ...noteOf(response),
      },
    };
  }

  #limits(deadline: string) {
    const remaining = Date.parse(deadline) - this.#options.now() - this.#options.responseReserveMs;
    if (remaining < 1)
      throw new BrowserToolError("BROWSER_DEADLINE_PASSED", TOOL_RESULT_BROWSER_UNAVAILABLE.text);
    return { ...this.#stepLimits(remaining), maxTextChars: this.#options.maxTextChars };
  }

  #stepLimits(remaining: number) {
    const giveUpAfterMs = Math.max(2, Math.min(remaining, this.#options.giveUpAfterMs));
    const share = giveUpAfterMs / this.#options.giveUpAfterMs;
    return {
      timeoutMs: remaining,
      navigationTimeoutMs: Math.min(remaining, this.#options.navigationTimeoutMs),
      actionTimeoutMs: Math.min(remaining, this.#options.actionTimeoutMs),
      settleMs: Math.min(remaining, this.#options.settleMs),
      slowAfterMs: this.#options.slowAfterMs,
      reopenAfterMs: Math.max(1, Math.floor(this.#options.reopenAfterMs * share)),
      giveUpAfterMs,
    };
  }

  #vaultProgramError(error: unknown, secrets: readonly string[] = []): unknown {
    if (!(error instanceof BrowserToolError) || error.code === "BROWSER_PAGE_TAKEN") return error;
    const note = error.code.startsWith("VAULT_")
      ? TOOL_RESULT_BROWSER_VAULT_REFUSED.text
      : TOOL_RESULT_BROWSER_UNAVAILABLE.text;
    const detail = error.detail === undefined ? undefined : maskValues(error.detail, secrets);
    return new BrowserToolError(error.code, note, detail);
  }

  #vaultServiceError(error: unknown): unknown {
    if (error instanceof BrowserToolError) return error;
    if (error instanceof VaultError) return vaultRefused(error.code);
    return error;
  }

  async #currentSite(turn: BrowserTabTurn, deadline: string): Promise<string | null> {
    const { session } = turn;
    const response = await this.#exec(
      { action: "status", ...turn, ...this.#limits(deadline) },
      deadline,
      this.#onMac.has(session),
    );
    this.#arrive(session, response);
    return this.#sites.get(session) ?? null;
  }

  async #closePage(
    invocation: RuntimeToolInvocation,
    deadline: string,
  ): Promise<BrowserToolResult> {
    const closed = { value: { outcome: "closed", note: TOOL_RESULT_BROWSER_CLOSED.text } };
    const turn = await this.turnOf(invocation, false).catch((error: unknown) => {
      if (error instanceof BrowserToolError && error.code === "BROWSER_NO_PAGE") return undefined;
      throw error;
    });
    if (!turn) return closed;
    const { session } = turn;
    if (this.#onMac.has(session))
      return {
        value: {
          outcome: "ask_owner",
          where: OWNER_MAC_PLACE,
          note: TOOL_RESULT_BROWSER_CLOSE_ON_MAC.text,
        },
      };
    this.#cards.movedOn(session, false);
    await this.#exec({ action: "close", ...turn, ...this.#limits(deadline) }, deadline);
    this.#forgetPage(session);
    return closed;
  }

  async #settleTab(
    { session, task, run }: BrowserTabTurn,
    onMac: boolean,
    macAsk: MacChromeAsk | undefined,
  ): Promise<void> {
    const before = this.#onMac.get(session);
    const ask = macAsk ?? before?.ask;
    if (!onMac || !ask) return this.#moveToCloud(session);
    if (!this.#macConnected()) return this.#leaveMac(session);
    if (before?.run === run && !macAsk) return;
    if (!before) this.#forgetPage(session);
    this.#onMac.delete(session);
    this.#onMac.set(session, { session, task, run, usedAt: this.#options.now(), ask });
    await this.#rememberMacTabs();
  }

  #macConnected(): boolean {
    return this.#options.macChrome?.connected() === true;
  }

  async #moveToCloud(session: string): Promise<void> {
    if (!this.#onMac.delete(session)) return;
    this.#forgetPage(session);
    await this.#rememberMacTabs();
  }

  async #rememberMacTabs(): Promise<void> {
    await this.#memory.write(MAC_TABS_MEMORY, {
      tabs: [...this.#onMac.values()].slice(-LAST_PAGES_LIMIT),
    });
  }

  #forgetPage(session: string): void {
    this.#sites.delete(session);
    this.#lastPages.delete(session);
    this.#signedInAt.delete(session);
  }

  async #leaveMac(session: string): Promise<never> {
    await this.#moveToCloud(session);
    throw new BrowserToolError(MAC_CHROME_GONE, TOOL_RESULT_BROWSER_MAC_CHROME_GONE.text);
  }

  onMac(session: string): boolean {
    return this.#onMac.has(session) && this.#macConnected();
  }

  async handedBack(
    runId: string,
    left: {
      readonly threadId: string;
      readonly runId: string;
      readonly url: string;
      readonly own?: boolean;
    },
  ): Promise<void> {
    const { threadId, runId: leftBy, url, own = false } = left;
    if (!own) this.#allow(runId, new URL(url).hostname);
    const session = await this.#tabs.leftBy(threadId, leftBy, own, this.#deviceDeadline());
    if (session !== null) this.#handedBack.set(runId, session);
  }

  macBack(runId: string, back: { readonly approvalId: string; readonly site: string }): void {
    this.#macBack.set(runId, back);
    this.#allow(runId, back.site, true);
  }

  settled(runId: string, status: "completed" | "failed" | "cancelled"): void {
    this.#cards.settled(runId);
    this.approvalOver(runId);
    this.#mayUse.delete(runId);
    this.#mayUseOnMac.delete(runId);
    this.#macBack.delete(runId);
    this.#movedToMac.delete(runId);
    this.#macDeclined.delete(runId);
    this.#handedBack.delete(runId);
    for (const key of this.#landed) if (key.startsWith(`${runId}:`)) this.#landed.delete(key);
    this.#payments.settled(runId);
    if (!this.#macRuns.delete(runId)) return;
    this.#options.macChrome?.release(runId, status === "completed");
  }

  #display(
    action: ModelAction,
    sites: readonly string[],
    onMac = false,
    element?: string,
    upload?: BrowserUpload,
  ) {
    return async (): Promise<ApprovalDisplayInput> => {
      const locale = await this.#locale();
      const body = (upload ? UPLOAD_BODY : BODIES[action])[locale];
      const about = upload?.name ?? element;
      return {
        displayTitle: onMac
          ? macChromeTitle(locale, sites.map(macSiteOf).join("、"))
          : TITLES[locale](sites.join("、")),
        bodyPreview: about ? `${body}${locale === "en" ? ": " : "："}${about}` : body,
        bodyQuotes: true,
        origin: null,
      };
    };
  }
  #rememberPage(
    session: string,
    page: { readonly url: string; readonly title: string },
    text: string | undefined,
    further = false,
    focused?: string,
  ) {
    const earlier = this.#lastPages.get(session);
    const known = earlier?.text ?? "";
    this.#lastPages.delete(session);
    this.#lastPages.set(session, {
      page,
      ...(focused ? { focused } : {}),
      text:
        text === undefined
          ? known
          : further && earlier?.page.url === page.url
            ? `${text}\n${known}`
            : text,
    });
    for (const key of this.#lastPages.keys()) {
      if (this.#lastPages.size <= LAST_PAGES_LIMIT) break;
      this.#lastPages.delete(key);
    }
  }
  async #locale(): Promise<BrowserLocale> {
    return (await this.#options.readLocale?.()) ?? "zh-CN";
  }

  async #exec(
    request: Record<string, unknown>,
    deadlineAt: string,
    onMac = false,
  ): Promise<ProgramResponse> {
    if (onMac && MAC_CHROME_ACTIONS.has(String(request["action"])))
      return this.#execMac(request, deadlineAt);
    const signal = this.#stopping.getStore();
    signal?.throwIfAborted();
    const place = await this.#place();
    let result: BrowserComputerExecResult;
    try {
      result = await this.#options.computer.exec({
        ownerId: this.#options.ownerId,
        argv: [BROWSER_PROGRAM],
        stdin: new TextEncoder().encode(JSON.stringify({ ...request, place })),
        allowedDomains: [ANY_PUBLIC_SITE],
        deadlineAt,
        maxOutputBytes: this.#options.maxOutputBytes,
        computer: "browser",
        ...(signal ? { signal } : {}),
      });
    } catch (error) {
      const code =
        error instanceof Error && "code" in error && typeof error.code === "string"
          ? error.code
          : "BROWSER_COMPUTER_UNAVAILABLE";
      if (!signal?.aborted)
        this.#options.onTrouble?.({ event: "browser.trouble", kind: "broke", why: code });
      const detail =
        error instanceof Error && "detail" in error && typeof error.detail === "string"
          ? error.detail
          : undefined;
      const failure = reportedToolFailure(code, "BROWSER_COMPUTER_UNAVAILABLE", detail);
      throw new BrowserToolError(
        failure.code,
        TOOL_RESULT_BROWSER_UNAVAILABLE.text,
        failure.detail,
      );
    }
    if (result.truncated)
      throw new BrowserToolError("BROWSER_OUTPUT_TOO_LARGE", TOOL_RESULT_BROWSER_UNAVAILABLE.text);
    let response: ProgramResponse;
    try {
      response = JSON.parse(new TextDecoder().decode(result.stdout)) as ProgramResponse;
    } catch {
      const stderr = new TextDecoder().decode(result.stderr).split("\n")[0] ?? "";
      throw new BrowserToolError("BROWSER_FAILED", TOOL_RESULT_BROWSER_UNAVAILABLE.text, stderr);
    }
    if (response.error?.code === "BROWSER_START_FAILED")
      this.#options.onTrouble?.({
        event: "browser.trouble",
        kind: "broke",
        why: response.error.code,
      });
    if (response.state) this.noticeTrouble(response.state);
    return this.#answered(response);
  }

  #macWaitMs(deadlineAt: string): number {
    const { now, responseReserveMs, actionTimeoutMs, giveUpAfterMs } = this.#options;
    const untilDeadline = Math.max(1, Date.parse(deadlineAt) - now());
    return Math.min(untilDeadline, giveUpAfterMs + actionTimeoutMs + responseReserveMs);
  }

  async #execMac(request: Record<string, unknown>, deadlineAt: string): Promise<ProgramResponse> {
    const bridge = this.#options.macChrome;
    const session = String(request["session"]);
    if (!bridge) return this.#leaveMac(session);
    const waitMs = this.#macWaitMs(deadlineAt);
    let response: Readonly<Record<string, unknown>>;
    try {
      response = await bridge.exec(request, waitMs);
    } catch (error) {
      if (error instanceof MacChromeError && error.code === "BROWSER_MAC_CHROME_TIMEOUT")
        throw new BrowserToolError(
          error.code,
          TOOL_RESULT_BROWSER_SITE_NOT_OPENED.text,
          `${siteOf(request["url"])?.host ?? this.#sites.get(session) ?? "Chrome"} no response`,
        );
      return this.#leaveMac(session);
    }
    if (new TextEncoder().encode(JSON.stringify(response)).length > this.#options.maxOutputBytes)
      throw new BrowserToolError("BROWSER_OUTPUT_TOO_LARGE", TOOL_RESULT_BROWSER_UNAVAILABLE.text);
    return this.#answered(response as unknown as ProgramResponse);
  }

  #answered(response: ProgramResponse): ProgramResponse {
    if (response.ok) return response;
    const { state } = response;
    const { code, detail } = reportedToolFailure(
      response.error?.code ?? "BROWSER_FAILED",
      "BROWSER_FAILED",
      response.error?.detail,
    );
    if (code === BROWSER_INPUT_INVALID && detail === "action")
      throw new BrowserToolError(
        "BROWSER_MAC_CHROME_OUTDATED",
        TOOL_RESULT_BROWSER_MAC_CHROME_OUTDATED.text,
      );
    if (code === SITE_NOT_ALLOWED)
      throw new BrowserToolError(code, TOOL_RESULT_BROWSER_SITE_NOT_ALLOWED.text, detail, state);
    if (code === "BROWSER_NAVIGATION_FAILED") {
      const notes = [
        TOOL_RESULT_BROWSER_SITE_NOT_OPENED.text,
        ...(state && NOT_LET_IN.has(state.phase) ? [TOOL_RESULT_BROWSER_OWN_NETWORK.text] : []),
      ];
      throw new BrowserToolError(code, notes.join("\n"), detail, state);
    }
    if (code === "BROWSER_SITE_REFUSED_LATELY")
      throw new BrowserToolError(
        code,
        [TOOL_RESULT_BROWSER_REFUSED_LATELY.text, TOOL_RESULT_BROWSER_OWN_NETWORK.text].join("\n"),
        detail,
        state,
      );
    if (code === "BROWSER_NO_PAGE")
      throw new BrowserToolError(code, TOOL_RESULT_BROWSER_NO_PAGE.text);
    if (code === "BROWSER_PAGE_REOPENED")
      throw new BrowserToolError(code, TOOL_RESULT_BROWSER_PAGE_REOPENED.text);
    if (code === "BROWSER_PAGE_TAKEN") throw pageTaken();
    if (code === "BROWSER_POP_UP_OPEN")
      throw new BrowserToolError(code, TOOL_RESULT_BROWSER_POP_UP.text, detail);
    if (code === "BROWSER_FILE_WANTED")
      throw new BrowserToolError(code, TOOL_RESULT_BROWSER_FILE_WANTED.text);
    if (code === "BROWSER_FILE_ON_MAC")
      throw new BrowserToolError(code, TOOL_RESULT_BROWSER_FILE_ON_MAC.text);
    if (STEP_FAILURES.has(code))
      throw new BrowserToolError(code, TOOL_RESULT_BROWSER_STEP_FAILED.text, detail, state);
    if (code === "BROWSER_OWNER_STOPPED")
      throw new BrowserToolError(code, TOOL_RESULT_BROWSER_MAC_STOPPED.text);
    if (code === OWNER_IN_CONTROL)
      throw new BrowserToolError(code, TOOL_RESULT_BROWSER_USER_IN_CONTROL.text);
    throw new BrowserToolError(code, TOOL_RESULT_BROWSER_UNAVAILABLE.text, detail, state);
  }
}

export function createConfiguredBrowserTools(
  configuration: Pick<ProductConfiguration, "ownerId" | "runPolicy">,
  options: { readonly memory: BrowserMemory } & Pick<
    ProductionBrowserToolsOptions,
    | "acceptsImages"
    | "leftHandOvers"
    | "now"
    | "readLocale"
    | "timeZone"
    | "screen"
    | "vault"
    | "ownMailbox"
    | "macChrome"
    | "macWaits"
    | "onTrouble"
    | "submissionCheck"
    | "purchaseCheck"
    | "purchases"
    | "replaceWaitingCard"
    | "runFinished"
  >,
): ProductionBrowserTools | undefined {
  const computers = configuration.runPolicy?.userComputers;
  const browser = configuration.runPolicy?.browser;
  if (!computers || !browser) return undefined;
  return new ProductionBrowserTools({
    ownerId: configuration.ownerId,
    computer: new UserComputerClient(computers.socketPath),
    maxOutputBytes: browser.maxOutputBytes,
    maxTextChars: browser.maxTextChars,
    responseReserveMs: browser.responseReserveMs,
    stepImageQuality: browser.stepImageQuality,
    navigationTimeoutMs: browser.navigationTimeoutMs,
    actionTimeoutMs: browser.actionTimeoutMs,
    settleMs: browser.settleMs,
    slowAfterMs: browser.slowAfterMs,
    reopenAfterMs: browser.reopenAfterMs,
    giveUpAfterMs: browser.giveUpAfterMs,
    maxDownloadBytes: THREAD_ARTIFACT_COPY_LIMIT_BYTES,
    publicKeepMs: browser.publicKeepDays * DAY_MS,
    refusalKeepMs: browser.refusalKeepHours * HOUR_MS,
    ...options,
  });
}
