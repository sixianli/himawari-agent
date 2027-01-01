import {
  type ApprovalDisplayInput,
  type ApprovalHandOver,
  type ApprovalRequest,
  type AuthorizationStorePort,
  approvalBodyPreview,
  dateTimeFormat,
  type GovernedApprovalRequest,
  type SubmissionCard,
} from "@himawari-agent/application";
import { approvalHandsOver } from "@himawari-agent/application/action-intent-snapshot";
import { APPROVAL_CARD_TEXT_MAX_CHARACTERS } from "@himawari-agent/gateway-contracts";
import {
  BROWSER_HAND_OVER_CLEARED_EVENT,
  BROWSER_HAND_OVER_DECLINED_EVENT,
  BROWSER_HAND_OVER_NOT_CLEARED_EVENT,
  BROWSER_HANDED_BACK_EVENT,
  renderPrompt,
} from "@himawari-agent/prompt-catalog";
import type { ProductionBrowserTools } from "./production-browser-tools.js";
import type { InboxSourceRegistry, ProductionInbox } from "./production-inbox.js";
import { macAwayOf } from "./production-mac-chrome-cards.js";

export const BROWSER_HAND_OVER_EVENT_KIND = "browser_hand_over";

type OwnerId = Parameters<AuthorizationStorePort["listApprovals"]>[0];
type AgentId = Parameters<AuthorizationStorePort["listApprovals"]>[1];

export interface LeftHandOver {
  readonly id: string;
  readonly threadId: string;
  readonly runId: string;
  readonly handOver: ApprovalHandOver;
}

export interface LeftHandOvers {
  read(approvalId: string): Promise<LeftHandOver | undefined>;
  waiting(threadId: string): Promise<readonly LeftHandOver[]>;
  waitingForMac(threadId: string): Promise<readonly string[]>;
}

type Locale = "zh-CN" | "en" | "ja";

const WORDING: Readonly<
  Record<
    Locale,
    {
      readonly title: string;
      readonly page: string;
      readonly seenAt: string;
      readonly takeOver: string;
      readonly open: string;
      readonly decline: string;
      readonly clear: string;
      readonly signInTitle: (host: string) => string;
      readonly signInFirst: string;
      readonly signInAgain: string;
      readonly signInDecline: string;
    }
  >
> = Object.freeze({
  "zh-CN": {
    title: "需要你来一下",
    page: "停在",
    seenAt: "当时看到的时间",
    takeOver: "去网页自己弄",
    open: "打开网页",
    decline: "先不用",
    clear: "清掉",
    signInTitle: (host) => `登录 ${host}`,
    signInFirst: "这个网站还没存过密码。",
    signInAgain: "保险箱里那一份这次没用上，请你填一次。",
    signInDecline: "先不给",
  },
  en: {
    title: "Himawari needs you for a moment",
    page: "Stopped at",
    seenAt: "As seen at",
    takeOver: "Open the page myself",
    open: "Open the page",
    decline: "Not now",
    clear: "Clear it",
    signInTitle: (host) => `Sign in to ${host}`,
    signInFirst: "There's no saved password for this site yet.",
    signInAgain: "The one in your vault wasn't used this time. Please fill it in once.",
    signInDecline: "Not now",
  },
  ja: {
    title: "少し代わってほしい",
    page: "止まっている所",
    seenAt: "確認した時刻",
    takeOver: "ページを開いて自分でする",
    open: "ページを開く",
    decline: "今はしない",
    clear: "消す",
    signInTitle: (host) => `${host} にログイン`,
    signInFirst: "このサイトのパスワードはまだ保存されていません。",
    signInAgain: "金庫にあるものは今回使えませんでした。一度入力してください。",
    signInDecline: "今は渡さない",
  },
});

function clockText(locale: Locale, at: string, timeZone: string): string {
  return dateTimeFormat(locale, {
    timeZone,
    month: "long",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(new Date(at));
}

export function handOverDisplay(
  locale: Locale,
  left: {
    readonly reason: string;
    readonly page: { readonly url: string; readonly title: string };
    readonly seenAt: string;
    readonly timeZone: string;
    readonly card: SubmissionCard | undefined;
    readonly clears: boolean;
    readonly signIn?: { readonly host: string; readonly stored: boolean };
  },
): ApprovalDisplayInput {
  const wording = WORDING[locale];
  const { reason, page, seenAt, timeZone, card, clears, signIn } = left;
  if (signIn)
    return {
      displayTitle: wording.signInTitle(signIn.host),
      bodyPreview: signIn.stored ? wording.signInAgain : wording.signInFirst,
      origin: null,
      card: {
        rows: [],
        warnings: [],
        fields: [],
        confirm: wording.takeOver,
        decline: wording.signInDecline,
      },
    };
  const place = [page.title.trim(), new URL(page.url).hostname].filter(Boolean).join(" · ");
  return {
    displayTitle: card?.title ?? wording.title,
    bodyPreview: reason,
    bodyQuotes: true,
    origin: null,
    card: {
      rows: [
        ...(card?.rows ?? []),
        {
          label: wording.page,
          value: approvalBodyPreview(place, APPROVAL_CARD_TEXT_MAX_CHARACTERS) ?? "",
        },
        ...(card ? [{ label: wording.seenAt, value: clockText(locale, seenAt, timeZone) }] : []),
      ],
      warnings: card ? [...card.also] : [],
      fields: [],
      confirm: card ? wording.open : wording.takeOver,
      decline: clears ? wording.clear : wording.decline,
    },
  };
}

export function handOverOf(approval: ApprovalRequest): ApprovalHandOver | undefined {
  return (approval as GovernedApprovalRequest).display?.handOver;
}

function leftBy(approval: ApprovalRequest | undefined): LeftHandOver | undefined {
  if (approval?.status !== "pending") return undefined;
  const { id, runId, display, intentSnapshot } = approval as GovernedApprovalRequest;
  return display?.handOver
    ? { id, threadId: intentSnapshot.threadId, runId, handOver: display.handOver }
    : undefined;
}

export function handedOverThreads(pending: readonly ApprovalRequest[]): ReadonlySet<string> {
  return new Set(
    (pending as readonly GovernedApprovalRequest[]).flatMap(
      ({ status, display, intentSnapshot }) =>
        status === "pending" && approvalHandsOver(display) ? intentSnapshot.threadId : [],
    ),
  );
}

export function leftHandOvers(options: {
  readonly ownerId: string;
  readonly agentId: string;
  readonly store: Pick<AuthorizationStorePort, "getApproval" | "listApprovals">;
}): LeftHandOvers {
  const { store } = options;
  const pending = () =>
    store.listApprovals(options.ownerId as OwnerId, options.agentId as AgentId, {
      status: "pending",
    });
  return {
    read: async (approvalId) => leftBy(await store.getApproval(approvalId)),
    waitingForMac: async (threadId) =>
      (await pending()).flatMap((approval) =>
        (approval as GovernedApprovalRequest).intentSnapshot.threadId === threadId
          ? (macAwayOf(approval)?.site ?? [])
          : [],
      ),
    waiting: async (threadId) =>
      [...(await pending())]
        .sort((left, right) => right.requestedAt.localeCompare(left.requestedAt, "en"))
        .flatMap((approval) => {
          const left = leftBy(approval);
          return left?.threadId === threadId ? [left] : [];
        }),
  };
}

export function handedBackTo(
  store: Pick<AuthorizationStorePort, "getApproval">,
  browser: Pick<ProductionBrowserTools, "handedBack">,
): (runId: string, approvalId: string) => Promise<void> {
  return async (runId, approvalId) => {
    const approval = await store.getApproval(approvalId);
    const handOver = approval && handOverOf(approval);
    if (!handOver) return;
    const { threadId, runId: leftBy } = (approval as GovernedApprovalRequest).intentSnapshot;
    await browser.handedBack(runId, {
      threadId,
      runId: leftBy,
      url: handOver.url,
      own: handOver.own === true,
    });
  };
}

export interface ProductionBrowserHandOversOptions {
  readonly mainThread: { read(): Promise<string | undefined> };
  readonly openSubthread: (threadId: string) => Promise<boolean>;
  readonly clearSite: (host: string) => Promise<unknown>;
  readonly stopAsking: (left: Omit<LeftHandOver, "id">) => Promise<unknown>;
}

export class ProductionBrowserHandOvers {
  readonly #options: ProductionBrowserHandOversOptions;
  #inbox: Pick<ProductionInbox, "submit"> | undefined;

  constructor(options: ProductionBrowserHandOversOptions) {
    this.#options = options;
  }

  registerSource(registry: InboxSourceRegistry): void {
    registry.register({
      kind: BROWSER_HAND_OVER_EVENT_KIND,
      describe: "用户处理了你留下的浏览器卡片",
      externalContent: false,
      fromOwner: true,
      priority: 1,
    });
  }

  attach(inbox: Pick<ProductionInbox, "submit">): void {
    this.#inbox = inbox;
  }

  async answered(approval: ApprovalRequest): Promise<boolean> {
    const handOver = handOverOf(approval);
    if (!handOver) return false;
    if (approval.status !== "approved" && approval.status !== "denied") return true;
    const inbox = this.#inbox;
    if (!inbox) throw new Error("BROWSER_HAND_OVER_INBOX_NOT_READY");
    const { runId, display, intentSnapshot, requestedAt } = approval as GovernedApprovalRequest;
    const { threadId } = intentSnapshot;
    if (approval.status === "denied")
      void this.#options.stopAsking({ threadId, runId, handOver }).catch(() => undefined);
    const own =
      threadId !== (await this.#options.mainThread.read()) &&
      (await this.#options.openSubthread(threadId));
    const result = await inbox.submit({
      sourceKind: BROWSER_HAND_OVER_EVENT_KIND,
      sourceRef: approval.id,
      sourceVersion: approval.status,
      summary: renderPrompt(
        approval.status === "approved" ? BROWSER_HANDED_BACK_EVENT : await this.#declined(handOver),
        {
          reason: handOver.reason ?? display?.bodyPreview ?? "",
          leftAt: requestedAt,
          url: handOver.url,
        },
      ),
      externalContent: false,
      threadId: own ? threadId : null,
    });
    if (!result.accepted) throw new Error(`BROWSER_HAND_OVER_NOT_QUEUED:${result.reason}`);
    return true;
  }

  async #declined({ clears }: ApprovalHandOver) {
    if (!clears) return BROWSER_HAND_OVER_DECLINED_EVENT;
    return this.#options.clearSite(clears).then(
      () => BROWSER_HAND_OVER_CLEARED_EVENT,
      () => BROWSER_HAND_OVER_NOT_CLEARED_EVENT,
    );
  }
}
