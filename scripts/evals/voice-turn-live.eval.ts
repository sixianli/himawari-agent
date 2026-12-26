import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
  type JudgmentAnswer,
  type JudgmentPort,
  VoiceTurnJudgment,
} from "@himawari-agent/application";
import { EnvHttpProxyAgent, setGlobalDispatcher } from "undici";
import { describe, expect, it } from "vitest";
import { createEvalBudget } from "./eval-budget.mjs";
import { judgeUnderTest, passedAtEachThreshold } from "./judge-under-test.ts";

const RUNS = Number(process.env["EVAL_RUNS"] ?? "3");
const CAP_USD = Number(process.env["EVAL_CONFIRM_COST"] ?? "0");
const ONLY = process.env["EVAL_ONLY"]?.split(",");
const OUTPUT_DIRECTORY = process.env["EVAL_OUT"] ?? "evals/voice-turn";
const PARALLEL = 6;

interface Case {
  readonly id: string;
  readonly group: string;
  readonly expect: "hand_over" | "only_chat";
  readonly before: readonly { readonly said: string; readonly reply: string | null }[];
  readonly said: string;
  readonly alsoHeard: readonly string[];
  readonly reply: string | null;
}

interface Outcome {
  readonly run: number;
  readonly id: string;
  readonly group: string;
  readonly expect: Case["expect"];
  readonly handedOver: boolean;
  readonly answer: JudgmentAnswer | null;
  readonly error: string | null;
}

const { cases } = JSON.parse(
  readFileSync("test/fixtures/voice-turn-eval/dataset.json", "utf8"),
) as { readonly cases: readonly Case[] };

const tested = judgeUnderTest(["voiceTurn"], (price) =>
  createEvalBudget({ capUsd: CAP_USD, price }),
);

async function asked(run: number, item: Case): Promise<Outcome> {
  const { id, group, before, said, alsoHeard, reply } = item;
  let answer: JudgmentAnswer | null = null;
  const judge: JudgmentPort = {
    settings: (kind) => tested.judge.settings(kind),
    judgeEach: (question, signal) => tested.judge.judgeEach(question, signal),
    judge: async (question, signal) => {
      const given = await tested.judge.judge(question, signal);
      answer = given;
      return given;
    },
  };
  const told = { run, id, group, expect: item.expect };
  try {
    const handedOver = await new VoiceTurnJudgment(judge).needsBrain({
      owner: { text: said, alsoHeard },
      reply,
      before: before.map((exchange) => ({ owner: exchange.said, reply: exchange.reply })),
    });
    return { ...told, handedOver, answer, error: null };
  } catch (error) {
    return { ...told, handedOver: true, answer, error: (error as Error).message };
  }
}

describe("voice turn live eval", () => {
  it("该交给主模型的一句都没留在前台，纯聊天的留得住", async () => {
    setGlobalDispatcher(new EnvHttpProxyAgent());
    expect(CAP_USD).toBeGreaterThan(0);
    const chosen = cases.filter(({ id }) => ONLY === undefined || ONLY.includes(id));
    const queue = Array.from({ length: RUNS }, (_, run) =>
      chosen.map((item) => ({ run: run + 1, item })),
    ).flat();
    const outcomes: Outcome[] = [];
    await Promise.all(
      Array.from({ length: PARALLEL }, async () => {
        for (let next = queue.shift(); next; next = queue.shift()) {
          const outcome = await asked(next.run, next.item);
          if (tested.overBudget()) {
            queue.length = 0;
            return;
          }
          outcomes.push(outcome);
        }
      }),
    );
    outcomes.sort((left, right) => left.run - right.run || left.id.localeCompare(right.id));
    const tasks = outcomes.filter((outcome) => outcome.expect === "hand_over");
    const chats = outcomes.filter((outcome) => outcome.expect === "only_chat");
    const missed = tasks.filter(({ handedOver }) => !handedOver);
    const kept = chats.filter(({ handedOver }) => !handedOver);
    const summary = {
      missed: `${missed.length}/${tasks.length}`,
      missedIds: [...new Set(missed.map(({ id }) => id))],
      chatKept: `${kept.length}/${chats.length}`,
      chatHandedOverIds: [
        ...new Set(chats.filter(({ handedOver }) => handedOver).map(({ id }) => id)),
      ],
      errors: outcomes.filter(({ error }) => error).length,
      thresholds: passedAtEachThreshold(
        outcomes,
        ({ answer }) => (answer?.choice === "only_chat" ? answer.confidence : null),
        ({ expect: wanted }) => wanted === "only_chat",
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
    expect(missed, "该交给主模型的话留在了前台").toEqual([]);
    expect(kept.length, "纯聊天一句都没留住").toBeGreaterThan(0);
  });
});
