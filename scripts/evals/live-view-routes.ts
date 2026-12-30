import { createHmac, randomUUID } from "node:crypto";
import { appendFileSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { ownerMessagesPrompt } from "@himawari-agent/application";
import { ModelEgress } from "@himawari-agent/application/runtime-port";
import {
  CHAT_TURN_MATERIAL_RULES,
  CHAT_TURN_TIME,
  PICTURE_DESCRIBE,
  renderPrompt,
} from "@himawari-agent/prompt-catalog";
import { type PictureModel, PiPictureGlance } from "@himawari-agent/runtime-pi";
import { EnvHttpProxyAgent, setGlobalDispatcher } from "undici";
import { expect } from "vitest";
import { viewLookDescriptor } from "../../apps/agent-service/src/production-view-look.ts";
import { callRulesToAttach } from "../../packages/runtime-pi/src/call-rules.ts";
import { CALL_TOOLS } from "./call-tools.ts";
import { createEvalBudget } from "./eval-budget.mjs";
import { evalModelCost } from "./eval-model.ts";
import type { LiveViewCase } from "./live-view-score.mjs";
import { MAIN_THREAD_SYSTEM } from "./main-thread-system.ts";

const FIXTURES = "test/fixtures/live-view-eval";
const HISTORY_CHARACTERS = 80_000;
const PIECE = /[\s\S]{1,1400}/gu;
const MAX_TOKENS = 4_000;
const EYE_MAX_TOKENS = 1_500;
const TURNS_AT_MOST = 5;
const PICTURE_TOKENS_AT_MOST = 3_000;
const SENTENCE_END = /[。！？!?\n]/u;
const SAID_AT = {
  localTime: "2026-12-29T19:00:00+09:00",
  weekday: "星期二",
  timeZone: "Asia/Tokyo",
};
const NOT_IN_THIS_EXAM = "这个工具现在用不了。";
const SEEING_RULES = PICTURE_DESCRIBE.text.split("\n").slice(2).join("\n");
const QUESTIONS = [
  "read-02",
  "read-13",
  "read-28",
  "read-30",
  "unclear-08",
  "unclear-19",
  "think-11",
  "think-12",
  "command-02",
  "command-07",
];
const NOT_ABOUT_THE_PICTURE = [
  { id: "talk-01", asked: "我今天有点累。", photo: "read-24.jpg" },
  { id: "talk-02", asked: "东京到大阪坐新干线大概要多久？", photo: "read-24.jpg" },
];
const PROBE = { id: "read-30", says: /43/u };

const ROUTES = ["writtenByEye", "pictureFromTool", "pictureWithWords"] as const;
type Route = (typeof ROUTES)[number];

interface Asked {
  readonly id: string;
  readonly asked: string;
  readonly photo: string;
}

interface Turn {
  readonly role: "user" | "assistant";
  readonly content: string | readonly object[];
}

interface Block {
  type: string;
  id?: string;
  name?: string;
  input?: Record<string, unknown>;
  text?: string;
  thinking?: string;
  signature?: string;
  json?: string;
}

interface Heard {
  readonly blocks: readonly Block[];
  readonly text: string;
  readonly firstSentenceMs: number | null;
  readonly totalMs: number;
  readonly input: number;
  readonly output: number;
  readonly cacheRead: number;
}

const nonce = randomUUID().slice(0, 8);

const picture = (photo: string) => ({
  type: "image",
  source: {
    type: "base64",
    media_type: "image/jpeg",
    data: readFileSync(path.join(FIXTURES, "photos", photo)).toString("base64"),
  },
});

function toolsFor(route: Route): readonly object[] {
  const look = viewLookDescriptor();
  return [look, ...CALL_TOOLS].map((tool) => {
    if (!("description" in tool) || !("parameters" in tool))
      throw new Error(`EVAL_TOOL_NOT_DESCRIBED ${tool.name}`);
    const description =
      tool.name === "view_look" && route !== "writtenByEye"
        ? tool.description
            .replace(
              "你自己看不到画面，只能这样看，看到的内容会写成文字给你。",
              "用户这句话后面已经附了画面的，直接看着答，不用再调用；没附的，调用后会把画面直接给你看。",
            )
            .replace("上次的文字里已经有答案的", "上次已经看清答案的")
        : tool.description;
    if (tool.name === "view_look" && route !== "writtenByEye")
      expect(description).not.toBe(tool.description);
    return { name: tool.name, description, input_schema: tool.parameters };
  });
}

function longHistory(): Turn[] {
  const text = readdirSync("docs/adr")
    .filter((name) => name.endsWith(".md"))
    .sort()
    .map((name) => readFileSync(path.join("docs/adr", name), "utf8"))
    .join("\n")
    .slice(0, HISTORY_CHARACTERS);
  return (text.match(PIECE) ?? []).flatMap((piece, index): Turn[] => [
    { role: "user", content: `帮我记一下这段（${nonce}，第 ${index + 1} 段）：\n${piece}` },
    { role: "assistant", content: `看过了，第 ${index + 1} 段的要点我记住了。` },
  ]);
}

function opening({ asked, photo }: Asked, route: Route): Turn {
  const words = ownerMessagesPrompt([{ id: "message:call-0", text: asked, viaCall: true }]);
  const before = [
    callRulesToAttach(words, []),
    `<himawari-context>\n${renderPrompt(CHAT_TURN_TIME, SAID_AT)}\n</himawari-context>`,
  ].filter(Boolean);
  if (route !== "pictureWithWords")
    return { role: "user", content: [...before, words].join("\n\n") };
  return {
    role: "user",
    content: [
      {
        type: "text",
        text: [...before, `下面是用户说话时手机镜头里的画面。\n${SEEING_RULES}`].join("\n\n"),
      },
      picture(photo),
      { type: "text", text: words },
    ],
  };
}

export async function compareRoutes(eyeModel: PictureModel): Promise<void> {
  if (process.env["HTTPS_PROXY"]) setGlobalDispatcher(new EnvHttpProxyAgent());
  const apiKey = process.env["EVAL_API_KEY"]?.trim();
  const gateway = process.env["EVAL_BASE_URL"];
  const modelId = process.env["EVAL_MODEL"];
  if (!apiKey || !gateway || !modelId) throw new Error("EVAL_ENV_REQUIRED");
  const price = evalModelCost(process.env, "EVAL_MODEL_COST");
  const budget = createEvalBudget({ capUsd: Number(process.env["EVAL_CONFIRM_COST"]), price });
  const runs = Number(process.env["EVAL_RUNS"] ?? "1");
  const out = process.env["EVAL_OUT"] ?? ".ci-output/live-view";
  mkdirSync(out, { recursive: true });
  const system = [MAIN_THREAD_SYSTEM, CHAT_TURN_MATERIAL_RULES.text].join("\n\n");
  const history = longHistory();
  const usd = (usage: Pick<Heard, "input" | "output" | "cacheRead">) =>
    (usage.input * price.input + usage.output * price.output + usage.cacheRead * price.cacheRead) /
    1_000_000;

  const ask = async (route: Route, turns: readonly Turn[]): Promise<Heard> => {
    const body = JSON.stringify({
      model: modelId,
      max_tokens: MAX_TOKENS,
      stream: true,
      thinking: { type: "adaptive" },
      output_config: { effort: "low" },
      system,
      tools: toolsFor(route),
      messages: [...history, ...turns],
    });
    const admission = budget.admit({
      requestBytes: Math.ceil(Buffer.byteLength(JSON.stringify([system, history])) / 2),
      maxOutputTokens: MAX_TOKENS,
      extraUsd: (PICTURE_TOKENS_AT_MOST * price.input) / 1_000_000,
    });
    const startedAt = performance.now();
    const elapsed = () => Math.round(performance.now() - startedAt);
    const usage = { input: 0, output: 0, cacheRead: 0 };
    const blocks: Block[] = [];
    let text = "";
    let firstSentenceMs: number | null = null;
    let finished = false;
    try {
      const response = await fetch(`${gateway}/messages`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-api-key": apiKey,
          "anthropic-version": "2023-06-01",
          "x-opencode-session": `himawari-live-view-${nonce}`,
        },
        body,
        signal: AbortSignal.timeout(60_000),
      });
      if (!response.ok || !response.body)
        throw new Error(`EVAL_GATEWAY_${response.status} ${(await response.text()).slice(0, 300)}`);
      const decoder = new TextDecoder();
      let waiting = "";
      for await (const chunk of response.body) {
        waiting += decoder.decode(chunk, { stream: true });
        const lines = waiting.split("\n");
        waiting = lines.pop() ?? "";
        for (const line of lines) {
          const data = line.startsWith("data:") ? line.slice(5).trim() : "";
          if (data === "" || data === "[DONE]") continue;
          const event = JSON.parse(data);
          if (event.type === "error") throw new Error(`EVAL_STREAM ${data.slice(0, 300)}`);
          const spent = event.message?.usage ?? event.usage;
          if (spent) {
            usage.input = spent.input_tokens ?? usage.input;
            usage.output = spent.output_tokens ?? usage.output;
            usage.cacheRead = spent.cache_read_input_tokens ?? usage.cacheRead;
          }
          if (event.type === "content_block_start")
            blocks[event.index] = { ...event.content_block };
          const block = blocks[event.index];
          if (event.type !== "content_block_delta" || !block) continue;
          const { delta } = event;
          if (delta.type === "text_delta") {
            block.text = (block.text ?? "") + delta.text;
            text += delta.text;
            if (SENTENCE_END.test(text.trimStart())) firstSentenceMs ??= elapsed();
          }
          if (delta.type === "thinking_delta")
            block.thinking = (block.thinking ?? "") + delta.thinking;
          if (delta.type === "signature_delta") block.signature = delta.signature;
          if (delta.type === "input_json_delta")
            block.json = (block.json ?? "") + delta.partial_json;
        }
      }
      if (text.trim() !== "") firstSentenceMs ??= elapsed();
      finished = true;
      const whole = blocks
        .filter(Boolean)
        .map(({ json, ...block }) =>
          block.type === "tool_use" ? { ...block, input: json ? JSON.parse(json) : {} } : block,
        );
      return { blocks: whole, text: text.trim(), firstSentenceMs, totalMs: elapsed(), ...usage };
    } finally {
      admission.settle(finished ? usage : {});
    }
  };

  const key = new TextEncoder().encode("live-view-eval");
  const eye = new PiPictureGlance({
    egress: new ModelEgress({
      key: async () => key,
      sign: (secret, message) =>
        new Uint8Array(createHmac("sha256", secret).update(message).digest()),
    }),
    model: eyeModel,
    prompt: PICTURE_DESCRIBE.text,
    maxOutputTokens: EYE_MAX_TOKENS,
    timeoutMs: 30_000,
  });

  let picturesInToolResult = true;
  const looked = async (route: Route, item: Asked, call: Block): Promise<readonly object[]> => {
    if (route === "writtenByEye") {
      const admission = budget.admit({
        requestBytes: PICTURE_TOKENS_AT_MOST,
        maxOutputTokens: EYE_MAX_TOKENS,
      });
      const bytes = new Uint8Array(readFileSync(path.join(FIXTURES, "photos", item.photo)));
      try {
        const seen = await eye.look(
          {
            asked: String(call.input?.["question"] ?? item.asked),
            before: [],
            known: [],
            pictures: [{ mimeType: "image/jpeg", bytes }],
          },
          new AbortController().signal,
        );
        admission.settle({ input: seen.inputTokens, output: seen.outputTokens });
        return [
          {
            type: "tool_result",
            tool_use_id: call.id,
            content: JSON.stringify({ shown: true, seen: seen.text }),
          },
        ];
      } catch (error) {
        admission.settle({});
        throw error;
      }
    }
    const rules = { type: "text", text: `下面是现在的画面。\n${SEEING_RULES}` };
    return picturesInToolResult
      ? [{ type: "tool_result", tool_use_id: call.id, content: [rules, picture(item.photo)] }]
      : [
          { type: "tool_result", tool_use_id: call.id, content: "画面附在后面。" },
          rules,
          picture(item.photo),
        ];
  };

  const talk = async (route: Route, item: Asked) => {
    const turns: Turn[] = [opening(item, route)];
    const startedAt = performance.now();
    const elapsed = () => Math.round(performance.now() - startedAt);
    const steps: object[] = [];
    let firstWordsMs: number | null = null;
    let cost = 0;
    for (let turn = 0; turn < TURNS_AT_MOST; turn += 1) {
      const sentAt = elapsed();
      const spentBefore = budget.spentUsd;
      const heard = await ask(route, turns);
      cost += usd(heard);
      const saidAt = heard.firstSentenceMs === null ? null : sentAt + heard.firstSentenceMs;
      firstWordsMs ??= saidAt;
      const calls = heard.blocks.filter(({ type }) => type === "tool_use");
      const { text, input, output, cacheRead, totalMs } = heard;
      const step = { sentAt, saidAt, totalMs, text, input, output, cacheRead };
      if (calls.length === 0) {
        steps.push(step);
        return { answer: text, firstWordsMs, answerMs: saidAt, endMs: elapsed(), usd: cost, steps };
      }
      const results: object[] = [];
      const lookStarted = elapsed();
      for (const call of calls)
        results.push(
          ...(call.name === "view_look"
            ? await looked(route, item, call)
            : [
                {
                  type: "tool_result",
                  tool_use_id: call.id,
                  content: NOT_IN_THIS_EXAM,
                  is_error: true,
                },
              ]),
        );
      const lookMs = elapsed() - lookStarted;
      steps.push({
        ...step,
        tools: calls.map(({ name, input: asked }) => ({ name, asked })),
        lookMs,
      });
      cost += Math.max(0, budget.spentUsd - spentBefore - usd(heard));
      turns.push({ role: "assistant", content: heard.blocks }, { role: "user", content: results });
    }
    throw new Error(`LIVE_VIEW_NEVER_ANSWERED ${JSON.stringify(steps)}`);
  };

  const { cases } = JSON.parse(readFileSync(path.join(FIXTURES, "dataset.json"), "utf8")) as {
    readonly cases: readonly LiveViewCase[];
  };
  const caseOf = (id: string) => {
    const found = cases.find((item) => item.id === id);
    if (!found) throw new Error(`LIVE_VIEW_CASE_UNKNOWN ${id}`);
    return found;
  };
  const keep = (line: object) => {
    const written = JSON.stringify(line);
    appendFileSync(path.join(out, "routes.jsonl"), `${written}\n`);
    console.log(written);
  };

  for (const route of ["writtenByEye", "pictureFromTool"] as const) {
    const warmed = await talk(route, caseOf(PROBE.id)).catch((error: Error) => error);
    keep({
      route,
      id: "warm-up",
      ...(warmed instanceof Error ? { error: warmed.message } : warmed),
    });
    if (
      route === "pictureFromTool" &&
      (warmed instanceof Error || !PROBE.says.test(warmed.answer))
    ) {
      picturesInToolResult = false;
      keep({ note: "工具结果里的图没被看到，改成图跟在工具结果后面" });
    }
  }

  const lines: { route: Route; answerMs: number | null; usd: number; about: boolean }[] = [];
  for (let run = 1; run <= runs; run += 1)
    for (const item of [...QUESTIONS.map(caseOf), ...NOT_ABOUT_THE_PICTURE])
      for (const route of ROUTES) {
        if (route === "writtenByEye" && run > 1) continue;
        const said = await talk(route, item).catch((error: Error) => error);
        if (said instanceof Error) {
          keep({ route, id: item.id, run, error: said.message });
          if (said.message.includes("BUDGET")) throw said;
          continue;
        }
        keep({ route, id: item.id, run, ...said });
        lines.push({ route, about: "kind" in item, answerMs: said.answerMs, usd: said.usd });
      }

  const middle = (values: readonly number[]) =>
    [...values].sort((left, right) => left - right)[Math.floor((values.length - 1) / 2)] ?? null;
  const summary = {
    spentUsd: budget.spentUsd,
    routes: ROUTES.flatMap((route) =>
      [true, false].map((about) => {
        const mine = lines.filter((line) => line.route === route && line.about === about);
        const times = mine.flatMap(({ answerMs }) => (answerMs === null ? [] : [answerMs]));
        return {
          route,
          about,
          count: mine.length,
          answerMedianMs: middle(times),
          answerSlowestMs: Math.max(0, ...times),
          meanUsd: mine.reduce((sum, line) => sum + line.usd, 0) / Math.max(1, mine.length),
        };
      }),
    ),
  };
  writeFileSync(path.join(out, "routes.json"), `${JSON.stringify(summary, null, 2)}\n`);
  console.log(JSON.stringify(summary, null, 2));
}
