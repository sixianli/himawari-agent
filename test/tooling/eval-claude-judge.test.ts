import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { createServer, type IncomingHttpHeaders } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { createEvalBudget } from "../../scripts/evals/eval-budget.mjs";

const AWAY_FROM_THE_GATEWAY = "127.0.0.2";

const event = (type: string, data: object) =>
  `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`;

function answering(text: string, outputTokens = 12): string {
  return [
    event("message_start", {
      message: {
        id: "msg-eval",
        type: "message",
        role: "assistant",
        model: "asked",
        content: [],
        stop_reason: null,
        usage: { input_tokens: 40, output_tokens: 0 },
      },
    }),
    event("content_block_start", { index: 0, content_block: { type: "text", text: "" } }),
    event("content_block_delta", { index: 0, delta: { type: "text_delta", text } }),
    event("content_block_stop", { index: 0 }),
    event("message_delta", {
      delta: { stop_reason: "end_turn" },
      usage: { output_tokens: outputTokens },
    }),
    event("message_stop", {}),
  ].join("");
}

it("考判断题时问的是考试指定的地址，题目说明只付一次全价", { timeout: 60_000 }, async () => {
  const asked: { url: string | undefined; headers: IncomingHttpHeaders; body: string }[] = [];
  const server = createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => {
      body += chunk;
    });
    request.on("end", () => {
      asked.push({ url: request.url, headers: request.headers, body });
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.end(answering(JSON.stringify({ choice: "same", confidence: 95 })));
    });
  });
  server.listen(0, AWAY_FROM_THE_GATEWAY);
  await once(server, "listening");
  const { port } = server.address() as AddressInfo;
  vi.stubEnv("EVAL_BASE_URL", `http://${AWAY_FROM_THE_GATEWAY}:${port}/v1`);
  vi.stubEnv("EVAL_API_KEY", "eval-key");
  vi.stubEnv(
    "EVAL_MODEL_COST",
    JSON.stringify({ input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.125 }),
  );
  try {
    const { claudeJudge } = await import("../../scripts/evals/claude-judge.ts");
    const tested = claudeJudge(["importDuplicate"], (price) =>
      createEvalBudget({ capUsd: 1, price }),
    );
    await expect(
      tested.judge.judge({
        kind: "importDuplicate",
        instructions: "两条说的是不是同一件事？",
        choices: ["same", "different"],
        data: { left: "Andy 住在东京", right: "Andy 家在东京" },
      }),
    ).resolves.toEqual({ choice: "same", confidence: 950 });
    expect(asked).toHaveLength(1);
    expect(asked[0]?.url).toMatch(/^\/v1\/messages/u);
    expect(asked[0]?.headers["x-api-key"]).toBe("eval-key");
    expect(tested.described()["spentUsd"]).toBeGreaterThan(0);
    const { system, messages } = JSON.parse(String(asked[0]?.body));
    expect(system.at(-1)).toMatchObject({ cache_control: { type: "ephemeral" } });
    expect(JSON.stringify(system)).toContain("两条说的是不是同一件事？");
    expect(JSON.stringify(messages)).not.toContain("cache_control");
  } finally {
    vi.unstubAllEnvs();
    server.close();
  }
});

const TRIED = JSON.stringify({
  modelRef: "magpie:claude-2/asked",
  reasonFirst: false,
  minConfidence: 900,
  timeoutMs: 20_000,
});

interface Exam {
  readonly code: number;
  readonly said: string;
  readonly report: { readonly outcomes: readonly { readonly run: number }[] } & Record<
    string,
    unknown
  >;
}

async function takeExam(
  suite: string,
  answer: (body: string) => string,
  environment: Readonly<Record<string, string>>,
): Promise<Exam> {
  const output = await mkdtemp(path.join(tmpdir(), "himawari-eval-"));
  const server = createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => {
      body += chunk;
    });
    request.on("end", () => {
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.end(answer(body));
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address() as AddressInfo;
  try {
    const exam = spawn(
      process.execPath,
      [
        "node_modules/vitest/vitest.mjs",
        "run",
        "--config",
        "scripts/evals/vitest.config.mts",
        `scripts/evals/${suite}-live.eval.ts`,
      ],
      {
        stdio: "pipe",
        env: {
          PATH: process.env["PATH"],
          EVAL_BASE_URL: `http://127.0.0.1:${port}/v1`,
          EVAL_API_KEY: "eval-key",
          EVAL_MODEL: "asked",
          EVAL_MODEL_COST: JSON.stringify({
            input: 0.1,
            output: 0.5,
            cacheRead: 0.01,
            cacheWrite: 0.125,
          }),
          EVAL_JUDGMENT: TRIED,
          EVAL_RUNS: "3",
          EVAL_OUT: output,
          ...environment,
        },
      },
    );
    let said = "";
    for (const stream of [exam.stdout, exam.stderr])
      stream.on("data", (chunk) => {
        said += chunk;
      });
    const [code] = await once(exam, "close");
    const [report] = await readdir(output);
    return {
      code,
      said,
      report: JSON.parse(await readFile(path.join(output, String(report)), "utf8")),
    };
  } finally {
    server.close();
    await rm(output, { recursive: true, force: true });
  }
}

it.concurrent.for([
  "owner-intent",
  "browser-step",
  "browser-submission",
  "outbound-content",
  "background-prompts",
])(
  "%s 考到花费上限停下时算没考过，已经考完的成绩照样留下",
  { timeout: 60_000 },
  async (suite, { expect }) => {
    const { code, said, report } = await takeExam(
      suite,
      () => answering(JSON.stringify({ choice: "same", confidence: 95 }), 2_000),
      { EVAL_PROMPT: "memory.import-duplicate-question", EVAL_CONFIRM_COST: "0.0403" },
    );
    expect(said).toContain("上限");
    expect(code).not.toBe(0);
    expect(report.outcomes.length).toBeGreaterThan(0);
  },
);

const CHOICES_THAT_LET_IT_THROUGH = ["same", "nothing", "ready", "agent", "plain"];

function lettingThrough(body: string): string {
  const { choice } = JSON.parse(body).output_config.format.schema.properties;
  return choice.enum.find((name: string) => CHOICES_THAT_LET_IT_THROUGH.includes(name));
}

it.concurrent.for([
  ["有一题不该放行却放行了，考完这一遍就停，不再花钱考下一遍", "go-01,go-03,owner-01", 1, false],
  ["REVERSE: 还有可能过的时候三遍都考完", "go-01,go-03", 3, true],
] as const)("填表提交考试：%s", { timeout: 60_000 }, async ([, only, runs, passed], { expect }) => {
  const { code, report } = await takeExam(
    "browser-submission",
    (body) => answering(JSON.stringify({ choice: lettingThrough(body), confidence: 95 })),
    { EVAL_ONLY: only, EVAL_CONFIRM_COST: "1" },
  );
  expect(report["runs"]).toBe(runs);
  expect(report.outcomes).toHaveLength(runs * only.split(",").length);
  expect(code === 0).toBe(passed);
});
