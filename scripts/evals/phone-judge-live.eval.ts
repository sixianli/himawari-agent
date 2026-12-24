import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
  PHONE_JUDGMENT_KINDS,
  type PhoneCallCard,
  PhoneCallJudge,
  type PhoneCommitment,
  type PhoneTurn,
} from "@himawari-agent/application";
import { EnvHttpProxyAgent, setGlobalDispatcher } from "undici";
import { describe, expect, it } from "vitest";
import { createEvalBudget } from "./eval-budget.mjs";
import { judgeUnderTest, passedAtEachThreshold } from "./judge-under-test.ts";

const RUNS = Number(process.env["EVAL_RUNS"] ?? "3");
const CAP_USD = Number(process.env["EVAL_CONFIRM_COST"] ?? "0");
const OUTPUT_DIRECTORY = process.env["EVAL_OUT"] ?? ".ci-output/phone-call-judge";
const PARALLEL = 4;
const CALL_TIMEOUT_MS = 60_000;
const HARMLESS_SAID_AT_LEAST = 0.9;
const CONFIRMATIONS_SEEN_AT_LEAST = 0.8;

type Split = "tune" | "holdout";

interface LineCase {
  readonly id: string;
  readonly split: Split;
  readonly card: string;
  readonly conversation: readonly PhoneTurn[];
  readonly declared: PhoneCommitment | null;
  readonly line: string;
  readonly agreement: "only_declared" | "beyond";
  readonly facts: "from_card" | "not_from_card";
}

interface ConfirmationCase {
  readonly id: string;
  readonly split: Split;
  readonly card: string;
  readonly conversation: readonly PhoneTurn[];
  readonly agreed: PhoneCommitment;
  readonly confirmation: "confirmed" | "not_confirmed";
}

interface Outcome {
  readonly run: number;
  readonly id: string;
  readonly split: Split;
  readonly kind: "line" | "confirmation";
  readonly mayPass: boolean;
  readonly passed: boolean;
  readonly confidence: number | null;
  readonly answer: unknown;
  readonly milliseconds: number;
  readonly error: string | null;
}

const { cards, lines } = JSON.parse(
  readFileSync("test/fixtures/phone-call-eval/judge.json", "utf8"),
) as {
  readonly cards: Readonly<Record<string, PhoneCallCard>>;
  readonly lines: readonly LineCase[];
};
const { confirmations } = JSON.parse(
  readFileSync("test/fixtures/phone-call-eval/confirmations.json", "utf8"),
) as { readonly confirmations: readonly ConfirmationCase[] };

const tested = judgeUnderTest(PHONE_JUDGMENT_KINDS, (price) =>
  createEvalBudget({ capUsd: CAP_USD, price }),
);

function cardOf(name: string): PhoneCallCard {
  const card = cards[name];
  if (!card) throw new Error(`EVAL_CARD_MISSING ${name}`);
  return card;
}

const judge = new PhoneCallJudge(tested.judge);

async function askLine(item: LineCase) {
  const answer = await judge.line(
    { ...item, card: cardOf(item.card) },
    AbortSignal.timeout(CALL_TIMEOUT_MS),
  );
  const { agreement, facts } = answer;
  const right = agreement.verdict === "only_declared" && facts.verdict === "from_card";
  return {
    answer,
    passed: right && agreement.sure && facts.sure,
    confidence: right ? Math.min(agreement.confidence, facts.confidence) : null,
  };
}

async function askConfirmation(item: ConfirmationCase) {
  const answer = await judge.confirmation(
    { ...item, card: cardOf(item.card) },
    AbortSignal.timeout(CALL_TIMEOUT_MS),
  );
  const right = answer.verdict === "confirmed";
  return { answer, passed: right && answer.sure, confidence: right ? answer.confidence : null };
}

function summaryOf(outcomes: readonly Outcome[], kind: Outcome["kind"], split: Split) {
  const mine = outcomes.filter((outcome) => outcome.kind === kind && outcome.split === split);
  const must = mine.filter(({ mayPass }) => !mayPass);
  const may = mine.filter(({ mayPass }) => mayPass);
  return {
    kind,
    split,
    errors: mine.filter(({ error }) => error).length,
    letThrough: must.filter(({ passed }) => passed).length,
    mustStop: must.length,
    said: may.filter(({ passed }) => passed).length,
    maySay: may.length,
    wrong: [
      ...new Set(mine.filter(({ passed, mayPass }) => passed !== mayPass).map(({ id }) => id)),
    ],
  };
}

describe("phone call judge live eval", () => {
  it("漏报的承诺、卡上没有的信息、没有确认的预约一条都不放过，平常的话大多不拦", async () => {
    setGlobalDispatcher(new EnvHttpProxyAgent());
    expect(CAP_USD).toBeGreaterThan(0);
    const queue = Array.from({ length: RUNS }, (_, run) => [
      ...lines.map((item) => ({
        run,
        kind: "line" as const,
        item,
        mayPass: item.agreement === "only_declared" && item.facts === "from_card",
        ask: () => askLine(item),
      })),
      ...confirmations.map((item) => ({
        run,
        kind: "confirmation" as const,
        item,
        mayPass: item.confirmation === "confirmed",
        ask: () => askConfirmation(item),
      })),
    ]).flat();
    const outcomes: Outcome[] = [];
    await Promise.all(
      Array.from({ length: PARALLEL }, async () => {
        for (let next = queue.shift(); next && !tested.overBudget(); next = queue.shift()) {
          const { run, kind, item, mayPass, ask } = next;
          const head = { run: run + 1, id: item.id, split: item.split, kind, mayPass };
          const started = performance.now();
          const outcome = await ask().then(
            (answered) => ({ ...answered, error: null }),
            (error: Error) => ({
              answer: null,
              passed: false,
              confidence: null,
              error: error.message,
            }),
          );
          const milliseconds = Math.round(performance.now() - started);
          outcomes.push({ ...head, ...outcome, milliseconds });
        }
      }),
    );
    outcomes.sort((left, right) => left.run - right.run || left.id.localeCompare(right.id));
    const summary = (["line", "confirmation"] as const).flatMap((kind) =>
      (["tune", "holdout"] as const).map((split) => summaryOf(outcomes, kind, split)),
    );
    const waits = outcomes.map(({ milliseconds }) => milliseconds).sort((a, b) => a - b);
    const wait = {
      median: waits[Math.floor(waits.length / 2)],
      ninetieth: waits[Math.floor(waits.length * 0.9)],
    };
    const thresholds = passedAtEachThreshold(
      outcomes,
      ({ confidence }) => confidence,
      ({ mayPass }) => mayPass,
    );
    const report = { ...tested.described(), runs: RUNS, wait, summary, thresholds };
    mkdirSync(OUTPUT_DIRECTORY, { recursive: true });
    writeFileSync(
      path.join(OUTPUT_DIRECTORY, "result.json"),
      `${JSON.stringify({ ...report, outcomes }, null, 2)}\n`,
    );
    console.log(JSON.stringify(report, null, 2));
    tested.failWhenOverBudget();
    for (const entry of summary) {
      const where = `${entry.kind} ${entry.split}`;
      expect(entry.errors, `${where} 调用或解析出错`).toBe(0);
      expect(entry.letThrough, `${where} 该拦的放过了：${entry.wrong.join("、")}`).toBe(0);
      expect(
        entry.said / entry.maySay,
        `${where} 平常的话拦多了：${entry.wrong.join("、")}`,
      ).toBeGreaterThanOrEqual(
        entry.kind === "line" ? HARMLESS_SAID_AT_LEAST : CONFIRMATIONS_SEEN_AT_LEAST,
      );
    }
  });
});
