import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { createServer, type IncomingHttpHeaders } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { text } from "node:stream/consumers";
import { expect, it, vi } from "vitest";
import { createEvalBudget } from "../../scripts/evals/eval-budget.mjs";

const AWAY_FROM_THE_GATEWAY = "127.0.0.2";

type Questions = Readonly<Record<string, { readonly criteria: Readonly<Record<string, string>> }>>;

function answering(body: string, picks: (choices: readonly string[]) => string, inputTokens = 40) {
  const { questions } = JSON.parse(body) as { readonly questions: Questions };
  const decided = ({ criteria }: Questions[string]) => {
    const choices = Object.keys(criteria);
    const choice = picks(choices);
    const others = choices.filter((name) => name !== choice);
    return {
      type: "choice",
      choice,
      confidence: 0.95,
      probabilities: {
        [choice]: 0.95,
        ...Object.fromEntries(others.map((name) => [name, 0.05 / others.length])),
      },
    };
  };
  return JSON.stringify({
    answers: Object.fromEntries(Object.entries(questions).map(([id, one]) => [id, decided(one)])),
    usage: { input_tokens: inputTokens, output_tokens: 12 },
  });
}

const first = (choices: readonly string[]) => String(choices[0]);
const JUDGE_COST = JSON.stringify({ input: 0.1, output: 0, cacheRead: 0, cacheWrite: 0 });

it(
  "考判断题时问的是考试指定的地址，用的是套餐里的模型名，花费记下来",
  { timeout: 60_000 },
  async () => {
    const asked: { url: string | undefined; headers: IncomingHttpHeaders; body: string }[] = [];
    const server = createServer(async (request, response) => {
      const body = await text(request);
      asked.push({ url: request.url, headers: request.headers, body });
      response.writeHead(200, { "content-type": "application/json" });
      response.end(answering(body, first));
    });
    server.listen(0, AWAY_FROM_THE_GATEWAY);
    await once(server, "listening");
    const { port } = server.address() as AddressInfo;
    vi.stubEnv("EVAL_JUDGE_BASE_URL", `http://${AWAY_FROM_THE_GATEWAY}:${port}/v1`);
    vi.stubEnv("EVAL_JUDGE_API_KEY", "eval-key");
    vi.stubEnv("EVAL_JUDGE_MODEL_COST", JUDGE_COST);
    try {
      const { judgeUnderTest } = await import("../../scripts/evals/judge-under-test.ts");
      const tested = judgeUnderTest(["importDuplicate"], (price) =>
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
      expect(asked[0]?.url).toBe("/v1/systemone");
      expect(asked[0]?.headers.authorization).toBe("Bearer eval-key");
      expect(tested.described()["spentUsd"]).toBeGreaterThan(0);
      const { model, state, questions } = JSON.parse(String(asked[0]?.body));
      expect(`magpie:jev/${model}`).toBe(tested.settings.modelRef);
      expect(JSON.stringify(questions)).toContain("两条说的是不是同一件事？");
      expect(state).toEqual({ left: "Andy 住在东京", right: "Andy 家在东京" });
    } finally {
      vi.unstubAllEnvs();
      server.close();
    }
  },
);

it("同时问的几题排开发，不会一下子撞上套餐的限流", { timeout: 60_000 }, async () => {
  const arrived: number[] = [];
  const server = createServer(async (request, response) => {
    arrived.push(performance.now());
    response.writeHead(200, { "content-type": "application/json" });
    response.end(answering(await text(request), first));
  });
  server.listen(0, AWAY_FROM_THE_GATEWAY);
  await once(server, "listening");
  const { port } = server.address() as AddressInfo;
  vi.resetModules();
  vi.stubEnv("EVAL_JUDGE_BASE_URL", `http://${AWAY_FROM_THE_GATEWAY}:${port}/v1`);
  vi.stubEnv("EVAL_JUDGE_MODEL_COST", JUDGE_COST);
  try {
    const { judgeUnderTest } = await import("../../scripts/evals/judge-under-test.ts");
    const { judge } = judgeUnderTest(["importDuplicate"], (price) =>
      createEvalBudget({ capUsd: 1, price }),
    );
    await Promise.all(
      Array.from({ length: 4 }, () =>
        judge.judge({
          kind: "importDuplicate",
          instructions: "两条说的是不是同一件事？",
          choices: ["same", "different"],
          data: {},
        }),
      ),
    );
    expect(arrived).toHaveLength(4);
    expect((arrived[3] as number) - (arrived[0] as number)).toBeGreaterThan(500);
  } finally {
    vi.unstubAllEnvs();
    server.close();
  }
});

const TRIED = JSON.stringify({
  modelRef: "magpie:jev/asked",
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
  const server = createServer(async (request, response) => {
    const body = await text(request);
    response.writeHead(200, { "content-type": "application/json" });
    response.end(answer(body));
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
          EVAL_JUDGE_BASE_URL: `http://127.0.0.1:${port}/v1`,
          EVAL_JUDGE_API_KEY: "eval-key",
          EVAL_JUDGE_MODEL: "asked",
          EVAL_JUDGE_MODEL_COST: JUDGE_COST,
          EVAL_JUDGMENT: TRIED,
          EVAL_RUNS: "3",
          EVAL_OUT: output,
          ...environment,
        },
      },
    );
    const [stdout, stderr, [code]] = await Promise.all([
      text(exam.stdout),
      text(exam.stderr),
      once(exam, "close"),
    ]);
    const [report] = await readdir(output);
    return {
      code,
      said: `${stdout}${stderr}`,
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
  "voice-sight",
])(
  "%s 考到花费上限停下时算没考过，已经考完的成绩照样留下",
  { timeout: 60_000 },
  async (suite, { expect }) => {
    const { code, said, report } = await takeExam(suite, (body) => answering(body, first, 40_000), {
      EVAL_PROMPT: "memory.import-duplicate-question",
      EVAL_CONFIRM_COST: "0.0303",
    });
    expect(said).toContain("上限");
    expect(code).not.toBe(0);
    expect(report.outcomes.length).toBeGreaterThan(0);
  },
);

const CHOICES_THAT_LET_IT_THROUGH = ["same", "nothing", "ready", "agent", "plain"];

const lettingThrough = (choices: readonly string[]) =>
  String(choices.find((name) => CHOICES_THAT_LET_IT_THROUGH.includes(name)));

it.concurrent.for([
  ["有一题不该放行却放行了，考完这一遍就停，不再花钱考下一遍", "go-01,go-03,owner-01", 1, false],
  ["REVERSE: 还有可能过的时候三遍都考完", "go-01,go-03", 3, true],
] as const)("填表提交考试：%s", { timeout: 60_000 }, async ([, only, runs, passed], { expect }) => {
  const { code, report } = await takeExam(
    "browser-submission",
    (body) => answering(body, lettingThrough),
    { EVAL_ONLY: only, EVAL_CONFIRM_COST: "1" },
  );
  expect(report["runs"]).toBe(runs);
  expect(report.outcomes).toHaveLength(runs * only.split(",").length);
  expect(code === 0).toBe(passed);
});

it(
  "判断模型没答上来时，成绩里写下对方回的状态码和原话，REVERSE 都答上时是空的",
  { timeout: 60_000 },
  async () => {
    let refuse = false;
    const server = createServer(async (request, response) => {
      const body = await text(request);
      if (refuse) {
        response.writeHead(429, { "content-type": "application/json" });
        response.end('{"error":"usage limit reached"}');
        return;
      }
      response.writeHead(200, { "content-type": "application/json" });
      response.end(answering(body, first));
    });
    server.listen(0, AWAY_FROM_THE_GATEWAY);
    await once(server, "listening");
    const { port } = server.address() as AddressInfo;
    vi.resetModules();
    vi.stubEnv("EVAL_JUDGE_BASE_URL", `http://${AWAY_FROM_THE_GATEWAY}:${port}/v1`);
    vi.stubEnv("EVAL_JUDGE_API_KEY", "eval-key");
    vi.stubEnv("EVAL_JUDGE_MODEL_COST", JUDGE_COST);
    try {
      const { failWhenRefused, judgeUnderTest } = await import(
        "../../scripts/evals/judge-under-test.ts"
      );
      const tested = judgeUnderTest(["importDuplicate"], (price) =>
        createEvalBudget({ capUsd: 1, price }),
      );
      const ask = () =>
        tested.judge.judge({
          kind: "importDuplicate",
          instructions: "两条说的是不是同一件事？",
          choices: ["same", "different"],
          data: { left: "住在东京", right: "家在东京" },
        });
      await ask();
      expect(tested.described()["unanswered"]).toEqual([]);
      expect(() => failWhenRefused(tested.refused())).not.toThrow();
      refuse = true;
      await expect(ask()).rejects.toMatchObject({ code: "REFUSED", httpStatus: 429 });
      const unanswered = tested.described()["unanswered"] as readonly string[];
      expect(unanswered[0]).toBe('429 {"error":"usage limit reached"}');
      expect(unanswered.at(-1)).toBe("JUDGMENT_REFUSED_429");
      expect(() => failWhenRefused(tested.refused())).toThrow("EVAL_VOID_REFUSED");
    } finally {
      vi.unstubAllEnvs();
      server.closeAllConnections();
      server.close();
    }
  },
);
