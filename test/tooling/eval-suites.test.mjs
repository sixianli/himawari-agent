import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import {
  changedPromptIds,
  globMatches,
  prdFeatures,
  questionEntries,
  questionSha256,
  readSuites,
  resultProblems,
  selectSuites,
  unclaimedPrompts,
} from "../../scripts/evals/suites.mjs";

const repositoryRoot = join(dirname(fileURLToPath(import.meta.url)), "../..");
const roots = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const PRD = [
  "# PRD",
  '<a id="goal"></a>',
  "",
  "## 目标",
  '<a id="core"></a>',
  "",
  "## 核心功能",
  '<a id="conversation"></a>',
  "",
  "### 1. 对话",
  '<a id="memory"></a>',
  "",
  "### 2. 记忆",
  '<a id="supporting"></a>',
  "",
  "## 支撑",
  '<a id="voice"></a>',
  "",
  "### 语音",
  "",
].join("\n");

function suite(overrides = {}) {
  return {
    schema: "himawari-eval-suite.v1",
    title: "记忆检索",
    features: ["memory"],
    set: "regression",
    cost: "free",
    judge: "program",
    questions: ["evals/recall/questions.json"],
    watch: ["src/memory/**"],
    weekly: true,
    run: { command: "node run.mjs", trials: 1, budgetUsd: 0 },
    ...overrides,
  };
}

function fixture({ suites = { recall: suite() }, files = {}, prd = PRD } = {}) {
  const root = mkdtempSync(join(tmpdir(), "eval-suites-"));
  roots.push(root);
  const write = (relative, text) => {
    mkdirSync(dirname(join(root, relative)), { recursive: true });
    writeFileSync(join(root, relative), text);
  };
  if (prd !== null) write("docs/prd-v0.4.md", prd);
  write("evals/recall/questions.json", "[]");
  if (!("evals/budget.json" in files))
    write("evals/budget.json", JSON.stringify({ perRunUsd: 1, weeklyUsd: 4 }));
  write("src/memory/index.ts", "export {};\n");
  write("run.mjs", "process.exit(0);\n");
  for (const [name, manifest] of Object.entries(suites))
    if (manifest !== null)
      write(
        `evals/${name}/suite.json`,
        typeof manifest === "string" ? manifest : JSON.stringify(manifest),
      );
    else mkdirSync(join(root, "evals", name), { recursive: true });
  for (const [relative, text] of Object.entries(files)) write(relative, text);
  const git = (...args) => spawnSync("git", args, { cwd: root, encoding: "utf8" });
  git("init", "-q");
  git("add", "-A");
  return root;
}

function codes(errors) {
  return errors.map((error) => error.split(" ")[0]);
}

describe("PRD features", () => {
  it("takes the feature ids from the anchors under the core section only", () => {
    const root = fixture();
    expect(prdFeatures(root)).toEqual({
      file: "docs/prd-v0.4.md",
      features: ["conversation", "memory"],
    });
  });

  it("reads the real PRD's five core features", () => {
    expect(prdFeatures(repositoryRoot).features).toEqual([
      "conversation",
      "memory",
      "proactive",
      "apps",
      "onboarding",
    ]);
  });
});

describe("suites named in workflows", () => {
  const workflow = (line) => ({
    ".github/workflows/eval-after-deploy.yml": [
      "jobs:",
      "  eval:",
      "    steps:",
      "      - run: |",
      line,
      "",
    ].join("\n"),
  });

  it("rejects a workflow loop that names a suite with no directory", () => {
    const { errors } = readSuites(
      fixture({ files: workflow("          for suite in recall answer-eval; do") }),
    );
    expect(errors).toEqual([
      "EVAL_WORKFLOW_SUITE_UNKNOWN .github/workflows/eval-after-deploy.yml:5 要跑的题集 answer-eval 不存在或不能重跑（evals/answer-eval/suite.json 要有 run）",
    ]);
  });

  it("rejects a direct --suite naming a missing suite", () => {
    const { errors } = readSuites(
      fixture({
        files: workflow("          node scripts/evals/eval.mjs --suite missing --record"),
      }),
    );
    expect(codes(errors)).toEqual(["EVAL_WORKFLOW_SUITE_UNKNOWN"]);
  });

  it("accepts runnable suites and ignores a shell variable", () => {
    const { errors } = readSuites(
      fixture({
        files: workflow(
          '          for suite in recall; do node scripts/evals/eval.mjs --suite "$suite"; done',
        ),
      }),
    );
    expect(errors).toEqual([]);
  });
});

describe("suite manifests", () => {
  it("accepts a well-formed suite and derives its id from the directory", () => {
    const { suites, errors } = readSuites(fixture());
    expect(errors).toEqual([]);
    expect(suites.map((entry) => entry.id)).toEqual(["recall"]);
  });

  it("rejects a directory under evals/ that has no suite.json", () => {
    const { errors } = readSuites(fixture({ suites: { recall: suite(), loose: null } }));
    expect(codes(errors)).toEqual(["EVAL_SUITE_MISSING"]);
    expect(errors[0]).toContain("evals/loose");
  });

  it("rejects unknown fields, wrong values and broken JSON", () => {
    const { errors } = readSuites(
      fixture({
        suites: {
          recall: suite({ set: "smoke", extra: 1 }),
          broken: "{",
        },
      }),
    );
    expect(codes(errors).sort()).toEqual([
      "EVAL_SUITE_FIELD",
      "EVAL_SUITE_FIELD",
      "EVAL_SUITE_JSON",
    ]);
  });

  it("rejects a feature that is not a core feature in the PRD", () => {
    const { errors } = readSuites(fixture({ suites: { recall: suite({ features: ["voice"] }) } }));
    expect(codes(errors)).toEqual(["EVAL_SUITE_FEATURE"]);
  });

  it("rejects question files that do not exist and watch globs that match nothing", () => {
    const { errors } = readSuites(
      fixture({
        suites: {
          recall: suite({ questions: ["evals/recall/gone.json"], watch: ["src/nothing/**"] }),
        },
      }),
    );
    expect(codes(errors).sort()).toEqual(["EVAL_SUITE_QUESTIONS", "EVAL_SUITE_WATCH"]);
  });

  it("[I-261224-0ayh] REVERSE: rejects two question lists taken from one file", () => {
    const file = "evals/recall/questions.json";
    const questions = [
      { file, list: "asked", id: "id" },
      { file, list: "answered", id: "id" },
    ];
    const text = JSON.stringify({ asked: [{ id: "a" }], answered: [{ id: "b" }] });
    const { errors } = readSuites(
      fixture({ suites: { recall: suite({ questions }) }, files: { [file]: text } }),
    );
    expect(codes(errors)).toEqual(["EVAL_SUITE_QUESTIONS"]);
    expect(errors[0]).toContain("写了两次");
  });

  it("requires a budget for model suites and none for free suites", () => {
    const { errors } = readSuites(
      fixture({
        suites: {
          recall: suite({ cost: "model", judge: "model" }),
          other: suite({ run: { command: "node run.mjs", trials: 1, budgetUsd: 0.2 } }),
        },
      }),
    );
    expect(codes(errors)).toEqual(["EVAL_SUITE_RUN", "EVAL_SUITE_RUN"]);
  });

  it("requires a reason when a suite cannot be rerun, and no reason when it can", () => {
    const { errors } = readSuites(
      fixture({
        suites: {
          recall: suite({ run: null, watch: [] }),
          other: suite({ manual: "一次性实验" }),
        },
      }),
    );
    expect(codes(errors)).toEqual(["EVAL_SUITE_RUN", "EVAL_SUITE_RUN"]);
  });

  it("reports eval scripts that no suite runs", () => {
    const { errors } = readSuites(
      fixture({ files: { "scripts/evals/orphan-live.eval.ts": "export {};\n" } }),
    );
    expect(codes(errors)).toEqual(["EVAL_SCRIPT_ORPHAN"]);
    expect(errors[0]).toContain("scripts/evals/orphan-live.eval.ts");
  });

  it("requires a spending cap file with a per-run and a weekly cap", () => {
    const { errors } = readSuites(
      fixture({ files: { "evals/budget.json": JSON.stringify({ perRunUsd: 1 }) } }),
    );
    expect(codes(errors)).toEqual(["EVAL_BUDGET"]);
  });

  it("fails when there is not exactly one PRD", () => {
    const { errors } = readSuites(fixture({ prd: null }));
    expect(codes(errors)).toEqual(["EVAL_PRD"]);
  });

  it("passes on the repository's own suites", () => {
    expect(readSuites(repositoryRoot).errors).toEqual([]);
  });
});

describe("question hashes", () => {
  it("hash one question's content regardless of key order", () => {
    expect(questionSha256({ id: "r1", text: "a" })).toBe(questionSha256({ text: "a", id: "r1" }));
    expect(questionSha256({ id: "r1", text: "a" })).not.toBe(
      questionSha256({ id: "r1", text: "b" }),
    );
  });
});

const PROMPT_MANIFEST_FILES = {
  "packages/prompt-catalog/prompt-manifest.json": JSON.stringify({
    "chat.identity": { sha256: "a".repeat(64) },
    "chat.file-safety": { sha256: "b".repeat(64) },
    "memory.capture": { sha256: "c".repeat(64) },
  }),
};

describe("prompt claims", () => {
  it("accepts exact ids and dot-ending prefixes that match the prompt manifest", () => {
    const { errors } = readSuites(
      fixture({
        suites: { recall: suite({ prompts: ["chat.", "memory.capture"] }) },
        files: PROMPT_MANIFEST_FILES,
      }),
    );
    expect(errors).toEqual([]);
  });

  it("REVERSE: rejects a claim that matches no prompt and an empty claim list", () => {
    const missing = readSuites(
      fixture({
        suites: { recall: suite({ prompts: ["chat.gone", "tools."] }) },
        files: PROMPT_MANIFEST_FILES,
      }),
    );
    expect(codes(missing.errors)).toEqual(["EVAL_SUITE_PROMPTS", "EVAL_SUITE_PROMPTS"]);
    const empty = readSuites(
      fixture({ suites: { recall: suite({ prompts: [] }) }, files: PROMPT_MANIFEST_FILES }),
    );
    expect(codes(empty.errors)).toEqual(["EVAL_SUITE_FIELD"]);
  });

  it("finds changed, added and removed prompts from the two manifests' digests", () => {
    expect(
      changedPromptIds(
        { "chat.identity": "a", "chat.old": "x", "memory.capture": "c" },
        { "chat.identity": "z", "chat.new": "y", "memory.capture": "c" },
      ),
    ).toEqual(["chat.identity", "chat.new", "chat.old"]);
  });

  it("picks the suites that claim a changed prompt and lists the prompts nobody claims", () => {
    const suites = [
      { id: "talk", manifest: suite({ prompts: ["chat."], watch: ["src/talk/**"] }) },
      { id: "recall", manifest: suite({ prompts: ["memory.capture"] }) },
      { id: "plain", manifest: suite({ watch: ["src/plain/**"] }) },
    ];
    expect(
      selectSuites(suites, { changedFiles: [], changedPrompts: ["chat.file-safety"] }).map(
        (entry) => entry.id,
      ),
    ).toEqual(["talk"]);
    expect(selectSuites(suites, { changedFiles: [], changedPrompts: ["tools.recall"] })).toEqual(
      [],
    );
    expect(unclaimedPrompts(suites, ["chat.file-safety", "tools.recall"])).toEqual([
      "tools.recall",
    ]);
  });
});

describe("selection", () => {
  const suites = [
    { id: "recall", manifest: suite() },
    {
      id: "capture",
      manifest: suite({
        cost: "model",
        judge: "model",
        watch: ["src/capture/**"],
        run: { command: "x", trials: 3, budgetUsd: 0.3 },
      }),
    },
    { id: "bench", manifest: suite({ weekly: false, watch: ["bench/**"] }) },
    { id: "once", manifest: suite({ run: null, manual: "一次性", watch: [] }) },
  ];

  it("matches globs with ** across directories and * within one", () => {
    expect(globMatches("src/memory/**", "src/memory/a/b.ts")).toBe(true);
    expect(globMatches("src/*.ts", "src/a/b.ts")).toBe(false);
    expect(globMatches("src/*.ts", "src/b.ts")).toBe(true);
  });

  it("picks suites whose watched files, questions or manifest changed", () => {
    const picked = selectSuites(suites, {
      changedFiles: ["src/capture/x.ts", "evals/bench/suite.json"],
    });
    expect(picked.map((entry) => entry.id)).toEqual(["capture", "bench"]);
  });

  it("weekly picks every rerunnable suite marked weekly", () => {
    expect(selectSuites(suites, { weekly: true }).map((entry) => entry.id)).toEqual([
      "recall",
      "capture",
    ]);
  });

  it("names one suite, and refuses one that cannot be rerun", () => {
    expect(selectSuites(suites, { suite: "bench" }).map((entry) => entry.id)).toEqual(["bench"]);
    expect(() => selectSuites(suites, { suite: "once" })).toThrow(/EVAL_SUITE_NOT_RUNNABLE/);
    expect(() => selectSuites(suites, { suite: "nope" })).toThrow(/EVAL_SUITE_UNKNOWN/);
  });
});

describe("question sources, judges and gates", () => {
  const CASES = JSON.stringify({
    today: "2026-12-01",
    data: {
      cases: [
        { id: "a", ask: "x" },
        { id: "b", ask: "y" },
      ],
    },
  });

  it("splits a question file into one hash per question plus one for what they share", () => {
    const root = fixture({ files: { "evals/recall/cases.json": CASES } });
    const entries = questionEntries(root, {
      file: "evals/recall/cases.json",
      list: "data.cases",
      id: "id",
    });
    expect(entries.map((entry) => entry.id)).toEqual([
      "evals/recall/cases.json#a",
      "evals/recall/cases.json#b",
      "evals/recall/cases.json#shared",
    ]);
    expect(entries[0].sha256).toBe(questionSha256({ ask: "x", id: "a" }));
    expect(questionEntries(root, "evals/recall/cases.json")).toEqual([
      { id: "evals/recall/cases.json", sha256: expect.stringMatching(/^[0-9a-f]{64}$/) },
    ]);
  });

  it("keeps only the questions whose fields match where, and still hashes what they share", () => {
    const root = fixture({
      files: {
        "evals/recall/cases.json": JSON.stringify({
          cases: [
            { id: "a", scenario: "memory" },
            { id: "b", scenario: "proactive" },
            { id: "c", scenario: "memory" },
          ],
        }),
      },
    });
    const entries = questionEntries(root, {
      file: "evals/recall/cases.json",
      list: "cases",
      id: "id",
      where: { scenario: ["memory"] },
    });
    expect(entries.map((entry) => entry.id)).toEqual([
      "evals/recall/cases.json#a",
      "evals/recall/cases.json#c",
      "evals/recall/cases.json#shared",
    ]);
    expect(entries[1].sha256).toBe(questionSha256({ id: "c", scenario: "memory" }));
  });

  it("REVERSE: rejects a where value that no question has and a where that is not field lists", () => {
    const { errors } = readSuites(
      fixture({
        suites: {
          recall: suite({
            questions: [
              {
                file: "evals/recall/cases.json",
                list: "data.cases",
                id: "id",
                where: { id: ["z"] },
              },
              { file: "evals/recall/cases.json", list: "data.cases", id: "id", where: { id: "a" } },
              { file: "evals/recall/cases.json", list: "data.cases", id: "id", where: {} },
            ],
          }),
        },
        files: { "evals/recall/cases.json": CASES },
      }),
    );
    expect(codes(errors).sort()).toEqual([
      "EVAL_SUITE_FIELD",
      "EVAL_SUITE_FIELD",
      "EVAL_SUITE_QUESTIONS",
    ]);
    expect(errors.find((error) => error.startsWith("EVAL_SUITE_QUESTIONS"))).toContain(
      "没有 id 为 z 的题",
    );
  });

  it("accepts question sources, judges and gates that point at real things", () => {
    const { errors } = readSuites(
      fixture({
        suites: {
          recall: suite({
            questions: [{ file: "evals/recall/cases.json", list: "data.cases", id: "id" }],
            judges: ["run.mjs"],
            gate: [{ metric: "命中率", threshold: 0.8, higherIsBetter: true }],
          }),
        },
        files: { "evals/recall/cases.json": CASES },
      }),
    );
    expect(errors).toEqual([]);
  });

  it("REVERSE: rejects a wrong list, repeated ids, judges that match nothing and malformed gates", () => {
    const { errors } = readSuites(
      fixture({
        suites: {
          recall: suite({
            questions: [
              { file: "evals/recall/cases.json", list: "cases", id: "id" },
              { file: "evals/recall/twice.json", id: "id" },
              { file: "evals/recall/cases.json", id: "id", extra: 1 },
            ],
            judges: ["judges/**"],
            gate: [
              { metric: "命中率", threshold: "high", higherIsBetter: true },
              { metric: "命中率", threshold: 1, higherIsBetter: true },
              { metric: "命中率", threshold: 1, higherIsBetter: true },
            ],
          }),
        },
        files: {
          "evals/recall/cases.json": CASES,
          "evals/recall/twice.json": JSON.stringify([{ id: "a" }, { id: "a" }]),
        },
      }),
    );
    expect(codes(errors).sort()).toEqual([
      "EVAL_SUITE_FIELD",
      "EVAL_SUITE_GATE",
      "EVAL_SUITE_GATE",
      "EVAL_SUITE_JUDGES",
      "EVAL_SUITE_QUESTIONS",
      "EVAL_SUITE_QUESTIONS",
    ]);
  });
});

describe("npm run eval", () => {
  function run(root, ...args) {
    return spawnSync(process.execPath, [join(repositoryRoot, "scripts/evals/eval.mjs"), ...args], {
      cwd: root,
      encoding: "utf8",
      env: { ...process.env, EVAL_REPOSITORY_ROOT: root },
    });
  }

  it("runs a free suite, passes the trial count and records a round", () => {
    const root = fixture({
      files: {
        "run.mjs":
          'import { writeFileSync } from "node:fs";\nwriteFileSync("seen.json", JSON.stringify({ runs: process.env.EVAL_RUNS, out: process.env.EVAL_OUT, cost: process.env.EVAL_CONFIRM_COST }));\n',
      },
    });
    const result = run(root, "--suite", "recall", "--record");
    expect(result.status, result.stderr).toBe(0);
    expect(JSON.parse(readFileSync(join(root, "seen.json"), "utf8"))).toEqual({
      runs: "1",
      out: "evals/recall",
      cost: "0",
    });
    const round = JSON.parse(readFileSync(join(root, "evals/recall/rounds.jsonl"), "utf8"));
    expect(round).toMatchObject({
      schema: "himawari-eval-round.v3",
      suite: "recall",
      title: suite().title,
      features: ["memory"],
      set: "regression",
      cost: "free",
      passed: true,
      exitCode: 0,
      trials: 1,
    });
    expect(round.questionsSha256).toMatch(/^[0-9a-f]{64}$/);
    expect(round).toMatchObject({ score: null, questions: null });
  });

  const HASH = "a".repeat(64);
  function reporting(result) {
    return fixture({
      files: {
        "run.mjs": `import { writeFileSync } from "node:fs";\nwriteFileSync(process.env.EVAL_RESULT, ${JSON.stringify(JSON.stringify(result))});\n`,
      },
    });
  }

  it("records the score and each question the suite reports through EVAL_RESULT", () => {
    const root = reporting({
      schema: "himawari-eval-result.v1",
      metric: { name: "命中率", value: 0.5, higherIsBetter: true },
      questions: [
        { id: "q1", sha256: HASH, ok: true, trials: 3, passes: 3 },
        { id: "q2", sha256: HASH, ok: false, score: 0.2 },
      ],
    });
    const result = run(root, "--suite", "recall", "--record");
    expect(result.status, result.stderr).toBe(0);
    const round = JSON.parse(readFileSync(join(root, "evals/recall/rounds.jsonl"), "utf8"));
    expect(round.score).toEqual({
      passed: 1,
      total: 2,
      metric: { name: "命中率", value: 0.5, higherIsBetter: true },
    });
    expect(round.questions.map((question) => [question.id, question.ok])).toEqual([
      ["q1", true],
      ["q2", false],
    ]);
  });

  it("keeps each question's one-line title and, when it failed, the one-line reason", () => {
    const root = reporting({
      schema: "himawari-eval-result.v1",
      questions: [
        { id: "q1", sha256: HASH, ok: true, title: "林峰是谁" },
        {
          id: "q2",
          sha256: HASH,
          ok: false,
          title: "周岚是什么人",
          reason: "没找出 colleague-zhou",
        },
      ],
    });
    const result = run(root, "--suite", "recall", "--record");
    expect(result.status, result.stderr).toBe(0);
    const round = JSON.parse(readFileSync(join(root, "evals/recall/rounds.jsonl"), "utf8"));
    expect(round.questions.map(({ id, title, reason }) => [id, title, reason])).toEqual([
      ["q1", "林峰是谁", undefined],
      ["q2", "周岚是什么人", "没找出 colleague-zhou"],
    ]);
  });

  it("runs a suite on private questions, marks the round private and keeps it out of the repository", () => {
    const root = fixture({
      files: {
        "run.mjs": `import { writeFileSync } from "node:fs";\nwriteFileSync(process.env.EVAL_RESULT, JSON.stringify({ schema: "himawari-eval-result.v1", questions: [{ id: process.env.EVAL_QUESTIONS_FILE + "#p1", sha256: "${"a".repeat(64)}", ok: false, title: "私有题", reason: "没过" }] }));\n`,
      },
    });
    const privateFile = join(root, "private-questions.json");
    writeFileSync(privateFile, '{"questions":[{"id":"p1"}]}');
    const target = join(root, "outside.jsonl");
    const result = run(
      root,
      "--suite",
      "recall",
      "--questions-file",
      privateFile,
      "--record-to",
      target,
    );
    expect(result.status, result.stderr).toBe(0);
    const round = JSON.parse(readFileSync(target, "utf8"));
    expect(round).toMatchObject({ suite: "recall", private: true });
    expect(round.questions[0]).toMatchObject({ id: `${privateFile}#p1`, title: "私有题" });
    expect(round.questionsSha256).toMatch(/^[0-9a-f]{64}$/);
    expect(() => readFileSync(join(root, "evals/recall/rounds.jsonl"), "utf8")).toThrow();
  });

  it("REVERSE: refuses to write private rounds into the repository", () => {
    const root = fixture({ files: { "run.mjs": "process.exit(0);\n" } });
    const privateFile = join(root, "private-questions.json");
    writeFileSync(privateFile, "{}");
    const result = run(root, "--suite", "recall", "--questions-file", privateFile, "--record");
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("私有题的成绩不写进仓库");
  });

  it("--exam 按写明的上限考一个模型，成绩里带考的是谁和每题的用时花费", () => {
    const result = {
      schema: "himawari-eval-result.v1",
      questions: [{ id: "q1", sha256: "a".repeat(64), ok: true, ms: 120, usd: 0.002 }],
      exam: { model: "small", thinkingLevel: "low", questionsInSet: 2, spentUsd: 0.3 },
    };
    const root = fixture({
      suites: {
        recall: suite({
          cost: "model",
          run: { command: "node run.mjs", trials: 3, budgetUsd: 0.05 },
        }),
      },
      files: {
        "run.mjs": [
          'import { writeFileSync } from "node:fs";',
          'if (process.env.EVAL_EXAM !== "1" || process.env.EVAL_CONFIRM_COST !== "0.4") process.exit(9);',
          `writeFileSync(process.env.EVAL_RESULT, ${JSON.stringify(JSON.stringify(result))});`,
        ].join("\n"),
      },
    });
    const file = join(root, "exam.jsonl");
    const sat = run(
      root,
      "--suite",
      "recall",
      "--exam",
      "--allow-cost",
      "--max-usd",
      "0.4",
      "--record-to",
      file,
    );
    expect(sat.status, sat.stderr).toBe(0);
    expect(JSON.parse(readFileSync(file, "utf8"))).toMatchObject({
      budgetUsd: 0.4,
      questions: result.questions,
      exam: result.exam,
    });
  });

  it("REVERSE: --exam 不写上限、不指名题集都不开考；考试的题没写用时就不算成绩", () => {
    const root = fixture({ files: { "run.mjs": "process.exit(0);\n" } });
    expect(run(root, "--suite", "recall", "--exam").stderr).toContain("--max-usd");
    expect(run(root, "--weekly", "--exam", "--max-usd", "1").stderr).toContain("--suite");
    expect(
      resultProblems({
        schema: "himawari-eval-result.v1",
        questions: [{ id: "q1", sha256: "a".repeat(64), ok: true }],
        exam: { model: "small", thinkingLevel: "", questionsInSet: 0 },
      }),
    ).toEqual([
      "exam.thinkingLevel 必须是非空字符串或 null",
      "exam.questionsInSet 是整套题的题数，不能比考了的题少",
      "exam.spentUsd 是这一次真实花的美元，不能小于 0",
      "questions[0] 是考试的题，要写用时 ms 和花费 usd",
    ]);
  });

  it("takes the kind of a question and rejects one it does not know", () => {
    const root = reporting({
      schema: "himawari-eval-result.v1",
      questions: [
        { id: "q1", sha256: HASH, ok: true, kind: "inferential" },
        { id: "q2", sha256: HASH, ok: true, kind: "hard" },
      ],
    });
    const result = run(root, "--suite", "recall");
    expect(result.status).toBe(1);
    expect(result.stderr).not.toContain("questions[0]");
    expect(result.stderr).toContain("questions[1].kind 只能是 direct、inferential、unrelated");
  });

  it("rejects a title or reason that is empty, too long, or a reason on a passed question", () => {
    const root = reporting({
      schema: "himawari-eval-result.v1",
      questions: [
        { id: "q1", sha256: HASH, ok: true, title: "", reason: "不该有" },
        { id: "q2", sha256: HASH, ok: false, title: "长".repeat(121), reason: "因".repeat(301) },
      ],
    });
    const result = run(root, "--suite", "recall");
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("questions[0].title 必须是 1 到 120 个字的一句话");
    expect(result.stderr).toContain("questions[0].reason 只写在没过的题上");
    expect(result.stderr).toContain("questions[1].title 必须是 1 到 120 个字的一句话");
    expect(result.stderr).toContain("questions[1].reason 必须是 1 到 300 个字的一句话");
  });

  it("fails the round when the reported metric misses the gate or is not reported", () => {
    const root = fixture({
      suites: {
        recall: suite({ gate: [{ metric: "命中率", threshold: 0.8, higherIsBetter: true }] }),
      },
      files: {
        "run.mjs": `import { writeFileSync } from "node:fs";\nwriteFileSync(process.env.EVAL_RESULT, ${JSON.stringify(
          JSON.stringify({
            schema: "himawari-eval-result.v1",
            metric: { name: "命中率", value: 0.5, higherIsBetter: true },
            questions: [{ id: "q1", sha256: HASH, ok: true }],
          }),
        )});\n`,
      },
    });
    const missed = run(root, "--suite", "recall");
    expect(missed.status).toBe(1);
    expect(missed.stderr).toContain("EVAL_GATE_FAILED recall 命中率 是 0.5，门槛 ≥ 0.8");
    writeFileSync(join(root, "run.mjs"), "process.exit(0);\n");
    const silent = run(root, "--suite", "recall");
    expect(silent.status).toBe(1);
    expect(silent.stderr).toContain("EVAL_GATE_UNREPORTED recall");
  });

  it("fails the round when the reported result is malformed or repeats a question id", () => {
    const root = reporting({
      schema: "himawari-eval-result.v1",
      questions: [
        { id: "q1", sha256: HASH, ok: true },
        { id: "q1", sha256: "short", ok: "yes", passes: 2 },
      ],
    });
    const result = run(root, "--suite", "recall", "--record");
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("EVAL_RESULT_INVALID recall questions[1].id q1 重复");
    expect(result.stderr).toContain("questions[1].sha256");
    expect(result.stderr).toContain("questions[1].ok");
    expect(result.stderr).toContain("questions[1].trials");
    const round = JSON.parse(readFileSync(join(root, "evals/recall/rounds.jsonl"), "utf8"));
    expect(round).toMatchObject({ passed: false, exitCode: 0, score: null, questions: null });
  });

  it("--changed picks suites by the prompts whose digest changed since the base", () => {
    const root = fixture({
      suites: { recall: suite({ prompts: ["chat."] }) },
      files: PROMPT_MANIFEST_FILES,
    });
    const git = (...args) =>
      spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], {
        cwd: root,
        encoding: "utf8",
      });
    git("add", "-A");
    expect(git("commit", "-q", "-m", "base").status).toBe(0);
    const unchanged = run(root, "--changed", "--base", "HEAD", "--dry-run");
    expect(unchanged.stdout).toContain("EVAL_NOTHING_TO_RUN");
    const manifestPath = join(root, "packages/prompt-catalog/prompt-manifest.json");
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    manifest["chat.file-safety"].sha256 = "d".repeat(64);
    manifest["memory.capture"].sha256 = "e".repeat(64);
    writeFileSync(manifestPath, JSON.stringify(manifest));
    const changed = run(root, "--changed", "--base", "HEAD", "--dry-run");
    expect(changed.status, changed.stderr).toBe(0);
    expect(changed.stdout).toContain("EVAL_WOULD_RUN recall");
    expect(changed.stdout).toContain("EVAL_PROMPT_UNCLAIMED memory.capture");
    expect(changed.stdout).not.toContain("EVAL_PROMPT_UNCLAIMED chat.file-safety");
  });

  it("[ADR-0412-D6] the fingerprint of an exam moves with its code, prompt, production setting and questions, and with nothing else", () => {
    const configuration = "scripts/delivery-mode/instances/andy-production.json";
    const settings = (timeoutMs) =>
      JSON.stringify({ configTargets: { judgments: { pick: { timeoutMs }, other: timeoutMs } } });
    const root = fixture({
      suites: {
        recall: suite({ prompts: ["chat."], production: ["judgments.pick.timeoutMs"] }),
      },
      files: { ...PROMPT_MANIFEST_FILES, [configuration]: settings(1000), "README.md": "一" },
    });
    spawnSync("git", ["add", "-A"], { cwd: root });
    const print = () => run(root, "--suite", "recall", "--inputs").stdout.trim();
    const first = print();
    expect(first).toMatch(/^[0-9a-f]{64}$/u);
    writeFileSync(join(root, "README.md"), "二");
    const manifestPath = join(root, "packages/prompt-catalog/prompt-manifest.json");
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    manifest["memory.capture"].sha256 = "e".repeat(64);
    writeFileSync(manifestPath, JSON.stringify(manifest));
    expect(print()).toBe(first);
    manifest["chat.file-safety"].sha256 = "d".repeat(64);
    writeFileSync(manifestPath, JSON.stringify(manifest));
    const reworded = print();
    writeFileSync(join(root, configuration), settings(2000));
    const retimed = print();
    writeFileSync(join(root, "src/memory/index.ts"), "export const changed = true;\n");
    expect(new Set([first, reworded, retimed, print()]).size).toBe(4);
    const rounds = join(root, "rounds.jsonl");
    expect(run(root, "--suite", "recall", "--record-to", rounds).status).toBe(0);
    expect(run(root, "--suite", "recall", "--carry", "--record-to", rounds).status).toBe(0);
    const [taken, carried] = readFileSync(rounds, "utf8").trim().split("\n").map(JSON.parse);
    expect(taken.inputsSha256).toBe(print());
    expect(carried).toMatchObject({
      schema: "himawari-eval-carried.v1",
      suite: "recall",
      inputsSha256: taken.inputsSha256,
    });
  });

  it("[I-261229-2yxe] an exam that prints its asks is retaken only when what the model is asked moves, not when code around it does", () => {
    const root = fixture({
      suites: {
        recall: suite({
          cost: "model",
          judge: "model",
          judges: ["score.mjs"],
          run: { command: "node ask.mjs", trials: 3, budgetUsd: 1, fingerprint: "asks" },
        }),
      },
      files: {
        "score.mjs": "export const line = 1;\n",
        "ask.mjs": `import { readFileSync } from "node:fs";
import { budgetedFetch } from "${pathToFileURL(join(repositoryRoot, "scripts/evals/eval-budget.mjs"))}";
const body = JSON.stringify({ questions: JSON.parse(readFileSync("asked.json", "utf8")) });
const answered = await budgetedFetch(null, "http://127.0.0.1:9/", { body });
if ((await answered.json()).answers.one.choice !== "no") process.exit(1);
`,
        "asked.json": JSON.stringify({ one: { criteria: { yes: "", no: "" } } }),
      },
    });
    spawnSync("git", ["add", "-A"], { cwd: root });
    const print = () => run(root, "--suite", "recall", "--inputs").stdout.trim();
    const first = print();
    expect(first).toMatch(/^[0-9a-f]{64}$/u);
    writeFileSync(join(root, "src/memory/index.ts"), "export const timed = true;\n");
    expect(print()).toBe(first);
    writeFileSync(
      join(root, "asked.json"),
      JSON.stringify({ one: { instructions: "换了说法", criteria: { yes: "", no: "" } } }),
    );
    const reworded = print();
    writeFileSync(join(root, "score.mjs"), "export const line = 2;\n");
    expect(new Set([first, reworded, print()]).size).toBe(3);
    writeFileSync(join(root, "ask.mjs"), "process.exit(1);\n");
    const failed = run(root, "--suite", "recall", "--inputs");
    expect(failed.status).toBe(2);
    expect(failed.stdout).toBe("");
    expect(failed.stderr).toContain("EVAL_ASKS_NOT_NOTED recall");
  });

  it("skips a model suite unless spending is allowed, and passes its budget when it is", () => {
    const root = fixture({
      suites: {
        recall: suite({
          cost: "model",
          judge: "model",
          run: { command: "node run.mjs", trials: 3, budgetUsd: 0.25 },
        }),
      },
      files: {
        "run.mjs":
          'import { writeFileSync } from "node:fs";\nwriteFileSync("seen.json", JSON.stringify({ cost: process.env.EVAL_CONFIRM_COST, runs: process.env.EVAL_RUNS }));\n',
      },
    });
    const skipped = run(root, "--suite", "recall");
    expect(skipped.status).toBe(0);
    expect(skipped.stdout).toContain("EVAL_COST_NOT_ALLOWED recall");
    const ran = run(root, "--suite", "recall", "--allow-cost");
    expect(ran.status, ran.stderr).toBe(0);
    expect(JSON.parse(readFileSync(join(root, "seen.json"), "utf8"))).toEqual({
      cost: "0.25",
      runs: "3",
    });
  });

  it("refuses to start when the selected model suites together exceed the spending cap", () => {
    const root = fixture({
      suites: {
        recall: suite({
          cost: "model",
          judge: "model",
          run: { command: "node run.mjs", trials: 1, budgetUsd: 0.8 },
        }),
      },
    });
    const result = run(root, "--suite", "recall", "--allow-cost", "--max-usd", "0.5");
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("EVAL_OVER_BUDGET");
  });

  it("fails and records a failed round when the suite's command fails", () => {
    const root = fixture({ files: { "run.mjs": "process.exit(3);\n" } });
    const result = run(root, "--suite", "recall", "--record");
    expect(result.status).toBe(1);
    const round = JSON.parse(readFileSync(join(root, "evals/recall/rounds.jsonl"), "utf8"));
    expect(round).toMatchObject({ passed: false, exitCode: 3 });
  });

  it("lists every suite with its feature, set and cost", () => {
    const result = run(fixture(), "--list");
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("recall");
    expect(result.stdout).toContain("memory");
    expect(result.stdout).toContain("regression");
  });
});
