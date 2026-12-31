import { createHash } from "node:crypto";
import {
  type ApprovalCard,
  ownerLocalInstant,
  ownerLocalTimestamp,
  type PhoneCallCard,
  type PhoneCallDesk,
  type PhoneCallDraft,
  type PhoneCallPlan,
  type PhoneCallScope,
  type PhoneCallWindow,
  type PhonePlanCheck,
  type RuntimeToolDescriptor,
  type RuntimeToolInvocation,
} from "@himawari-agent/application";
import {
  PHONE_OPENING,
  PHONE_OPENING_MEANING,
  renderPrompt,
  TOOL_PHONE_CALL_PLACE,
  TOOL_PHONE_CALL_STOP,
} from "@himawari-agent/prompt-catalog";
import {
  isMarkedPractice,
  markedPractice,
  PRACTICE_CARD_WARNING,
  PRACTICE_NOTE,
} from "./production-phone-practice.js";

export const PHONE_CALL_PLACE_CAPABILITY_REF = "owner.phone.place";
export const PHONE_CALL_STOP_CAPABILITY_REF = "owner.phone.stop";

const PAGE_TIMEOUT_MS = 30_000;
const MOST_WINDOWS = 20;
const MOST_TOLD = 10;
const MOST_PEOPLE = 100;
export const PHONE_CALL_MOST_TRIES = 5;
const DEFAULT_TRIES = 2;
const DEFAULT_RETRY_MINUTES = 30;
const DATE = /^\d{4}-\d{2}-\d{2}$/u;
const TIME = /^(?:[01]\d|2[0-3]):[0-5]\d$/u;

type Arguments = Readonly<Record<string, unknown>>;

type ReadyPlan = Extract<PhonePlanCheck, { readonly kind: "ready" }>;

export interface PhoneCallAccess {
  readonly shop: string;
  readonly number: string;
  readonly callId: string;
  readonly preview: string;
  readonly card: ApprovalCard;
  readonly askUntil: string;
}

export interface PhoneCallHooks {
  readonly authorize: (access: PhoneCallAccess) => Promise<void>;
}

export interface ProductionPhoneCallToolOptions {
  readonly desk: Pick<PhoneCallDesk, "check" | "card" | "keepCard" | "place" | "stop">;
  readonly pageText: (url: string, signal: AbortSignal) => Promise<string | null>;
  readonly numberIsIn: (text: string, number: string) => boolean;
  readonly shownNumber: (number: string) => string;
  readonly callbackNumber: string;
  readonly shopTimeZone: string;
  readonly askForMinutes: number;
  readonly practice?: boolean;
  readonly now: () => string;
}

export class PhoneCallInputError extends Error {
  readonly code = "PHONE_CALL_INPUT_INVALID";

  constructor() {
    super("PHONE_CALL_INPUT_INVALID");
    this.name = "PhoneCallInputError";
  }
}

function words(maximum: number) {
  return { type: "string", minLength: 1, maxLength: maximum } as const;
}

export function phoneCallPlaceDescriptor(): RuntimeToolDescriptor {
  const date = { type: "string", pattern: DATE.source } as const;
  const time = { type: "string", pattern: TIME.source } as const;
  const people = { type: "integer", minimum: 1, maximum: MOST_PEOPLE } as const;
  return {
    name: "phone_call_place",
    capabilityRef: PHONE_CALL_PLACE_CAPABILITY_REF,
    description: TOOL_PHONE_CALL_PLACE.text,
    parameters: {
      type: "object",
      properties: {
        shop: words(100),
        number: words(40),
        number_page: words(2_000),
        purpose: words(300),
        errand: words(1_000),
        opening_request: words(200),
        opening_request_meaning: words(300),
        may_agree_to: {
          anyOf: [
            {
              type: "object",
              properties: {
                windows: {
                  type: "array",
                  minItems: 1,
                  maxItems: MOST_WINDOWS,
                  items: {
                    type: "object",
                    properties: { date, earliest: time, latest: time },
                    required: ["date", "earliest", "latest"],
                    additionalProperties: false,
                  },
                },
                fewest_people: people,
                most_people: people,
                most_yen_per_person: { anyOf: [{ type: "integer", minimum: 0 }, { type: "null" }] },
              },
              required: ["windows", "fewest_people", "most_people", "most_yen_per_person"],
              additionalProperties: false,
            },
            { type: "null" },
          ],
        },
        on_behalf_of: words(60),
        booking_name: words(60),
        may_also_tell: {
          type: "array",
          maxItems: MOST_TOLD,
          items: {
            type: "object",
            properties: { what: words(60), value: words(200) },
            required: ["what", "value"],
            additionalProperties: false,
          },
        },
        call_at: words(16),
        call_at_reason: words(200),
        tries: { type: "integer", minimum: 1, maximum: PHONE_CALL_MOST_TRIES },
        retry_after_minutes: { type: "integer", minimum: 5, maximum: 1_440 },
      },
      required: [
        "shop",
        "number",
        "number_page",
        "purpose",
        "errand",
        "opening_request",
        "opening_request_meaning",
        "may_agree_to",
        "on_behalf_of",
        "booking_name",
        "call_at_reason",
      ],
      additionalProperties: false,
    },
  };
}

export function phoneCallStopDescriptor(): RuntimeToolDescriptor {
  return {
    name: "phone_call_stop",
    capabilityRef: PHONE_CALL_STOP_CAPABILITY_REF,
    description: TOOL_PHONE_CALL_STOP.text,
    parameters: {
      type: "object",
      properties: { call_id: words(128) },
      required: ["call_id"],
      additionalProperties: false,
    },
  };
}

function invalid(): never {
  throw new PhoneCallInputError();
}

function record(value: unknown): Arguments {
  if (value === null || typeof value !== "object" || Array.isArray(value)) invalid();
  return value as Arguments;
}

function line(value: unknown): string {
  if (typeof value !== "string") return invalid();
  const said = value.replace(/\s+/gu, " ").trim();
  return said.length === 0 ? invalid() : said;
}

function whole(value: unknown, least: number, most: number): number {
  if (!Number.isInteger(value) || (value as number) < least || (value as number) > most) invalid();
  return value as number;
}

export function parsePhoneCallWindow(value: unknown): PhoneCallWindow {
  const { date, earliest, latest } = record(value);
  if (typeof date !== "string" || !DATE.test(date)) return invalid();
  if (new Date(`${date}T00:00:00Z`).toISOString().slice(0, 10) !== date) return invalid();
  if (typeof earliest !== "string" || !TIME.test(earliest)) return invalid();
  if (typeof latest !== "string" || !TIME.test(latest) || latest < earliest) return invalid();
  return { date, earliest, latest };
}

function parseScope(value: unknown): PhoneCallScope | null {
  if (value === null) return null;
  const { windows, fewest_people, most_people, most_yen_per_person } = record(value);
  if (!Array.isArray(windows) || windows.length < 1 || windows.length > MOST_WINDOWS)
    return invalid();
  const fewestPeople = whole(fewest_people, 1, MOST_PEOPLE);
  return {
    windows: windows.map(parsePhoneCallWindow),
    fewestPeople,
    mostPeople: whole(most_people, fewestPeople, MOST_PEOPLE),
    mostYenPerPerson:
      most_yen_per_person === null ? null : whole(most_yen_per_person, 0, Number.MAX_SAFE_INTEGER),
  };
}

function parsePage(value: unknown): string {
  const page = line(value);
  return URL.canParse(page) && new URL(page).protocol === "https:" ? page : invalid();
}

function shownDay(date: string): string {
  return new Intl.DateTimeFormat("zh-CN", {
    timeZone: "UTC",
    month: "long",
    day: "numeric",
    weekday: "short",
  }).format(new Date(`${date}T00:00:00Z`));
}

function yen(hundredths: number): string {
  return `${Math.ceil(hundredths / 100).toLocaleString("en-US")} 日元`;
}

function callIdOf({ runId, toolCallId }: RuntimeToolInvocation): string {
  return `phone-call-${createHash("sha256")
    .update(JSON.stringify([runId, toolCallId]))
    .digest("hex")}`;
}

export function phoneCallOpening({ plan, requestMeaning }: PhoneCallDraft): {
  readonly words: string;
  readonly meaning: string;
} {
  const { onBehalfOf, openingRequest } = plan.card;
  return {
    words: renderPrompt(PHONE_OPENING, { onBehalfOf, openingRequest }),
    meaning: renderPrompt(PHONE_OPENING_MEANING, { onBehalfOf, requestMeaning }),
  };
}

export class ProductionPhoneCallTool {
  readonly #options: ProductionPhoneCallToolOptions;

  constructor(options: ProductionPhoneCallToolOptions) {
    this.#options = options;
  }

  async place(
    invocation: RuntimeToolInvocation,
    { authorize }: PhoneCallHooks,
  ): Promise<Record<string, unknown>> {
    const { desk, pageText, numberIsIn, askForMinutes, now } = this.#options;
    const callId = callIdOf(invocation);
    const kept = await desk.card(callId);
    const written = kept?.draft ?? this.#parse(invocation.arguments);
    const checked = await desk.check(written.plan);
    if (checked.kind !== "ready") {
      const { kind, ...details } = checked;
      return { status: kind, ...details };
    }
    const { plan } = checked;
    const draft: PhoneCallDraft = { ...written, plan };
    const askUntil = new Date(
      Date.parse(plan.callAt ?? now()) + askForMinutes * 60_000,
    ).toISOString();
    if (!kept) {
      const page = await pageText(plan.numberFrom, AbortSignal.timeout(PAGE_TIMEOUT_MS));
      if (page === null) return { status: "page_unreadable" };
      if (!numberIsIn(page, plan.number)) return { status: "number_not_on_page" };
      await desk.keepCard(callId, draft, askUntil);
    }
    const card = this.#card(checked, draft);
    await authorize({
      callId,
      shop: plan.card.shop,
      number: plan.number,
      preview: [
        ...card.rows.map(({ label, value }) => `${label}：${value}`),
        ...card.warnings,
      ].join("\n"),
      card,
      askUntil,
    });
    const agreed = await desk.card(callId);
    const agreedPlan = agreed?.draft.plan ?? plan;
    const placed = await desk.place(agreedPlan, invocation.context?.threadId ?? null, callId);
    return {
      status: "placed",
      call_id: placed.id,
      call_at:
        placed.progress.kind === "waiting"
          ? ownerLocalTimestamp(placed.progress.callAt, this.#options.shopTimeZone)
          : null,
      ...(isMarkedPractice(plan.card.shop) ? { practice: PRACTICE_NOTE } : {}),
      ...(agreed && agreed.revision > 1 ? { changed_by_owner: this.#agreed(agreedPlan) } : {}),
    };
  }

  async stop(invocation: RuntimeToolInvocation): Promise<Record<string, unknown>> {
    const stopped = await this.#options.desk.stop(line(invocation.arguments["call_id"]));
    return { status: stopped ? "stopped" : "already_over" };
  }

  #parse(input: Arguments): PhoneCallDraft {
    const told = input["may_also_tell"] ?? [];
    if (!Array.isArray(told) || told.length > MOST_TOLD) return invalid();
    const shop = line(input["shop"]);
    const card: PhoneCallCard = {
      shop: this.#options.practice ? markedPractice(shop) : shop,
      onBehalfOf: line(input["on_behalf_of"]),
      errand: line(input["errand"]),
      openingRequest: line(input["opening_request"]),
      mayAgreeTo: parseScope(input["may_agree_to"]),
      bookingName: line(input["booking_name"]),
      callbackNumber: this.#options.callbackNumber,
      mayAlsoTell: told.map((entry) => {
        const { what, value } = record(entry);
        return { what: line(what), value: line(value) };
      }),
    };
    return {
      plan: {
        number: line(input["number"]),
        numberFrom: parsePage(input["number_page"]),
        purpose: line(input["purpose"]),
        card,
        callAt: this.#callAt(input["call_at"]),
        triesAllowed: whole(input["tries"] ?? DEFAULT_TRIES, 1, PHONE_CALL_MOST_TRIES),
        retryAfterMinutes: whole(input["retry_after_minutes"] ?? DEFAULT_RETRY_MINUTES, 5, 1_440),
      },
      requestMeaning: line(input["opening_request_meaning"]),
      callAtReason: line(input["call_at_reason"]),
    };
  }

  #callAt(value: unknown): string | null {
    if (value === undefined) return null;
    const instant = ownerLocalInstant(line(value), this.#options.shopTimeZone);
    if (instant === null || instant < Date.parse(this.#options.now())) return invalid();
    return new Date(instant).toISOString();
  }

  #agreed({ card, triesAllowed }: PhoneCallPlan): Record<string, unknown> {
    const scope = card.mayAgreeTo;
    return {
      may_agree_to: scope && {
        windows: scope.windows,
        fewest_people: scope.fewestPeople,
        most_people: scope.mostPeople,
        most_yen_per_person: scope.mostYenPerPerson,
      },
      may_also_tell: card.mayAlsoTell,
      tries: triesAllowed,
    };
  }

  #card({ mostYenHundredths, month, overMonth }: ReadyPlan, draft: PhoneCallDraft): ApprovalCard {
    const { card, callAt, triesAllowed, retryAfterMinutes, number, numberFrom, purpose } =
      draft.plan;
    const { shownNumber, shopTimeZone } = this.#options;
    const opening = phoneCallOpening(draft);
    const when =
      callAt === null
        ? "现在"
        : ownerLocalTimestamp(callAt, shopTimeZone).slice(0, 16).replace("T", " ");
    const rows: readonly (readonly [string, string])[] = [
      ["号码", `${shownNumber(number)}（在 ${numberFrom} 上核对过）`],
      ["办什么", purpose],
      ["可以答应", this.#scopeText(card.mayAgreeTo)],
      [
        "会说出",
        [
          `名字“${card.onBehalfOf}”（${card.bookingName}）`,
          `回拨号码 ${card.callbackNumber}`,
          ...card.mayAlsoTell.map(({ what, value }) => `${what}：${value}`),
        ].join("；"),
      ],
      ["第一句", opening.meaning],
      ["日文", opening.words],
      ["几点打", [when, draft.callAtReason].filter((part) => part !== null).join("，")],
      [
        "没人接",
        triesAllowed === 1
          ? "不再打"
          : `隔 ${retryAfterMinutes} 分钟再打，一共最多 ${triesAllowed} 次`,
      ],
      [
        "话费",
        `最多 ${yen(mostYenHundredths)}；这个月已算进 ${yen(month.yenHundredths)}，上限 ${yen(month.mostYen * 100)}`,
      ],
    ];
    return {
      rows: rows.map(([label, value]) => ({ label, value })),
      warnings: [
        ...(isMarkedPractice(card.shop) ? [PRACTICE_CARD_WARNING] : []),
        ...(overMonth ? ["这一通打满会超过这个月的上限，你同意才打"] : []),
      ],
      fields: [],
      confirm: "打过去",
      decline: "不打",
    };
  }

  #scopeText(scope: PhoneCallScope | null): string {
    if (!scope) return "什么都不答应，只问";
    const { windows, fewestPeople, mostPeople, mostYenPerPerson } = scope;
    const people =
      fewestPeople === mostPeople ? `${mostPeople} 位` : `${fewestPeople} 到 ${mostPeople} 位`;
    return `${windows
      .map(({ date, earliest, latest }) =>
        earliest === latest
          ? `${shownDay(date)} ${earliest}`
          : `${shownDay(date)} ${earliest} 到 ${latest}`,
      )
      .join("；")}；${people}；${
      mostYenPerPerson === null
        ? "店家提到价钱先问你"
        : `每人最多 ${mostYenPerPerson.toLocaleString("en-US")} 日元`
    }`;
  }
}
