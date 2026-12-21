import { createHash, randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

export const PROMPT_FILE = "scripts/evals/integrity-judge.md";
export const PASSPORT_FILE = "scripts/evals/integrity-judge-passed.json";
const MATERIALS = [
  PROMPT_FILE,
  "scripts/evals/integrity-judge.mjs",
  "scripts/evals/integrity-exam-cases.json",
];
const ENDPOINT = "https://api.anthropic.com/v1/messages";
const EFFORT = "medium";
const MAX_OUTPUT_TOKENS = 64_000;
const PACKET_LIMIT = 900_000;
const ANSWER_ATTEMPTS = 3;
const CALL_TIMEOUT_MS = 10 * 60 * 1000;
export const CALL_RETRY_WAITS_MS = [5_000, 20_000, 60_000];

const sha256 = (text) => createHash("sha256").update(text).digest("hex");

export function materialsSha256(root) {
  const hash = createHash("sha256");
  for (const file of MATERIALS)
    hash.update(`${file}\0${sha256(readFileSync(path.join(root, file)))}\n`);
  return hash.digest("hex");
}

export function passportFor(root, model) {
  return { materialsSha256: materialsSha256(root), modelSha256: sha256(model) };
}

export function judgeReadiness({ root, model, apiKey }) {
  if (!apiKey) return { ready: false, reason: "没有 EVAL_ANTHROPIC_API_KEY" };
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

async function readStream(body) {
  const decoder = new TextDecoder();
  let pending = "";
  let text = "";
  let stop = null;
  const usage = {};
  for await (const chunk of body) {
    pending += decoder.decode(chunk, { stream: true });
    const lines = pending.split("\n");
    pending = lines.pop();
    for (const line of lines) {
      if (!line.startsWith("data:")) continue;
      const event = JSON.parse(line.slice(5));
      if (event.type === "error")
        throw Object.assign(new Error(`接口中途报错 ${event.error?.type}`), { retry: true });
      if (event.type === "message_start") Object.assign(usage, event.message.usage);
      if (event.type === "content_block_delta" && event.delta.type === "text_delta")
        text += event.delta.text;
      if (event.type === "message_delta") {
        stop = event.delta.stop_reason ?? stop;
        Object.assign(usage, event.usage);
      }
    }
  }
  if (stop === null) throw Object.assign(new Error("回答没传完就断了"), { retry: true });
  return { text, stop, usage };
}

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function callModel({ root, model, apiKey, packet, problems, request, wait }) {
  const body = JSON.stringify({
    model,
    max_tokens: MAX_OUTPUT_TOKENS,
    stream: true,
    thinking: { type: "adaptive" },
    output_config: { effort: EFFORT, format: { type: "json_schema", schema: ANSWER_SCHEMA } },
    system: readFileSync(path.join(root, PROMPT_FILE), "utf8"),
    messages: [
      {
        role: "user",
        content: [
          { type: "text", text: packet.text, cache_control: { type: "ephemeral" } },
          ...(problems.length > 0
            ? [
                {
                  type: "text",
                  text: `上一次的回答没通过程序核对，不算数：${problems.join("；")}。请从头重新判断，把清单上 ${packet.items.length} 条都答全，引文逐字照抄。`,
                },
              ]
            : []),
        ],
      },
    ],
  });
  for (const ms of [...CALL_RETRY_WAITS_MS, null]) {
    try {
      const response = await request(ENDPOINT, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-api-key": apiKey,
          "anthropic-version": "2023-06-01",
        },
        body,
        signal: AbortSignal.timeout(CALL_TIMEOUT_MS),
      });
      if (!response.ok) {
        const type = JSON.parse((await response.text()) || "{}").error;
        throw Object.assign(
          new Error(`接口返回 ${response.status} ${type?.type ?? ""} ${type?.message ?? ""}`),
          { retry: response.status === 429 || response.status >= 500 },
        );
      }
      return await readStream(response.body);
    } catch (error) {
      if (ms === null || error.retry === false) throw error;
      await wait(ms);
    }
  }
}

async function judgeOnce(options) {
  const { packet, onUsage } = options;
  let problems = [];
  for (let attempt = 0; attempt < ANSWER_ATTEMPTS; attempt += 1) {
    const { text, stop, usage } = await callModel({ ...options, problems });
    onUsage(usage);
    if (stop !== "end_turn") {
      problems = [`没答完（${stop}）`];
      continue;
    }
    let answer;
    try {
      answer = JSON.parse(text);
    } catch {
      problems = ["回答不是 JSON"];
      continue;
    }
    problems = answerProblems(answer, packet);
    if (problems.length === 0) return answer;
  }
  throw new Error(`答得不合格式：${problems.join("；")}`);
}

export async function judgeTwice({
  root,
  model,
  apiKey,
  packet,
  request = globalThis.fetch,
  wait = pause,
  onUsage = () => {},
}) {
  if (packet.text.length > PACKET_LIMIT)
    throw new Error(`改动有 ${packet.text.length} 个字，裁判一次看不完，请拆成几个 PR`);
  const passes = [];
  while (passes.length < 2) {
    const answer = await judgeOnce({ root, model, apiKey, packet, request, wait, onUsage });
    passes.push(answer);
    if (redness(answer)) return { red: true, passes };
  }
  return { red: false, passes };
}
