// biome-ignore-all lint/complexity/useLiteralKeys: request bodies are read as records
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import type {
  JudgmentFailure,
  JudgmentKind,
  JudgmentQuestion,
  JudgmentsConfiguration,
} from "@himawari-agent/application/runtime-port";
import { afterEach, describe, expect, it } from "vitest";
import {
  ConfiguredPiModelBindingPort,
  type JudgmentUsage,
  type ModelResponse,
  PiJudge,
} from "../src/index.js";
import { testModelEgress } from "./helpers/model-egress.js";

const JEV = "jev/jev-1.16";
const CHAT = "group/himawari-main";
const closing: (() => Promise<void>)[] = [];

afterEach(async () => {
  await Promise.all(closing.splice(0).map((close) => close()));
});

type Body = Record<string, unknown>;
type Reply = (response: ServerResponse, body: Body) => void;

function listen(server: Server): Promise<string> {
  closing.push(
    () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  );
  return new Promise((resolve) =>
    server.listen(0, "127.0.0.1", () =>
      resolve(`http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`),
    ),
  );
}

async function bodyOf(incoming: IncomingMessage): Promise<Body> {
  const chunks: Buffer[] = [];
  for await (const chunk of incoming) chunks.push(chunk as Buffer);
  return JSON.parse(Buffer.concat(chunks).toString("utf8")) as Body;
}

async function modelService(reply: Reply) {
  const seen: { readonly path: string; readonly body: Body }[] = [];
  const baseUrl = await listen(
    createServer(async (incoming, response) => {
      const body = await bodyOf(incoming);
      seen.push({ path: incoming.url ?? "", body });
      reply(response, body);
    }),
  );
  return { baseUrl, seen };
}

type Shares = Readonly<Record<string, number>>;

function decides(answers: Readonly<Record<string, Shares>>): Reply {
  return (response, body) => {
    response.writeHead(200, { "content-type": "application/json" });
    response.end(
      JSON.stringify({
        model: body["model"],
        answers: Object.fromEntries(
          Object.entries(answers).map(([id, probabilities]) => [
            id,
            {
              type: "choice",
              choice: Object.entries(probabilities).toSorted(([, a], [, b]) => b - a)[0]?.[0],
              confidence: 0.5,
              probabilities,
            },
          ]),
        ),
        usage: { input_tokens: 40, output_tokens: 12 },
      }),
    );
  };
}

const says =
  (text: string): Reply =>
  (response) => {
    response.writeHead(200, { "content-type": "application/json" });
    response.end(text);
  };

const refuses =
  (status: number, error = { type: "error", message: "no" }): Reply =>
  (response) => {
    response.writeHead(status, { "content-type": "application/json" });
    response.end(JSON.stringify({ type: "error", error }));
  };

const SETTINGS = {
  modelRef: `magpie:${JEV}`,
  minConfidence: 800,
  timeoutMs: 5_000,
} as const;

function judgeOn(baseUrl: string, options: { readonly judgments?: JudgmentsConfiguration } = {}) {
  const models = new ConfiguredPiModelBindingPort({
    descriptors: [
      {
        ref: `magpie:${CHAT}`,
        routingClass: "primary",
        priority: 1,
        provider: "magpie",
        model: CHAT,
        version: "v1",
        name: CHAT,
        api: "openai-completions",
        baseUrl,
        reasoning: true,
        thinkingLevels: ["low", "medium", "high"],
        input: ["text"],
        cost: { input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.125 },
        contextWindow: 200_000,
        maxTokens: 32_768,
        capabilities: ["text"],
        disclosure: "external_remote",
        secretRequirement: { secretRef: "k", secretVersion: "v1", purpose: "model-provider-auth" },
      },
    ],
    secretSource: { productionSuitable: true, resolve: async () => "loopback-fixture-key" },
  });
  closing.push(() => models.close());
  const outcomes: { kind: JudgmentKind; failure: string | null }[] = [];
  const sentAfter: (number | null)[] = [];
  const usages: JudgmentUsage[] = [];
  const responses: ModelResponse[] = [];
  const judge = new PiJudge({
    models,
    egress: testModelEgress(),
    judgments: options.judgments ?? { ownerIntent: SETTINGS, importDuplicate: SETTINGS },
    onOutcome: (kind, failure, askedAt, sentAt) => {
      outcomes.push({ kind, failure: failure?.message ?? null });
      sentAfter.push(sentAt === null ? null : sentAt - askedAt);
    },
    onResponse: (response) => responses.push(response),
    onUsage: (usage) => usages.push(usage),
  });
  return { judge, outcomes, responses, sentAfter, usages };
}

const QUESTION: JudgmentQuestion<"explicit" | "not_explicit"> = {
  kind: "ownerIntent",
  instructions: "这道题问：用户是不是明说了要做这件事？",
  choices: ["explicit", "not_explicit"],
  data: { ownerWords: ["明天早上九点提醒我交房租"] },
};

const failureOf = (promise: Promise<unknown>) =>
  promise.then(
    () => null,
    (error: JudgmentFailure) => error.message,
  );

describe("PiJudge", () => {
  it("asks the configured decision model for one of the given choices and takes its probability as the confidence", async () => {
    const service = await modelService(
      decides({ judgment: { explicit: 0.95, not_explicit: 0.05 } }),
    );
    const { judge, outcomes, usages } = judgeOn(service.baseUrl);

    expect(await judge.judge(QUESTION)).toEqual({
      choice: "explicit",
      confidence: 950,
      chances: { explicit: 950, not_explicit: 50 },
    });

    expect(service.seen).toEqual([
      {
        path: "/v1/systemone",
        body: {
          model: JEV,
          state: QUESTION.data,
          questions: {
            judgment: {
              type: "choice",
              instructions: expect.stringContaining(QUESTION.instructions),
              criteria: { explicit: "", not_explicit: "" },
            },
          },
        },
      },
    ]);
    expect(outcomes).toEqual([{ kind: "ownerIntent", failure: null }]);
    expect(usages).toEqual([
      {
        provider: "magpie",
        model: JEV,
        inputTokens: 40,
        outputTokens: 12,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
      },
    ]);
  });

  it("REVERSE: never rounds a probability up to a threshold it did not reach", async () => {
    const service = await modelService(
      decides({ judgment: { explicit: 0.8999, not_explicit: 0.1001 } }),
    );
    expect((await judgeOn(service.baseUrl).judge.judge(QUESTION)).confidence).toBe(899);
  });

  it("masks secrets in what it sends", async () => {
    const secret = `ghp_${"a1B2".repeat(9)}`;
    const service = await modelService(decides({ judgment: { explicit: 0.1, not_explicit: 0.9 } }));
    const { judge } = judgeOn(service.baseUrl);

    await judge.judge({ ...QUESTION, data: { ownerWords: [`令牌是 ${secret}`] } });

    expect(service.seen).toHaveLength(1);
    expect(JSON.stringify(service.seen[0]?.body)).not.toContain(secret);
  });

  const PICTURE = { mimeType: "image/jpeg", data: "/9j/4AAQSkZJRg==" };

  it("shows the pictures before what is said about them, unchanged, and still masks the words", async () => {
    const secret = `ghp_${"a1B2".repeat(9)}`;
    const service = await modelService(decides({ judgment: { explicit: 0.1, not_explicit: 0.9 } }));
    const { judge } = judgeOn(service.baseUrl);
    const later = { mimeType: "image/png", data: "iVBORw0KGgo=" };

    await judge.judge({
      ...QUESTION,
      data: { step: `令牌是 ${secret}` },
      pictures: [PICTURE, later],
    });

    const [asked] = service.seen;
    expect(asked?.body["state"]).toEqual([
      { type: "image_url", image_url: { url: `data:image/jpeg;base64,${PICTURE.data}` } },
      { type: "image_url", image_url: { url: `data:image/png;base64,${later.data}` } },
      { step: expect.stringContaining("令牌是") },
    ]);
    expect(JSON.stringify(asked?.body)).not.toContain(secret);
  });

  it("REVERSE: without pictures, or with an empty list of them, what is sent stays as it was", async () => {
    const service = await modelService(decides({ judgment: { explicit: 0.1, not_explicit: 0.9 } }));
    const { judge } = judgeOn(service.baseUrl);
    await judge.judge(QUESTION);
    await judge.judge({ ...QUESTION, pictures: [] });
    expect(service.seen.map(({ body }) => body["state"])).toEqual([QUESTION.data, QUESTION.data]);
  });

  const SEVERAL = {
    kind: "importDuplicate",
    instructions: "每一条各问一次",
    choices: ["m0", "m1", "none"],
    ids: ["c0", "c1"],
    data: {},
  } as const;

  it("asks about several items in one call, naming in each question the item it is about", async () => {
    const service = await modelService(
      decides({ c0: { m0: 0.05, m1: 0.9, none: 0.05 }, c1: { m0: 0.1, m1: 0.1, none: 0.8 } }),
    );
    const { judge } = judgeOn(service.baseUrl);

    expect([...(await judge.judgeEach(SEVERAL))]).toEqual([
      ["c0", { choice: "m1", confidence: 900, chances: { m0: 50, m1: 900, none: 50 } }],
      ["c1", { choice: "none", confidence: 800, chances: { m0: 100, m1: 100, none: 800 } }],
    ]);
    expect(service.seen).toHaveLength(1);
    const { questions } = service.seen[0]?.body as {
      readonly questions: Readonly<Record<string, { readonly instructions: string }>>;
    };
    expect(Object.keys(questions)).toEqual(["c0", "c1"]);
    for (const [id, { instructions }] of Object.entries(questions)) {
      expect(instructions).toContain(SEVERAL.instructions);
      expect(instructions).toContain(`id 是 ${id} 的那一条`);
    }
  });

  const TOGETHER = {
    kind: "importDuplicate",
    asks: {
      total: { instructions: "总价对不对", choices: ["final", "not_final"] },
      goods: { instructions: "是不是买东西", choices: ["buys", "moves_money"] },
    },
    data: { page: "合计 ¥3,480" },
  } as const;

  it("asks different questions about the same thing in one call, each with its own choices", async () => {
    const service = await modelService(
      decides({ total: { final: 0.97, not_final: 0.03 }, goods: { buys: 0.2, moves_money: 0.8 } }),
    );
    const { judge } = judgeOn(service.baseUrl);

    expect(await judge.judgeTogether(TOGETHER)).toEqual({
      total: { choice: "final", confidence: 970, chances: { final: 970, not_final: 30 } },
      goods: { choice: "moves_money", confidence: 800, chances: { buys: 200, moves_money: 800 } },
    });
    expect(service.seen).toHaveLength(1);
    expect(service.seen[0]?.body).toMatchObject({
      state: { page: "合计 ¥3,480" },
      questions: {
        total: {
          instructions: expect.stringMatching(/^总价对不对/u),
          criteria: { final: "", not_final: "" },
        },
        goods: {
          instructions: expect.stringMatching(/^是不是买东西/u),
          criteria: { buys: "", moves_money: "" },
        },
      },
    });
  });

  it("REVERSE: refuses the whole call when one question is answered with another's choice", async () => {
    const service = await modelService(
      decides({ total: { final: 0.97, not_final: 0.03 }, goods: { final: 0.97, not_final: 0.03 } }),
    );
    const { judge } = judgeOn(service.baseUrl);

    expect(await failureOf(judge.judgeTogether(TOGETHER))).toBe("JUDGMENT_ANSWER_INVALID");
  });

  it.each([
    ["an item left unanswered", { c0: { m0: 0.9, m1: 0.05, none: 0.05 } }],
    [
      "a choice that was not offered",
      { c0: { m7: 0.9, m0: 0.05, m1: 0.03, none: 0.02 }, c1: { m0: 0, m1: 0, none: 1 } },
    ],
    [
      "a probability out of range",
      { c0: { m0: 1.4, m1: 0, none: 0 }, c1: { m0: 0, m1: 0, none: 1 } },
    ],
    ["an option without a probability", { c0: { m0: 0.9 }, c1: { m0: 0, m1: 0, none: 1 } }],
  ])("REVERSE: refuses %s", async (_name, answers) => {
    const service = await modelService(decides(answers as Readonly<Record<string, Shares>>));
    const { judge } = judgeOn(service.baseUrl);

    expect(await failureOf(judge.judgeEach(SEVERAL))).toBe("JUDGMENT_ANSWER_INVALID");
  });

  it("REVERSE: refuses an answer whose own probabilities favour another option", async () => {
    const service = await modelService(
      says(
        JSON.stringify({
          answers: {
            judgment: {
              type: "choice",
              choice: "explicit",
              confidence: 0.9,
              probabilities: { explicit: 0.3, not_explicit: 0.7 },
            },
          },
        }),
      ),
    );
    const { judge } = judgeOn(service.baseUrl);
    expect(await failureOf(judge.judge(QUESTION))).toBe("JUDGMENT_ANSWER_INVALID");
  });

  it.each([
    ["words that are not an answer", says("我觉得是"), "JUDGMENT_ANSWER_INVALID"],
    ["an answer cut off", says('{"answers":{"judgm'), "JUDGMENT_ANSWER_INVALID"],
    ["an exhausted allowance", refuses(402), "JUDGMENT_REFUSED_402"],
    ["a model the gateway does not know", refuses(404), "JUDGMENT_REFUSED_404"],
  ])("REVERSE: %s is no answer", async (_name, reply, code) => {
    const service = await modelService(reply);
    const { judge, outcomes } = judgeOn(service.baseUrl);

    expect(await failureOf(judge.judge(QUESTION))).toBe(code);
    expect(outcomes).toEqual([{ kind: "ownerIntent", failure: code }]);
  });

  it.each([
    [
      "a spent allowance",
      refuses(400, {
        type: "invalid_request_error",
        message: "Your credit balance is too low to access the Anthropic API.",
      }),
      { status: 400, refusal: { reason: "quota_exceeded" } },
    ],
    [
      "REVERSE: a badly written question, which says nothing about the model",
      refuses(400, { type: "invalid_request_error", message: "messages: field required" }),
      { status: 400, refusal: { reason: null } },
    ],
    [
      "REVERSE: an answer",
      decides({ judgment: { explicit: 0.95, not_explicit: 0.05 } }),
      { status: 200, refusal: null },
    ],
  ])("[ADR-0363-D1] tells which model answered and how: %s", async (_name, reply, told) => {
    const service = await modelService(reply);
    const { judge, responses } = judgeOn(service.baseUrl);

    await failureOf(judge.judge(QUESTION));

    expect(responses).toEqual([
      expect.objectContaining({
        modelRef: `magpie:${JEV}`,
        status: told.status,
        refusal: told.refusal === null ? null : expect.objectContaining(told.refusal),
      }),
    ]);
  });

  it("[I-261224-r0w5] says it was refused, not timed out, when the service asks for a longer wait than the question has", async () => {
    const service = await modelService((response) => {
      response.writeHead(429, { "content-type": "application/json", "retry-after": "30" });
      response.end("{}");
    });
    const { judge, outcomes } = judgeOn(service.baseUrl);

    expect(await failureOf(judge.judge(QUESTION))).toBe("JUDGMENT_REFUSED_429");
    expect(outcomes).toEqual([{ kind: "ownerIntent", failure: "JUDGMENT_REFUSED_429" }]);
    expect(service.seen).toHaveLength(1);
  });

  it("asks once more when the service is only briefly busy", async () => {
    let first = true;
    const service = await modelService((response, body) => {
      if (!first)
        return decides({ judgment: { explicit: 0.95, not_explicit: 0.05 } })(response, body);
      first = false;
      response.writeHead(429, { "content-type": "application/json", "retry-after-ms": "50" });
      response.end("{}");
    });
    const { judge } = judgeOn(service.baseUrl);

    expect(await judge.judge(QUESTION)).toEqual({
      choice: "explicit",
      confidence: 950,
      chances: { explicit: 950, not_explicit: 50 },
    });
    expect(service.seen).toHaveLength(2);
  });

  it("stops waiting when the time for that kind is up", async () => {
    const service = await modelService(() => undefined);
    const { judge, outcomes } = judgeOn(service.baseUrl, {
      judgments: { ownerIntent: { ...SETTINGS, timeoutMs: 200 } },
    });

    expect(await failureOf(judge.judge(QUESTION))).toBe("JUDGMENT_TIMED_OUT");
    expect(outcomes).toEqual([{ kind: "ownerIntent", failure: "JUDGMENT_TIMED_OUT" }]);
  });

  it("[I-261229-z7fb] says how long a question waited before it left us, and that one never sent did not leave", async () => {
    const service = await modelService(() => undefined);
    const timeoutMs = 200;
    const waiting = judgeOn(service.baseUrl, {
      judgments: { ownerIntent: { ...SETTINGS, timeoutMs } },
    });
    expect(await failureOf(waiting.judge.judge(QUESTION))).toBe("JUDGMENT_TIMED_OUT");
    expect(waiting.sentAfter).toEqual([expect.any(Number)]);

    const nowhere = judgeOn(service.baseUrl, {
      judgments: { ownerIntent: { ...SETTINGS, modelRef: "nowhere:jev" } },
    });
    await failureOf(nowhere.judge.judge(QUESTION));
    expect(nowhere.sentAfter).toEqual([null]);
  });

  it("does not count a question its caller gave up on as a failure", async () => {
    const service = await modelService(() => undefined);
    const { judge, outcomes } = judgeOn(service.baseUrl);
    const caller = new AbortController();
    const asked = failureOf(judge.judge(QUESTION, caller.signal));
    setTimeout(() => caller.abort(), 100);

    expect(await asked).toBe("JUDGMENT_CANCELLED");
    expect(outcomes).toEqual([]);
  });

  it("refuses a model that is not on this gateway, and sends nothing for a kind that is not configured", async () => {
    const service = await modelService(says("{}"));
    const { judge } = judgeOn(service.baseUrl, {
      judgments: { ownerIntent: { ...SETTINGS, modelRef: "elsewhere:jev/jev-1.16" } },
    });

    expect(await failureOf(judge.judge(QUESTION))).toBe("JUDGMENT_MODEL_MISSING");
    expect(await failureOf(judge.judge({ ...QUESTION, kind: "outsideEffect" }))).toBe(
      "JUDGMENT_NOT_CONFIGURED",
    );
    expect(service.seen).toHaveLength(0);
  });
});
