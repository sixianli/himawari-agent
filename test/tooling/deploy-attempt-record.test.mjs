import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { repositoryRoot } from "../../scripts/ci/contracts.mjs";
import { attemptRecord } from "../../scripts/delivery-mode/deploy-attempt-record.mjs";

const script = path.join(repositoryRoot, "scripts/delivery-mode/deploy-attempt-record.mjs");
const running = "a".repeat(40);
const target = "b".repeat(40);
const directories = [];

afterEach(() => {
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

function run(conclusion, event = "workflow_run") {
  return {
    id: 20261209,
    run_attempt: 1,
    event,
    conclusion,
    run_started_at: "2026-12-09T05:30:00Z",
    updated_at: "2026-12-09T05:42:00Z",
  };
}

const opened = `DEPLOY_ENTRY_ORPHAN_CLEARED pids=none: nothing\nCI_DEPLOY_RUNNING ${running}\nCI_DEPLOY_PREPARE ${target}\n`;

describe("deploy attempt record", () => {
  it("records a deploy that went live with the commit it put up and the one it replaced", () => {
    const log = `${opened}CI_DEPLOY_START /p\nDEPLOY_RESULT {"result":"passed","stoppedAt":"","exit":0,"log":"/l"}\nCI_DEPLOY_READBACK\nCI_DEPLOY_READY ${target}\n`;

    const record = attemptRecord({ run: run("success"), log });

    expect(record).toEqual({
      schema: "himawari-deploy-attempt.v1",
      run: "20261209",
      attempt: 1,
      trigger: "merge",
      startedAt: "2026-12-09T05:30:00Z",
      finishedAt: "2026-12-09T05:42:00Z",
      conclusion: "success",
      commit: target,
      running,
      outcome: "deployed",
      reason: null,
      production: "changed",
    });
  });

  it("names the refusal and says production was not touched when the packet could not be built", () => {
    const log = `${opened}CI_DEPLOY_REFUSED PREPARE_FAILED: make-packet.py prepare did not produce a packet\n`;

    const record = attemptRecord({ run: run("failure"), log });

    expect(record).toMatchObject({
      outcome: "failed",
      reason: "PREPARE_FAILED",
      production: "unchanged",
      commit: target,
    });
  });

  it.each([
    ["recovered", "S7_SWITCH_START", "restored"],
    ["stopped-before-service-stop", "S6_ACCEPTANCE", "unchanged"],
    ["failed-kept", "S7_CONFIG_APPLY", "unknown"],
    ["recovery-failed", "S7_SWITCH_START", "unknown"],
  ])("a deploy that ended %s at %s leaves production %s", (result, step, production) => {
    const log = `${opened}DEPLOY_STOPPED_AT ${step} exit=1\nDEPLOY_RESULT {"result":"${result}","stoppedAt":"${step}","exit":1,"log":"/l"}\nCI_DEPLOY_FAILED exit=1\n`;

    const record = attemptRecord({ run: run("failure"), log });

    expect(record).toMatchObject({ outcome: "failed", reason: step, production });
  });

  it("names a preflight failure by its stage and keeps production as it was", () => {
    const log = `${opened}DEPLOY_RESULT {"result":"preflight-failed","stoppedAt":"PREFLIGHT","exit":4,"log":"/l"}\n`;

    const record = attemptRecord({ run: run("failure"), log });

    expect(record).toMatchObject({
      outcome: "failed",
      reason: "PREFLIGHT",
      production: "unchanged",
    });
  });

  it("calls a switched release that never answered ready a failure whose production state is unknown", () => {
    const log = `${opened}DEPLOY_RESULT {"result":"passed","stoppedAt":"","exit":0,"log":"/l"}\nCI_DEPLOY_READBACK\nCI_DEPLOY_NOT_READY: himawari-prod.service is not active\n`;

    const record = attemptRecord({ run: run("failure"), log });

    expect(record).toMatchObject({
      outcome: "failed",
      reason: "NOT_READY",
      production: "unknown",
    });
  });

  it("still counts a release that came up as deployed when a later step of the run failed", () => {
    const log = `${opened}DEPLOY_RESULT {"result":"passed","stoppedAt":"","exit":0,"log":"/l"}\nCI_DEPLOY_READY ${target}\n`;

    const record = attemptRecord({ run: run("failure"), log });

    expect(record).toMatchObject({
      outcome: "deployed",
      conclusion: "failure",
      production: "changed",
    });
  });

  it("records why the server skipped a deploy that had nothing to put up", () => {
    const log = `CI_DEPLOY_RUNNING ${running}\nCI_DEPLOY_SKIPPED no-deployable-files-changed\n`;

    const record = attemptRecord({ run: run("success"), log });

    expect(record).toMatchObject({
      outcome: "skipped",
      reason: "no-deployable-files-changed",
      production: "unchanged",
      commit: null,
      running,
    });
  });

  it.each([
    ["success", "skipped", "not-attempted"],
    ["cancelled", "skipped", "not-attempted"],
    ["skipped", "skipped", "not-attempted"],
    ["failure", "failed", "UNKNOWN"],
  ])("a %s run that never reached the server is %s (%s)", (conclusion, expected, reason) => {
    const record = attemptRecord({ run: run(conclusion) });

    expect(record).toMatchObject({
      outcome: expected,
      reason,
      production: "unchanged",
      commit: null,
      running: null,
    });
  });

  it("marks a deploy started by hand as manual", () => {
    const record = attemptRecord({ run: run("success", "workflow_dispatch") });

    expect(record.trigger).toBe("manual");
  });

  it("prints one line from the run file even when the run left no deploy log", () => {
    const directory = mkdtempSync(path.join(os.tmpdir(), "deploy-attempt-"));
    directories.push(directory);
    const runFile = path.join(directory, "run.json");
    writeFileSync(runFile, JSON.stringify(run("cancelled")));

    const child = spawnSync(
      process.execPath,
      [script, runFile, path.join(directory, "missing", "deploy.log")],
      { encoding: "utf8" },
    );

    expect(child.stderr).toBe("");
    expect(child.status).toBe(0);
    expect(child.stdout.split("\n").filter(Boolean)).toHaveLength(1);
    expect(JSON.parse(child.stdout)).toMatchObject({
      run: "20261209",
      outcome: "skipped",
      reason: "not-attempted",
    });
  });
});
