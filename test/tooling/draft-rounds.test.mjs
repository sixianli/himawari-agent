import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import {
  DRAFT_SKIP_CONDITION,
  PULL_REQUEST_ONLY_CONDITION,
  REQUIRED_NAME,
} from "../../scripts/ci/check-policy.mjs";
import { githubExpression, repositoryRoot } from "../../scripts/ci/contracts.mjs";
import { requiredContexts } from "../../scripts/ci/merge-queue.mjs";

describe("草稿那一轮不顶掉准备合并那一轮 [I-261205-2tn3]", () => {
  it("合并队列靠第一个作业认出草稿那一轮：它在草稿上跳过，必需的检查都排在它后面", () => {
    const contexts = requiredContexts.filter(({ kind }) => kind === "check");
    expect(contexts.length).toBeGreaterThan(0);
    const skippedOnDraft = [DRAFT_SKIP_CONDITION, PULL_REQUEST_ONLY_CONDITION].map(
      githubExpression,
    );
    for (const { name, workflow: file, entryJob } of contexts) {
      const { jobs } = parse(
        readFileSync(path.join(repositoryRoot, ".github/workflows", file), "utf8"),
      );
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
