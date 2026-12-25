import {
  ownerLocalInstant,
  ownerLocalTimestamp,
  type PhoneCallCard,
  type PhoneCallDesk,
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

export const PHONE_CALL_PLACE_CAPABILITY_REF = "owner.phone.place";
export const PHONE_CALL_STOP_CAPABILITY_REF = "owner.phone.stop";

const PAGE_TIMEOUT_MS = 30_000;
const MOST_WINDOWS = 20;
const MOST_TOLD = 10;
const MOST_PEOPLE = 100;
const MOST_TRIES = 5;
const DEFAULT_TRIES = 2;
const DEFAULT_RETRY_MINUTES = 30;
const DATE = /^\d{4}-\d{2}-\d{2}$/u;
const TIME = /^(?:[01]\d|2[0-3]):[0-5]\d$/u;

type Arguments = Readonly<Record<string, unknown>>;

type ReadyPlan = Extract<PhonePlanCheck, { readonly kind: "ready" }>;

export interface PhoneCallAccess {
  readonly shop: string;
  readonly number: string;
  readonly preview: string;
  readonly askUntil: string;
}

export interface PhoneCallHooks {
  readonly authorize: (access: PhoneCallAccess) => Promise<void>;
}

export interface ProductionPhoneCallToolOptions {
  readonly desk: Pick<PhoneCallDesk, "check" | "place" | "stop">;
  readonly pageText: (url: string, signal: AbortSignal) => Promise<string | null>;
  readonly numberIsIn: (text: string, number: string) => boolean;
  readonly shownNumber: (number: string) => string;
  readonly callbackNumber: string;
  readonly shopTimeZone: string;
  readonly askForMinutes: number;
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
    capabilityHandleRef: null,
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
        tries: { type: "integer", minimum: 1, maximum: MOST_TRIES },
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
    capabilityHandleRef: null,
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

function parseWindow(value: unknown): PhoneCallWindow {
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
    windows: windows.map(parseWindow),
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
    const { plan: written, requestMeaning, callAtReason } = this.#parse(invocation.arguments);
    const checked = await desk.check(written);
    if (checked.kind !== "ready") {
      const { kind, ...details } = checked;
      return { status: kind, ...details };
    }
    const { plan } = checked;
    const page = await pageText(plan.numberFrom, AbortSignal.timeout(PAGE_TIMEOUT_MS));
    if (page === null) return { status: "page_unreadable" };
    if (!numberIsIn(page, plan.number)) return { status: "number_not_on_page" };
    await authorize({
      shop: plan.card.shop,
      number: plan.number,
      preview: this.#cardText(checked, requestMeaning, callAtReason),
      askUntil: new Date(Date.parse(plan.callAt ?? now()) + askForMinutes * 60_000).toISOString(),
    });
    const placed = await desk.place(plan, invocation.context?.threadId ?? null);
    return {
      status: "placed",
      call_id: placed.id,
      call_at:
        placed.progress.kind === "waiting"
          ? ownerLocalTimestamp(placed.progress.callAt, this.#options.shopTimeZone)
          : null,
    };
  }

  async stop(invocation: RuntimeToolInvocation): Promise<Record<string, unknown>> {
    const stopped = await this.#options.desk.stop(line(invocation.arguments["call_id"]));
    return { status: stopped ? "stopped" : "already_over" };
  }

  #parse(input: Arguments): {
    readonly plan: PhoneCallPlan;
    readonly requestMeaning: string;
    readonly callAtReason: string;
  } {
    const told = input["may_also_tell"] ?? [];
    if (!Array.isArray(told) || told.length > MOST_TOLD) return invalid();
    const card: PhoneCallCard = {
      shop: line(input["shop"]),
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
        triesAllowed: whole(input["tries"] ?? DEFAULT_TRIES, 1, MOST_TRIES),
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

  #cardText(
    { plan, mostYenHundredths, month, overMonth }: ReadyPlan,
    requestMeaning: string,
    callAtReason: string,
  ): string {
    const { card, callAt, triesAllowed, retryAfterMinutes } = plan;
    const { shownNumber, shopTimeZone } = this.#options;
    const { onBehalfOf, openingRequest } = card;
    const when =
      callAt === null
        ? "现在"
        : ownerLocalTimestamp(callAt, shopTimeZone).slice(0, 16).replace("T", " ");
    return [
      `号码：${shownNumber(plan.number)}（在 ${plan.numberFrom} 上核对过）`,
      `办什么：${plan.purpose}`,
      ...this.#scopeText(card.mayAgreeTo),
      `会说出：${[
        `名字“${onBehalfOf}”（${card.bookingName}）`,
        `回拨号码 ${card.callbackNumber}`,
        ...card.mayAlsoTell.map(({ what, value }) => `${what}：${value}`),
      ].join("；")}`,
      `第一句：${renderPrompt(PHONE_OPENING_MEANING, { onBehalfOf, requestMeaning })}`,
      `日文：${renderPrompt(PHONE_OPENING, { onBehalfOf, openingRequest })}`,
      `几点打：${when}，${callAtReason}`,
      triesAllowed === 1
        ? "没人接：不再打"
        : `没人接：隔 ${retryAfterMinutes} 分钟再打，一共最多 ${triesAllowed} 次`,
      `话费：最多 ${yen(mostYenHundredths)}；这个月已算进 ${yen(month.yenHundredths)}，上限 ${yen(month.mostYen * 100)}`,
      ...(overMonth ? ["这一通打满会超过这个月的上限，你同意才打"] : []),
    ].join("\n");
  }

  #scopeText(scope: PhoneCallScope | null): readonly string[] {
    if (!scope) return ["可以答应：什么都不答应，只问"];
    const { windows, fewestPeople, mostPeople, mostYenPerPerson } = scope;
    const people =
      fewestPeople === mostPeople ? `${mostPeople} 位` : `${fewestPeople} 到 ${mostPeople} 位`;
    return [
      `可以答应：${windows
        .map(({ date, earliest, latest }) =>
          earliest === latest
            ? `${shownDay(date)} ${earliest}`
            : `${shownDay(date)} ${earliest} 到 ${latest}`,
        )
        .join("；")}；${people}；${
        mostYenPerPerson === null
          ? "店家提到价钱先问你"
          : `每人最多 ${mostYenPerPerson.toLocaleString("en-US")} 日元`
      }`,
    ];
  }
}
