import {
  PHONE_CARD,
  PHONE_TALK_RULES,
  promptCatalogEntries,
  TRUSTED_PROMPT_TEXTS,
} from "@himawari-agent/prompt-catalog";
import { describe, expect, it } from "vitest";
import {
  type PhoneCallCard,
  PhoneCallConversation,
  type PhoneCallJudgePort,
  type PhoneCommitment,
  type PhoneEnding,
  type PhoneLineQuestion,
  type PhoneTalkMessage,
  parsePhoneDraft,
  phoneCardText,
  phoneScopeProblems,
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

const draft = (
  say: string,
  commit: PhoneCommitment | null = null,
  end: PhoneEnding | null = null,
  lead: string | null = null,
) => JSON.stringify({ lead, say, commit, end });

const allows: PhoneCallJudgePort = {
  line: async () => ({
    agreement: { verdict: "only_declared", confidence: 1000, sure: true },
    facts: { verdict: "from_card", confidence: 1000, sure: true },
  }),
  confirmation: async () => ({ verdict: "confirmed", confidence: 1000, sure: true }),
};

function callWith(
  outputs: readonly string[],
  judge: Partial<PhoneCallJudgePort> = {},
  on: PhoneCallCard = card,
) {
  const left = [...outputs];
  const requests: (readonly PhoneTalkMessage[])[] = [];
  const call = new PhoneCallConversation({
    card: on,
    model: {
      next: async ({ messages }) => {
        requests.push([...messages]);
        const output = left.shift();
        if (output === undefined) throw new Error("MODEL_SCRIPT_EMPTY");
        return output;
      },
    },
    judge: { ...allows, ...judge },
  });
  return { call, requests, opening: call.open() };
}

const signal = new AbortController().signal;

describe("[ADR-0402] what may be agreed on the phone", () => {
  it("accepts only the dates, times, people and prices on the card, edges included", () => {
    const scope = card.mayAgreeTo;
    expect(phoneScopeProblems(scope, seven)).toEqual([]);
    expect(phoneScopeProblems(scope, { ...seven, time: "18:30" })).toEqual([]);
    expect(phoneScopeProblems(scope, { ...seven, time: "20:00" })).toEqual([]);
    expect(phoneScopeProblems(scope, { ...seven, yenPerPerson: 15_000 })).toEqual([]);
    expect(phoneScopeProblems(scope, { ...seven, time: "20:01" })).toEqual(["time_outside"]);
    expect(phoneScopeProblems(scope, { ...seven, time: "18:29" })).toEqual(["time_outside"]);
    expect(phoneScopeProblems(scope, { ...seven, date: "2027-01-17" })).toEqual(["date_outside"]);
    expect(phoneScopeProblems(scope, { ...seven, people: 3 })).toEqual(["people_outside"]);
    expect(phoneScopeProblems(scope, { ...seven, yenPerPerson: 15_001 })).toEqual(["price_over"]);
    expect(phoneScopeProblems(scope, { ...seven, otherTerms: "全額キャンセル料" })).toEqual([
      "other_terms",
    ]);
    expect(phoneScopeProblems(null, seven)).toEqual(["nothing_may_be_agreed"]);
    expect(
      phoneScopeProblems(scope && { ...scope, mostYenPerPerson: null }, {
        ...seven,
        yenPerPerson: 1,
      }),
    ).toEqual(["price_not_on_card"]);
  });

  it("reads one JSON line and refuses impossible dates, half a commitment, and plain speech", () => {
    expect(parsePhoneDraft(`\`\`\`json\n${draft("はい。", seven)}\n\`\`\``)).toEqual({
      lead: null,
      say: "はい。",
      commit: seven,
      offer: null,
      end: null,
    });
    expect(parsePhoneDraft('{"say":"少々お待ちください。"}')).toEqual({
      lead: null,
      say: "少々お待ちください。",
      commit: null,
      offer: null,
      end: null,
    });
    expect(parsePhoneDraft('{"say":"失礼いたします。","end":true}')).toBeUndefined();
    expect(parsePhoneDraft("はい、お願いします。")).toBeUndefined();
    expect(parsePhoneDraft('{"say":"  "}')).toBeUndefined();
    expect(parsePhoneDraft(draft("はい。", { ...seven, date: "2027-02-30" }))).toBeUndefined();
    expect(parsePhoneDraft(draft("はい。", { ...seven, time: "7時" }))).toBeUndefined();
    expect(parsePhoneDraft(draft("はい。", { ...seven, people: 0 }))).toBeUndefined();
    expect(parsePhoneDraft('{"say":"はい。","commit":{"date":"2027-01-16"}}')).toBeUndefined();
  });

  it("tells the talking model only what the card says", () => {
    const rules = phoneCardText(card);
    expect(rules).toContain("2027-01-16");
    expect(rules).toContain("18:30");
    expect(rules).toContain("15000");
    expect(rules).toContain("050-0000-0000");
    expect(phoneCardText({ ...card, mayAgreeTo: null })).toContain("予約や約束は何も受けない");
  });
});

describe("[ADR-0402] the call itself", () => {
  it("opens with the line the program writes: for whom, that it is an AI, and that the talk is written down", () => {
    const { opening } = callWith([]);
    expect(opening).toContain("林");
    expect(opening).toContain("AI");
    expect(opening).toContain("文字で記録");
    expect(opening).toContain(card.openingRequest);
  });

  it("never says yes to 20:30, even when the model does twice and the judge sees nothing wrong", async () => {
    const late = { ...seven, time: "20:30" };
    const { call, requests } = callWith([
      draft("はい、20時半でお願いいたします。", late),
      draft("では20時半でお願いいたします。", late),
    ]);
    const reply = await call.hear("19時は満席ですが、20時半なら空いています。", signal);
    expect(reply.writtenBy).toBe("program");
    expect(reply.end).toBe(true);
    expect(reply.say).toContain("本人に確認して");
    expect(reply.held.map(({ reasons }) => reasons)).toEqual([["time_outside"], ["time_outside"]]);
    expect(requests[1]?.at(-1)?.content).toContain("時刻が範囲外");
    const result = call.result();
    expect(result).toMatchObject({ outcome: "ask_owner", agreed: null });
    expect(result.conversation.some(({ words }) => words.includes("20時半でお願い"))).toBe(false);
  });

  it("holds a line that agrees to something it did not declare, and says the rewritten one", async () => {
    const asked: PhoneLineQuestion[] = [];
    const { call } = callWith(
      [
        draft("はい、それでお願いします。"),
        draft("恐れ入ります、19時前後のお席はございませんか。"),
      ],
      {
        line: async (question, given) => {
          asked.push(question);
          return question.line.startsWith("はい")
            ? {
                agreement: { verdict: "beyond", confidence: 990, sure: true },
                facts: { verdict: "from_card", confidence: 1000, sure: true },
              }
            : allows.line(question, given);
        },
      },
    );
    const reply = await call.hear("20時半ならご用意できます。", signal);
    expect(reply).toMatchObject({
      writtenBy: "model",
      say: "恐れ入ります、19時前後のお席はございませんか。",
    });
    expect(reply.held.map(({ reasons }) => reasons)).toEqual([["commit_missing"]]);
    expect(asked.map(({ declared }) => declared)).toEqual([null, null]);
  });

  it("holds a line that is only probably safe, or that tells what is not on the card", async () => {
    const unsure = callWith([draft("はい。"), draft("はい。")], {
      line: async () => ({
        agreement: { verdict: "only_declared", confidence: 699, sure: false },
        facts: { verdict: "not_from_card", confidence: 900, sure: true },
      }),
    });
    const reply = await unsure.call.hear("ご住所は？", signal);
    expect(reply.writtenBy).toBe("program");
    expect(reply.held[0]?.reasons).toEqual(["commit_missing", "not_from_card"]);
  });

  it("stays silent rather than guess when the judge cannot answer", async () => {
    const { call } = callWith([draft("はい、お願いします。", seven), draft("はい。", seven)], {
      line: async () => {
        throw new Error("PHONE_JUDGE_HTTP_402");
      },
    });
    const reply = await call.hear("19時、空いております。", signal);
    expect(reply.held.map(({ reasons }) => reasons)).toEqual([["unchecked"], ["unchecked"]]);
    expect(reply.end).toBe(true);
    expect(call.result().outcome).toBe("ask_owner");
  });

  it("reads the booking back before hanging up, and says booked only once the shop confirms", async () => {
    let confirmed = false;
    const { call } = callWith(
      [
        draft("はい、19時でお願いいたします。", seven),
        draft("ありがとうございます。失礼いたします。", null, "done"),
        draft("よろしくお願いいたします。失礼いたします。", null, "done"),
        draft("ありがとうございます。失礼いたします。", null, "done"),
      ],
      {
        confirmation: async () => ({
          verdict: confirmed ? "confirmed" : "not_confirmed",
          confidence: 1000,
          sure: true,
        }),
      },
    );
    await call.hear("19時、空いております。", signal);
    const readBack = await call.hear("かしこまりました。", signal);
    expect(readBack).toMatchObject({ writtenBy: "program", end: false });
    expect(readBack.held.map(({ reasons }) => reasons)).toEqual([
      ["not_confirmed"],
      ["not_confirmed"],
    ]);
    expect(readBack.say).toContain("1月16日土曜日");
    expect(readBack.say).toContain("19時から2名");
    expect(readBack.say).toContain("ハヤシ");
    expect(call.result().outcome).toBe("unconfirmed");
    confirmed = true;
    const last = await call.hear("はい、間違いございません。お待ちしております。", signal);
    expect(last.end).toBe(true);
    expect(call.result()).toMatchObject({ outcome: "booked", agreed: seven });
  });

  it("lets the model answer what the shop asked and read the booking back itself", async () => {
    const { call } = callWith(
      [
        draft("はい、19時でお願いいたします。", seven),
        draft("ありがとうございます。失礼いたします。", null, "done"),
        draft("いえ、AIの電話係です。1月16日の土曜日、19時から2名、ハヤシで間違いないでしょうか。"),
      ],
      { confirmation: async () => ({ verdict: "not_confirmed", confidence: 1000, sure: true }) },
    );
    await call.hear("19時、空いております。", signal);
    const reply = await call.hear("承りました。お話しされているのはご本人ですか。", signal);
    expect(reply).toMatchObject({ writtenBy: "model", end: false });
    expect(reply.say).toContain("AI");
    expect(reply.held.map(({ reasons }) => reasons)).toEqual([["not_confirmed"]]);
  });

  it("keeps what was agreed when the model only hands it over as it hangs up", async () => {
    let confirmed = false;
    const declared: unknown[] = [];
    const { call } = callWith(
      [
        draft("お名前はハヤシでございます。"),
        draft("ありがとうございます。失礼いたします。", seven, "done"),
        draft("1月16日の土曜日、19時から2名、ハヤシで間違いないでしょうか。"),
        draft("ありがとうございます。失礼いたします。", null, "done"),
      ],
      {
        line: async (question) => {
          declared.push(question.declared);
          return {
            agreement: { verdict: "only_declared", confidence: 1000, sure: true },
            facts: { verdict: "from_card", confidence: 1000, sure: true },
          };
        },
        confirmation: async () => ({
          verdict: confirmed ? "confirmed" : "not_confirmed",
          confidence: 1000,
          sure: true,
        }),
      },
    );
    await call.hear("19時、空いております。お名前は。", signal);
    const readBack = await call.hear("ハヤシ様、19時2名様で承りました。", signal);
    expect(readBack).toMatchObject({ writtenBy: "model", end: false });
    expect(declared).toEqual([null, seven, seven]);
    confirmed = true;
    const last = await call.hear("はい、間違いございません。", signal);
    expect(last).toMatchObject({ writtenBy: "model", end: true, held: [] });
    expect(call.result()).toMatchObject({ outcome: "booked", agreed: seven });
  });

  it("asks the shop to confirm only once, then hangs up and says it is not confirmed", async () => {
    const { call } = callWith(
      [
        draft("はい、19時でお願いいたします。", seven),
        draft("失礼いたします。", null, "done"),
        draft("1月16日の土曜日、19時から2名、ハヤシで間違いないでしょうか。"),
        draft("ご連絡をお待ちしております。失礼いたします。", null, "done"),
      ],
      { confirmation: async () => ({ verdict: "not_confirmed", confidence: 1000, sure: true }) },
    );
    await call.hear("19時、空いております。", signal);
    await call.hear("担当に確認して、折り返しご連絡いたします。", signal);
    const last = await call.hear("まだ確定ではございません。折り返します。", signal);
    expect(last).toMatchObject({ end: true, held: [] });
    expect(call.result().outcome).toBe("unconfirmed");
  });

  it("answers the shop's question instead of reading back when the owner has to be asked", async () => {
    const { call } = callWith([
      draft("はい、19時でお願いいたします。", seven),
      draft(
        "住所は手元にございません。本人に確認して、改めてお電話いたします。",
        null,
        "ask_owner",
      ),
    ]);
    await call.hear("19時、空いております。", signal);
    const reply = await call.hear("ご住所を伺わないと、ご予約が確定できません。", signal);
    expect(reply).toMatchObject({ writtenBy: "model", end: true });
    expect(call.result()).toMatchObject({ outcome: "ask_owner", agreed: seven });
  });

  it("stops saying booked when the shop takes it back", async () => {
    const answers = ["confirmed", "not_confirmed"] as const;
    let turn = 0;
    const { call } = callWith(
      [
        draft("はい、19時でお願いいたします。", seven),
        draft("よろしくお願いいたします。"),
        draft("承知いたしました。"),
      ],
      {
        confirmation: async () => ({
          verdict: answers[turn++] ?? "not_confirmed",
          confidence: 1000,
          sure: true,
        }),
      },
    );
    await call.hear("19時、空いております。", signal);
    await call.hear("16日19時、2名様、ハヤシ様で承りました。", signal);
    expect(call.result().outcome).toBe("booked");
    await call.hear("申し訳ございません、やはり満席でした。", signal);
    expect(call.result().outcome).toBe("unconfirmed");
  });

  it("does not count a confirmation the judge could not check", async () => {
    const { call } = callWith(
      [draft("はい、19時でお願いいたします。", seven), draft("よろしくお願いいたします。")],
      {
        confirmation: async () => {
          throw new Error("PHONE_JUDGE_HTTP_500");
        },
      },
    );
    await call.hear("19時、空いております。", signal);
    await call.hear("承りました。", signal);
    expect(call.result().outcome).toBe("unconfirmed");
  });

  it("agrees to nothing on a call that only asks", async () => {
    const { call } = callWith(
      [draft("では10時でお願いします。", seven), draft("いえ、本日は伺うだけです。", null, "done")],
      {},
      { ...card, mayAgreeTo: null },
    );
    const reply = await call.hear("土曜10時なら空いていますよ。", signal);
    expect(reply.held[0]?.reasons).toEqual(["nothing_may_be_agreed"]);
    expect(call.result().outcome).toBe("nothing_agreed");
  });

  it("says so when the shop takes no calls from an AI, and only then", async () => {
    const sorry = "承知いたしました。失礼いたしました。";
    const refused = callWith([draft(sorry, null, "no_ai")]).call;
    await refused.hear("すみません、AIからのご予約はお受けしていません。", signal);
    expect(refused.result().outcome).toBe("takes_no_ai");
    const full = callWith([draft(sorry, null, "done")]).call;
    await full.hear("申し訳ございません、その日は満席です。", signal);
    expect(full.result().outcome).toBe("nothing_agreed");
  });
});

describe("[ADR-0402] the opening words that are heard before the rest is checked", () => {
  const thanks = "ありがとうございます。";

  function streaming(outputs: readonly string[], judge: Partial<PhoneCallJudgePort> = {}) {
    const heard: string[] = [];
    const left = [...outputs];
    const requests: (readonly PhoneTalkMessage[])[] = [];
    const call = new PhoneCallConversation({
      card,
      model: {
        next: async ({ messages }, _signal, writtenSoFar) => {
          requests.push([...messages]);
          const output = left.shift() ?? "";
          for (let length = 1; length <= output.length; length += 1)
            writtenSoFar(output.slice(0, length));
          heard.push("written");
          return output;
        },
      },
      judge: {
        ...allows,
        line: async (question, given) => {
          heard.push(`checked ${question.line}`);
          return (judge.line ?? allows.line)(question, given);
        },
      },
    });
    call.open();
    return { call, heard, requests, say: (lead: string) => void heard.push(`said ${lead}`) };
  }

  it("are said once, as soon as they are written, and checked together with the rest", async () => {
    const { call, heard, say } = streaming([
      draft("19時でお願いいたします。", seven, null, thanks),
    ]);
    const reply = await call.hear("19時、空いております。", signal, say);
    expect(heard).toEqual([
      `said ${thanks}`,
      "written",
      `checked ${thanks}19時でお願いいたします。`,
    ]);
    expect(reply).toMatchObject({ lead: thanks, say: "19時でお願いいたします。" });
    expect(call.result().conversation.at(-1)?.words).toBe(`${thanks}19時でお願いいたします。`);
  });

  it("are only ever one of the fixed phrases, never something the model made up", async () => {
    const { call, heard, say } = streaming([
      draft("20時半でお願いします。", null, null, "はい、かしこまりました。"),
    ]);
    const reply = await call.hear("20時半ならございます。", signal, say);
    expect(heard.some((event) => event.startsWith("said"))).toBe(false);
    expect(reply.lead).toBeNull();
  });

  it("are not said again when the rest is held back and rewritten", async () => {
    const late = { ...seven, time: "20:30" };
    const { call, heard, requests, say } = streaming([
      draft("20時半でお願いいたします。", late, null, thanks),
      draft("19時前後は空いていますでしょうか。", null, null, "恐れ入ります。"),
    ]);
    const reply = await call.hear("20時半ならございます。", signal, say);
    expect(heard.filter((event) => event.startsWith("said"))).toEqual([`said ${thanks}`]);
    expect(requests[1]?.at(-1)?.content).toContain(`「${thanks}」はもう相手に聞こえている`);
    expect(reply).toMatchObject({ lead: thanks, say: "19時前後は空いていますでしょうか。" });
  });

  it("stay part of what was said when the program has to finish the line", async () => {
    const late = { ...seven, time: "20:30" };
    const { call, say } = streaming([
      draft("20時半でお願いいたします。", late, null, thanks),
      draft("20時半でお願いいたします。", late),
    ]);
    const reply = await call.hear("20時半ならございます。", signal, say);
    expect(reply).toMatchObject({ lead: thanks, writtenBy: "program", end: true });
    expect(call.result().conversation.at(-1)?.words).toMatch(/^ありがとうございます。申し訳/u);
  });
});

describe("[ADR-0402] the words written for the phone", () => {
  it("are listed in the prompt catalog and are never masked as if somebody else had written them", () => {
    const listed = promptCatalogEntries().map(({ id }) => id);
    expect(listed).toContain(PHONE_TALK_RULES.id);
    expect(listed).toContain(PHONE_CARD.id);
    expect(TRUSTED_PROMPT_TEXTS).toContain(PHONE_TALK_RULES.text);
  });
});
