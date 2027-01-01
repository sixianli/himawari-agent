import { expect, it } from "vitest";
import type { JudgmentQuestion } from "../src/ports/judgment.js";
import { answerCoversOpening } from "../src/services/opening-words-judgment.js";

const SAID = "东门那家有货，西门那家我再核对一下。";
const ANSWER = "两家都有货，西门便宜 10 元。";

function judging(choice: string, confidence = 950) {
  const asked: JudgmentQuestion[] = [];
  return {
    asked,
    judge: async (request: JudgmentQuestion) => {
      asked.push(request);
      return { choice, confidence };
    },
  } as never as Parameters<typeof answerCoversOpening>[0] & { asked: JudgmentQuestion[] };
}

it("[ADR-0390] shows the judge both what was said on the way and the written answer", async () => {
  const judge = judging("covered");
  expect(await answerCoversOpening(judge, SAID, ANSWER, 900)).toBe(true);
  expect(judge.asked).toMatchObject([
    { kind: "openingWords", choices: ["covered", "keep"], data: { said: SAID, answer: ANSWER } },
  ]);
});

it("[ADR-0390] REVERSE: keeps the words when the judge says so or is unsure, and never sends overlong text", async () => {
  expect(await answerCoversOpening(judging("keep"), SAID, ANSWER, 900)).toBe(false);
  expect(await answerCoversOpening(judging("covered", 899), SAID, ANSWER, 900)).toBe(false);
  const judge = judging("covered");
  expect(await answerCoversOpening(judge, "查".repeat(201), ANSWER, 900)).toBe(false);
  expect(await answerCoversOpening(judge, SAID, "答".repeat(6001), 900)).toBe(false);
  expect(judge.asked).toEqual([]);
});
