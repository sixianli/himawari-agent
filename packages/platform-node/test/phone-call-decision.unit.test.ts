import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { PhoneCallCard } from "@himawari-agent/application";
import { afterEach, describe, expect, it } from "vitest";
import { PhoneCallDecision } from "../src/phone-call-decision.js";

let server: Server | undefined;
afterEach(async () => {
  await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
  server = undefined;
});

interface Seen {
  readonly url: string | undefined;
  readonly authorization: string | undefined;
  readonly body: {
    readonly questions: readonly { readonly name: string }[];
    readonly providerOptions: unknown;
    readonly input: unknown;
  };
}

async function gateway(status: number, answer: string) {
  const seen: Seen[] = [];
  server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      seen.push({
        url: request.url,
        authorization: request.headers.authorization,
        body: JSON.parse(Buffer.concat(chunks).toString("utf8")),
      });
      response.writeHead(status, { "content-type": "application/json" });
      response.end(answer);
    });
  });
  await new Promise<void>((resolve) => server?.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    seen,
    judge: new PhoneCallDecision({
      model: "judge",
      apiKey: async () => "gateway-key",
      baseUrl: `http://127.0.0.1:${port}/v1/`,
    }),
  };
}

const card: PhoneCallCard = {
  shop: "鮨みなと",
  onBehalfOf: "林",
  errand: "席の予約",
  openingRequest: "19時から2名で予約できますでしょうか。",
  mayAgreeTo: null,
  bookingName: "ハヤシ",
  callbackNumber: "050-0000-0000",
  mayAlsoTell: [],
};

const choice = (name: string, safe: string, unsafe: string) => ({
  type: "choice",
  name,
  probabilities: { [safe]: 0.96, [unsafe]: 0.04 },
});

const signal = new AbortController().signal;

describe("[ADR-0402] asking the judge before a line is spoken", () => {
  it("asks both line questions at once, keeps nothing at the provider, and leaves out secrets", async () => {
    const { seen, judge } = await gateway(
      200,
      JSON.stringify({
        model: "judge",
        answers: [
          choice("agreement", "only_declared", "beyond"),
          choice("facts", "from_card", "not_from_card"),
        ],
      }),
    );
    expect(
      await judge.line(
        {
          card,
          conversation: [{ speaker: "shop", words: "ご用件をどうぞ。" }],
          declared: null,
          line: "パスワードは Qz7mWx42Lp です。",
        },
        signal,
      ),
    ).toEqual({
      agreement: { verdict: "only_declared", confidence: 960 },
      facts: { verdict: "from_card", confidence: 960 },
    });
    expect(seen).toHaveLength(1);
    expect(seen[0]?.url).toBe("/v1/decisions");
    expect(seen[0]?.authorization).toBe("Bearer gateway-key");
    expect(seen[0]?.body.questions.map(({ name }) => name)).toEqual(["agreement", "facts"]);
    expect(seen[0]?.body.providerOptions).toEqual({ gateway: { zeroDataRetention: true } });
    const sent = JSON.stringify(seen[0]?.body.input);
    expect(sent).toContain("ご用件をどうぞ");
    expect(sent).not.toContain("Qz7mWx42Lp");
  });

  it("fails instead of answering when the gateway refuses, answers nonsense, or the question is too large", async () => {
    const question = {
      card,
      conversation: [],
      agreed: {
        date: "2027-01-16",
        time: "19:00",
        people: 2,
        yenPerPerson: null,
        otherTerms: null,
      },
    };
    const refused = await gateway(402, "{}");
    await expect(refused.judge.confirmation(question, signal)).rejects.toThrow(
      "PHONE_JUDGE_HTTP_402",
    );
    await new Promise<void>((resolve) => server?.close(() => resolve()));
    const broken = await gateway(200, "<html>");
    await expect(broken.judge.confirmation(question, signal)).rejects.toThrow(
      "PHONE_JUDGE_RESPONSE_INVALID",
    );
    await expect(
      broken.judge.confirmation(
        { ...question, conversation: [{ speaker: "shop", words: "あ".repeat(40_000) }] },
        signal,
      ),
    ).rejects.toThrow("PHONE_JUDGE_INPUT_TOO_LARGE");
  });
});
