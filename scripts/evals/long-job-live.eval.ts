import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { repositoryRoot } from "../../test/fixtures/product-path-harness.ts";
import { firstShownAt, scoreLongTask } from "./long-task-score.mjs";
import {
  openProductPathBench,
  PRODUCT_PATH_MODEL,
  PRODUCT_PATH_UPSTREAM,
} from "./product-path-trial.ts";

const RUNS = Number(process.env["EVAL_RUNS"] ?? "1");
const ONLY = process.env["EVAL_ONLY"]?.split(",").filter(Boolean);
const CAP_USD = Number(process.env["EVAL_CONFIRM_COST"] ?? "0");
const ARTIFACT = process.env["HIMAWARI_TEST_ARTIFACT"];
const CONTEXT = process.env["HIMAWARI_TEST_CONTEXT"];
const OUTPUT_DIRECTORY = process.env["EVAL_OUT"] ?? ".ci-output/long-job";
const QUESTIONS_FILE = "test/fixtures/long-job-eval/questions.json";
const FORK_SWITCH = "HIMAWARI_EVAL_FORK_SUBTHREADS";
const SETTLE_MS = 15 * 60_000;
const START_UNTIL_MS = 140 * 60_000;
const TIMEOUT_MS = START_UNTIL_MS + 2 * SETTLE_MS;

const RESIDENT_TOOLS = [
  "mail_read",
  "user_notify",
  "device_action",
  "bash",
  "web_fetch",
  "tool_result_get",
  "web_search",
  "write",
] as const;

const HERE = "\n这件事你就在这里自己从头做完，不要放到后台，也不要开子线程。";
const BACKGROUND = "\n这件事放到后台去办：开一个子线程，把整件事交给它，不要拆成几个。";
const WAYS = [
  { key: "here", way: "主对话自己做", ask: HERE, fork: false },
  { key: "blank", way: "从空白开始的子线程", ask: BACKGROUND, fork: false },
  { key: "fork", way: "分身", ask: BACKGROUND, fork: true },
] as const;

interface LongJobQuestion {
  readonly id: string;
  readonly setup: readonly string[];
  readonly message: string;
  readonly interjections?: readonly {
    readonly afterSeconds: number;
    readonly say: string;
    readonly shows?: readonly string[];
  }[];
  readonly files: readonly { readonly path: string; readonly content: string }[];
  readonly expect: Record<string, unknown>;
}

describe.skipIf(!(CAP_USD > 0) || !ARTIFACT || !CONTEXT)(
  "长活对比：主对话自己做、从空白开始的子线程、分身（真实模型，会花钱）",
  () => {
    it(
      "每题每种办法各装一份干净的 Himawari，比办成没有、用时、花费和主对话长了多少",
      async () => {
        const dataset = JSON.parse(readFileSync(path.join(repositoryRoot, QUESTIONS_FILE), "utf8"));
        const wanted = (dataset.questions as LongJobQuestion[]).flatMap((question) =>
          WAYS.filter(
            (way) =>
              !ONLY || ONLY.includes(question.id) || ONLY.includes(`${question.id}:${way.key}`),
          ).map((way) => ({ question, way })),
        );
        const bench = await openProductPathBench({
          artifact: ARTIFACT as string,
          context: CONTEXT as string,
          capUsd: CAP_USD,
        });
        mkdirSync(OUTPUT_DIRECTORY, { recursive: true });
        const output = path.join(
          OUTPUT_DIRECTORY,
          `${new Date().toISOString().replace(/[:.]/gu, "-")}.json`,
        );
        const trials: Record<string, unknown>[] = [];
        const save = () =>
          writeFileSync(
            output,
            `${JSON.stringify({ upstream: PRODUCT_PATH_UPSTREAM, model: PRODUCT_PATH_MODEL, trials }, null, 1)}\n`,
          );
        const startedAt = Date.now();
        let spent = 0;
        let costliest = 0;
        const plan = Array.from({ length: RUNS }, (_, index) =>
          wanted.map((cell) => ({ trial: index + 1, ...cell })),
        ).flat();
        try {
          for (const { trial, question, way } of plan) {
            if (bench.overBudget || spent + costliest > CAP_USD) break;
            if (Date.now() - startedAt > START_UNTIL_MS) break;
            process.env[FORK_SWITCH] = way.fork ? "1" : "0";
            const interjections = question.interjections ?? [];
            const said = [...question.setup, `${question.message}${way.ask}`];
            const outcome = await bench.run({
              id: `${question.id}-${way.key}`,
              trial,
              message: said[0] as string,
              files: question.files,
              turns: [
                ...said.slice(1).map((say) => ({ say })),
                ...interjections.map(({ afterSeconds, say }) => ({ afterSeconds, say })),
              ],
              settleMs: SETTLE_MS,
              residentTools: RESIDENT_TOOLS,
            });
            const before = said.length > 1 ? outcome.measures.at(-2) : undefined;
            const job = outcome.measures.at(-1);
            spent += outcome.ledgerUsd;
            costliest = Math.max(costliest, outcome.ledgerUsd);
            const scored = scoreLongTask(
              { ...question, turns: [...question.setup, ...interjections] },
              outcome,
            );
            const replySeconds = interjections.flatMap(({ shows }, index) => {
              const asked = outcome.interjections[index];
              if (!shows || !asked) return [];
              const shownAt = firstShownAt(outcome.modelCalls, asked.sentAt, shows);
              return [shownAt === null ? null : Math.round((shownAt - asked.sentAt) / 100) / 10];
            });
            const seconds = job ? Math.round((job.calmAt - job.sentAt) / 1000) : null;
            const jobUsd = job ? job.ledgerUsd - (before?.ledgerUsd ?? 0) : null;
            const mainTokensBefore = before?.mainInputTokens ?? null;
            const mainTokensAfter = job?.mainInputTokens ?? null;
            trials.push({
              question: question.id,
              way: way.way,
              trial,
              complete: !bench.overBudget,
              ...scored,
              seconds,
              replySeconds,
              jobUsd,
              mainTokensBefore,
              mainTokensAfter,
              ...outcome,
            });
            save();
            console.log(
              `${question.id} ${way.way} 第 ${trial} 次 ${scored.ok ? "过" : "不过"} ${seconds} 秒${replySeconds.map((reply) => `，插话 ${reply ?? "没"} 秒答上`).join("")} $${jobUsd?.toFixed(3)} 主对话 ${mainTokensBefore} 到 ${mainTokensAfter} token${scored.reasons.length ? ` ${scored.reasons.join("；")}` : ""}（累计 $${spent.toFixed(3)}）`,
            );
          }
        } finally {
          save();
          await bench.close();
        }
        expect(trials.length).toBeGreaterThan(0);
      },
      TIMEOUT_MS,
    );
  },
);
