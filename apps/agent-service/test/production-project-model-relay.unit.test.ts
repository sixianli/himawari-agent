import { createHmac } from "node:crypto";
import { createServer, type IncomingHttpHeaders, request, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { ModelEgress } from "@himawari-agent/application";
import {
  encodeProjectLine,
  PROJECT_LINE_HEADER,
  type ProjectLine,
} from "@himawari-agent/runtime-sandbox/computers";
import { afterEach, describe, expect, it } from "vitest";
import {
  createProjectModelRelay,
  type ProjectModelAdmission,
  type ProjectModelOutcome,
} from "../src/production-project-model-relay.ts";

const LINE: ProjectLine = { ownerId: "owner-1", project: "shop", line: "one" };
const KEY = "real-key-0123456789";
const PASSWORD = 'Tr0ub4dor"3x-Quoted';
const servers: Server[] = [];
const egress = new ModelEgress({
  key: async () => new Uint8Array([7, 7, 7, 7]),
  sign: (key, message) => new Uint8Array(createHmac("sha256", key).update(message).digest()),
});

afterEach(async () => {
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});

async function listen(server: Server): Promise<string> {
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

interface Seen {
  readonly path: string | undefined;
  readonly headers: IncomingHttpHeaders;
  readonly body: Record<string, unknown>;
}

async function setup(
  answer: {
    status?: number;
    body: string | readonly string[] | ((sent: string) => string | readonly string[]);
    hold?: boolean;
    repeat?: { readonly part: string; readonly everyMs: number; readonly times?: number };
    silentMs?: number;
  },
  refused?: Extract<ProjectModelAdmission, { allowed: false }>,
) {
  const seen: Seen[] = [];
  const outcomes: ProjectModelOutcome[] = [];
  const answers: { readonly status: number }[] = [];
  const failures: unknown[] = [];
  let upstreamClosed = false;
  const upstream = await listen(
    createServer((incoming, response) => {
      let text = "";
      incoming.on("data", (data) => {
        text += data;
      });
      incoming.on("end", () => {
        seen.push({ path: incoming.url, headers: incoming.headers, body: JSON.parse(text) });
        response.writeHead(answer.status ?? 200, { "content-type": "text/event-stream" });
        const body = typeof answer.body === "function" ? answer.body(text) : answer.body;
        for (const part of [body].flat()) response.write(part);
        const { repeat } = answer;
        if (repeat) {
          let sent = 0;
          const beat = setInterval(() => {
            response.write(repeat.part);
            sent += 1;
            if (sent !== repeat.times) return;
            clearInterval(beat);
            response.end();
          }, repeat.everyMs);
          response.once("close", () => {
            clearInterval(beat);
            upstreamClosed = true;
          });
        } else if (!answer.hold) response.end();
      });
    }),
  );
  const relay = await listen(
    createServer(
      createProjectModelRelay({
        maximumRequestBytes: 1024,
        ...(answer.silentMs ? { silentMs: answer.silentMs } : {}),
        onFailure: (error) => failures.push(error),
        exchange: () => egress.exchange(),
        admit: async () =>
          refused ?? {
            allowed: true,
            model: "chosen",
            baseUrl: `${upstream}/v1`,
            secret: KEY,
            signal: new AbortController().signal,
            answered: (response) => {
              answers.push(response);
            },
            settle: async (outcome) => {
              outcomes.push(outcome);
            },
          },
      }),
    ),
  );
  const send = (
    path: string,
    body: string,
    headers: Record<string, string> = { [PROJECT_LINE_HEADER]: encodeProjectLine(LINE) },
  ) => fetch(`${relay}${path}`, { method: "POST", body, headers });
  return {
    relay,
    send,
    seen,
    outcomes,
    answers,
    failures,
    upstreamClosed: () => upstreamClosed,
  };
}

const event = (body: object) => `data: ${JSON.stringify(body)}\n\n`;

describe("项目电脑的模型请求换钥匙和记账", () => {
  it("Messages 接口：真钥匙只在往外发时换上，流里的用量记成一笔", async () => {
    const usage = event({
      type: "message_start",
      message: {
        usage: {
          input_tokens: 10,
          output_tokens: 1,
          cache_read_input_tokens: 300,
          cache_creation_input_tokens: 20,
        },
      },
    });
    const { send, seen, outcomes } = await setup({
      body: [
        usage.slice(0, 40),
        usage.slice(40),
        event({ type: "message_delta", usage: { output_tokens: 55 } }),
      ],
    });
    const response = await send("/v1/messages", '{"model":"chosen","messages":[],"stream":true}', {
      [PROJECT_LINE_HEADER]: encodeProjectLine(LINE),
      "x-api-key": "not-a-key",
      authorization: "Bearer not-a-key",
      "anthropic-version": "2023-06-01",
      cookie: "private",
    });
    expect(await response.text()).toContain("message_delta");
    expect(seen[0]?.path).toBe("/v1/messages");
    expect(seen[0]?.headers).toMatchObject({
      "x-api-key": KEY,
      "anthropic-version": "2023-06-01",
    });
    for (const name of ["authorization", "cookie", PROJECT_LINE_HEADER])
      expect(seen[0]?.headers).not.toHaveProperty(name);
    expect(outcomes).toEqual([
      {
        kind: "used",
        complete: true,
        usage: { inputTokens: 10, outputTokens: 55, cacheReadTokens: 300, cacheWriteTokens: 20 },
      },
    ]);
  });

  it("Chat Completions 接口：没要用量也替它要上，命中缓存的部分分开记", async () => {
    const { send, seen, outcomes } = await setup({
      body: event({
        choices: [],
        usage: {
          prompt_tokens: 100,
          completion_tokens: 7,
          prompt_tokens_details: { cached_tokens: 40 },
        },
      }),
    });
    await (
      await send("/v1/chat/completions", '{"model":"chosen","messages":[],"stream":true}')
    ).text();
    expect(seen[0]?.headers.authorization).toBe(`Bearer ${KEY}`);
    expect(seen[0]?.body["stream_options"]).toEqual({ include_usage: true });
    expect(outcomes).toEqual([
      {
        kind: "used",
        complete: true,
        usage: { inputTokens: 60, outputTokens: 7, cacheReadTokens: 40, cacheWriteTokens: 0 },
      },
    ]);
  });

  it("反向：没写哪条线、别的地址、不是 JSON、太大、超出上限的，都不往外发", async () => {
    const { send, seen } = await setup({ body: "" });
    expect((await send("/v1/messages", "{}", {})).status).toBe(401);
    expect((await send("/v1/models", "{}")).status).toBe(404);
    expect((await send("/v1/messages", "nope")).status).toBe(400);
    expect((await send("/v1/messages", JSON.stringify({ a: "x".repeat(2000) }))).status).toBe(413);
    expect(seen).toEqual([]);
    const full = await setup(
      { body: "" },
      { allowed: false, httpStatus: 402, code: "PROJECT_BUDGET_REACHED", message: "到上限了" },
    );
    const refused = await full.send("/v1/messages", '{"model":"chosen","messages":[]}');
    expect(refused.status).toBe(402);
    expect(await refused.text()).toContain("PROJECT_BUDGET_REACHED");
    expect(full.seen).toEqual([]);
  });

  it("反向：换成别的模型不放行，占的额度退回", async () => {
    const { send, seen, outcomes } = await setup({ body: "" });
    expect((await send("/v1/messages", '{"model":"expensive"}')).status).toBe(403);
    expect(seen).toEqual([]);
    expect(outcomes).toEqual([{ kind: "refused", httpStatus: 403 }]);
  });

  it("反向：上游报错里带着真钥匙，也不会传进电脑", async () => {
    const { send, outcomes, answers } = await setup({ status: 401, body: `bad key ${KEY}` });
    const response = await send("/v1/messages", '{"model":"chosen","messages":[]}');
    expect(response.status).toBe(401);
    expect(await response.text()).toBe("bad key [key]");
    expect(outcomes).toEqual([{ kind: "refused", httpStatus: 401 }]);
    expect(answers).toMatchObject([
      { status: 401, refusal: { reason: "key_rejected", words: "bad key [key]" } },
    ]);
  });

  it("中途叫停：上游也停下，已经报出的用量照记，标成没完；没报用量的记成不确定", async () => {
    for (const [body, expected] of [
      [
        event({ message: { usage: { input_tokens: 9, output_tokens: 2 } } }),
        {
          kind: "used",
          complete: false,
          usage: { inputTokens: 9, outputTokens: 2, cacheReadTokens: 0, cacheWriteTokens: 0 },
        },
      ],
      [
        event({ type: "ping" }),
        {
          kind: "estimated",
          usage: { inputTokens: 16, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 },
        },
      ],
    ] as const) {
      const { relay, outcomes } = await setup({ body, hold: true });
      await new Promise<void>((resolve, reject) => {
        const sent = request(
          `${relay}/v1/messages`,
          { method: "POST", headers: { [PROJECT_LINE_HEADER]: encodeProjectLine(LINE) } },
          (response) => {
            response.once("data", () => {
              response.destroy();
              resolve();
            });
          },
        );
        sent.once("error", reject);
        sent.end('{"model":"chosen","messages":[],"stream":true}');
      });
      await expect.poll(() => outcomes).toEqual([expected]);
    }
  });

  describe("[I-261223-dwv9] 答到一半被停下的那一次，花了多少照这条线上一次的实际数推", () => {
    const said = (role: string, content: string) => ({ role, content });
    const asking = (messages: readonly object[]) =>
      JSON.stringify({ model: "chosen", stream: true, messages });
    const token = event({ choices: [{ delta: { content: "字" } }] });
    const first = [said("user", "做一个网站".repeat(20))];
    const goingOn = [...first, said("assistant", "好"), said("user", "接着做")];
    const broken = async (
      next: readonly object[],
      reported: { readonly cached_tokens: number },
    ) => {
      let calls = 0;
      const bench = await setup({
        body: () => {
          calls += 1;
          return calls === 1
            ? [
                ...Array.from({ length: 10 }, () => token),
                event({
                  usage: {
                    prompt_tokens: 100,
                    completion_tokens: 10,
                    prompt_tokens_details: reported,
                  },
                }),
              ]
            : Array.from({ length: 5 }, () => token);
        },
      });
      const { send, outcomes } = bench;
      await (await send("/v1/chat/completions", asking(first))).text();
      await (await send("/v1/chat/completions", asking(next))).text();
      expect(outcomes.map(({ kind }) => kind)).toEqual(["used", "estimated"]);
      return (outcomes[1] as Extract<ProjectModelOutcome, { kind: "estimated" }>).usage;
    };

    it("接着上一次往下说的：前文算命中缓存，只有新添的按原价，答了多少照上一次的字节数折算", async () => {
      const usage = await broken(goingOn, { cached_tokens: 40 });
      expect(usage.cacheReadTokens).toBe(100);
      expect(usage.inputTokens).toBeGreaterThan(0);
      expect(usage.inputTokens).toBeLessThan(40);
      expect(usage.outputTokens).toBeGreaterThanOrEqual(3);
      expect(usage.outputTokens).toBeLessThanOrEqual(5);
    });

    it.each([
      ["前文换过了", [said("user", "换了一段从头说".repeat(20)), ...goingOn.slice(1)], 40],
      ["模型那边从来没报过命中缓存", goingOn, 0],
    ] as const)("反向：%s，全部按原价算", async (_name, next, cached) => {
      const usage = await broken(next, { cached_tokens: cached });
      expect(usage.cacheReadTokens).toBe(0);
      expect(usage.inputTokens).toBeGreaterThan(100);
    });
  });

  const MESSAGES = ["/v1/messages", '{"model":"chosen","messages":[],"stream":true}'] as const;
  const COMPLETIONS = [
    "/v1/chat/completions",
    '{"model":"chosen","messages":[],"stream":true}',
  ] as const;

  it.each([
    ["DeepSeek 的保活注释", COMPLETIONS, ": keep-alive\n\n"],
    ["Messages 接口的 ping", MESSAGES, 'event: ping\ndata: {"type": "ping"}\n\n'],
    ["空行", COMPLETIONS, "\n"],
  ])(
    "模型那边只报平安、一个字不答（%s）：到时限就断开，让电脑里的 Pi 重问",
    async (_name, [path, body], part) => {
      const { send, outcomes, failures, upstreamClosed } = await setup({
        body: part,
        repeat: { part, everyMs: 20 },
        silentMs: 200,
      });
      await expect(send(path, body).then((response) => response.text())).rejects.toThrow(
        "terminated",
      );
      await expect.poll(() => outcomes).toMatchObject([{ kind: "estimated" }]);
      expect(failures).toMatchObject([{ code: "PROJECT_MODEL_SILENT" }]);
      await expect.poll(upstreamClosed).toBe(true);
    },
  );

  it.each([
    ["只报平安到了时限", 200],
    ["电脑那边断开", undefined],
  ])("等回答时内存被回收过很多次，%s照样停掉上游", async (_name, silentMs) => {
    const part = ": keep-alive\n\n";
    const { send, upstreamClosed } = await setup({
      body: part,
      repeat: { part, everyMs: 20 },
      ...(silentMs ? { silentMs } : {}),
    });
    setFlagsFromString("--expose-gc");
    const collect = runInNewContext("gc") as () => void;
    const collecting = setInterval(collect, 10);
    const [path, body] = COMPLETIONS;
    const response = await send(path, body);
    const reader = response.body?.getReader();
    await reader?.read();
    if (!silentMs) setTimeout(() => void reader?.cancel(), 200);
    await expect.poll(upstreamClosed, { timeout: 3000 }).toBe(true);
    clearInterval(collecting);
  });

  it("反向：答得慢但一直有内容，总时间超过时限也不断开", async () => {
    const part = event({ type: "content_block_delta", delta: { type: "text_delta", text: "慢" } });
    const { send, failures } = await setup({
      body: "",
      repeat: { part, everyMs: 100, times: 6 },
      silentMs: 300,
    });
    const [path, body] = MESSAGES;
    const response = await send(path, body);
    expect(await response.text()).toBe(part.repeat(6));
    expect(failures).toEqual([]);
  });

  const placeholderIn = (sent: string): string => {
    const found = /\[密码#[a-z]{8}\]/u.exec(sent)?.[0];
    if (!found) throw new Error("PLACEHOLDER_NOT_SENT");
    return found;
  };
  const question = (stream: boolean) =>
    JSON.stringify({
      model: "chosen",
      stream,
      messages: [{ role: "user", content: `password: ${PASSWORD}` }],
    });
  const joined = (text: string, read: (body: never) => string | undefined): string =>
    text
      .split("\n")
      .filter((line) => line.startsWith("data: {"))
      .map((line) => read(JSON.parse(line.slice(6)) as never) ?? "")
      .join("");

  it("密码不发给模型：Messages 接口切成一个字一个字回来的占位符，进电脑前还原成原文", async () => {
    const { send, seen } = await setup({
      body: (sent) => {
        const placeholder = placeholderIn(sent);
        const args = JSON.stringify({ command: `login ${placeholder}` });
        return [
          ...[...`用 ${placeholder}`].map((text) =>
            event({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text } }),
          ),
          event({
            type: "content_block_delta",
            index: 0,
            delta: { type: "text_delta", text: "[" },
          }),
          event({ type: "content_block_stop", index: 0 }),
          ...[...args].map((partial_json) =>
            event({
              type: "content_block_delta",
              index: 1,
              delta: { type: "input_json_delta", partial_json },
            }),
          ),
          event({ type: "content_block_stop", index: 1 }),
        ];
      },
    });
    const text = await (await send("/v1/messages", question(true))).text();
    expect(JSON.stringify(seen[0]?.body)).not.toContain("Tr0ub4dor");
    type Delta = { index: number; delta?: { text?: string; partial_json?: string } };
    expect(joined(text, ({ delta }: Delta) => delta?.text)).toBe(`用 ${PASSWORD}[`);
    expect(JSON.parse(joined(text, ({ delta }: Delta) => delta?.partial_json))).toEqual({
      command: `login ${PASSWORD}`,
    });
  });

  it("密码不发给模型：Chat Completions 接口的正文、写成 \\u 转义的工具参数、结尾没说完的一截都还原", async () => {
    const chunk = (delta: object, finish_reason: string | null = null) =>
      event({ id: "a", choices: [{ index: 0, delta, finish_reason }] });
    const { send, seen } = await setup({
      body: (sent) => {
        const placeholder = placeholderIn(sent);
        const escaped = [...placeholder]
          .map((letter) =>
            letter.charCodeAt(0) < 128
              ? letter
              : `\\u${letter.charCodeAt(0).toString(16).padStart(4, "0")}`,
          )
          .join("");
        return [
          ...[...`是 ${placeholder}`].map((content) => chunk({ content })),
          ...[...`{"p":"${escaped}"}`].map((part) =>
            chunk({ tool_calls: [{ index: 0, function: { arguments: part } }] }),
          ),
          chunk({ content: "数组 [" }),
          chunk({}, "tool_calls"),
          "data: [DONE]\n\n",
        ];
      },
    });
    const text = await (await send("/v1/chat/completions", question(true))).text();
    expect(JSON.stringify(seen[0]?.body)).not.toContain("Tr0ub4dor");
    type Chunk = {
      choices: {
        delta: { content?: string; tool_calls?: { function: { arguments: string } }[] };
      }[];
    };
    expect(joined(text, ({ choices }: Chunk) => choices[0]?.delta.content)).toBe(
      `是 ${PASSWORD}数组 [`,
    );
    expect(
      JSON.parse(
        joined(text, ({ choices }: Chunk) => choices[0]?.delta.tool_calls?.[0]?.function.arguments),
      ),
    ).toEqual({ p: PASSWORD });
    expect(text.trimEnd().endsWith("data: [DONE]")).toBe(true);
  });

  it("不要流的回答也还原；反向：模型自己编的占位符原样留着", async () => {
    const { send } = await setup({
      body: (sent) =>
        JSON.stringify({
          content: [
            { type: "text", text: `${placeholderIn(sent)} [密码#aaaaaaaa]` },
            { type: "tool_use", id: "t", name: "bash", input: { command: placeholderIn(sent) } },
          ],
        }),
    });
    expect(await (await send("/v1/messages", question(false))).json()).toEqual({
      content: [
        { type: "text", text: `${PASSWORD} [密码#aaaaaaaa]` },
        { type: "tool_use", id: "t", name: "bash", input: { command: PASSWORD } },
      ],
    });
  });

  it("反向：看不懂的请求不往外发，占的额度退回", async () => {
    const { send, seen, outcomes } = await setup({ body: "" });
    const response = await send("/v1/messages", '{"model":"chosen","messages":7}');
    expect(response.status).toBe(422);
    expect(await response.text()).toContain("PROJECT_MODEL_REQUEST_WITHHELD");
    expect(seen).toEqual([]);
    expect(outcomes).toEqual([{ kind: "refused", httpStatus: 422 }]);
  });
});
