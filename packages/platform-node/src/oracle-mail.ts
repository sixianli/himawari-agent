import { type OracleCloud, OracleCloudUnavailable } from "./oracle-cloud.js";

type Fetch = typeof globalThis.fetch;

const PRICE_URL = "https://apexapps.oracle.com/pls/apex/cetools/api/v1/products/";
const MAIL_PART_NUMBER = "B88523";
const MAIL_METRIC = /^([\d,]+) Emails Sent$/u;
const SUBMIT_SERVICE = "cell0.submit.email";
const MANAGE_SERVICE = "ctrl.email";
const LIMITS_SERVICE = "limits";
const MAIL_LIMITS = "email-delivery";
const MAIL_SIZE_LIMIT = "max-message-size";
const BYTES_PER_MEGABYTE = 1_000_000;
const PAGE_LIMIT = 100;

function record(value: unknown): Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
}

function list(value: unknown): readonly Readonly<Record<string, unknown>>[] {
  return Array.isArray(value) ? value.map(record) : [];
}

export function freeMailsIn(answer: unknown): number | undefined {
  const product = list(record(answer)["items"]).find(
    (item) => item["partNumber"] === MAIL_PART_NUMBER,
  );
  const unit = MAIL_METRIC.exec(String(product?.["metricName"] ?? ""))?.[1];
  const tiers = list(
    list(product?.["currencyCodeLocalizations"]).find((entry) => entry["currencyCode"] === "USD")?.[
      "prices"
    ],
  ).filter((tier) => tier["model"] === "PAY_AS_YOU_GO");
  if (unit === undefined || tiers.length === 0) return undefined;
  const first = tiers.find((tier) => tier["rangeMin"] === 0);
  const end = first?.["rangeMax"];
  if (typeof first?.["value"] !== "number" || typeof end !== "number") return undefined;
  return first["value"] === 0 ? end * Number(unit.replaceAll(",", "")) : 0;
}

export function createOracleMailPrice(options: { readonly fetch?: Fetch } = {}): {
  freeMails(signal: AbortSignal): Promise<number | undefined>;
} {
  const send = options.fetch ?? globalThis.fetch;
  return {
    async freeMails(signal) {
      const url = new URL(PRICE_URL);
      url.searchParams.set("currencyCode", "USD");
      url.searchParams.set("partNumber", MAIL_PART_NUMBER);
      try {
        const answer = await send(url, { redirect: "error", signal });
        return answer.ok ? freeMailsIn(await answer.json()) : undefined;
      } catch {
        return undefined;
      }
    },
  };
}

export type OracleMailOutcome =
  | {
      readonly kind: "accepted";
      readonly envelopeId: string;
      readonly messageId: string | null;
      readonly undeliverable: readonly string[];
    }
  | { readonly kind: "refused"; readonly status: number; readonly code: string }
  | { readonly kind: "unknown" };

export interface OracleMail {
  maximumBytes(signal: AbortSignal): Promise<number>;
  submit(input: {
    readonly sender: string;
    readonly recipients: readonly string[];
    readonly mime: string;
    readonly signal: AbortSignal;
  }): Promise<OracleMailOutcome>;
  undeliverableSince(
    since: string,
    signal: AbortSignal,
  ): Promise<readonly { readonly address: string; readonly reason: string; readonly at: string }[]>;
}

export class OracleMailError extends Error {
  readonly code = "ORACLE_MAIL_FAILED";
  readonly step: string;
  readonly status: number;

  constructor(step: string, status: number) {
    super(`ORACLE_MAIL_FAILED ${step} ${status}`);
    this.name = "OracleMailError";
    this.step = step;
    this.status = status;
  }
}

export function createOracleMail(cloud: OracleCloud): OracleMail {
  const pages = async (
    step: string,
    service: string,
    path: string,
    query: Readonly<Record<string, string>>,
    signal: AbortSignal,
  ) => {
    const items: Readonly<Record<string, unknown>>[] = [];
    let page: string | null = null;
    do {
      const search = new URLSearchParams({
        compartmentId: cloud.tenancy,
        limit: String(PAGE_LIMIT),
        ...query,
        ...(page === null ? {} : { page }),
      });
      const answer = await cloud.request({
        service,
        method: "GET",
        path: `${path}?${search}`,
        signal,
      });
      if (!answer.ok) throw new OracleMailError(step, answer.status);
      items.push(...list(await answer.json()));
      page = answer.headers.get("opc-next-page");
    } while (page !== null);
    return items;
  };
  return {
    async maximumBytes(signal) {
      const limits = await pages(
        "size_limit",
        LIMITS_SERVICE,
        "/20190729/limitValues",
        { serviceName: MAIL_LIMITS, name: MAIL_SIZE_LIMIT },
        signal,
      );
      const value = limits.find((entry) => entry["name"] === MAIL_SIZE_LIMIT)?.["value"];
      if (typeof value !== "number" || value <= 0) throw new OracleMailError("size_limit", 200);
      return value * BYTES_PER_MEGABYTE;
    },
    async submit(input) {
      let answer: Response;
      try {
        answer = await cloud.request({
          service: SUBMIT_SERVICE,
          method: "POST",
          path: "/20220926/actions/submitRawEmail",
          headers: {
            "content-type": "message/rfc822",
            "compartment-id": cloud.tenancy,
            sender: input.sender,
            recipients: input.recipients.join(","),
          },
          body: input.mime,
          signal: input.signal,
        });
      } catch (error) {
        return error instanceof OracleCloudUnavailable
          ? { kind: "refused", status: 0, code: error.code }
          : { kind: "unknown" };
      }
      const body = record(await answer.json().catch(() => undefined));
      if (answer.ok) {
        const refused = body["suppressedRecipients"];
        return {
          kind: "accepted",
          envelopeId: String(body["envelopeId"] ?? ""),
          messageId: typeof body["messageId"] === "string" ? body["messageId"] : null,
          undeliverable: Array.isArray(refused) ? refused.map(String) : [],
        };
      }
      return answer.status >= 500
        ? { kind: "unknown" }
        : { kind: "refused", status: answer.status, code: String(body["code"] ?? "") };
    },
    async undeliverableSince(since, signal) {
      const found = await pages(
        "undeliverable",
        MANAGE_SERVICE,
        "/20170907/suppressions",
        { timeCreatedGreaterThanOrEqualTo: since },
        signal,
      );
      return found.map((entry) => ({
        address: String(entry["emailAddress"]).toLowerCase(),
        reason: String(entry["reason"]),
        at: String(entry["timeCreated"]),
      }));
    },
  };
}
