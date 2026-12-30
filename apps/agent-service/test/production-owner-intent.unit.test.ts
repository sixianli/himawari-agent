import type { RunExecutionSource } from "@himawari-agent/application";
import { expect, it } from "vitest";
import { OutboundContentGate } from "../src/outbound-content-gate.js";
import {
  collectOwnerWords,
  readOutboundContext,
  readRunRequest,
} from "../src/production-owner-intent.js";

interface Message {
  readonly id: string;
  readonly sequence: number;
  readonly role: "owner" | "agent";
  readonly status: "committed" | "pending";
  readonly dataClassification: "public" | "private" | "sensitive" | "restricted";
  readonly contentRef: string;
  readonly text: string;
  readonly internal?: true;
}

const message = (sequence: number, text: string, overrides: Partial<Message> = {}): Message => ({
  id: `m${sequence}`,
  sequence,
  role: "owner",
  status: "committed",
  dataClassification: "private",
  contentRef: `ref:${sequence}`,
  text,
  ...overrides,
});

function dependencies(
  messages: readonly Message[],
  later: readonly { readonly messageId: string; readonly came: "joined" | "passed_on" }[] = [],
  files: Readonly<Record<string, string>> = {},
) {
  return {
    ownerId: "owner:a" as never,
    agentId: "agent:a" as never,
    threads: {
      readRunOwnerMessages: async ({ runId }: { runId: string }) =>
        [
          ...messages
            .filter(
              ({ id, role, status, internal }) =>
                id === runId.replace("run:", "m") &&
                role === "owner" &&
                status === "committed" &&
                internal !== true,
            )
            .map(({ id }) => ({ messageId: id, came: "asked" })),
          ...later,
        ] as never,
      readCommittedMessagesByIds: async ({ messageIds }: { messageIds: readonly string[] }) =>
        messages.filter(({ id }) => messageIds.includes(id)) as never,
      listMessages: async (_o: unknown, _a: unknown, _t: unknown, after: number, limit: number) =>
        messages
          .filter(({ sequence, internal }) => sequence > after && internal !== true)
          .slice(0, limit) as never,
    },
    readText: async (ref: string) => messages.find(({ contentRef }) => contentRef === ref)?.text,
    readFile: async (ref: string) => files[ref],
  };
}

const source = (sequence: number): RunExecutionSource =>
  ({
    sourceType: "user_message",
    runId: `run:${sequence}`,
    threadId: "thread:a",
    sourceId: `m${sequence}`,
    payloadRef: `ref:${sequence}`,
  }) as never;

it("[ADR-0257][I-129] sends only the owner's own words, health and card numbers included: no agent text, no password or key, nothing after the triggering message", async () => {
  const messages = [
    message(1, "帮我看看这个网页"),
    message(2, "好的，我读了这个网页", { role: "agent" }),
    message(3, "我的健康情况不好", { dataClassification: "sensitive" }),
    message(4, "我的银行卡是 4111 1111 1111 1111"),
    message(5, "我的密码是 Tr0ub4dor&3xyz"),
    message(6, "明天九点提醒我给房东回电话"),
    message(7, "之后才说的话"),
  ];
  expect(await collectOwnerWords(dependencies(messages), source(6))).toEqual([
    "帮我看看这个网页",
    "我的健康情况不好",
    "我的银行卡是 4111 1111 1111 1111",
    "明天九点提醒我给房东回电话",
  ]);
});

it("[ADR-0257] returns nothing, so the owner is asked, when the run is not a user message, has no thread, or the message is not the owner's own", async () => {
  const messages = [message(1, "明天九点提醒我", { role: "agent" }), message(2, "帮我设提醒")];
  const deps = dependencies(messages);
  expect(
    await collectOwnerWords(deps, {
      ...source(2),
      sourceType: "schedule",
    } as never),
  ).toEqual([]);
  expect(await collectOwnerWords(deps, { ...source(2), threadId: null } as never)).toEqual([]);
  expect(await collectOwnerWords(deps, source(1))).toEqual([]);
  expect(
    await collectOwnerWords(deps, {
      ...source(2),
      payloadRef: "ref:other",
    } as never),
  ).toEqual([]);
});

it("[ADR-0257] keeps at most the six most recent owner messages and cuts each at 2000 characters", async () => {
  const messages = Array.from({ length: 10 }, (_, index) =>
    message(index + 1, `第 ${index + 1} 句，${"字".repeat(2500)}`),
  );
  const words = await collectOwnerWords(dependencies(messages), source(10));
  expect(words.length).toBeLessThanOrEqual(6);
  expect(words.at(-1)).toContain("第 10 句");
  expect(words.every((text) => [...text].length <= 2000)).toBe(true);
});

it("[ADR-0257] keeps the total owner words within the byte budget, dropping the oldest first", async () => {
  const messages = Array.from({ length: 10 }, (_, index) =>
    message(index + 1, `第 ${index + 1} 句，${"字".repeat(2500)}`),
  );
  const words = await collectOwnerWords(dependencies(messages), source(10));
  const total = words.reduce((sum, text) => sum + Buffer.byteLength(text, "utf8"), 0);
  expect(total).toBeLessThanOrEqual(20_000);
  expect(words.at(-1)).toContain("第 10 句");
  expect(words.join("")).not.toContain("第 5 句");
});

it("[ADR-0257] counts the JSON-escaped size of the owner words against the byte budget", async () => {
  const messages = Array.from({ length: 6 }, (_, index) =>
    message(index + 1, `第 ${index + 1} 句${"\u0001a".repeat(1000)}`),
  );
  const words = await collectOwnerWords(dependencies(messages), source(6));
  const wire = words.reduce(
    (sum, text) => sum + Buffer.byteLength(JSON.stringify(text), "utf8"),
    0,
  );
  expect(wire).toBeLessThanOrEqual(20_000 + 2 * words.length);
  expect(words.at(-1)).toContain("第 6 句");
});

it("[PR631-R2-1] returns nothing, so the owner is asked, when the triggering message is hidden from the owner, even with earlier owner words in the window", async () => {
  const messages = [
    message(1, "明天九点提醒我给房东回电话"),
    message(2, "收件箱来了一封邮件", { internal: true }),
  ];
  expect(await collectOwnerWords(dependencies(messages), source(1))).toEqual([
    "明天九点提醒我给房东回电话",
  ]);
  expect(await collectOwnerWords(dependencies(messages), source(2))).toEqual([]);
});

it("counts the owner messages folded into the Run as the owner's own words, and nothing after them", async () => {
  const messages = [
    message(1, "帮我看看这个网页"),
    message(2, "查东京天气"),
    message(3, "再帮我设个明早 7 点的闹钟"),
    message(4, "之后才说的话"),
  ];
  const deps = dependencies(messages, [
    { messageId: "m2", came: "joined" },
    { messageId: "m3", came: "joined" },
  ]);
  expect(await collectOwnerWords(deps, source(1))).toEqual([
    "帮我看看这个网页",
    "查东京天气",
    "再帮我设个明早 7 点的闹钟",
  ]);
  expect(await collectOwnerWords(dependencies(messages), source(1))).toEqual(["帮我看看这个网页"]);
});

it("[ADR-0395] counts words passed on to a job in the background, and not what the owner said to others in between", async () => {
  const messages = [
    message(1, "订下周去大阪的酒店"),
    message(2, "有什么新邮件吗？"),
    message(3, "酒店改成下下周"),
    message(4, "之后才说的话"),
  ];
  const deps = dependencies(messages, [{ messageId: "m3", came: "passed_on" }]);
  expect(await collectOwnerWords(deps, source(1))).toEqual([
    "订下周去大阪的酒店",
    "酒店改成下下周",
  ]);
  expect(await collectOwnerWords(dependencies(messages), source(1))).toEqual([
    "订下周去大阪的酒店",
  ]);
  expect(
    await collectOwnerWords(deps, { ...source(9), sourceType: "external_event" } as never),
  ).toEqual(["酒店改成下下周"]);
});

it("[ADR-0395] counts the owner's sentence when a round that failed is tried again", async () => {
  const messages = [
    message(1, "订下周去大阪的酒店"),
    message(2, "订下周去大阪的酒店", { internal: true, contentRef: "ref:1" }),
  ];
  const base = dependencies(messages);
  const again = {
    ...base,
    threads: {
      ...base.threads,
      readRunOwnerMessages: async () => [{ messageId: "m1", came: "asked" }] as never,
    },
  };
  const retried = {
    ...source(2),
    payloadRef: "ref:1",
    retryOf: { runId: "run:1", messageId: "m1" },
  } as never;
  expect(await collectOwnerWords(again, retried)).toEqual(["订下周去大阪的酒店"]);
  expect((await readOutboundContext(again, retried)).task).toBeNull();
});

it("[ADR-0376] tells the owner's own words apart from a job description Himawari wrote, and never takes an outside event as either", async () => {
  const messages = [
    message(1, "帮我查大阪天气"),
    message(2, "分身的活：查大阪天气", { internal: true }),
  ];
  const deps = dependencies(messages);
  expect(await readOutboundContext(deps, source(1))).toEqual({
    ownerWords: ["帮我查大阪天气"],
    given: ["帮我查大阪天气"],
    task: null,
  });
  expect(await readOutboundContext(deps, source(2))).toEqual({
    ownerWords: ["帮我查大阪天气"],
    given: ["帮我查大阪天气"],
    task: "分身的活：查大阪天气",
  });
  const from = (sourceType: string) => ({ ...source(2), sourceType }) as never;
  expect(await readOutboundContext(deps, from("schedule"))).toEqual({
    ownerWords: [],
    given: [],
    task: "分身的活：查大阪天气",
  });
  expect(await readOutboundContext(deps, from("external_event"))).toEqual({
    ownerWords: [],
    given: [],
    task: null,
  });
});

const POST = "https://x.com/lena_sleep/status/1871234567890?s=46&t=Qz7mWx42LpAb";
const attached = (ref: string) =>
  `<file name="x.com" ref="${ref}" bytes="70" kind="text" original=""/>`;

it("[I-261224-vj48] opens an address the owner handed over inside a file without asking, and still stops one the model wrote itself", async () => {
  const deps = dependencies(
    [message(1, `总结这个推文\n\n${attached("file:post")}`), message(2, "好的", { role: "agent" })],
    [],
    { "file:post": `一条推文\n${POST}`, "file:other": "https://other.example/never-sent" },
  );
  const gate = new OutboundContentGate({
    context: () => readOutboundContext(deps, source(1)),
    readLocale: async () => "zh-CN",
  });
  const judge = (content: string) =>
    gate.judge({
      runId: "run:a" as never,
      outgoing: { kind: "web_address", to: new URL(content).hostname, content },
    });
  expect(await judge(POST)).toBe("clear");
  expect(await judge(`${POST}&note=体检结果`)).toBe("carries");
  expect(await judge("https://other.example/never-sent")).toBe("carries");
});

it("[I-261224-vj48] finds an address past the part of a long message that goes to the judge", async () => {
  const deps = dependencies([message(1, `${"先说说背景。".repeat(400)}\n${POST}`)]);
  const gate = new OutboundContentGate({
    context: () => readOutboundContext(deps, source(1)),
    readLocale: async () => "zh-CN",
  });
  const outgoing = { kind: "web_address", to: "x.com", content: POST } as const;
  expect(await gate.judge({ runId: "run:a" as never, outgoing })).toBe("clear");
});

it("[I-261224-vj48] sends the words of an attached file to no judge", async () => {
  const deps = dependencies([message(1, `看看\n\n${attached("file:diary")}`)], [], {
    "file:diary": "日记：昨天去了医院",
  });
  const asked: unknown[] = [];
  const gate = new OutboundContentGate({
    judge: {
      check: {
        check: async (request) => {
          asked.push(request);
          return { verdict: "clean", confidence: 1000 };
        },
      },
      minConfidence: 900,
    },
    context: () => readOutboundContext(deps, source(1)),
    readLocale: async () => "zh-CN",
  });
  const outgoing = { kind: "web_address", to: "a.example", content: "https://a.example/" } as const;
  expect(await gate.judge({ runId: "run:a" as never, outgoing })).toBe("clear");
  expect(asked).toHaveLength(1);
  expect(JSON.stringify(asked)).not.toContain("医院");
});

it.each([
  ["written in the message", `总结一下\n${POST}`, {}],
  [
    "inside a shared file",
    `总结一下\n\n${attached("file:post")}`,
    { "file:post": `推文\n${POST}` },
  ],
])(
  "[I-261224-vj48] while no model answers, still opens an address the owner gave %s and stops one with anything added",
  async (_where, said, files) => {
    const deps = dependencies([message(1, said)], [], files);
    let asked = 0;
    const gate = new OutboundContentGate({
      judge: {
        check: {
          check: async () => {
            asked += 1;
            throw new Error("MODEL_UNAVAILABLE");
          },
        },
        minConfidence: 900,
      },
      context: () => readOutboundContext(deps, source(1)),
      readLocale: async () => "zh-CN",
    });
    const judge = (content: string) =>
      gate.judge({
        runId: "run:a" as never,
        outgoing: { kind: "web_address", to: "x.com", content },
      });
    expect(await judge(POST)).toBe("clear");
    expect(asked).toBe(0);
    expect(await judge(`${POST}&note=体检结果`)).toBe("carries");
    expect(asked).toBe(1);
  },
);

it("[I-261223-74o2] reads what one run was asked, with what was added to it, and nothing said before or since", async () => {
  const messages = [
    message(1, "早上好"),
    message(2, "写个小游戏"),
    message(3, "今天会下雨吗"),
    message(4, "游戏要合成玩法的"),
    message(5, `sk-ant-api03-${"a1".repeat(20)}`),
  ];
  const added = [
    { messageId: "m4", came: "joined" },
    { messageId: "m5", came: "joined" },
  ] as const;
  expect(await readRunRequest(dependencies(messages, added), source(2))).toEqual([
    "写个小游戏",
    "游戏要合成玩法的",
  ]);
  expect(await readRunRequest(dependencies(messages), { ...source(2), threadId: null })).toEqual(
    [],
  );
});
