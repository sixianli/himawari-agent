import { questionSha256 } from "../evals/suites.mjs";

export const CASES_FILE = "test/fixtures/jarvis-test/cases.json";

export function casesOfScenarios(dataset, scenarios) {
  const unknown = scenarios.filter(
    (scenario) => !dataset.cases.some((item) => item.scenario === scenario),
  );
  if (unknown.length > 0) throw new Error(`题库里没有这些场景的题：${unknown.join("、")}`);
  return dataset.cases.filter((item) => scenarios.includes(item.scenario)).map(({ id }) => id);
}

export function evalResultOf(round, dataset) {
  const byId = new Map(dataset.cases.map((item) => [item.id, item]));
  let trials = 0;
  let passes = 0;
  const questions = round.cases.map((outcome) => {
    const item = byId.get(outcome.id);
    if (!item) throw new Error(`这一轮的题 ${outcome.id} 不在题库里`);
    const passed = outcome.trials.filter(Boolean).length;
    const ok = outcome.trials.length > 0 && passed === outcome.trials.length;
    trials += outcome.trials.length;
    passes += passed;
    return {
      id: `${CASES_FILE}#${outcome.id}`,
      sha256: questionSha256(item),
      ok,
      ...(outcome.trials.length > 0 ? { trials: outcome.trials.length, passes: passed } : {}),
      title: item.title,
      ...(ok
        ? {}
        : {
            reason:
              outcome.trials.length === 0
                ? "这一轮在跑到这题之前就停了"
                : `${outcome.trials.length} 次里过了 ${passed} 次`,
          }),
    };
  });
  return {
    schema: "himawari-eval-result.v1",
    metric: { name: "平均通过率", value: trials === 0 ? 0 : passes / trials, higherIsBetter: true },
    questions,
  };
}
