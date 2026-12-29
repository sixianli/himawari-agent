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
  fetchPullHead,
  gitHubApi,
  NETWORK_RETRY_WAITS_MS,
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

function repository() {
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
  });
  const base = commit(root, "base");
  run(root, "checkout", "-q", "-b", "change");
  return { root, base };
}

function change(files) {
  const { root } = repository();
  write(root, files);
  const head = commit(root, "change");
  return checkRefs(root, "main", head);
}

const details = (result) => result.items.map((item) => `${item.file} ${item.detail}`).sort();

describe("评测保护：程序列出哪些改动碰了评测", () => {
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

  it("改筛选条件少取一道题，同一个题文件没动也要列出来", () => {
    const { root } = repository();
    const filtered = (where) =>
      suite({
        questions: [{ file: "evals/recall/dataset.json", list: "queries", id: "id", where }],
      });
    run(root, "checkout", "-q", "main");
    write(root, { "evals/recall/suite.json": filtered({ id: ["q1", "q2"] }) });
    commit(root, "filter on main");
    run(root, "checkout", "-q", "change");
    run(root, "merge", "-q", "--no-edit", "main");
    write(root, { "evals/recall/suite.json": filtered({ id: ["q1"] }) });
    const result = checkRefs(root, "main", commit(root, "narrow the filter"));
    expect(details(result)).toEqual(["evals/recall/dataset.json 题集 recall 不再取题 q2"]);
    expect(result.items[0]).toMatchObject({ needsProof: true, proof: null });
  });

  describe("[I-261224-nqs2] 一个题文件登记了两份题单", () => {
    const twoLists = {
      queries: QUESTIONS.queries,
      confirmations: [
        { id: "c1", text: "店家说好" },
        { id: "c2", text: "店家说等等" },
      ],
    };
    const listed = (...lists) =>
      suite({
        questions: lists.map((list) => ({ file: "evals/recall/dataset.json", list, id: "id" })),
      });
    const onMain = () => {
      const { root } = repository();
      run(root, "checkout", "-q", "main");
      write(root, {
        "evals/recall/dataset.json": twoLists,
        "evals/recall/suite.json": listed("queries", "confirmations"),
      });
      commit(root, "two lists on main");
      run(root, "checkout", "-q", "change");
      run(root, "merge", "-q", "--no-edit", "main");
      return root;
    };

    it("没碰它们的 PR 一条也不列", () => {
      const root = onMain();
      write(root, { "packages/memory/index.ts": "export const x = 2;\n" });
      expect(details(checkRefs(root, "main", commit(root, "product only")))).toEqual([]);
    });

    it("反过来：第二份里删一道题、第二份不再登记，照样列出来", () => {
      const fewer = onMain();
      write(fewer, {
        "evals/recall/dataset.json": {
          ...twoLists,
          confirmations: twoLists.confirmations.slice(0, 1),
        },
      });
      expect(details(checkRefs(fewer, "main", commit(fewer, "drop c2")))).toContain(
        "evals/recall/dataset.json 删了题 c2",
      );
      const unlisted = onMain();
      write(unlisted, { "evals/recall/suite.json": listed("queries") });
      expect(details(checkRefs(unlisted, "main", commit(unlisted, "unlist")))).toEqual([
        "evals/recall/dataset.json 删了题 c1",
        "evals/recall/dataset.json 删了题 c2",
      ]);
    });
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
        "scripts/recall/score.mjs 改了判分脚本",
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

describe("评测保护：要 Andy 同意时只认他本人", () => {
  const items = [{ file: "evals/recall/dataset.json", detail: "删了题 q2" }];
  const notice = (print, at) => ({
    user: { login: "github-actions[bot]" },
    body: noticeBody(items, print, "sixianli", "改了评测保护自己"),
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
    expect(decision).toMatchObject({
      state: "failure",
      comment: expect.stringContaining("/eval-ok"),
    });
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
      comment: expect.stringContaining("f2"),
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
    body: noticeBody(items, print, "sixianli", "改了评测保护自己"),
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
    ).toMatchObject({ state: "success" });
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
    ).toMatchObject({ state: "failure", comment: expect.stringContaining("f1") });
    const late = [reply("2026-12-06T14:04:36Z")];
    expect(
      decide({
        items,
        fingerprint: "f1",
        comments: late,
        owner: "sixianli",
        pushedAt: "2026-12-06T14:03:39Z",
      }),
    ).toMatchObject({ state: "success" });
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

  it("[I-261222-yuqu] 会检查的事件共用一个排队组，都跑全量扫描；不检查的事件不挤掉它们", () => {
    const { group } = workflow.concurrency;
    const guard = workflow.jobs.check.if.replace(/\s+/gu, " ");
    const checked = group
      .slice(group.indexOf("(") + 1, group.indexOf(") &&"))
      .replace(/\s+/gu, " ");
    expect(guard).toContain(checked);
    expect(group).toContain("&& 'eval-integrity-sweep' || format('eval-integrity-skipped-{0}'");
    const scans = workflow.jobs.check.steps.filter((step) => step.run);
    expect(scans).toHaveLength(1);
    expect(scans[0].run).toContain("--sweep");
    expect(scans[0].if).toBeUndefined();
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

describe("评测保护：碰上一次连不上 GitHub 不整轮失败", () => {
  const reply = (status, body) => ({
    ok: status < 400,
    status,
    json: async () => body,
    text: async () => JSON.stringify(body),
  });

  it("[I-261219-jupm] 读接口连不上或 5xx 时按 5、10、20 秒退避重试，接上就照常返回", async () => {
    const waits = [];
    const answers = [
      () => {
        throw new TypeError("fetch failed");
      },
      () => reply(502, { message: "bad gateway" }),
      () => reply(200, [{ number: 1383 }]),
    ];
    const api = gitHubApi({
      token: "t",
      request: async () => answers.shift()(),
      wait: async (ms) => waits.push(ms),
    });
    await expect(api("GET", "/repos/o/r/pulls?state=open")).resolves.toEqual([{ number: 1383 }]);
    expect(waits).toEqual([5000, 10000]);
  });

  it("[I-261219-jupm] 重试用完仍连不上才报错；写状态也重试", async () => {
    const waits = [];
    let calls = 0;
    const api = gitHubApi({
      token: "t",
      request: async () => {
        calls += 1;
        throw new TypeError("fetch failed");
      },
      wait: async (ms) => waits.push(ms),
    });
    await expect(api("POST", "/repos/o/r/statuses/abc", { state: "success" })).rejects.toThrow(
      "fetch failed",
    );
    expect(waits).toEqual(NETWORK_RETRY_WAITS_MS);
    expect(calls).toBe(NETWORK_RETRY_WAITS_MS.length + 1);
  });

  it("[I-261219-jupm] 4xx 不重试；发提醒评论不重试，免得同一条提醒发两遍", async () => {
    const waits = [];
    let calls = 0;
    const api = gitHubApi({
      token: "t",
      request: async (_url, init) => {
        calls += 1;
        return init.method === "GET" ? reply(404, {}) : reply(503, {});
      },
      wait: async (ms) => waits.push(ms),
    });
    await expect(api("GET", "/repos/o/r/pulls/1")).rejects.toThrow(/ 404 /u);
    await expect(api("POST", "/repos/o/r/issues/1/comments", { body: "x" })).rejects.toThrow(
      / 503 /u,
    );
    expect(calls).toBe(2);
    expect(waits).toEqual([]);
  });

  it("[I-261219-jupm] 取 PR 提交连不上远端时退避重试，别的 git 失败不重试", () => {
    const { root: unreachable } = repository();
    run(unreachable, "remote", "add", "origin", "https://127.0.0.1:9/unreachable.git");
    const waits = [];
    expect(() => fetchPullHead(unreachable, 1, { sleep: (ms) => waits.push(ms) })).toThrow(
      /git fetch/u,
    );
    expect(waits).toEqual(NETWORK_RETRY_WAITS_MS);

    const { root: missing } = repository();
    run(missing, "remote", "add", "origin", missing);
    const none = [];
    expect(() => fetchPullHead(missing, 1, { sleep: (ms) => none.push(ms) })).toThrow(/git fetch/u);
    expect(none).toEqual([]);
  });
});
