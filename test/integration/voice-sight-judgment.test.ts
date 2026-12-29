import { VoiceSightJudgment, type VoiceSightQuestion } from "@himawari-agent/application";
import { VOICE_SIGHT_QUESTION } from "@himawari-agent/prompt-catalog";
import { afterEach, describe, expect, it } from "vitest";
import { type JudgmentService, startJudgmentService } from "../fixtures/judgment-service.js";

const MINIMUM = 700;
const QUESTION: VoiceSightQuestion = {
  owner: { text: "这个阀门先拧哪边", alsoHeard: ["这个法门先拧哪边"] },
  before: [{ owner: "水龙头漏水", reply: "我看看。" }],
};
const forever = () => new AbortController().signal;

let service: JudgmentService | undefined;
afterEach(async () => {
  await service?.close();
  service = undefined;
});

async function judged(answer: unknown): Promise<VoiceSightJudgment> {
  service = await startJudgmentService({ kinds: ["voiceSight"], answer: () => answer });
  return new VoiceSightJudgment(service.judge, MINIMUM);
}

describe("[ADR-0401-D5] who should look at the picture for a sentence", () => {
  it("is asked with both transcripts and the sentences before it, and nothing else", async () => {
    const judgment = await judged({ choice: "one_look", confidence: 95 });
    await judgment.kindOf(QUESTION, forever());
    expect(service?.asked).toHaveLength(1);
    expect(service?.asked[0]?.system.startsWith(VOICE_SIGHT_QUESTION.text)).toBe(true);
    expect(service?.asked[0]?.data).toEqual({
      before: [{ said: "水龙头漏水", reply: "我看看。" }],
      said: "这个阀门先拧哪边",
      alsoHeard: ["这个法门先拧哪边"],
    });
  });

  it("is told that what a stranger without the internet cannot answer from the picture has to be looked up", async () => {
    const judgment = await judged({ choice: "needs_work", confidence: 95 });
    const owner = { text: "上回医生说我不能碰的就是这个吧", alsoHeard: [] };
    expect(await judgment.kindOf({ ...QUESTION, owner }, forever())).toBe("act");
    expect(service?.asked[0]?.system).toContain(
      "不认识用户也不能上网的人，只拿着这张画面，答得准吗",
    );
    expect(service?.asked[0]?.system).toContain("答不准就是要查");
  });

  it("does not send a password that was said out loud", async () => {
    const judgment = await judged({ choice: "one_look", confidence: 95 });
    const owner = { text: "我的银行卡密码是 Qz7mWx42Lp，这上面写的什么", alsoHeard: [] };
    await judgment.kindOf({ ...QUESTION, owner }, forever());
    expect(JSON.stringify(service?.asked)).toContain("这上面写的什么");
    expect(JSON.stringify(service?.asked)).not.toContain("Qz7mWx42Lp");
  });

  it.each([
    ["one_look", "glance"],
    ["needs_thought", "think"],
    ["needs_work", "act"],
    ["just_talk", "elsewhere"],
  ])("reads a sure %s as %s", async (choice, kind) => {
    const judgment = await judged({ choice, confidence: 90 });
    expect(await judgment.kindOf(QUESTION, forever())).toBe(kind);
  });

  it("[ADR-0401-D6] lets the main model look when the judge is not sure", async () => {
    const judgment = await judged({ choice: "one_look", confidence: 60 });
    expect(await judgment.kindOf(QUESTION, forever())).toBe("think");
  });

  it("fails instead of guessing when refused, answered with something else, or the call is over", async () => {
    await expect((await judged(null)).kindOf(QUESTION, forever())).rejects.toMatchObject({
      code: "REFUSED",
    });
    await service?.close();
    await expect(
      (await judged({ choice: "both", confidence: 90 })).kindOf(QUESTION, forever()),
    ).rejects.toMatchObject({ code: "ANSWER_INVALID" });
    await service?.close();
    const over = await judged({ choice: "one_look", confidence: 90 });
    await expect(over.kindOf(QUESTION, AbortSignal.abort())).rejects.toMatchObject({
      code: "CANCELLED",
    });
  });
});
