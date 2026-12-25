import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

const repository = path.resolve(import.meta.dirname, "../..");
const { jobs } = parse(
  readFileSync(path.join(repository, ".github/workflows/eval-claude-manual.yml"), "utf8"),
);
const { "on-main": onMain, ...exams } = jobs;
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
});
