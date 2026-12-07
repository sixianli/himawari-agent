import { expect, it } from "vitest";
import { chooseTarget } from "../../scripts/delivery-mode/deploy-batch.mjs";

const run = (id, sha, status, conclusion, created_at = `2026-12-07T00:0${id}:00Z`) => ({
  id,
  head_sha: sha,
  status,
  conclusion,
  created_at,
});

it("deploys the newest confirmed commit, which carries every older merge", () => {
  const decision = chooseTarget(
    ["c3", "c2", "c1"],
    [
      run(3, "c3", "completed", "success"),
      run(2, "c2", "completed", "success"),
      run(1, "c1", "completed", "success"),
    ],
  );
  expect(decision).toMatchObject({ deploy: true, commit: "c3" });
});

it("never picks a commit whose confirmation is still running, so unconfirmed code does not ship", () => {
  const decision = chooseTarget(
    ["c3", "c2"],
    [run(3, "c3", "in_progress", null), run(2, "c2", "completed", "success")],
  );
  expect(decision).toMatchObject({ deploy: true, commit: "c2" });
});

it("skips a newer commit whose confirmation failed and uses the newest success below it", () => {
  const decision = chooseTarget(
    ["c3", "c2", "c1"],
    [run(3, "c3", "completed", "failure"), run(2, "c2", "completed", "success")],
  );
  expect(decision).toMatchObject({ deploy: true, commit: "c2" });
});

it("reads the latest attempt when a commit was confirmed more than once", () => {
  const decision = chooseTarget(
    ["c2"],
    [
      run(1, "c2", "completed", "failure", "2026-12-07T00:01:00Z"),
      run(2, "c2", "completed", "success", "2026-12-07T00:05:00Z"),
    ],
  );
  expect(decision).toMatchObject({ deploy: true, commit: "c2" });
});

it("deploys nothing when no recent commit has a successful confirmation", () => {
  const decision = chooseTarget(["c2", "c1"], [run(2, "c2", "completed", "failure")]);
  expect(decision.deploy).toBe(false);
  expect(decision.line).toMatch(/^DEPLOY_BATCH_NOTHING/);
});
