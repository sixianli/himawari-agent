import { describe, expect, it } from "vitest";
import type {
  VoiceBrainNews,
  VoiceCallReport,
  VoiceEarPort,
  VoicePhone,
  VoicePhoneMessage,
  VoiceSentence,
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
  askAheadMs: 400,
  pauseMs: 900,
  speakingWithoutWordsMs: 2_000,
  lastWordsMs: 1_500,
  moreMs: 1_500,
  stopReportMs: 1_000,
  longestPerLetterMs: 400,
  playedReportMs: 5_000,
  resultComingMs: 4_500,
  quietMs: 180_000,
  phoneGoneMs: 30_000,
  called: { quietMs: 15_000, nothingSaidMs: 8_000 },
  millisecondsPerLetter: 200,
  paceLetters: 12,
  lastWordsLetters: 4,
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

const WORDS = {
  restIsWritten: "剩下的写在聊天里了。",
  tryingAgain: "我再试一次。",
  failed: "这次没答上来。",
  notKept: "没存下来，你再说一遍。",
  asksOwner: (title: string) => `在等你同意：${title}。`,
  asksOwnerAloud: "有一件事等你同意。",
  answerIsWritten: "发到聊天里了。",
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

function setup(options: { readonly cannotKeep?: boolean; readonly ear?: VoiceEarPort } = {}) {
  const clock = new HandClock();
  const log: string[] = [];
  const phoneGot: VoicePhoneMessage[] = [];
  const asked: string[] = [];
  const stoppedReading: { messageId: string; lastWords: string }[] = [];
  const failures: string[] = [];
  const reports: VoiceCallReport[] = [];
  let news: (item: VoiceBrainNews) => void = () => undefined;
  const phone: VoicePhone = {
    send: (message) => void phoneGot.push(message),
    leave: () => void log.push("old phone let go"),
  };
  const call = new VoiceCall({
    id: "call",
    pace: PACE,
    clock,
    ear: options.ear,
    words: WORDS,
    phone,
    brain: {
      askAhead: ({ text }: VoiceSentence) => void log.push(`ahead:${text}`),
      dropAhead: () => void log.push("dropped"),
      ask: ({ text }: VoiceSentence) => {
        asked.push(text);
        log.push(`ask:${text}`);
        return {
          runId: `r${asked.length}`,
          kept: options.cannotKeep
            ? Promise.reject(new Error("DISK_FULL"))
            : Promise.resolve({ messageId: `m${asked.length}` }),
        };
      },
      speaks: (runId) => void log.push(`speaks:${runId}`),
      leaves: (runId) => void log.push(`leaves:${runId}`),
      listen: (listener) => {
        news = listener;
        return () => void log.push("brain unheard");
      },
    },
    reading: { stoppedReading: async (input) => void stoppedReading.push(input) },
    onFailure: (stage) => failures.push(stage),
    onReport: (report) => reports.push(report),
  });
  call.start();
  let micMs = 0;
  const hears = (text: string, final = true) => {
    micMs += 1_000;
    call.micSound(new Uint8Array(32_000));
    call.phoneHeard({ fromMs: micMs - 1_000, toMs: micMs, text, final });
  };
  return {
    call,
    clock,
    log,
    phoneGot,
    asked,
    stoppedReading,
    failures,
    reports,
    hears,
    says: async (text: string) => {
      hears(text);
      await clock.pass(PACE.pauseMs);
      return `r${asked.length}`;
    },
    news: (item: VoiceBrainNews) => news(item),
    writes: (runId: string, soFar: string, partId = "p1", over = true) =>
      news({ type: "writing", runId, partId, soFar, over }),
    answers: (runId: string, text: string) =>
      news({
        type: "answered",
        runId,
        messageId: `answer:${runId}`,
        answer: { outcome: "done", text },
      }),
    now: () =>
      phoneGot.flatMap((message) =>
        message.type === "state"
          ? [`${message.now}${"about" in message ? `:${message.about}` : ""}`]
          : [],
      ),
    said: () =>
      phoneGot.flatMap((message) => (message.type === "saying" ? [message.text] : [])).join("|"),
  };
}

describe("你说完一句，直接交给主对话", () => {
  it("[ADR-0428-D1] 每一句都原样交过去，手机上那行字换成聊天里的那条", async () => {
    const { says, asked, phoneGot, now } = setup();
    await says("明天几点开会");

    expect(asked).toEqual(["明天几点开会"]);
    expect(phoneGot).toContainEqual({
      type: "kept",
      throughMs: 1_000,
      ownerMessageId: "m1",
      reply: null,
      replyMessageId: null,
    });
    expect(now()).toEqual(["listening", "thinking"]);
  });

  it("[ADR-0428-D10] 停 0.4 秒先悄悄问，满 0.9 秒才算说完", async () => {
    const { hears, clock, log } = setup();
    hears("明天几点开会");
    await clock.pass(PACE.askAheadMs - 1);
    expect(log).toEqual([]);
    await clock.pass(1);
    expect(log).toEqual(["ahead:明天几点开会"]);
    await clock.pass(PACE.pauseMs - PACE.askAheadMs - 1);
    expect(log).toEqual(["ahead:明天几点开会"]);
    await clock.pass(1);
    expect(log).toEqual(["ahead:明天几点开会", "ask:明天几点开会"]);
  });

  it("[ADR-0428-D10] 你接着说，先问的那次作废，等你说完整句才交", async () => {
    const { hears, clock, log, asked } = setup();
    hears("明天几点开会");
    await clock.pass(600);
    hears("还有在哪个会议室");
    await clock.pass(PACE.pauseMs);

    expect(log).toEqual([
      "ahead:明天几点开会",
      "dropped",
      "ahead:明天几点开会还有在哪个会议室",
      "ask:明天几点开会还有在哪个会议室",
    ]);
    expect(asked).toHaveLength(1);
  });

  it("[ADR-0428-D10] 手机把同一句写得更准，先问的那次按新写的重问，不用你多等", async () => {
    const { call, clock, log } = setup();
    call.micSound(new Uint8Array(32_000));
    call.phoneHeard({ fromMs: 0, toMs: 900, text: "明天几点开灰", final: false });
    await clock.pass(PACE.askAheadMs);
    call.phoneHeard({ fromMs: 0, toMs: 900, text: "明天几点开会", final: true });
    await clock.pass(PACE.pauseMs - PACE.askAheadMs);

    expect(log).toEqual([
      "ahead:明天几点开灰",
      "dropped",
      "ahead:明天几点开会",
      "ask:明天几点开会",
    ]);
  });

  it("[ADR-0428-D11] 那句没存下来：照实说，不装作在想", async () => {
    const { says, said, failures, clock, now } = setup({ cannotKeep: true });
    await says("明天几点开会");
    await clock.settle();

    expect(failures).toEqual(["ask"]);
    expect(said()).toBe(WORDS.notKept);
    expect(now().at(-1)).toBe("speaking");
  });
});

describe("服务器自己听，写字比说话慢", () => {
  const SPEECH = new Int16Array(320).fill(3_000);
  const QUIET = new Int16Array(320).fill(3);

  function slowEar(writingMs: number, writes: (soundMs: number) => string) {
    const waiting: { clock: HandClock | null } = { clock: null };
    const ear: VoiceEarPort = {
      open: () => ({
        writeDown: (sound) => {
          const text = writes(sound.byteLength / 32);
          return new Promise((resolve) => waiting.clock?.after(writingMs, () => resolve(text)));
        },
        close: () => undefined,
      }),
    };
    const made = setup({ ear });
    waiting.clock = made.clock;
    const hears = async (block: Int16Array, milliseconds: number) => {
      for (let at = 0; at < milliseconds; at += 20) {
        made.call.micSound(new Uint8Array(block.buffer));
        await made.clock.pass(20);
      }
    };
    return { ...made, hears };
  }

  it("[ADR-0428-D10] 前半句先写出来、后半句还在写：等写完，整句才交", async () => {
    const { hears, asked } = slowEar(3_000, (ms) => (ms < 1_200 ? "看看。" : "看看是什么东西。"));
    await hears(QUIET, 400);
    await hears(SPEECH, 1_800);
    await hears(QUIET, 8_000);
    expect(asked).toEqual(["看看是什么东西。"]);
  });

  it("[ADR-0428-D10] 反向：说完以后只剩杂音，不等它，照样交", async () => {
    let noise = false;
    const { hears, asked } = slowEar(700, () => (noise ? "" : "几点了"));
    await hears(QUIET, 400);
    await hears(SPEECH, 760);
    await hears(QUIET, 1_200);
    noise = true;
    expect(asked).toEqual([]);
    for (let time = 0; time < 6; time += 1) {
      await hears(QUIET, 540);
      await hears(SPEECH, 200);
    }
    expect(asked).toEqual(["几点了"]);
  });
});

describe("它做什么，就是它的决定", () => {
  it("[ADR-0428-D2] 选安静：一个字不念，回到在听", async () => {
    const { says, news, phoneGot, now } = setup();
    const runId = await says("别说话");
    news({ type: "over", runId });

    expect(phoneGot.some(({ type }) => type === "speaking")).toBe(false);
    expect(now()).toEqual(["listening", "thinking", "listening"]);
  });

  it("[ADR-0428-D7] 选挂断：电话当场挂，后面的声音不再交给主对话", async () => {
    const { call, says, news, phoneGot, asked, hears, clock } = setup();
    const runId = await says("退下吧");
    news({ type: "hangs_up", runId });
    hears("旁边的人在说话");
    await clock.pass(5_000);

    expect(phoneGot.at(-1)).toEqual({ type: "ended", reason: "owner" });
    expect(await call.finished).toBe("owner");
    expect(asked).toEqual(["退下吧"]);
  });

  it("[ADR-0428-D6] 真的用了工具才显示在办，写着在办哪件", async () => {
    const { says, news, writes, now, call, answers, phoneGot } = setup();
    const runId = await says("看看邮件");
    writes(runId, "我翻一下收件箱。");
    expect(phoneGot.at(-1)).not.toMatchObject({ type: "said" });
    news({ type: "doing", runId, what: "在看收件箱" });
    expect(phoneGot.at(-1)).toEqual({ type: "said", reply: 1 });
    expect(now().at(-1)).toBe("speaking");
    call.phonePlayed(1, 1_600);
    expect(now().at(-1)).toBe("working:在看收件箱");
    answers(runId, "有两封新的。");
    expect(now().at(-1)).toBe("speaking");
    const quiet = setup();
    const second = await quiet.says("看看邮件");
    quiet.news({ type: "doing", runId: second, what: "在看收件箱" });
    expect(quiet.now()).toEqual(["listening", "thinking", "working:在看收件箱"]);
  });

  it("[ADR-0428-D6] 等你同意时说一次，不同的事各说一次", async () => {
    const { says, news, said, now, call } = setup();
    const runId = await says("给房东发个信");
    news({ type: "doing", runId, what: "在写信" });
    const letter = { approvalId: "a1", runId, title: "发给房东" };
    news({ type: "asks", approvals: [letter] });
    news({ type: "asks", approvals: [letter] });
    call.phonePlayed(1, 2_000);

    expect(said()).toBe("在等你同意：发给房东。");
    expect(now().at(-1)).toBe("asking:发给房东");
    news({ type: "asks", approvals: [] });
    expect(now().at(-1)).toBe("working:在写信");
  });
});

describe("一张嘴，边写边念", () => {
  it("[ADR-0428-D4] 第一句写完就开口，不等整段写完", async () => {
    const { says, writes, answers, said, phoneGot } = setup();
    const runId = await says("明天几点开会");
    writes(runId, "明天上午十点，在");
    expect(said()).toBe("");
    writes(runId, "明天上午十点，在三楼开会。记得带");
    expect(said()).toContain("明天上午十点，在三楼开会。");
    answers(runId, "明天上午十点，在三楼开会。记得带电脑。");

    expect(said()).toBe("明天上午十点，在三楼开会。|记得带电脑。");
    expect(phoneGot.filter(({ type }) => type === "speaking")).toEqual([
      { type: "speaking", reply: 1, readsMessageId: runId, voice: "phone" },
    ]);
    expect(phoneGot.at(-1)).toEqual({ type: "said", reply: 1 });
  });

  it("[ADR-0428-D5] 你一开口它就停，念到哪记到哪", async () => {
    const { call, says, answers, hears, clock, stoppedReading, phoneGot } = setup();
    const runId = await says("明天几点开会");
    answers(runId, "明天上午十点，在三楼开会，记得带电脑。");
    await clock.pass(1_200);
    hears("等等", false);
    expect(phoneGot).toContainEqual({ type: "stop", reply: 1 });
    call.phoneStopped(1, 1_200);
    await clock.settle();

    expect(stoppedReading).toEqual([{ messageId: `answer:${runId}`, lastWords: "上午十点" }]);
  });

  it("[ADR-0428-D5] 边写边念时被打断：后面写出来的不再念，写完后记下你听到哪", async () => {
    const { call, says, writes, answers, hears, clock, stoppedReading, said } = setup();
    const runId = await says("明天几点开会");
    writes(runId, "明天上午十点，在三楼开会。");
    await clock.pass(1_200);
    hears("停", false);
    call.phoneStopped(1, 1_200);
    await clock.settle();
    expect(stoppedReading).toEqual([]);
    answers(runId, "明天上午十点，在三楼开会。记得带电脑。");
    await clock.settle();

    expect(said()).toBe("明天上午十点，在三楼开会。");
    expect(stoppedReading).toEqual([{ messageId: `answer:${runId}`, lastWords: "上午十点" }]);
  });

  it("[ADR-0428-D12] 长活做完了，等刚问的那句先答，再念结果", async () => {
    const { says, news, answers, call, said } = setup();
    const long = await says("查一下机票");
    news({ type: "doing", runId: long, what: "在查机票" });
    const quick = await says("今天几号");
    news({ type: "started", runId: quick });
    answers(long, "最便宜的是周五那班。");
    expect(said()).toBe("");
    answers(quick, "今天三十号。");
    expect(said()).toBe("今天三十号。");
    call.phonePlayed(1, 1_000);

    expect(said()).toBe("今天三十号。|最便宜的是周五那班。");
  });

  it("[ADR-0428-D12] 办着的时候你催一句，还没轮到那句：显示还在办，查到了马上念", async () => {
    const { says, news, answers, call, said, now } = setup();
    const long = await says("查一下机票");
    news({ type: "started", runId: long });
    news({ type: "doing", runId: long, what: "在查机票" });
    const urged = await says("查到没有");
    expect(now().at(-1)).toBe("working:在查机票");
    answers(long, "最便宜的是周五那班。");
    expect(said()).toBe("最便宜的是周五那班。");
    news({ type: "started", runId: urged });
    news({ type: "over", runId: urged });
    call.phonePlayed(1, 1_000);

    expect(said()).toBe("最便宜的是周五那班。");
    expect(now().at(-1)).toBe("listening");
  });

  it("[ADR-0428-D12] 新的一句最后选了不出声，办好的那件照样念出来", async () => {
    const { says, news, answers, said } = setup();
    const long = await says("查一下机票");
    news({ type: "doing", runId: long, what: "在查机票" });
    const second = await says("嗯嗯嗯");
    news({ type: "started", runId: second });
    answers(long, "最便宜的是周五那班。");
    expect(said()).toBe("");
    news({ type: "over", runId: second });

    expect(said()).toBe("最便宜的是周五那班。");
  });

  it("[ADR-0428-D12] 你正在说话时做完的，等你说完就念，再答你这句", async () => {
    const { says, news, answers, hears, clock, said, call } = setup();
    const long = await says("查一下机票");
    news({ type: "doing", runId: long, what: "在查机票" });
    hears("对了", false);
    answers(long, "最便宜的是周五那班。");
    expect(said()).toBe("");
    await clock.pass(PACE.pauseMs);
    expect(said()).toBe("最便宜的是周五那班。");
    answers("r2", "你说。");
    call.phonePlayed(1, 1_000);

    expect(said()).toBe("最便宜的是周五那班。|你说。");
  });
});

describe("催一句、重复一句，算在同一件事里", () => {
  const urgedCall = async () => {
    const parts = setup();
    const { says, news } = parts;
    const job = await says("帮我看一下福冈周五的天气");
    news({ type: "started", runId: job });
    news({ type: "doing", runId: job, what: "在查福冈的天气" });
    news({ type: "steps", runId: job, allOver: false });
    const urges = async (text: string) => {
      const runId = await says(text);
      news({ type: "urges", runId, jobRunId: job });
      news({ type: "started", runId });
      return runId;
    };
    return { ...parts, job, urges };
  };

  it("[ADR-0437-D2] 考试里那通的先后：天气查到以后，两句“还在查”都不念，直接念结果", async () => {
    const { job, urges, news, writes, answers, call, said } = await urgedCall();
    const first = await urges("福冈周五");
    const second = await urges("就是天气怎么样");
    news({ type: "steps", runId: job, allOver: true });
    writes(first, "还在查福冈周五的天气，查到马上告诉你。");
    answers(first, "还在查福冈周五的天气，查到马上告诉你。");
    writes(second, "我正在查福冈周五的天气，查到了马上告诉你。");
    answers(second, "我正在查福冈周五的天气，查到了马上告诉你。");
    expect(said()).toBe("");
    writes(job, "多云转雷阵雨，最高 17 度。");
    expect(said()).toBe("多云转雷阵雨，最高 17 度。");
    answers(job, "多云转雷阵雨，最高 17 度。");
    call.phonePlayed(1, 1_000);

    expect(said()).toBe("多云转雷阵雨，最高 17 度。");
  });

  it("[ADR-0437-D2] 反向：还在查的时候催，马上有回应；开了口的说完再念结果", async () => {
    const { job, urges, news, writes, answers, call, said, phoneGot } = await urgedCall();
    const urged = await urges("查到没有");
    writes(urged, "还在查。");
    expect(said()).toBe("还在查。");
    news({ type: "steps", runId: job, allOver: true });
    answers(job, "多云转雷阵雨。");
    news({ type: "takes_back", runId: urged });
    answers(urged, "还在查。查到马上说。");
    expect(phoneGot.some(({ type }) => type === "stop")).toBe(false);
    call.phonePlayed(1, 1_000);
    call.phonePlayed(2, 1_000);
    call.phonePlayed(3, 1_000);

    expect(said().split("|")).toContain("多云转雷阵雨。");
    expect(said().startsWith("还在查。")).toBe(true);
  });

  it("[ADR-0437-D2] 查完一样又去查下一样，催的那句这时照样答", async () => {
    const { job, urges, news, answers, said } = await urgedCall();
    const urged = await urges("查到没有");
    news({ type: "steps", runId: job, allOver: true });
    answers(urged, "还在查。");
    expect(said()).toBe("");
    news({ type: "steps", runId: job, allOver: false });

    expect(said()).toBe("还在查。");
  });

  it("[ADR-0437-D2] 查完以后迟迟写不出结果，催的那句不会一直没人应", async () => {
    const { job, urges, news, answers, said, clock } = await urgedCall();
    const urged = await urges("查到没有");
    news({ type: "steps", runId: job, allOver: true });
    answers(urged, "还在查。");
    await clock.pass(PACE.resultComingMs - 1);
    expect(said()).toBe("");
    await clock.pass(1);

    expect(said()).toBe("还在查。");
  });

  it("[ADR-0437-D2] 那件没办成，也是先说没办成，不再说还在查", async () => {
    const { job, urges, news, answers, call, said } = await urgedCall();
    const urged = await urges("查到没有");
    news({ type: "steps", runId: job, allOver: true });
    answers(urged, "还在查。");
    news({
      type: "answered",
      runId: job,
      messageId: null,
      answer: { outcome: "failed", text: "" },
    });
    call.phonePlayed(1, 1_000);

    expect(said()).toBe(WORDS.failed);
  });

  it("[ADR-0437-D3] 连催两句，前一句还没开口就只答后一句", async () => {
    const { urges, answers, call, said, log } = await urgedCall();
    const first = await urges("福冈周五");
    const second = await urges("就是天气怎么样");
    answers(first, "还在查一。");
    expect(said()).toBe("");
    answers(second, "还在查二。");
    call.phonePlayed(1, 1_000);

    expect(said()).toBe("还在查二。");
    expect(log).toContain(`speaks:${second}`);
    expect(log).not.toContain(`speaks:${first}`);
  });

  it("[ADR-0437-D1] 反向：边查边问的另一件事，两个答案都念", async () => {
    const { job, says, news, answers, call, said } = await urgedCall();
    const other = await says("一打鸡蛋是几个");
    news({ type: "started", runId: other });
    news({ type: "steps", runId: job, allOver: true });
    answers(job, "多云转雷阵雨。");
    answers(other, "十二个。");
    expect(said()).toBe("十二个。");
    call.phonePlayed(1, 1_000);

    expect(said()).toBe("十二个。|多云转雷阵雨。");
  });
});

describe("慢了、断了、没答上", () => {
  it("[ADR-0428-D11] 没连上时说一次再试，答上了接着念答案", async () => {
    const { says, news, answers, call, said, asked } = setup();
    const runId = await says("明天几点开会");
    news({ type: "trying_again", runId });
    call.phonePlayed(1, 800);
    answers(runId, "明天上午十点。");

    expect(said()).toBe(`${WORDS.tryingAgain}|明天上午十点。`);
    expect(asked).toHaveLength(1);
  });

  it("[ADR-0428-D11] 已经开始念了就不说再试", async () => {
    const { says, news, writes, said } = setup();
    const runId = await says("明天几点开会");
    writes(runId, "明天上午十点。");
    news({ type: "trying_again", runId });

    expect(said()).toBe("明天上午十点。");
  });

  it("[ADR-0428-D11] 没答上来照实说，绝不另开一件事", async () => {
    const { says, news, said, asked } = setup();
    const runId = await says("明天几点开会");
    news({
      type: "answered",
      runId,
      messageId: null,
      answer: { outcome: "failed", text: "" },
    });

    expect(said()).toBe(WORDS.failed);
    expect(asked).toHaveLength(1);
  });

  it("[ADR-0428-D11] 被你停掉的那件，写了一半的字不念", async () => {
    const { says, news, said, now } = setup();
    const runId = await says("明天几点开会");
    news({
      type: "answered",
      runId,
      messageId: "m9",
      answer: { outcome: "stopped", text: "明天上午" },
    });

    expect(said()).toBe("");
    expect(now().at(-1)).toBe("listening");
  });
});

describe("手机断了、没人说话、你挂断", () => {
  it("[ADR-0428-D6] 手机断一下再回来，补上漏掉的话和现在的状态", async () => {
    const { call, says, answers, clock, log, phoneGot } = setup();
    const runId = await says("明天几点开会");
    call.phoneGone();
    answers(runId, "明天上午十点。");
    await clock.pass(5_000);
    expect(phoneGot.some(({ type }) => type === "saying")).toBe(false);
    const again: VoicePhoneMessage[] = [];
    call.phoneBack({ send: (message) => void again.push(message), leave: () => undefined });

    expect(log).toContain("old phone let go");
    expect(again.map(({ type }) => type)).toEqual(["state", "speaking", "saying", "said"]);
  });

  it("[ADR-0365-D5] 手机一直没回来，电话自己结束", async () => {
    const { call, clock } = setup();
    call.phoneGone();
    await clock.pass(PACE.phoneGoneMs);
    expect(await call.finished).toBe("phone_gone");
  });

  it("[ADR-0365-D5] 三分钟没人说话就挂，从最后一句算起", async () => {
    const { call, says, answers, clock, phoneGot } = setup();
    await clock.pass(PACE.quietMs - 1_000);
    const runId = await says("明天几点开会");
    answers(runId, "十点。");
    call.phonePlayed(1, 400);
    await clock.pass(PACE.quietMs - 1);
    expect(phoneGot.some(({ type }) => type === "ended")).toBe(false);
    await clock.pass(1);
    expect(await call.finished).toBe("quiet");
  });

  it("[ADR-0428-D1] 说完马上挂断，最后那句照样交给主对话", async () => {
    const { call, hears, asked, clock, phoneGot } = setup();
    hears("提醒我明天带伞");
    call.phoneHungUp("owner");
    await clock.pass(PACE.lastWordsMs);

    expect(asked).toEqual(["提醒我明天带伞"]);
    expect(phoneGot.at(-1)).toEqual({ type: "ended", reason: "owner" });
  });

  it("[ADR-0428-D5] 念到一半挂断，也记下你听到哪", async () => {
    const { call, says, answers, clock, stoppedReading } = setup();
    const runId = await says("明天几点开会");
    answers(runId, "明天上午十点，在三楼开会。");
    await clock.pass(1_200);
    call.phoneHungUp("owner");
    await clock.pass(PACE.lastWordsMs);
    await call.finished;

    expect(stoppedReading).toEqual([{ messageId: `answer:${runId}`, lastWords: "上午十点" }]);
  });

  it("[ADR-0428-D10] 挂断后留下从说完到开口用了多久", async () => {
    const { call, says, answers, clock, reports } = setup();
    const runId = await says("明天几点开会");
    await clock.pass(600);
    answers(runId, "十点。");
    call.phonePlayed(1, 400);
    call.phoneHungUp("owner");
    await clock.pass(PACE.lastWordsMs);

    expect(reports).toMatchObject([
      {
        reason: "owner",
        sentences: 1,
        replies: 1,
        answerWaitsMs: [1_500],
        phoneSpokeSeconds: 0.4,
        cutIns: 0,
      },
    ]);
  });

  it("挂断后留下这通电话里插了几次话，挂断本身不算", async () => {
    const { call, phoneGot, says, answers, clock, reports } = setup();
    const first = await says("明天几点开会");
    answers(first, "十点开会，在三楼，记得带电脑。");
    call.phoneHeard({ fromMs: 3_000, toMs: 3_600, text: "等一下", final: false });
    expect(phoneGot).toContainEqual({ type: "stop", reply: 1 });
    const second = await says("改到几点");
    answers(second, "改到十一点。");
    call.phoneHungUp("owner");
    await clock.pass(PACE.lastWordsMs);

    expect(reports).toMatchObject([{ reason: "owner", replies: 2, cutIns: 1 }]);
  });
});

describe("叫它走，马上挂", () => {
  it("[ADR-0439-D2] 判断说是叫它走，不等主对话就挂断，留下从说完到挂断用了多久，那句话照样存下", async () => {
    const { says, news, clock, log, phoneGot, reports, call } = setup();
    const runId = await says("好吧退下");
    await clock.pass(100);
    news({ type: "sent_away", runId });
    await clock.pass(PACE.lastWordsMs);
    await call.finished;

    expect(log).toContain(`leaves:${runId}`);
    expect(phoneGot).toContainEqual({ type: "ended", reason: "owner" });
    expect(phoneGot.filter(({ type }) => type === "kept")).toHaveLength(1);
    expect(reports).toMatchObject([{ reason: "owner", hungUpAfterMs: PACE.pauseMs + 100 }]);
  });

  it("[ADR-0439-D2] 反向：你又开口了，或者判断说的是前一句，都不挂", async () => {
    const { says, hears, news, phoneGot, log } = setup();
    const first = await says("退下");
    hears("等等还有件事");
    news({ type: "sent_away", runId: first });
    const second = await says("帮我记一下明天买菜");
    news({ type: "sent_away", runId: first });

    expect(second).not.toBe(first);
    expect(phoneGot.some(({ type }) => type === "ended")).toBe(false);
    expect(log.some((line) => line.startsWith("leaves:"))).toBe(false);
  });

  it("[ADR-0439-D2] 反向：你自己点了挂断，不记它挂断用了多久", async () => {
    const { call, says, clock, reports } = setup();
    await says("明天几点开会");
    call.phoneHungUp("owner");
    await clock.pass(PACE.lastWordsMs);

    expect(reports).toMatchObject([{ reason: "owner", hungUpAfterMs: null }]);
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

describe("喊名字接通的通话", () => {
  const ended = (phoneGot: readonly VoicePhoneMessage[]) =>
    phoneGot.flatMap((message) => (message.type === "ended" ? [message.reason] : []));

  it("[ADR-0444-D4] 说完安静 15 秒就退下；喊了没说话 8 秒就退下", async () => {
    const talked = setup();
    talked.call.phoneCalledByName(null);
    const run = await talked.says("明天几点开会");
    talked.answers(run, "十点。");
    talked.call.phonePlayed(1, 900);
    await talked.clock.pass(14_900);
    expect(ended(talked.phoneGot)).toEqual([]);
    await talked.clock.pass(200);
    expect(ended(talked.phoneGot)).toEqual(["quiet"]);

    const silent = setup();
    silent.call.phoneCalledByName(null);
    await silent.clock.pass(7_900);
    expect(ended(silent.phoneGot)).toEqual([]);
    await silent.clock.pass(200);
    expect(ended(silent.phoneGot)).toEqual(["quiet"]);
  });

  it("[ADR-0444-D4] 反向：它还在想、在办时不退下，答案照样念出来；点电话打的那种照旧等 3 分钟", async () => {
    const { call, says, clock, phoneGot, answers, said } = setup();
    call.phoneCalledByName(null);
    const run = await says("查一下周六的票");
    await clock.pass(60_000);
    expect(ended(phoneGot)).toEqual([]);
    answers(run, "还有两张。");
    expect(said()).toBe("还有两张。");

    const dialled = setup();
    await dialled.clock.pass(179_000);
    expect(ended(dialled.phoneGot)).toEqual([]);
    await dialled.clock.pass(1_100);
    expect(ended(dialled.phoneGot)).toEqual(["quiet"]);
  });

  it("[ADR-0444-D4] 一直没有结果的，等到平常的 3 分钟为止", async () => {
    const { call, says, clock, phoneGot } = setup();
    call.phoneCalledByName("owner");
    await says("查一下周六的票");
    await clock.pass(182_000);
    expect(ended(phoneGot)).toEqual(["quiet"]);
  });

  it("[ADR-0444-D6] 从喇叭念的那一句，写进聊天的几行一个字也不念，边写边念时也不漏", async () => {
    const { call, says, writes, answers, said } = setup();
    call.phoneCalledByName("owner");
    const run = await says("明天和谁见面");
    const answer = "发到聊天里了。\n> 明天十点和王医生。\n> 在三楼。";
    for (let end = 1; end <= answer.length; end += 1)
      writes(run, answer.slice(0, end), "p1", end === answer.length);
    answers(run, answer);
    expect(said().trim()).toBe("发到聊天里了。");
  });

  it("[ADR-0444-D6] 它忘了先说一句时，替它说“发到聊天里了”；要同意的事不念出是什么", async () => {
    const { call, says, answers, said, news } = setup();
    call.phoneCalledByName("maybe_owner");
    const run = await says("我的体检怎么样");
    answers(run, "> 血压偏高。");
    expect(said()).toBe("发到聊天里了。");
    call.phonePlayed(1, 900);
    news({ type: "asks", approvals: [{ approvalId: "a", runId: run, title: "给王医生发消息" }] });
    expect(said()).toBe("发到聊天里了。|有一件事等你同意。");
  });

  it("[ADR-0444-D6] 反向：戴着耳机的那一句，引用的几行照常念", async () => {
    const { call, says, answers, said } = setup();
    call.phoneCalledByName("owner");
    call.phoneCalledByName(null);
    const run = await says("明天和谁见面");
    answers(run, "> 明天十点和王医生。");
    expect(said()).toContain("王医生");
  });
});
