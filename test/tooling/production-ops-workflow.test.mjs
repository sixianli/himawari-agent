import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parse } from "yaml";

const workflows = path.resolve(import.meta.dirname, "../../.github/workflows");
const workflow = parse(readFileSync(path.join(workflows, "production-ops.yml"), "utf8"));
const step = workflow.jobs.ops.steps.find((candidate) => candidate.name === "在生产机上运行");
const script = path.resolve(import.meta.dirname, "../../scripts/operations/production-ops.sh");
const directories = [];

afterEach(() => {
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

function runStep({
  answers,
  attempts = 30,
  action = "diagnose",
  payload = "sealed",
  refusal = "",
}) {
  const directory = mkdtempSync(path.join(os.tmpdir(), "ops-workflow-"));
  directories.push(directory);
  const calls = path.join(directory, "calls");
  const heard = path.join(directory, "heard");
  writeFileSync(calls, "");
  writeFileSync(
    path.join(directory, "ssh"),
    `#!/usr/bin/env bash
echo "\${@: -1}" >> ${JSON.stringify(calls)}
cat > ${JSON.stringify(heard)}
n=$(wc -l < ${JSON.stringify(calls)})
codes=(${answers.join(" ")})
code=\${codes[$((n - 1))]:-\${codes[-1]}}
[ "$code" = 75 ] && echo "OPS_REFUSED BUSY: a deploy holds the lock"
[ "$code" = 64 ] && echo "OPS_REFUSED ${refusal}: not run"
[ "$code" = 0 ] && echo "OPS_MODEL_GATEWAY now {}" && echo "OPS_DONE diagnose"
exit "$code"
`,
  );
  chmodSync(path.join(directory, "ssh"), 0o755);
  const result = spawnSync(
    "bash",
    ["--noprofile", "--norc", "-e", "-o", "pipefail", "-c", step.run],
    {
      cwd: directory,
      encoding: "utf8",
      env: {
        PATH: `${directory}:${process.env.PATH}`,
        ACTION: action,
        PAYLOAD: payload,
        TIMELINE_AT: "",
        PROD_HOST: "example.invalid",
        HEALTHCHECK_URL: "https://example.invalid/ping",
        TESTFLIGHT_DAILY_TOKEN: "unused",
        MODAL_TOKEN_ID: "unused",
        META_MODEL_API_KEY: "unused",
        MODAL_TOKEN_SECRET: "unused",
        HIMAWARI_PROJECTS_APP_KEY: "unused",
        EVAL_OPENCODE_API_KEY: "exam-key",
        OPS_BUSY_ATTEMPTS: String(attempts),
        OPS_BUSY_WAIT_SECONDS: "0",
        GITHUB_STEP_SUMMARY: path.join(directory, "summary"),
      },
    },
  );
  const asked = readFileSync(calls, "utf8").split("\n").filter(Boolean);
  return {
    status: result.status,
    stdout: result.stdout,
    asked,
    calls: asked.length,
    heard: readFileSync(heard, "utf8"),
    summary: readFileSync(path.join(directory, "summary"), "utf8"),
  };
}

describe("Production ops waits for a deploy instead of failing", () => {
  it("tries again while a deploy holds the lock and succeeds once it is free", () => {
    const result = runStep({ answers: [75, 75, 0] });
    expect(result.status).toBe(0);
    expect(result.calls).toBe(3);
    expect(result.stdout).toContain("OPS_BUSY_WAIT attempt=2");
    expect(result.summary).toContain("OPS_DONE diagnose");
  });

  it("still fails when the deploy keeps the lock past the last attempt", () => {
    const result = runStep({ answers: [75], attempts: 3 });
    expect(result.status).toBe(75);
    expect(result.calls).toBe(3);
  });

  it("does not retry a real failure", () => {
    const result = runStep({ answers: [1, 0] });
    expect(result.status).toBe(1);
    expect(result.calls).toBe(1);
  });
});

describe("[I-261225-c2ru] a mistyped input is not a production failure that blocks every pull request", () => {
  it.each(["RUN_TRACE_AT_INVALID", "TOOLCTX_SINCE_INVALID", "GATEWAY_MODELS_INPUT_INVALID"])(
    "says nothing was run for %s and leaves no failed run to claim",
    (refusal) => {
      const result = runStep({ answers: [64], action: "run-trace", refusal });
      expect(result.status).toBe(0);
      expect(result.stdout).toContain("::warning::派的时候输入写错了");
      expect(result.summary).toContain(`OPS_REFUSED ${refusal}`);
      expect(result.summary).not.toContain("OPS_DONE");
    },
  );

  it("REVERSE: every other refusal and every real failure stays red", () => {
    expect(runStep({ answers: [64], refusal: "ACTION_INVALID" }).status).toBe(64);
    expect(runStep({ answers: [70], refusal: "RUN_TRACE_AT_INVALID" }).status).toBe(70);
    expect(runStep({ answers: [1] }).status).toBe(1);
  });
});

describe("every action the workflow offers can be run", () => {
  const actions = workflow.on.workflow_dispatch.inputs.action.options;

  it("gives each action its own line of description, in the order of the options, so two changes do not collide on one long line", () => {
    const text = readFileSync(path.join(workflows, "production-ops.yml"), "utf8");
    const [, block] = text.match(/\n {8}description: >-\n((?: {10}\S.*\n)+)/u) ?? [];
    expect(block?.match(/^ {10}[a-z0-9-]+(?= )/gmu)?.map((name) => name.trim())).toEqual(actions);
  });

  it.each(actions)("%s reaches the host and the host knows it", (action) => {
    const result = runStep({ answers: [0], action });
    expect(result.stdout).not.toContain("::error::");
    expect(result.asked).toEqual([`ops ${action}`]);
    const onTheHost = spawnSync("bash", [script, action], {
      encoding: "utf8",
      env: { PATH: process.env.PATH, HIMAWARI_OPS_PUBLIC_KEY: "" },
    });
    expect(onTheHost.stderr).toContain("OPS_REFUSED KEY_MISSING");
  });

  it("[ADR-0396] hands gateway-models the names to offer, nothing when only looking, and shows what the gateway offers", () => {
    const offered = runStep({ answers: [0], action: "gateway-models", payload: "model-a model-b" });
    expect(offered.heard).toBe("model-a model-b\n");
    expect(offered.summary).toContain("OPS_MODEL_GATEWAY now");
    expect(runStep({ answers: [0], action: "gateway-models", payload: "" }).heard).toBe("\n");
  });

  it("[MAGPIE-UPDATE] hands magpie-update what to do, nothing when only looking", () => {
    const sent = runStep({ answers: [0], action: "magpie-update", payload: "now" });
    expect(sent.heard).toBe("now\n");
    expect(runStep({ answers: [0], action: "magpie-update", payload: "" }).heard).toBe("\n");
  });

  it("[JUDGE-KEYS] hands judge-keys what to do", () => {
    expect(runStep({ answers: [0], action: "judge-keys", payload: "share" }).heard).toBe("share\n");
  });

  it("[ADR-0392] hands the browser walk the exam key and nobody else", () => {
    const walked = runStep({ answers: [0], action: "browser-walk" });
    expect(walked.heard).toBe("exam-key\n");
    expect(walked.stdout).not.toContain("exam-key");
    expect(runStep({ answers: [0], action: "browser-errands" }).heard).toBe("");
    expect(step.env.EVAL_OPENCODE_API_KEY).toMatch(/secrets\.EVAL_OPENCODE_API_KEY/u);
  });

  it("[ADR-0400] hands real-jobs the sealed list, and nothing when only looking", () => {
    const sent = runStep({ answers: [0], action: "real-jobs", payload: "c2VhbGVk" });
    expect(sent.heard).toBe("c2VhbGVk\n");
    expect(runStep({ answers: [0], action: "real-jobs", payload: "" }).heard).toBe("\n");
  });

  it("[ADR-0392] walks the browser every day without anyone starting it", () => {
    expect(workflow.on.schedule).toHaveLength(2);
    expect(step.env.ACTION).toMatch(/inputs\.action \|\| .*\|\| 'browser-walk' \}\}$/u);
    expect(actions).toContain("browser-walk");
  });

  it("looks through the day every night on its own schedule, with the exam key and the time it was given", () => {
    const [, nightly] = workflow.on.schedule;
    expect(step.env.ACTION).toContain(`github.event.schedule == '${nightly.cron}' && 'day-review'`);
    expect(actions).toContain("day-review");
    const looked = runStep({ answers: [0], action: "day-review" });
    expect(looked.heard).toBe("exam-key\n\n");
    expect(looked.stdout).not.toContain("exam-key");
  });
});

describe("the line for the production host", () => {
  const inLine = readdirSync(workflows)
    .filter((file) => file.endsWith(".yml"))
    .map((file) => [file, parse(readFileSync(path.join(workflows, file), "utf8"))])
    .filter(([, { concurrency }]) => concurrency?.group === "production-ops");

  it("[I-261225-f1ar] keeps every waiting run instead of cancelling the one that came before", () => {
    expect(inLine.map(([file]) => file)).toEqual(["prep-time.yml", "production-ops.yml"]);
    for (const [file, { concurrency }] of inLine)
      expect(concurrency, file).toEqual({
        group: "production-ops",
        "cancel-in-progress": false,
        queue: "max",
      });
  });
});
