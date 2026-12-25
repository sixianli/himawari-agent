import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { EnvHttpProxyAgent, fetch as proxiedFetch } from "undici";
import { describe, expect, it } from "vitest";
import { startModelRelay } from "../../test/integration/tool-use/relay.ts";
import { createEvalBudget } from "./eval-budget.mjs";
import { API_KEY, EVAL_MODEL, EVAL_UPSTREAM } from "./eval-model.ts";
import { runSplitTrial, type SplitProject, type SplitTrial, type Way } from "./split-projects.ts";
import { compareWays, datasetProblems, WAYS } from "./split-projects-score.mjs";

const CAP_USD = Number(process.env["EVAL_CONFIRM_COST"] ?? "0");
const ONLY = process.env["EVAL_ONLY"]?.split(",").filter(Boolean);
const LIMIT_MS = Number(process.env["EVAL_SETTLE_MS"] ?? String(80 * 60_000));
const OUTPUT_DIRECTORY = process.env["EVAL_OUT"] ?? ".ci-output/split-projects";
const DATASET = "test/fixtures/split-projects-eval/projects.json";
const ANSWERS = "split-projects-eval";
const CONTEXT_WINDOW = 1_048_576;
const MAX_TOKENS = 32_768;

describe.skipIf(!(CAP_USD > 0))(
  "拆开做还是一条线做到底：同一个中等项目两种做法各跑一遍（真模型，会花钱）",
  () => {
    it("做完拿藏着的检查试主分支最后一版，比通过率、时间、花费", async () => {
      const dataset = JSON.parse(readFileSync(DATASET, "utf8"));
      expect(datasetProblems(dataset)).toEqual([]);
      const wanted = (dataset.questions as SplitProject[]).flatMap((project) =>
        (WAYS as Way[])
          .map((way) => ({ id: `${project.id}/${way}`, project, way }))
          .filter(({ id }) => !ONLY || ONLY.includes(id) || ONLY.includes(project.id)),
      );
      expect(wanted.length).toBeGreaterThan(0);
      const budget = createEvalBudget({ capUsd: CAP_USD, price: EVAL_MODEL.cost });
      const dispatcher =
        process.env["HTTPS_PROXY"] || process.env["https_proxy"]
          ? new EnvHttpProxyAgent()
          : undefined;
      const trials: (SplitTrial & {
        readonly id: string;
        readonly way: Way;
        readonly spentUsd: number;
      })[] = [];
      mkdirSync(OUTPUT_DIRECTORY, { recursive: true });
      for (const { id, project, way } of wanted) {
        const before = budget.spentUsd;
        const calls = {
          requests: 0,
          input: 0,
          cacheRead: 0,
          output: 0,
          sawAnswers: false,
          sawKey: false,
        };
        const askedAt: string[] = [];
        const answeredAt: string[] = [];
        const relay = await startModelRelay({
          upstream: EVAL_UPSTREAM,
          apiKey: API_KEY,
          budget,
          defaultMaxOutputTokens: MAX_TOKENS,
          fetch: (url, init) =>
            proxiedFetch(url, {
              ...(init as never),
              ...(dispatcher ? { dispatcher } : {}),
            }) as never,
          observe: (body) => {
            askedAt.push(new Date().toISOString());
            calls.sawAnswers ||= body.includes(ANSWERS);
            calls.sawKey ||= body.includes(API_KEY);
          },
          answered: ({ usage }) => {
            answeredAt.push(new Date().toISOString());
            calls.requests += 1;
            calls.input += usage?.input ?? 0;
            calls.cacheRead += usage?.cacheRead ?? 0;
            calls.output += usage?.output ?? 0;
          },
        });
        const name = id.replace("/", "-");
        try {
          const trial = await runSplitTrial({
            project,
            way,
            budgetUsd: CAP_USD,
            limitMs: LIMIT_MS,
            keepIn: path.join(OUTPUT_DIRECTORY, name),
            model: {
              id: EVAL_MODEL.model,
              baseUrl: relay.baseUrl,
              contextWindow: CONTEXT_WINDOW,
              maxTokens: MAX_TOKENS,
              cost: EVAL_MODEL.cost,
            },
          });
          if (calls.sawKey) {
            rmSync(path.join(OUTPUT_DIRECTORY, name), { recursive: true, force: true });
            throw new Error(
              "SPLIT_EVAL_KEY_SEEN 写代码的代理读到了模型钥匙，过程没有留下，要换掉这把钥匙",
            );
          }
          const spentUsd = budget.spentUsd - before;
          trials.push({ id, way, spentUsd, ...trial });
          const passed = trial.checks.filter(({ ok }) => ok).length;
          const { lines, notStarted, sentBack, mergesApproved, mainRed, mainCommits } = trial;
          const said = trial.saidDone ? "说做完了" : "没做完";
          console.log(
            `${id} ${relay.refusedOverBudget ? "到上限没做完" : said} 藏着的检查 ${passed}/${trial.checks.length} ${trial.minutes.toFixed(1)} 分钟 $${spentUsd.toFixed(3)} ${JSON.stringify({ ...calls, lines: lines.length, notStarted, sentBack, mergesApproved, mainRed, mainCommits })}`,
          );
          for (const { id: check, ok, printed, complained } of trial.checks)
            if (!ok) console.log(`  没过 ${check} ${JSON.stringify({ printed, complained })}`);
          writeFileSync(
            path.join(OUTPUT_DIRECTORY, `${name}.json`),
            `${JSON.stringify({ upstream: EVAL_UPSTREAM, model: EVAL_MODEL.model, id, way, spentUsd, calls, askedAt, answeredAt, overBudget: relay.refusedOverBudget?.message ?? null, ...trial }, null, 1)}\n`,
          );
          expect(calls.sawAnswers, "写代码的代理翻到了藏着的检查，这次成绩作废").toBe(false);
        } finally {
          await relay.close();
        }
        if (relay.refusedOverBudget) break;
      }
      console.log(JSON.stringify(compareWays(trials), null, 1));
      expect(trials.length, "没有考完").toBe(wanted.length);
    });
  },
);
