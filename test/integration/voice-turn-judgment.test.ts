import { type JudgmentFailure, VoiceTurnJudgment } from "@himawari-agent/application";
import { VOICE_ADDRESSEE_QUESTION, VOICE_TURN_QUESTION } from "@himawari-agent/prompt-catalog";
import { afterEach, describe, expect, it } from "vitest";
import {
  HANGS_UP,
  type JudgmentService,
  startJudgmentService,
} from "../fixtures/judgment-service.js";

const services: JudgmentService[] = [];
afterEach(async () => {
  await Promise.all(services.splice(0).map((service) => service.close()));
});

const turn = {
  owner: { text: "提醒我明天还款", alsoHeard: ["提醒我明天还宽"] },
  reply: "好，记下了。",
  before: [{ owner: "早上好", reply: null }],
  working: ["查一下明天的车次"],
};

async function judged(answer: unknown, kinds: readonly "voiceTurn"[] = ["voiceTurn"]) {
  const service = await startJudgmentService({
    kinds,
    settings: { timeoutMs: 1_000 },
    answer: () => answer,
  });
  services.push(service);
  return { service, turns: new VoiceTurnJudgment(service.judge) };
}

describe("[ADR-0365] whether a sentence in a call still has to reach the main conversation", () => {
  it("asks with both transcripts, what was answered and the sentences before it, without keys", async () => {
    const { service, turns } = await judged({ choice: "hand_over", confidence: 99 });

    await turns.meaning(turn);
    await turns.meaning({
      ...turn,
      owner: { text: "我的银行卡密码是 Qz7mWx42Lp，提醒我还款", alsoHeard: [] },
    });

    expect(service.asked[0]?.system.startsWith(VOICE_TURN_QUESTION.text)).toBe(true);
    expect(service.asked[0]?.data).toEqual({
      before: [{ said: "早上好", reply: null }],
      working: ["查一下明天的车次"],
      said: "提醒我明天还款",
      alsoHeard: ["提醒我明天还宽"],
      reply: "好，记下了。",
    });
    expect(JSON.stringify(service.asked[1]?.data)).toContain("提醒我还款");
    expect(JSON.stringify(service.asked[1]?.data)).not.toContain("Qz7mWx42Lp");
  });

  it.each([
    { choice: "hand_over", confidence: 99, meaning: "hand_over" },
    { choice: "hand_over", confidence: 51, meaning: "hand_over" },
    { choice: "only_chat", confidence: 79, meaning: "hand_over" },
    { choice: "only_chat", confidence: 80, meaning: "only_chat" },
    { choice: "be_quiet", confidence: 80, meaning: "be_quiet" },
    { choice: "be_quiet", confidence: 79, meaning: "hand_over" },
  ])(
    "keeps it with the voice front only when sure enough that there is nothing to do: $choice $confidence",
    async ({ meaning, ...answer }) => {
      const { turns } = await judged(answer);
      expect(await turns.meaning(turn)).toBe(meaning);
    },
  );

  it.each([
    { choice: "someone_else", confidence: 80, meaning: "not_for_you" },
    { choice: "someone_else", confidence: 79, meaning: "only_chat" },
    { choice: "himawari", confidence: 99, meaning: "only_chat" },
  ])(
    "[I-261229-x8tf] leaves out what was said to someone else only when sure: $choice $confidence",
    async ({ meaning, ...addressee }) => {
      const service = await startJudgmentService({
        kinds: ["voiceTurn"],
        settings: { timeoutMs: 1_000 },
        answer: ({ system }) =>
          system.startsWith(VOICE_ADDRESSEE_QUESTION.text)
            ? addressee
            : { choice: "only_chat", confidence: 99 },
      });
      services.push(service);
      const turns = new VoiceTurnJudgment(service.judge);
      expect(await turns.meaning({ ...turn, reply: null })).toBe(meaning);
    },
  );

  it.each([
    { name: "refused", answer: null, code: "REFUSED" },
    { name: "cut off", answer: HANGS_UP, code: "UNREACHABLE" },
    { name: "late", answer: undefined, code: "TIMED_OUT" },
    {
      name: "about something else",
      answer: { choice: "explicit", confidence: 99 },
      code: "ANSWER_INVALID",
    },
  ])(
    "says it has no answer instead of guessing when the judge is $name",
    async ({ answer, code }) => {
      const { turns } = await judged(answer);
      const failure = await turns.meaning(turn).catch((error: JudgmentFailure) => error);
      expect(failure).toMatchObject({ name: "JudgmentFailure", code });
    },
  );

  it("says it has no answer when nobody chose a model for this question", async () => {
    const { turns } = await judged({ choice: "only_chat", confidence: 99 }, []);
    await expect(turns.meaning(turn)).rejects.toMatchObject({ code: "NOT_CONFIGURED" });
  });
});
