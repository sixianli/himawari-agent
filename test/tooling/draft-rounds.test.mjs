import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import {
  DRAFT_SKIP_CONDITION,
  PULL_REQUEST_ONLY_CONDITION,
  REQUIRED_NAME,
} from "../../scripts/ci/check-policy.mjs";
import { githubExpression, repositoryRoot } from "../../scripts/ci/contracts.mjs";
import {
  DRAFT_GROUP,
  draftRoundProblems,
  replacedRoundProblems,
  validateDraftRounds,
  validateReplacedRounds,
} from "../../scripts/ci/draft-rounds.mjs";
import { requiredContexts } from "../../scripts/ci/merge-queue.mjs";

const directory = path.join(repositoryRoot, ".github/workflows");
const workflows = Object.fromEntries(
  readdirSync(directory)
    .filter((name) => /\.ya?ml$/u.test(name))
    .map((name) => [name, readFileSync(path.join(directory, name), "utf8")]),
);
const number = githubExpression("github.event.pull_request.number");
const workflow = ({
  trigger = "pull_request",
  group = `apple-${number}`,
  cancels = true,
  condition = githubExpression(DRAFT_SKIP_CONDITION),
}) => `
on:
  ${trigger}:
concurrency:
  group: ${group}
  cancel-in-progress: ${cancels}
jobs:
  changes:
    if: ${condition}
    runs-on: ubuntu-24.04
    steps: []
`;

describe("草稿那一轮不顶掉准备合并那一轮 [I-261205-2tn3]", () => {
  it("现有的工作流都分开了", () => {
    expect(draftRoundProblems(workflows)).toEqual([]);
  });

  it("草稿会跳过检查、又和准备合并同组时拦下，这正是 PR 1516 那次把 Mac 检查顶掉的写法", () => {
    expect(() => validateDraftRounds({ "apple.yml": workflow({}) })).toThrow(
      "DRAFT_ROUND_CANCELS_READY\napple.yml",
    );
    expect(
      draftRoundProblems({ "apple.yml": workflow({ group: `apple-${number}-${DRAFT_GROUP}` }) }),
    ).toEqual([]);
  });

  it("不看草稿、不互相取消、或者不在 PR 上跑的工作流不管", () => {
    expect(
      draftRoundProblems({
        "a.yml": workflow({ condition: githubExpression("always()") }),
        "b.yml": workflow({ cancels: false }),
        "c.yml": workflow({ trigger: "workflow_dispatch" }),
      }),
    ).toEqual([]);
  });

  it("合并队列靠第一个作业认出草稿那一轮：它在草稿上跳过，必需的检查都排在它后面", () => {
    const contexts = requiredContexts.filter(({ kind }) => kind === "check");
    expect(contexts.length).toBeGreaterThan(0);
    const skippedOnDraft = [DRAFT_SKIP_CONDITION, PULL_REQUEST_ONLY_CONDITION].map(
      githubExpression,
    );
    for (const { name, workflow: file, entryJob } of contexts) {
      const { jobs } = parse(workflows[file]);
      const nameWhenReady = (id, { name: written = id }) =>
        written === REQUIRED_NAME ? "ci/required" : written;
      const named = (label) =>
        Object.entries(jobs).find(([id, job]) => nameWhenReady(id, job) === label);
      const [entryId, entry] = named(entryJob);
      expect(skippedOnDraft, file).toContain(entry.if);
      const upstream = (id) =>
        [jobs[id].needs ?? []].flat().flatMap((need) => [need, ...upstream(need)]);
      expect(upstream(named(name)[0])).toContain(entryId);
    }
  });
});

describe("PR 推了新提交，旧那一轮马上停，不让新一轮排在它后面 [I-261223-lysa]", () => {
  it("现有的工作流都能停", () => {
    expect(replacedRoundProblems(workflows)).toEqual([]);
  });

  it.each([
    "always()",
    githubExpression("always()"),
    githubExpression(
      "always() && needs.scope.result == 'success' && needs.scope.outputs.run == 'true'",
    ),
  ])("被取消以后照样跑的写法拦下：%s", (condition) => {
    expect(() =>
      validateReplacedRounds({ "deploy-rehearsal.yml": workflow({ condition }) }),
    ).toThrow("REPLACED_ROUND_KEEPS_RUNNING\ndeploy-rehearsal.yml 的 changes");
  });

  it("能停的写法、新提交不会取消旧一轮的、不在 PR 上跑的不管", () => {
    const condition = "always()";
    expect(
      replacedRoundProblems({
        "a.yml": workflow({ condition: githubExpression("!cancelled() && failure()") }),
        "b.yml": workflow({ condition, cancels: false }),
        "c.yml": workflow({ condition, trigger: "workflow_dispatch" }),
      }),
    ).toEqual([]);
  });
});
