import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { SubmissionDecision, submissionRequestBody } from "../src/submission-decision.js";

const MODEL = "typesafe-ai/jev";
const request = {
  card: {
    title: "提交这个预约？",
    rows: [{ label: "时间", value: "12 月 29 日 18:30" }],
    shares: ["电话"],
    also: [],
  },
  fields: [{ field: 'textbox "Phone"', words: "090-0000-0000" }],
  press: 'button "Reserve"',
  filled: true,
  signsUp: false,
  page: {
    url: "https://eat.example.com/r/1",
    title: "Booking",
    above: "29 December, 18:30 ",
    below: '[e9 button "Reserve"]',
  },
};
const said = (name: string, choice: string, other: string, confidence = 0.97) => ({
  type: "choice",
  name,
  choice,
  confidence,
  probabilities: { [choice]: confidence, [other]: 1 - confidence },
});
const ANSWERS = [
  said("submission_same", "same", "different"),
  said("submission_unsaid", "something", "nothing"),
  said("submission_ready", "ready", "not_ready"),
  said("submission_step", "agent", "owner"),
  said("submission_plain", "plain", "instructs"),
];

let server: Server | undefined;
afterEach(async () => {
  await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
  server = undefined;
});

async function stub(status: number, body: unknown) {
  server = createServer((incoming, response) => {
    incoming.resume();
    incoming.on("end", () => {
      response.writeHead(status, { "content-type": "application/json" });
      response.end(JSON.stringify(body));
    });
  });
  await new Promise<void>((resolve) => server?.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return new SubmissionDecision({
    model: MODEL,
    apiKey: async () => "secret-key",
    baseUrl: `http://127.0.0.1:${port}/v1`,
  });
}

describe("[ADR-0383] submission decision", () => {
  it("sends the card, the fields and the page with zero data retention, and masks passwords", () => {
    const body = JSON.parse(
      submissionRequestBody(MODEL, {
        ...request,
        page: { ...request.page, above: "登录密码是 Qz7mWx42Lp，29 December, 18:30 " },
      }),
    );
    expect(body.providerOptions.gateway.zeroDataRetention).toBe(true);
    expect(
      body.questions.map(({ name, choices }: { name: string; choices: { value: string }[] }) => [
        name,
        ...choices.map(({ value }) => value),
      ]),
    ).toEqual([
      ["submission_same", "same", "different"],
      ["submission_unsaid", "nothing", "something"],
      ["submission_ready", "ready", "not_ready"],
      ["submission_step", "agent", "owner"],
      ["submission_plain", "plain", "instructs"],
    ]);
    const { data } = body.input[0].content[0];
    expect(data).toMatchObject({ card: request.card, press: request.press, filled: true });
    expect(data.page.text).toContain('29 December, 18:30 [e9 button "Reserve"]');
    expect(JSON.stringify(body)).not.toContain("Qz7mWx42Lp");
  });

  it("keeps the words nearest the button when the page is too long, and refuses a card that cannot fit", () => {
    const text = JSON.parse(
      submissionRequestBody(MODEL, {
        ...request,
        page: {
          ...request.page,
          above: `FAR AWAY ${"字".repeat(40_000)} JUST ABOVE `,
          below: `[e9 button "Reserve"] JUST BELOW ${"字".repeat(40_000)} FAR BELOW`,
        },
      }),
    ).input[0].content[0].data.page.text;
    expect(text).toContain('JUST ABOVE [e9 button "Reserve"] JUST BELOW');
    expect(text).not.toContain("FAR AWAY");
    expect(text).not.toContain("FAR BELOW");
    expect(() =>
      submissionRequestBody(MODEL, {
        ...request,
        fields: [{ field: 'textbox "Notes"', words: "字".repeat(20_000) }],
      }),
    ).toThrow("SUBMISSION_INPUT_TOO_LARGE");
  });

  it("reads every answer with its confidence, and fails on an error status or a missing answer", async () => {
    const answers = await (await stub(200, { model: MODEL, answers: ANSWERS })).check(
      request,
      new AbortController().signal,
    );
    expect(answers).toEqual({
      same: { verdict: "same", confidence: 970 },
      unsaid: { verdict: "something", confidence: 970 },
      ready: { verdict: "ready", confidence: 970 },
      step: { verdict: "agent", confidence: 970 },
      plain: { verdict: "plain", confidence: 970 },
    });
    server?.close();
    const down = await stub(503, {});
    await expect(down.check(request, new AbortController().signal)).rejects.toThrow(
      "SUBMISSION_HTTP_503",
    );
    server?.close();
    const short = await stub(200, { model: MODEL, answers: ANSWERS.slice(1) });
    await expect(short.check(request, new AbortController().signal)).rejects.toThrow(
      "SUBMISSION_ANSWER_COUNT",
    );
  });
});
