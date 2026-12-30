import {
  APPROVAL_HAND_OVER_UNTIL,
  APPROVAL_MAC_AWAY_TARGET,
  type ApprovalDisplayInput,
  type ApprovalMacChrome,
  type ApprovalRequest,
  type AuthorizationStorePort,
  type GovernedApprovalRequest,
  type PermissionDecision,
} from "@himawari-agent/application";
import { APPROVAL_PAGE_URL_MAX_CHARACTERS } from "@himawari-agent/gateway-contracts";
import {
  BROWSER_MAC_BACK_EVENT,
  BROWSER_MAC_DECLINED_EVENT,
  BROWSER_MAC_OWED_MISSING,
  BROWSER_MAC_OWED_PROGRESS,
  BROWSER_MAC_OWNER_OPENS_EVENT,
  BROWSER_MAC_WAITING_EVENT,
  renderPrompt,
} from "@himawari-agent/prompt-catalog";
import type { InboxSourceRegistry, ProductionInbox } from "./production-inbox.js";

export const BROWSER_MAC_AWAY_EVENT_KIND = "browser_mac_away";
export const BROWSER_MAC_BACK_EVENT_KIND = "browser_mac_back";
export const MAC_CHROME_ABILITY = "browser:mac";
export const MAC_TASK_CHARACTERS = 200;
export const MAC_CHROME_BECAUSE = ["refused", "asked"] as const;
export type MacChromeBecause = (typeof MAC_CHROME_BECAUSE)[number];

export const APPROVAL_DENIED = "approval_denied";
const MAC_AWAY_STEP = "browser:mac-chrome-away";

type Locale = "zh-CN" | "en" | "ja";

export interface MacChromeAsk {
  readonly site: string;
  readonly url: string;
  readonly task: string;
  readonly because: MacChromeBecause;
}

export function isMacChromeAsk(stored: unknown): stored is MacChromeAsk {
  if (typeof stored !== "object" || stored === null) return false;
  const { site, url, task, because } = stored as Partial<Record<keyof MacChromeAsk, unknown>>;
  return (
    [site, url, task].every((one) => typeof one === "string") &&
    (MAC_CHROME_BECAUSE as readonly unknown[]).includes(because)
  );
}

interface Wording {
  readonly standing: (site: string) => string;
  readonly title: (site: string) => string;
  readonly refused: string;
  readonly asked: string;
  readonly task: string;
  readonly uses: string;
  readonly usesWhat: string;
  readonly leaves: string;
  readonly leavesWhat: string;
  readonly once: string;
  readonly no: string;
  readonly awayTitle: string;
  readonly awayRefused: (site: string) => string;
  readonly awayAsked: (site: string) => string;
  readonly wait: string;
}

const WORDING: Readonly<Record<Locale, Wording>> = Object.freeze({
  "zh-CN": {
    standing: (site) => `用你 Mac 的 Chrome 打开 ${site}`,
    title: (site) => `用你 Mac 的 Chrome 打开 ${site}？`,
    refused: "这个网站不让云端浏览器进。",
    asked: "你说要用 Mac 上的 Chrome。",
    task: "要做",
    uses: "会用到",
    usesWhat: "你家的网络，你在这个网站的登录",
    leaves: "会留下",
    leavesWhat: "Chrome 的历史记录",
    once: "只这一次",
    no: "不用",
    awayTitle: "这个网站要用你的 Mac，但它现在没连着",
    awayRefused: (site) => `${site} 不让云端浏览器进。`,
    awayAsked: (site) => `你说要用 Mac 上的 Chrome 打开 ${site}。`,
    wait: "Mac 连上后接着办",
  },
  en: {
    standing: (site) => `Open ${site} in Chrome on your Mac`,
    title: (site) => `Open ${site} in Chrome on your Mac?`,
    refused: "This site does not let the cloud browser in.",
    asked: "You asked for Chrome on your Mac.",
    task: "To do",
    uses: "Uses",
    usesWhat: "Your home network and your sign-in on this site",
    leaves: "Leaves",
    leavesWhat: "An entry in Chrome’s history",
    once: "Just this once",
    no: "No",
    awayTitle: "This site needs your Mac, but it isn’t connected right now",
    awayRefused: (site) => `${site} does not let the cloud browser in.`,
    awayAsked: (site) => `You asked to open ${site} in Chrome on your Mac.`,
    wait: "When my Mac is back",
  },
  ja: {
    standing: (site) => `Mac の Chrome で ${site} を開く`,
    title: (site) => `Mac の Chrome で ${site} を開きますか？`,
    refused: "このサイトはクラウドのブラウザを受け付けません。",
    asked: "Mac の Chrome を使うように言われました。",
    task: "すること",
    uses: "使うもの",
    usesWhat: "自宅のネットワークと、このサイトのログイン",
    leaves: "残るもの",
    leavesWhat: "Chrome の履歴",
    once: "今回だけ",
    no: "使わない",
    awayTitle: "このサイトには Mac が必要ですが、今つながっていません",
    awayRefused: (site) => `${site} はクラウドのブラウザを受け付けません。`,
    awayAsked: (site) => `Mac の Chrome で ${site} を開くように言われました。`,
    wait: "Mac がつながったら続ける",
  },
});

export function pageToOpen(raw: string): string {
  const url = new URL(raw);
  const candidates = [url.href, `${url.origin}${url.pathname}`, url.origin];
  return candidates.find((one) => one.length <= APPROVAL_PAGE_URL_MAX_CHARACTERS) ?? url.origin;
}

export function macChromeTitle(locale: Locale, site: string): string {
  return WORDING[locale].standing(site);
}

export function macChromeDisplay(locale: Locale, ask: MacChromeAsk): ApprovalDisplayInput {
  const wording = WORDING[locale];
  const { site, url, task, because } = ask;
  return {
    displayTitle: wording.title(site),
    bodyPreview: wording[because],
    origin: null,
    macChrome: {
      state: "connected",
      site,
      url: pageToOpen(url),
      task,
      standingTitle: wording.standing(site),
    },
    card: {
      rows: [
        { label: wording.task, value: task },
        { label: wording.uses, value: wording.usesWhat },
        { label: wording.leaves, value: wording.leavesWhat },
      ],
      warnings: [],
      fields: [],
      confirm: wording.once,
      decline: wording.no,
    },
  };
}

export function macAwayDisplay(locale: Locale, ask: MacChromeAsk): ApprovalDisplayInput {
  const wording = WORDING[locale];
  const { site, url, task, because } = ask;
  return {
    displayTitle: wording.awayTitle,
    bodyPreview: (because === "refused" ? wording.awayRefused : wording.awayAsked)(site),
    origin: null,
    macChrome: {
      state: "away",
      site,
      url: pageToOpen(url),
      task,
      standingTitle: wording.standing(site),
    },
    card: {
      rows: [{ label: wording.task, value: task }],
      warnings: [],
      fields: [],
      confirm: wording.wait,
      decline: wording.no,
    },
  };
}

export function macAwayAsk(site: string) {
  return {
    step: `${MAC_AWAY_STEP}:${site}`,
    targets: [{ type: APPROVAL_MAC_AWAY_TARGET, ref: site }],
    ask: { until: APPROVAL_HAND_OVER_UNTIL, answerGoesTo: "program" as const },
  };
}

export function declinedByOwner(decision: PermissionDecision): boolean {
  return decision.decision === "DENY" && decision.reasonCode === APPROVAL_DENIED;
}

export function macAwayOf(approval: ApprovalRequest | undefined): ApprovalMacChrome | undefined {
  const away = (approval as GovernedApprovalRequest | undefined)?.display?.macChrome;
  return away?.state === "away" ? away : undefined;
}

export interface WaitingForMac {
  readonly approvalId: string;
  readonly task: string;
  readonly site: string;
}

export interface MacChromeWaits {
  wait(waiting: WaitingForMac): Promise<{ readonly resumed: boolean }>;
  again(approvalId: string): Promise<void>;
}

export interface AgreedWaits {
  keep(wait: {
    readonly approvalId: string;
    readonly ability: string;
    readonly what: string;
    readonly missing: string;
    readonly progress: string;
  }): Promise<{ readonly resumed: boolean }>;
  again(approvalId: string): Promise<void>;
}

export function macChromeWaits(owed: AgreedWaits): MacChromeWaits {
  return {
    wait: ({ approvalId, task, site }) =>
      owed.keep({
        approvalId,
        ability: MAC_CHROME_ABILITY,
        what: task,
        missing: BROWSER_MAC_OWED_MISSING.text,
        progress: renderPrompt(BROWSER_MAC_OWED_PROGRESS, { site }),
      }),
    again: (approvalId) => owed.again(approvalId),
  };
}

export interface MacBack {
  readonly approvalId: string;
  readonly item: string;
  readonly times: number;
}

export function macBackTo(
  store: Pick<AuthorizationStorePort, "getApproval">,
  browser: { macBack(runId: string, back: { approvalId: string; site: string }): void },
): (runId: string, approvalId: string) => Promise<void> {
  return async (runId, approvalId) => {
    const approval = await store.getApproval(approvalId);
    const away = macAwayOf(approval);
    if (away && approval?.status === "approved")
      browser.macBack(runId, { approvalId, site: away.site });
  };
}

export interface MacChromeCardsOptions {
  readonly store: Pick<AuthorizationStorePort, "getApproval">;
  readonly waits: Pick<MacChromeWaits, "wait">;
}

interface MacChromeInbox {
  readonly inbox: Pick<ProductionInbox, "submit">;
  readonly threads: MacChromeThreads;
}

export interface MacChromeThreads {
  readonly mainThread: { read(): Promise<string | undefined> };
  readonly openSubthread: (threadId: string) => Promise<boolean>;
}

export class MacChromeCards {
  readonly #options: MacChromeCardsOptions;
  #attached: MacChromeInbox | undefined;

  constructor(options: MacChromeCardsOptions) {
    this.#options = options;
  }

  registerSource(registry: InboxSourceRegistry): void {
    registry.register({
      kind: BROWSER_MAC_AWAY_EVENT_KIND,
      describe: "用户回了 Mac 没连着时留下的卡片",
      externalContent: false,
      fromOwner: true,
      priority: 1,
    });
    registry.register({
      kind: BROWSER_MAC_BACK_EVENT_KIND,
      describe: "用户的 Mac 连上了，接着办用户答应过的事",
      externalContent: false,
      fromOwner: true,
      priority: 1,
    });
  }

  attach(inbox: Pick<ProductionInbox, "submit">, threads: MacChromeThreads): void {
    this.#attached = { inbox, threads };
  }

  async answered(approval: ApprovalRequest): Promise<boolean> {
    const away = macAwayOf(approval);
    if (!away) return false;
    if (approval.status !== "approved" && approval.status !== "denied") return true;
    if (approval.status === "approved") {
      const { resumed } = await this.#options.waits.wait({
        approvalId: approval.id,
        task: away.task,
        site: away.site,
      });
      if (resumed) return true;
    }
    const chosen =
      approval.status === "approved"
        ? BROWSER_MAC_WAITING_EVENT
        : (approval as GovernedApprovalRequest).ownerOpens
          ? BROWSER_MAC_OWNER_OPENS_EVENT
          : BROWSER_MAC_DECLINED_EVENT;
    await this.#submit(
      approval as GovernedApprovalRequest,
      BROWSER_MAC_AWAY_EVENT_KIND,
      approval.status,
      renderPrompt(chosen, { task: away.task, url: away.url }),
    );
    return true;
  }

  async back({ approvalId, item, times }: MacBack): Promise<boolean> {
    const approval = (await this.#options.store.getApproval(approvalId)) as
      | GovernedApprovalRequest
      | undefined;
    const away = macAwayOf(approval);
    if (!approval || !away || approval.status !== "approved") return false;
    await this.#submit(
      approval,
      BROWSER_MAC_BACK_EVENT_KIND,
      String(times),
      renderPrompt(BROWSER_MAC_BACK_EVENT, { task: away.task, item, url: away.url }),
    );
    return true;
  }

  async #submit(
    { id, intentSnapshot }: GovernedApprovalRequest,
    sourceKind: string,
    sourceVersion: string,
    summary: string,
  ): Promise<void> {
    if (!this.#attached) throw new Error("MAC_CHROME_INBOX_NOT_READY");
    const { inbox, threads } = this.#attached;
    const { threadId } = intentSnapshot;
    const own =
      threadId !== (await threads.mainThread.read()) && (await threads.openSubthread(threadId));
    const result = await inbox.submit({
      sourceKind,
      sourceRef: id,
      sourceVersion,
      summary,
      externalContent: false,
      threadId: own ? threadId : null,
    });
    if (!result.accepted) throw new Error(`MAC_CHROME_EVENT_NOT_QUEUED:${result.reason}`);
  }
}
