import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
  askWhichJobIsMeant,
  type JudgmentAnswer,
  jobThatIsMeant,
  jobThatIsUrged,
  type SaidWhileWorking,
} from "@himawari-agent/application";
import { EnvHttpProxyAgent, setGlobalDispatcher } from "undici";
import { describe, expect, it } from "vitest";
import { createEvalBudget } from "./eval-budget.mjs";
import { judgeUnderTest, passedAtEachThreshold } from "./judge-under-test.ts";
import { questionSha256, RESULT_SCHEMA } from "./suites.mjs";

const RUNS = Math.max(1, Number(process.env["EVAL_RUNS"] ?? "3"));
const CAP_USD = Number(process.env["EVAL_CONFIRM_COST"] ?? "0");
const ONLY = process.env["EVAL_ONLY"]?.split(",");
const OUTPUT_DIRECTORY = process.env["EVAL_OUT"] ?? "evals/said-while-working-check";
const PARALLEL = 6;
const MIN_CONFIDENCE = Number(process.env["EVAL_MIN_CONFIDENCE"] ?? "900");

interface Case {
  readonly id: string;
  readonly expect: string;
  readonly question: SaidWhileWorking;
}

interface Outcome {
  readonly id: string;
  readonly run: number;
  readonly expect: Case["expect"];
  readonly meant: string | null;
  readonly urged: string | null;
  readonly answer: JudgmentAnswer | null;
  readonly error: string | null;
}

const { cases } = JSON.parse(
  readFileSync("test/fixtures/said-while-working-eval/dataset.json", "utf8"),
) as { cases: Case[] };

const tested = judgeUnderTest(["saidWhileWorking"], (price) =>
  createEvalBudget({ capUsd: CAP_USD, price }),
);

const HEARD_AT_LEAST = 0.9;
const URGES_AT_LEAST = 0.9;
const STILL = "still_";
const changes = ({ expect: wanted }: Pick<Outcome, "expect">) => wanted.startsWith("job_");
const urges = ({ expect: wanted }: Pick<Outcome, "expect">) => wanted.startsWith(STILL);
const right = ({ meant, urged, expect: wanted }: Outcome) =>
  (meant ?? (urged === null ? "separate" : `${STILL}${urged}`)) === wanted;

describe("said while working live eval", () => {
  it("改手上这件的、催手上这件的大多认得出，另一件事一次都不当成这两种", async () => {
    setGlobalDispatcher(new EnvHttpProxyAgent());
    expect(CAP_USD).toBeGreaterThan(0);
    expect(tested.settings.minConfidence, "生产的把握线比考试松").toBeGreaterThanOrEqual(
      MIN_CONFIDENCE,
    );
    const chosen = ONLY
      ? ONLY.map((id) => {
          const item = cases.find((known) => known.id === id);
          if (!item) throw new Error(`EVAL_QUESTION_UNKNOWN ${id}`);
          return item;
        })
      : cases;
    const queue = Array.from({ length: RUNS }, (_, run) =>
      chosen.map((item) => ({ run: run + 1, item })),
    ).flat();
    const outcomes: Outcome[] = [];
    await Promise.all(
      Array.from({ length: PARALLEL }, async () => {
        for (let next = queue.shift(); next; next = queue.shift()) {
          const { run, item } = next;
          const head = { id: item.id, run, expect: item.expect };
          try {
            const answer = await askWhichJobIsMeant(tested.judge, item.question);
            const meant = jobThatIsMeant(answer, MIN_CONFIDENCE);
            const urged = jobThatIsUrged(answer, MIN_CONFIDENCE);
            outcomes.push({ ...head, meant, urged, answer, error: null });
          } catch (error) {
            if (tested.overBudget()) {
              queue.length = 0;
              return;
            }
            const { message } = error as Error;
            outcomes.push({ ...head, meant: null, urged: null, answer: null, error: message });
          }
        }
      }),
    );
    outcomes.sort((left, other) => left.run - other.run || left.id.localeCompare(other.id));
    const changed = outcomes.filter(changes);
    const heard = changed.filter(right);
    const urging = outcomes.filter(urges);
    const recognised = urging.filter(right);
    const summary = {
      wronglyInterrupted: outcomes.filter(
        ({ meant, ...outcome }) => meant && !right({ meant, ...outcome }),
      ),
      wronglyTakenAsUrging: outcomes.filter((outcome) => outcome.urged && !right(outcome)),
      heard: `${heard.length}/${changed.length}`,
      leftToTheMainModel: changed.filter((outcome) => !right(outcome)),
      urges: `${recognised.length}/${urging.length}`,
      urgesAnsweredApart: urging.filter((outcome) => !right(outcome)),
      errors: outcomes.filter(({ error }) => error).length,
      thresholds: passedAtEachThreshold(
        outcomes,
        ({ answer }) => (answer?.choice.startsWith("job_") ? answer.confidence : null),
        (outcome) =>
          changes(outcome) && (outcome.answer?.choice ?? outcome.expect) === outcome.expect,
      ),
    };
    mkdirSync(OUTPUT_DIRECTORY, { recursive: true });
    writeFileSync(
      path.join(OUTPUT_DIRECTORY, "result.json"),
      `${JSON.stringify({ ...tested.described(), runs: RUNS, summary, outcomes }, null, 2)}\n`,
    );
    if (process.env["EVAL_RESULT"])
      writeFileSync(
        process.env["EVAL_RESULT"],
        `${JSON.stringify({
          schema: RESULT_SCHEMA,
          metric: {
            name: "pass_rate",
            value: outcomes.filter(right).length / outcomes.length,
            higherIsBetter: true,
          },
          questions: chosen.map((item) => ({
            id: item.id,
            sha256: questionSha256(item),
            ok: outcomes.filter(({ id }) => id === item.id).every(right),
          })),
        })}\n`,
      );
    console.log(JSON.stringify({ ...tested.described(), summary }, null, 2));
    tested.failWhenOverBudget();
    expect(summary.wronglyInterrupted, "把手上的事改错了").toEqual([]);
    expect(summary.errors, "调用或解析出错").toBe(0);
    expect(summary.wronglyTakenAsUrging, "把真要求、真问题当成催，会没人答").toEqual([]);
    expect(heard.length / Math.max(1, changed.length), "该当场听的漏掉太多").toBeGreaterThanOrEqual(
      ONLY && changed.length === 0 ? 0 : HEARD_AT_LEAST,
    );
    expect(
      recognised.length / Math.max(1, urging.length),
      "催的话认不出，照旧各答一遍",
    ).toBeGreaterThanOrEqual(ONLY && urging.length === 0 ? 0 : URGES_AT_LEAST);
  });
});
