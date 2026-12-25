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
  ownerLocalTimestamp,
  PORT_ERROR_CODES,
  type ProductConfiguration,
  purchaseClaimsOf,
  type ReleasedVaultSecrets,
  type RuntimeToolDescriptor,
  type RuntimeToolInvocation,
  type ToolPlace,
  VaultError,
  type VaultScope,
  type VaultService,
  type VaultTotpCode,
  vaultOrigin,
} from "@himawari-agent/application";
import {
  TOOL_BROWSER,
  TOOL_BROWSER_ACTION,
  TOOL_BROWSER_CARD,
  TOOL_BROWSER_ENTRIES,
  TOOL_BROWSER_FIELDS,
  TOOL_BROWSER_FILE,
  TOOL_BROWSER_HOSTS,
  TOOL_BROWSER_ITEM,
  TOOL_BROWSER_KEY,
  TOOL_BROWSER_OFFSET,
  TOOL_BROWSER_ORDER,
  TOOL_BROWSER_PROFILE,
  TOOL_BROWSER_PURCHASE,
  TOOL_BROWSER_PURPOSE,
  TOOL_BROWSER_REASON,
  TOOL_BROWSER_REF,
  TOOL_BROWSER_SHOW,
  TOOL_BROWSER_SUBMIT,
  TOOL_BROWSER_TERMS,
  TOOL_BROWSER_TEXT,
  TOOL_BROWSER_URL,
  TOOL_RESULT_BROWSER_CARD_DIFFERS,
  TOOL_RESULT_BROWSER_CARD_NOT_CHECKED,
  TOOL_RESULT_BROWSER_CARD_OWNERS_STEP,
  TOOL_RESULT_BROWSER_CARD_PAGE_INSTRUCTS,
  TOOL_RESULT_BROWSER_CARD_WANTED,
  TOOL_RESULT_BROWSER_FILE_NOT_READ,
  TOOL_RESULT_BROWSER_FILE_ON_MAC,
  TOOL_RESULT_BROWSER_FILE_WANTED,
  TOOL_RESULT_BROWSER_FILES,
  TOOL_RESULT_BROWSER_LEFT_FOR_OWNER,
  TOOL_RESULT_BROWSER_MAC_CHROME_GONE,
  TOOL_RESULT_BROWSER_MAC_CHROME_OUTDATED,
  TOOL_RESULT_BROWSER_MAC_SIGN_IN,
  TOOL_RESULT_BROWSER_MAC_STOPPED,
  TOOL_RESULT_BROWSER_NO_PAGE,
  TOOL_RESULT_BROWSER_NO_PAYMENT_WAITING,
  TOOL_RESULT_BROWSER_NOT_ON_PHONE,
  TOOL_RESULT_BROWSER_ON_PHONE,
  TOOL_RESULT_BROWSER_PAGE_REOPENED,
  TOOL_RESULT_BROWSER_PAGE_TAKEN,
  TOOL_RESULT_BROWSER_OWNER_CAME,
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
  TOOL_RESULT_BROWSER_SCREENSHOT_TEXT_ONLY,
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
  type BrowserEntry,
  type BrowserField,
  type BrowserSubmissionCheck,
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
  type OpenBrowserTabs,
  type OwnerTurn,
} from "./browser-tabs.js";
import { type BrowserSightReport, type BrowserTrouble, onceEach } from "./browser-trouble.js";
import { BrowserFileError, type BrowserUpload } from "./production-browser-files.js";
import { type BrowserMemory, ProcessBrowserMemory } from "./production-browser-memory.js";
import {
  handOverDisplay,
  type LeftHandOver,
  type LeftHandOvers,
} from "./production-browser-hand-overs.js";
import {
  type MacChromeBridge,
  MacChromeError,
  type MacChromeStatus,
} from "./production-mac-chrome.js";
import type { PurchaseOrder, PurchaseRecord, PurchaseRecords } from "./production-purchases.js";
import { THREAD_ARTIFACT_COPY_LIMIT_BYTES } from "./production-thread-artifacts.js";
import type { ReplacedCard } from "./production-waiting-cards.js";

export const BROWSER_CAPABILITY_REF = "browser.use";
export const BROWSER_SITE_TARGET = "browser-site";
export const BROWSER_CARD_STEP = "browser:card";
export const BROWSER_PURCHASE_TARGET = "browser-purchase";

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
  "sign_in",
  "ask_code",
  "hand_over",
] as const;
type ModelAction = (typeof MODEL_ACTIONS)[number];
const OFFLINE_ACTIONS: readonly ModelAction[] = ["read", "screenshot"];
const PUBLIC_READ_ACTIONS: readonly ModelAction[] = ["open", "read", "screenshot", "back"];
const BROWSER_PROFILES = ["public", "owner"] as const;
type BrowserProfile = (typeof BROWSER_PROFILES)[number];
const ARGUMENTS: Readonly<Record<ModelAction, readonly string[]>> = Object.freeze({
  open: ["action", "browser", "url", "hosts", "show"],
  read: ["action", "browser", "offset", "show"],
  click: ["action", "browser", "ref", "file"],
  type: ["action", "browser", "ref", "text", "submit"],
  fill: ["action", "browser", "entries", "card"],
  submit: ["action", "browser", "entries", "ref", "card"],
  pay: ["action", "browser", "ref", "purchase", "terms"],
  check_payment: ["action", "browser", "order"],
  press: ["action", "browser", "key"],
  back: ["action", "browser"],
  screenshot: ["action", "browser"],
  sign_in: ["action", "browser", "item", "fields", "submit", "purpose"],
  ask_code: ["action", "browser", "ref", "submit", "purpose"],
  hand_over: ["action", "browser", "reason", "fields", "ref", "card"],
});
const isAppSignInField = (name: string): name is ApprovalHandOverInput["name"] =>
  (APPROVAL_HAND_OVER_SIGN_IN_FIELDS as readonly string[]).includes(name);
const APP_SIGN_IN_VALUE_CHARACTERS = 4096;
const DEVICE_REQUEST_MS = 60_000;
const DAY_MS = 86_400_000;
const HAND_OVER_REASON_CHARACTERS = 300;
const VAULT_ACTIONS: readonly ModelAction[] = ["sign_in", "ask_code"];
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
const REF = /^(?:f[1-9][0-9]{0,2})?e[1-9][0-9]{0,5}$/u;
const POP_UP_REF = /^d[1-3]$/u;
const HIDDEN_MARK = "[hidden]";
const DEFAULT_TOTP_PERIOD_SECONDS = 30;
const HOST_NAME = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/u;
const DEFAULT_PORTS = ["443", "80"] as const;
const CLICK_NEEDS_APPROVAL = "BROWSER_CLICK_NEEDS_APPROVAL";
const OWNER_IN_CONTROL = "BROWSER_USER_IN_CONTROL";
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
const PRESSING_ACTIONS: readonly ModelAction[] = ["click", "press", "type", "submit"];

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
  isPublic: boolean,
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
    isPublic,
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
  if (action === "fill" || action === "submit")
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
  readonly isPublic: boolean;
  readonly givesFile: boolean;
  readonly parameters: Readonly<Record<string, unknown>>;
}

export interface BrowserToolHooks {
  readonly sendOut: (outgoing: OutgoingContent) => Promise<{ readonly approved: boolean }>;
  readonly refuseSecrets: (outgoing: OutgoingContent) => Promise<void>;
  readonly authorizeSites: (
    sites: readonly string[],
    display: () => Promise<ApprovalDisplayInput>,
    step?: BrowserStep,
  ) => Promise<"card_wanted" | undefined>;
  readonly approveCard: (
    site: string,
    isPublic: boolean,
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
  readonly service: Pick<VaultService, "requestRelease" | "recordFill" | "requestCode">;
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
  readonly leftHandOvers: Pick<LeftHandOvers, "waiting">;
  readonly publicKeepMs: number;
  readonly acceptsImages: (modelRef: string) => boolean | Promise<boolean>;
  readonly now: () => number;
  readonly readLocale?: () => Promise<BrowserLocale | null>;
  readonly timeZone: Pick<OwnerTimeZoneReader, "current">;
  readonly screen: Pick<OwnerScreenBook, "current">;
  readonly memory?: BrowserMemory;
  readonly vault?: BrowserVault;
  readonly macChrome?: Pick<MacChromeBridge, "connected" | "exec" | "release">;
  readonly submissionCheck?: BrowserSubmissionCheck;
  readonly purchaseCheck?: BrowserPurchaseCheck;
  readonly purchases: PurchaseRecords;
  readonly replaceWaitingCard?: (replaced: ReplacedCard) => Promise<unknown>;
  readonly onTrouble?: (trouble: BrowserTrouble) => void;
  readonly runFinished: (runId: string) => Promise<boolean>;
}

export class BrowserToolError extends Error {
  readonly code: string;
  readonly note: string;
  readonly detail: string | undefined;
  constructor(code: string, note: string, detail?: string, state?: ProgramState) {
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
      capabilityHandleRef: null,
      description: TOOL_BROWSER.text,
      parameters: {
        type: "object",
        properties: {
          action: {
            type: "string",
            enum: [...MODEL_ACTIONS],
            description: TOOL_BROWSER_ACTION.text,
          },
          browser: {
            type: "string",
            enum: [...BROWSER_PROFILES],
            description: TOOL_BROWSER_PROFILE.text,
          },
          url: { type: "string", description: TOOL_BROWSER_URL.text },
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
          offset: { type: "integer", minimum: 0, description: TOOL_BROWSER_OFFSET.text },
          file: { type: "string", description: TOOL_BROWSER_FILE.text },
          hosts: {
            type: "array",
            items: { type: "string" },
            description: TOOL_BROWSER_HOSTS.text,
          },
          item: { type: "string", description: TOOL_BROWSER_ITEM.text },
          fields: {
            type: "object",
            properties: {
              username: { type: "string" },
              password: { type: "string" },
              code: { type: "string" },
            },
            additionalProperties: false,
            description: TOOL_BROWSER_FIELDS.text,
          },
          purpose: { type: "string", description: TOOL_BROWSER_PURPOSE.text },
          reason: { type: "string", description: TOOL_BROWSER_REASON.text },
        },
        required: ["action"],
        additionalProperties: false,
      },
    },
  ];
}

function siteOf(raw: unknown): { readonly host: string; readonly port: string | null } | null {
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
  return { host, port: url.port || null };
}

function hostName(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const host = raw.trim().toLowerCase();
  return HOST_NAME.test(host) ? host : null;
}

export function browserAllowedDomains(
  sites: readonly string[],
  extraPorts: readonly string[] = [],
): readonly string[] {
  const ports = [...new Set([...DEFAULT_PORTS, ...extraPorts])];
  return [...new Set(sites.flatMap((host) => ports.map((port) => `${host}:${port}`)))].sort();
}

const TITLES: Readonly<Record<BrowserLocale, (sites: string) => string>> = Object.freeze({
  "zh-CN": (sites: string) => `用浏览器访问 ${sites}`,
  en: (sites: string) => `Use the browser on ${sites}`,
  ja: (sites: string) => `ブラウザで ${sites} を使う`,
});

const MAC_TITLES: Readonly<Record<BrowserLocale, (sites: string) => string>> = Object.freeze({
  "zh-CN": (sites: string) => `在你 Mac 的 Chrome 里访问 ${sites}`,
  en: (sites: string) => `Use Chrome on your Mac for ${sites}`,
  ja: (sites: string) => `Mac の Chrome で ${sites} を使う`,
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
    sign_in: { "zh-CN": "用保险箱登录", en: "Sign in from the vault", ja: "金庫でログイン" },
    ask_code: { "zh-CN": "填验证码", en: "Enter a code", ja: "コードを入力" },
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
  readonly ownerRun?: string | null;
  readonly page?: { readonly url: string; readonly title: string };
  readonly text?: string;
  readonly truncated?: boolean;
  readonly nextOffset?: number;
  readonly popUp?: boolean;
  readonly downloads?: readonly ProgramDownload[];
  readonly data?: string;
  readonly unfinished?: string;
  readonly notReopened?: boolean;
  readonly blockedHosts?: readonly string[];
  readonly screenshot?: { readonly mimeType: string; readonly data: string };
  readonly stepImage?: { readonly mimeType: string; readonly data: string };
  readonly origin?: string;
  readonly pageVersion?: string;
  readonly filled?: readonly string[];
  readonly unfilled?: readonly { readonly ref: string; readonly problem: string }[];
  readonly focused?: string;
  readonly described?: Readonly<Record<string, string | null>>;
  readonly inControl?: boolean;
  readonly operatedSeconds?: number;
  readonly sites?: unknown;
  readonly error?: { readonly code: string; readonly detail?: string };
}

interface ReportedStep {
  readonly invocation: RuntimeToolInvocation;
  readonly action: ModelAction;
  readonly target: BrowserTarget;
  readonly siteKey: string;
  readonly onMac: boolean;
  readonly deadline: string;
  readonly hooks: BrowserToolHooks;
}

interface CardStep extends ReportedStep {
  readonly sites: readonly string[];
}

const PAYMENT_REFUSALS: Readonly<Record<PaymentRefusal, readonly [code: string, note: string]>> =
  Object.freeze({
    numbers: ["BROWSER_PURCHASE_NUMBERS", TOOL_RESULT_BROWSER_PURCHASE_NOT_READY.text],
    not_on_page: ["BROWSER_PURCHASE_NOT_ON_PAGE", TOOL_RESULT_BROWSER_PURCHASE_NOT_READY.text],
    differs: ["BROWSER_PURCHASE_DIFFERS", TOOL_RESULT_BROWSER_PURCHASE_NOT_READY.text],
    closed: ["BROWSER_PURCHASE_CLOSED", TOOL_RESULT_BROWSER_PURCHASE_NOT_READY.text],
    not_paying: ["BROWSER_PURCHASE_NOT_PAYING", TOOL_RESULT_BROWSER_PURCHASE_NOT_READY.text],
    not_a_purchase: [
      "BROWSER_PAYMENT_NOT_A_PURCHASE",
      TOOL_RESULT_BROWSER_PAYMENT_OWNERS_STEP.text,
    ],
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

const CARD_KEEPING_ACTIONS: readonly ModelAction[] = ["read", "screenshot", "submit"];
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

const vaultRefused = (code: string, detail?: string) =>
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

interface BrowserTarget {
  readonly profile: BrowserProfile;
  readonly session: string | null;
  readonly turn: Partial<BrowserTabTurn>;
}

function browserProfile(invocation: RuntimeToolInvocation, action: ModelAction): BrowserProfile {
  const raw = invocation.arguments["browser"];
  if (raw !== undefined && !(BROWSER_PROFILES as readonly unknown[]).includes(raw))
    throw invalid("browser");
  const profile: BrowserProfile = VAULT_ACTIONS.includes(action)
    ? "owner"
    : ((raw as BrowserProfile | undefined) ?? "public");
  if (raw === "public" && profile === "owner") throw invalid("browser");
  return profile;
}

export function deviceBrowserLive(input: {
  readonly ownerId: string;
  readonly agentId: string;
  readonly threads: {
    threadVisible(input: { ownerId: string; agentId: string; threadId: string }): Promise<boolean>;
  };
  readonly computers: Pick<UserComputerClient, "live">;
  readonly leftHandOvers: Pick<LeftHandOvers, "read">;
  readonly openingAgain: ProductionBrowserTools["openingAgain"];
  readonly control: { readonly limitMs: number; readonly warnMs: number };
  readonly ownerOnMac?: () => boolean;
  readonly noticeTrouble?: (state: BrowserSightReport) => void;
  readonly shownSession?: (threadId: string) => Promise<string>;
}) {
  const shownSession =
    input.shownSession ?? ((threadId: string) => Promise.resolve(browserSession(threadId)));
  return async (request: {
    readonly authentication: { readonly ownerId: string };
    readonly threadId: string;
    readonly browser: BrowserProfile;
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
    if (request.browser === "owner" && input.ownerOnMac?.())
      return endedLive(BROWSER_ON_MAC_CHROME);
    const left =
      request.card === undefined ? undefined : await input.leftHandOvers.read(request.card);
    if (
      request.card !== undefined &&
      (left?.threadId !== request.threadId || left.handOver.browser !== request.browser)
    )
      throw new ApplicationPortError(PORT_ERROR_CODES.NOT_FOUND, "BROWSER_LIVE_CARD_NOT_FOUND");
    const again = left ? await input.openingAgain(left) : undefined;
    const channel = input.computers.live({
      ownerId,
      ...(again ? { open: again.open } : {}),
      ...(request.browser === "owner"
        ? { profile: "owner" as const }
        : {
            profile: "public" as const,
            session: again?.session ?? (await shownSession(request.threadId)),
          }),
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

const OWNER_ROUTE_MEMORY = "owner-route";

function taskOf(invocation: RuntimeToolInvocation): string {
  return invocation.context?.threadId ?? `run:${invocation.runId}`;
}

function targetFields(target: BrowserTarget): Record<string, unknown> {
  return target.profile === "owner"
    ? { ...target.turn }
    : { profile: target.profile, ...target.turn };
}

function pageTaken(): BrowserToolError {
  return new BrowserToolError("BROWSER_PAGE_TAKEN", TOOL_RESULT_BROWSER_PAGE_TAKEN.text);
}

function noteOf(response: ProgramResponse, more: readonly string[] = []): Record<string, unknown> {
  const notes = [
    ...(response.popUp ? [TOOL_RESULT_BROWSER_POP_UP.text] : []),
    ...(response.unfinished ? [TOOL_RESULT_BROWSER_UNFINISHED.text] : []),
    ...(response.state?.phase === "refused" ? [TOOL_RESULT_BROWSER_REFUSED.text] : []),
    ...(response.downloads?.length ? [TOOL_RESULT_BROWSER_FILES.text] : []),
    ...(response.unfilled?.length ? [TOOL_RESULT_BROWSER_UNFILLED.text] : []),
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

export class ProductionBrowserTools {
  readonly #options: ProductionBrowserToolsOptions;
  readonly #sites = new Map<string, string | null>();
  readonly #lastPages = new Map<string, LastPage>();
  readonly #heldCodes = new Map<string, HeldCodes>();
  readonly #signingIn = new Set<string>();
  readonly #memory: BrowserMemory;
  #restored: Promise<void> | undefined;
  readonly #macRuns = new Set<string>();
  readonly #cards = new SubmissionCards();
  readonly #tabs: BrowserTabs;
  readonly #payments: BrowserPayments;
  readonly #stopping = new AsyncLocalStorage<AbortSignal | undefined>();
  readonly noticeTrouble: (state: BrowserSightReport) => void;
  #ownerRoute: "cloud" | "mac" = "cloud";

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
      options.publicKeepMs < 1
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

  shownSession(threadId: string): Promise<string> {
    return this.#tabs.shown(threadId, this.#deviceDeadline());
  }

  async sessionOf(
    invocation: RuntimeToolInvocation,
    profile: BrowserProfile,
    opening: boolean,
  ): Promise<BrowserTarget> {
    const deadline = invocation.executionDeadlineAt as string;
    const run = invocation.runId;
    if (profile === "owner") {
      const turn = await this.#tabs.ownerFor(run, opening, deadline);
      if (turn === "taken") throw pageTaken();
      return { profile, session: null, turn: this.#tabs.ownerFields(run) };
    }
    const turn = await this.#tabs.take({ task: taskOf(invocation), run, opening, deadline });
    if (!turn) throw new BrowserToolError("BROWSER_NO_PAGE", TOOL_RESULT_BROWSER_NO_PAGE.text);
    return { profile, session: turn.session, turn };
  }

  async #openTabs(task: string, deadline: string): Promise<OpenBrowserTabs> {
    const { tabs, ownerRun } = await this.#exec(
      { action: "tabs", task, ...this.#limits(deadline) },
      [],
      deadline,
    ).catch((error: unknown) => {
      if (error instanceof BrowserToolError && error.code === "BROWSER_INPUT_INVALID")
        return { tabs: [], ownerRun: null };
      throw error;
    });
    return { tabs: tabs ?? [], ownerRun: ownerRun ?? null };
  }

  restore(): Promise<void> {
    this.#restored ??= this.#memory.read(OWNER_ROUTE_MEMORY).then(
      (stored) => {
        if (stored?.["route"] === "mac") this.#ownerRoute = "mac";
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
      this.#run(invocation, hooks).catch((error: unknown) => {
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
    const target = await this.sessionOf(
      invocation,
      browserProfile(invocation, invocation.arguments["action"] as ModelAction),
      false,
    ).catch(() => {
      throw refused;
    });
    const deadline = invocation.executionDeadlineAt as string;
    const response = await this.#exec(
      { action: "hand_back", ...targetFields(target), ...this.#limits(deadline) },
      [],
      deadline,
    );
    if (response.inControl || !response.page) throw refused;
    const key = `${target.profile}:${target.session ?? ""}`;
    this.#sites.set(key, siteOf(response.page.url)?.host ?? null);
    this.#rememberPage(key, response.page, "");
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
    if (Object.keys(args).some((name) => !ARGUMENTS[action].includes(name)))
      throw invalid("arguments");
    const deadline = invocation.executionDeadlineAt;
    const deadlineMs = deadline === undefined ? Number.NaN : Date.parse(deadline);
    if (!deadline || !Number.isFinite(deadlineMs)) throw invalid("deadline");
    const asked = this.#request(action, args);
    await this.restore();
    const target = await this.sessionOf(
      invocation,
      browserProfile(invocation, action),
      action === "open",
    );
    const onMac = target.profile === "owner" && (await this.#routeOwner(action));
    if (onMac) this.#macRuns.add(invocation.runId);
    if (target.profile === "owner")
      await hooks.markPlace(onMac ? OWNER_MAC_PLACE : OWN_COMPUTER_PLACE);
    if (onMac && (action === "hand_over" || VAULT_ACTIONS.includes(action)))
      return {
        value: {
          outcome: "ask_owner",
          where: OWNER_MAC_PLACE,
          note: TOOL_RESULT_BROWSER_MAC_SIGN_IN.text,
        },
      };
    const siteKey = `${target.profile}:${target.session ?? ""}`;
    const request = { ...asked, ...targetFields(target) };
    let sites: readonly string[] = [];
    let extraPorts: readonly string[] = [];
    if (args["show"] !== undefined && typeof args["show"] !== "boolean") throw invalid("show");
    if (action === "open") {
      const target = siteOf(args["url"]);
      if (!target) throw invalid("url");
      const extra = args["hosts"];
      if (extra !== undefined && !Array.isArray(extra)) throw invalid("hosts");
      const hosts = (extra ?? []).map(hostName);
      if (hosts.some((host) => host === null)) throw invalid("hosts");
      sites = [...new Set([target.host, ...(hosts as string[])])].sort();
      extraPorts = target.port ? [target.port] : [];
    } else if (!OFFLINE_ACTIONS.includes(action)) {
      const current = this.#sites.get(siteKey) ?? (await this.#currentSite(target, deadline));
      sites = current ? [current] : [];
    }
    if (!CARD_KEEPING_ACTIONS.includes(action))
      this.#cards.movedOn(siteKey, action === "hand_over");
    if (action === "hand_over") return this.#handOver(invocation, target, sites, hooks);
    this.#refusePayButton(action, args, siteKey);
    if (action === "pay" || action === "check_payment") {
      const step = { invocation, action, target, siteKey, onMac, sites, deadline, hooks };
      if (onMac)
        throw new BrowserToolError(
          "BROWSER_PAYMENT_ON_MAC",
          TOOL_RESULT_BROWSER_PAYMENT_OWNERS_STEP.text,
        );
      if (action === "pay" && target.profile === "public")
        throw new BrowserToolError(
          "BROWSER_PURCHASE_NOT_SIGNED_IN",
          TOOL_RESULT_BROWSER_PURCHASE_NOT_READY.text,
        );
      if (sites.length === 0)
        throw new BrowserToolError("BROWSER_NO_PAGE", TOOL_RESULT_BROWSER_NO_PAGE.text);
      try {
        return await (action === "pay" ? this.#pay(step) : this.#checkPayment(step));
      } catch (error) {
        throw paymentError(error);
      }
    }
    if (args["card"] !== undefined || action === "submit")
      return this.#submit({ invocation, action, target, siteKey, onMac, sites, deadline, hooks });
    const isPublic = target.profile === "public";
    const readOnly = isPublic && PUBLIC_READ_ACTIONS.includes(action);
    const file = args["file"] as string | undefined;
    if (file !== undefined && onMac)
      throw new BrowserToolError("BROWSER_FILE_ON_MAC", TOOL_RESULT_BROWSER_FILE_ON_MAC.text);
    const upload = file === undefined ? undefined : await this.#readUpload(file, hooks);
    const linkOnly = isPublic && action === "click" && !upload;
    const last = this.#lastPages.get(siteKey);
    const element = elementIn(last?.text ?? "", action === "press" ? last?.focused : args["ref"]);
    const step = VAULT_ACTIONS.includes(action)
      ? undefined
      : browserStepOf(isPublic, args, last, element, upload);
    const outgoing = isPublic ? outgoingOf(action, args, sites) : undefined;
    const sentOut = outgoing ? await hooks.sendOut(outgoing) : undefined;
    const authorize = async () => {
      const display = this.#display(action, sites, onMac, element, upload);
      if ((await hooks.authorizeSites(sites, display, step)) === "card_wanted")
        throw new BrowserToolError("BROWSER_CARD_WANTED", TOOL_RESULT_BROWSER_CARD_WANTED.text);
    };
    if (sites.length > 0 && !readOnly && !linkOnly && !sentOut?.approved) await authorize();
    if (VAULT_ACTIONS.includes(action)) {
      if (sites.length === 0)
        throw new BrowserToolError("BROWSER_NO_PAGE", TOOL_RESULT_BROWSER_NO_PAGE.text);
      return this.#vaultAction(invocation, action, sites, hooks);
    }
    const remaining = deadlineMs - this.#options.now() - this.#options.responseReserveMs;
    if (remaining < 1)
      throw new BrowserToolError("BROWSER_DEADLINE_PASSED", TOOL_RESULT_BROWSER_UNAVAILABLE.text);
    const stepLimits = this.#stepLimits(remaining);
    const limits = {
      ...stepLimits,
      ...(onMac ? { timeoutMs: stepLimits.giveUpAfterMs } : {}),
      ...(isPublic ? { keepMs: this.#options.publicKeepMs } : {}),
      maxTextChars: this.#options.maxTextChars,
      maxDownloadBytes: this.#options.maxDownloadBytes,
      stepImageQuality: this.#options.stepImageQuality,
    };
    const domains =
      isPublic && !OFFLINE_ACTIONS.includes(action)
        ? [ANY_PUBLIC_SITE]
        : browserAllowedDomains(sites, extraPorts);
    const sent = upload ? await this.#sendFile(upload, target, deadline) : undefined;
    let response: ProgramResponse;
    try {
      response = await this.#exec(
        {
          ...request,
          ...limits,
          ...(sent ? { upload: sent } : {}),
          ...(linkOnly ? { linkOnly: true } : {}),
          ...(onMac ? { allowedHosts: sites } : {}),
        },
        domains,
        deadline,
        onMac,
      );
      if (response.notReopened && isPublic && OFFLINE_ACTIONS.includes(action))
        response = await this.#exec(
          { ...request, ...limits, ...this.#limits(deadline) },
          [ANY_PUBLIC_SITE],
          deadline,
        );
    } catch (error) {
      if (!linkOnly || !(error instanceof BrowserToolError) || error.code !== CLICK_NEEDS_APPROVAL)
        throw error;
      await authorize();
      response = await this.#exec(
        {
          ...request,
          ...this.#limits(deadline),
          maxDownloadBytes: this.#options.maxDownloadBytes,
          stepImageQuality: this.#options.stepImageQuality,
        },
        domains,
        deadline,
      );
    }
    return this.#report({ invocation, action, target, siteKey, onMac, deadline, hooks }, response);
  }

  async #submit(step: CardStep): Promise<BrowserToolResult> {
    const { invocation, action, target, siteKey, onMac, sites, deadline, hooks } = step;
    const { runId, toolCallId, arguments: args } = invocation;
    const isPublic = target.profile === "public";
    const card = submissionCardOf(args["card"]);
    if (!card) throw invalid("card");
    const entries = entriesOf(args["entries"] ?? []);
    if (!entries) throw invalid("entries");
    const press = action === "submit" ? (args["ref"] as string) : null;
    const around = press ?? entries[0]?.ref;
    if (around === undefined) throw invalid("entries");
    const [site] = sites;
    if (site === undefined)
      throw new BrowserToolError("BROWSER_NO_PAGE", TOOL_RESULT_BROWSER_NO_PAGE.text);
    const words = entries.map(wordsOf);
    const describe = [...entries.map(({ ref }) => ref), ...(press === null ? [] : [press])];
    const exec = (request: Record<string, unknown>) => {
      const limits = this.#limits(deadline);
      return this.#exec(
        {
          ...request,
          ...targetFields(target),
          ...limits,
          ...(onMac ? { timeoutMs: limits.giveUpAfterMs, allowedHosts: sites } : {}),
          maxDownloadBytes: this.#options.maxDownloadBytes,
          stepImageQuality: this.#options.stepImageQuality,
        },
        isPublic ? [ANY_PUBLIC_SITE] : browserAllowedDomains(sites),
        deadline,
        onMac,
      );
    };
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
          card,
          fields,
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
      if (finding !== "go") {
        const [code, note] = CARD_REFUSALS[finding];
        throw new BrowserToolError(code, note);
      }
      return fields;
    };
    const approve = async (display: ApprovalDisplayInput) => {
      this.#cards.show(runId, toolCallId, display);
      await hooks.approveCard(site, isPublic, async () => display);
      this.#cards.agree(siteKey, runId, site, card, words);
    };
    const shown = this.#cards.shown(runId, toolCallId);
    if (shown) await approve(shown);
    const outgoing = outgoingOf(action, args, sites);
    if (outgoing) await hooks.refuseSecrets(outgoing);
    const before = await exec({ action: "read", describe, around });
    const fields = await judge(before, entries.length === 0);
    if (!this.#cards.covers(siteKey, runId, site, card, words)) {
      const locale = await this.#locale();
      const threadId = invocation.context?.threadId;
      if (threadId && replacesWaitingCard(args["card"]))
        await this.#options.replaceWaitingCard?.({
          threadId,
          runId,
          capabilityRef: BROWSER_CAPABILITY_REF,
          target: { type: BROWSER_SITE_TARGET, ref: site },
        });
      await approve(submissionDisplay(locale, site, card, fields, press !== null));
    }
    if (entries.length > 0) {
      const filled = await exec({ action: "fill", entries, describe, around });
      if (press === null || filled.unfilled) return this.#report(step, filled);
      await judge(filled, true);
    }
    this.#cards.pressed(siteKey);
    return this.#report(step, await exec({ action: "click", ref: press }), [
      TOOL_RESULT_BROWSER_SUBMITTED.text,
    ]);
  }

  #refusePayButton(
    action: ModelAction,
    args: RuntimeToolInvocation["arguments"],
    siteKey: string,
  ): void {
    if (!PRESSING_ACTIONS.includes(action)) return;
    const last = this.#lastPages.get(siteKey);
    const element = elementIn(last?.text ?? "", action === "press" ? last?.focused : args["ref"]);
    if (last && this.#payments.isPayButton(siteKey, last.page.url, element))
      throw new BrowserToolError("BROWSER_PAY_BUTTON", TOOL_RESULT_BROWSER_PAY_BUTTON.text);
  }

  #cloudExec(
    { target, sites, deadline }: CardStep,
    reaches: readonly string[] = target.profile === "public"
      ? [ANY_PUBLIC_SITE]
      : browserAllowedDomains(sites),
  ) {
    return (request: Record<string, unknown>) =>
      this.#exec(
        {
          ...request,
          ...targetFields(target),
          ...this.#limits(deadline),
          maxDownloadBytes: this.#options.maxDownloadBytes,
          stepImageQuality: this.#options.stepImageQuality,
        },
        reaches,
        deadline,
      );
  }

  async #pay(step: CardStep): Promise<BrowserToolResult> {
    const { invocation, siteKey, sites, hooks, deadline } = step;
    const { runId, toolCallId, arguments: args } = invocation;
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
      browser: siteKey,
      runId,
      toolCallId,
      ref: args["ref"] as string,
      claims,
      terms: terms === "" ? null : terms,
      locale: () => this.#locale(),
      signal: this.#stopping.getStore(),
      exec: this.#cloudExec(step),
      press: this.#cloudExec(step, [ANY_PUBLIC_SITE]),
      readTerms: (url) => this.#readTerms(url, deadline),
      approve: (purchase, name, display) =>
        hooks.approvePayment(purchase, name, async () => display),
      settle: hooks.settlePayment,
    });
    this.#sites.set(siteKey, sites[0] ?? null);
    return this.#report(step, response, [TOOL_RESULT_BROWSER_PAYMENT_PRESSED.text]);
  }

  async #readTerms(url: string, deadline: string): Promise<string> {
    const read = (request: Record<string, unknown>) =>
      this.#exec(
        {
          ...request,
          profile: "public",
          session: browserSession("shop-terms"),
          keepMs: this.#options.publicKeepMs,
          ...this.#limits(deadline),
        },
        [ANY_PUBLIC_SITE],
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
    const { invocation, siteKey, sites, hooks } = step;
    const raw = invocation.arguments["order"];
    const order = raw === undefined ? null : orderOf(raw);
    if (order === undefined) throw invalid("order");
    const record = await this.#payments.pressed(siteKey, sites[0] as string);
    if (!record)
      throw new BrowserToolError(
        "BROWSER_NO_PAYMENT_WAITING",
        TOOL_RESULT_BROWSER_NO_PAYMENT_WAITING.text,
      );
    const quotes = order
      ? [order.number, order.total, ...(order.cancel === undefined ? [] : [order.cancel])]
      : [];
    const seen = await this.#cloudExec(step)({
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
    { invocation, action, target, siteKey, onMac, deadline, hooks }: ReportedStep,
    response: ProgramResponse,
    notes: readonly string[] = [],
  ): Promise<BrowserToolResult> {
    if (response.page) this.#sites.set(siteKey, siteOf(response.page.url)?.host ?? null);
    if (response.page)
      this.#rememberPage(
        siteKey,
        response.page,
        response.text,
        invocation.arguments["offset"] !== undefined,
        response.focused,
      );
    if (response.text !== undefined) await hooks.markExternalContent();
    const files = await this.#bringFiles(response.downloads ?? [], target, deadline, hooks);
    const value: Record<string, unknown> = {
      page: response.page,
      ...textOf(response),
      ...(files.length > 0 ? { files } : {}),
      blockedHosts: response.blockedHosts ?? [],
      ...noteOf(response, notes),
      ...(onMac ? { where: OWNER_MAC_PLACE } : {}),
    };
    const shown = response.stepImage
      ? {
          displayImages: [{ mimeType: response.stepImage.mimeType, data: response.stepImage.data }],
        }
      : {};
    if (action !== "screenshot" || !response.screenshot) return { value, ...shown };
    if (!(await this.#options.acceptsImages(invocation.context?.modelRef ?? "")))
      return {
        value: {
          ...value,
          note: [value["note"], TOOL_RESULT_BROWSER_SCREENSHOT_TEXT_ONLY.text]
            .filter(Boolean)
            .join("\n"),
        },
        ...shown,
      };
    return {
      value,
      images: [{ mimeType: response.screenshot.mimeType, data: response.screenshot.data }],
      ...shown,
    };
  }

  async #bringFiles(
    downloads: readonly ProgramDownload[],
    target: BrowserTarget,
    deadline: string,
    hooks: BrowserToolHooks,
  ): Promise<readonly Record<string, string>[]> {
    const files: Record<string, string>[] = [];
    for (const { id, name, bytes, problem } of downloads) {
      if (problem || id === undefined || bytes === undefined) {
        files.push({ name, problem: problem ?? "failed" });
        continue;
      }
      try {
        const content = await this.#bringFile(id, bytes, target, deadline);
        files.push({ name, saved: await hooks.saveDownload({ name, bytes: content }) });
      } catch (error) {
        this.#stopping.getStore()?.throwIfAborted();
        const code =
          error instanceof Error && "code" in error && typeof error.code === "string"
            ? error.code
            : "BROWSER_DOWNLOAD_FAILED";
        files.push({ name, problem: `not saved: ${code}` });
      }
    }
    return files;
  }

  async #bringFile(
    id: string,
    size: number,
    target: BrowserTarget,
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
          ...targetFields(target),
          ...this.#limits(deadline),
        },
        [],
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
    target: BrowserTarget,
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
          ...targetFields(target),
          ...this.#limits(deadline),
        },
        [],
        deadline,
      );
      offset += length;
    } while (offset < bytes.byteLength);
    return id;
  }

  async #handOver(
    invocation: RuntimeToolInvocation,
    target: BrowserTarget,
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
    if (invocation.arguments["fields"] !== undefined && target.profile !== "owner")
      throw invalid("fields");
    const spot = invocation.arguments["ref"];
    if (spot !== undefined && (typeof spot !== "string" || !REF.test(spot))) throw invalid("ref");
    const card = submissionCardOf(invocation.arguments["card"]);
    if (invocation.arguments["card"] !== undefined && !card) throw invalid("card");
    if (sites.length === 0)
      throw new BrowserToolError("BROWSER_NO_PAGE", TOOL_RESULT_BROWSER_NO_PAGE.text);
    const signIn =
      invocation.arguments["fields"] === undefined
        ? undefined
        : await this.#signInForm(invocation, sites);
    const deadline = invocation.executionDeadlineAt as string;
    const { page } = await this.#exec(
      { action: "status", ...targetFields(target), ...this.#limits(deadline) },
      [],
      deadline,
    );
    if (!page) throw new BrowserToolError("BROWSER_NO_PAGE", TOOL_RESULT_BROWSER_NO_PAGE.text);
    const seenAt = new Date(this.#options.now()).toISOString();
    await hooks.leaveForOwner(
      {
        browser: target.profile,
        url: page.url,
        ...(card && target.profile === "public" ? { clears: new URL(page.url).hostname } : {}),
        ...(spot ? { spot } : {}),
        ...(signIn ? { signIn } : {}),
      },
      async () =>
        handOverDisplay(await this.#locale(), {
          reason,
          page,
          seenAt: this.#localTime(seenAt),
          card,
          clears: card !== undefined && target.profile === "public",
        }),
    );
    await this.#askOwner(target, true, deadline).catch(() => undefined);
    return { value: { outcome: "left", page, note: TOOL_RESULT_BROWSER_LEFT_FOR_OWNER.text } };
  }

  async #askOwner(target: BrowserTarget, waiting: boolean, deadline: string): Promise<void> {
    await this.#exec(
      { action: "ask_owner", waiting, ...targetFields(target), ...this.#limits(deadline) },
      [],
      deadline,
    );
  }

  async ownerDeclined({ threadId, runId, handOver }: Omit<LeftHandOver, "id">): Promise<void> {
    const deadline = this.#deviceDeadline();
    const profile = handOver.browser;
    if (profile === "owner") {
      if (await this.#tabs.ownerLeftBy(runId, deadline))
        await this.#askOwner({ profile, session: null, turn: {} }, false, deadline);
      return;
    }
    const session = await this.#tabs.leftBy(threadId, runId, deadline);
    if (session !== null)
      await this.#askOwner({ profile, session, turn: { session } }, false, deadline);
  }

  async openingAgain(left: Omit<LeftHandOver, "id">): Promise<{
    readonly session: string | null;
    readonly open: UserComputerLiveOpening;
  }> {
    const deadline = this.#deviceDeadline();
    const { threadId, runId, handOver } = left;
    const open = await this.#openingOf(handOver.url, runId, threadId);
    if (handOver.browser === "owner") {
      await this.#tabs.giveOwnerTo(runId, deadline);
      return { session: null, open };
    }
    return { session: await this.#tabs.giveTabTo(runId, threadId, deadline), open };
  }

  #deviceDeadline(): string {
    return new Date(this.#options.now() + DEVICE_REQUEST_MS).toISOString();
  }

  async #openingOf(url: string, run: string, task: string): Promise<UserComputerLiveOpening> {
    return {
      url,
      run,
      task: browserSession(task),
      place: await this.#place(),
      ...this.#stepLimits(this.#options.navigationTimeoutMs),
      maxTextChars: this.#options.maxTextChars,
    };
  }

  async #place() {
    return {
      locale: await this.#locale(),
      timeZone: this.#options.timeZone.current(),
      screen: this.#options.screen.current(),
    };
  }

  #localTime(at: string): string {
    return ownerLocalTimestamp(at, this.#options.timeZone.current());
  }

  async #signInForm(
    invocation: RuntimeToolInvocation,
    sites: readonly string[],
  ): Promise<NonNullable<ApprovalHandOver["signIn"]>> {
    const raw = invocation.arguments["fields"];
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) throw invalid("fields");
    const entries = Object.entries(raw as Record<string, unknown>);
    if (entries.length === 0) throw invalid("fields");
    const refs = entries.map(([name, ref]) => {
      if (!isAppSignInField(name)) throw invalid("fields");
      if (typeof ref !== "string" || !REF.test(ref)) throw invalid(`fields.${name}`);
      return { name, ref };
    });
    const deadline = invocation.executionDeadlineAt as string;
    const domains = browserAllowedDomains(sites);
    const turn = this.#tabs.ownerFields(invocation.runId);
    const { origin } = await this.#checkForm(refs, turn, domains, deadline);
    const { described = {} } = await this.#exec(
      { action: "read", describe: refs.map(({ ref }) => ref), ...this.#limits(deadline) },
      domains,
      deadline,
    );
    return {
      host: new URL(origin).hostname,
      fields: refs.map(({ name, ref }) => ({ name, ref, words: labelOf(described[ref] ?? "") })),
    };
  }

  async #checkForm(
    fields: readonly { readonly name: string; readonly ref: string }[],
    turn: OwnerTurn,
    domains: readonly string[],
    deadline: string,
  ): Promise<{ readonly origin: string; readonly pageVersion: string }> {
    const checked = await this.#exec(
      {
        action: "vault_check",
        fields: Object.fromEntries(fields.map(({ name, ref }) => [name, ref])),
        ...turn,
        ...this.#limits(deadline),
      },
      domains,
      deadline,
    ).catch((error: unknown) => {
      throw this.#vaultProgramError(error);
    });
    const origin = vaultOrigin(checked.origin);
    if (!origin || !checked.pageVersion) throw vaultRefused("VAULT_PAGE_NOT_HTTPS");
    return { origin, pageVersion: checked.pageVersion };
  }

  async #formOnPage(
    {
      url,
      signIn,
    }: ApprovalHandOver & { readonly signIn: NonNullable<ApprovalHandOver["signIn"]> },
    turn: OwnerTurn,
    domains: readonly string[],
    deadline: string,
  ): Promise<readonly { readonly name: string; readonly ref: string }[]> {
    const { fields } = signIn;
    const exec = (request: Record<string, unknown>) =>
      this.#exec({ ...request, ...turn, ...this.#limits(deadline) }, domains, deadline);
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
    const deadline = new Date(this.#options.now() + DEVICE_REQUEST_MS).toISOString();
    const domains = browserAllowedDomains([signIn.host]);
    this.#signingIn.add(left.id);
    try {
      const turn = await this.#tabs.giveOwnerTo(left.runId, deadline);
      const form = { ...left.handOver, signIn };
      const fields = await this.#formOnPage(form, turn, domains, deadline);
      const { origin, pageVersion } = await this.#checkForm(fields, turn, domains, deadline);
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
        domains,
        deadline,
      );
      if (response.page) {
        this.#sites.set("owner:", siteOf(response.page.url)?.host ?? null);
        this.#rememberPage("owner:", response.page, "");
      }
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
    return this.#signedIn(await this.#siteRequest({ action: "sites" }));
  }

  async signOutSite(host: string): Promise<readonly BrowserSignedInSite[]> {
    if (!HOST_NAME.test(host)) throw invalid("host");
    return this.#signedIn(await this.#siteRequest({ action: "sign_out", host }));
  }

  async keptSites(): Promise<readonly BrowserKeptSite[]> {
    return this.#keptBy({ action: "sites" });
  }

  async clearKeptSite(host: string): Promise<readonly BrowserKeptSite[]> {
    if (!HOST_NAME.test(host)) throw invalid("host");
    return this.#keptBy({ action: "sign_out", host });
  }

  async clearAllKeptSites(): Promise<readonly BrowserKeptSite[]> {
    return this.#keptBy({ action: "sign_out", everything: true });
  }

  async #keptBy(request: Record<string, unknown>): Promise<readonly BrowserKeptSite[]> {
    const kept = await this.#siteRequest({
      ...request,
      profile: "public",
      keepMs: this.#options.publicKeepMs,
    });
    return kept.map(({ host, at }) => ({ host, usedAt: at }));
  }

  #signedIn(sites: readonly SiteAt[]): readonly BrowserSignedInSite[] {
    return sites.map(({ host, at }) => ({ host, signedInAt: at }));
  }

  async #siteRequest(request: Record<string, unknown>): Promise<readonly SiteAt[]> {
    const deadline = new Date(this.#options.now() + DEVICE_REQUEST_MS).toISOString();
    const response = await this.#exec({ ...request, ...this.#limits(deadline) }, [], deadline);
    if (!Array.isArray(response.sites))
      throw new BrowserToolError("BROWSER_FAILED", TOOL_RESULT_BROWSER_UNAVAILABLE.text, "sites");
    return response.sites.flatMap((site: unknown) => {
      if (typeof site !== "object" || site === null) return [];
      const { host, signedInAt, usedAt } = site as Record<string, unknown>;
      const at = signedInAt ?? usedAt;
      if (typeof host !== "string" || !HOST_NAME.test(host)) return [];
      if (typeof at !== "string" || Number.isNaN(Date.parse(at))) return [];
      return [{ host, at }];
    });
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

  async #vaultAction(
    invocation: RuntimeToolInvocation,
    action: ModelAction,
    sites: readonly string[],
    hooks: BrowserToolHooks,
  ): Promise<BrowserToolResult> {
    const vault = this.#options.vault;
    if (!vault) throw vaultRefused("VAULT_UNAVAILABLE");
    const args = invocation.arguments;
    const deadline = invocation.executionDeadlineAt as string;
    const purpose = args["purpose"];
    if (typeof purpose !== "string" || purpose.trim().length === 0) throw invalid("purpose");
    const submit = args["submit"];
    if (submit !== undefined && typeof submit !== "boolean") throw invalid("submit");
    const fields = this.#vaultFields(action, args);
    const domains = browserAllowedDomains(sites);
    const checked = await this.#exec(
      {
        action: "vault_check",
        fields,
        ...this.#tabs.ownerFields(invocation.runId),
        ...this.#limits(deadline),
      },
      domains,
      deadline,
    ).catch((error: unknown) => {
      throw this.#vaultProgramError(error);
    });
    const origin = vaultOrigin(checked.origin);
    if (!origin || !checked.pageVersion) throw vaultRefused("VAULT_PAGE_NOT_HTTPS");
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
      return this.#vaultFill(
        { code: outcome.code },
        fields,
        { origin, pageVersion: checked.pageVersion, submit, run: invocation.runId },
        domains,
        deadline,
        hooks,
      );
    }
    const item = args["item"];
    if (typeof item !== "string" || item.length === 0) throw invalid("item");
    const heldKey = JSON.stringify([invocation.runId, item, origin]);
    const onlyCode = Object.keys(fields).length === 1 && fields["code"] !== undefined;
    const held = this.#heldCodes.get(heldKey);
    const heldCode = held ? currentTotp(held, Math.floor(this.#options.now() / 1000)) : null;
    if (onlyCode && heldCode !== null)
      return this.#vaultFill(
        { code: heldCode },
        fields,
        { origin, pageVersion: checked.pageVersion, submit, run: invocation.runId },
        domains,
        deadline,
        hooks,
      );
    hooks.tellBeforeOwnerWait();
    let secrets: ReleasedVaultSecrets;
    try {
      const outcome = await vault.service.requestRelease({
        ...vault.scope,
        runId: invocation.runId,
        itemIds: [item],
        origin,
        pageVersion: checked.pageVersion,
        purpose,
        background: false,
      });
      if (outcome.kind === "ask_again") throw askAgain();
      if (outcome.kind !== "approved")
        throw new BrowserToolError(
          outcome.kind === "denied" ? "VAULT_DENIED" : "VAULT_EXPIRED",
          TOOL_RESULT_BROWSER_VAULT_DECLINED.text,
        );
      secrets = outcome.secrets;
    } catch (error) {
      throw this.#vaultServiceError(error);
    }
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
      const result = await this.#vaultFill(
        values,
        fields,
        { origin, pageVersion: checked.pageVersion, submit, run: invocation.runId },
        domains,
        deadline,
        hooks,
      );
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
    expected: {
      readonly origin: string;
      readonly pageVersion: string;
      readonly submit: unknown;
      readonly run: string;
    },
    domains: readonly string[],
    deadline: string,
    hooks: BrowserToolHooks,
  ): Promise<BrowserToolResult> {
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
          ...this.#tabs.ownerFields(expected.run),
          ...this.#limits(deadline),
        },
        domains,
        deadline,
      );
    } catch (error) {
      throw this.#vaultProgramError(error, secrets);
    }
    if (response.page) {
      this.#sites.set("owner:", siteOf(response.page.url)?.host ?? null);
      this.#rememberPage("owner:", response.page, "");
    }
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

  async #currentSite(target: BrowserTarget, deadline: string): Promise<string | null> {
    const response = await this.#exec(
      { action: "status", ...targetFields(target), ...this.#limits(deadline) },
      [],
      deadline,
      target.profile === "owner" && this.#ownerRoute === "mac",
    );
    return response.page ? (siteOf(response.page.url)?.host ?? null) : null;
  }

  async #routeOwner(action: ModelAction): Promise<boolean> {
    if (action === "open") {
      const next = this.#options.macChrome?.connected() ? "mac" : "cloud";
      await this.#moveOwner(next);
      return next === "mac";
    }
    if (this.#ownerRoute !== "mac") return false;
    if (!this.#options.macChrome?.connected()) await this.#leaveMac();
    return true;
  }

  async #moveOwner(next: "cloud" | "mac"): Promise<void> {
    if (next === this.#ownerRoute) return;
    this.#sites.delete("owner:");
    this.#lastPages.delete("owner:");
    this.#ownerRoute = next;
    await this.#memory.write(OWNER_ROUTE_MEMORY, { route: next });
  }

  async #leaveMac(): Promise<never> {
    await this.#moveOwner("cloud");
    throw new BrowserToolError("BROWSER_MAC_CHROME_GONE", TOOL_RESULT_BROWSER_MAC_CHROME_GONE.text);
  }

  ownerOnMac(): boolean {
    return this.#ownerRoute === "mac" && this.#options.macChrome?.connected() === true;
  }

  settled(runId: string, status: "completed" | "failed" | "cancelled"): void {
    this.#cards.settled(runId);
    this.#tabs.settled(runId);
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
        displayTitle: (onMac ? MAC_TITLES : TITLES)[locale](sites.join("、")),
        bodyPreview: about ? `${body}${locale === "en" ? ": " : "："}${about}` : body,
        origin: null,
      };
    };
  }
  #rememberPage(
    siteKey: string,
    page: { readonly url: string; readonly title: string },
    text: string | undefined,
    further = false,
    focused?: string,
  ) {
    const earlier = this.#lastPages.get(siteKey);
    const known = earlier?.text ?? "";
    this.#lastPages.delete(siteKey);
    this.#lastPages.set(siteKey, {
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
    allowedDomains: readonly string[],
    deadlineAt: string,
    onMac = false,
  ): Promise<ProgramResponse> {
    if (onMac && MAC_CHROME_ACTIONS.has(String(request["action"]))) {
      this.#holdOwner(request);
      return this.#execMac(request, deadlineAt);
    }
    const signal = this.#stopping.getStore();
    signal?.throwIfAborted();
    const giveBack = this.#holdOwner(request);
    const place = await this.#place();
    let result: BrowserComputerExecResult;
    try {
      result = await this.#options.computer.exec({
        ownerId: this.#options.ownerId,
        argv: [BROWSER_PROGRAM],
        stdin: new TextEncoder().encode(JSON.stringify({ ...request, place })),
        allowedDomains,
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
      throw new BrowserToolError(code, TOOL_RESULT_BROWSER_UNAVAILABLE.text, detail);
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
    if (response.error?.code === "BROWSER_USER_IN_CONTROL") giveBack();
    return this.#answered(response);
  }

  #holdOwner({ run, profile, action }: Record<string, unknown>): () => void {
    if (typeof run !== "string" || profile === "public" || action === "status")
      return () => undefined;
    if (action === "open") return this.#tabs.takeOwner(run);
    if (!this.#tabs.ownerHeldBy(run)) throw pageTaken();
    return () => undefined;
  }

  #macWaitMs(deadlineAt: string): number {
    const { now, responseReserveMs, actionTimeoutMs, giveUpAfterMs } = this.#options;
    const untilDeadline = Math.max(1, Date.parse(deadlineAt) - now());
    return Math.min(untilDeadline, giveUpAfterMs + actionTimeoutMs + responseReserveMs);
  }

  async #execMac(request: Record<string, unknown>, deadlineAt: string): Promise<ProgramResponse> {
    const bridge = this.#options.macChrome;
    if (!bridge) return this.#leaveMac();
    const waitMs = this.#macWaitMs(deadlineAt);
    let response: Readonly<Record<string, unknown>>;
    try {
      response = await bridge.exec(request, waitMs);
    } catch (error) {
      if (error instanceof MacChromeError && error.code === "BROWSER_MAC_CHROME_TIMEOUT")
        throw new BrowserToolError(
          error.code,
          TOOL_RESULT_BROWSER_SITE_NOT_OPENED.text,
          `${siteOf(request["url"])?.host ?? this.#sites.get("owner:") ?? "Chrome"} no response`,
        );
      return this.#leaveMac();
    }
    if (new TextEncoder().encode(JSON.stringify(response)).length > this.#options.maxOutputBytes)
      throw new BrowserToolError("BROWSER_OUTPUT_TOO_LARGE", TOOL_RESULT_BROWSER_UNAVAILABLE.text);
    return this.#answered(response as unknown as ProgramResponse);
  }

  #answered(response: ProgramResponse): ProgramResponse {
    if (response.ok) return response;
    const { state } = response;
    const code = response.error?.code ?? "BROWSER_FAILED";
    const detail = response.error?.detail;
    if (code === BROWSER_INPUT_INVALID && detail === "action")
      throw new BrowserToolError(
        "BROWSER_MAC_CHROME_OUTDATED",
        TOOL_RESULT_BROWSER_MAC_CHROME_OUTDATED.text,
      );
    if (code === "BROWSER_SITE_NOT_ALLOWED")
      throw new BrowserToolError(code, TOOL_RESULT_BROWSER_SITE_NOT_ALLOWED.text, detail, state);
    if (code === "BROWSER_NAVIGATION_FAILED")
      throw new BrowserToolError(code, TOOL_RESULT_BROWSER_SITE_NOT_OPENED.text, detail, state);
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
    | "macChrome"
    | "submissionCheck"
    | "purchaseCheck"
    | "purchases"
    | "replaceWaitingCard"
    | "onTrouble"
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
    ...options,
  });
}
