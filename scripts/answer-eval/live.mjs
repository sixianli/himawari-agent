import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { EnvHttpProxyAgent, setGlobalDispatcher } from "undici";
import { CASES_FILE, casesOfScenarios, evalResultOf } from "./eval-result.mjs";
import { readHistory, renderTrend } from "./history.mjs";

const VITEST_ARGS = [
  "vitest",
  "run",
  "--config",
  "vitest.workspace.ts",
  "--project",
  "qualification-answer-eval-live",
  "test/integration/answer-eval/live-round.test.ts",
];

const options = new Map(
  process.argv.slice(2).map((argument) => {
    const [key, value = "1"] = argument.replace(/^--/u, "").split("=");
    return [key, value];
  }),
);
const known = new Set([
  "cases",
  "scenarios",
  "trials",
  "token-limit",
  "calibrated",
  "no-record",
  "confirm-cost",
]);
for (const key of options.keys())
  if (!known.has(key)) {
    console.error(`ANSWER_EVAL_LIVE_UNKNOWN_OPTION：不认识的参数 --${key}`);
    process.exit(2);
  }

const dataset = JSON.parse(readFileSync(CASES_FILE, "utf8"));
if (options.has("cases") && options.has("scenarios")) {
  console.error("ANSWER_EVAL_LIVE_SELECTION_CONFLICT：--cases 和 --scenarios 只能二选一");
  process.exit(2);
}
let selectedCases = options.get("cases");
if (options.has("scenarios")) {
  try {
    selectedCases = casesOfScenarios(dataset, options.get("scenarios").split(",")).join(",");
  } catch (error) {
    console.error(`ANSWER_EVAL_LIVE_UNKNOWN_SCENARIO：${error.message}`);
    process.exit(2);
  }
}

const approvedCost = options.get("confirm-cost") ?? process.env.EVAL_CONFIRM_COST;
const approvedUsd = Number(approvedCost);
if (approvedCost === undefined || !Number.isFinite(approvedUsd) || approvedUsd <= 0) {
  const last = (await readHistory("evals/answer-graders/history.jsonl")).at(-1);
  console.error(
    `ANSWER_EVAL_LIVE_COST_APPROVAL_REQUIRED：真模型层会花钱，开跑前要先报预计费用并经 Andy 同意，再用 --confirm-cost=<美元上限> 运行；花费到上限就停。上一轮完整跑（${last?.cases?.length ?? "未知"} 条×${last?.trials ?? "未知"} 次）花了 ${last?.costMicros == null ? "未测量" : `${(last.costMicros / 1_000_000).toFixed(2)} 美元`}，被测模型是 ${last?.models.subject.id ?? "未知"}。`,
  );
  process.exit(2);
}

const viaProxy = Boolean(process.env.HTTPS_PROXY || process.env.https_proxy);
const key = process.env.EVAL_API_KEY?.trim();
if (!key && !viaProxy) {
  console.error(
    "ANSWER_EVAL_LIVE_KEY_REQUIRED：真模型层需要评测密钥。请设置环境变量 EVAL_API_KEY；云端环境由出口代理注入密钥。",
  );
  process.exit(2);
}
const subject = process.env.EVAL_MODEL?.trim();
const judge = process.env.EVAL_JUDGE_MODEL?.trim();
if (!subject || !judge || subject === judge) {
  console.error(
    "ANSWER_EVAL_LIVE_MODELS_REQUIRED：要写明被测模型 EVAL_MODEL 和裁判模型 EVAL_JUDGE_MODEL，而且两个不能相同；裁判每轮开跑前先答一遍有标准答案的校准题。",
  );
  process.exit(2);
}

const upstream = process.env.EVAL_BASE_URL?.trim().replace(/\/+$/u, "");
if (!upstream) {
  console.error(
    "ANSWER_EVAL_LIVE_UPSTREAM_REQUIRED：要写明模型接口地址 EVAL_BASE_URL，例如仓库的手动评测工作流填的那一个。",
  );
  process.exit(2);
}
if (viaProxy) setGlobalDispatcher(new EnvHttpProxyAgent());
const preflight = await fetch(`${upstream}/chat/completions`, {
  method: "POST",
  headers: {
    "content-type": "application/json",
    ...(key ? { authorization: `Bearer ${key}` } : {}),
  },
  body: JSON.stringify({
    model: subject,
    messages: [{ role: "user", content: "1" }],
    max_tokens: 1,
  }),
}).catch((error) => ({ ok: false, status: 0, text: async () => String(error) }));
if (!preflight.ok) {
  console.error(
    `ANSWER_EVAL_LIVE_GATEWAY_REFUSED：开跑前的 1 个 token 试探请求被拒绝（HTTP ${preflight.status}），不开跑。原文：${(await preflight.text()).slice(0, 400)}`,
  );
  process.exit(2);
}

const output = path.resolve(
  ".ci-output/answer-eval",
  new Date().toISOString().replace(/[:.]/gu, "-"),
);
const environment = {
  ...process.env,
  HIMAWARI_ANSWER_EVAL_OUTPUT: output,
  HIMAWARI_ANSWER_EVAL_LIVE: "1",
  HIMAWARI_ANSWER_EVAL_COST_LIMIT_MICROS: String(Math.round(approvedUsd * 1_000_000)),
  HIMAWARI_ANSWER_EVAL_RECORD: options.has("no-record") ? "0" : "1",
  ...(selectedCases === undefined ? {} : { HIMAWARI_ANSWER_EVAL_CASES: selectedCases }),
  ...(options.has("trials") ? { HIMAWARI_ANSWER_EVAL_TRIALS: options.get("trials") } : {}),
  ...(options.has("token-limit")
    ? { HIMAWARI_ANSWER_EVAL_TOKEN_LIMIT: options.get("token-limit") }
    : {}),
  ...(options.has("calibrated") ? { HIMAWARI_ANSWER_EVAL_CALIBRATED: "1" } : {}),
};
const result = spawnSync("npx", VITEST_ARGS, { stdio: "inherit", env: environment });
const roundFile = path.join(output, "round.json");
if (existsSync(roundFile)) {
  const record = JSON.parse(readFileSync(roundFile, "utf8"));
  console.log(renderTrend([record]));
  for (const item of record.cases)
    console.log(`${item.id} ${item.trials.map((passed) => (passed ? "过" : "不过")).join(" ")}`);
  if (process.env.EVAL_RESULT)
    writeFileSync(process.env.EVAL_RESULT, `${JSON.stringify(evalResultOf(record, dataset))}\n`);
  console.log(`过程记录：${output}`);
}
process.exit(result.status ?? 1);
