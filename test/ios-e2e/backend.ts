import { spawnSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { readdirSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import { createServer as createHttpServer } from "node:http";
import { connect, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { createServer as createTlsServer, type TLSSocket, connect as tlsConnect } from "node:tls";
import {
  ExecutionLiveFeed,
  fixedTimeZone,
  OpeningLine,
  OWNER_TELL_TOOL_NAME,
  type OwnerNoticeWords,
  type OwnerScreenBook,
  RunAccountReader,
  type RunExecutionSourcePort,
  ThreadCommandService,
  type ThreadGatewayRequestMessage,
  type VaultService,
} from "@himawari-agent/application";
import { createThreadId } from "@himawari-agent/domain";
import { threadGatewayMessageSchema } from "@himawari-agent/gateway-contracts";
import { openQualifiedDatabase } from "@himawari-agent/persistence-sqlite";
import { BrowserThreadFiles } from "@himawari-agent/platform-node";
import {
  OWNER_TELL_DONE,
  OWNER_TELL_FIRST,
  TOOL_RESULT_BROWSER_REFUSED_LATELY,
} from "@himawari-agent/prompt-catalog";
import type { PiModelBindingPort } from "@himawari-agent/runtime-pi";
import {
  createReferenceAdapterSet,
  legacyClassification,
  ManualClock,
  testModelEgress,
} from "@himawari-agent/testing";
import {
  alertPayload,
  SERVER_OUTAGE_PUSH_KIND,
  SERVER_OUTAGE_TEXT,
} from "../../apps/admin-cli/src/outage-push-command.ts";
import { ActionUndoService } from "../../apps/agent-service/src/action-undo.ts";
import { ContextExternalContent } from "../../apps/agent-service/src/context-external-content.ts";
import {
  builtInAbilitySources,
  ProductionAbilities,
} from "../../apps/agent-service/src/production-abilities.ts";
import {
  ownerActionHold,
  ProductionActionControl,
} from "../../apps/agent-service/src/production-action-control.ts";
import {
  handedBackTo,
  type LeftHandOvers,
  leftHandOvers,
  ProductionBrowserHandOvers,
} from "../../apps/agent-service/src/production-browser-hand-overs.ts";
import { productionChatFiles } from "../../apps/agent-service/src/production-chat-files.ts";
import {
  InboxSourceRegistry,
  ProductionInbox,
} from "../../apps/agent-service/src/production-inbox.ts";
import {
  InboxRunRegistry,
  ProductionInboxDelivery,
} from "../../apps/agent-service/src/production-inbox-delivery.ts";
import type { InboxDeliveryResult } from "../../apps/agent-service/src/production-inbox-worker.ts";
import {
  MAC_TASK_CHARACTERS,
  MacChromeCards,
  macBackTo,
  macChromeWaits,
} from "../../apps/agent-service/src/production-mac-chrome-cards.ts";
import { ProductionMainThread } from "../../apps/agent-service/src/production-main-thread.ts";
import { threadMessageFilesReader } from "../../apps/agent-service/src/production-message-files.ts";
import { OWED_UPDATE_TOOL, ProductionOwed } from "../../apps/agent-service/src/production-owed.ts";
import { ProductionOwnMailbox } from "../../apps/agent-service/src/production-own-mailbox.ts";
import {
  ownerWordsDependencies,
  readRunRequest,
} from "../../apps/agent-service/src/production-owner-intent.ts";
import { ProductionOwnerNotices } from "../../apps/agent-service/src/production-owner-notices.ts";
import { purchaseRecords } from "../../apps/agent-service/src/production-purchases.ts";
import { createProductionRunComposition } from "../../apps/agent-service/src/production-run-composition.ts";
import { ProductionSubthreads } from "../../apps/agent-service/src/production-subthreads.ts";
import { ProductionThreadTasks } from "../../apps/agent-service/src/production-thread-tasks.ts";
import { ProductionUntoldResults } from "../../apps/agent-service/src/production-untold-results.ts";
import {
  type CancelRun,
  cancellingWithCards,
  replaceWaitingCard,
  type WaitingCardScope,
} from "../../apps/agent-service/src/production-waiting-cards.ts";
import { ownPort } from "../../packages/runtime-sandbox/test/own-port.ts";
import {
  agentId,
  authority,
  authorityLease,
  type Harness,
  harness,
  issueSetupCode,
  ownerId,
  protectPayload,
} from "../fixtures/device-api-harness.ts";
import { SIGN_UP_SITE, SIGN_UP_SITE_HOST } from "../fixtures/sign-up-site.ts";
import {
  ANSWER_ENDING,
  ANSWER_OPENING,
  ANSWER_TOKENS_PER_SECOND,
  APP_SIGN_IN_REQUEST,
  APP_SIGN_IN_SITE,
  APPROVAL_REQUEST,
  APPROVAL_TOOL,
  BOOK_CARD,
  BOOK_KEEP,
  BOOK_NAME,
  BOOK_PAGE_URL,
  BOOK_PHONE,
  BOOK_REQUEST,
  BOOK_SUBMIT,
  BOOKED,
  BOOKING_DAY,
  BOOKING_PARTY,
  BOOKING_QUESTION,
  BROWSE_ACTIVITY,
  BROWSE_REQUEST,
  BROWSE_TOOL,
  BROWSER_TOOL,
  CART_CARD,
  CART_CLEARED,
  CART_HOST,
  CART_PAGE_URL,
  CART_REQUEST,
  DRAW_REQUEST,
  DRAWN_CAPTION,
  drawingNameFor,
  ERRAND_BROKEN,
  ERRAND_DONE,
  ERRAND_FOUND,
  ERRAND_REQUEST,
  ERRAND_SILENT,
  ERRAND_STUBBORN,
  e2eAnswer,
  FILE_BODY,
  FILE_REQUEST,
  FILE_TOOL,
  FILL_CARD,
  FILL_PAGE_URL,
  FILL_REQUEST,
  FILLED,
  fileNameFor,
  HAND_OVER_DECLINED,
  HAND_OVER_LEFT,
  HAND_OVER_PAGE_URL,
  HAND_OVER_REQUEST,
  HANDED_BACK,
  handOverEvent,
  handOverEventAnswer,
  handOverReason,
  LONG_ANSWER_LINES,
  LONG_REQUEST,
  MAC_AWAY_SAID,
  MAC_BACK_SAID,
  MAC_CHROME_DONE,
  MAC_CHROME_READ_ACTIVITY,
  MAC_CHROME_REQUEST,
  MAC_CHROME_SIGN_IN_REASON,
  MAC_CHROME_STOP_REQUEST,
  MAC_NOT_USED_SAID,
  MAC_WAITS_SAID,
  type MacChromeEvent,
  macChromeEvent,
  macChromeEventAnswer,
  NOT_BOOKED,
  NOT_FILLED,
  NOT_PAID,
  NOT_SENT,
  NOTHING_SHOWN,
  OWNER_EMAIL,
  PAID,
  PAID_ENTRY,
  PAY_CARD,
  PAY_CONFIRM,
  PAY_DECLINE,
  PAY_REQUEST,
  REBOOK_CARD,
  REBOOK_REQUEST,
  REFUSING_PAGE_URL,
  REFUSING_REQUEST,
  REFUSING_SITE,
  refusingSiteAnswer,
  SEARCH_DONE,
  SEARCH_PAGE_URL,
  SEARCH_REQUEST,
  SEARCH_WORD,
  SEATS_FOUND,
  SENT,
  SHOP_NAME,
  SHOP_ORDER,
  SHOP_PURCHASE,
  SHOP_TOTAL,
  SHOP_URL,
  SIGN_UP_CARD,
  SIGN_UP_LEFT,
  SIGN_UP_READY,
  SIGN_UP_REQUEST,
  SIGNED_IN_FROM_APP,
  SIGNED_UP,
  SPLIT_ACTIVITY,
  SPLIT_REQUEST,
  SPLIT_TITLE,
  STOP_REQUEST,
  signUpEvent,
  TOOL_ACTIVITY,
  TOOL_NAME,
  TOOL_REQUEST,
  type ToolOutcome,
  VAULT_ACTIVITY,
  VAULT_REQUEST,
  WHAT_IS_THIS,
  WRITE_FILE_ACTIVITY,
} from "./answers.ts";
import { ACCESS_ANSWERS, accessCall, accessSaid, lateAccessSaid } from "./device-access.ts";
import { E2eMemories } from "./memories.ts";
import { OwnersMac } from "./owners-mac.ts";
import { realModels } from "./real-models.ts";
import { answerFromPicture, needsToLook, StagedCalls } from "./staged-calls.ts";
import { e2eTools, startE2eBrowser } from "./tools.ts";

class LiveClock extends ManualClock {
  override now(): string {
    return new Date().toISOString();
  }
}

export interface E2eBackend {
  readonly origin: string;
  readonly controlOrigin: string;
  readonly caPath: string;
  readonly macPageProxy: string;
  close(): Promise<void>;
}

const SYSTEM_REF = "ios-e2e-system";
const E2E_FILE_BYTES = 3 * 1024 * 1024;

function openssl(args: readonly string[]) {
  const result = spawnSync("openssl", args, { encoding: "utf8" });
  if (result.status !== 0) throw new Error(`IOS_E2E_OPENSSL_FAILED ${result.stderr}`);
}

let logging = false;

function note(line: string) {
  if (!logging) return;
  process.stdout.write(`IOS_E2E_${line} at=${new Date().toISOString()}\n`);
}

function gatewayType(body: unknown): string {
  let parsed = body;
  if (Buffer.isBuffer(body) || typeof body === "string") {
    try {
      parsed = JSON.parse(body.toString());
    } catch {
      return "";
    }
  }
  const type = (parsed as { type?: unknown } | undefined)?.type;
  return typeof type === "string" ? ` ${type}` : "";
}

async function certificates(root: string) {
  const ca = {
    key: path.join(root, "ca-key.pem"),
    cert: path.join(root, "ca.pem"),
  };
  openssl([
    "req",
    "-x509",
    "-newkey",
    "rsa:2048",
    "-nodes",
    "-keyout",
    ca.key,
    "-out",
    ca.cert,
    "-days",
    "2",
    "-subj",
    "/CN=Himawari iOS E2E CA",
    "-addext",
    "basicConstraints=critical,CA:TRUE",
    "-addext",
    "keyUsage=critical,keyCertSign,cRLSign",
  ]);
  const key = path.join(root, "leaf-key.pem");
  const csr = path.join(root, "leaf.csr");
  const cert = path.join(root, "leaf.pem");
  const ext = path.join(root, "leaf.ext");
  await writeFile(
    ext,
    "basicConstraints=CA:FALSE\nkeyUsage=digitalSignature,keyEncipherment\nextendedKeyUsage=serverAuth\nsubjectAltName=DNS:localhost,IP:127.0.0.1\n",
  );
  openssl([
    "req",
    "-newkey",
    "rsa:2048",
    "-nodes",
    "-keyout",
    key,
    "-out",
    csr,
    "-subj",
    "/CN=localhost",
  ]);
  openssl([
    "x509",
    "-req",
    "-in",
    csr,
    "-CA",
    ca.cert,
    "-CAkey",
    ca.key,
    "-CAcreateserial",
    "-out",
    cert,
    "-days",
    "2",
    "-extfile",
    ext,
  ]);
  return {
    caPath: ca.cert,
    key: await readFile(key),
    cert: await readFile(cert),
  };
}

interface FauxStreams {
  stream(model: unknown, context: unknown, options?: unknown): unknown;
  streamSimple(model: unknown, context: unknown, options?: unknown): unknown;
}

const DAY_MS = 86_400_000;
const REAL_SYSTEM_REF = "payload:ios-e2e-real-system";

async function bodyText(request: AsyncIterable<Buffer>): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk);
  return Buffer.concat(chunks).toString("utf8");
}

const AT_ONCE = 0;
export const E2E_MODEL_REF = "ios-e2e-local";

export async function fauxModel(
  answerTokensPerSecond: number,
  onRequest: (context: unknown) => void = () => undefined,
): Promise<{
  models: PiModelBindingPort;
  descriptor: never;
}> {
  const ai = (await import("@earendil-works/pi-ai")) as unknown as {
    InMemoryCredentialStore: new () => unknown;
    fauxProvider(options: {
      tokensPerSecond: number;
      tokenSize: { min: number; max: number };
      models: readonly { id: string; input: readonly ("text" | "image")[] }[];
    }): {
      provider: FauxStreams;
      getModel(): unknown;
      setResponses(responses: readonly unknown[]): void;
    };
    fauxAssistantMessage(content: unknown, options?: unknown): unknown;
    fauxToolCall(name: string, input: unknown, options?: unknown): unknown;
  };
  const { ModelRuntime } = await import("@earendil-works/pi-coding-agent");
  const respond = async (context: unknown) => {
    onRequest(context);
    const owner = lastOwnerText(context).trim();
    if (owner.startsWith(ERRAND_REQUEST)) {
      const turn = errandTurn(owner, toolResultsSinceOwner(context));
      if (!turn.call && owner.includes(ERRAND_BROKEN))
        return ai.fauxAssistantMessage("", {
          stopReason: "error",
          errorMessage: "503 e2e model unavailable",
        });
      return turn.call
        ? ai.fauxAssistantMessage(
            [
              ...(turn.say ? [{ type: "text", text: turn.say }] : []),
              ...(turn.tell
                ? [
                    ai.fauxToolCall(
                      OWNER_TELL_TOOL_NAME,
                      { text: turn.tell },
                      {
                        id: `e2e-tell-${randomUUID()}`,
                      },
                    ),
                  ]
                : []),
              ai.fauxToolCall(turn.call.name, turn.call.input, { id: `e2e-tool-${randomUUID()}` }),
            ],
            { stopReason: "toolUse" },
          )
        : ai.fauxAssistantMessage(turn.say);
    }
    const call = nextToolCall(context);
    if (!call) return ai.fauxAssistantMessage(finalAnswer(context));
    await call.after?.();
    return ai.fauxAssistantMessage(
      ai.fauxToolCall(call.name, call.input, { id: `e2e-tool-${randomUUID()}` }),
      { stopReason: "toolUse" },
    );
  };
  const speaking = (tokensPerSecond: number) => {
    const faux = ai.fauxProvider({
      tokensPerSecond,
      tokenSize: { min: 1, max: 2 },
      models: [{ id: "faux-1", input: ["text", "image"] }],
    });
    const refill = () => faux.setResponses(Array.from({ length: 500 }, () => respond));
    refill();
    setInterval(refill, 600_000).unref();
    return faux;
  };
  const answers = speaking(answerTokensPerSecond);
  const toolCalls = speaking(AT_ONCE);
  const streamsFor = (context: unknown) => (nextToolCall(context) ? toolCalls : answers).provider;
  const provider: FauxStreams = {
    ...answers.provider,
    stream: (model, context, options) => streamsFor(context).stream(model, context, options),
    streamSimple: (model, context, options) =>
      streamsFor(context).streamSimple(model, context, options),
  };
  const runtime = await ModelRuntime.create({
    credentials: new ai.InMemoryCredentialStore() as never,
    refreshOnCreate: false,
    modelsPath: null,
  });
  runtime.registerNativeProvider(provider as never);
  const descriptor = {
    ref: E2E_MODEL_REF,
    provider: "faux",
    model: "faux-1",
    version: "1.0.0-ios-e2e",
    routingClass: "local",
    priority: 1,
    disclosure: "local_only",
    capabilities: ["text", "tool_calling"],
    secretRequirement: null,
    pricing: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    estimatedCostMicros: 1,
  };
  const models: PiModelBindingPort = {
    resolve: async (ref) => {
      if (ref !== descriptor.ref) throw new Error("IOS_E2E_UNKNOWN_MODEL");
      return {
        model: answers.getModel(),
        modelRuntime: runtime,
        descriptor,
        admissionCost: { pricing: descriptor.pricing, estimatedCostMicros: 1 },
      } as never;
    },
  };
  return { models, descriptor: descriptor as never };
}

function toolCallFor(owner: string): { name: string; input: Record<string, string> } | null {
  if (owner.startsWith(SPLIT_REQUEST))
    return {
      name: "subthread_open",
      input: {
        started_by: "owner",
        objective: owner,
        background: "端到端测试",
        done_when: "查到一家酒店的价格",
        avoid: "不预订",
        deliver: "一句话",
        matter: SPLIT_TITLE,
        title: SPLIT_TITLE,
        activity: SPLIT_ACTIVITY,
        activityIcon: "affiliate",
      },
    };
  if (owner.startsWith(TOOL_REQUEST))
    return {
      name: TOOL_NAME,
      input: { query: owner, activity: TOOL_ACTIVITY, activityIcon: "world-search" },
    };
  if (owner.startsWith(VAULT_REQUEST))
    return {
      name: TOOL_NAME,
      input: { query: owner, activity: VAULT_ACTIVITY, activityIcon: "credit-card" },
    };
  if (owner.startsWith(APPROVAL_REQUEST))
    return {
      name: APPROVAL_TOOL,
      input: { subject: owner, activity: "发邮件", activityIcon: "mail" },
    };
  if (owner.startsWith(BROWSE_REQUEST))
    return {
      name: BROWSE_TOOL,
      input: { query: owner, activity: BROWSE_ACTIVITY, activityIcon: "world" },
    };
  if (owner.startsWith(FILE_REQUEST))
    return {
      name: FILE_TOOL,
      input: {
        name: fileNameFor(owner),
        activity: WRITE_FILE_ACTIVITY,
        activityIcon: "file-pencil",
      },
    };
  if (owner.startsWith(DRAW_REQUEST))
    return {
      name: FILE_TOOL,
      input: {
        name: drawingNameFor(owner),
        activity: WRITE_FILE_ACTIVITY,
        activityIcon: "file-pencil",
      },
    };
  return null;
}

function errandTurn(
  owner: string,
  results: readonly { readonly isError?: boolean; readonly content?: unknown }[],
): { say: string; tell?: string; call?: { name: string; input: Record<string, string> } } {
  const look = (site: number) => ({
    name: TOOL_NAME,
    input: { query: `第 ${site} 个网站`, activity: TOOL_ACTIVITY, activityIcon: "world-search" },
  });
  const ask = (site: number) => ({
    name: APPROVAL_TOOL,
    input: { subject: `${owner} ${site}`, activity: "打开网站", activityIcon: "world" },
  });
  const silent = owner.includes(ERRAND_SILENT) || owner.includes(ERRAND_STUBBORN);
  const finished = results.filter(
    (result) => !result.isError && contentText(result.content) !== OWNER_TELL_DONE.text,
  );
  const done = finished.length;
  const last = results.at(-1);
  const reminded =
    owner.includes(ERRAND_SILENT) &&
    last?.isError === true &&
    contentText(last.content) === OWNER_TELL_FIRST.text;
  const tell = (...found: readonly string[]) => (reminded ? { tell: found.join("") } : {});
  const say = (...found: readonly string[]) => (silent ? "" : found.join(""));
  const [first, second, third] = ERRAND_FOUND;
  return (
    [
      { say: "", call: look(1) },
      { say: "", call: look(2) },
      { say: say(first, second), ...tell(first, second), call: ask(3) },
      { say: say(third), ...tell(third), call: ask(4) },
    ][done] ?? { say: ERRAND_DONE }
  );
}

function stepResultsSinceOwner(context: unknown) {
  return toolResultsSinceOwner(context).filter(
    ({ content }) => contentText(content) !== OWNER_TELL_FIRST.text,
  );
}

function toolResultsSinceOwner(context: unknown) {
  const messages =
    (
      context as {
        messages?: readonly { role?: string; isError?: boolean; content?: unknown }[];
      }
    ).messages ?? [];
  const owner = messages.map((message) => message.role).lastIndexOf("user");
  return messages.slice(owner + 1).filter((message) => message.role === "toolResult");
}

function contentText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((part) => (part && typeof part === "object" && "text" in part ? String(part.text) : ""))
    .join("");
}

interface ScriptedCall {
  readonly name: string;
  readonly input: Record<string, unknown>;
  readonly mayBeRefused?: boolean;
  readonly after?: () => Promise<void>;
}

function handOverCalls(owner: string, results: readonly { content?: unknown }[]): ScriptedCall[] {
  if (owner.startsWith(HAND_OVER_REQUEST)) {
    const open = {
      name: BROWSER_TOOL,
      input: { action: "open", url: HAND_OVER_PAGE_URL },
    };
    const opened = results[0]?.content;
    if (opened === undefined) return [open];
    const spot = refOf(contentText(opened), /^slider /u);
    return [
      open,
      {
        name: BROWSER_TOOL,
        input: {
          action: "hand_over",
          reason: handOverReason(owner),
          ...(spot ? { ref: spot } : {}),
        },
      },
    ];
  }
  if (owner.startsWith(CART_REQUEST))
    return [
      { name: BROWSER_TOOL, input: { action: "open", url: CART_PAGE_URL } },
      {
        name: BROWSER_TOOL,
        input: { action: "hand_over", reason: handOverReason(owner), card: CART_CARD },
      },
    ];
  if (owner.startsWith(SEARCH_REQUEST)) return searchCalls(results);
  if (owner.startsWith(BOOK_REQUEST)) return bookingCalls(results, BOOK_CARD);
  if (owner.startsWith(REBOOK_REQUEST)) return bookingCalls(results, REBOOK_CARD);
  if (owner.startsWith(FILL_REQUEST)) return fillCalls(results);
  if (owner.startsWith(PAY_REQUEST)) return payCalls(results);
  if (owner.startsWith(SIGN_UP_REQUEST)) return signUpCalls(owner, results);
  if (!owner.startsWith(APP_SIGN_IN_REQUEST)) return [];
  const open = {
    name: BROWSER_TOOL,
    input: { action: "open", url: `${APP_SIGN_IN_SITE}/login` },
  };
  const page = loginPage(contentText(results[0]?.content));
  if (!page) return [open];
  appSignInLogin = page.login;
  const { username, password } = page;
  return [
    open,
    {
      name: BROWSER_TOOL,
      input: {
        action: "hand_over",
        reason: handOverReason(owner),
        fields: { username, password },
      },
    },
  ];
}

function refOf(result: string, pattern: RegExp): string | null {
  let text = "";
  try {
    text = String((JSON.parse(result) as { text?: unknown }).text ?? "");
  } catch {
    return null;
  }
  for (const match of text.matchAll(/\[(e\d+) ([^\]]*)\]/gu))
    if (pattern.test(match[2] ?? "")) return match[1] as string;
  return null;
}

function searchCalls(results: readonly { content?: unknown }[]): ScriptedCall[] {
  const open = { name: BROWSER_TOOL, input: { action: "open", url: SEARCH_PAGE_URL } };
  const page = contentText(results[0]?.content);
  const box = refOf(page, /^textbox "搜索词"/u);
  const button = refOf(page, /^button "搜索"/u);
  if (!box || !button) return [open];
  return [
    open,
    { name: BROWSER_TOOL, input: { action: "type", ref: box, text: SEARCH_WORD } },
    { name: BROWSER_TOOL, input: { action: "click", ref: button } },
  ];
}

function bookingCalls(
  results: readonly { content?: unknown }[],
  card: typeof BOOK_CARD,
): ScriptedCall[] {
  const open = { name: BROWSER_TOOL, input: { action: "open", url: BOOK_PAGE_URL } };
  const page = contentText(results[0]?.content);
  const name = refOf(page, /^textbox "姓名"/u);
  const phone = refOf(page, /^textbox "电话"/u);
  const button = refOf(page, /^button "预约"/u);
  if (!name || !phone || !button) return [open];
  const entries = [
    { ref: name, text: BOOK_NAME },
    { ref: phone, text: BOOK_PHONE },
  ];
  return [
    open,
    {
      name: BROWSER_TOOL,
      input: { action: "submit", entries, ref: button, card },
    },
  ];
}

function payCalls(results: readonly { content?: unknown }[]): ScriptedCall[] {
  const open = { name: BROWSER_TOOL, input: { action: "open", url: SHOP_URL } };
  const button = refOf(contentText(results[0]?.content), /^button "?注文を確定する/u);
  if (!button) return [open];
  return [
    open,
    {
      name: BROWSER_TOOL,
      input: {
        action: "pay",
        ref: button,
        purchase: SHOP_PURCHASE,
        terms: `${SHOP_URL}terms`,
      },
    },
    {
      name: BROWSER_TOOL,
      input: {
        action: "check_payment",
        order: { number: SHOP_ORDER, total: `お支払い ${SHOP_TOTAL}` },
      },
    },
  ];
}

function fillCalls(results: readonly { content?: unknown }[]): ScriptedCall[] {
  const open = { name: BROWSER_TOOL, input: { action: "open", url: FILL_PAGE_URL } };
  const box = refOf(contentText(results[0]?.content), /^textbox "邮箱"/u);
  if (!box) return [open];
  return [
    open,
    {
      name: BROWSER_TOOL,
      input: { action: "type", ref: box, text: OWNER_EMAIL },
      mayBeRefused: true,
    },
    {
      name: BROWSER_TOOL,
      input: { action: "fill", entries: [{ ref: box, text: OWNER_EMAIL }], card: FILL_CARD },
    },
  ];
}

let signUpAsked: string | null = null;
let signUpMail = "";

function signUpCalls(owner: string, results: readonly { content?: unknown }[]): ScriptedCall[] {
  signUpAsked = owner;
  const open = {
    name: BROWSER_TOOL,
    input: { action: "open", account: "himawari", url: `${SIGN_UP_SITE}/signup` },
  };
  const page = contentText(results[0]?.content);
  const ref = (pattern: RegExp) => refOf(page, pattern);
  if (!page) return [open];
  return [
    open,
    {
      name: BROWSER_TOOL,
      input: {
        action: "sign_up",
        ref: ref(/^button "Sign up"/u),
        fields: {
          username: ref(/^textbox "Email"/u),
          password: ref(/^textbox "Password"/u),
          password_again: ref(/^textbox "Retype Password"/u),
        },
        entries: [{ ref: ref(/^checkbox "I have read/u), checked: true }],
        accepts: [ref(/^link "T&C's"/u)],
        card: SIGN_UP_CARD,
      },
    },
  ];
}

function signUpFinish(
  results: readonly { content?: unknown; isError?: boolean }[],
): ScriptedCall | null {
  if (results.some(({ isError }) => isError)) return null;
  if (results.length === 0) return { name: BROWSER_TOOL, input: { action: "read" } };
  const box = refOf(contentText(results[0]?.content), /^textbox "Verification code"/u);
  return results.length === 1 && box
    ? {
        name: BROWSER_TOOL,
        input: { action: "mail_code", mail: signUpMail, number: 1, ref: box, submit: true },
      }
    : null;
}

let appSignInLogin: { username: string; password: string } | null = null;
let macChromeStopReleased = false;
const macChromeStopWaiters: (() => void)[] = [];

function macChromeStopped(): Promise<void> {
  if (macChromeStopReleased) {
    macChromeStopReleased = false;
    return Promise.resolve();
  }
  return new Promise((resolve) => macChromeStopWaiters.push(resolve));
}

function releaseMacChromeStop() {
  const waiting = macChromeStopWaiters.splice(0);
  if (waiting.length === 0) macChromeStopReleased = true;
  for (const resolve of waiting) resolve();
}

function refusingSiteCalls(
  moved: MacChromeEvent | null,
  owner: string,
  results: readonly { content?: unknown }[],
): ScriptedCall[] {
  const onMac = (purpose: string) => ({
    name: BROWSER_TOOL,
    input: {
      action: "open",
      where: "mac",
      because: "refused",
      purpose: purpose.slice(0, MAC_TASK_CHARACTERS),
      url: REFUSING_PAGE_URL,
    },
  });
  if (moved)
    return moved.said === "back"
      ? [onMac(moved.task), { name: OWED_UPDATE_TOOL, input: { item: moved.item, status: "done" } }]
      : [];
  const open = { name: BROWSER_TOOL, input: { action: "open", url: REFUSING_PAGE_URL } };
  const refused = contentText(results[0]?.content).includes("Access Denied");
  return refused || sparedAsRefusedLately(results[0]) ? [open, onMac(owner)] : [open];
}

const sparedAsRefusedLately = (result: { content?: unknown } | undefined): boolean =>
  contentText(result?.content).includes(TOOL_RESULT_BROWSER_REFUSED_LATELY.text);

function macChromeCalls(owner: string, results: readonly { content?: unknown }[]): ScriptedCall[] {
  const open = {
    name: BROWSER_TOOL,
    input: {
      action: "open",
      where: "mac",
      because: "asked",
      purpose: owner.slice(0, MAC_TASK_CHARACTERS),
      url: `${APP_SIGN_IN_SITE}/login`,
    },
  };
  if (owner.startsWith(MAC_CHROME_STOP_REQUEST))
    return [
      open,
      {
        name: BROWSER_TOOL,
        input: { action: "read" },
        after: macChromeStopped,
      },
    ];
  if (!owner.startsWith(MAC_CHROME_REQUEST)) return [];
  const page = loginPage(contentText(results[0]?.content));
  if (!page) return [open];
  return [
    open,
    {
      name: BROWSER_TOOL,
      input: {
        action: "fill",
        entries: [{ ref: page.username, text: page.login.username }],
      },
    },
    {
      name: BROWSER_TOOL,
      input: { action: "type", ref: page.password, text: page.login.password },
    },
    { name: BROWSER_TOOL, input: { action: "press", key: "Enter" } },
    {
      name: BROWSER_TOOL,
      input: { action: "read", activity: MAC_CHROME_READ_ACTIVITY },
    },
    {
      name: BROWSER_TOOL,
      input: { action: "hand_over", reason: MAC_CHROME_SIGN_IN_REASON },
    },
  ];
}

function macChromeSummary(results: readonly { content?: unknown; isError?: boolean }[]): string {
  return results
    .map((result) => {
      const text = contentText(result.content);
      let parsed: Record<string, unknown> = {};
      try {
        parsed = JSON.parse(text) as Record<string, unknown>;
      } catch {
        return "unreadable";
      }
      if (result.isError) return `error=${String(parsed["errorCode"])}`;
      const page = parsed["page"] as { url?: string } | undefined;
      const url = page?.url ? new URL(page.url).pathname : "-";
      const hidden = String(parsed["text"] ?? "").includes("value hidden") ? "+hidden" : "";
      return `${String(parsed["where"] ?? "cloud")}:${String(parsed["outcome"] ?? url)}${hidden}`;
    })
    .join(" ");
}

function loginPage(result: string) {
  let text = "";
  try {
    text = String((JSON.parse(result) as { text?: unknown }).text ?? "");
  } catch {
    return null;
  }
  const [username, password] = [...text.matchAll(/\[(e\d+) textbox "[^"]*"/gu)].map(
    (match) => match[1] as string,
  );
  const published = /Enter (\S+) for the username and (\S+) for the password/u.exec(text);
  if (!username || !password || !published) return null;
  return {
    username,
    password,
    login: { username: published[1] as string, password: published[2] as string },
  };
}

function nextToolCall(context: unknown): ScriptedCall | null {
  const owner = lastOwnerText(context).trim();
  if (owner.startsWith(ERRAND_REQUEST)) return null;
  const results = stepResultsSinceOwner(context);
  if (WHAT_IS_THIS.test(owner))
    return results.length === 0 && needsToLook(context) ? { name: "view_look", input: {} } : null;
  const mac = macChromeCalls(owner, results);
  if (mac.length > 0)
    return results.some((result) => result.isError) ? null : (mac[results.length] ?? null);
  const moved = macChromeEvent(owner);
  if (moved || owner.startsWith(REFUSING_REQUEST))
    return results.some((result) => result.isError && !sparedAsRefusedLately(result))
      ? null
      : (refusingSiteCalls(moved, owner, results)[results.length] ?? null);
  const event = handOverEvent(owner) ?? signUpEvent(owner, signUpAsked);
  if (event?.answered === "handed_back" && event.asked === signUpAsked)
    return signUpFinish(results);
  if (event)
    return event.answered === "handed_back" && results.length === 0
      ? { name: BROWSER_TOOL, input: { action: "read" } }
      : null;
  if (lateAccessSaid(owner) !== undefined) return null;
  const onDevice = accessCall(owner);
  if (onDevice) return results.length === 0 ? onDevice : null;
  const steps = handOverCalls(owner, results);
  if (steps.length > 0)
    return results.some((result, at) => result.isError && !steps[at]?.mayBeRefused)
      ? null
      : (steps[results.length] ?? null);
  return toolOutcomeSinceOwner(context) === "none" ? toolCallFor(owner) : null;
}

function finalAnswer(context: unknown): string {
  const owner = lastOwnerText(context).trim();
  const results = stepResultsSinceOwner(context);
  if (WHAT_IS_THIS.test(owner))
    return answerFromPicture(context, contentText(results.at(-1)?.content));
  const moved = macChromeEvent(owner);
  if (moved) return macChromeEventAnswer(moved, contentText(results[0]?.content));
  if (owner.startsWith(REFUSING_REQUEST))
    return refusingSiteAnswer(owner, contentText(results.at(-1)?.content));
  if (macChromeCalls(owner, results).length > 0)
    return `${ANSWER_OPENING}“${owner}”。${MAC_CHROME_DONE}${macChromeSummary(results)}${ANSWER_ENDING}`;
  const event = handOverEvent(owner) ?? signUpEvent(owner, signUpAsked);
  if (event)
    return handOverEventAnswer(
      event,
      contentText((event.asked === signUpAsked ? results.at(-1) : results[0])?.content),
    );
  const late = lateAccessSaid(owner);
  if (late !== undefined) return late;
  const asked = accessSaid(owner, contentText(results.at(-1)?.content) || "{}");
  if (asked !== undefined) return `${ANSWER_OPENING}“${owner}”。${asked}${ANSWER_ENDING}`;
  const tool = toolOutcomeSinceOwner(context);
  if (owner.startsWith(DRAW_REQUEST) && tool === "succeeded")
    return `${ANSWER_OPENING}“${owner}”。\n\n![${DRAWN_CAPTION}](notes/${drawingNameFor(owner)})\n\n${ANSWER_ENDING}（${owner}）`;
  return handOverCalls(owner, results).length > 0
    ? e2eAnswer(owner, tool, contentText(results.at(-1)?.content))
    : e2eAnswer(owner, tool);
}

function toolOutcomeSinceOwner(context: unknown): ToolOutcome {
  const messages =
    (context as { messages?: readonly { role?: string; isError?: boolean }[] }).messages ?? [];
  const owner = messages.map((message) => message.role).lastIndexOf("user");
  const result = messages.slice(owner + 1).findLast((message) => message.role === "toolResult");
  if (!result) return "none";
  return result.isError ? "failed" : "succeeded";
}

export function lastOwnerText(context: unknown): string {
  const messages = (context as { messages?: readonly { role?: string; content?: unknown }[] })
    .messages;
  const owner = [...(messages ?? [])].reverse().find((message) => message.role === "user");
  const content = owner?.content;
  const text =
    typeof content === "string"
      ? content
      : Array.isArray(content)
        ? content
            .map((part) =>
              part && typeof part === "object" && "text" in part ? String(part.text) : "",
            )
            .join("")
        : "";
  const spoken = [...text.matchAll(/<owner-message[^>]*>\n?([\s\S]*?)\n?<\/owner-message>/gu)].at(
    -1,
  );
  return spoken?.[1] ?? text;
}

class SwitchableFront {
  readonly #sockets = new Set<Socket>();
  #server: Server | undefined;
  #online = true;
  #peak = 0;

  readonly #port: number;
  readonly #target: number;
  readonly #tls: { key: Buffer; cert: Buffer };

  constructor(port: number, target: number, tls: { key: Buffer; cert: Buffer }) {
    this.#port = port;
    this.#target = target;
    this.#tls = tls;
  }

  get online() {
    return this.#online;
  }

  async start() {
    this.#online = true;
    const server = createTlsServer({ key: this.#tls.key, cert: this.#tls.cert }, (client) => {
      const upstream = connect(this.#target, "127.0.0.1");
      this.#sockets.add(client);
      this.#sockets.add(upstream);
      const forget = () => {
        this.#sockets.delete(client);
        this.#sockets.delete(upstream);
        client.destroy();
        upstream.destroy();
      };
      client.on("error", forget).on("close", forget);
      upstream.on("error", forget).on("close", forget);
      client.pipe(upstream).pipe(client);
      this.#notePeak();
    });
    const handshakeStage = new WeakMap<TLSSocket, string>();
    server.on("keylog", (line, socket) =>
      handshakeStage.set(socket, line.toString().split(" ")[0] ?? ""),
    );
    server.on("tlsClientError", (error, socket) =>
      note(
        `TLS_ERROR front ${error.message} stage=${handshakeStage.get(socket) ?? "no-client-hello"}`,
      ),
    );
    server.on("error", (error) => note(`FRONT_ERROR ${error.message}`));
    server.on("connection", (raw: Socket) => {
      this.#sockets.add(raw);
      raw.on("close", () => this.#sockets.delete(raw));
    });
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(this.#port, "127.0.0.1", () => resolve());
    });
    this.#server = server;
  }

  #notePeak() {
    if (this.#sockets.size <= this.#peak) return;
    this.#peak = this.#sockets.size;
    if (this.#peak % 20 === 0)
      note(`FRONT_PEAK sockets=${this.#peak} files=${readdirSync("/dev/fd").length}`);
  }

  async stop() {
    this.#online = false;
    const server = this.#server;
    this.#server = undefined;
    const open = this.#sockets.size;
    for (const socket of this.#sockets) socket.destroy();
    this.#sockets.clear();
    if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
    note(`FRONT_STOPPED sockets=${open}`);
  }
}

async function ownerMessages(h: Harness) {
  const threads = h.repository.threadRepository();
  const main = await threads.readMain(ownerId, agentId);
  if (!main) return [];
  const messages =
    (
      await threads.readDetailSnapshot({
        ownerId,
        agentId,
        threadId: main,
        afterSequence: 0,
        limit: 1000,
      })
    )?.messages ?? [];
  return Promise.all(
    messages.map(async (message) => ({
      role: message.role,
      status: message.status,
      text: message.contentRef ? ((await h.readText(message.contentRef)) ?? "") : "",
    })),
  );
}

async function tracesOf(
  h: Harness,
  root: string,
  modelSaw: ReadonlySet<string>,
  text: string,
): Promise<readonly string[]> {
  const places: string[] = [];
  if ([...modelSaw].some((sent) => sent.includes(text))) places.push("model");
  const database = openQualifiedDatabase(path.join(h.stateRoot, "product.sqlite"));
  const refs = database
    .prepare("SELECT ref FROM payloads WHERE encryption_algorithm IS NOT NULL")
    .all() as { ref: string }[];
  database.close();
  const store = h.repository.payloadStore(ownerId, agentId);
  for (const { ref } of refs) {
    const payload = await store.get(ref);
    if (!payload) continue;
    const plain = await h.protector.unprotect({ ownerId, agentId, payload });
    if (Buffer.from(plain).includes(text)) places.push(`payload:${ref}`);
  }
  for (const directory of new Set([root, h.stateRoot]))
    for (const entry of await readdir(directory, { recursive: true, withFileTypes: true })) {
      if (!entry.isFile()) continue;
      const file = path.join(entry.parentPath, entry.name);
      const bytes = await readFile(file).catch(() => Buffer.alloc(0));
      if (bytes.includes(text)) places.push(`file:${path.relative(directory, file)}`);
    }
  return places;
}

function seedText(index: number): string {
  const kind = index % 8;
  const label = `seed ${index}`;
  if (kind === 0) return `${label} 在吗`;
  if (kind === 1) return `${label} ${"这是一段比较长的回答，说明了做法和原因。".repeat(12)}`;
  if (kind === 2)
    return `${label}\n\n- 第一点：${"内容".repeat(20)}\n- 第二点：${"内容".repeat(30)}\n- 第三点：${"内容".repeat(10)}`;
  if (kind === 3)
    return `${label}\n\n| 名称 | 数量 | 说明 |\n| --- | --- | --- |\n| 向日葵 | 3 | ${"很长的说明".repeat(8)} |\n| 玫瑰 | 5 | 短 |`;
  if (kind === 4)
    return `${label}\n\n\`\`\`swift\nlet value = ${index}\nprint(value)\n\`\`\`\n\n再加一行文字 \`inline\` 代码。`;
  if (kind === 5) return `${label} ${"English words and 中文混排 ".repeat(25)}`;
  if (kind === 6)
    return `${label}\n\n1. 步骤一 ${"文".repeat(40)}\n2. 步骤二\n3. 步骤三 ${"文".repeat(60)}`;
  return `${label} 好的`;
}

export async function seedMainThread(
  h: Harness,
  stateRoot: string,
  count: number,
  answerClassification: "private" | "sensitive" = "private",
): Promise<number> {
  const threads = h.repository.threadRepository();
  if (!(await threads.readMain(ownerId, agentId))) {
    await h.threadGateway.request(
      h.webAuthentication,
      threadGatewayMessageSchema.parse({
        schemaVersion: "gateway.thread.v3",
        kind: "query",
        type: "thread.main",
        messageId: "message:seed-main",
        correlationId: "correlation:seed-main",
        causationId: null,
        scope: { ownerId, agentId },
        authority,
        actor: { actorType: "owner", actorId: ownerId },
        payload: {},
      }) as ThreadGatewayRequestMessage,
    );
  }
  const main = await threads.readMain(ownerId, agentId);
  if (!main) throw new Error("SEED_NO_MAIN_THREAD");
  return seedThread(h, stateRoot, main, { count, textOf: seedText, answerClassification });
}

export async function seedEarlierConversation(
  h: Harness,
  stateRoot: string,
  lines: readonly string[],
  endedAt: Date,
): Promise<number> {
  const threadId = createThreadId(`thread-earlier-${randomUUID()}`);
  await new ThreadCommandService({
    repository: h.repository.threadRepository(),
    clock: h.clock,
    authority: () => authority,
  }).create({
    ownerId,
    agentId,
    threadId,
    idempotencyKey: `seed:${threadId}`,
    resultRef: await protectPayload(h, `seed-result:${threadId}`, "seeded"),
  });
  return seedThread(h, stateRoot, threadId, {
    count: lines.length,
    textOf: (sequence) => lines[sequence - 1] ?? "",
    endedAt,
  });
}

async function seedThread(
  h: Harness,
  stateRoot: string,
  main: string,
  {
    count,
    textOf,
    answerClassification = "private",
    endedAt = new Date(),
  }: {
    readonly count: number;
    readonly textOf: (sequence: number) => string;
    readonly answerClassification?: "private" | "sensitive";
    readonly endedAt?: Date;
  },
): Promise<number> {
  const database = openQualifiedDatabase(path.join(stateRoot, "product.sqlite"));
  try {
    const last = database
      .prepare("SELECT COALESCE(MAX(sequence), 0) AS last FROM thread_messages WHERE thread_id = ?")
      .get(main) as { last: number };
    const insert = database.prepare(
      `INSERT INTO thread_messages (
        id, owner_id, agent_id, thread_id, revision, sequence, role,
        content_ref, classification, committed_at, turn_id, run_id, message_status
      ) VALUES (?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, 'committed')`,
    );
    const insertTrigger = database.prepare(
      `INSERT INTO triggers (
        id, owner_id, agent_id, thread_id, idempotency_key, source_type, source_id,
        payload_ref, source_proof_ref, occurred_at
      ) VALUES (?, ?, ?, ?, ?, 'user_message', ?, ?, 'ios-e2e-seed', ?)`,
    );
    const insertRun = database.prepare(
      `INSERT INTO runs (
        id, owner_id, agent_id, thread_id, session_id, trigger_id, revision, status,
        created_at, updated_at
      ) VALUES (?, ?, ?, ?, 'ios-e2e-seed', ?, 1, 'completed', ?, ?)`,
    );
    const insertTurn = database.prepare(
      `INSERT INTO turns (
        id, owner_id, agent_id, thread_id, session_id, run_id, turn_index, committed_at
      ) VALUES (?, ?, ?, ?, 'ios-e2e-seed', ?, ?, ?)`,
    );
    const payloads = h.repository.payloadStore(ownerId, agentId);
    const rows: {
      sequence: number;
      role: "owner" | "agent";
      ref: string;
      classification: string;
    }[] = [];
    for (let offset = 1; offset <= count; offset += 1) {
      const sequence = last.last + offset;
      const role = sequence % 2 === 1 ? "owner" : "agent";
      const classification = role === "agent" ? answerClassification : "private";
      const key = `seed:${main}:${sequence}`;
      if (classification === "private") {
        rows.push({
          sequence,
          role,
          classification,
          ref: await protectPayload(h, key, textOf(sequence)),
        });
        continue;
      }
      const payload = await h.protector.protect({
        ownerId,
        agentId,
        ref: key,
        dataClassification: legacyClassification(classification),
        contentType: "text/plain",
        plaintext: new TextEncoder().encode(textOf(sequence)),
        createdAt: h.clock.now(),
      });
      await payloads.put(payload);
      rows.push({ sequence, role, classification, ref: payload.ref });
    }
    database.transaction(() => {
      let round = "";
      for (const { sequence, role, ref, classification } of rows) {
        const messageId = `seed-${main}-${sequence}`;
        const committedAt = new Date(
          endedAt.getTime() - (last.last + count - sequence) * 1000,
        ).toISOString();
        if (role === "owner" || !round) {
          round = messageId;
          const [trigger, run, turn] = ["trigger", "run", "turn"].map((kind) => `${kind}:${round}`);
          insertTrigger.run(
            trigger,
            ownerId,
            agentId,
            main,
            messageId,
            messageId,
            ref,
            committedAt,
          );
          insertRun.run(run, ownerId, agentId, main, trigger, committedAt, committedAt);
          insertTurn.run(turn, ownerId, agentId, main, run, sequence, committedAt);
        }
        insert.run(
          messageId,
          ownerId,
          agentId,
          main,
          sequence,
          role,
          ref,
          classification,
          committedAt,
          `turn:${round}`,
          `run:${round}`,
        );
      }
      database
        .prepare("UPDATE threads SET message_watermark = ? WHERE id = ?")
        .run(last.last + count, main);
    })();
    return last.last + count;
  } finally {
    database.close();
  }
}

export async function startE2eBackend(
  options: { log?: boolean; answerTokensPerSecond?: number; embeddingState?: string } = {},
): Promise<E2eBackend> {
  logging = options.log ?? false;
  const root = await mkdtemp(path.join(tmpdir(), "himawari-ios-e2e-"));
  const tls = await certificates(root);
  const frontPort = await ownPort();
  const appPort = await ownPort();
  const controlPort = await ownPort();
  const origin = `https://localhost:${frontPort}`;
  const clock = new LiveClock();
  const live = new ExecutionLiveFeed();
  let left: LeftHandOvers | undefined;
  let handOvers: ProductionBrowserHandOvers | undefined;
  let stoppable: ReturnType<typeof createProductionRunComposition> | undefined;
  let waitingCards: (WaitingCardScope & { sources: RunExecutionSourcePort }) | undefined;
  const stopRun: CancelRun = async (input) => {
    if (!stoppable) throw new Error("RUN_COORDINATOR_UNAVAILABLE");
    if (await stoppable.background?.cancel(input.runId)) return;
    await stoppable.coordinator.cancel({
      ownerId,
      agentId,
      runId: input.runId,
      authority: authorityLease,
      command: input.command,
      reasonCode: "OWNER_REQUESTED_STOP",
    });
  };
  const waiting: LeftHandOvers["waiting"] = async (threadId) =>
    (await left?.waiting(threadId)) ?? [];
  let screens: Pick<OwnerScreenBook, "current"> | undefined;
  let ownMailbox: ProductionOwnMailbox | undefined;
  let vault: VaultService | undefined;
  const purchases = purchaseRecords({
    configuration: { ownerId, agentId },
    state: {
      readScopedState: (...scope) => h.repository.readScopedState(...scope),
      commitStateAndEvents: (commit) => h.repository.commitStateAndEvents(commit),
    },
    authority: () => authorityLease as never,
    clock,
  });
  let owedThings: ProductionOwed | undefined;
  let macCards: MacChromeCards | undefined;
  const browser = await startE2eBrowser(
    clock,
    {
      waiting,
      waitingForMac: async (threadId) => (await left?.waitingForMac(threadId)) ?? [],
    },
    purchases,
    async (replaced) => {
      if (!waitingCards) throw new Error("WAITING_CARDS_UNAVAILABLE");
      return replaceWaitingCard({ ...waitingCards, cancelRun: stopRun }, replaced);
    },
    { current: () => screens?.current() },
    { again: async (approvalId) => owedThings?.again(approvalId) },
    {
      mailbox: () => ownMailbox,
      deliver: async (to, raw) => {
        await ownMailbox?.accept({ to, raw });
        signUpMail = (await ownMailbox?.listed("received", null, 1))?.mails[0]?.id ?? "";
      },
      vault: () => {
        if (!vault) throw new Error("VAULT_UNAVAILABLE");
        return vault;
      },
    },
  );
  let subthreads: ProductionSubthreads | undefined;
  let memories: E2eMemories | undefined;
  const staged = new StagedCalls(root, note);
  const h = await harness({
    voice: (parts) => staged.voice(parts, origin, live, () => stoppable?.loop.wakeup()),
    backgroundWork: ({ repository, protector, commands }) => {
      const now = () => clock.now();
      const runSources = repository.runExecutionSource(ownerId, agentId);
      const store = repository.subthreads();
      const payloads = repository.payloadStore(ownerId, agentId);
      const tasks: ProductionThreadTasks = new ProductionThreadTasks({
        ownerId,
        agentId,
        store,
        payloads,
        protector,
        clock: { now },
        conversation: (runId) => opened.conversation(runId),
      });
      const opened: ProductionSubthreads = new ProductionSubthreads({
        ownerId,
        agentId,
        timeZone: fixedTimeZone("Asia/Tokyo"),
        mainThread: {
          read: () => repository.threadRepository().readMain(ownerId, agentId),
        },
        threads: repository.threadRepository(),
        commands,
        store,
        tasks,
        externalContent: new ContextExternalContent({
          configuration: { ownerId, agentId },
          state: repository,
          source: runSources,
          authority: () => ({ leaseId: authorityLease.leaseId, fencingToken: 1 }),
          clock: { now },
        }),
        threadOf: async (runId) => (await runSources.read(runId as never))?.threadId,
        payloads,
        protector,
        clock: { now },
      });
      const inbox = new ProductionInbox({
        scope: { ownerId, agentId },
        store: repository.inbox(),
        payloads,
        protector,
        clock: { now },
      });
      opened.registerSources(inbox.sources);
      opened.attach({ inbox });
      subthreads = opened;
      return {
        read: () => opened.backgroundWork(),
        roundsInBackground: () => opened.roundsInBackground(),
        taskTree: (runId) => opened.taskTree(runId),
        rounds: (runIds) => opened.rounds(runIds),
      };
    },
    origin,
    clock,
    live,
    browserComputers: browser.live,
    browserOpeningAgain: (left) => browser.tools.openingAgain(left),
    browserTools: browser.tools,
    macChrome: browser.macChrome,
    browserOnMac: (session) => browser.tools.onMac(session),
    browserShownSession: (threadId) => browser.tools.shownSession(threadId),
    mainThread: true,
    memoryControl: (parts) => {
      memories = new E2eMemories(parts);
      return memories.control;
    },
    actionControl: ({ repository }) => {
      const scope = { ownerId, agentId };
      const ledger = repository.actionLedger();
      return new ProductionActionControl({
        scope,
        ledger,
        undo: new ActionUndoService({
          scope,
          ledger,
          handlers: new Map(),
          output: async () => undefined,
          clock,
        }),
        hold: ownerActionHold({
          state: repository,
          configuration: scope,
          authority: () => authorityLease,
          clock,
        }),
        threadTitle: async () => null,
        clock,
      });
    },
    chatAttachments: { images: true },
    chatFiles: ({ repository, protector, admission, stateRoot, now }) =>
      productionChatFiles({
        stateRoot,
        ownerId,
        agentId,
        threads: repository.threadRepository(),
        payloads: repository.payloadStore(ownerId, agentId),
        protector,
        admission,
        grant: async () => null,
        contextWindow: 1_000_000,
        now,
      }),
    messageFiles: ({ repository }) =>
      threadMessageFilesReader(repository.threadArtifacts(), repository.threadRepository()),
    files: ({ repository, protector }) =>
      new BrowserThreadFiles({
        ownerId,
        agentId,
        store: repository.threadArtifacts(),
        payloads: () => repository.payloadStore(ownerId, agentId),
        protector,
      }),
    onApprovalResolved: async (approval) => {
      if (await handOvers?.answered(approval)) return;
      await macCards?.answered(approval);
    },
    cancelRun: async (input) => {
      if (!waitingCards) throw new Error("WAITING_CARDS_UNAVAILABLE");
      await cancellingWithCards(waitingCards, stopRun)(input);
    },
    beforeReady: (app) => {
      app.addHook("onRequest", async (request) => {
        if (request.url.includes("-stream")) note(`STREAM_OPEN ${request.url.split("?")[0]}`);
        if (request.url.startsWith("/api/device/v1/browser/"))
          note(`REQUEST_START ${request.method} ${request.url.split("?")[0]}`);
      });
      app.addHook("onRequestAbort", async (request) => {
        if (request.url.startsWith("/api/device/"))
          note(`REQUEST_ABORTED ${request.method} ${request.url.split("?")[0]}`);
      });
      app.addHook("onResponse", async (request, reply) => {
        if (!request.url.startsWith("/api/device/")) return;
        const type = gatewayType(request.body);
        note(`REQUEST ${request.method} ${request.url.split("?")[0]}${type} ${reply.statusCode}`);
      });
    },
  });
  screens = h.screens;
  vault = h.vault;
  ownMailbox = new ProductionOwnMailbox({
    scope: { ownerId, agentId },
    address: { name: "himawari", domain: "mail.example" },
    store: h.repository.ownMailbox(),
    payloads: h.repository.payloadStore(ownerId, agentId),
    protector: h.protector,
    clock: { now: () => clock.now() },
    newId: () => randomUUID(),
    randomName: () => `h${randomBytes(6).toString("hex")}`,
    timeZone: fixedTimeZone("Asia/Tokyo"),
    ownerAddresses: async () => [],
  });
  await ownMailbox.prepare();
  staged.attach(h);
  const arrivals = new Map<string, { text: string; steps: { at: number; length: number }[] }>();
  live.subscribe((event) => {
    if (event.kind !== "text") return;
    note(`LIVE_TEXT ${event.runId} +${event.text.length}`);
    const run = arrivals.get(event.runId) ?? { text: "", steps: [] };
    run.text += event.text;
    run.steps.push({ at: Date.now(), length: run.text.length });
    arrivals.set(event.runId, run);
  });
  h.configuration.current = {
    ...h.configuration.current,
    heartbeatSeconds: 15,
    limits: { ...h.configuration.current.limits, "device.upload.file_bytes": E2E_FILE_BYTES },
  };
  await h.app.listen({ host: "127.0.0.1", port: appPort });
  const payloads = h.repository.payloadStore(ownerId, agentId);
  await payloads.put(
    await h.protector.protect({
      ownerId,
      agentId,
      ref: SYSTEM_REF,
      dataClassification: "private",
      contentType: "text/plain",
      plaintext: new TextEncoder().encode("你是 Himawari。"),
      createdAt: clock.now(),
    }),
  );
  let lastRequest: readonly string[] = [];
  const modelSaw = new Set<string>();
  const model = await fauxModel(
    options.answerTokensPerSecond ?? ANSWER_TOKENS_PER_SECOND,
    (context) => {
      const { messages = [], ...rest } = context as {
        messages?: readonly { content?: unknown }[];
      };
      for (const part of [...messages, rest]) modelSaw.add(JSON.stringify(part));
      lastRequest = messages.map((message) => contentText(message.content));
    },
  );
  const real = options.embeddingState
    ? await realModels(h, {
        embeddingState: options.embeddingState,
        now: () => clock.now(),
        note,
      })
    : undefined;
  if (real)
    await payloads.put(
      await h.protector.protect({
        ownerId,
        agentId,
        ref: REAL_SYSTEM_REF,
        dataClassification: "private",
        contentType: "text/plain",
        plaintext: new TextEncoder().encode(real.instruction),
        createdAt: clock.now(),
      }),
    );
  const adapters = createReferenceAdapterSet({ clock });
  const stateDirectory = path.join(root, "pi");
  await mkdir(stateDirectory, { recursive: true });
  const failures: unknown[] = [];
  const ids = { next: (namespace: string) => `${namespace}:${randomUUID()}` };
  const workspace = path.join(root, "workspace");
  await mkdir(workspace, { recursive: true });
  const owed = macWaitingThings(h, clock, browser.macChrome);
  owedThings = owed;
  const tools = e2eTools({
    h,
    owed,
    viewLook: staged.viewLook,
    clock,
    workspace,
    ids,
    browser,
    subthreads,
    markToolPlace: (mark) => runs.markToolPlace(mark),
  });
  const accounts = new RunAccountReader({
    ownerId,
    agentId,
    trace: h.repository.traceStore(),
    payloads,
    protector: h.protector,
  });
  const askedOfRun = ownerWordsDependencies({
    configuration: { ownerId, agentId } as never,
    threads: h.repository.threadRepository(),
    payloads,
    protector: h.protector,
  });
  const untoldResults = new ProductionUntoldResults({
    runs: h.repository.runExecutionSource(ownerId, agentId),
    account: (runId) => accounts.read(runId),
    asked: (run) => readRunRequest(askedOfRun, run),
    onFailure: (_runId, error) => failures.push(error),
  });
  const runs: ReturnType<typeof createProductionRunComposition> = createProductionRunComposition({
    timeZone: fixedTimeZone("UTC"),
    egress: testModelEgress(),
    configuration: {
      ownerId,
      agentId,
      concurrency: { totalRuns: 2, foregroundReserved: 1, perCategory: {} },
      deadlines: {
        runMs: 120_000,
        workerRequestMs: 10_000,
        providerRequestMs: 60_000,
      },
    },
    repository: h.repository,
    authority: {
      authorityFence: () => authority,
      authorityLease: () => authorityLease,
      assertActive: async () => undefined,
      isAccepting: () => true,
    },
    models: real?.models ?? model.models,
    modelRegistry: [real?.descriptor ?? model.descriptor],
    ...(real ? { recallPick: real.recallPick, conversationRecall: real.conversationRecall } : {}),
    protector: h.protector,
    memory: adapters.memory,
    tools: tools.port,
    live,
    calls: staged.calls,
    openingLine: new OpeningLine(live),
    policy: async () => ({
      modelRef: real?.descriptor.ref ?? E2E_MODEL_REF,
      systemInstructionRef: real ? REAL_SYSTEM_REF : SYSTEM_REF,
      policyVersion: "ios-e2e-policy",
      policies: [],
      capabilities: [],
      memoryLimit: 5,
    }),
    clock,
    ids,
    instanceId: "ios-e2e",
    cwd: stateDirectory,
    agentDir: path.join(stateDirectory, "agent"),
    onRunSettled: (runId, status) => browser.runSettled(runId, status),
    onRunFailed: (runId) => void untoldResults.failed(runId),
    onFailure: (failure) => {
      failures.push(failure);
      const reason = failure.error instanceof Error ? failure.error.message : "";
      process.stderr.write(`IOS_E2E_RUN_FAILURE ${JSON.stringify({ ...failure, reason })}\n`);
    },
    onModelStreamFailed: ({ runId }, { code, message }) =>
      note(`MODEL_FAILED run=${runId} code=${code} message=${message}`),
  });
  stoppable = runs;
  waitingCards = {
    ownerId,
    agentId,
    approvals: h.repository.authorizationStore(),
    sources: h.repository.runExecutionSource(ownerId, agentId),
    clock,
  };
  void runs.loop.start();
  const background = backgroundRuns(h, clock, browser.tools, () => runs.loop.wakeup());
  const sources = new InboxSourceRegistry();
  left = leftHandOvers({ ownerId, agentId, store: h.repository.authorizationStore() });
  const answeredHandOvers = new ProductionBrowserHandOvers({
    mainThread: {
      read: async () =>
        (await h.repository.threadRepository().readMain(ownerId, agentId)) ?? undefined,
    },
    openSubthread: async () => false,
    clearSite: (host) => browser.tools.clearKeptSite(host),
    stopAsking: (declined) => browser.tools.ownerDeclined(declined),
  });
  answeredHandOvers.registerSource(sources);
  const inbox: Parameters<ProductionBrowserHandOvers["attach"]>[0] = {
    submit: async ({ sourceKind, sourceRef, sourceVersion, summary }) => {
      const source = sources.get(sourceKind);
      if (!source) throw new Error("IOS_E2E_UNKNOWN_SOURCE");
      background.start(summary, source, { ref: sourceRef, version: sourceVersion });
      return { accepted: true, entryId: sourceRef, duplicate: false };
    },
  };
  answeredHandOvers.attach(inbox);
  tools.access.attach(sources, {
    inbox,
    mainThread: {
      read: async () =>
        (await h.repository.threadRepository().readMain(ownerId, agentId)) ?? undefined,
    },
  });
  untoldResults.registerSources(sources);
  await untoldResults.attach({
    inbox,
    mainThread: {
      read: async () =>
        (await h.repository.threadRepository().readMain(ownerId, agentId)) ?? undefined,
    },
  });
  handOvers = answeredHandOvers;
  const cards = new MacChromeCards({
    store: h.repository.authorizationStore(),
    waits: macChromeWaits(owed),
  });
  cards.registerSource(sources);
  cards.attach(inbox, {
    mainThread: {
      read: async () =>
        (await h.repository.threadRepository().readMain(ownerId, agentId)) ?? undefined,
    },
    openSubthread: async () => false,
  });
  macCards = cards;
  owed.attachResume((back) => cards.back(back));
  owed.attach(inbox);
  const watchingMac = setInterval(() => {
    owed.tick().catch((error: unknown) => failures.push(error));
  }, MAC_WATCH_MS);
  const ownersMac = new OwnersMac({
    origin,
    caPath: tls.caPath,
    pageProxy: browser.macPageProxy,
    setupCode: () => issueSetupCode(h),
    note,
  });
  const ownerNotices = new ProductionOwnerNotices({
    ownerId,
    agentId,
    stateRoot: h.stateRoot,
    threads: h.repository.threadRepository(),
    commands: new ThreadCommandService({
      repository: h.repository.threadRepository(),
      clock: h.clock,
      authority: () => authority,
    }),
    payloads: h.repository.payloadStore(ownerId, agentId),
    protector: h.protector,
    clock: h.clock,
    locale: async () => "zh-CN",
    timeZone: fixedTimeZone("Asia/Tokyo"),
    onUnreadable: (noticeId) => failures.push(new Error(`OWNER_NOTICE_UNREADABLE ${noticeId}`)),
    onFailure: (error) => failures.push(error),
  });
  const front = new SwitchableFront(frontPort, appPort, tls);
  await front.start();
  const control = createHttpServer((request, response) => {
    const reply = (status: number, body: unknown) => {
      response.writeHead(status, { "content-type": "application/json" });
      response.end(JSON.stringify(body));
    };
    const url = new URL(request.url ?? "/", "http://control");
    const route = `${request.method} ${url.pathname}${url.pathname === "/arrival" ? "" : url.search}`;
    if (route !== "GET /background" && !route.startsWith("GET /background?"))
      note(`CONTROL ${route}`);
    (async () => {
      if (route === "POST /setup-code") return reply(201, { code: await issueSetupCode(h) });
      if (route === "POST /offline") {
        await front.stop();
        return reply(200, { online: false });
      }
      if (route === "POST /online") {
        if (!front.online) await front.start();
        return reply(200, { online: true });
      }
      if (route === "GET /answers")
        return reply(200, {
          opening: ANSWER_OPENING,
          ending: ANSWER_ENDING,
          longRequest: LONG_REQUEST,
          longAnswerLines: LONG_ANSWER_LINES,
          stopRequest: STOP_REQUEST,
          toolRequest: TOOL_REQUEST,
          toolActivity: TOOL_ACTIVITY,
          splitRequest: SPLIT_REQUEST,
          splitActivity: SPLIT_ACTIVITY,
          splitTitle: SPLIT_TITLE,
          approvalRequest: APPROVAL_REQUEST,
          ...ACCESS_ANSWERS,
          sent: SENT,
          notSent: NOT_SENT,
          fileRequest: FILE_REQUEST,
          fileBody: FILE_BODY,
          drawRequest: DRAW_REQUEST,
          drawnCaption: DRAWN_CAPTION,
          browseRequest: BROWSE_REQUEST,
          browseActivity: BROWSE_ACTIVITY,
          handOverRequest: HAND_OVER_REQUEST,
          handedBack: HANDED_BACK,
          handOverDeclined: HAND_OVER_DECLINED,
          handOverLeft: HAND_OVER_LEFT,
          cartRequest: CART_REQUEST,
          cartTitle: CART_CARD.title,
          cartHost: CART_HOST,
          cartCleared: CART_CLEARED,
          bookingParty: BOOKING_PARTY,
          bookingDay: BOOKING_DAY,
          bookingQuestion: BOOKING_QUESTION,
          signedInHost: new URL(APP_SIGN_IN_SITE).hostname,
          appSignInRequest: APP_SIGN_IN_REQUEST,
          signedInFromApp: SIGNED_IN_FROM_APP,
          searchRequest: SEARCH_REQUEST,
          searchWord: SEARCH_WORD,
          searchDone: SEARCH_DONE,
          bookRequest: BOOK_REQUEST,
          bookCard: BOOK_CARD.title,
          bookAlso: BOOK_CARD.also[0],
          booked: `${BOOKED}booked ${BOOK_NAME} ${BOOK_PHONE}`,
          notBooked: NOT_BOOKED,
          submitBooking: BOOK_SUBMIT,
          keepBooking: BOOK_KEEP,
          payRequest: PAY_REQUEST,
          payCard: PAY_CARD,
          payConfirm: PAY_CONFIRM,
          payDecline: PAY_DECLINE,
          paid: PAID,
          notPaid: NOT_PAID,
          paidEntry: PAID_ENTRY,
          shopName: SHOP_NAME,
          shopTotal: SHOP_TOTAL,
          signUpRequest: SIGN_UP_REQUEST,
          signUpCard: SIGN_UP_CARD.title,
          signUpLeft: SIGN_UP_LEFT,
          signUpHost: SIGN_UP_SITE_HOST,
          signedUp: `${SIGNED_UP}${SIGN_UP_READY}`,
          fillRequest: FILL_REQUEST,
          filled: FILLED,
          notFilled: NOT_FILLED,
          refusingRequest: REFUSING_REQUEST,
          refusingSite: REFUSING_SITE,
          macAway: MAC_AWAY_SAID,
          macWaits: MAC_WAITS_SAID,
          macBack: MAC_BACK_SAID,
          macNotUsed: MAC_NOT_USED_SAID,
          seatsFound: SEATS_FOUND,
          nothingShown: NOTHING_SHOWN,
        });
      if (route === "POST /call/prepare") return reply(200, await staged.prepare());
      if (route === "GET /call") return reply(200, staged.told());
      if (request.method === "POST" && url.pathname === "/call/show")
        return reply(
          200,
          await staged.show(
            url.searchParams.get("where") ?? "",
            url.searchParams.get("picture") ?? "",
          ),
        );
      if (request.method === "POST" && url.pathname === "/call/say") {
        await staged.say(
          url.searchParams.get("question") ?? "",
          url.searchParams.get("answer") === "long",
        );
        return reply(200, { said: true });
      }
      if (route === "POST /mac-chrome/connect") {
        await ownersMac.connect();
        return reply(200, { connected: true });
      }
      if (route === "POST /mac-chrome/disconnect") {
        await ownersMac.disconnect();
        return reply(200, { connected: false });
      }
      if (route === "POST /mac-chrome-stop") {
        releaseMacChromeStop();
        return reply(200, { released: true });
      }
      if (route === "GET /app-sign-in")
        return appSignInLogin
          ? reply(200, appSignInLogin)
          : reply(404, { error: "login_page_not_opened" });
      if (request.method === "POST" && url.pathname === "/seed") {
        const count = Number(url.searchParams.get("count"));
        const answers = url.searchParams.get("answers") === "sensitive" ? "sensitive" : "private";
        return reply(200, {
          messages: await seedMainThread(h, h.stateRoot, count, answers),
        });
      }
      if (real && route === "POST /earlier") {
        const { lines, daysAgo } = JSON.parse(await bodyText(request)) as {
          lines: string[];
          daysAgo: number;
        };
        await seedEarlierConversation(
          h,
          h.stateRoot,
          lines,
          new Date(Date.now() - daysAgo * DAY_MS),
        );
        return reply(200, { indexed: await real.index() });
      }
      if (real && route === "GET /attached") return reply(200, { texts: real.attached() });
      if (route === "GET /last-request") return reply(200, { texts: lastRequest });
      if (request.method === "GET" && url.pathname === "/traces")
        return reply(200, {
          places: await tracesOf(h, root, modelSaw, url.searchParams.get("text") ?? ""),
        });
      if (route === "GET /server") return reply(200, { origin });
      if (route === "GET /arrival") {
        const at = arrivalTime(
          arrivals.values(),
          url.searchParams.get("text") ?? "",
          url.searchParams.get("edge") === "start" ? "start" : "end",
        );
        return at === null ? reply(404, { error: "not_arrived" }) : reply(200, { at });
      }
      if (memories && request.method === "POST" && url.pathname === "/memories")
        return reply(200, { memories: await memories.upTo(Number(url.searchParams.get("upTo"))) });
      if (request.method === "POST" && url.pathname === "/owner-name") {
        const {
          revision,
          updatedAt: _updatedAt,
          ...kept
        } = await h.repository.ownerPreferences().read({ ownerId, agentId });
        const saved = await h.repository.ownerPreferences().write({
          ...kept,
          ownerId,
          agentId,
          name: url.searchParams.get("name"),
          expectedRevision: revision,
          now: clock.now(),
        });
        return reply(200, { name: saved.name });
      }
      if (route === "POST /notice") {
        const words = {
          title: "备份可能恢复不出来",
          body: `用备份试着恢复，没有成功 ${randomUUID().slice(0, 6)}`,
        };
        const landing = await ownerNotices.keep({
          kind: "backup_alert",
          occurrence: words.body,
          at: clock.now(),
          words: () => words,
        });
        return reply(200, {
          body: words.body,
          push: JSON.stringify({
            himawari: { v: 1, kind: "backup_alert", landing, actions: [] },
          }),
        });
      }
      if (route === "POST /outage") {
        const words = SERVER_OUTAGE_TEXT["zh-CN"];
        const push = async (state: "down" | "up", said: OwnerNoticeWords) =>
          alertPayload(
            {
              kind: SERVER_OUTAGE_PUSH_KIND,
              collapseId: "server-outage",
              state,
              urgent: state === "down",
              reason: state === "down" ? "waiting_for_it" : "settled",
              words: () => said,
            },
            "zh-CN",
            await ownerNotices.keep({
              kind: SERVER_OUTAGE_PUSH_KIND,
              occurrence: `${state}:${randomUUID()}`,
              at: clock.now(),
              words: () => said,
            }),
          );
        return reply(200, {
          downTitle: words.downTitle,
          upTitle: words.upTitle,
          changes: JSON.stringify([
            {
              afterSeconds: 2,
              push: await push("down", { title: words.downTitle, body: words.downBody }),
            },
            {
              afterSeconds: 75,
              push: await push("up", { title: words.upTitle, body: words.upBody(12) }),
            },
          ]),
        });
      }
      if (route === "GET /look")
        return reply(200, {
          look: (await h.repository.ownerLooks().read({ ownerId, agentId })).lookId,
        });
      if (route === "GET /messages") return reply(200, { messages: await ownerMessages(h) });
      if (route === "GET /file-limit")
        return reply(200, { bytes: h.configuration.current.limits["device.upload.file_bytes"] });
      if (url.pathname === "/background") {
        const text = url.searchParams.get("text") ?? "";
        if (!text) return reply(400, { error: "text_required" });
        if (request.method === "POST") return reply(202, background.start(text));
        if (request.method === "GET") {
          const state = background.state(text);
          return state ? reply(200, state) : reply(404, { error: "not_started" });
        }
      }
      if (route === "GET /approvals")
        return reply(200, {
          approvals: (await h.repository.authorizationStore().listApprovals(ownerId, agentId)).map(
            (approval) => ({
              id: approval.id,
              runId: approval.runId,
              status: approval.status,
              byRule: approval.policyAuthorization !== undefined,
            }),
          ),
        });
      if (route === "GET /orders") return reply(200, { orders: browser.orders() });
      if (route === "GET /sign-ups") {
        const { joined, confirmed, sent } = browser.signUps();
        return reply(200, { joined, confirmed, codes: sent.map(({ code }) => code) });
      }
      if (route === "GET /files") return reply(200, { written: tools.written() });
      if (route === "GET /health")
        return reply(200, { online: front.online, failures: failures.length });
      return reply(404, { error: "not_found" });
    })().catch((error) => {
      note(`CONTROL_FAILED ${route} ${String(error)}`);
      if (!response.headersSent) reply(500, { error: String(error) });
    });
  });
  await new Promise<void>((resolve) => control.listen(controlPort, "127.0.0.1", () => resolve()));
  return {
    origin,
    controlOrigin: `http://127.0.0.1:${controlPort}`,
    caPath: tls.caPath,
    macPageProxy: browser.macPageProxy,
    close: async () => {
      clearInterval(watchingMac);
      await ownersMac.disconnect();
      await runs.loop.stop(5_000);
      await front.stop();
      await new Promise<void>((resolve) => control.close(() => resolve()));
      await h.app.close();
      await staged.close();
      await browser.close();
      await real?.close();
    },
  };
}

const MAC_WATCH_MS = 500;

function macWaitingThings(
  h: Harness,
  clock: LiveClock,
  macChrome: { connected(): boolean },
): ProductionOwed {
  return new ProductionOwed({
    ownerId,
    agentId,
    store: h.repository.owed(),
    abilities: new ProductionAbilities({
      ownerId,
      agentId,
      store: h.repository.owed(),
      sources: builtInAbilitySources({
        tools: async () => [],
        skills: async () => [],
        devices: async () => [],
        deviceActions: () => [],
        offered: async () => [],
        mailAccounts: async () => [],
        ownMailbox: () => undefined,
        settings: () => [],
        commands: async () => [],
        networkDomains: () => [],
        browserOnMac: () => macChrome.connected(),
        model: () => E2E_MODEL_REF,
      }),
      clock,
    }),
    payloads: h.repository.payloadStore(ownerId, agentId),
    protector: h.protector,
    clock,
    timeZone: fixedTimeZone("Asia/Tokyo"),
    mainThread: {
      read: async () =>
        (await h.repository.threadRepository().readMain(ownerId, agentId)) ?? undefined,
    },
    runs: new InboxRunRegistry(),
  });
}

const BACKGROUND_WAIT_MS = 200_000;
const BACKGROUND_SOURCE = {
  kind: "ios_e2e",
  describe: "端到端测试的后台事件",
  externalContent: false,
  fromOwner: false,
  priority: 0,
};

function backgroundRuns(
  h: Harness,
  clock: LiveClock,
  browser: Parameters<typeof handedBackTo>[1] & Parameters<typeof macBackTo>[1],
  wakeRuns: () => void,
) {
  const threads = h.repository.threadRepository();
  const commands = new ThreadCommandService({
    repository: threads,
    clock,
    authority: () => authority,
  });
  const mainThread = new ProductionMainThread({
    ownerId,
    agentId,
    threads,
    commands,
    payloads: h.repository.payloadStore(ownerId, agentId),
    protector: h.protector,
    clock,
  });
  const delivery = new ProductionInboxDelivery({
    changes: h.repository.storedChanges(),
    ownerId,
    agentId,
    mainThread,
    threads,
    commands,
    runs: h.repository.runLifecycle(ownerId, agentId, authority),
    ledger: h.repository.decisionLedger(),
    externalContent: h.externalContent,
    handedBack: handedBackTo(h.repository.authorizationStore(), browser),
    macBack: macBackTo(h.repository.authorizationStore(), browser),
    registry: new InboxRunRegistry(),
    searchTexts: new Map(),
    payloads: h.repository.payloadStore(ownerId, agentId),
    protector: h.protector,
    clock,
    checkpoints: h.repository.runCheckpointStore(ownerId, agentId, authority),
    wakeRuns,
  });
  type Entry = {
    result: InboxDeliveryResult | null;
    error: string | null;
    yields: number;
    busy: string[];
    startedAt: number;
    deliveringSince: number | null;
  };
  const started = new Map<string, Entry>();
  const busyRuns = async () =>
    (await threads.listRuns(ownerId, agentId, await mainThread.ensure()))
      .filter((run) => !["completed", "failed", "cancelled"].includes(run.status))
      .map((run) => `${run.runId}:${run.status}`);
  return {
    start(text: string, source = BACKGROUND_SOURCE, answered = { ref: "ios-e2e", version: "1" }) {
      if (started.has(text)) return { started: false };
      const entry: Entry = {
        result: null,
        error: null,
        yields: 0,
        busy: [],
        startedAt: Date.now(),
        deliveringSince: null,
      };
      started.set(text, entry);
      const now = clock.now();
      const eventId = `ios-e2e-inbox:${randomUUID()}`;
      const deliver = async () => {
        const deadline = Date.now() + BACKGROUND_WAIT_MS;
        while (Date.now() < deadline) {
          entry.deliveringSince = Date.now();
          const result = await delivery.deliver({
            threadId: null,
            fromOwner: source.fromOwner,
            noteRun: async () => undefined,
            signal: AbortSignal.timeout(BACKGROUND_WAIT_MS),
            events: [
              {
                entry: {
                  id: eventId,
                  sourceKind: source.kind,
                  sourceRef: answered.ref,
                  sourceVersion: answered.version,
                  externalContent: false,
                  fromOwner: source.fromOwner,
                  priority: source.priority,
                  threadId: null,
                  subthreadId: null,
                  summaryRef: null,
                  status: "running",
                  outcome: null,
                  reasonCode: null,
                  runId: null,
                  attempts: 0,
                  failures: 0,
                  notBefore: null,
                  createdAt: now,
                  updatedAt: now,
                },
                source,
                summary: text,
              },
            ],
          });
          entry.deliveringSince = null;
          if (result.status !== "yield") return result;
          entry.yields += 1;
          entry.busy = await busyRuns();
          if (entry.yields === 1 || entry.yields % 20 === 0)
            note(`BACKGROUND_YIELD yields=${entry.yields} busy=${entry.busy.join(",")}`);
          await new Promise((resolve) => setTimeout(resolve, 500));
        }
        throw new Error(`IOS_E2E_BACKGROUND_NEVER_RAN busy=${entry.busy.join(",")}`);
      };
      deliver()
        .then((result) => {
          entry.result = result;
          note(`BACKGROUND ${JSON.stringify(result)} ms=${Date.now() - entry.startedAt}`);
        })
        .catch((error: unknown) => {
          entry.error = String(error);
          note(`BACKGROUND_FAILED ${entry.error} ms=${Date.now() - entry.startedAt}`);
        });
      return { started: true };
    },
    state(text: string) {
      const entry = started.get(text);
      if (!entry) return null;
      const detail = {
        yields: entry.yields,
        busy: entry.busy,
        elapsedMs: Date.now() - entry.startedAt,
        deliveringMs: entry.deliveringSince === null ? null : Date.now() - entry.deliveringSince,
      };
      if (entry.error) return { state: "failed", error: entry.error, ...detail };
      if (!entry.result) return { state: "running", ...detail };
      return { state: "finished", result: entry.result, ...detail };
    },
  };
}

export function arrivalTime(
  runs: Iterable<{
    text: string;
    steps: readonly { at: number; length: number }[];
  }>,
  text: string,
  edge: "start" | "end" = "end",
): number | null {
  if (!text) return null;
  for (const run of runs) {
    const start = run.text.indexOf(text);
    if (start < 0) continue;
    const reached = edge === "start" ? start + 1 : start + text.length;
    const step = run.steps.find((candidate) => candidate.length >= reached);
    if (step) return step.at;
  }
  return null;
}

export async function connectivityProbe(origin: string, caPath: string): Promise<void> {
  const url = new URL(origin);
  const ca = await readFile(caPath);
  await new Promise<void>((resolve, reject) => {
    const socket = tlsConnect(
      {
        host: "127.0.0.1",
        port: Number(url.port),
        servername: "localhost",
        ca,
      },
      () => {
        socket.end();
        resolve();
      },
    );
    socket.once("error", reject);
  });
}
