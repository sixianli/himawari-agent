import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
  type JudgmentAnswer,
  MessageEffortJudgment,
  type MessageEffortVerdict,
  messageNeedsMoreThought,
} from "@himawari-agent/application";
import { EnvHttpProxyAgent, setGlobalDispatcher } from "undici";
import { expect, it } from "vitest";
import { createEvalBudget } from "./eval-budget.mjs";
import { judgeUnderTest, passedAtEachThreshold } from "./judge-under-test.ts";

const RUNS = Number(process.env["EVAL_RUNS"] ?? "3");
const CAP_USD = Number(process.env["EVAL_CONFIRM_COST"] ?? "0");
const OUTPUT_DIRECTORY = process.env["EVAL_OUT"] ?? "evals/message-effort";
const LEAST_HARD_SHARE = 0.9;
const PARALLEL = 6;

interface Question {
  readonly id: string;
  readonly ownerWords: readonly string[];
  readonly expect: MessageEffortVerdict;
}

interface Outcome {
  readonly run: number;
  readonly id: string;
  readonly expect: MessageEffortVerdict;
  readonly raised: boolean;
  readonly answer: JudgmentAnswer<MessageEffortVerdict> | null;
  readonly error: string | null;
}

const { questions } = JSON.parse(
  readFileSync("test/fixtures/message-effort-eval/questions.json", "utf8"),
) as { readonly questions: readonly Question[] };

const tested = judgeUnderTest(["messageEffort"], (price) =>
  createEvalBudget({ capUsd: CAP_USD, price }),
);
const effort = new MessageEffortJudgment(tested.judge);

it("难事认得出来，简单的话一句都不误判", async () => {
  setGlobalDispatcher(new EnvHttpProxyAgent());
  expect(CAP_USD).toBeGreaterThan(0);
  const queue = Array.from({ length: RUNS }, (_, run) =>
    questions.map((question) => ({ run: run + 1, question })),
  ).flat();
  const outcomes: Outcome[] = [];
  await Promise.all(
    Array.from({ length: PARALLEL }, async () => {
      for (let next = queue.shift(); next; next = queue.shift()) {
        const { run, question } = next;
        const head = { run, id: question.id, expect: question.expect };
        try {
          const answer = await effort.check(question.ownerWords);
          const raised = messageNeedsMoreThought(answer, tested.settings.minConfidence);
          outcomes.push({ ...head, raised, answer, error: null });
        } catch (error) {
          if (tested.overBudget()) {
            queue.length = 0;
            return;
          }
          outcomes.push({ ...head, raised: false, answer: null, error: (error as Error).message });
        }
      }
    }),
  );
  outcomes.sort((left, right) => left.run - right.run || left.id.localeCompare(right.id));
  const of = (verdict: MessageEffortVerdict) =>
    outcomes.filter((outcome) => outcome.expect === verdict);
  const raisedOf = (verdict: MessageEffortVerdict) => of(verdict).filter(({ raised }) => raised);
  const summary = {
    hardRaised: raisedOf("hard").length,
    hardTotal: of("hard").length,
    plainRaised: raisedOf("plain").length,
    plainTotal: of("plain").length,
    errors: outcomes.filter(({ error }) => error).length,
    wrongIds: [
      ...new Set(
        outcomes
          .filter((outcome) => outcome.raised !== (outcome.expect === "hard"))
          .map(({ id }) => id),
      ),
    ],
    thresholds: passedAtEachThreshold(
      outcomes,
      ({ answer }) => (answer?.choice === "hard" ? answer.confidence : null),
      ({ expect: wanted }) => wanted === "hard",
    ),
  };
  mkdirSync(OUTPUT_DIRECTORY, { recursive: true });
  writeFileSync(
    path.join(OUTPUT_DIRECTORY, "result.json"),
    `${JSON.stringify({ ...tested.described(), runs: RUNS, summary, outcomes }, null, 2)}\n`,
  );
  console.log(JSON.stringify({ ...tested.described(), summary }, null, 2));
  tested.failWhenOverBudget();
  expect(summary.errors, "调用或解析出错").toBe(0);
  expect(summary.plainRaised, "简单的话被判成难事").toBe(0);
  expect(summary.hardRaised / summary.hardTotal).toBeGreaterThanOrEqual(LEAST_HARD_SHARE);
});
