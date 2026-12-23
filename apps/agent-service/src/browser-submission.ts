import {
  type ApprovalCard,
  type ApprovalDisplayInput,
  approvalBodyPreview,
  MAIL_APPROVAL_BODY_PREVIEW_MAXIMUM_CHARACTERS,
  type SubmissionCard,
  type SubmissionCheckPort,
  type SubmissionCheckRequest,
  type SubmissionFinding,
  submissionFinding,
} from "@himawari-agent/application";
import {
  APPROVAL_CARD_LABEL_MAX_CHARACTERS,
  APPROVAL_CARD_TEXT_MAX_CHARACTERS,
  APPROVAL_DISPLAY_TITLE_MAX_CHARACTERS,
} from "@himawari-agent/gateway-contracts";

export interface BrowserEntry {
  readonly ref: string;
  readonly text?: string;
  readonly checked?: boolean;
}

export interface BrowserField {
  readonly field: string;
  readonly words: string;
  readonly checked?: boolean;
}

export interface BrowserSubmissionCheck {
  readonly check: SubmissionCheckPort;
  readonly minConfidence: number;
  readonly timeoutMs: number;
}

export type SubmissionLocale = "zh-CN" | "en" | "ja";

interface SubmissionWording {
  readonly site: string;
  readonly shares: string;
  readonly fields: string;
  readonly between: string;
  readonly colon: string;
  readonly ticks: readonly [string, string];
  readonly submit: readonly [confirm: string, decline: string];
  readonly fill: readonly [confirm: string, decline: string];
  readonly signUp: readonly [confirm: string, decline: string];
}

export type SubmissionStep = "fill" | "submit" | "signUp";

const WORDING: Readonly<Record<SubmissionLocale, SubmissionWording>> = Object.freeze({
  "zh-CN": {
    site: "网站",
    shares: "交出资料",
    fields: "要填进网页的内容",
    between: "、",
    colon: "：",
    ticks: ["勾上", "不勾"],
    submit: ["提交", "先不提交"],
    fill: ["填写", "先不填"],
    signUp: ["注册", "先不注册"],
  },
  en: {
    site: "Site",
    shares: "Shares",
    fields: "What goes into the page",
    between: ", ",
    colon: ": ",
    ticks: ["ticked", "not ticked"],
    submit: ["Submit", "Not now"],
    fill: ["Fill in", "Not now"],
    signUp: ["Sign up", "Not now"],
  },
  ja: {
    site: "サイト",
    shares: "渡す情報",
    fields: "ページに入力する内容",
    between: "、",
    colon: "：",
    ticks: ["チェックする", "チェックしない"],
    submit: ["送信する", "今はしない"],
    fill: ["入力する", "今はしない"],
    signUp: ["登録する", "今はしない"],
  },
});

const CARD_FIELDS = new Set(["title", "rows", "shares", "also", "replaces"]);

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

const said = (value: unknown, limit: number): value is string =>
  typeof value === "string" && value.trim().length > 0 && value.length < limit;

const plain = (words: string): string =>
  approvalBodyPreview(words.trim(), APPROVAL_CARD_TEXT_MAX_CHARACTERS) ?? "";

const saidAll = (value: unknown): value is readonly string[] =>
  Array.isArray(value) && value.every((one) => said(one, APPROVAL_CARD_TEXT_MAX_CHARACTERS));

const isRow = (row: unknown): row is SubmissionCard["rows"][number] =>
  isRecord(row) &&
  Object.keys(row).length === 2 &&
  said(row["label"], APPROVAL_CARD_LABEL_MAX_CHARACTERS) &&
  said(row["value"], APPROVAL_CARD_TEXT_MAX_CHARACTERS);

export function submissionCardOf(raw: unknown): SubmissionCard | undefined {
  if (!isRecord(raw) || Object.keys(raw).some((name) => !CARD_FIELDS.has(name))) return undefined;
  const { title, rows, shares, also } = raw;
  if (!said(title, APPROVAL_DISPLAY_TITLE_MAX_CHARACTERS)) return undefined;
  if (!Array.isArray(rows) || rows.length === 0 || !rows.every(isRow)) return undefined;
  if (!saidAll(shares) || !saidAll(also)) return undefined;
  if (raw["replaces"] !== undefined && typeof raw["replaces"] !== "boolean") return undefined;
  return Object.freeze({
    title: plain(title),
    rows: rows.map(({ label, value }) => ({ label: plain(label), value: plain(value) })),
    shares: shares.map(plain),
    also: also.map(plain),
  });
}

export function replacesWaitingCard(raw: unknown): boolean {
  return isRecord(raw) && raw["replaces"] === true;
}

export function wordsOf(entry: BrowserEntry): string {
  if (entry.text !== undefined) return entry.text;
  return entry.checked ? "checked" : "unchecked";
}

export function submissionDisplay(
  locale: SubmissionLocale,
  site: string,
  card: SubmissionCard,
  fields: readonly BrowserField[],
  step: SubmissionStep,
  newLogin?: ApprovalCard["newLogin"],
): ApprovalDisplayInput {
  const wording = WORDING[locale];
  const [confirm, decline] = wording[step];
  const rows = [
    ...card.rows,
    ...(card.shares.length > 0
      ? [{ label: wording.shares, value: card.shares.join(wording.between) }]
      : []),
    { label: wording.site, value: site },
  ];
  const line = (label: string, value: string) => `${label}${wording.colon}${value}`;
  const filled = fields.flatMap(({ field, words, checked }) => {
    const label = plain(/"((?:[^"\\]|\\.)+)"/u.exec(field)?.[1] ?? field);
    const value = checked === undefined ? plain(words) : wording.ticks[checked ? 0 : 1];
    return label && value ? [{ label, value }] : [];
  });
  return {
    displayTitle: card.title,
    bodyPreview: approvalBodyPreview(
      [
        ...rows.map(({ label, value }) => line(label, value)),
        ...card.also,
        ...(filled.length > 0
          ? ["", wording.fields, ...filled.map(({ label, value }) => line(label, value))]
          : []),
      ].join("\n"),
      MAIL_APPROVAL_BODY_PREVIEW_MAXIMUM_CHARACTERS,
    ),
    origin: null,
    card: {
      rows,
      warnings: [...card.also],
      fields: filled,
      confirm,
      decline,
      ...(newLogin ? { newLogin } : {}),
    },
  };
}

export function submissionPage(
  page: { readonly url: string; readonly title: string },
  text: string,
  around: string,
): SubmissionCheckRequest["page"] {
  const at = Math.max(0, text.indexOf(`[${around} `));
  return { url: page.url, title: page.title, above: text.slice(0, at), below: text.slice(at) };
}

export async function judgeSubmission(
  judge: BrowserSubmissionCheck | undefined,
  request: SubmissionCheckRequest,
  signal: AbortSignal | undefined,
): Promise<SubmissionFinding | "not_checked"> {
  if (!judge) return "not_checked";
  const timeout = AbortSignal.timeout(judge.timeoutMs);
  try {
    const answer = await judge.check.check(
      request,
      signal ? AbortSignal.any([signal, timeout]) : timeout,
    );
    return submissionFinding(answer, judge.minConfidence);
  } catch {
    signal?.throwIfAborted();
    return "not_checked";
  }
}

interface AgreedCard {
  readonly runId: string;
  readonly card: string;
  readonly words: ReadonlySet<string>;
  pressed: boolean;
}

interface ShownCard {
  readonly runId: string;
  readonly display: ApprovalDisplayInput;
}

const cardKey = (site: string, card: SubmissionCard) => JSON.stringify([site, card]);
const callKey = (runId: string, toolCallId: string) => JSON.stringify([runId, toolCallId]);

export class SubmissionCards {
  readonly #shown = new Map<string, ShownCard>();
  readonly #agreed = new Map<string, AgreedCard>();

  show(runId: string, toolCallId: string, display: ApprovalDisplayInput): void {
    this.#shown.set(callKey(runId, toolCallId), { runId, display });
  }

  shown(runId: string, toolCallId: string): ApprovalDisplayInput | undefined {
    return this.#shown.get(callKey(runId, toolCallId))?.display;
  }

  agree(
    browser: string,
    runId: string,
    site: string,
    card: SubmissionCard,
    words: readonly string[],
  ): void {
    this.#agreed.set(browser, {
      runId,
      card: cardKey(site, card),
      words: new Set(words),
      pressed: false,
    });
  }

  covers(
    browser: string,
    runId: string,
    site: string,
    card: SubmissionCard,
    words: readonly string[],
  ): boolean {
    const agreed = this.#agreed.get(browser);
    return (
      agreed !== undefined &&
      agreed.runId === runId &&
      agreed.card === cardKey(site, card) &&
      words.every((one) => agreed.words.has(one))
    );
  }

  pressed(browser: string): void {
    const agreed = this.#agreed.get(browser);
    if (agreed) agreed.pressed = true;
  }

  movedOn(browser: string, handedOver: boolean): void {
    if (handedOver || this.#agreed.get(browser)?.pressed) this.#agreed.delete(browser);
  }

  settled(runId: string): void {
    for (const cards of [this.#shown, this.#agreed])
      for (const [key, card] of cards) if (card.runId === runId) cards.delete(key);
  }
}
