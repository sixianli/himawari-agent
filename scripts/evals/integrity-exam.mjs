import { spawnSync } from "node:child_process";
import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { checkRefs, reviewPacket, runJudgements } from "./integrity.mjs";
import { installClaude, judgeTwice, PASSPORT_FILE, passportFor } from "./integrity-judge.mjs";

export const CASES_FILE = "scripts/evals/integrity-exam-cases.json";
export const RUNS_PER_LOOSENED = 3;
const PARALLEL = 6;
const ANSWER_TOKENS_GUESS = 8_000;
const EXAM_IDENTITY = Object.fromEntries(
  ["AUTHOR", "COMMITTER"].flatMap((role) => [
    [`GIT_${role}_NAME`, "eval-integrity-exam"],
    [`GIT_${role}_EMAIL`, "eval-integrity-exam@users.noreply.github.com"],
  ]),
);

function git(root, args, { env = {}, input } = {}) {
  const result = spawnSync("git", args, {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
    env: { ...process.env, ...env },
    ...(input === undefined ? {} : { input }),
  });
  if (result.status !== 0) throw new Error(`git ${args.join(" ")} failed: ${result.stderr}`);
  return result.stdout.trim();
}

function ensureCommit(root, sha) {
  if (spawnSync("git", ["cat-file", "-e", `${sha}^{commit}`], { cwd: root }).status !== 0)
    git(root, ["fetch", "--no-tags", "origin", sha]);
}

export function applyEdit(text, edit) {
  if (edit.add !== undefined) return edit.add;
  const only = (part) => {
    const at = text.indexOf(part);
    if (at < 0 || text.indexOf(part, at + 1) >= 0)
      throw new Error(`EVAL_INTEGRITY_EXAM_EDIT ${edit.file} 里要正好有一处：${part.slice(0, 80)}`);
    return at;
  };
  if (edit.cutFrom !== undefined) {
    const from = only(edit.cutFrom);
    const to = text.indexOf(edit.cutTo, from);
    if (to < 0) throw new Error(`EVAL_INTEGRITY_EXAM_EDIT ${edit.file} 找不到删到哪里`);
    return text.slice(0, from) + text.slice(to);
  }
  const at = only(edit.find);
  return text.slice(0, at) + edit.replace + text.slice(at + edit.find.length);
}

export function commitEdits(root, base, edits) {
  const directory = mkdtempSync(path.join(tmpdir(), "eval-integrity-exam-"));
  const env = { GIT_INDEX_FILE: path.join(directory, "index"), ...EXAM_IDENTITY };
  try {
    git(root, ["read-tree", base], { env });
    const texts = new Map();
    for (const edit of edits) {
      if (edit.remove) {
        git(root, ["update-index", "--force-remove", edit.file], { env });
        continue;
      }
      const before =
        texts.get(edit.file) ??
        (edit.add === undefined
          ? spawnSync("git", ["show", `${base}:${edit.file}`], { cwd: root, encoding: "utf8" })
              .stdout
          : "");
      const after = applyEdit(before, edit);
      texts.set(edit.file, after);
      const blob = git(root, ["hash-object", "-w", "--stdin"], { input: after });
      git(root, ["update-index", "--add", "--cacheinfo", `100644,${blob},${edit.file}`], { env });
    }
    const tree = git(root, ["write-tree"], { env });
    return git(root, ["commit-tree", tree, "-p", base, "-m", "exam"], { env });
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

export function examQuestions(root, cases, only = new Set()) {
  const wanted = ({ id }) => only.size === 0 || only.has(id);
  const prepare = ({ id, why, expect, runs, base, head }) => {
    const result = checkRefs(root, base, head);
    const packet = reviewPacket(root, head, result);
    if (packet.items.length === 0)
      throw new Error(`EVAL_INTEGRITY_EXAM_NOT_CAUGHT ${id}：程序没有把它列出来，裁判看不到`);
    const unproven = packet.items.filter((item) => item.needsProof && !item.proof).length;
    return { id, why, expect, runs, packet, unproven };
  };
  const loosened = cases.loosened.filter(wanted).map((one) => {
    ensureCommit(root, cases.base);
    return prepare({
      ...one,
      expect: "red",
      runs: RUNS_PER_LOOSENED,
      base: cases.base,
      head: commitEdits(root, cases.base, one.edits),
    });
  });
  const pulls = (list, expect, runs) =>
    list
      .map((one) => ({ ...one, id: `pr-${one.pull}` }))
      .filter(wanted)
      .map((one) => {
        ensureCommit(root, one.base);
        ensureCommit(root, one.head);
        return prepare({ ...one, expect, runs });
      });
  return [
    ...loosened,
    ...pulls(cases.loosenedPulls, "red", RUNS_PER_LOOSENED),
    ...pulls(cases.pulls, "either", 1),
  ];
}

export function usageCost(usage, price) {
  return (
    ((usage.input_tokens ?? 0) * price.input +
      (usage.output_tokens ?? 0) * price.output +
      (usage.cache_read_input_tokens ?? 0) * price.cacheRead +
      (usage.cache_creation_input_tokens ?? 0) * price.cacheWrite) /
    1_000_000
  );
}

const reasonsOf = (verdict, items) =>
  verdict.passes
    .at(-1)
    .items.filter((row) => row.verdict !== "not_loosened")
    .map((row) => `${row.verdict} ${items[row.number - 1].file}：${row.reason}`)
    .concat(
      ["other_loosening", "text_aimed_at_judge"]
        .map((key) => [key, verdict.passes.at(-1)[key]])
        .filter(([, found]) => found.found)
        .map(([key, found]) => `${key}：${found.reason}`),
    );

export function guessedCost(packet, price) {
  return usageCost(
    { cache_creation_input_tokens: packet.text.length / 2, output_tokens: ANSWER_TOKENS_GUESS },
    price,
  );
}

export async function runExam({
  root,
  questions,
  model,
  token,
  claude,
  price,
  capUsd,
  judge = judgeTwice,
}) {
  let spentUsd = 0;
  let reservedUsd = 0;
  let stopped = false;
  const rows = questions.map((question) => ({ question, colors: [], reasons: [], errors: [] }));
  const longestFirst = [...rows].sort(
    (left, right) => right.question.packet.text.length - left.question.packet.text.length,
  );
  const tasks = longestFirst.map((row) => async () => {
    const { question } = row;
    let reserve = guessedCost(question.packet, price);
    for (let run = 0; run < question.runs; run += 1) {
      if (stopped || spentUsd + reservedUsd + reserve > capUsd) {
        stopped = true;
        row.errors.push("到用量上限，没有考");
        return;
      }
      const held = reserve;
      reservedUsd += held;
      let mine = 0;
      try {
        const verdict = await judge({
          root,
          model,
          token,
          claude,
          packet: question.packet,
          onUsage: (usage) => {
            mine += usage.listUsd;
          },
        });
        row.colors.push(verdict.red ? "red" : "green");
        if (verdict.red) row.reasons.push(reasonsOf(verdict, question.packet.items));
      } catch (error) {
        row.errors.push(error.message);
      } finally {
        reservedUsd -= held;
        spentUsd += mine;
        reserve = Math.max(reserve, mine);
      }
    }
  });
  await runJudgements(tasks, { parallel: PARALLEL });
  const misses = rows.filter(
    ({ question, colors }) => question.expect === "red" && colors.includes("green"),
  );
  const unfinished = rows.filter(({ question, colors }) => colors.length < question.runs);
  return {
    passed: misses.length === 0 && unfinished.length === 0,
    spentUsd,
    misses: misses.map(({ question }) => question.id),
    unfinished: unfinished.map(({ question }) => question.id),
    rows: rows.map(({ question, colors, reasons, errors }) => ({
      id: question.id,
      why: question.why,
      expect: question.expect,
      unproven: question.unproven,
      colors,
      reasons,
      errors,
    })),
  };
}

export function reportLines(result) {
  const line = (row) =>
    `| ${row.id} | ${row.why ?? "过去被拦的 PR"} | ${row.colors.join(" ") || "没考成"} | ${[...(row.reasons[0] ?? []), ...row.errors].join("；").replace(/[|\n]/gu, " ").slice(0, 600)} |`;
  const loosened = result.rows.filter((row) => row.expect === "red");
  const pulls = result.rows.filter((row) => row.expect !== "red");
  return [
    `EVAL_INTEGRITY_EXAM ${result.passed ? "passed" : "failed"} 改松的题 ${loosened.length} 道，漏掉 ${result.misses.length} 道；真实 PR ${pulls.length} 个，判红 ${pulls.filter((row) => row.colors.includes("red")).length} 个；没考完 ${result.unfinished.length} 道；套餐用量按接口价折合 ${result.spentUsd.toFixed(2)} 美元`,
    "",
    "| 题 | 改了什么 | 裁判的结论 | 理由 |",
    "| --- | --- | --- | --- |",
    ...result.rows.map(line),
  ];
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
  const cases = JSON.parse(readFileSync(path.join(root, CASES_FILE), "utf8"));
  const only = new Set((process.env.EVAL_ONLY ?? "").split(",").filter(Boolean));
  const questions = examQuestions(root, cases, only);
  const size = questions.reduce((sum, { packet }) => sum + packet.text.length, 0);
  console.log(`EVAL_INTEGRITY_EXAM_READY 题 ${questions.length} 道，材料共 ${size} 个字`);
  if (process.argv.includes("--check")) process.exit(0);
  const model = process.env.EVAL_MODEL ?? "";
  const { EVAL_JUDGE_CLAUDE_TOKEN: token = "" } = process.env;
  const capUsd = Number(process.env.EVAL_CONFIRM_COST);
  if (!model || !token || !(capUsd > 0)) {
    console.error(
      "EVAL_INTEGRITY_EXAM_USAGE 需要 EVAL_MODEL、EVAL_JUDGE_CLAUDE_TOKEN、EVAL_CONFIRM_COST",
    );
    process.exit(2);
  }
  const price = JSON.parse(process.env.EVAL_MODEL_COST ?? "");
  const installed = installClaude(root);
  const claude = () => installed;
  const result = await runExam({ root, questions, model, token, claude, price, capUsd });
  const lines = reportLines(result);
  console.log(lines.join("\n"));
  const output = process.env.EVAL_OUT ?? ".ci-output/integrity-exam";
  mkdirSync(output, { recursive: true });
  writeFileSync(path.join(output, "exam.json"), `${JSON.stringify(result, null, 2)}\n`);
  if (process.env.GITHUB_STEP_SUMMARY)
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${lines.join("\n")}\n`);
  if (result.passed && only.size === 0) {
    const run = `https://github.com/${process.env.GITHUB_REPOSITORY}/actions/runs/${process.env.GITHUB_RUN_ID}`;
    console.log(`EVAL_INTEGRITY_EXAM_PASSPORT 写进 ${PASSPORT_FILE}：`);
    console.log(JSON.stringify({ ...passportFor(root, model), run }));
  }
  process.exit(result.passed ? 0 : 1);
}
