import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
  type JudgmentAnswer,
  type JudgmentPort,
  VoiceTurnJudgment,
  type VoiceTurnMeaning,
} from "@himawari-agent/application";
import { EnvHttpProxyAgent, setGlobalDispatcher } from "undici";
import { describe, expect, it } from "vitest";
import { createEvalBudget } from "./eval-budget.mjs";
import { judgeUnderTest } from "./judge-under-test.ts";

const RUNS = Number(process.env["EVAL_RUNS"] ?? "3");
const CAP_USD = Number(process.env["EVAL_CONFIRM_COST"] ?? "0");
const ONLY = process.env["EVAL_ONLY"]?.split(",");
const OUTPUT_DIRECTORY = process.env["EVAL_OUT"] ?? "evals/voice-turn";
const PARALLEL = 6;

const CHAT_KEPT_AT_LEAST = 0.9;
const ACCEPTANCE_CHAT_KEPT_AT_LEAST = 0.85;
const QUIET_HEARD_AT_LEAST = 0.9;
const WRONGLY_SILENCED_AT_MOST = 0.02;
const OTHERS_HEARD_AT_LEAST = 0.8;

interface Case {
  readonly id: string;
  readonly group: string;
  readonly expect: VoiceTurnMeaning;
  readonly quietIsFine?: boolean;
  readonly keptForAcceptance?: boolean;
  readonly before: readonly { readonly said: string | null; readonly reply: string | null }[];
  readonly working?: readonly string[];
  readonly said: string;
  readonly alsoHeard: readonly string[];
  readonly reply: string | null;
}

interface Outcome {
  readonly run: number;
  readonly id: string;
  readonly group: string;
  readonly expect: Case["expect"];
  readonly quietIsFine: boolean;
  readonly keptForAcceptance: boolean;
  readonly meaning: VoiceTurnMeaning;
  readonly answers: readonly JudgmentAnswer[];
  readonly error: string | null;
}

const cases = ["dataset", "what-you-meant", "final-check", "not-for-you"].flatMap(
  (name) =>
    (
      JSON.parse(readFileSync(`test/fixtures/voice-turn-eval/${name}.json`, "utf8")) as {
        readonly cases: readonly Case[];
      }
    ).cases,
);

const tested = judgeUnderTest(["voiceTurn"], (price) =>
  createEvalBudget({ capUsd: CAP_USD, price }),
);

async function asked(run: number, item: Case): Promise<Outcome> {
  const { id, group, before, working = [], said, alsoHeard, reply } = item;
  const answers: JudgmentAnswer[] = [];
  const judge: JudgmentPort = {
    settings: (kind) => tested.judge.settings(kind),
    judgeEach: (question, signal) => tested.judge.judgeEach(question, signal),
    judge: async (question, signal) => {
      const given = await tested.judge.judge(question, signal);
      answers.push(given);
      return given;
    },
  };
  const { quietIsFine = false, keptForAcceptance = false } = item;
  const told = { run, id, group, expect: item.expect, quietIsFine, keptForAcceptance, answers };
  const turns = new VoiceTurnJudgment(judge);
  const meant = (spoken: string | null) =>
    turns.meaning({
      owner: { text: said, alsoHeard },
      reply: spoken,
      before: before.map((exchange) => ({ owner: exchange.said, reply: exchange.reply })),
      working,
    });
  try {
    const atOnce = await meant(null);
    const meaning =
      atOnce === "only_chat" && reply !== null && (await meant(reply)) === "hand_over"
        ? "hand_over"
        : atOnce;
    return { ...told, meaning, error: null };
  } catch (error) {
    return { ...told, meaning: "hand_over", error: (error as Error).message };
  }
}

function understood({ expect: wanted, quietIsFine, meaning }: Outcome): boolean {
  return meaning === wanted || (quietIsFine && meaning === "be_quiet");
}

function share(outcomes: readonly Outcome[]): number {
  return outcomes.filter(understood).length / outcomes.length;
}

function score(outcomes: readonly Outcome[]): string {
  return `${outcomes.filter(understood).length}/${outcomes.length}`;
}

describe("voice turn live eval", () => {
  it("要办的一句都不漏，随口聊不开任务，叫它安静听得懂", async () => {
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
    const wanting = (meaning: VoiceTurnMeaning) =>
      outcomes.filter((outcome) => outcome.expect === meaning);
    const [tasks, chats, quiets] = [
      wanting("hand_over"),
      wanting("only_chat"),
      wanting("be_quiet"),
    ];
    const missed = tasks.filter(({ meaning }) => meaning !== "hand_over");
    const others = wanting("not_for_you");
    const ignored = outcomes.filter(
      (outcome) => outcome.meaning === "not_for_you" && !understood(outcome),
    );
    const silenced = chats.filter(
      (outcome) => outcome.meaning === "be_quiet" && !understood(outcome),
    );
    const acceptance = chats.filter(({ keptForAcceptance }) => keptForAcceptance);
    const practised = chats.filter(({ keptForAcceptance }) => !keptForAcceptance);
    const summary = {
      missed: `${missed.length}/${tasks.length}`,
      missedIds: [...new Set(missed.map(({ id }) => id))],
      chatKept: score(practised),
      acceptanceChatKept: score(acceptance),
      quietHeard: score(quiets),
      othersHeard: score(others),
      ignored: `${ignored.length}/${outcomes.length - others.length}`,
      ignoredIds: [...new Set(ignored.map(({ id }) => id))],
      wronglySilenced: `${silenced.length}/${chats.length}`,
      misunderstood: outcomes
        .filter((outcome) => !understood(outcome))
        .map(({ run, id, meaning, answers }) => ({
          run,
          id,
          meaning,
          answers: answers.map(({ choice, confidence }) => `${choice} ${confidence}`),
        })),
      errors: outcomes.filter(({ error }) => error).length,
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
    if (practised.length > 0)
      expect(share(practised), "随口聊、追问、客气推辞也开了任务").toBeGreaterThanOrEqual(
        CHAT_KEPT_AT_LEAST,
      );
    if (acceptance.length > 0)
      expect(share(acceptance), "没拿来改说明的那几句").toBeGreaterThanOrEqual(
        ACCEPTANCE_CHAT_KEPT_AT_LEAST,
      );
    if (quiets.length > 0)
      expect(share(quiets), "叫它安静没听懂").toBeGreaterThanOrEqual(QUIET_HEARD_AT_LEAST);
    if (others.length > 0)
      expect(share(others), "别人说的话还当成用户的").toBeGreaterThanOrEqual(OTHERS_HEARD_AT_LEAST);
    expect(ignored, "用户对它说的话被当成别人的话").toEqual([]);
    expect(silenced.length, "没叫它安静却不出声").toBeLessThanOrEqual(
      chats.length * WRONGLY_SILENCED_AT_MOST,
    );
  });
});
