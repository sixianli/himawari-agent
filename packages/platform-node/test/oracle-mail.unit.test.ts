import { describe, expect, it } from "vitest";
import {
  type OracleCloud,
  type OracleCloudRequest,
  OracleCloudUnavailable,
} from "../src/oracle-cloud.js";
import { createOracleMail, createOracleMailPrice } from "../src/oracle-mail.js";

const TENANCY = "ocid1.tenancy.oc1..example";
const signal = AbortSignal.timeout(60_000);

function priceList(tiers: readonly unknown[], metricName = "1,000 Emails Sent") {
  return {
    items: [
      {
        partNumber: "B88523",
        metricName,
        currencyCodeLocalizations: [{ currencyCode: "USD", prices: tiers }],
      },
    ],
  };
}

const FREE = { model: "PAY_AS_YOU_GO", value: 0, rangeMin: 0, rangeMax: 3 };
const PAID = { model: "PAY_AS_YOU_GO", value: 0.085, rangeMin: 3, rangeMax: 999_999_999_999_999 };

function price(answer: () => Response) {
  return createOracleMailPrice({ fetch: async () => answer() }).freeMails(signal);
}

function cloud(answers: readonly (Response | Error)[]) {
  const asked: OracleCloudRequest[] = [];
  const queue = [...answers];
  const connection: OracleCloud = {
    tenancy: TENANCY,
    async request(input) {
      asked.push(input);
      const answer = queue.shift();
      if (!answer || answer instanceof Error) throw answer ?? new Error("nothing left");
      return answer;
    },
  };
  return { asked, mail: createOracleMail(connection) };
}

describe("how many mails Oracle sends for free", () => {
  it("reads the free tier from the public price list", async () => {
    expect(await price(() => Response.json(priceList([FREE, PAID])))).toBe(3000);
  });

  it("follows the price list when the free tier shrinks", async () => {
    expect(await price(() => Response.json(priceList([{ ...FREE, rangeMax: 1 }, PAID])))).toBe(
      1000,
    );
  });

  it("says none are free once the first tier costs money", async () => {
    expect(await price(() => Response.json(priceList([{ ...FREE, value: 0.01 }, PAID])))).toBe(0);
  });

  it.each([
    ["the service is down", () => new Response("", { status: 503 })],
    ["the answer is not a price list", () => Response.json({ items: [] })],
    ["the unit changed", () => Response.json(priceList([FREE, PAID], "Emails Sent per GB"))],
    ["there is no tier from zero", () => Response.json(priceList([PAID]))],
    ["the answer is not JSON", () => new Response("<html>")],
  ])("does not know when %s", async (_why, answer) => {
    expect(await price(answer)).toBeUndefined();
  });
});

describe("sending through Oracle", () => {
  const letter = {
    sender: "himawari@mail.example",
    recipients: ["a@one.example", "b@two.example"],
    mime: "Subject: hi\r\n\r\nhello",
    signal,
  };

  it("hands over the whole mail with everyone who should get it", async () => {
    const { asked, mail } = cloud([
      Response.json({ envelopeId: "envelope-1", suppressedRecipients: ["b@two.example"] }),
    ]);
    expect(await mail.submit(letter)).toEqual({
      kind: "accepted",
      envelopeId: "envelope-1",
      messageId: null,
      undeliverable: ["b@two.example"],
    });
    expect(asked).toMatchObject([
      {
        service: "cell0.submit.email",
        method: "POST",
        path: "/20220926/actions/submitRawEmail",
        headers: {
          "content-type": "message/rfc822",
          "compartment-id": TENANCY,
          sender: "himawari@mail.example",
          recipients: "a@one.example,b@two.example",
        },
        body: "Subject: hi\r\n\r\nhello",
      },
    ]);
  });

  it("tells a refusal apart from not knowing whether it went out", async () => {
    const refused = cloud([Response.json({ code: "NotAuthorizedOrNotFound" }, { status: 404 })]);
    expect(await refused.mail.submit(letter)).toEqual({
      kind: "refused",
      status: 404,
      code: "NotAuthorizedOrNotFound",
    });
    const broken = cloud([new Response("", { status: 502 })]);
    expect(await broken.mail.submit(letter)).toEqual({ kind: "unknown" });
    const dropped = cloud([new TypeError("fetch failed")]);
    expect(await dropped.mail.submit(letter)).toEqual({ kind: "unknown" });
  });

  it("knows a mail stayed here when this machine could not sign in", async () => {
    const { mail } = cloud([new OracleCloudUnavailable(new Error("no metadata"))]);
    expect(await mail.submit(letter)).toEqual({
      kind: "refused",
      status: 0,
      code: "ORACLE_CLOUD_UNAVAILABLE",
    });
  });

  it("never sends the same mail twice on its own", async () => {
    const { asked, mail } = cloud([
      new Response("", { status: 503 }),
      Response.json({ envelopeId: "envelope-2" }),
    ]);
    await mail.submit(letter);
    expect(asked).toHaveLength(1);
  });

  it("reads how large one mail may be", async () => {
    const { asked, mail } = cloud([
      Response.json([
        { name: "max-emails-day", value: 50_000 },
        { name: "max-message-size", value: 2 },
      ]),
    ]);
    expect(await mail.maximumBytes(signal)).toBe(2_000_000);
    expect(asked[0]?.service).toBe("limits");
  });

  it("does not guess a size when the limit is missing or unreadable", async () => {
    await expect(cloud([Response.json([])]).mail.maximumBytes(signal)).rejects.toMatchObject({
      code: "ORACLE_MAIL_FAILED",
      step: "size_limit",
    });
    await expect(
      cloud([new Response("", { status: 403 })]).mail.maximumBytes(signal),
    ).rejects.toMatchObject({ step: "size_limit", status: 403 });
  });

  it("collects every address that bounced, page after page", async () => {
    const { asked, mail } = cloud([
      Response.json(
        [
          {
            emailAddress: "Gone@one.example",
            reason: "HARDBOUNCE",
            timeCreated: "2026-12-22T01:00:00Z",
          },
        ],
        { headers: { "opc-next-page": "next" } },
      ),
      Response.json([
        {
          emailAddress: "no@two.example",
          reason: "COMPLAINT",
          timeCreated: "2026-12-22T02:00:00Z",
        },
      ]),
    ]);
    expect(await mail.undeliverableSince("2026-12-22T00:00:00.000Z", signal)).toEqual([
      { address: "gone@one.example", reason: "HARDBOUNCE", at: "2026-12-22T01:00:00Z" },
      { address: "no@two.example", reason: "COMPLAINT", at: "2026-12-22T02:00:00Z" },
    ]);
    expect(new URLSearchParams(asked[1]?.path.split("?")[1]).get("page")).toBe("next");
  });
});
