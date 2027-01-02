import { CALL_HUNG_UP, NOTHING_SAID, PASSED_OVER } from "@himawari-agent/application/runtime-port";
import {
  CHAT_CALL_ALOUD_RULES,
  CHAT_CALL_RULES,
  END_CALL_NOT_IN_CALL,
} from "@himawari-agent/prompt-catalog";
import { expect, it } from "vitest";
import { planIdleCompaction } from "../src/idle-compaction.js";
import { conversation, inCall } from "./helpers/call-conversation.js";

const RULES = CHAT_CALL_RULES.text;

const timesIn = (rules: string) => (transcript: readonly unknown[] | undefined) =>
  JSON.stringify(transcript).split(JSON.stringify(rules).slice(1, -1)).length - 1;
const rulesIn = timesIn(RULES);
const call = (name: string) => ({ name, id: name, arguments: {} });

it("[ADR-0428-D13] 通话的规矩只在第一句前面加一次，之后每句只往后加", async () => {
  const c = await conversation([{ text: "晴。" }, { text: "十点。" }, { text: "在三楼。" }]);
  await c.says("今天天气怎么样");
  await c.says(inCall("m1", "明天几点开会"));
  await c.says(inCall("m2", "在哪开"));

  const [typed, first, second] = c.sent();
  expect([typed, first, second].map(rulesIn)).toEqual([0, 1, 1]);
  expect(second?.slice(0, first?.length)).toEqual(first);
  const said = JSON.stringify(first?.at(-1));
  expect(said.indexOf(JSON.stringify(RULES).slice(1, -1))).toBeLessThan(said.indexOf("m1"));
});

it("[ADR-0444-D5][ADR-0444-D6] 第一次没戴耳机说的那句前面，加一次从喇叭念的规矩；通话的规矩不再加第二次", async () => {
  const c = await conversation([{ text: "晴。" }, { text: "十点。" }, { text: "好。" }]);
  await c.says(inCall("m1", "今天天气怎么样"));
  await c.says(inCall("m2", "明天几点开会", ' aloud="true"'));
  await c.says(inCall("m3", "和谁", ' aloud="true" speaker="unsure"'));

  const sent = c.sent();
  expect(sent.map(timesIn(CHAT_CALL_ALOUD_RULES.text))).toEqual([0, 1, 1]);
  expect(sent.map(rulesIn)).toEqual([1, 1, 1]);
  expect(sent[2]?.slice(0, sent[1]?.length)).toEqual(sent[1]);
});

it("[ADR-0428-D13] 反向：打的字里提到通话，不加通话的规矩", async () => {
  const c = await conversation([{ text: "好。" }]);
  await c.says('讲讲 source="voice-call" 是什么意思');
  expect(rulesIn(c.sent()[0])).toBe(0);
});

it("[ADR-0428-D12][ADR-0428-D13] 正在办事时在通话里插的一句，也带上规矩，只带一次", async () => {
  const joins = (ref: string, words: string) => () =>
    void c.tools.listener?.({ ref, modelContent: inCall(ref, words) });
  const c = await conversation([
    { tools: [call("weather_read")], before: () => joins("n1", "只要周六的")() },
    { tools: [{ ...call("weather_read"), id: "again" }], before: () => joins("n2", "快一点")() },
    { text: "周六晴。" },
  ]);
  await c.says("这周末天气怎么样");

  expect(c.sent().map(rulesIn)).toEqual([0, 1, 1]);
});

it("[ADR-0428-D7] 选挂断：电话挂掉，一个字不说，和它写在一起的字也不显示", async () => {
  const c = await conversation([{ text: "好的，拜拜。", tools: [call("end_call")] }]);
  expect(await c.says(inCall("m1", "好吧你退下"))).toBe(CALL_HUNG_UP);

  expect(c.hungUp).toEqual(["run-1"]);
  expect(c.shown()).toEqual([]);
  expect(c.sent()).toHaveLength(1);
});

it("[ADR-0428-D2] 写完一段就说一声可以念了：后面是办事的工具或到头了才说；反向：后面是不出声，不说", async () => {
  const beforeResult: string[] = [];
  const c = await conversation([
    { text: "我查查周六。", tools: [call("weather_read")] },
    { text: "周六晴。", before: () => beforeResult.push(...c.over()) },
    { text: "停了。", tools: [call("reply_skip")] },
  ]);
  await c.says(inCall("m1", "周六天气怎么样"));
  expect(beforeResult).toEqual(["我查查周六。"]);
  await c.says(inCall("m2", "别念了"));

  expect(c.over()).toEqual(["我查查周六。", "周六晴。"]);
  expect(c.shown()).toEqual(["我查查周六。", "周六晴。"]);
});

it("[ADR-0428-D7] 正聊着别的，只说一声“退下”：发给模型的规矩写明叫它走的话再短也挂断，不归进听不清的一两个字", async () => {
  const c = await conversation([
    { text: "京都做过一千多年的都城。" },
    { tools: [call("end_call")] },
  ]);
  await c.says(inCall("m1", "给我讲讲京都"));
  expect(await c.says(inCall("m2", "退下"))).toBe(CALL_HUNG_UP);

  expect(c.hungUp).toEqual(["run-2"]);
  const asked = JSON.stringify(c.sent()[1]);
  const [silence, hangUp] = ["3. 不出声", "4. 挂断"].map((rule) =>
    asked.slice(asked.indexOf(rule), asked.indexOf("\\n", asked.indexOf(rule))),
  );
  expect(silence).toContain("也不是在叫你走");
  expect(hangUp).toContain("哪怕只有一两个字");
  expect(asked).toContain("又没有喊别人的，就是对你说的，直接照第 4 件做");
  expect(asked).toContain("叫人别再做某个动作，不是叫人离开");
});

it("[ADR-0428-D13] 发给模型的规矩写明：说了去记、去查就要在同一次回复里真的调工具；叫停一件没在做的事不出声；只是告诉它一个情况，应一句短的", async () => {
  const c = await conversation([{ text: "好。" }]);
  await c.says(inCall("m1", "下个礼拜我都在外地出差"));

  const asked = JSON.stringify(c.sent()[0]);
  const [answer, work, silence] = ["1. 直接答", "2. 去办", "3. 不出声"].map((rule) =>
    asked.slice(asked.indexOf(rule), asked.indexOf("\\n", asked.indexOf(rule))),
  );
  expect(answer).toContain("只是接着你的话告诉你一个情况，就顺着应一句短的");
  expect(work).toContain("就要真的调那个工具；不打算调，就不说");
  expect(asked).toContain(
    "先分清是不是用户在对你说：一开口喊的是别人（称呼或名字），就是在跟那个人说话",
  );
  expect(silence).toContain("要是你并没有在做，那也不是对你说的");
});

it("[ADR-0428-D7] 反向：不在通话里却选挂断，什么都没挂，接着把回答写出来", async () => {
  const c = await conversation([{ tools: [call("end_call")] }, { text: "好，有事再叫我。" }]);
  c.tools.live = false;
  expect(await c.says("退下吧")).toBe("好，有事再叫我。");

  expect(c.hungUp).toEqual([]);
  expect(JSON.stringify(c.sent()[1])).toContain(END_CALL_NOT_IN_CALL.text);
});

it("[ADR-0428-D8] 没办过事就选安静，记成“没接这句”；办过事的只记成“没说话”", async () => {
  const c = await conversation([
    { tools: [call("reply_skip")] },
    { tools: [call("weather_read")] },
    { tools: [call("reply_skip")] },
  ]);
  expect(await c.says(inCall("m1", "妈妈我要吃饭"))).toBe(PASSED_OVER);
  expect(await c.says(inCall("m2", "看看天气，不用告诉我"))).toBe(NOTHING_SAID);
});

const LEFT_BEHIND = 200_000;

function compactableAfter(c: Awaited<ReturnType<typeof conversation>>) {
  const history = (
    c.projection.history as { role: string; usage?: { readonly totalTokens: number } }[]
  ).map((message) =>
    message.usage && message.usage.totalTokens > 0
      ? { ...message, usage: { ...message.usage, input: LEFT_BEHIND, cacheRead: 0, cacheWrite: 0 } }
      : message,
  );
  return planIdleCompaction({
    ahead: false,
    lastRequest: { messages: [] },
    history,
    promptTokens: LEFT_BEHIND,
    keepRecentTokens: 10,
    contextWindow: 1_000_000,
    maxTokens: 8_000,
    cwd: process.cwd(),
  });
}

it.each([
  ["a tool that ends the round", { tools: [call("reply_skip")] }],
  ["words", { text: "在三楼。" }],
])(
  "[I-261231-poem] the conversation a round leaves behind can be compacted later: ended by %s",
  async (_how, last) => {
    const c = await conversation([{ text: "旧回答".repeat(50) }, last]);
    await c.says("旧问题");
    await c.says(inCall("m1", "妈妈我要吃饭"));
    expect(compactableAfter(c)).toBeDefined();
  },
);

it("[I-261231-poem] it can be compacted later too when the call was hung up without asking the model", async () => {
  let leaves = false;
  const c = await conversation(
    [{ text: "旧回答".repeat(50) }, { text: "好的，那我退下了。", silentForMs: 600_000 }],
    { sentAway: async () => leaves },
  );
  await c.says(inCall("m1", "旧问题"));
  leaves = true;
  expect(await c.says(inCall("m2", "好吧退下"))).toBe(CALL_HUNG_UP);
  const plan = compactableAfter(c);
  expect(JSON.stringify(plan?.summaryRequest.messages)).toContain("好吧退下");
});

it("[ADR-0439-D2] 判断已经说是叫它走：不等主对话写完，这一轮照挂断那样收尾，一个字不留", async () => {
  const c = await conversation([{ text: "好的，那我退下了。", silentForMs: 600_000 }], {
    sentAway: async () => true,
  });
  expect(await c.says(inCall("m1", "好吧退下"))).toBe(CALL_HUNG_UP);
  expect(c.hungUp).toEqual(["run-1"]);
  expect(c.shown()).toEqual([]);
});

it("[ADR-0439-D2] 判断来晚了，主对话已经开口：让它说完，不再改成挂断", async () => {
  const c = await conversation([{ text: "你说的是谁？" }], {
    sentAway: () => new Promise((resolve) => setTimeout(() => resolve(true), 1_500)),
  });
  expect(await c.says(inCall("m1", "他退下了吗"))).toBe("你说的是谁？");
  expect(c.hungUp).toEqual([]);
});

it("[ADR-0439-D2] 反向：判断说不是，照旧由主对话答；挂断之后再聊，历史里那次挂断照样能接着用", async () => {
  let leaves = true;
  const c = await conversation([{ text: "你说的是谁？" }, { text: "你说的是谁？" }], {
    sentAway: async () => leaves,
  });
  await c.says(inCall("m1", "先这样"));
  leaves = false;
  expect(await c.says(inCall("m2", "他退下了吗"))).toBe("你说的是谁？");
  expect(c.hungUp).toEqual(["run-1"]);
});

it("[ADR-0428-D13] 说插不了话时，发给模型的规矩写明随时能插话、没听到就承认，不能说成要等念完", async () => {
  const c = await conversation([{ text: "刚才没听到，你再说一遍。" }]);
  await c.says(inCall("m1", "你说话的时候我怎么插不了话"));

  const asked = JSON.stringify(c.sent()[0]);
  expect(asked).toContain("你说话的时候用户随时可以开口打断");
  expect(asked).toContain("没有“要等你念完才能说”的规矩，不要这样告诉用户");
  expect(asked).toContain("承认没听到，请用户再说一遍，不编原因");
});
