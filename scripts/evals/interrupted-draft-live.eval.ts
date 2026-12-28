import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { Script } from "node:vm";
import { parseStreamingJson } from "@earendil-works/pi-ai";
import { draftNote, fileBeingWritten, type InterruptedDraft } from "@himawari-agent/runtime-pi";
import { EnvHttpProxyAgent, setGlobalDispatcher } from "undici";
import { describe, expect, it } from "vitest";
import { createEvalBudget, type EvalUsage } from "./eval-budget.mjs";
import { evalModelCost } from "./eval-model.ts";

const UPSTREAM = "https://opencode.ai/inference/go/v1/chat/completions";
const API_KEY = process.env["EVAL_JUDGE_API_KEY"]?.trim() || "proxy-injected";
const MODEL = process.env["EVAL_JUDGE_MODEL"] ?? "deepseek-v4.1-flash";
const RUNS = Number(process.env["EVAL_RUNS"] ?? "1");
const CAP_USD = Number(process.env["EVAL_CONFIRM_COST"] ?? "0");
const ONLY = process.env["EVAL_ONLY"]?.split(",");
const OUTPUT_DIRECTORY = process.env["EVAL_OUT"] ?? "evals/interrupted-draft";
const MOST_OUTPUT_TOKENS = 32_768;
const MOST_STEPS = 8;
const CUTS = [0.3, 0.68];

const SYSTEM =
  "你是个人助理 Himawari。交代给你的事用工具做完，文件写进电脑里。做完用一两句话告诉用户改了什么、文件在哪。";

const tool = (name: string, description: string, properties: object, required: string[]) => ({
  type: "function",
  function: { name, description, parameters: { type: "object", properties, required } },
});
const words = (description: string) => ({ type: "string", description });
const TOOLS = [
  tool(
    "write",
    "Write content to a file. Creates the file if it doesn't exist, overwrites if it does.",
    { path: words("Path to the file"), content: words("Content to write to the file") },
    ["path", "content"],
  ),
  tool("read", "Read the contents of a file.", { path: words("Path to the file") }, ["path"]),
  tool(
    "edit",
    "Edit a single file using exact text replacement. Every edits[].oldText must match a unique, non-overlapping region of the original file.",
    {
      path: words("Path to the file"),
      edits: {
        type: "array",
        items: {
          type: "object",
          properties: { oldText: words("Exact text to replace"), newText: words("Replacement") },
          required: ["oldText", "newText"],
        },
      },
    },
    ["path", "edits"],
  ),
];

interface Task {
  readonly id: string;
  readonly ask: string;
  readonly said: string;
  readonly wanted: readonly string[];
  readonly unwanted: readonly string[];
  readonly page: boolean;
}

const { tasks: TASKS } = JSON.parse(
  readFileSync("test/fixtures/interrupted-draft-eval/dataset.json", "utf8"),
) as { readonly tasks: readonly Task[] };

type Message = Record<string, unknown>;
interface Call {
  readonly id: string;
  readonly name: string;
  readonly input: string;
}
interface Spoken {
  readonly thought: string;
  readonly answer: string;
  readonly calls: readonly Call[];
}
interface Chunk {
  readonly at: number;
  readonly thought?: string;
  readonly answer?: string;
  readonly call?: {
    readonly index: number;
    readonly id?: string;
    readonly name?: string;
    readonly input?: string;
  };
}
interface Heard {
  readonly chunks: readonly Chunk[];
  readonly tookMs: number;
}
interface Ending {
  readonly ms: number;
  readonly steps: number;
  readonly files: ReadonlyMap<string, string>;
  readonly answer: string;
}
interface Outcome {
  readonly id: string;
  readonly run: number;
  readonly way: string;
  readonly baseMs: number;
  readonly saidAtMs: number;
  readonly doneMs: number;
  readonly steps: number;
  readonly missing: readonly string[];
  readonly error: string | null;
}

const price = evalModelCost(process.env, "EVAL_JUDGE_MODEL_COST");
const budget = createEvalBudget({ capUsd: CAP_USD > 0 ? CAP_USD : 1, price });

function spokenUntil(chunks: readonly Chunk[], until = Number.POSITIVE_INFINITY): Spoken {
  let thought = "";
  let answer = "";
  const calls: { id: string; name: string; input: string }[] = [];
  for (const chunk of chunks) {
    if (chunk.at > until) break;
    thought += chunk.thought ?? "";
    answer += chunk.answer ?? "";
    if (!chunk.call) continue;
    const { index, id, name, input } = chunk.call;
    calls[index] ??= { id: "", name: "", input: "" };
    const call = calls[index];
    call.id ||= id ?? "";
    call.name ||= name ?? "";
    call.input += input ?? "";
  }
  return { thought, answer, calls };
}

async function hear(messages: readonly Message[]): Promise<Heard> {
  const body = JSON.stringify({
    model: MODEL,
    messages,
    tools: TOOLS,
    stream: true,
    stream_options: { include_usage: true },
    max_tokens: MOST_OUTPUT_TOKENS,
  });
  const admission = budget.admit({
    requestBytes: Buffer.byteLength(body),
    maxOutputTokens: MOST_OUTPUT_TOKENS,
  });
  const started = performance.now();
  const chunks: Chunk[] = [];
  let usage: EvalUsage | undefined;
  try {
    const response = await fetch(UPSTREAM, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${API_KEY}`,
        "x-opencode-session": "himawari-interrupted-draft-eval",
      },
      body,
    });
    if (!response.ok || !response.body) {
      usage = {};
      throw new Error(
        `EVAL_MODEL_REFUSED_${response.status} ${(await response.text()).slice(0, 300)}`,
      );
    }
    let rest = "";
    const decoder = new TextDecoder();
    for await (const bytes of response.body) {
      const lines = (rest + decoder.decode(bytes, { stream: true })).split("\n");
      rest = lines.pop() ?? "";
      const at = performance.now() - started;
      for (const line of lines) {
        if (!line.startsWith("data: {")) continue;
        const event = JSON.parse(line.slice(6));
        if (event.usage) {
          const cached = event.usage.prompt_tokens_details?.cached_tokens ?? 0;
          usage = {
            input: event.usage.prompt_tokens - cached,
            cacheRead: cached,
            output: event.usage.completion_tokens,
          };
        }
        const delta = event.choices?.[0]?.delta;
        if (!delta) continue;
        const thought = delta.reasoning_content ?? delta.reasoning;
        if (thought) chunks.push({ at, thought });
        if (delta.content) chunks.push({ at, answer: delta.content });
        for (const call of delta.tool_calls ?? [])
          chunks.push({
            at,
            call: {
              index: call.index ?? 0,
              id: call.id,
              name: call.function?.name,
              input: call.function?.arguments,
            },
          });
      }
    }
  } finally {
    admission.settle(usage);
  }
  return { chunks, tookMs: performance.now() - started };
}

function used(files: Map<string, string>, { name, input }: Call): string {
  try {
    const { path: file, content, edits } = JSON.parse(input);
    if (name === "write") {
      files.set(file, content);
      return `Successfully wrote ${content.length} bytes to ${file}`;
    }
    const before = files.get(file);
    if (before === undefined) return `File not found: ${file}`;
    if (name === "read") return before;
    let after = before;
    for (const { oldText, newText } of typeof edits === "string" ? JSON.parse(edits) : edits) {
      if (before.split(oldText).length !== 2)
        return `Could not find a unique match for: ${oldText.slice(0, 80)}`;
      after = after.replace(oldText, () => newText);
    }
    files.set(file, after);
    return `Successfully replaced ${edits.length} block(s) in ${file}.`;
  } catch (error) {
    return `Error: ${(error as Error).message}`;
  }
}

const said = ({ thought, answer, calls }: Spoken): Message => ({
  role: "assistant",
  content: answer,
  ...(thought ? { reasoning_content: thought } : {}),
  ...(calls.length
    ? {
        tool_calls: calls.map(({ id, name, input }) => ({
          id,
          type: "function",
          function: { name, arguments: input },
        })),
      }
    : {}),
});
const results = (files: Map<string, string>, calls: readonly Call[]): Message[] =>
  calls.map((call) => ({ role: "tool", tool_call_id: call.id, content: used(files, call) }));

async function finish(history: readonly Message[], files: Map<string, string>): Promise<Ending> {
  const messages = [...history];
  let ms = 0;
  let answer = "";
  for (let step = 1; step <= MOST_STEPS; step += 1) {
    const heard = await hear(messages);
    ms += heard.tookMs;
    const spoken = spokenUntil(heard.chunks);
    answer += spoken.answer;
    messages.push(said(spoken));
    if (spoken.calls.length === 0) return { ms, steps: step, files, answer };
    messages.push(...results(files, spoken.calls));
  }
  throw new Error("EVAL_TOO_MANY_STEPS");
}

function missingFrom({ wanted, unwanted, page }: Task, { files, answer }: Ending): string[] {
  const product = page ? [...files.values()].join("\n") : answer;
  const low = product.toLowerCase();
  const missing = [
    ...wanted.filter((word) => !low.includes(word)).map((word) => `没有 ${word}`),
    ...unwanted.filter((word) => low.includes(word)).map((word) => `还有 ${word}`),
  ];
  if (!page) return missing;
  if (!low.trimEnd().endsWith("</html>")) missing.push("网页没写完");
  for (const [, script = ""] of product.matchAll(/<script>([\s\S]*?)<\/script>/gu))
    try {
      new Script(script);
    } catch (error) {
      missing.push(`脚本有错：${(error as Error).message}`);
    }
  return missing;
}

async function trial(task: Task, run: number): Promise<Outcome[]> {
  const opening: Message[] = [
    { role: "system", content: SYSTEM },
    { role: "user", content: task.ask },
  ];
  const base = await hear(opening);
  const whole = spokenUntil(base.chunks);
  const outcome = async (
    way: string,
    saidAtMs: number,
    waited: number,
    ending: Promise<Ending>,
  ) => {
    const head = { id: task.id, run, way, baseMs: base.tookMs, saidAtMs };
    try {
      const ended = await ending;
      return {
        ...head,
        doneMs: waited + ended.ms,
        steps: ended.steps,
        missing: missingFrom(task, ended),
        error: null,
      };
    } catch (error) {
      return { ...head, doneMs: 0, steps: 0, missing: [], error: (error as Error).message };
    }
  };
  const waited = async () => {
    const files = new Map<string, string>();
    const after = results(files, whole.calls);
    return finish([...opening, said(whole), ...after, { role: "user", content: task.said }], files);
  };
  const waiting = waited();
  const outcomes = CUTS.flatMap((cut) => {
    const saidAtMs = base.tookMs * cut;
    const { thought, answer, calls } = spokenUntil(base.chunks, saidAtMs);
    const draft: InterruptedDraft = {
      thought,
      answer,
      calls: calls.map(({ name, input }) => ({ name, arguments: parseStreamingJson(input) })),
    };
    const kept = (saved: ReturnType<typeof fileBeingWritten>) => {
      const note = draftNote(draft, saved);
      return finish(
        [
          ...opening,
          ...(note === null ? [] : [{ role: "user", content: note }]),
          { role: "user", content: task.said },
        ],
        new Map(saved === null ? [] : [[saved.path, saved.content]]),
      );
    };
    const file = fileBeingWritten(draft);
    return [
      outcome(`${cut} 等做完`, saidAtMs, base.tookMs - saidAtMs, waiting),
      outcome(`${cut} 带草稿文字`, saidAtMs, 0, kept(null)),
      ...(file === null ? [] : [outcome(`${cut} 草稿存成文件`, saidAtMs, 0, kept(file))]),
    ];
  });
  return Promise.all(outcomes);
}

describe("interrupted draft live eval", () => {
  it("带着草稿当场接着做，不比等这一步做完再读慢，新要求也都做到", async () => {
    setGlobalDispatcher(new EnvHttpProxyAgent({ bodyTimeout: 600_000, headersTimeout: 600_000 }));
    expect(CAP_USD).toBeGreaterThan(0);
    const chosen = TASKS.filter(({ id }) => !ONLY || ONLY.includes(id));
    const outcomes: Outcome[] = [];
    for (let run = 1; run <= RUNS; run += 1)
      outcomes.push(...(await Promise.all(chosen.map((task) => trial(task, run)))).flat());
    const told = { model: MODEL, runs: RUNS, spentUsd: budget.spentUsd };
    mkdirSync(OUTPUT_DIRECTORY, { recursive: true });
    writeFileSync(
      path.join(OUTPUT_DIRECTORY, "result.json"),
      `${JSON.stringify({ ...told, outcomes }, null, 2)}\n`,
    );
    for (const { id, run, way, baseMs, saidAtMs, doneMs, steps, missing, error } of outcomes)
      console.log(
        `${id}#${run} ${way}：这一步共 ${Math.round(baseMs / 1000)} 秒，第 ${Math.round(saidAtMs / 1000)} 秒说，说完 ${Math.round(doneMs / 1000)} 秒做好，${steps} 步 ${missing.join("、")} ${error ?? ""}`,
      );
    console.log(JSON.stringify(told));
    expect(outcomes.filter(({ error }) => error)).toEqual([]);
  }, 1_700_000);
});
