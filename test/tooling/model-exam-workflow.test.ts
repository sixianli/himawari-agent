import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parse } from "yaml";
import { MODEL_JOB_NEEDS } from "../../apps/agent-service/src/model-jobs.ts";
import { namedExam } from "../../scripts/evals/exam-plan.mjs";

const repository = path.resolve(import.meta.dirname, "../..");
const workflow = parse(
  readFileSync(path.join(repository, ".github/workflows/model-exam-daily.yml"), "utf8"),
);
const examine = workflow.jobs.exam.steps.find((step: { env?: Record<string, string> }) =>
  Boolean(step.env?.["EVAL_API_KEY"]),
);
const PLANNED = namedExam({
  candidates: {
    mainSuite: "hard-task",
    answering: "small",
    models: [
      {
        model: "small",
        provider: "opencode-go",
        messagesEndpoint: true,
        cost: { input: 1, output: 1, cacheRead: 1, cacheWrite: 1 },
        contextWindow: 1,
        maxTokens: 1,
        thinkingLevels: ["low"],
        mainThinkingLevel: "low",
      },
    ],
  },
  suites: [{ id: "hard-task", questionIds: ["q1"] }],
  named: { suite: "hard-task", model: "small", effort: "", only: "", capUsd: "1" },
}).exams[0] as Record<string, string>;
const directories: string[] = [];
afterEach(() => {
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

function sit(env: Record<string, string>, round: unknown) {
  const checkout = mkdtempSync(path.join(tmpdir(), "model-exam-"));
  directories.push(checkout);
  mkdirSync(path.join(checkout, "scripts/evals"), { recursive: true });
  const rounds = path.join(checkout, "rounds.jsonl");
  writeFileSync(
    path.join(checkout, "scripts/evals/eval.mjs"),
    [
      'import { writeFileSync } from "node:fs";',
      'writeFileSync("asked.json", JSON.stringify(process.argv.slice(2)));',
      `writeFileSync(process.env.ROUNDS, ${JSON.stringify(`${JSON.stringify(round)}\n`)});`,
    ].join("\n"),
  );
  const child = spawnSync("bash", ["-e", "-o", "pipefail", "-c", examine.run], {
    cwd: checkout,
    encoding: "utf8",
    env: {
      PATH: process.env["PATH"],
      HOME: checkout,
      EVAL_API_KEY: "loopback-fixture-key",
      EVAL_MODEL: "small",
      EVAL_LOG_DIR: path.join(checkout, "logs"),
      ROUNDS: rounds,
      CAP_USD: "0.5",
      GITHUB_STEP_SUMMARY: path.join(checkout, "summary"),
      ...env,
    },
  });
  return { child, checkout };
}

const sat = {
  exam: { model: "small", thinkingLevel: "low", questionsInSet: 2 },
  questions: [
    { id: "q1", ok: true, ms: 1, usd: 0.1 },
    { id: "q2", ok: false, ms: 1, usd: 0.2 },
  ],
};

describe("每天看一次目录、出了新款自动考的工作流", () => {
  it("排好的每一场都考，一场一场来，一场没考完就停", () => {
    const { exam } = workflow.jobs;
    expect(workflow.on.schedule).toHaveLength(1);
    expect(exam.strategy).toMatchObject({ "max-parallel": 1, "fail-fast": true });
    const asked = JSON.stringify(exam).matchAll(/matrix\.exam\.([a-z_]+)/gu);
    expect([...new Set([...asked].map(([, field]) => field))].sort()).toEqual(
      Object.keys(PLANNED).sort(),
    );
  });

  it("REVERSE: 没排出考试就不开考；排考试的那一步碰不到生产机的钥匙，读生产机的那一步碰不到模型密钥", () => {
    expect(workflow.jobs.exam.if).toContain("!= '[]'");
    expect(workflow.jobs.plan.environment).toBeUndefined();
    expect(JSON.stringify(workflow.jobs.plan)).not.toContain("PROD_");
    expect(JSON.stringify(workflow.jobs.candidates)).not.toContain("EVAL_");
  });

  it("套餐额度不够就写明原因、不排考试，不把这次运行弄红", () => {
    const quota = workflow.jobs.plan.steps.find(({ id }: { id?: string }) => id === "quota");
    const directory = mkdtempSync(path.join(tmpdir(), "model-exam-quota-"));
    directories.push(directory);
    const output = path.join(directory, "output");
    const child = spawnSync("bash", ["--noprofile", "--norc", "-eo", "pipefail", "-c", quota.run], {
      cwd: repository,
      encoding: "utf8",
      env: {
        PATH: process.env["PATH"],
        GITHUB_OUTPUT: output,
        GITHUB_STEP_SUMMARY: path.join(directory, "summary"),
      },
    });
    expect(child.status, child.stderr).toBe(0);
    expect(readFileSync(output, "utf8")).toBe("left=false\n");
    const plan = workflow.jobs.plan.steps.find(({ id }: { id?: string }) => id === "plan");
    expect(plan.if).toContain("steps.quota.outputs.left == 'true'");
    expect(workflow.jobs.exam.if).toContain("exams != ''");
  });
});

describe("考模型的工作流", () => {
  it("按活挑模型用到的每套题都考得了，主对话的难题也在", () => {
    const { options } = workflow.on.workflow_dispatch.inputs.suite;
    expect([...options].sort()).toEqual(
      ["auto", "hard-task", ...Object.values(MODEL_JOB_NEEDS).map(({ suite }) => suite)].sort(),
    );
  });

  it("考完写出答对几道、花了多少，并按写明的上限开考", () => {
    const { child, checkout } = sit({ SUITE: "memory-dream" }, sat);
    expect(child.status, child.stderr).toBe(0);
    expect(child.stdout).toContain("small：考了 2/2 题，答对 1 道，每遍合计 0.300 美元");
    expect(JSON.parse(readFileSync(path.join(checkout, "asked.json"), "utf8"))).toEqual(
      expect.arrayContaining(["--exam", "--max-usd", "0.5"]),
    );
  });

  it("REVERSE: 没考完就报红，成绩送不到生产机", () => {
    expect(sit({ SUITE: "memory-dream" }, { questions: null }).child.status).not.toBe(0);
  });

  it("后一场没考完，前面考完的成绩照样一场一场送到；有一场没送到就报红", () => {
    const { record } = workflow.jobs;
    expect(record.if).toContain("!cancelled()");
    const send = record.steps.find(({ run }: { run?: string }) => run?.includes("ops eval-record"));
    const sendRounds = (refused: string) => {
      const checkout = mkdtempSync(path.join(tmpdir(), "model-exam-record-"));
      directories.push(checkout);
      mkdirSync(path.join(checkout, "scripts/evals"), { recursive: true });
      mkdirSync(path.join(checkout, "bin"));
      writeFileSync(
        path.join(checkout, "scripts/evals/round-transport.mjs"),
        'import { readFileSync } from "node:fs"; process.stdout.write(readFileSync(process.argv[3]));',
      );
      writeFileSync(
        path.join(checkout, "bin/ssh"),
        `#!/bin/bash\nround=$(cat)\necho "$round" >> sent\n[ "$round" != "${refused}" ]\n`,
        { mode: 0o755 },
      );
      for (const round of ["0", "1"]) {
        const directory = path.join(checkout, "exam", `model-exam-round-${round}`);
        mkdirSync(directory, { recursive: true });
        writeFileSync(path.join(directory, "rounds.jsonl"), `round-${round}\n`);
      }
      const child = spawnSync("bash", ["-e", "-o", "pipefail", "-c", send.run], {
        cwd: checkout,
        encoding: "utf8",
        env: {
          PATH: `${path.join(checkout, "bin")}:${process.env["PATH"]}`,
          PROD_HOST: "production.invalid",
          RUNNER_TEMP: checkout,
          GITHUB_STEP_SUMMARY: path.join(checkout, "summary"),
        },
      });
      return { status: child.status, sent: readFileSync(path.join(checkout, "sent"), "utf8") };
    };
    expect(sendRounds("")).toEqual({ status: 0, sent: "round-0\nround-1\n" });
    expect(sendRounds("round-0")).toEqual({ status: 1, sent: "round-0\nround-1\n" });
  });

  it("拿着模型密钥的那一步碰不到生产机的钥匙，送成绩的那一步碰不到模型密钥", () => {
    expect(workflow.jobs.exam.environment).toBeUndefined();
    expect(JSON.stringify(workflow.jobs.exam)).not.toContain("PROD_");
    expect(JSON.stringify(workflow.jobs.record)).not.toContain("EVAL_");
  });
});

describe("评测要电脑的工作流", () => {
  const started = readdirSync(path.join(repository, ".github/workflows"))
    .filter((name) => name.endsWith(".yml"))
    .flatMap((name) => {
      const text = readFileSync(path.join(repository, ".github/workflows", name), "utf8");
      return [...text.matchAll(/bash scripts\/evals\/start-eval-computers\.sh (.+)/gu)].map(
        ([, line = ""]) => ({ name, text, given: line.match(/"(?:\$\([^)]*\)|[^"])*"/gu) ?? [] }),
      );
    });

  it("起电脑服务的那一步，给的参数和脚本要的一样多，用到的镜像前面都写好了", () => {
    const script = readFileSync(
      path.join(repository, "scripts/evals/start-eval-computers.sh"),
      "utf8",
    );
    const wanted = Number(script.match(/"\$#" == (\d+)/u)?.[1]);
    expect(started.map(({ name }) => name)).toContain("model-exam-daily.yml");
    for (const { name, text, given } of started) {
      expect(given, name).toHaveLength(wanted);
      for (const [, variable] of given.join(" ").matchAll(/\$(HIMAWARI_EVAL_\w+)/gu))
        expect(text, name).toContain(`echo "${variable}=`);
    }
  });
});
