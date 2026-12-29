import {
  type PhoneTalkMessage,
  readStandInWords,
  type VoiceBrainNews,
  VoiceCall,
  type VoiceClaimJudgePort,
  type VoiceClock,
  type VoiceFrontGoneReason,
  type VoiceFrontHandlers,
  type VoicePhoneMessage,
  type VoiceSaid,
  type VoiceStandIn,
  VoiceStandIns,
  type VoiceTurnMeaning,
} from "@himawari-agent/application";
import { describe, expect, it } from "vitest";

class HandClock implements VoiceClock {
  at = 0;
  readonly #due: { at: number; run: () => void }[] = [];

  now(): number {
    return this.at;
  }

  after(milliseconds: number, run: () => void): () => void {
    const timer = { at: this.at + milliseconds, run };
    this.#due.push(timer);
    return () => {
      const index = this.#due.indexOf(timer);
      if (index >= 0) this.#due.splice(index, 1);
    };
  }

  async pass(milliseconds: number): Promise<void> {
    const end = this.at + milliseconds;
    for (;;) {
      const next = this.#due.filter(({ at }) => at <= end).toSorted((a, b) => a.at - b.at)[0];
      if (!next) break;
      this.#due.splice(this.#due.indexOf(next), 1);
      this.at = next.at;
      next.run();
      await this.settle();
    }
    this.at = end;
    await this.settle();
  }

  async settle(): Promise<void> {
    for (let turn = 0; turn < 40; turn += 1) await Promise.resolve();
  }
}

interface Request {
  readonly messages: readonly PhoneTalkMessage[];
  readonly signal: AbortSignal;
  writes(soFar: string): void;
  ends(output: string): void;
  fails(): void;
}

async function setup({
  machine = true,
  meaning = "only_chat",
  claims = async () => false,
}: {
  machine?: boolean;
  meaning?: VoiceTurnMeaning;
  claims?: VoiceClaimJudgePort["claims"];
} = {}) {
  const clock = new HandClock();
  const phone: VoicePhoneMessage[] = [];
  const toMachine: string[] = [];
  const known: (readonly VoiceSaid[])[] = [];
  const asked: { text: string; claimed: string | null }[] = [];
  const exchanges: { owner: string; reply: string | null; cut: boolean | null }[] = [];
  const replies: { text: string; cut: boolean }[] = [];
  const requests: Request[] = [];
  const failures: string[] = [];
  const machineHeard: number[] = [];
  const played: number[] = [];
  let front: VoiceFrontHandlers | undefined;
  let standIn: VoiceStandIn | undefined;
  let news: (item: VoiceBrainNews) => void = () => undefined;
  const standIns = new VoiceStandIns({
    talk: {
      next: ({ messages }, signal, writtenSoFar) =>
        new Promise((resolve, reject) => {
          requests.push({
            messages,
            signal,
            writes: writtenSoFar,
            ends: resolve,
            fails: () => reject(new Error("TALK_BROKEN")),
          });
          signal.addEventListener("abort", () => reject(signal.reason));
        }),
    },
    machines: machine
      ? {
          open: (_callId, handlers) => {
            front = handlers;
            return {
              begin: (before) => void known.push(before),
              hear: (sound) => void machineHeard.push(sound.reduce((sum, byte) => sum + byte, 0)),
              alreadyAsked: (text) => void toMachine.push(`already:${text}`),
              answer: ({ text }) => void toMachine.push(`answer:${text}`),
              readOn: ({ text, last }) => void toMachine.push(`read:${text}${last ? "$" : ""}`),
              progress: (text) => void toMachine.push(`progress:${text}`),
              asksOwner: (title) => void toMachine.push(`asks:${title}`),
              beQuiet: () => void toMachine.push("quiet"),
              close: () => void toMachine.push("closed"),
            };
          },
        }
      : "credit",
    soul: () => undefined,
    check: { claims },
    pace: {
      pauseMs: 900,
      speakingWithoutWordsMs: 2_000,
      quietBeforeSwapMs: 600,
      longestPerLetterMs: 400,
      playedReportMs: 5_000,
      checkMs: 800,
      moreMs: 1_500,
    },
    words: {
      restIsWritten: "……剩下的写在聊天里了。",
      failed: "这件事没办成。",
      asksOwner: (title) => `在等你同意：${title}。`,
    },
    clock,
    onFailure: (_callId, error) => failures.push((error as Error).message),
  });
  const call = new VoiceCall({
    id: "call",
    pace: {
      beatMs: 80,
      micSlackMs: 240,
      settleMs: 1_500,
      noReplyMs: 3_000,
      pauseBeforeFrontMs: 1_500,
      stopReportMs: 1_000,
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
    },
    clock,
    words: { restIsWritten: "……剩下的写在聊天里了。" },
    phone: {
      send: (message) => void phone.push(message),
      play: (sound) => void played.push(sound.byteLength),
      leave: () => undefined,
    },
    front: {
      open: (callId, handlers) => {
        standIn = standIns.open(callId, handlers);
        return standIn;
      },
    },
    brain: {
      async ask({ owner, frontClaimed }) {
        asked.push({ text: owner.text, claimed: frontClaimed });
        return { messageId: `m${asked.length}`, runId: `r${asked.length}` };
      },
      listen(listener) {
        news = listener;
        return () => undefined;
      },
    },
    judge: { meaning: async () => meaning },
    transcript: {
      async keepExchange({ owner, reply }) {
        exchanges.push({
          owner: owner.text,
          reply: reply?.text ?? null,
          cut: reply?.cut ?? null,
        });
        return { ownerMessageId: "chat", replyMessageId: null };
      },
      async keepReply({ text, cut }) {
        replies.push({ text, cut });
        return { messageId: `reply${replies.length}` };
      },
      stoppedReading: async () => undefined,
    },
    onFailure: (stage) => failures.push(stage),
  });
  call.start();
  await clock.settle();
  let said = 0;
  const speak = async (text: string) => {
    const fromMs = clock.at;
    await clock.pass(400);
    call.micSound(new Uint8Array(400 * 32).fill(1));
    call.phoneHeard({ fromMs: said, toMs: said + 400, text, final: false });
    said += 400;
    return fromMs;
  };
  const settleWords = () => {
    const settle = phone.findLast((message) => message.type === "settle");
    if (settle?.type === "settle") call.phoneSettled(settle.throughMs);
  };
  const latest = () => requests.at(-1) as Request;
  const speaking = () => {
    const message = phone.findLast(({ type }) => type === "speaking");
    return message?.type === "speaking" ? message.reply : 0;
  };
  const playOut = async () => {
    call.phonePlayed(speaking(), 1_000);
    await clock.settle();
  };
  const machineUp = async () => {
    front?.onConnected();
    await clock.pass(600);
    front?.onReady();
    await clock.pass(600);
  };
  return {
    call,
    clock,
    phone,
    toMachine,
    known,
    asked,
    exchanges,
    replies,
    requests,
    failures,
    machineHeard,
    played,
    speak,
    settleWords,
    latest,
    speaking,
    playOut,
    machineUp,
    front: () => front as VoiceFrontHandlers,
    standIn: () => standIn as VoiceStandIn,
    tell: (item: VoiceBrainNews) => news(item),
    of: <Type extends VoicePhoneMessage["type"]>(type: Type) =>
      phone.filter(
        (message): message is Extract<VoicePhoneMessage, { type: Type }> => message.type === type,
      ),
  };
}

describe("手机先陪着聊，显卡在后面开", () => {
  it("一接上就能说，不等显卡", async () => {
    const s = await setup();
    expect(s.of("state").at(-1)).toEqual({
      type: "state",
      state: "live",
      voice: "phone",
      why: null,
    });
    await s.speak("你好呀");
    await s.clock.pass(900);
    s.latest().writes("【闲聊】你好");
    s.latest().ends("【闲聊】你好，今天怎么样？");
    await s.clock.settle();
    expect(s.of("speaking").at(-1)).toMatchObject({ voice: "phone", readsMessageId: null });
    expect(
      s
        .of("saying")
        .map(({ text }) => text)
        .join(""),
    ).toBe("你好，今天怎么样？");
    expect(s.of("said")).toHaveLength(1);
    s.settleWords();
    await s.playOut();
    expect(s.exchanges).toEqual([{ owner: "你好呀", reply: "你好，今天怎么样？", cut: false }]);
    expect(s.asked).toEqual([]);
  });

  it("要办的事不等话念完就交给主模型，只交一次", async () => {
    const s = await setup({ meaning: "hand_over" });
    await s.speak("提醒我八点打电话");
    await s.clock.pass(900);
    s.latest().writes("【转交】");
    await s.clock.settle();
    s.settleWords();
    await s.clock.settle();
    expect(s.asked).toEqual([{ text: "提醒我八点打电话", claimed: null }]);
    s.latest().ends("【转交】好，我看一下。");
    await s.clock.settle();
    await s.playOut();
    await s.clock.pass(5_000);
    expect(s.asked).toHaveLength(1);
    expect(s.replies).toEqual([{ text: "好，我看一下。", cut: false }]);
  });

  it("快模型没标转交时，判断模型再补一道；快模型坏了也照样交出去", async () => {
    const s = await setup({ meaning: "hand_over" });
    await s.speak("我对花生过敏");
    await s.clock.pass(900);
    s.latest().ends("【闲聊】那可得小心。");
    await s.clock.settle();
    s.settleWords();
    await s.playOut();
    expect(s.asked).toEqual([{ text: "我对花生过敏", claimed: "那可得小心。" }]);
    await s.speak("明天几点的飞机");
    await s.clock.pass(900);
    s.latest().fails();
    await s.clock.settle();
    s.settleWords();
    await s.clock.pass(3_000);
    expect(s.asked.at(-1)).toEqual({ text: "明天几点的飞机", claimed: null });
    expect(s.failures).toEqual(["TALK_BROKEN"]);
  });

  it("话还没说完就接着说，两截合成一句，不抢话", async () => {
    const s = await setup();
    await s.speak("我想");
    await s.clock.pass(900);
    const first = s.latest();
    s.call.phoneHeard({ fromMs: 0, toMs: 1_300, text: "我想去大阪", final: false });
    expect(first.signal.aborted).toBe(true);
    await s.clock.pass(900);
    expect(s.latest().messages.map(({ content }) => content)).toEqual(["我想去大阪"]);
    expect(s.of("speaking")).toEqual([]);
  });

  it("你一开口它就停，记到哪算哪，没说完的不当成说过", async () => {
    const s = await setup();
    await s.speak("讲个笑话");
    await s.clock.pass(900);
    s.latest().ends("【闲聊】从前有一只猫，它每天都在等一条鱼。");
    await s.clock.settle();
    s.settleWords();
    await s.speak("等下");
    expect(s.of("stop")).toEqual([{ type: "stop", reply: s.speaking() }]);
    s.call.phoneStopped(s.speaking(), 800);
    await s.clock.settle();
    expect(s.exchanges).toEqual([{ owner: "讲个笑话", reply: "从前有一", cut: true }]);
    await s.clock.pass(900);
    expect(s.latest().messages.at(1)?.content).toMatch(/^【闲聊】从前有一只猫.*说到一半被打断/u);
  });

  it("[I-261229-dft1] 念过的结果不混进它自己说过的话，也不留成一句没答的话，免得它再念一遍", async () => {
    const s = await setup({ machine: false, meaning: "hand_over" });
    await s.speak("你好");
    await s.clock.pass(900);
    s.latest().ends("【闲聊】你好。");
    await s.clock.settle();
    s.settleWords();
    await s.playOut();
    s.tell({
      type: "answered",
      runId: "r",
      messageId: "answer-1",
      answer: { outcome: "done", text: "草稿写好了，发吗？" },
    });
    await s.playOut();
    await s.speak("发吧");
    await s.clock.pass(900);
    expect(s.latest().messages).toEqual([
      { role: "user", content: "你好" },
      { role: "assistant", content: "【闲聊】你好。" },
      { role: "user", content: expect.stringMatching(/^（结果）草稿写好了/u) },
      { role: "assistant", content: "【安静】" },
      { role: "user", content: "发吧" },
    ]);
    s.latest().ends("（结果）已经发给陈晓雯了。");
    await s.clock.settle();
    s.settleWords();
    await s.clock.settle();
    expect(s.of("saying").at(-1)?.text).toContain("草稿写好了");
    expect(s.asked.map(({ text }) => text)).toEqual(["你好", "发吧"]);
  });

  it("[I-261229-dft1] 快模型在回话后面自己编一段结果，不念，也不留在上文里", async () => {
    const s = await setup({ machine: false, meaning: "hand_over" });
    await s.speak("信寄了吗");
    await s.clock.pass(900);
    s.latest().ends("【转交】我去看看。\n\n（结果）昨天下午寄出去了。");
    await s.clock.settle();
    s.settleWords();
    await s.playOut();
    expect(s.of("saying").map(({ text }) => text)).toEqual(["我去看看。"]);
    await s.speak("好的");
    await s.clock.pass(900);
    expect(s.latest().messages).toEqual([
      { role: "user", content: "信寄了吗" },
      { role: "assistant", content: "【转交】我去看看。" },
      { role: "user", content: "好的" },
    ]);
  });

  it("[I-261229-dft1] 回话说得像已经办好了，就不念，也不留在上文里；事照样交给主模型", async () => {
    const checked: Parameters<VoiceClaimJudgePort["claims"]>[0][] = [];
    const s = await setup({
      machine: false,
      meaning: "hand_over",
      claims: async (spoken) => {
        checked.push(spoken);
        return spoken.reply.includes("记住了");
      },
    });
    await s.speak("我对虾过敏");
    await s.clock.pass(900);
    s.latest().writes("【转交】这个我记");
    await s.clock.settle();
    expect(s.of("saying")).toEqual([]);
    s.latest().ends("【转交】这个我记住了。");
    await s.clock.settle();
    s.settleWords();
    await s.clock.pass(5_000);
    expect(checked).toEqual([{ before: [], said: "我对虾过敏", reply: "这个我记住了。" }]);
    expect(s.of("saying")).toEqual([]);
    expect(s.asked.map(({ text }) => text)).toEqual(["我对虾过敏"]);
    await s.speak("嗯");
    await s.clock.pass(900);
    expect(s.latest().messages).toEqual([
      { role: "user", content: "我对虾过敏" },
      { role: "assistant", content: "【转交】" },
      { role: "user", content: "嗯" },
    ]);
    s.latest().ends("【闲聊】嗯，你说。");
    await s.clock.settle();
    expect(s.of("saying").map(({ text }) => text)).toEqual(["嗯，你说。"]);
  });

  it.each([
    ["迟迟没有回话", () => new Promise<boolean>(() => undefined), []],
    ["坏了", () => Promise.reject(new Error("CHECK_BROKEN")), ["CHECK_BROKEN"]],
  ])("[I-261229-dft1] 核对%s，也不让通话哑掉", async (_what, claims, failures) => {
    const s = await setup({ machine: false, claims });
    await s.speak("你好");
    await s.clock.pass(900);
    s.latest().ends("【闲聊】你好。");
    await s.clock.settle();
    await s.clock.pass(800);
    expect(s.of("saying").map(({ text }) => text)).toEqual(["你好。"]);
    expect(s.failures).toEqual(failures);
  });

  it("[I-261229-dft1] 核对到一半用户又开口，那句就不念了，结果也不会插进来", async () => {
    let settle: (claims: boolean) => void = () => undefined;
    const s = await setup({
      machine: false,
      claims: () =>
        new Promise((resolve) => {
          settle = resolve;
        }),
    });
    await s.speak("你好");
    await s.clock.pass(900);
    s.latest().ends("【闲聊】你好。");
    await s.clock.settle();
    await s.speak("帮我看个东西");
    settle(false);
    await s.clock.settle();
    expect(s.of("saying")).toEqual([]);
    await s.clock.pass(900);
    expect(s.latest().messages.at(1)).toEqual({ role: "assistant", content: "【闲聊】" });
  });

  it("[ADR-0365-D1] 叫它安静时快模型还是写了一句客气话，也不念出来", async () => {
    const s = await setup({ machine: false, meaning: "be_quiet" });
    await s.speak("你先安静");
    await s.clock.pass(900);
    s.latest().ends("【闲聊】好，我不说了。");
    await s.clock.settle();
    s.settleWords();
    await s.clock.pass(5_000);

    expect(s.of("saying")).toEqual([]);
    expect(s.asked).toEqual([]);
  });

  it("[ADR-0365-D1] 叫它安静：快模型只写标记，一个字不说；排着没念的结果也不念", async () => {
    const s = await setup({ machine: false, meaning: "be_quiet" });
    await s.speak("你先安静");
    s.tell({
      type: "answered",
      runId: "r",
      messageId: "answer-1",
      answer: { outcome: "done", text: "今晚不下雨。" },
    });
    await s.clock.pass(900);
    s.latest().ends("【安静】");
    await s.clock.settle();
    s.settleWords();
    await s.clock.pass(5_000);

    expect(s.of("speaking")).toEqual([]);
    expect(s.asked).toEqual([]);
    expect(s.exchanges).toEqual([{ owner: "你先安静", reply: null, cut: null }]);
  });

  it("显卡好了，趁你们都停下来才换，前面的话一起交过去", async () => {
    const s = await setup();
    await s.speak("你好呀");
    await s.clock.pass(900);
    s.front().onConnected();
    await s.clock.pass(2_000);
    expect(s.known).toEqual([]);
    s.latest().ends("【闲聊】你好。");
    await s.clock.settle();
    await s.clock.pass(1_000);
    expect(s.known).toEqual([]);
    await s.playOut();
    await s.clock.pass(600);
    expect(s.known).toEqual([
      [
        { role: "owner", text: "你好呀" },
        { role: "himawari", text: "你好。" },
      ],
    ]);
    s.front().onReady();
    await s.clock.pass(600);
    expect(s.of("state").at(-1)).toEqual({
      type: "state",
      state: "live",
      voice: "machine",
      why: null,
    });
    s.machineHeard.length = 0;
    s.call.micSound(new Uint8Array(320).fill(1));
    expect(s.machineHeard).toEqual([320]);
    s.front().onEvent({ type: "hearing" });
    s.front().onEvent({ type: "reply_started", reads: null });
    expect(s.of("speaking").at(-1)).toMatchObject({ voice: "machine" });
  });

  it("换之前显卡只听到静音，也插不上话", async () => {
    const s = await setup();
    s.front().onConnected();
    s.call.micSound(new Uint8Array(320).fill(1));
    expect(s.machineHeard.every((sum) => sum === 0)).toBe(true);
    s.front().onEvent({ type: "reply_started", reads: null });
    expect(s.of("speaking")).toEqual([]);
  });

  it("换过来以后，你没开口它就不自己抢着说；念结果和接你的话照常", async () => {
    const s = await setup();
    await s.machineUp();
    const sound = new Uint8Array(320).fill(1);
    s.front().onEvent({ type: "reply_started", reads: null });
    s.front().onEvent({ type: "reply_text", text: "听得见，" });
    s.front().onSound(sound);
    s.front().onEvent({ type: "handed_over", text: "前面交代过的事" });
    expect(s.of("speaking")).toEqual([]);
    expect(s.asked).toEqual([]);
    s.front().onEvent({ type: "hearing" });
    s.front().onEvent({ type: "reply_text", text: "你说吧。" });
    s.front().onSound(sound);
    s.front().onEvent({ type: "reply_done", text: "听得见，你说吧。", cut: true });
    expect(s.of("saying")).toEqual([]);
    expect(s.played).toEqual([]);
    s.front().onEvent({ type: "reply_started", reads: null });
    s.front().onSound(sound);
    expect(s.of("speaking")).toHaveLength(1);
    expect(s.played).toEqual([320]);

    const reads = await setup();
    await reads.machineUp();
    reads.front().onEvent({
      type: "reply_started",
      reads: { kind: "answer", messageId: "m1" },
    });
    expect(reads.of("speaking").at(-1)).toMatchObject({ readsMessageId: "m1" });
  });

  it.each(["credit", "unreachable", "failed"] satisfies VoiceFrontGoneReason[])(
    "显卡没来（%s）也不断，说明原因，接着用手机的声音聊",
    async (why) => {
      const s = await setup();
      s.front().onGone(why);
      expect(s.of("state").at(-1)).toEqual({ type: "state", state: "live", voice: "phone", why });
      expect(s.of("ended")).toEqual([]);
      await s.speak("还在吗");
      await s.clock.pass(900);
      s.latest().ends("【闲聊】在呢。");
      await s.clock.settle();
      expect(s.of("speaking")).toHaveLength(1);
    },
  );

  it("聊到一半显卡掉了，退回手机的声音接着聊", async () => {
    const s = await setup();
    await s.machineUp();
    s.front().onEvent({ type: "hearing" });
    s.front().onEvent({ type: "reply_started", reads: null });
    s.front().onEvent({ type: "reply_text", text: "我在" });
    s.front().onGone("failed");
    expect(s.of("stop")).toHaveLength(1);
    expect(s.of("state").at(-1)).toMatchObject({ voice: "phone", why: "failed" });
    await s.speak("喂");
    await s.clock.pass(900);
    expect(s.requests).toHaveLength(1);
    expect(s.of("ended")).toEqual([]);
  });

  it("主模型的结果由手机念，正在说话时排在后面", async () => {
    const s = await setup({ machine: false });
    await s.speak("你好");
    await s.clock.pass(900);
    s.tell({
      type: "answered",
      runId: "r",
      messageId: "answer-1",
      answer: { outcome: "done", text: "**八点**会提醒你。" },
    });
    expect(s.of("speaking")).toEqual([]);
    s.latest().ends("【闲聊】你好。");
    await s.clock.settle();
    await s.playOut();
    expect(s.of("speaking").at(-1)).toMatchObject({ readsMessageId: "answer-1", voice: "phone" });
    expect(s.of("saying").at(-1)?.text).toContain("八点");
    expect(s.of("saying").at(-1)?.text).not.toContain("*");
  });

  const writing = (soFar: string, partId = "one") =>
    ({ type: "writing", runId: "r", partId, soFar }) as const;
  const answered = (text: string) =>
    ({
      type: "answered",
      runId: "r",
      messageId: "answer-1",
      answer: { outcome: "done", text },
    }) as const;

  it("[I-261229-diyc] 主模型第一句一写完就念，后面的接在同一段里，写完不重念", async () => {
    const s = await setup({ machine: false });
    s.tell(writing("明天有"));
    expect(s.of("speaking")).toEqual([]);
    s.tell(writing("明天有**小雨**。带"));
    expect(s.of("speaking")).toHaveLength(1);
    expect(s.of("speaking")[0]).toMatchObject({ readsMessageId: "r", voice: "phone" });
    expect(s.of("said")).toEqual([]);
    s.tell(writing("明天有**小雨**。带把伞。气温"));
    s.tell(answered("明天有**小雨**。带把伞。气温十五度"));
    expect(s.of("speaking")).toHaveLength(1);
    expect(s.of("saying").map(({ text }) => text)).toEqual([
      "明天有 小雨 。",
      "带把伞。",
      "气温十五度",
    ]);
    expect(s.of("said")).toHaveLength(1);
  });

  it("[I-261229-diyc] 念到一半你开口，这个回答后面的字就不再念，别的回答照念", async () => {
    const s = await setup({ machine: false });
    s.tell(writing("第一家在车站旁边。第二"));
    await s.speak("先别念了");
    s.tell(writing("第一家在车站旁边。第二家要排队。"));
    s.tell(answered("第一家在车站旁边。第二家要排队。"));
    await s.clock.pass(900);
    s.latest().ends("【闲聊】好。");
    await s.clock.settle();
    await s.playOut();
    s.tell({ ...answered("快递到了。"), runId: "other" });
    expect(s.of("saying").map(({ text }) => text)).toEqual([
      "第一家在车站旁边。",
      "好。",
      "快递到了。",
    ]);
  });

  it("[I-261229-diyc] 先说一句再去查，查的时候不一直占着，查完接着念答案", async () => {
    const s = await setup({ machine: false });
    s.tell(writing("我去查一下末班车。"));
    await s.clock.pass(1_500);
    expect(s.of("said")).toHaveLength(1);
    await s.playOut();
    s.tell(writing("末班车是零点十分。", "two"));
    s.tell(answered("末班车是零点十分。"));
    expect(s.of("saying").map(({ text }) => text)).toEqual([
      "我去查一下末班车。",
      "末班车是零点十分。",
    ]);
    expect(s.of("said")).toHaveLength(2);
  });

  it("手机一直不报念完，也不会卡在“在说”", async () => {
    const s = await setup({ machine: false });
    await s.speak("你好");
    await s.clock.pass(900);
    s.latest().ends("【闲聊】你好。");
    await s.clock.settle();
    s.settleWords();
    await s.clock.pass(2 * 400 + 5_000);
    expect(s.exchanges).toHaveLength(1);
  });
});

describe("快模型写的标记", () => {
  it.each([
    ["【转", false, false, ""],
    ["【转交】", true, false, ""],
    ["【转交】我看一下", true, false, "我看一下"],
    ["【闲聊】你好", false, false, "你好"],
    ["【安", false, false, ""],
    ["【安静】", false, true, ""],
    ["【安静】好，我不说了", false, true, ""],
    ["没写标记", true, false, ""],
    ["（结果）已经发给陈晓雯了。", true, false, ""],
    ["【转交】好，我去看看。\n\n（结果）已经发给陈晓雯了。", true, false, "好，我去看看。"],
    ["【转交】好，我去看看。\n\n（结", true, false, "好，我去看看。"],
    ["【闲聊】（笑）行啊", false, false, "（笑）行啊"],
  ])("%s", (output, handsOver, staysQuiet, words) => {
    expect(readStandInWords(output)).toEqual({ handsOver, staysQuiet, words });
  });
});
