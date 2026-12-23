// biome-ignore-all lint/complexity/useLiteralKeys: request bodies are read as records
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import type {
  JudgmentFailure,
  JudgmentKind,
  JudgmentQuestion,
  JudgmentsConfiguration,
} from "@himawari-agent/application/runtime-port";
import {
  JUDGMENT_ANSWER,
  JUDGMENT_ANSWER_EACH,
  JUDGMENT_ANSWER_EACH_REASON_FIRST,
  JUDGMENT_ANSWER_REASON_FIRST,
  promptCatalogEntries,
  TRUSTED_PROMPT_TEXTS,
} from "@himawari-agent/prompt-catalog";
import { afterEach, describe, expect, it } from "vitest";
import {
  ConfiguredPiModelBindingPort,
  type JudgmentUsage,
  type ModelResponse,
  PiJudge,
} from "../src/index.js";
import { testModelEgress } from "./helpers/model-egress.js";

const HAIKU = "claude-2/claude-haiku-5-5";
const ALWAYS_THINKS = "claude-2/claude-sonnet-5-5";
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

const event = (type: string, data: Body) =>
  `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`;

function claudeSays(text: string, stopReason = "end_turn"): Reply {
  return (response, body) => {
    response.writeHead(200, { "content-type": "text/event-stream" });
    response.end(
      [
        event("message_start", {
          message: {
            id: "msg-1",
            type: "message",
            role: "assistant",
            model: body["model"],
            content: [],
            stop_reason: null,
            usage: { input_tokens: 40, output_tokens: 0 },
          },
        }),
        event("content_block_start", { index: 0, content_block: { type: "text", text: "" } }),
        event("content_block_delta", { index: 0, delta: { type: "text_delta", text } }),
        event("content_block_stop", { index: 0 }),
        event("message_delta", {
          delta: { stop_reason: stopReason },
          usage: { output_tokens: 12 },
        }),
        event("message_stop", {}),
      ].join(""),
    );
  };
}

function chatSays(text: string): Reply {
  return (response, body) => {
    const chunk = (value: Body) =>
      `data: ${JSON.stringify({ id: "c-1", object: "chat.completion.chunk", created: 1, model: body["model"], ...value })}\n\n`;
    response.writeHead(200, { "content-type": "text/event-stream" });
    response.end(
      [
        chunk({ choices: [{ index: 0, delta: { role: "assistant", content: text } }] }),
        chunk({ choices: [{ index: 0, delta: {}, finish_reason: "stop" }] }),
        chunk({ choices: [], usage: { prompt_tokens: 40, completion_tokens: 12 } }),
        "data: [DONE]\n\n",
      ].join(""),
    );
  };
}

const refuses =
  (status: number, error = { type: "error", message: "no" }): Reply =>
  (response) => {
    response.writeHead(status, { "content-type": "application/json" });
    response.end(JSON.stringify({ type: "error", error }));
  };

const SETTINGS = {
  modelRef: `magpie:${HAIKU}`,
  reasonFirst: false,
  minConfidence: 800,
  timeoutMs: 5_000,
} as const;

function judgeOn(
  baseUrl: string,
  options: {
    readonly judgments?: JudgmentsConfiguration;
    readonly native?: boolean;
    readonly model?: string;
  } = {},
) {
  const model = options.model ?? HAIKU;
  const models = new ConfiguredPiModelBindingPort({
    descriptors: [
      {
        ref: `magpie:${model}`,
        routingClass: "primary",
        priority: 1,
        provider: "magpie",
        model,
        version: "v1",
        name: model,
        api: "openai-completions",
        ...(options.native === false ? {} : { nativeApi: "anthropic-messages" as const }),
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
  const usages: JudgmentUsage[] = [];
  const responses: ModelResponse[] = [];
  const judge = new PiJudge({
    models,
    egress: testModelEgress(),
    judgments: options.judgments ?? { ownerIntent: SETTINGS, importDuplicate: SETTINGS },
    onOutcome: (kind, failure) => outcomes.push({ kind, failure: failure?.message ?? null }),
    onResponse: (response) => responses.push(response),
    onUsage: (usage) => usages.push(usage),
  });
  return { judge, outcomes, responses, usages };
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
  it("asks the configured Claude model for one of the given choices, without thinking, and turns its own confidence into per mille", async () => {
    const service = await modelService(
      claudeSays(JSON.stringify({ choice: "explicit", confidence: 95 })),
    );
    const { judge, outcomes, usages } = judgeOn(service.baseUrl);

    const answer = await judge.judge(QUESTION);

    expect(answer).toEqual({ choice: "explicit", confidence: 950 });
    expect(service.seen).toHaveLength(1);
    const { path, body } = service.seen[0] as (typeof service.seen)[number];
    expect(path).toContain("/v1/messages");
    expect(body["model"]).toBe(HAIKU);
    expect(body["thinking"]).toEqual({ type: "disabled" });
    expect(body["output_config"]).toEqual({
      format: {
        type: "json_schema",
        schema: {
          type: "object",
          properties: {
            choice: { type: "string", enum: ["explicit", "not_explicit"] },
            confidence: { type: "integer" },
          },
          required: ["choice", "confidence"],
          additionalProperties: false,
        },
      },
    });
    expect(JSON.stringify(body["system"])).toContain(QUESTION.instructions);
    expect(JSON.stringify(body["messages"])).toContain("明天早上九点提醒我交房租");
    expect(outcomes).toEqual([{ kind: "ownerIntent", failure: null }]);
    expect(usages).toEqual([
      expect.objectContaining({
        provider: "magpie",
        model: HAIKU,
        inputTokens: 40,
        outputTokens: 12,
      }),
    ]);
  });

  it("[ADR-0396] gives a model that cannot stop thinking its least effort, and room to think before the answer", async () => {
    const service = await modelService(
      claudeSays(JSON.stringify({ choice: "explicit", confidence: 95 })),
    );
    const { judge } = judgeOn(service.baseUrl, {
      model: ALWAYS_THINKS,
      judgments: { ownerIntent: { ...SETTINGS, modelRef: `magpie:${ALWAYS_THINKS}` } },
    });

    expect(await judge.judge(QUESTION)).toEqual({ choice: "explicit", confidence: 950 });

    const { body } = service.seen[0] as (typeof service.seen)[number];
    expect(body["thinking"]).toMatchObject({ type: "adaptive" });
    expect(body["output_config"]).toMatchObject({
      effort: "low",
      format: { type: "json_schema" },
    });
    expect(body["max_tokens"]).toBeGreaterThanOrEqual(4_000);
  });

  it("asks for the reason before the choice when that kind is configured so", async () => {
    const service = await modelService(
      claudeSays(JSON.stringify({ reason: "对得上", choice: "not_explicit", confidence: 60 })),
    );
    const { judge } = judgeOn(service.baseUrl, {
      judgments: { ownerIntent: { ...SETTINGS, reasonFirst: true } },
    });

    expect(await judge.judge(QUESTION)).toEqual({ choice: "not_explicit", confidence: 600 });
    const { format } = service.seen[0]?.body["output_config"] as {
      format: { schema: { properties: Body } };
    };
    expect(Object.keys(format.schema.properties)).toEqual(["reason", "choice", "confidence"]);
  });

  it("asks a model that only speaks Chat Completions for the same shape", async () => {
    const service = await modelService(
      chatSays(JSON.stringify({ choice: "explicit", confidence: 100 })),
    );
    const { judge } = judgeOn(service.baseUrl, { native: false });

    expect(await judge.judge(QUESTION)).toEqual({ choice: "explicit", confidence: 1_000 });
    const { path, body } = service.seen[0] as (typeof service.seen)[number];
    expect(path).toBe("/v1/chat/completions");
    expect(body["reasoning_effort"]).toBe("none");
    expect(body["response_format"]).toMatchObject({ type: "json_schema" });
  });

  it("ends every question with words the catalog knows and the way out never masks", () => {
    const endings = [
      JUDGMENT_ANSWER,
      JUDGMENT_ANSWER_REASON_FIRST,
      JUDGMENT_ANSWER_EACH,
      JUDGMENT_ANSWER_EACH_REASON_FIRST,
    ];
    const known = promptCatalogEntries().map(({ id }) => id);
    for (const { id, text } of endings) {
      expect(known).toContain(id);
      expect(TRUSTED_PROMPT_TEXTS).toContain(text);
    }
  });

  it("masks secrets in what it sends", async () => {
    const secret = `ghp_${"a1B2".repeat(9)}`;
    const service = await modelService(
      claudeSays(JSON.stringify({ choice: "not_explicit", confidence: 90 })),
    );
    const { judge } = judgeOn(service.baseUrl);

    await judge.judge({ ...QUESTION, data: { ownerWords: [`令牌是 ${secret}`] } });

    expect(service.seen).toHaveLength(1);
    expect(JSON.stringify(service.seen[0]?.body)).not.toContain(secret);
  });

  it("answers several items in one call and leaves an unanswered one out", async () => {
    const service = await modelService(
      claudeSays(
        JSON.stringify({
          answers: [
            { id: "c0", choice: "m1", confidence: 90 },
            { id: "c2", choice: "none", confidence: 80 },
          ],
        }),
      ),
    );
    const { judge } = judgeOn(service.baseUrl);

    const answers = await judge.judgeEach({
      kind: "importDuplicate",
      instructions: "每一条各问一次",
      choices: ["m0", "m1", "none"],
      ids: ["c0", "c1", "c2"],
      data: {},
    });

    expect([...answers]).toEqual([
      ["c0", { choice: "m1", confidence: 900 }],
      ["c2", { choice: "none", confidence: 800 }],
    ]);
    expect(JSON.stringify(service.seen[0]?.body["output_config"])).not.toContain("m1");
  });

  it.each([
    ["an item nobody asked about", { id: "c9", choice: "m0", confidence: 90 }],
    ["a choice that was not offered", { id: "c0", choice: "m7", confidence: 90 }],
    ["a confidence out of range", { id: "c0", choice: "m0", confidence: 101 }],
  ])("REVERSE: refuses %s", async (_name, answer) => {
    const service = await modelService(claudeSays(JSON.stringify({ answers: [answer] })));
    const { judge } = judgeOn(service.baseUrl);

    expect(
      await failureOf(
        judge.judgeEach({
          kind: "importDuplicate",
          instructions: "每一条各问一次",
          choices: ["m0", "none"],
          ids: ["c0"],
          data: {},
        }),
      ),
    ).toBe("JUDGMENT_ANSWER_INVALID");
  });

  it.each([
    ["words that are not an answer", claudeSays("我觉得是"), "JUDGMENT_ANSWER_INVALID"],
    ["an answer cut off", claudeSays('{"choice":"expl', "max_tokens"), "JUDGMENT_ANSWER_INVALID"],
    ["an exhausted allowance", refuses(402), "JUDGMENT_REFUSED_402"],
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
      claudeSays(JSON.stringify({ choice: "explicit", confidence: 95 })),
      { status: 200, refusal: null },
    ],
  ])("[ADR-0363-D1] tells which model answered and how: %s", async (_name, reply, told) => {
    const service = await modelService(reply);
    const { judge, responses } = judgeOn(service.baseUrl);

    await failureOf(judge.judge(QUESTION));

    expect(responses).toEqual([
      expect.objectContaining({
        modelRef: `magpie:${HAIKU}`,
        status: told.status,
        refusal: told.refusal === null ? null : expect.objectContaining(told.refusal),
      }),
    ]);
  });

  it("REVERSE: a model that declines gives no answer, though the connection is well and the question still cost", async () => {
    const service = await modelService(claudeSays("", "refusal"));
    const { judge, outcomes, usages } = judgeOn(service.baseUrl);

    expect(await failureOf(judge.judge(QUESTION))).toBe("JUDGMENT_DECLINED");
    expect(outcomes).toEqual([{ kind: "ownerIntent", failure: null }]);
    expect(usages).toHaveLength(1);
  });

  it("stops waiting when the time for that kind is up", async () => {
    const service = await modelService(() => undefined);
    const { judge, outcomes } = judgeOn(service.baseUrl, {
      judgments: { ownerIntent: { ...SETTINGS, timeoutMs: 200 } },
    });

    expect(await failureOf(judge.judge(QUESTION))).toBe("JUDGMENT_TIMED_OUT");
    expect(outcomes).toEqual([{ kind: "ownerIntent", failure: "JUDGMENT_TIMED_OUT" }]);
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

  it("names a model that is no longer in the catalogue, and sends nothing for a kind that is not configured", async () => {
    const service = await modelService(claudeSays("{}"));
    const { judge } = judgeOn(service.baseUrl, {
      judgments: { ownerIntent: { ...SETTINGS, modelRef: "magpie:claude-2/gone" } },
    });

    expect(await failureOf(judge.judge(QUESTION))).toBe("JUDGMENT_MODEL_MISSING");
    expect(await failureOf(judge.judge({ ...QUESTION, kind: "outsideEffect" }))).toBe(
      "JUDGMENT_NOT_CONFIGURED",
    );
    expect(service.seen).toHaveLength(0);
  });
});
