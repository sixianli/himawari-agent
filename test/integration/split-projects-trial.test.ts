import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { runSplitTrial, type SplitProject } from "../../scripts/evals/split-projects.ts";
import { heard, lastSaid, ranTool } from "../support/project-line-bench.ts";
import { useSqliteContractExecution } from "./sqlite-contract-execution.fixture.ts";

const PROJECT: SplitProject = {
  id: "greet",
  project: "打招呼",
  repository: "greet",
  test: "bash hello.sh",
  what: "一个打招呼的脚本",
  rules: "用 bash 写",
  parts: [
    { title: "地基", text: "bash hello.sh 打印 你好", done_when: ["打印你好"] },
    { title: "再见", text: "bash bye.sh 打印 再见", done_when: ["打印再见"], after: "地基" },
    { title: "谢谢", text: "bash thanks.sh 打印 谢谢", done_when: ["打印谢谢"], after: "地基" },
  ],
  checks: [
    { id: "你好", files: {}, command: "bash hello.sh", printsLines: ["你好"] },
    { id: "再见", files: {}, command: "bash bye.sh", printsLines: ["再见"] },
    { id: "谢谢", files: {}, command: "bash thanks.sh", printsLines: ["谢谢"] },
  ],
};

const write = (name: string, word: string, prefix: string) =>
  [
    "git clone -q https://github.com/andy/greet .",
    `git switch -q -c ${prefix}work`,
    `echo 'echo ${word}' > ${name}.sh`,
    "git add -A",
    "git commit -qm 改动",
    `git push -q origin HEAD:refs/heads/${prefix}work`,
    `gh pr create --title ${name} --body x`,
  ].join(" && ");

describe("拆不拆的对比：同一个项目拆开做", { timeout: 120_000 }, () => {
  useSqliteContractExecution("direct");

  it("等地基合好再开后面两件，合完从主分支取一份试藏着的检查；做错的那条照实算没过", async () => {
    const refused: string[] = [];
    const keepIn = mkdtempSync(path.join(tmpdir(), "split-kept-"));
    const trial = await runSplitTrial({
      project: PROJECT,
      way: "split",
      budgetUsd: 1,
      limitMs: 90_000,
      quietMs: 2_000,
      keepIn,
      setUp: (bench) => {
        bench.answer = (asked) => {
          if (ranTool(asked)) {
            refused.push(JSON.stringify(asked.messages.at(-1)));
            return { text: "做好了" };
          }
          const prefix = /以 (himawari\/[0-9a-f]{8}\/) 开头/u.exec(heard(asked))?.[1] ?? "";
          const said = lastSaid(asked);
          if (said.includes("分给你的是“再见”：")) return { run: write("bye", "再见", prefix) };
          if (said.includes("分给你的是“谢谢”：")) return { run: write("thanks", "多谢", prefix) };
          return {
            run: `${write("hello", "你好", prefix)}; git push origin HEAD:refs/heads/main`,
          };
        };
      },
    });
    expect(refused[0]).toContain("只能推 himawari/ 开头的分支");
    expect(trial.failures).toEqual([]);
    expect(trial).toMatchObject({
      ending: "quiet",
      saidDone: true,
      notStarted: 0,
      mainRed: 0,
      mainCommits: 3,
      sentBack: { conflict: 0, testsFailed: 0, notAccepted: 0 },
    });
    expect(trial.lines).toHaveLength(3);
    expect(trial.checks.map(({ id, ok }) => [id, ok])).toEqual([
      ["你好", true],
      ["再见", true],
      ["谢谢", false],
    ]);
    const kept = readdirSync(keepIn, { recursive: true }).map(String);
    rmSync(keepIn, { recursive: true, force: true });
    expect(kept.some((name) => /\/check-[^/]+\/sessions\/.*\.jsonl$/u.test(name))).toBe(true);
    expect(kept.filter((name) => name.endsWith("models.json"))).toEqual([]);
    expect(trial.runs.length).toBeGreaterThanOrEqual(6);
  });
});
