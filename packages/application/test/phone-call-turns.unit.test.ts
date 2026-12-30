import {
  PHONE_ASK_OWNER_FIRST,
  PHONE_BACK_AGAIN,
  PHONE_ONE_MOMENT,
  PHONE_OWNER_COMES,
  PHONE_SAY_AGAIN,
  PHONE_STILL_THERE,
} from "@himawari-agent/prompt-catalog";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  type PhoneCallCard,
  PhoneCallConversation,
  type PhoneCallJudgePort,
  type PhoneCallOver,
  PhoneCallTurns,
  type PhoneCommitment,
  type PhoneOwnerOnLine,
  type PhoneOwnerPort,
  type PhoneOwnerQuestion,
  type PhoneSpoken,
  type PhoneTalkMessage,
  type PhoneTurn,
  type PhoneVoicePort,
} from "../src/index.js";

const card: PhoneCallCard = {
  shop: "鮨みなと",
  onBehalfOf: "林",
  errand: "席の予約",
  openingRequest: "1月16日の土曜日、19時から2名で予約できますでしょうか。",
  mayAgreeTo: {
    windows: [{ date: "2027-01-16", earliest: "18:30", latest: "20:00" }],
    fewestPeople: 2,
    mostPeople: 2,
    mostYenPerPerson: 15_000,
  },
  bookingName: "ハヤシ",
  callbackNumber: "050-0000-0000",
  mayAlsoTell: [],
};

const seven: PhoneCommitment = {
  date: "2027-01-16",
  time: "19:00",
  people: 2,
  yenPerPerson: null,
  otherTerms: null,
};

const pace = {
  waitAfterShopMs: 600,
  waitAfterOverlapMs: 1_000,
  shopTakesOverMs: 600,
  firstWordsMs: 2_000,
  silenceMs: 20_000,
  asksStillThere: 2,
  ownerAnswersWithinMs: 20_000,
  lastWordsMs: 2_000,
};

const MS_PER_LETTER = 100;

class TimedVoice implements PhoneVoicePort {
  readonly heard: { readonly at: number; readonly words: string }[] = [];
  hungUpAt: number | null = null;
  #playing: { stop(): void }[] = [];
  #freeAt = 0;

  say(words: string): Promise<PhoneSpoken> {
    const from = Math.max(Date.now(), this.#freeAt);
    this.#freeAt = from + words.length * MS_PER_LETTER;
    return new Promise((resolve) => {
      const done = (letters: number) => {
        clearTimeout(timer);
        this.#playing = this.#playing.filter((one) => one !== playing);
        const heard = words.slice(0, letters);
        if (heard) this.heard.push({ at: from, words: heard });
        resolve({ heard, whole: heard === words });
      };
      const timer = setTimeout(() => done(words.length), this.#freeAt - Date.now());
      const playing = {
        stop: () => done(Math.max(0, Math.floor((Date.now() - from) / MS_PER_LETTER))),
      };
      this.#playing.push(playing);
    });
  }

  stop(): void {
    this.#freeAt = Date.now();
    for (const playing of [...this.#playing]) playing.stop();
  }

  hangUp(): void {
    this.hungUpAt = Date.now();
  }
}

interface Written {
  readonly lead?: string;
  readonly say: string;
  readonly commit?: PhoneCommitment;
  readonly offer?: PhoneCommitment;
  readonly end?: "done" | "ask_owner";
  readonly leadAfterMs?: number;
  readonly wholeAfterMs?: number;
}

const judge: PhoneCallJudgePort = {
  line: async () => ({
    agreement: { verdict: "only_declared", confidence: 1000, sure: true },
    facts: { verdict: "from_card", confidence: 1000, sure: true },
  }),
  confirmation: async ({ conversation }) => ({
    verdict: conversation.at(-1)?.words.includes("承りました") ? "confirmed" : "not_confirmed",
    confidence: 1000,
    sure: true,
  }),
};

function pickedUpWith(outputs: readonly (Written | Error)[], owner?: PhoneOwnerPort) {
  const left = [...outputs];
  const asked: { readonly messages: readonly PhoneTalkMessage[]; readonly signal: AbortSignal }[] =
    [];
  const failures: unknown[] = [];
  const shown: (readonly PhoneTurn[])[] = [];
  const onLine: PhoneOwnerOnLine[] = [];
  const voice = new TimedVoice();
  const conversation = new PhoneCallConversation({
    card,
    judge,
    ownerIsWatching: () => owner?.watching() ?? false,
    model: {
      next: async ({ messages }, signal, soFar) => {
        asked.push({ messages: [...messages], signal });
        const answer = left.shift();
        if (!answer || answer instanceof Error) throw answer ?? new Error("MODEL_SCRIPT_EMPTY");
        const { lead = null, say, commit = null, offer = null, end = null } = answer;
        const { leadAfterMs = 300, wholeAfterMs = 800 } = answer;
        await vi.advanceTimersByTimeAsync(0);
        await new Promise((resolve) => setTimeout(resolve, leadAfterMs));
        soFar(`{"lead":${JSON.stringify(lead)},`);
        await new Promise((resolve) => setTimeout(resolve, wholeAfterMs - leadAfterMs));
        signal.throwIfAborted();
        return JSON.stringify({ lead, say, commit, offer, end });
      },
    },
  });
  const turns = new PhoneCallTurns({
    conversation,
    voice,
    pace,
    onFailure: (error) => failures.push(error),
    ...(owner ? { owner } : {}),
    onSaid: (said) => shown.push(said),
    onOwnerOnLine: (now) => onLine.push(now),
  });
  let ended: PhoneCallOver | null = null;
  void turns.over.then((over) => {
    ended = over;
  });
  turns.pickedUp();
  const pass = async (milliseconds: number) => {
    const until = Date.now() + milliseconds;
    do await vi.advanceTimersByTimeAsync(Math.min(100, until - Date.now()));
    while (Date.now() < until);
  };
  const shop = async (words: string, options: { sure?: boolean; forMs?: number } = {}) => {
    turns.shopTalking();
    await pass(options.forMs ?? 1_000);
    turns.shopQuiet();
    const quietAt = Date.now();
    await pass(300);
    turns.shopWords({ words, sure: options.sure ?? true });
    return quietAt;
  };
  return {
    turns,
    voice,
    asked,
    failures,
    onLine,
    shop,
    pass,
    ended: () => ended,
    shown: () => shown.at(-1)?.map(({ speaker, words }) => `${speaker}: ${words}`) ?? [],
    lines: () => voice.heard.map(({ words }) => words),
  };
}

async function opened(outputs: readonly (Written | Error)[], owner?: PhoneOwnerPort) {
  const call = pickedUpWith(outputs, owner);
  await call.shop("はい、鮨みなとでございます。");
  await call.pass(15_000);
  expect(call.lines()).toHaveLength(1);
  return call;
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("[ADR-0402] who speaks when on the phone", () => {
  it("lets the shop answer first, then opens with the program's line", async () => {
    const call = pickedUpWith([]);
    const quietAt = await call.shop("はい、鮨みなとでございます。");
    await call.pass(15_000);
    expect(call.voice.heard).toHaveLength(1);
    expect(call.voice.heard[0]?.at).toBe(quietAt + pace.waitAfterShopMs);
    expect(call.lines()[0]).toContain("AIの電話係です");
    expect(call.asked).toHaveLength(0);
  });

  it("opens by itself when whoever picked up says nothing", async () => {
    const call = pickedUpWith([]);
    await call.pass(15_000);
    expect(call.lines()[0]).toContain("AIの電話係です");
  });

  it("starts with the fixed words while the rest is still being written and checked", async () => {
    const call = await opened([
      { lead: "ありがとうございます。", say: "19時でお願いいたします。", commit: seven },
    ]);
    const quietAt = await call.shop("19時でしたら空いております。");
    await call.pass(5_000);
    expect(call.voice.heard.slice(1)).toEqual([
      { at: quietAt + pace.waitAfterShopMs, words: "ありがとうございます。" },
      { at: quietAt + pace.waitAfterShopMs + 1_100, words: "19時でお願いいたします。" },
    ]);
  });

  it("says nothing when the shop was only pausing, and answers everything the shop said at once", async () => {
    const call = await opened([
      { lead: "申し訳ございません。", say: "では、やめておきます。" },
      { lead: "ありがとうございます。", say: "20時でお願いいたします。" },
    ]);
    await call.shop("19時は満席ですが、");
    await call.pass(200);
    await call.shop("20時でしたら空いております。");
    await call.pass(5_000);
    expect(call.lines().slice(1)).toEqual(["ありがとうございます。", "20時でお願いいたします。"]);
    expect(call.asked[0]?.signal.aborted).toBe(true);
    expect(call.asked[1]?.messages.at(-1)?.content).toBe(
      "お店の人：19時は満席ですが、20時でしたら空いております。",
    );
  });

  it("keeps talking through a short はい, and stops when the shop really takes over", async () => {
    const long = "1月16日の土曜日、19時から2名で、名前はハヤシでお願いいたします。";
    const call = await opened([{ say: long }, { say: "はい、お願いいたします。" }]);
    await call.shop("ご希望をどうぞ。");
    await call.pass(1_200);
    await call.shop("はい", { forMs: 300 });
    await call.pass(500);
    const answeredAt = Date.now();
    await call.shop("すみません、16日は貸し切りでした。", { forMs: 1_500 });
    const cut = call.lines()[1] ?? "";
    expect(long.startsWith(cut)).toBe(true);
    expect(cut.length).toBeLessThan(long.length);
    expect(call.voice.heard[1]?.at).toBeLessThan(answeredAt);
    await call.pass(5_000);
    expect(call.lines()[2]).toBe("はい、お願いいたします。");
    const told = call.asked[1]?.messages.at(-1)?.content ?? "";
    expect(told).toContain(`聞こえたのは「${cut}」まで`);
    expect(told).toContain("はいすみません、16日は貸し切りでした。");
  });

  it("does not count a booking as confirmed when the shop cut the yes off and then hung up", async () => {
    const call = await opened([
      {
        lead: "ありがとうございます。",
        say: "それでは19時から2名でお願いいたします。",
        commit: seven,
      },
    ]);
    await call.shop("19時でしたら空いております。");
    await call.pass(2_500);
    call.turns.shopTalking();
    await call.pass(1_000);
    call.turns.lineEnded();
    call.turns.shopWords({ words: "あ、やっぱり満席です。", sure: true });
    await call.pass(100);
    expect(call.ended()).toMatchObject({ endedBy: "shop", result: { outcome: "unconfirmed" } });
  });

  it("still hears the shop accept the booking in the last words before it hangs up", async () => {
    const call = await opened([{ say: "19時から2名、ハヤシでお願いいたします。", commit: seven }]);
    await call.shop("19時でしたら空いております。");
    await call.pass(5_000);
    call.turns.shopTalking();
    await call.pass(1_500);
    call.turns.lineEnded();
    await call.pass(300);
    expect(call.ended()).toBeNull();
    call.turns.shopWords({ words: "19時から2名、ハヤシ様、承りました。", sure: true });
    await call.pass(0);
    expect(call.ended()).toMatchObject({
      endedBy: "shop",
      result: { outcome: "booked", agreed: seven },
    });
  });

  it("asks again without asking the model when the numbers were not heard for sure, and gives up the third time", async () => {
    const call = await opened([]);
    for (let time = 0; time < 3; time += 1) {
      await call.shop("7時か11時なら空いております。", { sure: false });
      await call.pass(12_000);
    }
    expect(call.asked).toHaveLength(0);
    expect(call.lines().slice(1)).toEqual([
      PHONE_SAY_AGAIN.text,
      PHONE_SAY_AGAIN.text,
      PHONE_ASK_OWNER_FIRST.text,
    ]);
    expect(call.ended()).toMatchObject({ endedBy: "himawari", result: { outcome: "ask_owner" } });
  });

  it("asks again when the shop said something but no word was heard, and lets a noise pass", async () => {
    const call = await opened([]);
    await call.shop("", { forMs: 200 });
    await call.pass(3_000);
    expect(call.lines()).toHaveLength(1);
    await call.shop("", { sure: false });
    await call.pass(12_000);
    expect(call.lines().slice(1)).toEqual([PHONE_SAY_AGAIN.text]);
  });

  it("waits through a hold, asks whether anyone is there, and hangs up only after that stays unanswered", async () => {
    const call = await opened([]);
    await call.pass(19_000);
    expect(call.ended()).toBeNull();
    await call.pass(60_000);
    expect(call.lines().slice(1)).toEqual([PHONE_STILL_THERE.text, PHONE_STILL_THERE.text]);
    expect(call.ended()).toMatchObject({
      endedBy: "silence",
      result: { outcome: "nothing_agreed" },
    });
    expect(call.voice.hungUpAt).not.toBeNull();
  });

  it("hangs up once its goodbye was heard, but not on a shop that is still talking", async () => {
    const goodbye = { say: "ありがとうございました。失礼いたします。", end: "done" } as const;
    const call = await opened([goodbye, goodbye]);
    await call.shop("今回はご用意できません。");
    await call.pass(1_000);
    await call.shop("またお待ちしております。");
    await call.pass(1_500);
    expect(call.voice.hungUpAt).toBeNull();
    await call.pass(10_000);
    expect(call.lines()).toHaveLength(3);
    expect(call.ended()).toMatchObject({ endedBy: "himawari" });
  });

  it("says it will ask the owner and hangs up when the model cannot be reached", async () => {
    const call = await opened([new Error("MODEL_DOWN")]);
    await call.shop("何名様でしょうか。");
    await call.pass(10_000);
    expect(call.lines()[1]).toBe(PHONE_ASK_OWNER_FIRST.text);
    expect(call.failures).toEqual([new Error("MODEL_DOWN")]);
    expect(call.ended()).toMatchObject({ endedBy: "himawari", result: { outcome: "ask_owner" } });
  });

  it("apologises and hangs up when the listening machine is gone in the middle of a line", async () => {
    const call = await opened([{ say: "19時から2名、ハヤシでお願いいたします。", commit: seven }]);
    await call.shop("19時でしたら空いております。");
    await call.pass(1_500);
    call.turns.shopTalking();
    call.turns.giveUp();
    await call.pass(10_000);
    expect(call.lines()[1]).not.toBe("19時から2名、ハヤシでお願いいたします。");
    expect(call.lines().at(-1)).toBe(PHONE_ASK_OWNER_FIRST.text);
    expect(call.ended()).toMatchObject({ endedBy: "himawari", result: { outcome: "ask_owner" } });
  });

  it("hangs up at once when not even the apology can be spoken", async () => {
    const call = await opened([]);
    vi.spyOn(call.voice, "say").mockRejectedValue(new Error("PHONE_FRONT_GONE"));
    call.turns.giveUp();
    await call.pass(0);
    expect(call.voice.hungUpAt).not.toBeNull();
    expect(call.failures).toEqual([new Error("PHONE_FRONT_GONE")]);
    expect(call.ended()).toMatchObject({ endedBy: "failure" });
  });
});

describe("[ADR-0402] what the owner reads while the call goes on", () => {
  it("shows the shop's words as soon as they are heard, and only as much of a line as the shop let be said", async () => {
    const call = await opened([
      { lead: "ありがとうございます。", say: "19時でお願いいたします。", commit: seven },
    ]);
    expect(call.shown()).toEqual([
      "shop: はい、鮨みなとでございます。",
      `himawari: ${call.lines()[0]}`,
    ]);
    await call.shop("19時でしたら空いております。");
    expect(call.shown().slice(2)).toEqual(["shop: 19時でしたら空いております。"]);
    await call.pass(1_500);
    expect(call.shown().slice(3)).toEqual([
      "himawari: ありがとうございます。19時でお願いいたします。",
    ]);
    await call.shop("あ、申し訳ございません、", { forMs: 1_000 });
    expect(call.shown().slice(4)).toEqual(["shop: あ、申し訳ございません、"]);
    const said = call.shown()[3] ?? "";
    expect(said.length).toBeLessThan(
      "himawari: ありがとうございます。19時でお願いいたします。".length,
    );
    expect(`himawari: ${call.lines().slice(1).join("")}`).toBe(said);
  });
});

describe("[ADR-0402] asking the owner in the middle of the call", () => {
  const late: PhoneCommitment = { ...seven, time: "20:30" };
  const outOfRange: Written = {
    say: "本人に確認して、改めてお電話いたします。失礼いたします。",
    offer: late,
    end: "ask_owner",
  };
  const takesIt: Written = {
    say: "お待たせいたしました。20時半から2名でお願いいたします。",
    commit: late,
  };

  function ownerWho(watching = true) {
    const questions: PhoneOwnerQuestion[] = [];
    let answer: (yes: boolean) => void = () => undefined;
    const owner: PhoneOwnerPort = {
      watching: () => watching,
      ask: (question) => {
        questions.push(question);
        return new Promise((resolve) => {
          answer = resolve;
        });
      },
    };
    return { owner, questions, answer: (yes: boolean) => answer(yes) };
  }

  it("keeps the shop waiting, and takes what the owner agreed to and nothing else", async () => {
    const { owner, questions, answer } = ownerWho();
    const elsewhere: Written = { ...takesIt, commit: { ...late, time: "21:00" } };
    const call = await opened([outOfRange, elsewhere, takesIt], owner);
    await call.shop("19時は満席で、20時半なら空いております。");
    await call.pass(8_000);
    expect(call.lines().slice(1)).toEqual([PHONE_ONE_MOMENT.text]);
    expect(questions).toEqual([
      { offer: late, shopSaid: "19時は満席で、20時半なら空いております。" },
    ]);
    answer(true);
    await call.pass(12_000);
    expect(call.asked[1]?.messages.at(-1)?.content).toContain('"time":"20:30"');
    expect(call.lines().slice(2)).toEqual([takesIt.say]);
    await call.shop("20時半、2名様、承りました。");
    call.turns.lineEnded();
    await call.pass(5_000);
    expect(call.ended()?.result).toMatchObject({ outcome: "booked", agreed: late });
    expect(call.failures).toEqual([]);
  });

  it("also asks when the model tried to take it by itself and was held back twice", async () => {
    const { owner, questions } = ownerWho();
    const call = await opened([takesIt, takesIt], owner);
    await call.shop("20時半なら空いております。");
    await call.pass(8_000);
    expect(call.lines().slice(1)).toEqual([PHONE_ONE_MOMENT.text]);
    expect(questions).toMatchObject([{ offer: late }]);
  });

  it("says it will call back and hangs up when the owner does not answer in time", async () => {
    const { owner, answer } = ownerWho();
    const call = await opened([outOfRange], owner);
    await call.shop("20時半なら空いております。");
    await call.pass(pace.ownerAnswersWithinMs);
    expect(call.ended()).toBeNull();
    await call.pass(10_000);
    answer(true);
    await call.pass(1_000);
    expect(call.lines().slice(1)).toEqual([PHONE_ONE_MOMENT.text, PHONE_ASK_OWNER_FIRST.text]);
    expect(call.ended()).toMatchObject({
      endedBy: "himawari",
      result: { outcome: "ask_owner", agreed: null },
    });
  });

  it("does not take it after a no, however often the model tries", async () => {
    const { owner, questions, answer } = ownerWho();
    const call = await opened([outOfRange, takesIt, takesIt], owner);
    await call.shop("20時半なら空いております。");
    await call.pass(5_000);
    answer(false);
    await call.pass(15_000);
    expect(questions).toHaveLength(1);
    expect(call.lines().slice(1)).toEqual([PHONE_ONE_MOMENT.text, PHONE_ASK_OWNER_FIRST.text]);
    expect(call.ended()?.result).toMatchObject({ outcome: "ask_owner", agreed: null });
  });

  it("waits for the owner even when the shop says something meanwhile, then answers both", async () => {
    const { owner, answer } = ownerWho();
    const call = await opened([outOfRange, takesIt], owner);
    await call.shop("20時半なら空いております。");
    await call.pass(5_000);
    await call.shop("お席はカウンターになります。");
    await call.pass(3_000);
    expect(call.asked).toHaveLength(1);
    answer(true);
    await call.pass(10_000);
    expect(call.asked[1]?.messages.at(-1)?.content).toContain("カウンター");
    expect(call.lines().at(-1)).toBe(takesIt.say);
  });

  it("does not keep the shop waiting when nobody is watching", async () => {
    const { owner, questions } = ownerWho(false);
    const call = await opened([outOfRange], owner);
    await call.shop("20時半なら空いております。");
    await call.pass(10_000);
    expect(questions).toEqual([]);
    expect(call.lines().slice(1)).toEqual([outOfRange.say]);
    expect(call.ended()?.result.outcome).toBe("ask_owner");
  });

  it("apologises at once when the owner hangs up instead of answering", async () => {
    const { owner } = ownerWho();
    const call = await opened([outOfRange], owner);
    await call.shop("20時半なら空いております。");
    await call.pass(5_000);
    call.turns.giveUp();
    await call.pass(5_000);
    expect(call.lines().at(-1)).toBe(PHONE_ASK_OWNER_FIRST.text);
    expect(call.ended()?.endedBy).toBe("himawari");
  });
});

describe("[ADR-0402] the owner stepping into the call", () => {
  it("says what the owner typed while the shop waits, and shows the note to the owner only", async () => {
    const asks: Written = { say: "駐車場はございますでしょうか。" };
    const call = await opened([asks]);
    call.turns.ownerWrote("问有没有停车场");
    await call.pass(6_000);
    expect(call.asked[0]?.messages.at(-1)?.content).toContain("「问有没有停车场」");
    expect(call.lines().slice(1)).toEqual([asks.say]);
    expect(call.shown().slice(2)).toEqual(["owner_note: 问有没有停车场", `himawari: ${asks.say}`]);
    call.turns.lineEnded();
    await call.pass(3_000);
    expect(call.ended()?.result.conversation).toContainEqual({
      speaker: "owner_note",
      words: "问有没有停车场",
    });
  });

  it("thinks again when the note arrives before it has said anything", async () => {
    const both: Written = { say: "19時は難しいですか。駐車場はございますか。" };
    const call = await opened([{ say: "まだ言わない。" }, both]);
    await call.shop("19時は、少し難しいかもしれません。");
    await call.pass(100);
    call.turns.ownerWrote("顺便问停车场");
    await call.pass(8_000);
    expect(call.asked[0]?.signal.aborted).toBe(true);
    expect(call.asked[1]?.messages.map(({ content }) => content).join()).toContain("顺便问停车场");
    expect(call.asked[1]?.messages.at(-1)?.content).toContain("難しいかもしれません");
    expect(call.lines().slice(1)).toEqual([both.say]);
  });

  it("tells the shop who comes, keeps quiet while the owner talks, and carries on when handed back", async () => {
    const goesOn: Written = { say: "かしこまりました。では、よろしくお願いいたします。" };
    const call = await opened([goesOn]);
    call.turns.ownerTakesOver();
    expect(call.onLine).toEqual(["coming"]);
    await call.pass(4_000);
    expect(call.lines().slice(1)).toEqual([PHONE_OWNER_COMES.text]);
    expect(call.onLine).toEqual(["coming", "yes"]);
    await call.shop("お電話代わりましたか。");
    await call.pass(60_000);
    expect(call.lines()).toHaveLength(2);
    expect(call.shown().at(-1)).toBe("shop: お電話代わりましたか。");
    call.turns.ownerHandsBack();
    await call.pass(6_000);
    expect(call.lines().slice(2)).toEqual([PHONE_BACK_AGAIN.text]);
    await call.shop("はい、では19時で。");
    await call.pass(8_000);
    expect(call.asked[0]?.messages.map(({ content }) => content).join()).toContain(
      "お電話代わりましたか。",
    );
    expect(call.lines().slice(3)).toEqual([goesOn.say]);
    call.turns.lineEnded();
    await call.pass(3_000);
    expect(call.ended()?.result.outcome).toBe("nothing_agreed");
    expect(call.failures).toEqual([]);
  });

  it("stops its own line at once when the owner takes over, and leaves the outcome open when the shop hangs up on the owner", async () => {
    const call = await opened([{ say: "19時から2名でお願いできますでしょうか。" }]);
    await call.shop("ご希望をどうぞ。");
    await call.pass(1_200);
    call.turns.ownerTakesOver();
    await call.pass(4_000);
    expect(call.lines().at(-1)).toBe(PHONE_OWNER_COMES.text);
    expect(call.lines().at(-2)).not.toBe("19時から2名でお願いできますでしょうか。");
    call.turns.lineEnded();
    await call.pass(3_000);
    expect(call.ended()).toMatchObject({ endedBy: "shop", result: { outcome: "owner_took_over" } });
  });

  it("hangs up without another word when the owner ends the call while talking", async () => {
    const call = await opened([]);
    call.turns.ownerTakesOver();
    await call.pass(4_000);
    call.turns.giveUp();
    await call.pass(100);
    expect(call.voice.hungUpAt).not.toBeNull();
    expect(call.lines().at(-1)).toBe(PHONE_OWNER_COMES.text);
    expect(call.ended()?.result.outcome).toBe("owner_took_over");
  });
});
