import { existsSync, globSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

const repository = path.resolve(import.meta.dirname, "../..");
const { jobs, on } = parse(
  readFileSync(path.join(repository, ".github/workflows/eval-claude-manual.yml"), "utf8"),
);
const { "on-main": onMain, ...exams } = jobs;
const workspaces = new Map(
  globSync("{packages,apps}/*/package.json", { cwd: repository }).map((file) => [
    JSON.parse(readFileSync(path.join(repository, file), "utf8")).name,
    path.join(repository, path.dirname(file), "src"),
  ]),
);
const IMPORTED =
  /^\s*(?:import|export)\s(?!type\s)(?:[^;"']*?\sfrom\s*)?["']([^"']+)["']|import\(\s*["']([^"']+)["']/gmu;

function fileOf(specifier, from) {
  const [scope, name, ...rest] = specifier.split("/");
  const base = specifier.startsWith(".")
    ? path.resolve(path.dirname(from), specifier)
    : workspaces.has(`${scope}/${name}`) &&
      path.join(workspaces.get(`${scope}/${name}`), rest.join("/") || "index");
  if (!base) return undefined;
  const stem = base.replace(/\.js$/u, "");
  return [base, `${stem}.ts`, `${stem}.tsx`, path.join(stem, "index.ts")].find(
    (file) => existsSync(file) && statSync(file).isFile(),
  );
}

function reaches(entry, wanted) {
  const seen = new Set();
  const waiting = [path.join(repository, entry)];
  while (waiting.length > 0) {
    const file = waiting.pop();
    if (seen.has(file)) continue;
    seen.add(file);
    for (const [, still, late] of readFileSync(file, "utf8").matchAll(IMPORTED)) {
      if ((still ?? late) === wanted) return true;
      const next = fileOf(still ?? late, file);
      if (next !== undefined) waiting.push(next);
    }
  }
  return false;
}

const OFF_MAIN = "github.ref != 'refs/heads/main' && ";

describe("手动派的考试 [I-261225-ti63]", () => {
  it("在 main 上一场都不考，成绩不够就不会变成 main 上的失败", () => {
    expect(Object.keys(exams).length).toBeGreaterThan(0);
    for (const [name, { if: condition }] of Object.entries(exams)) {
      expect(condition, name).toContain(OFF_MAIN);
      expect(condition, name).not.toContain("||");
    }
  });

  it("在 main 上派了，会说没有考、要去分支上派", () => {
    expect(onMain.if).toContain("github.ref == 'refs/heads/main'");
    expect(onMain.steps).toHaveLength(1);
    expect(onMain.steps[0].run).toContain("考试没有跑");
    expect(JSON.stringify(onMain)).not.toContain("secrets.");
  });

  it("经真实产品路径的题集只用 OpenCode Go 套餐那把钥匙，直接问 messages 接口的换成套餐的同名接口", () => {
    const run = exams.eval.steps.find(({ env }) => env?.EVAL_API_KEY);
    expect(run.env.EVAL_API_KEY).toContain("secrets.EVAL_OPENCODE_API_KEY");
    expect(run.env.EVAL_BASE_URL).toBe("https://opencode.ai/inference/go/v1");
    expect(run.env).not.toHaveProperty("EVAL_MODEL_API");
    expect(JSON.stringify(exams.eval)).not.toMatch(/EVAL_ANTHROPIC_API_KEY|api\.anthropic\.com/u);
    const asksMessages = on.workflow_dispatch.inputs.suite.options.filter(
      (suite) =>
        !Object.entries(exams).some(([name, job]) => name !== "eval" && job.if.includes(suite)) &&
        /\$\{BASE_URL\}\/messages/u.test(readFileSync(path.join(repository, suite), "utf8")),
    );
    expect(asksMessages.length).toBeGreaterThan(0);
    for (const suite of asksMessages) expect(run.run).toContain(`*/${path.basename(suite)}`);
    expect(run.run).toContain("https://opencode.ai/inference/go/anthropic/v1");
  });

  it("题集用得到数据库的，考场就要装好数据库再开考，不能只装不编译的依赖", () => {
    const using = on.workflow_dispatch.inputs.suite.options.filter(
      (suite) => suite.endsWith(".ts") && reaches(suite, "better-sqlite3"),
    );
    expect(using).toContain("scripts/evals/live-view-live.eval.ts");
    for (const suite of using) {
      const [, job] = Object.entries(exams).find(
        ([name, { if: when }]) => name !== "eval" && when.includes(suite),
      ) ?? ["eval", exams.eval];
      expect(
        job.steps.some(({ run }) => run?.includes("scripts/ci/install-dependencies.mjs")),
        suite,
      ).toBe(true);
    }
  });
});
