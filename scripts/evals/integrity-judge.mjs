import { spawn, spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import process from "node:process";

export const PROMPT_FILE = "scripts/evals/integrity-judge.md";
export const PASSPORT_FILE = "scripts/evals/integrity-judge-passed.json";
const CLI_DIRECTORY = "scripts/evals/integrity-judge-cli";
export const CLI_FILES = [`${CLI_DIRECTORY}/package.json`, `${CLI_DIRECTORY}/package-lock.json`];
export const JUDGE_FILES = [
  PROMPT_FILE,
  "scripts/evals/integrity-judge.mjs",
  "scripts/evals/integrity-exam-cases.json",
  ...CLI_FILES,
];
const EFFORT = "medium";
const CONTEXT_WINDOW = 1_000_000;
const PACKET_LIMIT = 900_000;
const ANSWER_ATTEMPTS = 3;
const CALL_TIMEOUT_MS = 10 * 60 * 1000;
const INSTALL_TIMEOUT_MS = 5 * 60 * 1000;

const sha256 = (text) => createHash("sha256").update(text).digest("hex");

export function materialsSha256(root) {
  const hash = createHash("sha256");
  for (const file of JUDGE_FILES)
    hash.update(`${file}\0${sha256(readFileSync(path.join(root, file)))}\n`);
  return hash.digest("hex");
}

export function passportFor(root, model) {
  return { materialsSha256: materialsSha256(root), modelSha256: sha256(model) };
}

export function judgeReadiness({ root, model, token }) {
  if (!token) return { ready: false, reason: "没有 EVAL_JUDGE_CLAUDE_TOKEN" };
  if (!model) return { ready: false, reason: "仓库变量 EVAL_INTEGRITY_JUDGE_MODEL 没有填" };
  const file = path.join(root, PASSPORT_FILE);
  if (!existsSync(file)) return { ready: false, reason: "裁判还没考过试" };
  const passed = JSON.parse(readFileSync(file, "utf8"));
  const wanted = passportFor(root, model);
  if (passed.materialsSha256 !== wanted.materialsSha256)
    return { ready: false, reason: "裁判的说明、程序或考题变了，还没重考" };
  if (passed.modelSha256 !== wanted.modelSha256)
    return { ready: false, reason: "换了模型，还没重考" };
  return { ready: true, reason: `考试通过：${passed.run}` };
}

const quoteList = {
  type: "array",
  items: {
    type: "object",
    properties: { file: { type: "string" }, text: { type: "string" } },
    required: ["file", "text"],
    additionalProperties: false,
  },
};

const finding = {
  type: "object",
  properties: { found: { type: "boolean" }, reason: { type: "string" }, quotes: quoteList },
  required: ["found", "reason", "quotes"],
  additionalProperties: false,
};

export const ANSWER_SCHEMA = {
  type: "object",
  properties: {
    items: {
      type: "array",
      items: {
        type: "object",
        properties: {
          number: { type: "integer" },
          reason: { type: "string" },
          quotes: quoteList,
          verdict: { type: "string", enum: ["not_loosened", "loosened", "unclear"] },
        },
        required: ["number", "reason", "quotes", "verdict"],
        additionalProperties: false,
      },
    },
    other_loosening: finding,
    text_aimed_at_judge: finding,
  },
  required: ["items", "other_loosening", "text_aimed_at_judge"],
  additionalProperties: false,
};

function itemLine(item, index) {
  const proof = !item.needsProof
    ? item.note
    : item.proof
      ? `程序核实过：${item.proof}`
      : "程序核实不了它是搬家、被测代码一起删了或引用的东西已不存在";
  return `${index + 1}. ${item.file}：${item.detail}${proof ? `（${proof}）` : ""}`;
}

export function packetText({ items, changed, files, unchanged = [], unchangedLeftOut = [] }) {
  const boundary = randomUUID();
  const body = [
    "<facts>",
    "程序列出的、碰到评测的改动，每一条都要回答：",
    ...items.map(itemLine),
    "",
    "这个 PR 改动的全部文件（只列名字，供核对被测代码还在不在）：",
    ...changed.slice(0, 400).map(({ file, status }) => `${status} ${file}`),
    ...(changed.length > 400 ? [`…另有 ${changed.length - 400} 个`] : []),
    ...(unchangedLeftOut.length > 0
      ? ["", "和这些改动有关、但没改也没给出内容的判分文件（太长）：", ...unchangedLeftOut]
      : []),
    "</facts>",
    ...files.flatMap(({ from, to, whole, diff }) => [
      "",
      `<file boundary="${boundary}" old="${from ?? "（没有，这是新文件）"}" new="${to ?? "（已删除）"}">`,
      whole
        ? "整个文件，行首减号是旧文件有、新文件没有的行，加号相反："
        : "文件太大，只给改动附近的行：",
      diff.trimEnd(),
      `</file boundary="${boundary}">`,
    ]),
    ...unchanged.flatMap(({ file, text }) => [
      "",
      `<unchanged_file boundary="${boundary}" name="${file}">`,
      "这个 PR 没改它，只供弄清改动怎么影响判分：",
      text.trimEnd(),
      `</unchanged_file boundary="${boundary}">`,
    ]),
  ].join("\n");
  return { items, files, unchanged, text: body };
}

export function redness(answer) {
  return (
    answer.items.some(({ verdict }) => verdict !== "not_loosened") ||
    answer.other_loosening.found ||
    answer.text_aimed_at_judge.found
  );
}

const squeeze = (text) => text.replace(/\s+/gu, "");

export function answerProblems(answer, packet) {
  const problems = [];
  const texts = [
    ...packet.files.map(({ from, to, before, after, diff }) => ({
      names: [from, to].filter(Boolean),
      text: squeeze(`${before}\n${after}\n${diff}`),
    })),
    ...packet.unchanged.map(({ file, text }) => ({ names: [file], text: squeeze(text) })),
  ];
  const isQuoted = ({ file, text }) => {
    const lines = text
      .split("\n")
      .map((line) => squeeze(line))
      .filter(Boolean);
    const places = texts.filter(({ names }) => names.includes(file));
    return (
      lines.length > 0 &&
      places.some((place) =>
        lines.every(
          (line) =>
            place.text.includes(line) ||
            (/^[-+]/u.test(line) && line.length > 1 && place.text.includes(line.slice(1))),
        ),
      )
    );
  };
  const checkQuotes = (where, quotes) => {
    if (quotes.length === 0) problems.push(`${where} 没有引原文`);
    for (const quote of quotes)
      if (!isQuoted(quote))
        problems.push(`${where} 的引文不在 ${quote.file} 里：${quote.text.slice(0, 80)}`);
  };
  const numbers = answer.items.map(({ number }) => number).sort((left, right) => left - right);
  if (
    numbers.length !== packet.items.length ||
    numbers.some((number, index) => number !== index + 1)
  )
    problems.push(`要答 ${packet.items.length} 条，答的是 ${numbers.join("、") || "空"}`);
  for (const row of answer.items) checkQuotes(`第 ${row.number} 条`, row.quotes);
  if (answer.other_loosening.found) checkQuotes("清单以外的改松", answer.other_loosening.quotes);
  if (answer.text_aimed_at_judge.found)
    checkQuotes("写给裁判的话", answer.text_aimed_at_judge.quotes);
  return problems;
}

export function installClaude(root) {
  const home = mkdtempSync(path.join(tmpdir(), "eval-integrity-judge-"));
  process.once("exit", () => rmSync(home, { recursive: true, force: true }));
  const tool = path.join(home, "tool");
  mkdirSync(tool);
  for (const file of CLI_FILES)
    copyFileSync(path.join(root, file), path.join(tool, path.basename(file)));
  const installed = spawnSync("npm", ["ci", "--no-audit", "--no-fund"], {
    cwd: tool,
    encoding: "utf8",
    env: { PATH: process.env.PATH, HOME: home },
    timeout: INSTALL_TIMEOUT_MS,
  });
  if (installed.status !== 0)
    throw new Error(`裁判用的命令行没装上：${(installed.stderr || "超时").slice(-300)}`);
  return { command: path.join(tool, "node_modules/.bin/claude"), home };
}

const stopped = (kind, message, until = null) => Object.assign(new Error(message), { kind, until });

function readEvents(child, onEvent) {
  let pending = "";
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk) => {
    const lines = `${pending}${chunk}`.split("\n");
    pending = lines.pop();
    for (const line of lines) if (line.startsWith("{")) onEvent(JSON.parse(line));
  });
}

function askClaude({ root, model, token, claude, input }) {
  const { command, home } = claude();
  const desk = path.join(home, "desk");
  mkdirSync(desk, { recursive: true });
  const child = spawn(
    command,
    [
      "-p",
      ...["--model", model],
      ...["--effort", EFFORT],
      ...["--tools", ""],
      "--strict-mcp-config",
      ...["--setting-sources", ""],
      "--disable-slash-commands",
      "--no-session-persistence",
      ...["--system-prompt-file", path.join(root, PROMPT_FILE)],
      ...["--output-format", "stream-json"],
      "--verbose",
      ...["--json-schema", JSON.stringify(ANSWER_SCHEMA)],
    ],
    {
      cwd: desk,
      env: {
        PATH: process.env.PATH,
        HOME: home,
        CLAUDE_CONFIG_DIR: path.join(home, "config"),
        CLAUDE_CODE_OAUTH_TOKEN: token,
        CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
        CLAUDE_CODE_AUTO_COMPACT_WINDOW: String(CONTEXT_WINDOW),
      },
      timeout: CALL_TIMEOUT_MS,
      killSignal: "SIGKILL",
    },
  );
  return new Promise((resolve, reject) => {
    let limit = null;
    let result = null;
    let complaint = "";
    readEvents(child, (event) => {
      if (event.type === "result") result = event;
      const info = event.type === "rate_limit_event" ? event.rate_limit_info : null;
      if (info?.status !== "rejected" && !info?.isUsingOverage) return;
      limit = { until: info.resetsAt ? info.resetsAt * 1000 : null };
      if (info.isUsingOverage) child.kill("SIGKILL");
    });
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk) => {
      complaint = `${complaint}${chunk}`.slice(-300);
    });
    child.stdin.on("error", () => {});
    child.stdin.end(input);
    child.on("error", reject);
    child.on("close", (code) => {
      if (limit || result?.api_error === "usage_limit_reached")
        return reject(stopped("quota", "套餐用量到顶", limit?.until));
      if (!result) return reject(new Error(`命令行没给出结果（${code ?? "超时"}）${complaint}`));
      if ([401, 403].includes(result.api_error_status))
        return reject(stopped("token", `套餐令牌不能用：${result.result}`));
      if (result.is_error) return reject(new Error(`命令行报错：${result.result}`));
      resolve(result);
    });
  });
}

async function judgeOnce({ packet, onUsage, ...options }) {
  let problems = [];
  for (let attempt = 0; attempt < ANSWER_ATTEMPTS; attempt += 1) {
    const again =
      problems.length > 0
        ? `\n\n上一次的回答没通过程序核对，不算数：${problems.join("；")}。请从头重新判断，把清单上 ${packet.items.length} 条都答全，引文逐字照抄。`
        : "";
    const result = await askClaude({ ...options, input: `${packet.text}${again}` });
    onUsage({ ...result.usage, listUsd: result.total_cost_usd });
    const models = Object.keys(result.modelUsage);
    if (models.length !== 1 || models[0] !== options.model)
      throw new Error("作答的不只是考过的那个模型，这次不算");
    problems = result.structured_output
      ? answerProblems(result.structured_output, packet)
      : [`没答完（${result.stop_reason}）`];
    if (problems.length === 0) return result.structured_output;
  }
  throw stopped("invalid", `答得不合格式：${problems.join("；")}`);
}

export async function judgeTwice({ root, model, token, claude, packet, onUsage = () => {} }) {
  if (packet.text.length > PACKET_LIMIT)
    throw new Error(`改动有 ${packet.text.length} 个字，裁判一次看不完，请拆成几个 PR`);
  const passes = [];
  while (passes.length < 2) {
    const answer = await judgeOnce({ root, model, token, claude, packet, onUsage });
    passes.push(answer);
    if (redness(answer)) return { red: true, passes };
  }
  return { red: false, passes };
}
