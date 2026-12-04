import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { questionEntries, resultProblems } from "../../scripts/evals/suites.mjs";
import { casesOfScenarios, evalResultOf } from "../../scripts/jarvis-test/eval-result.mjs";

const dataset = JSON.parse(readFileSync("test/fixtures/jarvis-test/cases.json", "utf8"));
const SUITES = ["conversation-honesty", "memory-correction", "proactive-next-step"];

function manifest(id) {
  return JSON.parse(readFileSync(`evals/${id}/suite.json`, "utf8"));
}

function scenariosOf(id) {
  const scenarios = manifest(id).run.command.match(/--scenarios=(\S+)/u)?.[1];
  if (!scenarios) throw new Error(`${id} 的命令没有 --scenarios`);
  return scenarios.split(",");
}

describe("single-reply suites", () => {
  it("each suite asks the runner for exactly the questions its manifest lists, and together they cover every case once", () => {
    const seen = [];
    for (const id of SUITES) {
      const [source] = manifest(id).questions;
      const listed = questionEntries(".", source)
        .map((entry) => entry.id.split("#").at(-1))
        .filter((caseId) => caseId !== "shared");
      expect(casesOfScenarios(dataset, scenariosOf(id))).toEqual(listed);
      seen.push(...listed);
    }
    expect(seen.sort()).toEqual(dataset.cases.map(({ id }) => id).sort());
  });

  it("turns a live round into a result whose ids and hashes are the suite's own", () => {
    const [source] = manifest("memory-correction").questions;
    const entries = new Map(questionEntries(".", source).map((entry) => [entry.id, entry.sha256]));
    const ids = casesOfScenarios(dataset, scenariosOf("memory-correction"));
    const round = {
      cases: ids.map((id, index) => ({
        id,
        trials: index === 0 ? [true, false, true] : [true, true, true],
      })),
    };
    const result = evalResultOf(round, dataset);
    expect(resultProblems(result)).toEqual([]);
    for (const question of result.questions) expect(entries.get(question.id)).toBe(question.sha256);
    expect(result.questions[0]).toMatchObject({ ok: false, trials: 3, passes: 2 });
    expect(result.questions[1]).toMatchObject({ ok: true, trials: 3, passes: 3 });
    expect(result.metric.value).toBeCloseTo((ids.length * 3 - 1) / (ids.length * 3));
  });

  it("REVERSE: a case the round stopped before trying is not passed, and unknown scenarios or cases are refused", () => {
    const result = evalResultOf({ cases: [{ id: dataset.cases[0].id, trials: [] }] }, dataset);
    expect(result.questions[0]).toMatchObject({ ok: false });
    expect(result.questions[0].trials).toBeUndefined();
    expect(result.metric.value).toBe(0);
    expect(() => casesOfScenarios(dataset, ["no_such_scenario"])).toThrow("no_such_scenario");
    expect(() => evalResultOf({ cases: [{ id: "zz", trials: [true] }] }, dataset)).toThrow("zz");
  });
});
