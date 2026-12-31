import { describe, expect, it } from "vitest";
import {
  type PhoneCallCard,
  type PhoneCallReport,
  type PhoneCallRequest,
  PhoneCallsLive,
  type PhoneLiveCall,
  type PhoneTurn,
  phoneCallOnAir,
} from "../src/index.js";

const card: PhoneCallCard = {
  shop: "鮨みなと",
  onBehalfOf: "林",
  errand: "席の予約",
  openingRequest: "19時から2名で予約できますでしょうか。",
  mayAgreeTo: null,
  bookingName: "ハヤシ",
  callbackNumber: "050-0000-0000",
  mayAlsoTell: [],
};
const hello: PhoneTurn = { speaker: "shop", words: "はい、鮨みなとです。" };
const cut: PhoneTurn = { speaker: "himawari", words: "ありがとう" };
const note: PhoneTurn = { speaker: "owner_note", words: "问停车场" };
const MEANINGS: Readonly<Record<string, string>> = {
  [hello.words]: "您好，鮨みなと。",
  [cut.words]: "谢谢",
};

function placed(run: (request: PhoneCallRequest) => Promise<PhoneCallReport>) {
  const asked: { conversation: unknown[]; line: string }[] = [];
  const failures: unknown[] = [];
  const seen: (PhoneLiveCall | null)[] = [];
  const live = new PhoneCallsLive({
    clock: { now: () => "2027-01-10T03:00:00.000Z" },
    newId: () => "question",
    onFailure: (error) => failures.push(error),
  });
  live.watch("call", {
    changed: (view) => seen.push(view),
    sound: () => undefined,
    hush: () => undefined,
  });
  const call = phoneCallOnAir({
    live,
    run,
    translatedWithinMs: 1_000,
    onFailure: (error) => failures.push(error),
    translator: {
      next: async ({ messages }) => {
        const question = JSON.parse(messages[0]?.content ?? "");
        asked.push(question);
        await Promise.resolve();
        const meaning = MEANINGS[question.line];
        if (!meaning) throw new Error("NOT_TRANSLATED");
        return ` ${meaning}\n`;
      },
    },
  });
  const stages: string[] = [];
  const report = call({
    callId: "call",
    number: "0312345678",
    card,
    signal: new AbortController().signal,
    onStage: (stage) => stages.push(stage),
  });
  return { report, asked, failures, live, seen, stages };
}

function over(conversation: readonly PhoneTurn[]): PhoneCallReport {
  return {
    answered: true,
    over: { endedBy: "shop", result: { outcome: "nothing_agreed", agreed: null, conversation } },
  };
}

describe("[ADR-0402] a call while the owner may be watching", () => {
  it("shows each line at once and its Chinese a moment later, and keeps the Chinese with the call", async () => {
    const unread: PhoneTurn = { speaker: "shop", words: "ええと" };
    const call = placed(async ({ onStage, onSaid }) => {
      onStage("talking");
      onSaid?.([hello]);
      await new Promise((resolve) => setTimeout(resolve, 5));
      onSaid?.([hello, note]);
      return over([hello, note, cut, unread]);
    });
    expect(await call.report).toEqual(
      over([{ ...hello, meaning: "您好，鮨みなと。" }, note, { ...cut, meaning: "谢谢" }, unread]),
    );
    expect(call.stages).toEqual(["talking"]);
    expect(call.seen.map((view) => view?.said)).toEqual([
      undefined,
      [],
      [],
      [hello],
      [{ ...hello, meaning: "您好，鮨みなと。" }],
      [{ ...hello, meaning: "您好，鮨みなと。" }, note],
      undefined,
    ]);
    expect(call.asked.map(({ line }) => line)).toEqual([hello.words, cut.words, unread.words]);
    expect(call.asked[1]?.conversation).toEqual([hello, note]);
    expect(call.failures).toEqual([new Error("NOT_TRANSLATED")]);
  });

  it("takes the call off the air when it was not answered or broke down", async () => {
    const missed = placed(async () => ({ answered: false, why: "busy" }));
    expect(await missed.report).toEqual({ answered: false, why: "busy" });
    expect(missed.live.calls()).toEqual([]);
    const broken = placed(async () => Promise.reject(new Error("LINE_BROKE")));
    await expect(broken.report).rejects.toThrow("LINE_BROKE");
    expect(broken.live.calls()).toEqual([]);
  });
});
