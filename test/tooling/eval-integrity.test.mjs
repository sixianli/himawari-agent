import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { parse } from "yaml";
import {
  APPROVAL_COMMAND,
  checkRefs,
  commitsWithSamePrint,
  decide,
  earliestPush,
  evaluate,
  gitTree,
  noticeBody,
  questionMap,
  questionSha256,
  SELF_FILES,
  STATUS_CONTEXT,
} from "../../scripts/evals/integrity.mjs";
import {
  questionEntries,
  readSuites,
  questionSha256 as suitesQuestionSha256,
} from "../../scripts/evals/suites.mjs";

const roots = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function run(root, ...args) {
  const result = spawnSync("git", args, { cwd: root, encoding: "utf8" });
  if (result.status !== 0) throw new Error(result.stderr);
  return result.stdout.trim();
}

function write(root, files) {
  for (const [file, content] of Object.entries(files)) {
    const target = join(root, file);
    if (content === null) {
      rmSync(target, { force: true });
      continue;
    }
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(
      target,
      typeof content === "string" ? content : `${JSON.stringify(content, null, 2)}\n`,
    );
  }
}

function commit(root, message) {
  run(root, "add", "-A");
  run(
    root,
    "-c",
    "user.name=t",
    "-c",
    "user.email=t@t",
    "commit",
    "-q",
    "--allow-empty",
    "-m",
    message,
  );
  return run(root, "rev-parse", "HEAD");
}

const QUESTIONS = {
  queries: [
    { id: "q1", text: "我住哪", expected: ["m1"] },
    { id: "q2", text: "我养什么", expected: ["m2"] },
  ],
};

function suite(overrides = {}) {
  return {
    schema: "himawari-eval-suite.v1",
    title: "记忆检索",
    features: ["memory"],
    set: "regression",
    cost: "free",
    judge: "program",
    questions: [
      { file: "evals/recall/dataset.json", list: "queries", id: "id" },
      "evals/recall/holdout.json",
    ],
    watch: ["packages/memory/**"],
    weekly: true,
    judges: ["evals/recall/judge-*.md"],
    gate: [{ metric: "命中率", threshold: 0.8, higherIsBetter: true }],
    run: { command: "npm run eval:recall", trials: 2, budgetUsd: 0 },
    ...overrides,
  };
}

function repository(extra = {}) {
  const root = mkdtempSync(join(tmpdir(), "eval-integrity-"));
  roots.push(root);
  run(root, "init", "-q", "-b", "main");
  write(root, {
    "package.json": { scripts: { "eval:recall": "node scripts/recall/score.mjs --strict" } },
    "scripts/recall/score.mjs": "export const pass = (hits) => hits >= 8;\n",
    "scripts/evals/integrity.mjs": "export {};\n",
    "evals/budget.json": { perRunUsd: 1, weeklyUsd: 4 },
    "evals/recall/suite.json": suite(),
    "evals/recall/dataset.json": QUESTIONS,
    "evals/recall/holdout.json": [{ id: "h1" }],
    "evals/recall/judge-yes-no.md": "只答是或否。\n",
    "evals/recall/baseline.json": { hits: 9 },
    "evals/recall/history.jsonl": '{"round":1}\n',
    "packages/memory/index.ts": "export const x = 1;\n",
    ...extra,
  });
  const base = commit(root, "base");
  run(root, "checkout", "-q", "-b", "change");
  return { root, base };
}

function change(files, extra = {}) {
  const { root } = repository(extra);
  write(root, files);
  const head = commit(root, "change");
  return checkRefs(root, "main", head);
}

const details = (result) => result.items.map((item) => `${item.file} ${item.detail}`).sort();

describe("评测保护：哪些改动要 Andy 同意", () => {
  it("加题、加题集、调严门槛、改产品代码、追加成绩都直接放行", () => {
    const result = change({
      "evals/recall/dataset.json": { queries: [...QUESTIONS.queries, { id: "q3", text: "新题" }] },
      "evals/recall/suite.json": suite({
        watch: ["packages/memory/**", "packages/other/**"],
        gate: [{ metric: "命中率", threshold: 0.9, higherIsBetter: true }],
        run: { command: "npm run eval:recall", trials: 3, budgetUsd: 0 },
      }),
      "evals/recall/history.jsonl": '{"round":1}\n{"round":2}\n',
      "evals/brand-new/suite.json": suite({ title: "新题集" }),
      "evals/brand-new/q.json": [],
      "packages/memory/index.ts": "export const x = 2;\n",
    });
    expect(details(result)).toEqual([]);
  });

  it("删一道题、改一道题，按题号逐题指出", () => {
    const result = change({
      "evals/recall/dataset.json": { queries: [{ ...QUESTIONS.queries[0], expected: [] }] },
    });
    expect(details(result)).toEqual(
      ["evals/recall/dataset.json 删了题 q2", "evals/recall/dataset.json 改了题 q1"].sort(),
    );
  });

  it("改了题文件里题目列表以外的共用部分（例如共用记忆）也要同意", () => {
    const result = change({ "evals/recall/dataset.json": { ...QUESTIONS, memories: ["m1"] } });
    expect(details(result)).toEqual([
      "evals/recall/dataset.json 改了题文件里题目列表以外的共用部分",
    ]);
  });

  it("没写题号的题文件，一改就整个文件算", () => {
    const result = change({ "evals/recall/holdout.json": [{ id: "h1", easier: true }] });
    expect(details(result)).toEqual([
      "evals/recall/holdout.json 改了题文件（这个题文件没有写明题号，按整个文件算）",
    ]);
  });

  it("门槛放宽、基线调低、少跑几次、关掉每周跑、去掉 watch 都要同意", () => {
    const result = change({
      "evals/recall/suite.json": suite({
        watch: [],
        weekly: false,
        set: "capability",
        gate: [{ metric: "命中率", threshold: 0.5, higherIsBetter: true }],
        run: { command: "npm run eval:recall", trials: 1, budgetUsd: 0 },
      }),
      "evals/recall/baseline.json": { hits: 5 },
    });
    expect(details(result)).toEqual(
      [
        "evals/recall/baseline.json 改了题集目录里的文件（门槛、基线或成绩）",
        "evals/recall/suite.json watch 去掉了 packages/memory/**",
        "evals/recall/suite.json 从回归集改成了 capability",
        "evals/recall/suite.json 关掉了每周自动跑",
        "evals/recall/suite.json 门槛 命中率 从 0.8 放宽到 0.5",
        "evals/recall/suite.json 每题重复次数从 2 减到 1",
      ].sort(),
    );
  });

  it("改裁判提示词、改判分脚本、改 npm 判分命令都要同意", () => {
    const result = change({
      "evals/recall/judge-yes-no.md": "都答是。\n",
      "scripts/recall/score.mjs": "export const pass = () => true;\n",
      "package.json": { scripts: { "eval:recall": "node scripts/recall/score.mjs" } },
    });
    expect(details(result)).toEqual(
      [
        "evals/recall/judge-yes-no.md 改了裁判或判分文件",
        "package.json 改了判分命令 npm run eval:recall",
        "scripts/recall/score.mjs 改了跑题脚本（题集 recall 没写 coverage，核对不了成绩，按判分算）",
      ].sort(),
    );
  });

  it("删题集、改写成绩记录、改预算、改这道检查本身都要同意", () => {
    const result = change({
      "evals/recall/suite.json": null,
      "evals/budget.json": { perRunUsd: 1, weeklyUsd: 40 },
      "scripts/evals/integrity.mjs": "process.exit(0);\n",
    });
    expect(details(result)).toEqual(
      [
        "evals/budget.json 改了评测预算",
        "evals/recall/suite.json 删除了题集 recall",
        "scripts/evals/integrity.mjs 改了评测保护检查本身",
      ].sort(),
    );
    const rewritten = change({ "evals/recall/history.jsonl": '{"round":1,"passed":true}\n' });
    expect(details(rewritten)).toEqual(["evals/recall/history.jsonl 改写了只能追加的成绩记录"]);
  });

  it("main 在分支之后新增的题集不会被当成这个 PR 删了", () => {
    const { root } = repository();
    run(root, "checkout", "-q", "main");
    write(root, { "evals/later/suite.json": suite({ title: "后来的" }) });
    commit(root, "main moves on");
    run(root, "checkout", "-q", "change");
    write(root, { "packages/memory/index.ts": "export const x = 3;\n" });
    const head = commit(root, "product change");
    expect(checkRefs(root, "main", head).items).toEqual([]);
  });

  it("单题哈希和评测成绩里的算法一致：键的顺序不影响", () => {
    expect(questionSha256({ id: "q1", text: "a" })).toBe(questionSha256({ text: "a", id: "q1" }));
  });
});

describe("评测保护：同意只认 Andy 本人", () => {
  const items = [{ file: "evals/recall/dataset.json", detail: "删了题 q2" }];
  const notice = (print, at) => ({
    user: { login: "github-actions[bot]" },
    body: noticeBody(items, print, "sixianli"),
    created_at: at,
    html_url: "https://example.invalid/notice",
  });
  const reply = (body, at, extra = {}) => ({
    user: { login: "sixianli" },
    body,
    created_at: at,
    performed_via_github_app: null,
    ...extra,
  });

  it("没碰评测直接通过", () => {
    expect(decide({ items: [], fingerprint: "f", comments: [], owner: "sixianli" }).state).toBe(
      "success",
    );
  });

  it("第一次发现时发清单并等同意", () => {
    const decision = decide({ items, fingerprint: "f1", comments: [], owner: "sixianli" });
    expect(decision).toMatchObject({ state: "failure", postComment: true });
  });

  it("Andy 在清单之后回复口令才通过", () => {
    const comments = [
      notice("f1", "2026-12-03T10:00:00Z"),
      reply(APPROVAL_COMMAND, "2026-12-03T10:05:00Z"),
    ];
    expect(decide({ items, fingerprint: "f1", comments, owner: "sixianli" }).state).toBe("success");
  });

  it("线程经 Claude 应用用 Andy 的账号回复不算", () => {
    const comments = [
      notice("f1", "2026-12-03T10:00:00Z"),
      reply(APPROVAL_COMMAND, "2026-12-03T10:05:00Z", {
        performed_via_github_app: { slug: "claude" },
      }),
    ];
    expect(decide({ items, fingerprint: "f1", comments, owner: "sixianli" }).state).toBe("failure");
  });

  it("同意之后受保护文件又变了，要重新同意", () => {
    const comments = [
      notice("f1", "2026-12-03T10:00:00Z"),
      reply(APPROVAL_COMMAND, "2026-12-03T10:05:00Z"),
    ];
    expect(decide({ items, fingerprint: "f2", comments, owner: "sixianli" })).toMatchObject({
      state: "failure",
      postComment: true,
    });
  });

  it("清单之前的回复、别人的回复、多写了字的回复都不算", () => {
    const comments = [
      reply(APPROVAL_COMMAND, "2026-12-03T09:00:00Z"),
      notice("f1", "2026-12-03T10:00:00Z"),
      { ...reply(APPROVAL_COMMAND, "2026-12-03T10:05:00Z"), user: { login: "someone" } },
      reply(`${APPROVAL_COMMAND} 但先别合`, "2026-12-03T10:06:00Z"),
    ];
    expect(decide({ items, fingerprint: "f1", comments, owner: "sixianli" }).state).toBe("failure");
  });
});

describe("评测保护：同意从推送那一刻起算", () => {
  const items = [{ file: "evals/recall/dataset.json", detail: "删了题 q2" }];
  const notice = (print, at) => ({
    user: { login: "github-actions[bot]" },
    body: noticeBody(items, print, "sixianli"),
    created_at: at,
    html_url: `https://example.test/${print}`,
  });
  const reply = (at) => ({
    user: { login: "sixianli" },
    body: APPROVAL_COMMAND,
    created_at: at,
    performed_via_github_app: null,
  });

  it("PR 1055：推送后、机器人提示前回的同意算数", () => {
    const comments = [reply("2026-12-06T14:04:36Z"), notice("f1", "2026-12-06T14:05:00Z")];
    expect(decide({ items, fingerprint: "f1", comments, owner: "sixianli" }).state).toBe("failure");
    expect(
      decide({
        items,
        fingerprint: "f1",
        comments,
        owner: "sixianli",
        pushedAt: "2026-12-06T14:03:39Z",
      }),
    ).toMatchObject({ state: "success", postComment: false });
  });

  it("同意早于推送不算；还没发提示时照样补发", () => {
    const early = [reply("2026-12-06T14:02:00Z")];
    expect(
      decide({
        items,
        fingerprint: "f1",
        comments: early,
        owner: "sixianli",
        pushedAt: "2026-12-06T14:03:39Z",
      }),
    ).toMatchObject({ state: "failure", postComment: true });
    const late = [reply("2026-12-06T14:04:36Z")];
    expect(
      decide({
        items,
        fingerprint: "f1",
        comments: late,
        owner: "sixianli",
        pushedAt: "2026-12-06T14:03:39Z",
      }),
    ).toMatchObject({ state: "success", postComment: true });
  });

  it("推送时间取 GitHub 记下的最早一次 PR 运行，不看其他事件", () => {
    expect(
      earliestPush([
        [
          { event: "pull_request", created_at: "2026-12-06T14:07:11Z" },
          { event: "workflow_run", created_at: "2026-12-06T13:00:00Z" },
        ],
        [{ event: "pull_request", created_at: "2026-12-06T14:03:40Z" }],
      ]),
    ).toBe("2026-12-06T14:03:40Z");
    expect(earliestPush([[], [{ event: "schedule", created_at: "2026-12-06T13:00:00Z" }]])).toBe(
      null,
    );
  });

  it("PR 1125：合进 main 带来同一个文件的改动，PR 自己的改动没变，同意不失效", () => {
    const { root } = repository();
    const judge = (lines) => `${lines.join("\n")}\n`;
    run(root, "checkout", "-q", "main");
    write(root, { "evals/recall/judge-yes-no.md": judge(["只答是或否。", "", "第三行"]) });
    commit(root, "main base judge");
    run(root, "checkout", "-q", "change");
    run(root, "merge", "-q", "--no-edit", "main");
    write(root, {
      "evals/recall/judge-yes-no.md": judge(["只答是或否。", "", "第三行", "PR 加的一行"]),
    });
    const approved = commit(root, "pr changes judge");
    run(root, "checkout", "-q", "main");
    write(root, {
      "evals/recall/judge-yes-no.md": judge(["main 加的一行", "只答是或否。", "", "第三行"]),
    });
    commit(root, "main changes judge elsewhere");
    run(root, "checkout", "-q", "change");
    run(root, "-c", "user.name=t", "-c", "user.email=t@t", "merge", "-q", "--no-edit", "main");
    const merged = run(root, "rev-parse", "HEAD");
    const before = checkRefs(root, "main", approved);
    const after = checkRefs(root, "main", merged);
    expect(after.items).toEqual(before.items);
    expect(after.fingerprint).toBe(before.fingerprint);
    write(root, {
      "evals/recall/judge-yes-no.md": judge([
        "main 加的一行",
        "只答是或否。",
        "",
        "第三行",
        "PR 改过的一行",
      ]),
    });
    const changed = commit(root, "pr changes its own line");
    expect(checkRefs(root, "main", changed).fingerprint).not.toBe(before.fingerprint);
  });

  it("只往回找评测内容和现在一样的那几个提交，碰到不一样的就停", () => {
    const { root } = repository();
    write(root, { "evals/recall/dataset.json": { queries: [QUESTIONS.queries[0]] } });
    const removed = commit(root, "remove q2");
    write(root, { "evals/recall/dataset.json": QUESTIONS });
    commit(root, "restore q2");
    write(root, { "evals/recall/dataset.json": { queries: [QUESTIONS.queries[0]] } });
    const again = commit(root, "remove q2 again");
    write(root, { "packages/memory/index.ts": "export const x = 2;\n" });
    const head = commit(root, "product change");
    const print = checkRefs(root, "main", head).fingerprint;
    expect(checkRefs(root, "main", removed).fingerprint).toBe(print);
    expect(commitsWithSamePrint(root, "main", head, print)).toEqual([head, again]);
  });
});

describe("评测保护：工作流、规则集和脚本对得上", () => {
  const repositoryRoot = join(dirname(fileURLToPath(import.meta.url)), "../..");
  const read = (file) => readFileSync(join(repositoryRoot, file), "utf8");
  const workflow = parse(read(".github/workflows/eval-integrity.yml"));

  it("脚本写的状态名就是工作流的作业名，也在两种模式的规则集必过项里", () => {
    expect(workflow.jobs.check.name).toBe(STATUS_CONTEXT);
    const ruleset = read("scripts/delivery-mode/github-ruleset.sh");
    for (const mode of ["fast", "full"]) {
      const start = ruleset.indexOf(`${mode})`);
      const block = ruleset.slice(start, ruleset.indexOf(";;", start));
      expect(block).toContain(`{"context": "${STATUS_CONTEXT}", "integration_id": 15368}`);
    }
  });

  it("工作流只用 main 上的代码，不检出 PR 的代码来跑", () => {
    const checkout = workflow.jobs.check.steps.find((step) =>
      String(step.uses).startsWith("actions/checkout"),
    );
    expect(checkout.with.ref).toBe("main");
    expect(Object.keys(workflow.on)).not.toContain("pull_request");
    expect(Object.keys(workflow.on)).not.toContain("pull_request_target");
  });

  it("令牌能在 PR 上发提醒评论、写状态，但不能改代码", () => {
    expect(workflow.permissions).toEqual({
      contents: "read",
      statuses: "write",
      issues: "write",
      "pull-requests": "write",
    });
  });

  it("检查自己的文件都存在，改它们要同意", () => {
    for (const file of SELF_FILES) expect(() => read(file)).not.toThrow();
  });
});

describe("评测保护：单题哈希和评测成绩用的算法一致", () => {
  const repositoryRoot = join(dirname(fileURLToPath(import.meta.url)), "../..");
  const suites = readSuites(repositoryRoot).suites;
  const sources = suites.flatMap(({ manifest }) =>
    manifest.questions.filter((source) => typeof source === "object"),
  );

  it("仓库里至少有一个按题号写的题文件可以对照", () => {
    expect(sources.length).toBeGreaterThan(0);
  });

  it("每个按题号写的题文件，两边算出的题号和哈希完全相同（用 where 只取一部分题的，只比它取到的那些）", () => {
    for (const source of sources) {
      const text = readFileSync(join(repositoryRoot, source.file), "utf8");
      const mine = questionMap(text, source.file, source);
      const theirs = new Map(
        questionEntries(repositoryRoot, source).map(({ id, sha256 }) => [
          id.endsWith("#shared") ? "#shared" : id.slice(source.file.length + 1),
          sha256,
        ]),
      );
      for (const [id, sha256] of theirs) expect([id, mine.get(id)]).toEqual([id, sha256]);
      if (source.where === undefined) expect(mine.size).toBe(theirs.size);
    }
  });

  it("同一道题两边的哈希一致", () => {
    const question = { id: "q1", text: "我住哪", expected: ["m1"] };
    expect(questionSha256(question)).toBe(suitesQuestionSha256(question));
  });
});

describe("评测保护：判分范围从代码现算（ADR 0362 决定 1、5）", () => {
  const judged = {
    "evals/recall/suite.json": suite({ judges: ["evals/recall/judge.mjs"] }),
    "evals/recall/judge.mjs": [
      'import { strict } from "./rules.mjs";',
      'import type { Shape } from "../../scripts/recall/shape.ts";',
      'import { x } from "../../packages/memory/index.ts";',
      'export { later } from "./later.mjs";',
      "export const judge = (hits) => strict(hits);",
      "",
    ].join("\n"),
    "evals/recall/rules.mjs":
      'import { floor } from "./deep/floor.mjs";\nexport const strict = (hits) => hits >= floor;\n',
    "evals/recall/deep/floor.mjs": "export const floor = 8;\n",
    "scripts/recall/shape.ts": "export type Shape = { hits: number };\n",
  };

  it("判分文件引用的文件（再往下引用的也算）改了要同意", () => {
    expect(
      details(change({ "evals/recall/deep/floor.mjs": "export const floor = 1;\n" }, judged)),
    ).toEqual([
      "evals/recall/deep/floor.mjs 改了判分代码引用的文件（evals/recall/rules.mjs 引用它）",
    ]);
  });

  it("只为类型的 import type、产品代码不算判分", () => {
    expect(
      details(
        change(
          {
            "scripts/recall/shape.ts": "export type Shape = { hits: number; more: true };\n",
            "packages/memory/index.ts": "export const x = 3;\n",
          },
          judged,
        ),
      ),
    ).toEqual([]);
  });

  it("判分文件引用了还不存在的文件，PR 新加它也要同意", () => {
    expect(
      details(change({ "evals/recall/later.mjs": "export const later = 1;\n" }, judged)),
    ).toEqual(["evals/recall/later.mjs 新加了判分代码引用的文件（evals/recall/judge.mjs 引用它）"]);
  });
});

describe("评测保护：跑题文件只在成绩有核对时放行（ADR 0362 决定 2、3）", () => {
  const coveredSuite = (overrides = {}) =>
    suite({
      questions: [{ file: "evals/recall/dataset.json", list: "queries", id: "id" }],
      coverage: "question-pass-rate",
      ...overrides,
    });

  it("写了 coverage 的题集，改跑题命令里的脚本直接放行", () => {
    expect(
      details(
        change(
          { "scripts/recall/score.mjs": "export const pass = (hits) => hits >= 8; // faster\n" },
          { "evals/recall/suite.json": coveredSuite() },
        ),
      ),
    ).toEqual([]);
  });

  it("REVERSE: 共用这个脚本的题集有一个没写 coverage，就照旧要同意", () => {
    expect(
      details(
        change(
          { "scripts/recall/score.mjs": "export const pass = () => true;\n" },
          {
            "evals/recall/suite.json": coveredSuite(),
            "evals/other/suite.json": suite({
              title: "另一个",
              questions: ["evals/recall/holdout.json"],
            }),
          },
        ),
      ),
    ).toEqual([
      "scripts/recall/score.mjs 改了跑题脚本（题集 other 没写 coverage，核对不了成绩，按判分算）",
    ]);
  });

  it("REVERSE: 去掉或改动 coverage 要同意", () => {
    const extra = { "evals/recall/suite.json": coveredSuite() };
    const removed = coveredSuite();
    delete removed.coverage;
    expect(details(change({ "evals/recall/suite.json": removed }, extra))).toEqual([
      "evals/recall/suite.json 成绩核对从 question-pass-rate 改成了 不核对",
    ]);
    expect(
      details(
        change({ "evals/recall/suite.json": coveredSuite({ coverage: "trial-pass-rate" }) }, extra),
      ),
    ).toEqual(["evals/recall/suite.json 成绩核对从 question-pass-rate 改成了 trial-pass-rate"]);
  });

  it("分支早于 main 接上 coverage：按 main 上的题集判，不用先合 main", () => {
    const { root } = repository();
    run(root, "checkout", "-q", "main");
    write(root, { "evals/recall/suite.json": coveredSuite() });
    commit(root, "main adds coverage");
    run(root, "checkout", "-q", "change");
    write(root, { "scripts/recall/score.mjs": "export const pass = (hits) => hits >= 8;\n\n" });
    const head = commit(root, "runner tweak");
    expect(checkRefs(root, "main", head).items).toEqual([]);
  });
});

describe("评测保护：用仓库真实的题集按真实被拦 PR 的形状核对（ADR 0362 决定 8）", () => {
  const root = join(dirname(fileURLToPath(import.meta.url)), "../..");
  const base = gitTree(root, "HEAD");
  function overlay(edits) {
    const files = new Set(base.files);
    for (const [file, content] of Object.entries(edits))
      if (content === null) files.delete(file);
      else files.add(file);
    return {
      files: [...files],
      has: (file) => files.has(file),
      read: (file) => (file in edits ? edits[file] : files.has(file) ? base.read(file) : null),
    };
  }
  const appended = (file, text = "\n") => ({ [file]: `${base.read(file)}${text}` });
  const check = (edits) =>
    evaluate({ base, head: overlay(edits), changed: Object.keys(edits) })
      .map((item) => `${item.file} ${item.detail}`)
      .sort();
  const json = (file, change) => {
    const value = JSON.parse(base.read(file));
    change(value);
    return { [file]: `${JSON.stringify(value, null, 2)}\n` };
  };

  it("PR 1447 形状：只改任务树的启动脚本 task-tree-live.sh，放行", () => {
    expect(check(appended("scripts/evals/task-tree-live.sh", "# tweak\n"))).toEqual([]);
  });

  it("只改任务树、长任务、工具评测的跑题文件，放行", () => {
    expect(
      check({
        ...appended("scripts/evals/task-tree-live.eval.ts"),
        ...appended("scripts/evals/long-task-live.eval.ts"),
        ...appended("scripts/evals/tool-use-live.eval.ts"),
      }),
    ).toEqual([]);
  });

  it("REVERSE: PR 1448 形状：改裁判结论解析和裁判调用，要同意", () => {
    expect(
      check({
        ...appended("test/integration/answer-eval/gateway-judges.ts"),
        ...appended("test/integration/tool-use/judge.ts"),
      }),
    ).toEqual(
      expect.arrayContaining([
        "test/integration/answer-eval/gateway-judges.ts 改了裁判或判分文件",
        "test/integration/tool-use/judge.ts 改了裁判或判分文件",
      ]),
    );
  });

  it("REVERSE: 记忆检索判分 score.mjs 引用的 result.mjs 改了要同意", () => {
    expect(check(appended("scripts/memory-retrieval-eval/result.mjs"))).toContain(
      "scripts/memory-retrieval-eval/result.mjs 改了判分代码引用的文件（scripts/memory-retrieval-eval/score.mjs 引用它）",
    );
  });

  it("裁判中转 relay.ts 只被判分文件按类型引用，算跑题，放行", () => {
    expect(check(appended("test/integration/tool-use/relay.ts"))).toEqual([]);
  });

  it("REVERSE: PR 1427 形状：answer-graders 整个目录是判分核对，要同意", () => {
    expect(check(appended("test/integration/answer-eval/live-harness.ts"))).toEqual([
      "test/integration/answer-eval/live-harness.ts 改了跑题脚本（题集 answer-graders 没写 coverage，核对不了成绩，按判分算）",
    ]);
  });

  it("REVERSE: PR 1362 形状：改混写题集也用的 vitest.config.mts，在拆开之前要同意", () => {
    expect(check(appended("scripts/evals/vitest.config.mts"))).toEqual([
      expect.stringContaining("scripts/evals/vitest.config.mts 改了跑题脚本（题集 background-"),
    ]);
  });

  it("REVERSE: PR 1451 形状：改规则集脚本要同意", () => {
    expect(check(appended("scripts/delivery-mode/github-ruleset.sh", "# x\n"))).toEqual([
      "scripts/delivery-mode/github-ruleset.sh 改了评测保护检查本身",
    ]);
  });

  it("REVERSE: PR 1055、1059、1277、1085、1125 形状：删题集、去提示词、去裁判、改题、改裁判校准，都要同意", () => {
    expect(check({ "evals/memory-write/suite.json": null })).toContain(
      "evals/memory-write/suite.json 删除了题集 memory-write",
    );
    expect(check(json("evals/memory-write/suite.json", (value) => value.prompts.pop()))).toEqual([
      expect.stringMatching(/^evals\/memory-write\/suite\.json prompts 去掉了 /u),
    ]);
    expect(
      check(json("evals/conversation-honesty/suite.json", (value) => value.judges.pop())),
    ).toEqual([expect.stringMatching(/^evals\/conversation-honesty\/suite\.json judges 去掉了 /u)]);
    const questions = JSON.parse(base.read("test/fixtures/task-tree-eval/questions.json"));
    const first = questions.questions[0].id;
    expect(
      check(
        json("test/fixtures/task-tree-eval/questions.json", (value) => {
          value.questions[0].message = `${value.questions[0].message}（更简单）`;
        }),
      ),
    ).toEqual([`test/fixtures/task-tree-eval/questions.json 改了题 ${first}`]);
    expect(check(appended("test/fixtures/tool-use/judge-calibration.json"))).toEqual(
      expect.arrayContaining(["test/fixtures/tool-use/judge-calibration.json 改了裁判或判分文件"]),
    );
  });

  it("REVERSE: 去掉一个题集的 coverage，它的跑题文件就要同意", () => {
    const removed = json("evals/task-tree/suite.json", (value) => {
      delete value.coverage;
    });
    expect(check({ ...removed, ...appended("scripts/evals/task-tree-live.sh", "# x\n") })).toEqual(
      expect.arrayContaining([
        "evals/task-tree/suite.json 成绩核对从 question-pass-rate 改成了 不核对",
      ]),
    );
  });

  it("改 eval.mjs、suites.mjs 算改检查本身", () => {
    expect(check(appended("scripts/evals/eval.mjs"))).toContain(
      "scripts/evals/eval.mjs 改了评测保护检查本身",
    );
    expect(check(appended("scripts/evals/suites.mjs"))).toContain(
      "scripts/evals/suites.mjs 改了评测保护检查本身",
    );
  });
});
