import type { ContextConversationRecallPort } from "@himawari-agent/application";
import { STEP_GOES_ON_ASIDE } from "@himawari-agent/prompt-catalog";
import { afterEach, describe, expect, it } from "vitest";
import { replySkipDescriptor } from "../../apps/agent-service/src/production-context-recall.ts";
import { answeredCall } from "../fixtures/answered-call.ts";
import { closeVoiceCallServers, until } from "../fixtures/voice-call-server.ts";

afterEach(closeVoiceCallServers);

type Call = Awaited<ReturnType<typeof answeredCall>>;

interface SentRequest {
  readonly messages: readonly { readonly role: string; readonly timestamp: number }[];
}

async function says(call: Call, words: string, answer: string) {
  call.phone.says(words);
  await call.phone.hears("saying", ({ text }) => text.includes(answer));
  await until("the reply to be over", () => {
    const over = call.phone.told.filter(({ type }) => type === "said").length;
    return over === call.phone.told.filter(({ type }) => type === "speaking").length;
  });
}

const chat = async (call: Call) =>
  (await call.messages()).map(({ role, text }) => `${role}: ${text}`);

describe("a call answered by the main conversation itself, from the phone's words to the phone's voice", () => {
  it("[ADR-0428-D1] [ADR-0428-D10] asks at the pause and lets the real round take that same request over", async () => {
    const call = await answeredCall([{ text: "晴，二十度。" }, { text: "周六也晴。" }]);
    await says(call, "今天天气怎么样", "二十度");
    call.h.clock.advance(90_000);
    await says(call, "周六呢", "周六");
    await call.hangUp();

    expect(call.failures()).toEqual([]);
    expect(call.ahead).toEqual([expect.objectContaining({ outcome: "adopted" })]);
    expect(call.requests).toHaveLength(2);
    expect(await chat(call)).toEqual([
      "owner: 今天天气怎么样",
      "agent: 晴，二十度。",
      "owner: 周六呢",
      "agent: 周六也晴。",
    ]);
  }, 60_000);

  it("[ADR-0428-D12] [ADR-0395-D5] a step still going is never shown as failed, and what it found comes back for the next question", async () => {
    const found = "仙台：明天大风，最高 3 度；后天晴，最高 6 度";
    const call = await answeredCall(
      [
        {
          text: "我查查仙台明天的天气。",
          tools: [{ name: "weather", id: "sendai", arguments: { city: "仙台" } }],
        },
        { text: "还在查。" },
        { text: "明天大风，最高三度。" },
        { text: "后天晴，最高六度。" },
      ],
      {
        judge: {
          settings: () => ({ modelRef: "judge", minConfidence: 900, timeoutMs: 1_000 }),
          judge: async () => ({ choice: "separate", confidence: 990 }) as never,
        },
        returns: async () => {
          await until("the urge to be answered", () =>
            call.phone.said().join("").includes("还在查。"),
          );
          return found;
        },
      },
    );
    call.phone.says("仙台明天冷不冷");
    await until("the look-up to be going on", () => call.ran.length === 1);
    call.phone.says("查到没有");
    await call.phone.hears("saying", ({ text }) => text.includes("大风"));
    await until("the call to be quiet again", () => call.requests.length === 3);
    call.h.clock.advance(30_000);
    call.phone.says("那后天呢");
    await call.phone.hears("saying", ({ text }) => text.includes("后天晴"));
    await call.hangUp();

    const [, urged, job, next] = call.requests as readonly SentRequest[];
    const results = (request: SentRequest | undefined) =>
      (request?.messages ?? []).flatMap((message) =>
        message.role === "toolResult" ? [{ ...message, timestamp: 0 }] : [],
      );
    const resultOf = (text: string) => ({
      role: "toolResult",
      toolCallId: "sendai",
      toolName: "weather",
      content: [{ type: "text", text }],
      isError: false,
      timestamp: 0,
    });
    expect(call.failures()).toEqual([]);
    expect(call.ran).toEqual(["sendai"]);
    expect(results(urged)).toEqual([resultOf(STEP_GOES_ON_ASIDE.text)]);
    expect(results(job)).toEqual([
      expect.objectContaining({ content: [{ type: "text", text: found }] }),
    ]);
    expect(next?.messages.slice(0, urged?.messages.length)).toEqual(urged?.messages);
    expect(JSON.stringify(next?.messages.slice(urged?.messages.length))).toContain(
      "后天晴，最高 6 度",
    );
  }, 60_000);

  it("[ADR-0428-D10] REVERSE: he goes on after the pause, so what was asked for the half sentence is never said and runs nothing", async () => {
    const call = await answeredCall([
      { text: "晴，二十度。" },
      { text: "周六晴。", tools: [{ name: "weather", id: "half", arguments: { city: "东京" } }] },
      { text: "周日下雨。" },
    ]);
    await says(call, "今天天气怎么样", "二十度");
    call.phone.says("周末呢");
    await until("the half sentence to be asked", () => call.requests.length === 2);
    call.phone.says("，只要周日");
    await call.phone.hears("saying", ({ text }) => text.includes("周日"));
    await call.hangUp();

    expect(call.failures()).toEqual([]);
    expect(call.ahead[0]).toMatchObject({ outcome: "dropped" });
    expect(call.ran).toEqual([]);
    expect(call.phone.said().join("")).toBe("晴，二十度。周日下雨。");
    expect((await chat(call)).filter((line) => line.startsWith("owner"))).toEqual([
      "owner: 今天天气怎么样",
      "owner: 周末呢，只要周日",
    ]);
  }, 60_000);

  it("[ADR-0428-D8] a sentence it lets pass is neither spoken to, nor kept in mind, nor slows the next one down", async () => {
    const lets = (id: string) => ({ tools: [{ name: "reply_skip", id, arguments: {} }] });
    const call = await answeredCall(
      [{ text: "晴，二十度。" }, lets("one"), lets("two"), { text: "周六也晴。" }],
      { tools: [replySkipDescriptor()] },
    );
    await says(call, "今天天气怎么样", "二十度");
    call.phone.tell({ type: "played", reply: 1, playedMs: 1_200 });
    const listens = () => call.phone.states().at(-1) === "listening";
    for (const others of ["妈妈我的袜子呢", "在床底下"]) {
      await until("it to listen", listens);
      call.h.clock.advance(20_000);
      const before = call.phone.states().length;
      call.phone.says(others);
      await until("it to think", () => call.phone.states()[before] === "thinking");
      await until("it to listen again", listens);
    }
    call.h.clock.advance(20_000);
    await says(call, "周六呢", "周六");
    await call.hangUp();

    expect(call.failures()).toEqual([]);
    expect(call.phone.said()).toEqual(["晴，二十度。", "周六也晴。"]);
    expect(call.ahead.map(({ outcome }) => outcome)).toEqual(["adopted", "adopted", "adopted"]);
    expect(call.requests).toHaveLength(4);
    expect(JSON.stringify(call.requests.at(-1))).not.toContain("袜子");
  }, 60_000);

  it("[ADR-0428-D10] [ADR-0429] an old conversation found while the ahead request runs still reaches the answer he hears", async () => {
    const REMEMBERED = "用户说过只坐靠窗的位子";
    const conversationRecall: ContextConversationRecallPort = {
      find: async () => ({
        turns: [
          { id: "turn-1", day: "2026-12-01", lines: [{ from: "user", text: "我只坐靠窗的位子" }] },
        ],
        complete: true,
        attach: async (chosen) =>
          chosen.size === 0
            ? undefined
            : { payloadRef: "recalled-window-seat", dataClassification: "private", turns: [] },
      }),
    };
    let needed = false;
    const picked: { readonly said: string; readonly before: readonly unknown[] }[] = [];
    const call = await answeredCall(
      [{ text: "你好。" }, { text: "随便订了。" }, { text: "订了靠窗的。" }],
      {
        storedTexts: { "recalled-window-seat": REMEMBERED },
        recall: {
          conversationRecall,
          recallPick: {
            pick: async (request) => {
              picked.push(request);
              await new Promise((resolve) => setTimeout(resolve, 600));
              return {
                memories: new Set(),
                turns: new Set(needed ? ["turn-1"] : []),
                complete: true,
              };
            },
          },
        },
      },
    );
    await says(call, "喂", "你好");
    needed = true;
    await says(call, "订去京都的票", "靠窗");
    await call.hangUp();

    expect(call.failures()).toEqual([]);
    expect(call.ahead).toEqual([expect.objectContaining({ outcome: "adopted" })]);
    expect(JSON.stringify(call.requests.at(-1))).toContain(REMEMBERED);
    expect(call.phone.said().join("")).toBe("你好。订了靠窗的。");
    expect(picked).toEqual([
      expect.objectContaining({ said: "喂", before: [] }),
      expect.objectContaining({
        said: "订去京都的票",
        before: [
          { from: "user", text: "喂" },
          { from: "himawari", text: "你好。" },
        ],
      }),
    ]);
  }, 60_000);
});
