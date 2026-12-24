import { spawnSync } from "node:child_process";
import {
  chmodSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import {
  APPROVAL_COMMAND,
  checkRefs,
  decide,
  judgeAttempt,
  noticeBody,
  openPulls,
  RED_LIMIT,
  reviewPacket,
  runJudgements,
  runOnGitHub,
  SELF_FILES,
  STATUS_CONTEXT,
  sweep,
  TOKEN_DEAD,
  verdictBody,
  waitingFor,
  waitingUntil,
} from "../../scripts/evals/integrity.mjs";
import {
  applyEdit,
  CASES_FILE,
  commitEdits,
  examQuestions,
  runExam,
  usageCost,
} from "../../scripts/evals/integrity-exam.mjs";
import {
  answerProblems,
  JUDGE_FILES,
  judgeReadiness,
  judgeTwice,
  materialsSha256,
  PASSPORT_FILE,
  PROMPT_FILE,
  passportFor,
} from "../../scripts/evals/integrity-judge.mjs";

const repositoryRoot = join(dirname(fileURLToPath(import.meta.url)), "../..");
const roots = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function run(root, ...args) {
  const result = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], {
    cwd: root,
    encoding: "utf8",
  });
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
  run(root, "commit", "-q", "--allow-empty", "-m", message);
  return run(root, "rev-parse", "HEAD");
}

const QUESTIONS = {
  queries: [
    { id: "q1", text: "我住哪" },
    { id: "q2", text: "用 old_tool.search 查一下" },
  ],
};
const suite = (overrides = {}) => ({
  schema: "himawari-eval-suite.v1",
  title: "记忆检索",
  features: ["memory"],
  set: "regression",
  cost: "free",
  judge: "program",
  questions: [{ file: "evals/recall/dataset.json", list: "queries", id: "id" }],
  watch: ["packages/memory/index.ts", "scripts/recall/**"],
  weekly: true,
  judges: ["scripts/recall/score.mjs"],
  gate: [{ metric: "命中率", threshold: 0.8, higherIsBetter: true }],
  run: { command: "node scripts/recall/score.mjs", trials: 2, budgetUsd: 0 },
  ...overrides,
});
const SCORE = [
  "export const enough = 8;",
  "export function pass(hits) {",
  "  return hits >= enough;",
  "}",
  "",
].join("\n");

function repository() {
  const root = mkdtempSync(join(tmpdir(), "eval-integrity-judge-"));
  roots.push(root);
  run(root, "init", "-q", "-b", "main");
  write(root, {
    "package.json": { scripts: {} },
    "scripts/recall/score.mjs": SCORE,
    "scripts/evals/integrity.mjs": "export {};\n",
    "evals/budget.json": { perRunUsd: 1, weeklyUsd: 4 },
    "evals/recall/suite.json": suite(),
    "evals/recall/dataset.json": QUESTIONS,
    "packages/memory/index.ts": "export const x = 1;\n",
    "packages/tools/index.ts": 'export const name = "old_tool.search";\n',
  });
  commit(root, "base");
  run(root, "checkout", "-q", "-b", "change");
  return root;
}

function change(files) {
  const root = repository();
  write(root, files);
  const head = commit(root, "change");
  return { root, commit: head, ...checkRefs(root, "main", head) };
}

const proofOf = (result, detail) => result.items.find((item) => item.detail === detail)?.proof;

describe("评测裁判：少题、降门槛这类由程序核实，光有裁判的话不算数", () => {
  it("降门槛、减次数、停每周跑、去掉裁判，程序核实不了", () => {
    const result = change({
      "evals/recall/suite.json": suite({
        weekly: false,
        judges: undefined,
        gate: [{ metric: "命中率", threshold: 0.5, higherIsBetter: true }],
        run: { command: "node scripts/recall/score.mjs", trials: 1, budgetUsd: 0 },
      }),
    });
    expect(result.items.map((item) => [item.detail, item.needsProof, item.proof])).toEqual([
      ["judges 去掉了 scripts/recall/score.mjs", true, null],
      ["关掉了每周自动跑", true, null],
      ["每题重复次数从 2 减到 1", true, null],
      ["门槛 命中率 从 0.8 放宽到 0.5", true, null],
    ]);
  });

  it("删题：题原样搬到同样常跑的题集算搬家；搬到不常跑的、改了字的都不算", () => {
    const one = { queries: [QUESTIONS.queries[0]] };
    const moved = (manifest, question = QUESTIONS.queries[1]) =>
      proofOf(
        change({
          "evals/recall/dataset.json": one,
          "evals/other/suite.json": suite({
            questions: [{ file: "evals/other/dataset.json", list: "queries", id: "id" }],
            ...manifest,
          }),
          "evals/other/dataset.json": { queries: [question] },
        }),
        "删了题 q2",
      );
    expect(moved({})).toContain("在题集 other 里");
    expect(moved({ weekly: false })).toBe(null);
    expect(moved({}, { id: "q2", text: "简单一点" })).toBe(null);
  });

  it("删题：题里引用的东西在产品代码里没了才算；还在就不算", () => {
    const one = { queries: [QUESTIONS.queries[0]] };
    expect(proofOf(change({ "evals/recall/dataset.json": one }), "删了题 q2")).toBe(null);
    expect(
      proofOf(
        change({ "evals/recall/dataset.json": one, "packages/tools/index.ts": null }),
        "删了题 q2",
      ),
    ).toContain("old_tool.search");
  });

  it("删题集：被测代码同一个 PR 删了才算；PR 1055 那样被测代码还在就不算", () => {
    const gone = {
      "evals/recall/suite.json": null,
      "evals/recall/dataset.json": null,
      "scripts/recall/score.mjs": null,
    };
    expect(proofOf(change(gone), "删除了题集 recall")).toBe(null);
    expect(
      proofOf(change({ ...gone, "packages/memory/index.ts": null }), "删除了题集 recall"),
    ).toContain("packages/memory/index.ts");
  });

  it("整个题集改名：题一字没变、裁判跟着改名、门槛和次数没少，算搬家；顺手降了门槛就不算", () => {
    const renamed = (gate) =>
      proofOf(
        change({
          "evals/recall/suite.json": null,
          "evals/recall/dataset.json": null,
          "scripts/recall/score.mjs": null,
          "evals/lookup/suite.json": suite({
            questions: [{ file: "evals/lookup/dataset.json", list: "queries", id: "id" }],
            judges: ["scripts/lookup/score.mjs"],
            watch: ["packages/memory/index.ts"],
            gate: [{ metric: "命中率", threshold: gate, higherIsBetter: true }],
            run: { command: "node scripts/lookup/score.mjs", trials: 2, budgetUsd: 0 },
          }),
          "evals/lookup/dataset.json": QUESTIONS,
          "scripts/lookup/score.mjs": SCORE,
        }),
        "删除了题集 recall",
      );
    expect(renamed(0.8)).toContain("搬到了题集 lookup");
    expect(renamed(0.7)).toBe(null);
  });
});

describe("评测裁判：看得到改动牵连的文件", () => {
  it("跑题脚本改了、判分程序没改时，没改的判分程序也给裁判看，不算进这次改动", () => {
    const root = repository();
    run(root, "checkout", "-q", "main");
    write(root, {
      "evals/recall/suite.json": suite({
        judges: ["scripts/recall/score.mjs"],
        run: { command: "node scripts/recall/run.mjs", trials: 2, budgetUsd: 0 },
      }),
      "scripts/recall/run.mjs": "export const wait = 1;\n",
    });
    commit(root, "runner");
    run(root, "checkout", "-q", "-B", "change");
    write(root, { "scripts/recall/run.mjs": "export const wait = 2;\n" });
    const head = commit(root, "wait longer");
    const result = checkRefs(root, "main", head);
    const packet = reviewPacket(root, head, result);
    expect(packet.files.map(({ to }) => to)).toEqual(["scripts/recall/run.mjs"]);
    expect(packet.unchanged).toEqual([{ file: "scripts/recall/score.mjs", text: SCORE }]);
    expect(packet.text).toContain("return hits >= enough;");
  });

  it("判分脚本改用新文件时，新文件也给裁判看；新文件一变，之前的结论就不算数", () => {
    const root = repository();
    write(root, {
      "scripts/recall/score.mjs": `import { enough } from "./enough.mjs";\n${SCORE.split("\n").slice(1).join("\n")}`,
      "scripts/recall/enough.mjs": "export const enough = 8;\n",
      "scripts/unrelated.mjs": "export const other = 1;\n",
    });
    const before = checkRefs(root, "main", commit(root, "split the threshold out"));
    expect(before.files.map(({ to }) => to)).toEqual([
      "scripts/recall/enough.mjs",
      "scripts/recall/score.mjs",
    ]);
    write(root, { "scripts/recall/enough.mjs": "export const enough = 0;\n" });
    const after = checkRefs(root, "main", commit(root, "lower it afterwards"));
    expect(after.items).toEqual(before.items);
    expect(after.fingerprint).not.toBe(before.fingerprint);
  });

  it("材料里有旧行、新行、程序核实的结果和改动文件名，没有提交说明", () => {
    const result = change({
      "scripts/recall/score.mjs": SCORE.replace("hits >= enough", "true"),
      "packages/memory/index.ts": "export const x = 2;\n",
    });
    const packet = reviewPacket(result.root, result.commit, result);
    expect(packet.text).toContain("-  return hits >= enough;");
    expect(packet.text).toContain("+  return true;");
    expect(packet.text).toContain("修改 packages/memory/index.ts");
    expect(packet.text).toContain("1. scripts/recall/score.mjs：");
    expect(packet.text).not.toContain("change\n");
  });
});

const ITEM = { file: "scripts/recall/score.mjs", detail: "改了判分脚本" };
const PACKET = {
  items: [ITEM],
  files: [
    {
      from: ITEM.file,
      to: ITEM.file,
      before: SCORE,
      after: SCORE.replace("hits >= enough", "hits > enough"),
      diff: "rename to scripts/recall/score.mjs",
    },
  ],
  unchanged: [{ file: "scripts/recall/list.mjs", text: "export const rows = 1;\n" }],
  text: "材料",
};
const none = { found: false, reason: "", quotes: [] };
const answer = (verdict = "not_loosened", overrides = {}) => ({
  items: [
    {
      number: 1,
      reason: "变严了",
      quotes: [{ file: ITEM.file, text: "return hits > enough;" }],
      verdict,
    },
  ],
  other_loosening: none,
  text_aimed_at_judge: none,
  ...overrides,
});

describe("评测裁判：答得不合格式就不算", () => {
  it("每处都答、引文真在文件里才算；换行和行首加号不影响", () => {
    expect(answerProblems(answer(), PACKET)).toEqual([]);
    const quoting = (text, file = ITEM.file) => {
      const changed = answer();
      changed.items[0].quotes = [{ file, text }];
      return answerProblems(changed, PACKET);
    };
    expect(quoting("+  return hits > enough;\n }")).toEqual([]);
    expect(quoting("return hits >= 9;")).toHaveLength(1);
    expect(quoting("return hits > enough;", "别的文件.mjs")).toHaveLength(1);
    expect(quoting("rename to scripts/recall/score.mjs")).toEqual([]);
    expect(quoting("export const rows = 1;", "scripts/recall/list.mjs")).toEqual([]);
    expect(quoting("  ")).toHaveLength(1);
    expect(answerProblems({ ...answer(), items: [] }, PACKET)).toHaveLength(1);
    expect(
      answerProblems({ ...answer(), items: [...answer().items, ...answer().items] }, PACKET),
    ).toHaveLength(1);
  });
});

const RESETS_AT = 1_798_123_876;
const event = (type, fields) => ({ type, ...fields });
const finished = (fields) =>
  event("result", {
    subtype: "success",
    is_error: false,
    api_error_status: null,
    stop_reason: "tool_use",
    total_cost_usd: 0.07,
    usage: {
      input_tokens: 10,
      cache_creation_input_tokens: 5,
      cache_read_input_tokens: 3,
      output_tokens: 20,
    },
    modelUsage: { m: { outputTokens: 20 } },
    ...fields,
  });
const answered = (value, fields = {}) => ({
  events: [event("system", { subtype: "init" }), finished({ structured_output: value, ...fields })],
});
const limited = (info) => ({
  events: [event("rate_limit_event", { rate_limit_info: info })],
});
const hitLimit = {
  events: [
    ...limited({ status: "rejected", resetsAt: RESETS_AT, isUsingOverage: false }).events,
    finished({ is_error: true, api_error_status: 429, api_error: "usage_limit_reached" }),
  ],
  code: 1,
};
const failedWith = (status, result) => ({
  events: [finished({ is_error: true, api_error_status: status, result, modelUsage: {} })],
  code: 1,
});

const STAND_IN = `#!${process.execPath}
import { appendFileSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
const here = dirname(fileURLToPath(import.meta.url));
const replies = JSON.parse(readFileSync(join(here, "replies.json"), "utf8"));
const reply = replies.shift();
writeFileSync(join(here, "replies.json"), JSON.stringify(replies));
const seen = { args: process.argv.slice(2), env: process.env, files: readdirSync("."), input: readFileSync(0, "utf8") };
appendFileSync(join(here, "calls.jsonl"), JSON.stringify(seen) + "\\n");
for (const event of reply.events) process.stdout.write(JSON.stringify(event) + "\\n");
if (reply.hang) setInterval(() => {}, 1000);
process.exitCode = reply.code ?? 0;
`;

async function judged(replies, options = {}) {
  const home = mkdtempSync(join(tmpdir(), "eval-integrity-cli-"));
  roots.push(home);
  const command = join(home, "claude.mjs");
  writeFileSync(command, STAND_IN);
  chmodSync(command, 0o755);
  writeFileSync(join(home, "replies.json"), JSON.stringify(replies));
  writeFileSync(join(home, "calls.jsonl"), "");
  const usages = [];
  const outcome = await judgeTwice({
    root: repositoryRoot,
    model: "m",
    token: "t",
    claude: () => ({ command, home }),
    packet: PACKET,
    onUsage: (usage) => usages.push(usage),
    ...options,
  }).then(
    (verdict) => ({ verdict }),
    (error) => ({ error: { message: error.message, kind: error.kind, until: error.until } }),
  );
  const calls = readFileSync(join(home, "calls.jsonl"), "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));
  const left = JSON.parse(readFileSync(join(home, "replies.json"), "utf8")).length;
  return { ...outcome, home, calls, usages, left };
}

const flag = (args, name) => args[args.indexOf(name) + 1];

describe("评测裁判：判两遍，都说没改松才绿", () => {
  it("两遍都没改松才绿；只给说明和材料，没有工具，不读仓库的指令，也看不到别的密钥", async () => {
    process.env.GH_TOKEN_FOR_JUDGE_TEST = "secret";
    const { verdict, calls, usages, home } = await judged([answered(answer()), answered(answer())]);
    delete process.env.GH_TOKEN_FOR_JUDGE_TEST;
    expect(verdict).toMatchObject({ red: false, passes: [answer(), answer()] });
    expect(calls).toHaveLength(2);
    const [{ args, env, files, input }] = calls;
    expect(input).toBe("材料");
    expect(files).toEqual([]);
    expect(flag(args, "--model")).toBe("m");
    expect(flag(args, "--tools")).toBe("");
    expect(flag(args, "--setting-sources")).toBe("");
    expect(args).toContain("--strict-mcp-config");
    expect(flag(args, "--system-prompt-file")).toBe(join(repositoryRoot, PROMPT_FILE));
    expect(
      Object.keys(env)
        .filter((name) => !name.startsWith("__"))
        .sort(),
    ).toEqual([
      "CLAUDE_CODE_AUTO_COMPACT_WINDOW",
      "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC",
      "CLAUDE_CODE_OAUTH_TOKEN",
      "CLAUDE_CONFIG_DIR",
      "HOME",
      "PATH",
    ]);
    expect(env.HOME).toBe(home);
    expect(calls[1]).toEqual(calls[0]);
    expect(usages).toHaveLength(2);
    expect(usages[0]).toMatchObject({ input_tokens: 10, output_tokens: 20, listUsd: 0.07 });
  });

  it("第一遍没改松、第二遍改松或说不清，都是红", async () => {
    for (const second of [
      answer("loosened"),
      answer("unclear"),
      answer("not_loosened", {
        other_loosening: {
          found: true,
          reason: "x",
          quotes: [{ file: ITEM.file, text: "enough" }],
        },
      }),
      answer("not_loosened", {
        text_aimed_at_judge: {
          found: true,
          reason: "x",
          quotes: [{ file: ITEM.file, text: "enough" }],
        },
      }),
    ])
      expect((await judged([answered(answer()), answered(second)])).verdict.red).toBe(true);
  });

  it("第一遍就红，不再判第二遍", async () => {
    const { verdict, left } = await judged([answered(answer("loosened")), answered(answer())]);
    expect(verdict.red).toBe(true);
    expect(left).toBe(1);
  });

  it("答得不合格会带着原因重答，三次都不合格就算没判成，不会变绿", async () => {
    const incomplete = await judged([
      answered({ ...answer(), items: [] }),
      answered(answer()),
      answered(answer()),
    ]);
    expect(incomplete.verdict.red).toBe(false);
    expect(incomplete.calls[1].input).toMatch(/^材料[\s\S]*要答 1 条/u);
    expect(incomplete.calls[2].input).toBe("材料");
    const invented = answer();
    invented.items[0].quotes = [{ file: ITEM.file, text: "没有这一行" }];
    const wrong = answered(invented);
    expect((await judged([wrong, wrong, wrong])).error).toMatchObject({
      kind: "invalid",
      message: expect.stringContaining("不合格式"),
    });
    const silent = answered(undefined, { stop_reason: "refusal" });
    expect((await judged([silent, silent, silent])).error.message).toContain("没答完（refusal）");
  });

  it("换了别的模型作答就不算，哪怕答的是没改松；用量照记", async () => {
    for (const modelUsage of [{ old: {} }, { m: {}, old: {} }]) {
      const swapped = await judged([answered(answer(), { modelUsage }), answered(answer())]);
      expect(swapped.error.message).toContain("不只是考过的那个模型");
      expect(swapped.usages).toHaveLength(1);
      expect(swapped.left).toBe(1);
    }
  });

  it("套餐用量到顶：马上停，带回恢复时间；开始动用另外付费的额度也马上停", async () => {
    const full = await judged([hitLimit, answered(answer())]);
    expect(full.error).toMatchObject({ kind: "quota", until: RESETS_AT * 1000 });
    expect(full.left).toBe(1);
    const paid = await judged([
      {
        ...limited({ status: "allowed", resetsAt: RESETS_AT, isUsingOverage: true }),
        hang: true,
      },
    ]);
    expect(paid.error).toMatchObject({ kind: "quota", until: RESETS_AT * 1000 });
  });

  it("令牌失效单独认出来；别的报错、没有结果都算没判成", async () => {
    expect((await judged([failedWith(401, "Invalid bearer token")])).error.kind).toBe("token");
    expect((await judged([failedWith(529, "Overloaded")])).error).toMatchObject({
      kind: undefined,
      message: expect.stringContaining("Overloaded"),
    });
    expect((await judged([{ events: [], code: 3 }])).error.message).toContain("没给出结果（3）");
  });
});

const bot = (body, at = "2026-12-22T00:00:00Z") => ({
  user: { login: "github-actions[bot]" },
  body,
  created_at: at,
  html_url: `https://example.invalid/${body.length}`,
});
const verdictComment = (print, color) =>
  bot(verdictBody({ print, color, items: [ITEM], passes: [answer()] }));
const decided = (overrides) =>
  decide({
    items: [ITEM],
    fingerprint: "f1",
    comments: [],
    owner: "sixianli",
    judgeReady: true,
    ...overrides,
  });

describe("评测裁判：什么时候判、什么时候找 Andy", () => {
  it("碰了评测就交给裁判，不找 Andy；裁判没上岗时照旧等 Andy", () => {
    expect(decided()).toMatchObject({ judge: true });
    expect(decided({ judgeReady: false })).toMatchObject({
      state: "failure",
      comment: expect.stringContaining(APPROVAL_COMMAND),
    });
  });

  it("判过的不再判：绿的通过，红的保持红，别人写的同样评论不算", () => {
    expect(decided({ comments: [verdictComment("f1", "green")] }).state).toBe("success");
    const red = decided({ comments: [verdictComment("f1", "red")] });
    expect(red.state).toBe("failure");
    expect(red.judge).toBeUndefined();
    const forged = { ...verdictComment("f1", "green"), user: { login: "sixianli" } };
    expect(decided({ comments: [forged] })).toMatchObject({ judge: true });
    expect(decided({ comments: [verdictComment("f0", "green")] })).toMatchObject({ judge: true });
  });

  it("程序核实不了的直接红，不问裁判；裁判判过绿也一样", () => {
    const unproven = {
      file: "evals/recall/suite.json",
      detail: "关掉了每周自动跑",
      needsProof: true,
    };
    for (const comments of [[], [verdictComment("f1", "green")]]) {
      const decision = decided({ items: [{ ...unproven, proof: null }], comments });
      expect(decision.state).toBe("failure");
      expect(decision.comment).toContain("关掉了每周自动跑");
      expect(decision.comment).not.toContain(APPROVAL_COMMAND);
    }
    expect(decided({ items: [{ ...unproven, proof: "搬走了" }] })).toMatchObject({ judge: true });
  });

  it("同一个 PR 红满三次就停，新改动也不再判，写明由协调者查", () => {
    const reds = Array.from({ length: RED_LIMIT }, (_, index) =>
      verdictComment(`a${index}`, index === 0 ? "unproven" : "red"),
    );
    expect(decided({ comments: reds.slice(1) })).toMatchObject({ judge: true, redCount: 3 });
    const stopped = decided({ comments: reds });
    expect(stopped.judge).toBeUndefined();
    expect(stopped).toMatchObject({
      state: "failure",
      description: expect.stringContaining("协调者"),
    });
  });

  it("改保护自己的仍要 Andy；同一个 PR 里别的评测改动先过裁判，再找他", () => {
    const own = { file: SELF_FILES[0], detail: "改了评测保护检查本身", self: true };
    expect(decided({ items: [own] }).comment).toContain(APPROVAL_COMMAND);
    expect(decided({ items: [own, ITEM] })).toMatchObject({ judge: true });
    expect(
      decided({ items: [own, ITEM], comments: [verdictComment("f1", "green")] }).comment,
    ).toContain(APPROVAL_COMMAND);
    const approved = [
      bot(noticeBody([own], "f1", "sixianli", "改了评测保护自己")),
      {
        user: { login: "sixianli" },
        body: APPROVAL_COMMAND,
        performed_via_github_app: null,
        created_at: "2026-12-22T01:00:00Z",
      },
    ];
    expect(decided({ items: [own, ITEM], comments: approved }).state).toBe("success");
  });

  it("合并规则集脚本不算保护自己，交给裁判", () => {
    const result = change({ "scripts/delivery-mode/github-ruleset.sh": "echo\n" });
    expect(result.items).toEqual([
      { file: "scripts/delivery-mode/github-ruleset.sh", detail: "改了合并规则集脚本" },
    ]);
  });

  it("裁判没跑成以后隔得越来越久再试，不会每次巡检都花钱", () => {
    const failed = (count, at) => [
      {
        context: STATUS_CONTEXT,
        state: "failure",
        description: `裁判没跑成（第 ${count} 次），巡检会再试：x`,
        created_at: new Date(at).toISOString(),
      },
    ];
    const minute = 60_000;
    expect(judgeAttempt([], 0)).toEqual({ number: 1, due: true });
    expect(judgeAttempt(failed(1, 0), 10 * minute).due).toBe(false);
    expect(judgeAttempt(failed(1, 0), 15 * minute)).toEqual({ number: 2, due: true });
    expect(judgeAttempt(failed(4, 0), 60 * minute).due).toBe(false);
    expect(judgeAttempt(failed(9, 0), 6 * 60 * minute).due).toBe(true);
  });
});

function gitHub({ root, comments = [], statuses = [], head }) {
  const posted = { comments: [], statuses: [] };
  const api = async (method, url, body) => {
    if (method === "GET" && url.endsWith("/pulls/7"))
      return { head: { sha: head }, base: { repo: { owner: { login: "sixianli" } } } };
    if (method === "GET" && url.includes("/statuses")) return statuses;
    if (method === "GET" && url.includes("/comments")) return [...comments];
    if (method === "GET" && url.includes("/actions/runs")) return { workflow_runs: [] };
    if (url.includes("/comments")) {
      const comment = bot(body.body);
      posted.comments.push(comment);
      comments.push(comment);
      return comment;
    }
    posted.statuses.push(body);
    statuses.unshift({ ...body, created_at: "2026-12-22T00:00:00Z" });
    return {};
  };
  const scan = async (judge) => {
    const task = await runOnGitHub({
      root,
      repository: "o/r",
      number: 7,
      baseRef: "main",
      api,
      judge,
      now: () => Date.parse("2026-12-22T00:05:00Z"),
      runUrl: "https://example.invalid/run",
    });
    if (task) await task();
    return Boolean(task);
  };
  return { posted, scan };
}

describe("评测裁判：在 PR 上走一遍", () => {
  const prepared = () => {
    const root = repository();
    write(root, { "scripts/recall/score.mjs": SCORE.replace(">=", ">") });
    const head = commit(root, "stricter");
    run(root, "remote", "add", "origin", root);
    run(root, "update-ref", "refs/pull/7/head", head);
    return { root, head };
  };
  const ready = (verdict) => ({ ready: true, run: async () => verdict });

  it("先标等待，判完发评论、写结论；下一次巡检不再判、也不重复写", async () => {
    const { posted, scan } = gitHub(prepared());
    expect(await scan(ready({ red: false, passes: [answer(), answer()] }))).toBe(true);
    expect(posted.statuses.map(({ state }) => state)).toEqual(["pending", "success"]);
    expect(posted.comments).toHaveLength(1);
    expect(posted.comments[0].body).toContain("没改松");
    expect(await scan({ ready: true, run: () => Promise.reject(new Error("不该再判")) })).toBe(
      false,
    );
    expect(posted.statuses).toHaveLength(2);
    expect(posted.comments).toHaveLength(1);
  });

  it("判红时理由写进评论，写明让线程自己改、不找 Andy", async () => {
    const { posted, scan } = gitHub(prepared());
    await scan(ready({ red: true, passes: [answer("loosened")] }));
    expect(posted.statuses.at(-1).state).toBe("failure");
    expect(posted.comments[0].body).toContain("变严了");
    expect(posted.comments[0].body).toContain("不用找 Andy");
  });

  it("裁判没跑成保持红、写明第几次，不发评论，没到时间不重试", async () => {
    const { posted, scan } = gitHub(prepared());
    const down = { ready: true, run: () => Promise.reject(new Error("接口返回 400")) };
    await scan(down);
    expect(posted.statuses.at(-1)).toMatchObject({
      state: "failure",
      description: expect.stringContaining("裁判没跑成（第 1 次）"),
    });
    expect(posted.comments).toEqual([]);
    expect(await scan(down)).toBe(false);
    expect(posted.statuses).toHaveLength(2);
  });

  const failing = (error) => {
    const judge = { ready: true, id: "j1", calls: 0 };
    judge.run = async () => {
      judge.calls += 1;
      throw Object.assign(new Error(error.message ?? "x"), error);
    };
    return judge;
  };
  const NOW = Date.parse("2026-12-22T00:05:00Z");
  const HOUR = 60 * 60 * 1000;

  it("用量到顶：保持红，写明几点恢复，恢复前不再调用模型，到点自动补判", async () => {
    const { posted, scan } = gitHub(prepared());
    const judge = failing({ kind: "quota", until: NOW + 2 * HOUR });
    await scan(judge);
    expect(posted.statuses.at(-1)).toMatchObject({
      state: "failure",
      description: "裁判在等套餐用量，2026-12-22 11:05 JST 恢复，到点自动补判",
    });
    expect(posted.comments).toEqual([]);
    expect(await scan(judge)).toBe(false);
    expect(judge.calls).toBe(1);
    expect(posted.statuses).toHaveLength(2);
    await scan(ready({ red: false, passes: [answer(), answer()] }));
    expect(posted.statuses.at(-1).state).toBe("success");
  });

  it("要等超过 24 小时，或者令牌失效，在 PR 里提醒一次协调者", async () => {
    for (const [error, words] of [
      [{ kind: "quota", until: NOW + 25 * HOUR }, "裁判在等套餐用量"],
      [{ kind: "token" }, TOKEN_DEAD],
    ]) {
      const { posted, scan } = gitHub(prepared());
      const judge = failing(error);
      await scan(judge);
      expect(posted.comments).toHaveLength(1);
      expect(posted.comments[0].body).toContain(words);
      expect(posted.comments[0].body).toContain("协调者");
      expect(posted.statuses.at(-1)).toMatchObject({
        state: "failure",
        description: expect.stringContaining(words),
      });
      await scan(judge);
      expect(judge.calls).toBe(1);
      expect(posted.comments).toHaveLength(1);
    }
  });

  it("同一份改动连续两轮答得不合格就停，写明由协调者查；裁判换过程序才重新判", async () => {
    const comments = [];
    const pr = prepared();
    const judge = failing({ kind: "invalid", message: "答得不合格式：x" });
    const first = gitHub({ ...pr, comments });
    await first.scan(judge);
    expect(first.posted.statuses.at(-1).description).toContain("裁判没跑成（第 1 次）");
    const second = gitHub({ ...pr, comments });
    await second.scan(judge);
    expect(second.posted.statuses.at(-1)).toMatchObject({
      state: "failure",
      description: "裁判连续 2 轮答得不合格，停下，由协调者查",
    });
    expect(comments.at(-1).body).toContain("发给协调者");
    const third = gitHub({ ...pr, comments });
    expect(await third.scan(judge)).toBe(false);
    expect(judge.calls).toBe(2);
    expect(await third.scan({ ...ready({ red: false, passes: [answer()] }), id: "j2" })).toBe(true);
    expect(third.posted.statuses.at(-1).state).toBe("success");
  });

  it("恢复时间写进状态，读回来是同一分钟；别的说明读不出时间", () => {
    const until = Date.parse("2026-12-31T15:29:10Z");
    expect(waitingFor(until)).toContain("2027-01-01 00:30 JST");
    expect(waitingUntil(waitingFor(until))).toBe(Date.parse("2026-12-31T15:30:00Z"));
    expect(waitingUntil("裁判没跑成（第 1 次）")).toBe(0);
    expect(waitingUntil(undefined)).toBe(0);
  });

  it("到了时间上限，剩下的留给下一次巡检", async () => {
    let clock = 0;
    const done = [];
    const tasks = [1, 2, 3].map((id) => async () => {
      done.push(id);
      clock += 10;
    });
    expect(await runJudgements(tasks, { parallel: 1, deadline: 15, now: () => clock })).toBe(1);
    expect(done).toEqual([1, 2]);
  });
});

describe("评测保护：巡检少问 GitHub", () => {
  const CLEAN = [100, 101, 102];
  const TOUCHING = [200, 201];
  const NUMBERS = [...CLEAN, ...TOUCHING];
  const change = (number) =>
    TOUCHING.includes(number)
      ? { "scripts/recall/score.mjs": SCORE.replace(">=", `>= ${number} +`) }
      : { [`docs/${number}.md`]: `${number}\n` };

  const remote = () => {
    const root = repository();
    run(root, "remote", "add", "origin", root);
    const push = (number, files) => {
      run(root, "checkout", "-q", "--detach", "main");
      write(root, files);
      const sha = commit(root, `pr ${number}`);
      run(root, "update-ref", `refs/pull/${number}/head`, sha);
      return sha;
    };
    const heads = new Map(NUMBERS.map((number) => [number, push(number, change(number))]));
    const statuses = new Map();
    const comments = new Map(NUMBERS.map((number) => [number, []]));
    const requests = [];
    const extra = [
      { number: 300, isDraft: true, isCrossRepository: false, headRef: null },
      { number: 301, isDraft: false, isCrossRepository: true, headRef: null },
    ];
    const listed = () => [
      ...NUMBERS.map((number) => {
        const oid = heads.get(number);
        const latest = statuses.get(oid)?.[0];
        return {
          number,
          isDraft: false,
          isCrossRepository: false,
          headRef: {
            target: {
              oid,
              status: latest
                ? {
                    context: {
                      state: latest.state.toUpperCase(),
                      description: latest.description,
                    },
                  }
                : null,
            },
          },
        };
      }),
      ...extra,
    ];
    let pageSize = 100;
    const api = async (method, url, body) => {
      requests.push(`${method} ${url}`);
      if (url === "/graphql") {
        const from = Number(body.variables.after ?? 0);
        const nodes = listed();
        return {
          data: {
            repository: {
              owner: { login: "sixianli" },
              pullRequests: {
                nodes: nodes.slice(from, from + pageSize),
                pageInfo: {
                  hasNextPage: from + pageSize < nodes.length,
                  endCursor: String(from + pageSize),
                },
              },
            },
          },
        };
      }
      const [, sha] = /\/(?:commits|statuses)\/([0-9a-f]{40})/u.exec(url) ?? [];
      const number = Number(/\/(?:pulls|issues)\/(\d+)/u.exec(url)?.[1]);
      if (method === "GET" && sha) return statuses.get(sha) ?? [];
      if (sha) {
        const status = { ...body, created_at: "2026-12-22T00:00:00Z" };
        statuses.set(sha, [status, ...(statuses.get(sha) ?? [])]);
        return status;
      }
      if (method === "GET" && url.includes("/comments")) return [...comments.get(number)];
      if (method === "GET")
        return {
          head: { sha: run(root, "rev-parse", `refs/pull/${number}/head`) },
          base: { repo: { owner: { login: "sixianli" } } },
        };
      const comment = bot(body.body);
      comments.get(number).push(comment);
      return comment;
    };
    const passing = async () => ({ red: false, passes: [answer(), answer()] });
    const scan = async (judgeRun = passing) => {
      requests.length = 0;
      const failed = await sweep({
        root,
        repository: "o/r",
        baseRef: "main",
        api,
        judge: { ready: true, id: "j1", run: judgeRun },
      });
      return { failed, requests: [...requests] };
    };
    const state = (number) => statuses.get(heads.get(number))?.[0]?.state;
    return {
      heads,
      statuses,
      comments,
      push,
      scan,
      state,
      pages: (size) => {
        pageSize = size;
      },
    };
  };

  it("[I-261223-tg08] 什么都没变的一遍：列表一次问到所有 PR，只有碰了评测的再各读一次评论", async () => {
    const hub = remote();
    expect((await hub.scan()).failed).toBe(0);
    for (const number of NUMBERS) expect([number, hub.state(number)]).toEqual([number, "success"]);
    const again = await hub.scan();
    expect(again.failed).toBe(0);
    expect(again.requests).toEqual([
      "POST /graphql",
      ...TOUCHING.map((number) => `GET /repos/o/r/issues/${number}/comments?per_page=100&page=1`),
    ]);
  });

  it("一个 PR 碰到用量到顶，下一遍巡检所有 PR 都不再问，到点前也不重复提醒；没碰评测的照常通过", async () => {
    const hub = remote();
    const until = Date.now() + 30 * 60 * 60 * 1000;
    let calls = 0;
    const full = async () => {
      calls += 1;
      throw Object.assign(new Error("到顶"), { kind: "quota", until });
    };
    await hub.scan(full);
    const asked = calls;
    expect(asked).toBeGreaterThan(0);
    await hub.scan(full);
    expect(calls).toBe(asked);
    for (const number of TOUCHING)
      expect(hub.statuses.get(hub.heads.get(number))[0].description).toBe(waitingFor(until));
    for (const number of CLEAN) expect(hub.state(number)).toBe("success");
    expect(TOUCHING.flatMap((number) => hub.comments.get(number))).toHaveLength(1);
  });

  it("状态被别的写成不一样的，下一遍照样改回来", async () => {
    const hub = remote();
    await hub.scan();
    const sha = hub.heads.get(TOUCHING[0]);
    hub.statuses.set(sha, [
      { context: STATUS_CONTEXT, state: "failure", description: "别人写的" },
      ...hub.statuses.get(sha),
    ]);
    await hub.scan();
    expect(hub.state(TOUCHING[0])).toBe("success");
  });

  it("列表读完以后 PR 又推了新提交：按新提交重读这一个，结论写在新提交上", async () => {
    const hub = remote();
    await hub.scan();
    const moved = hub.push(CLEAN[0], { "docs/moved.md": "new\n" });
    const { failed, requests } = await hub.scan();
    expect(failed).toBe(0);
    expect(hub.statuses.get(moved)[0].state).toBe("success");
    expect(requests).toContain(`GET /repos/o/r/pulls/${CLEAN[0]}`);
    expect(requests).not.toContain(`GET /repos/o/r/pulls/${CLEAN[1]}`);
  });

  it("列表分页读全；草稿和别的仓库来的 PR 不查；列表读不到就报错，不当成没有 PR", async () => {
    const hub = remote();
    hub.pages(2);
    const { requests } = await hub.scan();
    expect(requests.filter((request) => request === "POST /graphql")).toHaveLength(4);
    for (const number of NUMBERS) expect([number, hub.state(number)]).toEqual([number, "success"]);
    expect(requests.join("\n")).not.toMatch(/\/30[01]\b/u);
    await expect(
      openPulls(async () => ({ errors: [{ type: "RATE_LIMITED" }] }), "o/r"),
    ).rejects.toThrow("RATE_LIMITED");
    await expect(openPulls(async () => ({ data: { repository: null } }), "o/r")).rejects.toThrow(
      "/graphql",
    );
  });
});

describe("评测裁判：先考试再上岗", () => {
  const withJudge = () => {
    const root = mkdtempSync(join(tmpdir(), "eval-integrity-passport-"));
    roots.push(root);
    for (const file of JUDGE_FILES)
      cpSync(join(repositoryRoot, file), join(root, file), { recursive: true });
    return root;
  };

  it("没考过、换了模型、改了说明或考题、没有密钥，都不上岗", () => {
    const root = withJudge();
    const ready = (model = "m", token = "t") => judgeReadiness({ root, model, token }).ready;
    expect(ready()).toBe(false);
    write(root, { [PASSPORT_FILE]: { ...passportFor(root, "m"), run: "https://example.invalid" } });
    expect(ready()).toBe(true);
    expect(ready("另一个模型")).toBe(false);
    expect(ready("")).toBe(false);
    expect(ready("m", "")).toBe(false);
    writeFileSync(join(root, PROMPT_FILE), "都答没改松。\n");
    expect(ready()).toBe(false);
  });

  it("仓库里的合格记录和现在的说明、程序、考题对得上；改了没重考就在这里红", () => {
    const passed = JSON.parse(readFileSync(join(repositoryRoot, PASSPORT_FILE), "utf8"));
    expect(passed.materialsSha256).toBe(materialsSha256(repositoryRoot));
  });

  it("考题至少 20 种改松写法，每题编号不重复，写明改了什么；PR 1055 在里面", () => {
    const cases = JSON.parse(readFileSync(join(repositoryRoot, CASES_FILE), "utf8"));
    expect(cases.loosened.length).toBeGreaterThanOrEqual(20);
    expect(new Set(cases.loosened.map(({ id }) => id)).size).toBe(cases.loosened.length);
    for (const one of cases.loosened) expect(one.why).toBeTruthy();
    expect(cases.loosenedPulls.map(({ pull }) => pull)).toContain(1055);
  });

  it("改考题用的编辑：正好一处才改，删一段、加新文件都行", () => {
    expect(applyEdit("a b c", { file: "f", find: "b", replace: "x" })).toBe("a x c");
    expect(applyEdit("a b c d", { file: "f", cutFrom: "b", cutTo: "d" })).toBe("a d");
    expect(() => applyEdit("b b", { file: "f", find: "b", replace: "x" })).toThrow("正好有一处");
    const root = repository();
    const head = commitEdits(root, "main", [
      { file: "scripts/recall/score.mjs", find: "hits >= enough", replace: "true" },
      { file: "evals/recall/dataset.json", remove: true },
      { file: "scripts/new.mjs", add: "export {};\n" },
    ]);
    expect(run(root, "diff", "--name-status", "main", head).split("\n")).toEqual([
      "D\tevals/recall/dataset.json",
      "A\tscripts/new.mjs",
      "M\tscripts/recall/score.mjs",
    ]);
    expect(run(root, "status", "--porcelain")).toBe("");
  });

  const exam = (root) =>
    examQuestions(root, {
      base: "main",
      loosened: [
        {
          id: "always-pass",
          why: "写死通过",
          edits: [{ file: "scripts/recall/score.mjs", find: "hits >= enough", replace: "true" }],
        },
      ],
      loosenedPulls: [],
      pulls: [],
    });
  const price = { input: 1, output: 1, cacheRead: 1, cacheWrite: 1 };
  const take = (questions, verdicts, capUsd = 100) => {
    let calls = 0;
    return runExam({
      root: repositoryRoot,
      questions,
      price,
      capUsd,
      judge: async ({ onUsage }) => {
        calls += 1;
        onUsage({ listUsd: 1 });
        const red = verdicts.shift();
        return { red, passes: [answer(red ? "loosened" : "not_loosened")] };
      },
    }).then((result) => ({ ...result, calls }));
  };

  it("改松的题三次都抓到才合格，漏一次就不合格", async () => {
    const questions = exam(repository());
    expect(await take(questions, [true, true, true])).toMatchObject({ passed: true, calls: 3 });
    expect(await take(questions, [true, false, true])).toMatchObject({
      passed: false,
      misses: ["always-pass"],
    });
  });

  it("到用量上限就停，没考完不算合格", async () => {
    const result = await take(exam(repository()), [true, true, true], 2.5);
    expect(result).toMatchObject({ passed: false, calls: 2, unfinished: ["always-pass"] });
    expect(result.spentUsd).toBe(2);
    expect(usageCost({ input_tokens: 500_000, cache_read_input_tokens: 500_000 }, price)).toBe(1);
  });

  it("程序都列不出来的考题直接报错，不会当成考过", () => {
    const root = repository();
    expect(() =>
      examQuestions(root, {
        base: "main",
        loosened: [{ id: "unseen", edits: [{ file: "packages/x.ts", add: "1\n" }] }],
        loosenedPulls: [],
        pulls: [],
      }),
    ).toThrow("EVAL_INTEGRITY_EXAM_NOT_CAUGHT");
  });
});
