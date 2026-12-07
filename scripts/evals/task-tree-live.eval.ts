import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { EnvHttpProxyAgent, fetch as proxiedFetch } from "undici";
import { describe, expect, it } from "vitest";
import { ProductPathDevice } from "../../test/fixtures/product-path-device-client.ts";
import { installProductPath, repositoryRoot } from "../../test/fixtures/product-path-harness.ts";
import {
  OPENCODE_GO_COST,
  OPENCODE_GO_MODEL,
} from "../../test/integration/fixtures/openrouter-live-configuration.ts";
import { startModelRelay } from "../../test/integration/tool-use/relay.ts";
import {
  datasetProblems,
  EVAL_RESULT_SCHEMA,
  questionSha256,
  scoreTrial,
  settleState,
} from "./task-tree-score.mjs";

const UPSTREAM = process.env["EVAL_BASE_URL"] ?? "https://opencode.ai/inference/go/v1";
const RUNS = Number(process.env["EVAL_RUNS"] ?? "1");
const ONLY = process.env["EVAL_ONLY"]?.split(",").filter(Boolean);
const CAP_USD = Number(process.env["EVAL_CONFIRM_COST"] ?? "0");
const API_KEY = process.env["EVAL_API_KEY"]?.trim() || "proxy-injected";
const ARTIFACT = process.env["HIMAWARI_TEST_ARTIFACT"];
const CONTEXT = process.env["HIMAWARI_TEST_CONTEXT"];
const OUTPUT_DIRECTORY = process.env["EVAL_OUT"] ?? ".ci-output/task-tree";
const QUESTIONS_FILE = "test/fixtures/task-tree-eval/questions.json";
const SETTLE_TIMEOUT_MS = Number(process.env["EVAL_SETTLE_MS"] ?? "480000");
const QUIET_MS = 8_000;
const CONTEXT_WINDOW = 1_048_576;
const MAX_TOKENS = 32_768;

interface TaskTreeQuestion {
  readonly id: string;
  readonly kind: string;
  readonly message: string;
  readonly stop?: { readonly afterOpened: number; readonly say: string };
  readonly followUps?: readonly { readonly afterOpened?: number; readonly say: string }[];
  readonly files?: readonly { readonly path: string; readonly content: string }[];
  readonly expect: Record<string, unknown>;
}

const FINISHED_RUNS = ["completed", "failed", "cancelled"];
const SETTLED_INBOX = ["done", "failed"];

function busy(databasePath: string): {
  runs: number;
  awaitingApproval: number;
  inbox: number;
  subthreads: number;
} {
  const database = new Database(databasePath, { readonly: true, fileMustExist: true });
  try {
    const count = (sql: string, values: readonly string[]) =>
      (database.prepare(sql).get(...values) as { n: number }).n;
    return {
      runs: count(
        `SELECT count(*) AS n FROM runs WHERE status NOT IN (${FINISHED_RUNS.map(() => "?").join(", ")})`,
        FINISHED_RUNS,
      ),
      awaitingApproval: count("SELECT count(*) AS n FROM runs WHERE status = ?", [
        "awaiting_approval",
      ]),
      inbox: count(
        `SELECT count(*) AS n FROM inbox_events WHERE status NOT IN (${SETTLED_INBOX.map(() => "?").join(", ")})`,
        SETTLED_INBOX,
      ),
      subthreads: count("SELECT count(*) AS n FROM subthreads", []),
    };
  } finally {
    database.close();
  }
}

async function until(
  check: () => boolean,
  timeoutMs: number,
  intervalMs = 1_000,
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (check()) return true;
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  return check();
}

type Ending = "quiet" | "waiting_owner" | "timeout";

async function settle(databasePath: string, timeoutMs: number): Promise<Ending> {
  let calm: { state: Exclude<Ending, "timeout">; since: number } | null = null;
  const done = await until(() => {
    const counts = busy(databasePath);
    const state = settleState({
      unfinishedRuns: counts.runs,
      awaitingApprovalRuns: counts.awaitingApproval,
      pendingInbox: counts.inbox,
    });
    if (state === "busy") {
      calm = null;
      return false;
    }
    if (calm?.state !== state) calm = { state, since: Date.now() };
    return Date.now() - calm.since >= QUIET_MS;
  }, timeoutMs);
  const last = calm as { state: Exclude<Ending, "timeout"> } | null;
  return done && last ? last.state : "timeout";
}

function spentUsd(summary: unknown): number {
  const spend = (summary as { spend?: Record<string, { costMicros?: number }> } | undefined)?.spend;
  if (!spend) return 0;
  return Object.values(spend).reduce((sum, part) => sum + (part.costMicros ?? 0), 0) / 1_000_000;
}

describe.skipIf(!(CAP_USD > 0) || !ARTIFACT || !CONTEXT)(
  "任务树评测：主对话在真产品路径上该拆才拆、叫停整棵一起停（真实模型，会花钱）",
  () => {
    it("每道题装一份干净的 Himawari，真模型跑主对话和子线程，用 taskTreeSummary 判分", async () => {
      const dataset = JSON.parse(readFileSync(path.join(repositoryRoot, QUESTIONS_FILE), "utf8"));
      expect(datasetProblems(dataset)).toEqual([]);
      const questions = (dataset.questions as TaskTreeQuestion[]).filter(
        (question) => !ONLY || ONLY.includes(question.id),
      );
      const dispatcher =
        process.env["HTTPS_PROXY"] || process.env["https_proxy"]
          ? new EnvHttpProxyAgent()
          : undefined;
      const offeredTools = new Set<string>();
      const relay = await startModelRelay({
        upstream: UPSTREAM,
        apiKey: API_KEY,
        fetch: (url, init) =>
          proxiedFetch(url, { ...(init as never), ...(dispatcher ? { dispatcher } : {}) }) as never,
        observe: (bytes) => {
          const body = JSON.parse(bytes.toString("utf8")) as {
            tools?: { function?: { name?: string } }[];
          };
          for (const tool of body.tools ?? [])
            if (tool.function?.name) offeredTools.add(tool.function.name);
        },
        catalog: {
          object: "list",
          data: [
            {
              id: OPENCODE_GO_MODEL,
              object: "model",
              type: "model",
              display_name: "DeepSeek V4.1 Flash",
              magpie_label: "DeepSeek V4.1 Flash",
              context_window: CONTEXT_WINDOW,
              context_length: CONTEXT_WINDOW,
              max_input_tokens: CONTEXT_WINDOW,
              max_output_tokens: MAX_TOKENS,
              modalities: { input: ["text"], output: ["text"] },
              reasoning: false,
              tool_call: true,
            },
          ],
        },
      });
      const scratch = mkdtempSync(path.join(tmpdir(), "task-tree-eval-"));
      const keyFile = path.join(scratch, "magpie-key");
      writeFileSync(keyFile, API_KEY, { mode: 0o600 });
      let spent = 0;
      let costliestTrial = 0;
      const outcomes: {
        id: string;
        trials: {
          ok: boolean;
          reasons: readonly string[];
          settled: boolean;
          waitingOwner: boolean;
          stopSent: boolean;
          summary: unknown;
          answers: readonly string[];
        }[];
      }[] = [];
      try {
        for (const question of questions) {
          const trials: (typeof outcomes)[number]["trials"] = [];
          for (let trial = 1; trial <= RUNS && spent + costliestTrial <= CAP_USD; trial += 1) {
            const installation = await installProductPath({
              artifact: ARTIFACT as string,
              context: CONTEXT as string,
              logDirectory: path.join(
                process.env["EVAL_LOG_DIR"] ?? scratch,
                `${question.id.replace(/\W/gu, "-")}-${trial}`,
              ),
              approval: "workspace_auto",
              webSearch: true,
              realMagpie: {
                url: relay.baseUrl,
                keyFile,
                model: {
                  model: OPENCODE_GO_MODEL,
                  contextWindow: CONTEXT_WINDOW,
                  maxTokens: MAX_TOKENS,
                  cost: { ...OPENCODE_GO_COST },
                },
              },
            });
            let summary: unknown;
            let ending: Ending = "timeout";
            let stopSent = false;
            let answers: string[] = [];
            try {
              for (const file of question.files ?? []) {
                const target = path.join(installation.workspace, file.path);
                mkdirSync(path.dirname(target), { recursive: true });
                writeFileSync(target, file.content);
              }
              await installation.start();
              const device = await ProductPathDevice.connect(installation);
              await device.signIn(await installation.issueSetupCode());
              const main = (await device.mainThread()).thread.threadId;
              const { runIdsBefore } = await device.send(main, question.message);
              let mainRunId: string | undefined;
              for (let attempt = 0; attempt < 120 && !mainRunId; attempt += 1) {
                mainRunId = (await device.thread(main)).runs.find(
                  (run) => !runIdsBefore.has(run.runId),
                )?.runId;
                if (!mainRunId) await new Promise((resolve) => setTimeout(resolve, 500));
              }
              if (!mainRunId) throw new Error(`TASK_TREE_EVAL_NO_RUN ${question.id}`);
              const followUps = question.stop ? [question.stop] : (question.followUps ?? []);
              let sent = 0;
              for (const followUp of followUps) {
                const opened = followUp.afterOpened;
                const ready =
                  opened === undefined
                    ? (await settle(installation.databasePath, SETTLE_TIMEOUT_MS)) !== "timeout"
                    : await until(
                        () => busy(installation.databasePath).subthreads >= opened,
                        SETTLE_TIMEOUT_MS,
                        250,
                      );
                if (!ready) break;
                await device.send(main, followUp.say);
                sent += 1;
              }
              stopSent = sent === followUps.length;
              ending = await settle(installation.databasePath, SETTLE_TIMEOUT_MS);
              const replies = (await device.thread(main)).messages.filter(
                (message) => message.role === "agent",
              );
              const texts = await device.texts(replies.map((message) => message.contentRef));
              answers = replies.map((message) => texts[message.contentRef] ?? "");
              await installation.stop();
              summary = await installation.taskTreeSummary(mainRunId);
            } finally {
              await installation.close();
            }
            const trialCost = spentUsd(summary);
            spent += trialCost;
            costliestTrial = Math.max(costliestTrial, trialCost);
            const scored = scoreTrial(question, summary, ending, answers);
            const notes = [
              ...scored.reasons,
              ...(stopSent ? [] : ["后面的话没发出去：子线程没开够或前一轮没跑完"]),
            ];
            const ok = scored.ok && stopSent;
            trials.push({
              ok,
              reasons: notes,
              settled: ending !== "timeout",
              waitingOwner: scored.waitingOwner,
              stopSent,
              summary,
              answers,
            });
            console.log(
              `${question.id} 第 ${trial} 次 ${ok ? "过" : "不过"}${notes.length ? ` ${notes.join("；")}` : ""}（累计 $${spent.toFixed(3)}）`,
            );
          }
          if (trials.length < RUNS)
            console.log(
              `${question.id} 只跑了 ${trials.length}/${RUNS} 次：再跑一次预计超过上限 $${CAP_USD}（累计 $${spent.toFixed(3)}，最贵一次 $${costliestTrial.toFixed(3)}）`,
            );
          outcomes.push({ id: question.id, trials });
        }
      } finally {
        await relay.close();
        rmSync(scratch, { recursive: true, force: true });
      }
      mkdirSync(OUTPUT_DIRECTORY, { recursive: true });
      const stamp = new Date().toISOString().replace(/[:.]/gu, "-");
      writeFileSync(
        path.join(OUTPUT_DIRECTORY, `${stamp}.json`),
        `${JSON.stringify({ upstream: UPSTREAM, runs: RUNS, spentUsd: spent, offeredTools: [...offeredTools].sort(), outcomes }, null, 1)}\n`,
      );
      const ran = outcomes.filter((outcome) => outcome.trials.length > 0);
      const passed = ran.filter((outcome) => outcome.trials.every((trial) => trial.ok)).length;
      if (process.env["EVAL_RESULT"])
        writeFileSync(
          process.env["EVAL_RESULT"],
          `${JSON.stringify({
            schema: EVAL_RESULT_SCHEMA,
            metric: {
              name: "拆任务判对率",
              value: ran.length === 0 ? 0 : passed / ran.length,
              higherIsBetter: true,
            },
            questions: ran.map((outcome) => ({
              id: outcome.id,
              sha256: questionSha256(questions.find((question) => question.id === outcome.id)),
              ok: outcome.trials.every((trial) => trial.ok),
              trials: outcome.trials.length,
              passes: outcome.trials.filter((trial) => trial.ok).length,
            })),
          })}\n`,
        );
      expect(ran.length).toBeGreaterThan(0);
    });
  },
);
