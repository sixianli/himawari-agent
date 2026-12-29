import { describe, expect, it } from "vitest";
import type {
  VoiceBrainNews,
  VoiceFrontHandlers,
  VoicePhone,
  VoicePhoneMessage,
  VoiceSightLook,
  VoiceSightPort,
  VoiceSightQuestion,
  VoiceTurnJudgePort,
  VoiceTurnMeaning,
} from "../src/index.js";
import {
  clipSpokenText,
  firstSpokenLetters,
  lastSpokenLetters,
  plainSpokenText,
  VoiceCall,
  VoicePhoneHearing,
  VoiceSpeakingPace,
} from "../src/index.js";

const PACE = {
  beatMs: 80,
  micSlackMs: 240,
  settleMs: 1500,
  noReplyMs: 3000,
  pauseBeforeFrontMs: 1500,
  stopReportMs: 1000,
  quietMs: 180_000,
  phoneGoneMs: 30_000,
  millisecondsPerLetter: 200,
  paceLetters: 12,
  lastWordsLetters: 4,
  rememberedExchanges: 2,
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

class HandClock {
  at = 0;
  #timers: { at: number; run: () => void }[] = [];

  now = () => this.at;

  after = (milliseconds: number, run: () => void) => {
    const timer = { at: this.at + milliseconds, run };
    this.#timers.push(timer);
    return () => {
      this.#timers = this.#timers.filter((other) => other !== timer);
    };
  };

  async pass(milliseconds: number): Promise<void> {
    const end = this.at + milliseconds;
    await this.settle();
    for (;;) {
      this.#timers.sort((left, right) => left.at - right.at);
      const next = this.#timers[0];
      if (!next || next.at > end) break;
      this.#timers.shift();
      this.at = next.at;
      next.run();
      await this.settle();
    }
    this.at = end;
    await this.settle();
  }

  async settle(): Promise<void> {
    for (let turn = 0; turn < 20; turn += 1) await Promise.resolve();
  }
}

type Turn = Parameters<VoiceTurnJudgePort["meaning"]>[0];

function setup(
  judge: (turn: Turn) => Promise<VoiceTurnMeaning> = async () => "only_chat",
  sight?: VoiceSightPort,
) {
  const clock = new HandClock();
  const log: string[] = [];
  const phoneGot: VoicePhoneMessage[] = [];
  const asked: { text: string; alsoHeard: readonly string[]; claimed: string | null }[] = [];
  const seenByBrain: (string | null)[] = [];
  const exchanges: { owner: string; reply: string | null }[] = [];
  const replies: { text: string; cut: boolean }[] = [];
  const stoppedReading: { messageId: string; lastWords: string }[] = [];
  const failures: string[] = [];
  let heardByFront = 0;
  let front: VoiceFrontHandlers | undefined;
  let news: (item: VoiceBrainNews) => void = () => undefined;
  const phone: VoicePhone = {
    send: (message) => void phoneGot.push(message),
    play: () => void log.push("play"),
    leave: () => void log.push("old phone let go"),
  };
  const call = new VoiceCall({
    id: "call",
    pace: PACE,
    clock,
    words: { restIsWritten: "……剩下的写在聊天里了。" },
    phone,
    front: {
      open(_callId, handlers) {
        front = handlers;
        return {
          begin: () => undefined,
          hear: (sound) => {
            heardByFront += sound.byteLength;
          },
          alreadyAsked: (text) => void log.push(`already:${text}`),
          answer: ({ outcome, text }) => void log.push(`answer:${outcome}:${text}`),
          readOn: ({ part, text, last }) =>
            void log.push(`read:${part.partId}:${text}${last ? "$" : ""}`),
          progress: (text) => void log.push(`progress:${text}`),
          asksOwner: (title) => void log.push(`asks:${title}`),
          beQuiet: () => void log.push("be quiet"),
          close: () => void log.push("front closed"),
        };
      },
    },
    brain: {
      async ask({ owner, frontClaimed, seen }) {
        seenByBrain.push(seen);
        asked.push({ ...owner, claimed: frontClaimed });
        return { messageId: `m${asked.length}`, runId: `r${asked.length}` };
      },
      listen(listener) {
        news = listener;
        return () => void log.push("brain unheard");
      },
    },
    judge: { meaning: judge },
    transcript: {
      async keepExchange({ owner, reply }) {
        exchanges.push({ owner: owner.text, reply: reply?.text ?? null });
        return { ownerMessageId: "chat", replyMessageId: null };
      },
      async keepReply({ text, cut }) {
        replies.push({ text, cut });
        return { messageId: `reply${replies.length}` };
      },
      stoppedReading: async (input) => void stoppedReading.push(input),
    },
    ...(sight ? { sight } : {}),
    onFailure: (stage) => failures.push(stage),
  });
  call.start();
  return {
    call,
    clock,
    log,
    phoneGot,
    asked,
    seenByBrain,
    exchanges,
    replies,
    stoppedReading,
    failures,
    front: () => front as VoiceFrontHandlers,
    news: (item: VoiceBrainNews) => news(item),
    heardByFront: () => heardByFront,
    states: () => phoneGot.flatMap((message) => (message.type === "state" ? [message.state] : [])),
  };
}

const answered = (text: string): VoiceBrainNews => ({
  type: "answered",
  runId: `run:${text}`,
  messageId: `message:${text}`,
  answer: { outcome: "done", text },
});

describe("before the voice front is connected", () => {
  it("[ADR-0365-D5] sends the first sentence to the brain and holds the answer until the front can say it", async () => {
    const { call, clock, log, asked, front, news, states } = setup();
    call.micSound(new Uint8Array(32_000 * 2));
    call.phoneHeard({ fromMs: 0, toMs: 1800, text: "周五去大阪见田中", final: false });
    await clock.pass(1500);
    call.phoneHeard({ fromMs: 0, toMs: 1900, text: "周五去大阪见田中", final: true });
    call.phoneSettled(2000);
    await clock.settle();

    expect(asked).toEqual([{ text: "周五去大阪见田中", alsoHeard: [], claimed: null }]);

    news(answered("8:50 出门就行"));
    expect(log).toEqual([]);
    expect(states()).toEqual(["connecting"]);
    front().onReady();

    expect(log).toEqual(["already:周五去大阪见田中", "answer:done:8:50 出门就行"]);
    expect(states()).toEqual(["connecting", "live"]);
  });

  it("[ADR-0365-D5] lets the owner finish the sentence before the front starts listening", async () => {
    const { call, clock, asked, front, states } = setup();
    call.phoneHeard({ fromMs: 0, toMs: 900, text: "帮我看下", final: false });
    front().onReady();
    call.micSound(new Uint8Array(32_000));

    expect(states()).toEqual(["connecting"]);

    call.phoneHeard({ fromMs: 0, toMs: 990, text: "帮我看下几点出门", final: true });
    await clock.pass(3100);

    expect(asked.map(({ text }) => text)).toEqual(["帮我看下几点出门"]);
    expect(states()).toEqual(["connecting", "live"]);
  });
});

const HEAR_AND_SAY = (reply: string) => (front: VoiceFrontHandlers, said: string) => {
  front.onEvent({ type: "hearing" });
  front.onEvent({ type: "heard", text: said });
  front.onEvent({ type: "reply_started", reads: null });
  front.onEvent({ type: "reply_text", text: reply });
  front.onSound(new Uint8Array(96 * 400));
  front.onEvent({ type: "reply_done", text: reply, cut: false });
};

describe("一句话是什么意思，先判断再开口、再决定要不要办", () => {
  it("[ADR-0365-D1] 叫它安静：不再出一个字的声音，不开任务，晚到的结果也不念", async () => {
    const { call, clock, asked, exchanges, front, log, news, phoneGot } = setup(
      async ({ owner }) => (owner.text === "你安静点" ? "be_quiet" : "only_chat"),
    );
    front().onReady();
    call.micSound(new Uint8Array(32_000));
    HEAR_AND_SAY("好，我不说了。")(front(), "你安静点");
    await clock.pass(3000);
    news(answered("今晚不下雨"));
    news({ type: "doing", text: "在查天气" });
    await clock.pass(3000);

    expect(log.filter((line) => line !== "be quiet")).toEqual([]);
    expect(phoneGot.filter(({ type }) => type === "speaking" || type === "saying")).toEqual([]);
    expect(asked).toEqual([]);
    expect(exchanges).toEqual([{ owner: "你安静点", reply: null }]);
  });

  it("[ADR-0365-D1] 正在念的时候叫它安静：当场停，之后再说话照常回", async () => {
    const { call, clock, asked, front, log, news, phoneGot } = setup(async ({ owner }) =>
      owner.text === "别念了" ? "be_quiet" : "only_chat",
    );
    front().onReady();
    call.micSound(new Uint8Array(32_000));
    front().onEvent({ type: "reply_started", reads: { kind: "answer", messageId: "m1" } });
    front().onSound(new Uint8Array(96 * 3000));
    front().onEvent({ type: "heard", text: "别念了" });
    await clock.settle();
    front().onSound(new Uint8Array(96 * 500));
    front().onEvent({ type: "reply_done", text: "第一条是物业发的", cut: true });

    expect(phoneGot).toContainEqual({ type: "stop", reply: 1 });
    expect(log.filter((line) => line === "play")).toHaveLength(1);

    news({ type: "asks", approvalId: "a1", title: "发给房东" });
    call.micSound(new Uint8Array(32_000));
    HEAR_AND_SAY("在的。")(front(), "你还在吗");
    await clock.pass(3000);

    expect(log.filter((line) => line === "play")).toHaveLength(2);
    expect(log).toContain("asks:发给房东");
    expect(asked).toEqual([]);
  });

  it("[ADR-0365-D1] 声音模型自己转交了一句道谢，也不开任务", async () => {
    const { call, clock, asked, exchanges, front } = setup();
    front().onReady();
    call.micSound(new Uint8Array(32_000));
    front().onEvent({ type: "heard", text: "不用不用谢啦" });
    front().onEvent({ type: "handed_over", text: "不用不用谢啦" });
    front().onEvent({ type: "reply_started", reads: null });
    front().onEvent({ type: "reply_done", text: "不客气。", cut: false });
    await clock.pass(3000);

    expect(asked).toEqual([]);
    expect(exchanges).toEqual([{ owner: "不用不用谢啦", reply: "不客气。" }]);
  });

  it("[ADR-0365-D1] 追问正在办的事：判断时知道那件事还在办，办完就不算了", async () => {
    const working: (readonly string[])[] = [];
    const before: Turn["before"][] = [];
    const { call, clock, asked, front, news } = setup(async (turn) => {
      working.push(turn.working);
      before.push(turn.before);
      return turn.owner.text === "明天几点有车" ? "hand_over" : "only_chat";
    });
    front().onReady();
    call.micSound(new Uint8Array(32_000));
    front().onEvent({ type: "heard", text: "明天几点有车" });
    await clock.pass(5000);
    call.micSound(new Uint8Array(32_000));
    front().onEvent({ type: "heard", text: "看得怎么样了" });
    await clock.pass(5000);
    news({
      type: "answered",
      runId: "r1",
      messageId: "m1",
      answer: { outcome: "done", text: "八点五十有一班，要订吗？" },
    });
    call.micSound(new Uint8Array(32_000));
    front().onEvent({ type: "heard", text: "嗯" });
    await clock.pass(5000);

    expect(asked.map(({ text }) => text)).toEqual(["明天几点有车"]);
    expect(working).toEqual([[], ["明天几点有车"], []]);
    expect(before.at(-1)?.at(-1)).toEqual({ owner: null, reply: "八点五十有一班，要订吗？" });
  });

  it("[ADR-0365-D1] 判断迟迟不回来时照常开口，不让人干等", async () => {
    const { call, clock, front, log } = setup(() => new Promise(() => undefined));
    front().onReady();
    call.micSound(new Uint8Array(32_000));
    HEAR_AND_SAY("早。")(front(), "早上好");
    await clock.pass(PACE.meaningMs - 1);
    expect(log).toEqual([]);
    await clock.pass(1);
    expect(log).toEqual(["play"]);
  });
});

describe("while the call is live", () => {
  it("[ADR-0365-D8] keeps the front's clock running with silence when the phone sends nothing", async () => {
    const { clock, front, heardByFront } = setup();
    front().onReady();
    await clock.pass(4000);

    expect(heardByFront()).toBeGreaterThanOrEqual((4000 - 400) * 32);
    expect(heardByFront()).toBeLessThanOrEqual(4000 * 32);
  });

  it("[ADR-0365-D1] hands a sentence over when the judge cannot answer, so nothing is lost", async () => {
    const { call, clock, asked, exchanges, failures, front } = setup(async () => {
      throw new Error("JUDGE_DOWN");
    });
    front().onReady();
    call.micSound(new Uint8Array(32_000));
    front().onEvent({ type: "hearing" });
    front().onEvent({ type: "heard", text: "记一下" });
    call.phoneHeard({ fromMs: 0, toMs: 900, text: "记一下", final: true });
    call.phoneSettled(1000);
    await clock.pass(3000);

    expect(asked).toEqual([{ text: "记一下", alsoHeard: [], claimed: null }]);
    expect(exchanges).toEqual([]);
    expect(failures).toEqual(["judge"]);
  });

  it("[ADR-0365-D6] uses what the front heard when the phone's transcript never arrives", async () => {
    const { call, clock, exchanges, front, phoneGot } = setup();
    front().onReady();
    call.micSound(new Uint8Array(32_000));
    front().onEvent({ type: "heard", text: "你好呀" });
    front().onEvent({ type: "reply_started", reads: null });
    front().onEvent({ type: "reply_done", text: "你好。", cut: false });
    await clock.pass(1500);

    expect(phoneGot).toContainEqual({ type: "settle", throughMs: 1000 });
    expect(exchanges).toEqual([{ owner: "你好呀", reply: "你好。" }]);
  });

  it("[ADR-0365-D3] keeps only the part of a reply that was heard before the owner cut in", async () => {
    const { call, clock, exchanges, front, phoneGot } = setup();
    front().onReady();
    front().onEvent({ type: "heard", text: "讲讲京都" });
    await clock.settle();
    front().onEvent({ type: "reply_started", reads: null });
    front().onSound(new Uint8Array(96 * 3000));
    front().onEvent({ type: "reply_stopped" });
    front().onEvent({ type: "reply_done", text: "京都，是一座很老的城市。", cut: true });
    call.phoneStopped(1, 1000);
    await clock.pass(1500);

    expect(phoneGot).toContainEqual({ type: "stop", reply: 1 });
    expect(exchanges).toEqual([{ owner: "讲讲京都", reply: "京都，是一座" }]);
  });

  it("[ADR-0365-D3] keeps what the front said on its own, so nothing heard is missing from the chat", async () => {
    const { clock, replies, exchanges, front, phoneGot } = setup();
    front().onReady();
    front().onEvent({ type: "heard", text: "讲讲京都" });
    front().onEvent({ type: "reply_started", reads: null });
    front().onEvent({ type: "reply_done", text: "好。", cut: false });
    front().onEvent({ type: "reply_started", reads: null });
    front().onEvent({ type: "reply_done", text: "京都很老。", cut: false });
    front().onEvent({ type: "heard", text: "" });
    front().onEvent({ type: "reply_started", reads: null });
    front().onEvent({ type: "reply_done", text: "嗯？", cut: false });
    await clock.pass(4500);

    expect(exchanges).toEqual([{ owner: "讲讲京都", reply: "好。" }]);
    expect(replies).toEqual([
      { text: "京都很老。", cut: false },
      { text: "嗯？", cut: false },
    ]);
    expect(
      phoneGot.flatMap((message) =>
        message.type === "kept"
          ? [[message.reply, message.ownerMessageId, message.replyMessageId]]
          : [],
      ),
    ).toEqual([
      [1, "chat", null],
      [2, null, "reply1"],
      [3, null, "reply2"],
    ]);
  });

  it("[ADR-0365-D3] sends the words of its own replies, not of an answer already on the screen", async () => {
    const { front, phoneGot } = setup();
    front().onReady();
    front().onEvent({ type: "reply_started", reads: { kind: "answer", messageId: "m1" } });
    front().onEvent({ type: "reply_text", text: "查到了" });
    front().onEvent({ type: "reply_done", text: "查到了", cut: false });
    front().onEvent({ type: "reply_started", reads: { kind: "progress" } });
    front().onEvent({ type: "reply_text", text: "在查日历" });
    front().onEvent({ type: "reply_done", text: "在查日历", cut: false });
    front().onEvent({ type: "reply_started", reads: null });
    front().onEvent({ type: "reply_text", text: "嗯。" });

    expect(phoneGot.filter(({ type }) => type === "saying")).toEqual([
      { type: "saying", reply: 3, text: "嗯。" },
    ]);
  });

  it("[ADR-0365-D5] hands over words spoken while the phone was cut off, which the front never heard", async () => {
    const { call, clock, asked, front, log } = setup();
    front().onReady();
    call.micSound(new Uint8Array(32_000));
    call.micAt(6000);
    call.phoneHeard({ fromMs: 2000, toMs: 5000, text: "明早七点叫我", final: true });
    call.phoneSettled(6000);
    await clock.pass(1500);

    expect(asked.map(({ text }) => text)).toEqual(["明早七点叫我"]);
    expect(log).toContain("already:明早七点叫我");
  });

  it("[ADR-0365-D5] leaves a sentence whole when only a piece of its sound was lost", async () => {
    const { call, clock, asked, exchanges, front } = setup();
    front().onReady();
    call.micSound(new Uint8Array(32_000));
    front().onEvent({ type: "hearing" });
    call.micAt(1800);
    call.phoneHeard({ fromMs: 200, toMs: 2600, text: "今天天气不错", final: true });
    await clock.pass(1500);
    call.micSound(new Uint8Array(32_000));
    front().onEvent({ type: "heard", text: "今天不错" });
    call.phoneSettled(2800);
    await clock.pass(3000);

    expect(asked).toEqual([]);
    expect(exchanges).toEqual([{ owner: "今天天气不错", reply: null }]);
  });

  it("[ADR-0365-D7] asks for the owner's consent once per approval", async () => {
    const { front, news, log } = setup();
    front().onReady();
    news({ type: "asks", approvalId: "a1", title: "发消息给田中" });
    news({ type: "asks", approvalId: "a1", title: "发消息给田中" });

    expect(log).toEqual(["asks:发消息给田中"]);
  });
});

function sightThat(look: VoiceSightLook | null) {
  const questions: VoiceSightQuestion[] = [];
  let finish: () => void = () => undefined;
  const done = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const sight: VoiceSightPort = {
    look(question) {
      questions.push(question);
      return look && done.then(() => look);
    },
    stop: () => void questions.push({ owner: { text: "stopped", alsoHeard: [] }, before: [] }),
  };
  return { sight, questions, finish };
}

describe("while the owner is showing something", () => {
  it("[ADR-0401-D5] looks the moment the sentence ends, and says the answer once it is in the chat", async () => {
    const { sight, questions, finish } = sightThat({
      kind: "answered",
      text: Promise.resolve("每天三次。"),
    });
    const { call, clock, asked, exchanges, replies, front, log } = setup(
      async () => "hand_over",
      sight,
    );
    front().onReady();
    call.micSound(new Uint8Array(32_000));
    call.phoneHeard({ fromMs: 0, toMs: 900, text: "这个药一天几次", final: true });
    call.phoneSettled(1000);
    front().onEvent({ type: "heard", text: "这个要一天几次" });

    expect(questions).toEqual([
      { owner: { text: "这个药一天几次", alsoHeard: ["这个要一天几次"] }, before: [] },
    ]);

    front().onEvent({ type: "reply_started", reads: null });
    front().onEvent({ type: "reply_done", text: "我看看。", cut: false });
    front().onEvent({ type: "handed_over", text: "这个药一天几次" });
    finish();
    await clock.settle();

    expect(log).toEqual(["answer:done:每天三次。"]);
    expect(exchanges).toEqual([{ owner: "这个药一天几次", reply: "每天三次。" }]);
    expect(replies).toEqual([{ text: "我看看。", cut: false }]);
    expect(asked).toEqual([]);
  });

  it("[ADR-0401-D5] gives the main conversation the words and what was seen when something must be done", async () => {
    const { sight, finish } = sightThat({
      kind: "act",
      seen: Promise.resolve("单子上是周三下午两点。"),
    });
    const { clock, asked, seenByBrain, exchanges, front } = setup(async () => "only_chat", sight);
    front().onReady();
    front().onEvent({ type: "heard", text: "把这个记到日历里" });
    finish();
    await clock.pass(3000);

    expect(asked).toEqual([{ text: "把这个记到日历里", alsoHeard: [], claimed: null }]);
    expect(seenByBrain).toEqual(["单子上是周三下午两点。"]);
    expect(exchanges).toEqual([]);
  });

  it.each([
    ["the words are about something else", { kind: "elsewhere" } as const],
    ["nothing is being shown", null],
  ])("[ADR-0401-D5] goes on as a call without a picture when %s", async (_why, look) => {
    const { sight, finish } = sightThat(look);
    const { clock, asked, seenByBrain, front } = setup(async () => "hand_over", sight);
    front().onReady();
    front().onEvent({ type: "heard", text: "明早七点叫我" });
    finish();
    await clock.pass(3000);

    expect(asked.map(({ text }) => text)).toEqual(["明早七点叫我"]);
    expect(seenByBrain).toEqual([null]);
  });

  it("[ADR-0401-D5] keeps the phone's own voice from guessing at a picture it cannot see", async () => {
    const { sight, finish } = sightThat({ kind: "answered", text: Promise.resolve("每天三次。") });
    const { call, clock, front, log, phoneGot, replies } = setup(async () => "only_chat", sight);
    front().onEvent({ type: "voice", voice: "phone", why: null });
    front().onReady();
    call.micSound(new Uint8Array(32_000));
    call.phoneHeard({ fromMs: 0, toMs: 900, text: "这个药一天几次", final: true });
    call.phoneSettled(1000);
    front().onEvent({ type: "heard", text: "这个药一天几次" });
    front().onEvent({ type: "reply_started", reads: null });
    front().onEvent({ type: "reply_text", text: "我看不到。" });
    finish();
    await clock.settle();
    front().onEvent({ type: "reply_written" });
    front().onEvent({ type: "reply_done", text: "我看不到。", cut: false });
    await clock.pass(3000);

    expect(phoneGot.filter(({ type }) => type === "speaking" || type === "saying")).toEqual([]);
    expect(log).toContain("answer:done:每天三次。");
    expect(replies).toEqual([]);
  });

  it.each([
    ["the owner asked for quiet", "be_quiet", "先别说话"],
    ["the words were for someone else", "not_for_you", "你把那个杯子递给我"],
  ] as const)(
    "[ADR-0401-D5] says nothing about the picture when %s",
    async (_why, meaning, said) => {
      const { sight, finish } = sightThat({
        kind: "answered",
        text: Promise.resolve("一只杯子。"),
      });
      const { clock, asked, front, log } = setup(async () => meaning, sight);
      front().onReady();
      front().onEvent({ type: "heard", text: said });
      finish();
      await clock.pass(3000);

      expect(log.filter((line) => line.startsWith("answer:"))).toEqual([]);
      expect(asked).toEqual([]);
    },
  );

  it("[ADR-0401-D3] stops looking when the call ends", async () => {
    const { sight, questions } = sightThat(null);
    const { call } = setup(async () => "only_chat", sight);
    call.end("owner");
    await call.finished;

    expect(questions.map(({ owner }) => owner.text)).toEqual(["stopped"]);
  });
});

describe("when the phone or the front is lost, or nobody speaks", () => {
  it("[ADR-0365-D3] waits for the phone, then tells it the answer it missed", async () => {
    const { call, clock, front, news, log } = setup();
    front().onReady();
    call.phoneGone();
    news(answered("查到了"));
    await clock.pass(20_000);
    expect(log).toEqual([]);

    const again: VoicePhoneMessage[] = [];
    call.phoneBack({
      send: (message) => void again.push(message),
      play: () => undefined,
      leave: () => undefined,
    });
    await clock.pass(20_000);

    expect(again).toEqual([{ type: "state", state: "live" }]);
    expect(log).toEqual(["old phone let go", "answer:done:查到了"]);
  });

  it("[ADR-0365-D5] ends when the phone does not come back", async () => {
    const { call, clock, log } = setup();
    call.phoneGone();
    await clock.pass(30_000);

    await expect(call.finished).resolves.toBe("phone_gone");
    expect(log).toEqual(["brain unheard", "front closed"]);
  });

  it("[ADR-0365-D5] ends after three minutes without a word, and not a moment after the last one", async () => {
    const { call, clock, front, phoneGot } = setup();
    front().onReady();
    await clock.pass(170_000);
    front().onEvent({ type: "hearing" });
    await clock.pass(170_000);
    expect(phoneGot.some(({ type }) => type === "ended")).toBe(false);
    await clock.pass(10_000);

    await expect(call.finished).resolves.toBe("quiet");
    expect(phoneGot.at(-1)).toEqual({ type: "ended", reason: "quiet" });
  });

  it("[ADR-0365-D9] says the free credit ran out when that is why the front left", async () => {
    const { call, front, phoneGot } = setup();
    front().onGone("credit");

    await expect(call.finished).resolves.toBe("credit");
    expect(phoneGot.at(-1)).toEqual({ type: "ended", reason: "credit" });
  });

  it("[ADR-0365-D1] still hands over the last sentence when the owner hangs up right after it", async () => {
    const { call, asked, front, phoneGot } = setup(async () => "hand_over");
    front().onReady();
    call.phoneHeard({ fromMs: 0, toMs: 1500, text: "明早七点叫我", final: false });
    call.end("owner");
    expect(phoneGot.some(({ type }) => type === "ended")).toBe(false);
    await call.finished;

    expect(asked.map(({ text }) => text)).toEqual(["明早七点叫我"]);
    expect(phoneGot.slice(-2)).toEqual([
      { type: "kept", throughMs: 0, ownerMessageId: "m1", reply: null, replyMessageId: null },
      { type: "ended", reason: "owner" },
    ]);
  });

  it("[ADR-0365-D3] keeps the part that was heard when the owner hangs up in the middle of a reply", async () => {
    const { call, clock, exchanges, stoppedReading, front } = setup();
    front().onReady();
    front().onEvent({ type: "heard", text: "讲讲京都" });
    front().onEvent({ type: "reply_started", reads: null });
    front().onEvent({ type: "reply_text", text: "京都，是一座很老的城市。" });
    front().onSound(new Uint8Array(96 * 3000));
    await clock.pass(1000);
    call.end("owner");
    await call.finished;

    expect(exchanges).toEqual([{ owner: "讲讲京都", reply: "京都，是一座" }]);
    expect(stoppedReading).toEqual([]);
  });

  it("[I-261229-diyc] 边写边念时被打断：后面的不再交给前台，写完后记下你听到哪", async () => {
    const { clock, stoppedReading, front, log, phoneGot, news } = setup();
    front().onReady();
    const writing = (soFar: string) => news({ type: "writing", runId: "r1", partId: "one", soFar });
    writing("京都是一座很老的城市。冬天");
    front().onEvent({
      type: "reply_started",
      reads: { kind: "answer", messageId: null, part: { runId: "r1", partId: "one" } },
    });
    front().onSound(new Uint8Array(96 * 3000));
    await clock.pass(1000);
    front().onEvent({ type: "reply_stopped" });
    front().onEvent({ type: "reply_done", text: "京都是一座很老的城市。", cut: true });
    await clock.pass(1000);
    writing("京都是一座很老的城市。冬天很冷。");
    await clock.settle();
    expect(stoppedReading).toEqual([]);
    news({
      type: "answered",
      runId: "r1",
      messageId: "m1",
      answer: { outcome: "done", text: "京都是一座很老的城市。冬天很冷。" },
    });
    await clock.settle();

    expect(phoneGot.find(({ type }) => type === "speaking")).toMatchObject({
      readsMessageId: "r1",
    });
    expect(log.filter((line) => /^(read|answer):/u.test(line))).toEqual([
      "read:one:京都是一座很老的城市。",
    ]);
    expect(stoppedReading).toEqual([{ messageId: "m1", lastWords: "都是一座" }]);
  });

  it("[ADR-0365-D3] ends at once when the owner cuts in and hangs up before the phone says how much it played", async () => {
    const { call, clock, stoppedReading, front, phoneGot } = setup();
    front().onReady();
    front().onEvent({ type: "reply_started", reads: { kind: "answer", messageId: "m1" } });
    front().onSound(new Uint8Array(96 * 3000));
    await clock.pass(1000);
    front().onEvent({ type: "reply_stopped" });
    front().onEvent({ type: "reply_done", text: "京都是一座很老的城市。", cut: true });
    call.end("owner");
    await call.finished;

    expect(stoppedReading).toEqual([{ messageId: "m1", lastWords: "都是一座" }]);
    expect(phoneGot.at(-1)).toEqual({ type: "ended", reason: "owner" });
  });
});

describe("what the phone heard, by time", () => {
  it("[ADR-0365-D6] gives each turn the words spoken before it closed and drops late repeats", () => {
    const hearing = new VoicePhoneHearing();
    hearing.hear({ fromMs: 0, toMs: 2000, text: "第一句", final: true });
    hearing.hear({ fromMs: 3000, toMs: 5000, text: "第二句", final: false });

    expect(hearing.take(2500)).toBe("第一句");
    expect(hearing.waiting()).toBe("第二句");
    hearing.hear({ fromMs: 0, toMs: 2000, text: "第一句", final: true });
    hearing.hear({ fromMs: 3000, toMs: 5000, text: "第二句", final: true });
    hearing.hear({ fromMs: 3000, toMs: 5000, text: "第二句", final: true });
    expect(hearing.take(6000)).toBe("第二句");
    expect(hearing.waiting()).toBe("");
  });

  it("[ADR-0365-D3] counts only letters that are said aloud", () => {
    expect(firstSpokenLetters("好，我来讲。从前", 4)).toBe("好，我来讲");
    expect(firstSpokenLetters("好", 0)).toBe("");
    expect(lastSpokenLetters("头两个星期，什么都新鲜。", 5)).toBe("什么都新鲜。");
    const pace = new VoiceSpeakingPace(200);
    expect(pace.heardPart("一二三四五六", 600)).toBe("一二三");
    pace.finished("一二三四五六七八九十", 5000, 8);
    expect(pace.heardPart("一二三四五六", 1000)).toBe("一二");
    pace.finished("短", 5000, 8);
    expect(pace.heardPart("一二三四五六", 1000)).toBe("一二");
  });
});

describe("text that is read aloud", () => {
  it("[ADR-0365-D1] leaves out marks, links and code that cannot be said", () => {
    expect(
      plainSpokenText(
        "## 结果\n- **9:30** 的车，见[时刻表](https://example.com/a)\n```js\nx()\n```\nhttps://example.com/b 有原文",
      ),
    ).toBe("结果\n9:30 的车，见时刻表\n有原文");
    expect(plainSpokenText("<|im_end|>好")).toBe("〈 im end 〉好");
  });

  it("[ADR-0365-D1] stops a long answer at a sentence and says the rest is written down", () => {
    expect(clipSpokenText("短。", 10, "其余在聊天里。")).toBe("短。");
    expect(clipSpokenText("第一句话。第二句话。第三句话。", 14, "其余在聊天里。")).toBe(
      "第一句话。其余在聊天里。",
    );
    expect(clipSpokenText("没有句号的一长串文字", 6, "完。")).toBe("没有句号完。");
  });
});
