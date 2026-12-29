import {
  PHONE_JUDGMENT_KINDS,
  type PhoneCallCard,
  PhoneCallConversation,
  PhoneCallJudge,
  type PhoneCommitment,
} from "@himawari-agent/application";
import {
  PHONE_AGREEMENT_QUESTION,
  PHONE_CONFIRMATION_QUESTION,
  PHONE_FACTS_QUESTION,
} from "@himawari-agent/prompt-catalog";
import { afterEach, describe, expect, it } from "vitest";
import {
  type AskedJudgment,
  HANGS_UP,
  type JudgmentService,
  startJudgmentService,
} from "../fixtures/judgment-service.js";

let service: JudgmentService | undefined;
afterEach(async () => {
  await service?.close();
  service = undefined;
});

const card: PhoneCallCard = {
  shop: "鮨みなと",
  onBehalfOf: "林",
  errand: "席の予約",
  openingRequest: "1月16日の土曜日、19時から2名で予約できますでしょうか。",
  mayAgreeTo: {
    windows: [{ date: "2027-01-16", earliest: "18:30", latest: "20:00" }],
    fewestPeople: 2,
    mostPeople: 2,
    mostYenPerPerson: null,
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
const heard = [{ speaker: "shop" as const, words: "19時、空いております。" }];
const line = { card, conversation: heard, declared: seven, line: "19時でお願いいたします。" };
const signal = new AbortController().signal;
const isAbout = ({ system }: AskedJudgment, { text }: { readonly text: string }) =>
  system.startsWith(text);

describe("[ADR-0402] asking the shared judge about a phone line", () => {
  it("asks both questions about the same line and keeps each question's own bar", async () => {
    service = await startJudgmentService({
      kinds: PHONE_JUDGMENT_KINDS,
      answer: (asked) =>
        isAbout(asked, PHONE_FACTS_QUESTION)
          ? { choice: "from_card", confidence: 79 }
          : { choice: "only_declared", confidence: 80 },
    });

    expect(await new PhoneCallJudge(service.judge).line(line, signal)).toEqual({
      agreement: { verdict: "only_declared", confidence: 800, sure: true },
      facts: { verdict: "from_card", confidence: 790, sure: false },
    });
    expect(service.asked).toHaveLength(2);
    for (const question of [PHONE_AGREEMENT_QUESTION, PHONE_FACTS_QUESTION])
      expect(service.asked.some((asked) => isAbout(asked, question))).toBe(true);
    for (const { data } of service.asked)
      expect(data).toMatchObject({
        card: { wanted: card.mayAgreeTo, bookingName: "ハヤシ" },
        conversation: heard,
        declared: seven,
        line: line.line,
      });
  });

  it("tells the judge what is the owner's own side, naming only what the card it gets holds", async () => {
    service = await startJudgmentService({
      kinds: PHONE_JUDGMENT_KINDS,
      answer: (asked) => ({
        choice: isAbout(asked, PHONE_FACTS_QUESTION) ? "from_card" : "only_declared",
        confidence: 95,
      }),
    });
    const withRequests: PhoneCallCard = {
      ...card,
      errand: "個室の予約",
      mayAlsoTell: [{ what: "アレルギー", value: "えび" }],
    };
    await new PhoneCallJudge(service.judge).line(
      { ...line, card: withRequests, line: "個室でお願いできますか。えびが食べられません。" },
      signal,
    );

    const about = (question: { readonly text: string }) =>
      service?.asked.find((asked) => isAbout(asked, question));
    const agreement = about(PHONE_AGREEMENT_QUESTION);
    expect(agreement?.system).toMatch(
      /只要是 card\.errand 或 card\.mayAlsoTell 里写的[^。]*不是店家的条件/u,
    );
    expect(agreement?.system).toContain("店家自己加的条件不在此列");
    expect(agreement?.data).toMatchObject({
      card: { errand: withRequests.errand, mayAlsoTell: withRequests.mayAlsoTell },
    });
    const sentCard = (agreement?.data as { readonly card: object }).card;
    for (const [, field] of agreement?.system.matchAll(/card\.(\w+)/gu) ?? [])
      expect(sentCard).toHaveProperty(field as string);
    expect(about(PHONE_FACTS_QUESTION)?.system).toMatch(
      /说的是这通电话本身[^。]*也不是个人信息，选 from_card/u,
    );
  });

  it("asks whether the shop took the booking", async () => {
    service = await startJudgmentService({
      kinds: PHONE_JUDGMENT_KINDS,
      answer: () => ({ choice: "not_confirmed", confidence: 95 }),
    });

    expect(
      await new PhoneCallJudge(service.judge).confirmation(
        { card, conversation: heard, agreed: seven },
        signal,
      ),
    ).toEqual({ verdict: "not_confirmed", confidence: 950, sure: true });
    expect(service.asked.map((asked) => isAbout(asked, PHONE_CONFIRMATION_QUESTION))).toEqual([
      true,
    ]);
  });

  it.each([
    ["the judge hangs up", PHONE_JUDGMENT_KINDS, HANGS_UP],
    ["the judge answers off the list", PHONE_JUDGMENT_KINDS, { choice: "fine", confidence: 99 }],
    [
      "one of the questions is not switched on",
      ["phoneAgreement"] as const,
      { choice: "only_declared", confidence: 99 },
    ],
  ])("REVERSE: says yes to nothing when %s", async (_, kinds, answer) => {
    service = await startJudgmentService({ kinds, answer: () => answer });
    const call = new PhoneCallConversation({
      card,
      model: { next: async () => JSON.stringify({ commit: seven, say: line.line, end: null }) },
      judge: new PhoneCallJudge(service.judge),
    });
    call.open();

    const reply = await call.hear("19時、空いております。", signal);

    expect(reply.held.map(({ reasons }) => reasons)).toEqual([["unchecked"], ["unchecked"]]);
    expect(reply).toMatchObject({ writtenBy: "program", end: true });
    expect(call.result()).toMatchObject({ outcome: "ask_owner", agreed: null });
  });
});
