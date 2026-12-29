import { readFileSync } from "node:fs";
import {
  VOICE_MIC_RATE,
  VOICE_SOUND_RATE,
  type VoiceBrainNews,
  VoiceCall,
  type VoiceCallPace,
  type VoiceExchange,
  type VoiceOwnerWords,
  type VoicePhoneMessage,
  type VoiceTurnMeaning,
} from "@himawari-agent/application";
import { describe, expect, it } from "vitest";
import { AmphionVoiceFront } from "../src/amphion-voice-front.js";

interface RecordedCall {
  readonly said: readonly {
    readonly from: number;
    readonly to: number;
    readonly text: string;
    readonly phone: string;
  }[];
  readonly sound: readonly (readonly [number, number])[];
  readonly seconds: number;
  readonly judgeCaughtMissedTask: boolean | null;
  readonly events: readonly ({ readonly t: number; readonly type: string } & Record<
    string,
    unknown
  >)[];
}

const PACE: VoiceCallPace = {
  beatMs: 80,
  micSlackMs: 240,
  settleMs: 1500,
  noReplyMs: 3000,
  pauseBeforeFrontMs: 1500,
  stopReportMs: 1000,
  quietMs: 180_000,
  phoneGoneMs: 30_000,
  millisecondsPerLetter: 220,
  paceLetters: 12,
  lastWordsLetters: 12,
  rememberedExchanges: 6,
  rememberedLetters: 300,
  meaningMs: 1_000,
  own: {
    blockMs: 20,
    speechMs: 160,
    pauseMs: 500,
    againMs: 700,
    waitForPhoneMs: 1_500,
    phoneMissesMs: 3_000,
    longestMs: 15_000,
    leadMs: 300,
    quietestSpeech: 0.003,
    aboveNoise: 3,
  },
};

class ScriptedClock {
  at = 0;
  readonly #timers: { at: number; run: () => void }[] = [];

  now = () => this.at;

  after = (milliseconds: number, run: () => void) => {
    const timer = { at: this.at + milliseconds, run };
    this.#timers.push(timer);
    return () => {
      const index = this.#timers.indexOf(timer);
      if (index >= 0) this.#timers.splice(index, 1);
    };
  };

  async until(end: number): Promise<void> {
    for (;;) {
      this.#timers.sort((left, right) => left.at - right.at);
      const next = this.#timers[0];
      if (!next || next.at > end) break;
      this.#timers.shift();
      this.at = Math.max(this.at, next.at);
      next.run();
      for (let turn = 0; turn < 12; turn += 1) await Promise.resolve();
    }
    this.at = end;
  }
}

async function replay(name: string, meant: Readonly<Record<string, VoiceTurnMeaning>> = {}) {
  const call = JSON.parse(
    readFileSync(new URL(`./fixtures/voice-calls/${name}.json`, import.meta.url), "utf8"),
  ) as RecordedCall;
  const delegates = call.events.some(({ type }) => type === "tool_call");
  const clock = new ScriptedClock();
  const toPhone: (VoicePhoneMessage & { at: number })[] = [];
  const asked: { owner: VoiceOwnerWords; claimed: string | null; at: number }[] = [];
  const exchanges: VoiceExchange[] = [];
  const replies: { text: string; cut: boolean }[] = [];
  const stopped: { messageId: string; lastWords: string }[] = [];
  const judged: { owner: string; reply: string | null }[] = [];
  const failures: unknown[] = [];
  const toFront: Record<string, unknown>[] = [];
  let tellBrainNews: (news: VoiceBrainNews) => void = () => undefined;
  let front: AmphionVoiceFront | undefined;
  const live: VoiceCall = new VoiceCall({
    id: name,
    pace: PACE,
    clock,
    words: { restIsWritten: "后面的写在聊天里了。" },
    phone: {
      send(message) {
        toPhone.push({ ...message, at: clock.now() });
        if (message.type === "settle")
          clock.after(200, () => {
            for (const said of call.said)
              if (said.to * 1000 <= message.throughMs)
                live.phoneHeard({
                  fromMs: said.from * 1000,
                  toMs: said.to * 1000,
                  text: said.phone,
                  final: true,
                });
            live.phoneSettled(message.throughMs);
          });
      },
      play: () => undefined,
      leave: () => undefined,
    },
    front: {
      open(_callId, handlers) {
        front = new AmphionVoiceFront({
          session: {
            voice: "serena",
            promptLanguage: "zh",
            decode: { force_yield_after: 0.8 },
            guidelines: ["你叫 Himawari。"],
          },
          words: {
            restIsWritten: "后面的写在聊天里了。",
            failed: "这件事没办成，原因写在聊天里了。",
            asksOwner: (title) => `要你同意：${title}`,
            said: (before) => before.map(({ text }) => text).join("\n"),
          },
          pace: { progressGapMs: 8000, progressSettleMs: 3200, ownerPauseMs: 800 },
          handlers,
          redact: (value) => value,
          now: clock.now,
        });
        front.connected({
          send: (frame) => {
            if (typeof frame === "string")
              toFront.push(JSON.parse(frame) as Record<string, unknown>);
          },
          close: () => undefined,
        });
        return front;
      },
    },
    brain: {
      async ask({ owner, frontClaimed }) {
        asked.push({ owner, claimed: frontClaimed, at: clock.now() });
        return { messageId: `owner-${asked.length}`, runId: `run-${asked.length}` };
      },
      listen(listener) {
        tellBrainNews = listener;
        return () => undefined;
      },
    },
    judge: {
      async meaning({ owner, reply }) {
        judged.push({ owner: owner.text, reply });
        const known = Object.keys(meant).find((words) => owner.text.includes(words));
        if (known !== undefined) return meant[known] as VoiceTurnMeaning;
        if (delegates) return "hand_over";
        return call.judgeCaughtMissedTask && reply !== null ? "hand_over" : "only_chat";
      },
    },
    transcript: {
      async keepExchange(exchange) {
        exchanges.push(exchange);
        return {
          ownerMessageId: `chat-${exchanges.length}`,
          replyMessageId: exchange.reply ? `chat-reply-${exchanges.length}` : null,
        };
      },
      async keepReply({ text, cut }) {
        replies.push({ text, cut });
        return { messageId: `reply-${replies.length}` };
      },
      async stoppedReading(input) {
        stopped.push(input);
      },
    },
    onFailure: (_stage, error) => failures.push(error),
  });
  live.start();
  front?.received(JSON.stringify({ type: "session.ready", output_sample_rate: VOICE_SOUND_RATE }));
  const mic = new Uint8Array((VOICE_MIC_RATE * 2 * 80) / 1000);
  for (let at = 80; at <= call.seconds * 1000; at += 80) clock.after(at, () => live.micSound(mic));
  for (const [from, to] of call.sound)
    clock.after(from * 1000, () =>
      front?.received(new Uint8Array(Math.round((to - from) * VOICE_SOUND_RATE) * 2)),
    );
  let answers = 0;
  for (const { t, ...event } of call.events) {
    if (event.type !== "probe.result") {
      clock.after(t * 1000, () => front?.received(JSON.stringify(event)));
      continue;
    }
    answers += 1;
    const messageId = `answer-${answers}`;
    clock.after(t * 1000 - 1500, () =>
      tellBrainNews({
        type: "answered",
        runId: `run-${messageId}`,
        messageId,
        answer: { outcome: "done", text: String(event["text"]) },
      }),
    );
  }
  await clock.until(call.seconds * 1000 + 5000);
  live.end("owner");
  await live.finished;
  return { toPhone, asked, exchanges, replies, stopped, judged, failures, toFront };
}

describe("a call replayed from what the real voice front sent", () => {
  it("[ADR-0365-D1] hands over the owner's words as the phone heard them, with what the front heard beside them", async () => {
    const call = await replay("t04");

    expect(call.asked).toHaveLength(1);
    expect(call.asked[0]?.owner).toEqual({
      text: "把和李思远的规律从周四上午10:00改到周五下午2:00",
      alsoHeard: [
        "把河里思远的贵日从周四上五十点改到周五下午, 两点",
        "把和里思远的会议从周四上午十点到改到周五下午两点。",
      ],
    });
    expect(call.judged.map(({ reply }) => reply)).toEqual([null]);
    expect(call.replies).toEqual([{ text: "好，我改一下。", cut: false }]);
    expect(call.exchanges).toEqual([]);
    expect(call.failures).toEqual([]);
  });

  it("[ADR-0365-D1] hands over a task the front only claimed to have noted, and says what it claimed", async () => {
    const call = await replay("t02");

    expect(call.judged).toEqual([
      { owner: expect.stringContaining("后天早上八点半给王建国打电话"), reply: null },
      { owner: "提醒我后天早上8:30给王建国打电话", reply: "好，我记下了。" },
    ]);
    expect(call.asked).toEqual([
      expect.objectContaining({
        owner: {
          text: "提醒我后天早上8:30给王建国打电话",
          alsoHeard: ["提行我后天早上八点半给王建国打电话"],
        },
        claimed: "好，我记下了。",
      }),
    ]);
    expect(call.replies).toEqual([]);
    expect(call.exchanges).toEqual([]);
  });

  it("[ADR-0365-D3] keeps small talk as both sides' words and asks the brain nothing", async () => {
    const call = await replay("c03");

    expect(call.asked).toEqual([]);
    expect(call.exchanges.map(({ owner }) => owner.text)).toEqual([
      "我今天跟同事吵了一架，心情不太好。",
      "他总是打断我说话。",
      "你觉得我应该先跟他道歉吗？",
    ]);
    expect(call.exchanges.every(({ reply }) => reply !== null && !reply.cut)).toBe(true);
    expect(call.toPhone.filter(({ type }) => type === "kept")).toHaveLength(3);
  });

  it("[ADR-0365-D4] stops the sound when the owner cuts in, keeps where it stopped, and hands the correction over", async () => {
    const call = await replay("i01");

    expect(call.asked.map(({ owner }) => owner.text)).toEqual([
      "用你自己的话，从头到尾讲讲一个人刚搬到新城市会经历些什么。",
      "等一下，先停。",
      "帮我看看明天都有哪些安排，一件一件念给我听。",
      "哎，不用讲了。",
    ]);
    expect(call.asked[1]?.owner.alsoHeard).toEqual(["等一下先庭", "再讲一下"]);
    const stops = call.toPhone.filter(({ type }) => type === "stop");
    expect(stops.map(({ at }) => Math.round(at / 100) / 10)).toEqual([14.7, 32.1]);
    expect(call.stopped.map(({ messageId }) => messageId)).toEqual(["answer-1", "answer-2"]);
    for (const { lastWords } of call.stopped) expect(lastWords.length).toBeGreaterThan(0);
    expect(call.replies.every(({ cut }) => !cut)).toBe(true);
  });

  it("[ADR-0365-D4] 叫它停：照录下来的那通重放，不再回一句，也不开任务", async () => {
    const call = await replay("i01", { 先庭: "be_quiet", 不用讲了: "be_quiet" });

    expect(call.asked.map(({ owner }) => owner.text)).toEqual([
      "用你自己的话，从头到尾讲讲一个人刚搬到新城市会经历些什么。",
      "帮我看看明天都有哪些安排，一件一件念给我听。",
    ]);
    expect(call.exchanges.map(({ owner, reply }) => [owner.text, reply])).toEqual([
      ["等一下，先停。", null],
      ["哎，不用讲了。", null],
    ]);
    const said = call.toPhone.flatMap((message) =>
      message.type === "saying" ? [message.text] : [],
    );
    expect(said.join("")).not.toContain("那就不讲了");
  });

  it("[ADR-0365-D1] tells the front only what the brain answered, word for word", async () => {
    const call = await replay("i01");
    const results = call.toFront.filter(({ role }) => role === "tool");

    expect(results).toHaveLength(2);
    expect(results[0]?.["text"]).toMatch(/^result done\n刚搬到新城市/u);
    expect(results[0]?.["spoken"]).toMatch(/^刚搬到新城市，大多数人会经过四个阶段。/u);
    expect(call.exchanges).toEqual([]);
  });
});
