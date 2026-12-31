import { setTimeout as sleep } from "node:timers/promises";
import type { RuntimeProjection } from "@himawari-agent/application/runtime-port";
import { expect, it, onTestFinished, vi } from "vitest";
import { conversation, FAST, inCall } from "./helpers/call-conversation.js";

type Blocks = RuntimeProjection["contextBlocks"];

const remembered: Blocks[number] = {
  authority: "non-authoritative",
  kind: "memory",
  ref: "memory:third-floor",
  content: "用户的会议室都在三楼",
  dataClassification: "private",
};
const call = (name: string) => ({ name, id: name, arguments: {} });
const untimed = (sent: readonly unknown[] | undefined) =>
  sent?.map((message) => ({
    ...(message as object),
    timestamp: 0,
    durationMs: 0,
    api: "faux",
  }));
const messages = (sent: readonly unknown[] | undefined) => JSON.stringify(untimed(sent));

it("[ADR-0428-D10] 停顿时先问的那次，真的说完了就接着用，只问模型一次", async () => {
  const c = await conversation([{ text: "晴。" }, { text: "十点。" }, { text: "三楼。" }]);
  await c.says("今天天气怎么样");

  c.askAhead("m1", "明天几点开会");
  await sleep(50);
  expect(c.sent()).toHaveLength(2);
  expect(await c.says(inCall("m1", "明天几点开会"))).toBe("十点。");
  c.askAhead("m2", "在哪开");
  expect(await c.says(inCall("m2", "在哪开"))).toBe("三楼。");

  expect(c.sent()).toHaveLength(3);
  expect(c.ahead).toMatchObject([{ outcome: "adopted" }, { outcome: "adopted" }]);
});

it("[ADR-0428-D10] 先问的那次和照常问的，发出去的一字不差", async () => {
  const replies = [{ text: "晴。" }, { text: "十点。" }];
  const ahead = await conversation(replies);
  await ahead.says("今天天气怎么样");
  ahead.askAhead("m1", "明天几点开会");
  await ahead.says(inCall("m1", "明天几点开会"));

  const usual = await conversation(replies);
  await usual.says("今天天气怎么样");
  await usual.says(inCall("m1", "明天几点开会"));

  expect(usual.ahead).toEqual([]);
  expect(untimed(ahead.sent()[1])).toEqual(untimed(usual.sent()[1]));
});

it("[ADR-0428-D10] 反向：先问的那次想用工具，你接着说，工具没动、字没出来", async () => {
  const c = await conversation([
    { text: "晴。" },
    { text: "我去看。", tools: [call("weather_read")] },
    { text: "周六晴。" },
  ]);
  await c.says("今天天气怎么样");
  c.askAhead("m1", "看看周末");
  await sleep(50);
  c.dropAhead();
  await sleep(50);

  expect(c.tools.ran).toEqual([]);
  expect(c.shown()).toEqual(["晴。"]);
  expect(c.ahead).toEqual([{ outcome: "dropped" }]);
  expect(await c.says(inCall("m2", "看看周末，只要周六"))).toBe("周六晴。");
});

it("[ADR-0428-D10] 反向：中间资料变了，先问的那次作废，照新的再问", async () => {
  const c = await conversation([{ text: "晴。" }, { text: "旧的。" }, { text: "新的。" }]);
  await c.says("今天天气怎么样");
  c.askAhead("m1", "我在哪");
  await sleep(50);
  c.projection.contextBlocks = [
    { ...remembered, kind: "runtime-environment", content: "用户在涩谷" },
  ];
  expect(await c.says(inCall("m1", "我在哪"))).toBe("新的。");

  expect(c.ahead).toEqual([{ outcome: "different", part: "conversation" }]);
  expect(messages(c.sent()[2])).toContain("用户在涩谷");
});

it("[ADR-0428-D10] 先问过的那句，找记忆找到东西也不重问两次以上：补上再答", async () => {
  const c = await conversation([{ text: "晴。" }, { text: "不知道。" }, { text: "在三楼。" }]);
  await c.says("今天天气怎么样");
  c.askAhead("m1", "会在哪开");
  await sleep(50);
  c.projection.recallOnItsWay = Promise.resolve([remembered]);
  expect(await c.says(inCall("m1", "会在哪开"))).toBe("在三楼。");

  expect(c.projection.asked.at(-1)?.askedAhead).toBe(true);
  expect(c.ahead).toMatchObject([{ outcome: "adopted" }]);
  expect(messages(c.sent()[2])).toContain(remembered.content);
  expect(untimed(c.sent()[2]?.slice(0, c.sent()[1]?.length))).toEqual(untimed(c.sent()[1]));
});

it("[ADR-0428-D10] 反向：没聊过、正在办事时，都不先问", async () => {
  const c = await conversation([
    { tools: [call("weather_read")], before: () => c.askAhead("m2", "快一点") },
    { text: "晴。" },
  ]);
  c.askAhead("m1", "今天天气怎么样");
  await c.says(inCall("m1", "今天天气怎么样"));
  expect(c.sent()).toHaveLength(2);
  expect(c.ahead).toEqual([]);
});

it("[ADR-0428-D8] 没接的那句收回以后，下一句仍能先问", async () => {
  const c = await conversation([
    { text: "晴。" },
    { tools: [call("reply_skip")] },
    { text: "十点。" },
  ]);
  await c.says("今天天气怎么样");
  const before = c.projection.history;
  await c.says(inCall("m1", "妈妈我要吃饭"));
  c.projection.history = before;
  c.askAhead("m2", "明天几点开会");
  expect(await c.says(inCall("m2", "明天几点开会"))).toBe("十点。");
  expect(c.ahead).toMatchObject([{ outcome: "adopted" }]);
});

it("[ADR-0428-D14] 只问普通版时，2.5 秒没动静再问的也是普通版，反向：不碰快速版", async () => {
  const c = await conversation(
    [{ text: "晴。" }, { text: "慢的", silentForMs: 9_000 }, { text: "十点。" }],
    { limits: { otherRouteAfterMs: 50 } },
  );
  await c.says("今天天气怎么样");
  const typed = c.resolved.length;
  c.askAhead("m1", "明天几点开会");
  expect(await c.says(inCall("m1", "明天几点开会"))).toBe("十点。");
  expect(c.sent()).toHaveLength(3);
  expect(c.askedAgain).toEqual(["pi-local-test"]);
  expect(c.otherRoutes).toEqual([]);
  expect(c.resolved.slice(typed)).not.toContain(FAST);
});

it("[ADR-0428-D14] 以后配上快速版，通话先问它，再问的是普通版；反向：打字照旧，不换", async () => {
  const c = await conversation(
    [{ text: "晴。" }, { text: "慢的", silentForMs: 9_000 }, { text: "十点。" }],
    { fastFirst: true, limits: { otherRouteAfterMs: 50 } },
  );
  await c.says("今天天气怎么样");
  const typed = c.resolved.filter((ref) => ref === FAST).length;
  expect(await c.says(inCall("m1", "明天几点开会"))).toBe("十点。");
  expect(c.resolved.filter((ref) => ref === FAST).length).toBeGreaterThan(typed);
  expect(c.otherRoutes).toEqual(["pi-local-test"]);
  expect(c.askedAgain).toEqual([]);
});

it("[ADR-0428-D11] 2.5 秒没动静就再问一次，先问的那段时间也算在内", async () => {
  vi.useFakeTimers({ toFake: ["performance"] });
  onTestFinished(() => {
    vi.useRealTimers();
  });
  const c = await conversation(
    [{ text: "晴。" }, { text: "慢的", silentForMs: 600_000 }, { text: "十点。" }],
    { limits: { otherRouteAfterMs: 600_000, noAnswerAfterMs: 1_200_000 } },
  );
  await c.says("今天天气怎么样");
  c.askAhead("m1", "明天几点开会");
  vi.advanceTimersByTime(599_900);
  expect(await c.says(inCall("m1", "明天几点开会"))).toBe("十点。");
  expect(c.askedAgain).toEqual(["pi-local-test"]);
});

it("[ADR-0428-D11] 模型平时就这么慢，不再每句都问两次；反向：比平时还慢，照样再问", async () => {
  const slow = { text: "好。", silentForMs: 400 };
  const c = await conversation(
    [
      ...Array(10).fill(slow),
      { text: "十点。", silentForMs: 200 },
      { text: "慢的", silentForMs: 30_000 },
      { text: "十一点。" },
    ],
    { limits: { otherRouteAfterMs: 50, noAnswerAfterMs: 60_000 } },
  );
  for (let count = 0; count < 5; count += 1) await c.says(inCall(`m${count}`, "在吗"));
  expect(c.askedAgain).toHaveLength(5);
  expect(await c.says(inCall("m6", "明天几点开会"))).toBe("十点。");
  expect(c.askedAgain).toHaveLength(5);
  expect(await c.says(inCall("m7", "后天几点开会"))).toBe("十一点。");
  expect(c.askedAgain).toHaveLength(6);
});

it.each([
  ["有快速版可换", false],
  ["只有一个模型", true],
])(
  "[ADR-0428-D11] 打字聊天量到的快慢也算平时（%s），电话第一句就不白问两次；反向：聊得还不够多，照 2.5 秒",
  async (_, onlyChosen) => {
    const slow = { text: "好。", silentForMs: 400 };
    const limits = { otherRouteAfterMs: 50, noAnswerAfterMs: 60_000 };
    const c = await conversation([...Array(5).fill(slow), { text: "十点。", silentForMs: 200 }], {
      limits,
      onlyChosen,
    });
    for (let count = 0; count < 5; count += 1) await c.says("在吗");
    expect(await c.says(inCall("m1", "明天几点开会"))).toBe("十点。");
    expect(c.askedAgain).toEqual([]);

    const early = await conversation(
      [...Array(4).fill(slow), { text: "慢的", silentForMs: 200 }, { text: "十点。" }],
      { limits, onlyChosen },
    );
    for (let count = 0; count < 4; count += 1) await early.says("在吗");
    expect(await early.says(inCall("m1", "明天几点开会"))).toBe("十点。");
    expect(early.askedAgain).toEqual(["pi-local-test"]);
  },
);

it("[ADR-0428-D11] 第一次答不了，马上再问一次，不等 2.5 秒", async () => {
  const c = await conversation([{ failsWith: "Connection error." }, { text: "十点。" }], {
    limits: { otherRouteAfterMs: 60_000 },
  });
  expect(await c.says(inCall("m1", "明天几点开会"))).toBe("十点。");
  expect(c.askedAgain).toEqual(["pi-local-test"]);
});

it("[ADR-0428-D11] 两次都没动静，到时限就停下，再来一次时说一声再试", async () => {
  const c = await conversation(
    [
      { text: "慢的", silentForMs: 9_000 },
      { text: "慢的", silentForMs: 9_000 },
      { text: "十点。" },
    ],
    { limits: { otherRouteAfterMs: 50, noAnswerAfterMs: 200 } },
  );
  const words = inCall("m1", "明天几点开会");
  expect(await c.runs(words)).toMatchObject({
    type: "runtime.failed",
    errorCode: "PI_MODEL_STREAM_CUT",
  });
  expect(c.triedAgain).toEqual([]);

  expect(await c.runs(words, { modelCallsBefore: 2 })).toMatchObject({ type: "runtime.completed" });
  expect(c.projection.answers.at(-1)).toBe("十点。");
  expect(c.triedAgain).toEqual(["run-2"]);
});

it("[ADR-0428-D11] 反向：打字的重试不说“再试一次”", async () => {
  const c = await conversation([{ text: "十点。" }]);
  await c.runs("明天几点开会", { modelCallsBefore: 1 });
  expect(c.triedAgain).toEqual([]);
});
