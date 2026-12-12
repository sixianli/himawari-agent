import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

const workflows = path.resolve(import.meta.dirname, "../../.github/workflows");

function bashSteps(file) {
  const workflow = parse(readFileSync(path.join(workflows, file), "utf8"));
  const defaultShell = workflow.defaults?.run?.shell;
  const steps = [];
  for (const [jobName, job] of Object.entries(workflow.jobs ?? {})) {
    const jobShell = job.defaults?.run?.shell ?? defaultShell;
    for (const [index, step] of (job.steps ?? []).entries()) {
      if (typeof step.run !== "string") continue;
      const shell = step.shell ?? jobShell ?? "bash";
      if (!String(shell).startsWith("bash")) continue;
      steps.push({
        name: `${file} ${jobName} #${index + 1} ${step.name ?? ""}`.trim(),
        run: step.run,
      });
    }
  }
  return steps;
}

function syntaxError(run) {
  const script = run.replace(/\$\{\{[\s\S]*?\}\}/g, "EXPRESSION");
  const result = spawnSync("bash", ["-n"], { input: script, encoding: "utf8" });
  return result.status === 0 ? null : result.stderr.trim();
}

describe("every bash step in the workflows parses", () => {
  const files = readdirSync(workflows).filter((file) => /\.ya?ml$/.test(file));

  it.each(files)("%s", (file) => {
    const broken = bashSteps(file)
      .map((step) => ({ step: step.name, error: syntaxError(step.run) }))
      .filter(({ error }) => error !== null);
    expect(broken).toEqual([]);
  });

  it("catches the unclosed quote that broke every Production ops action", () => {
    expect(
      syntaxError(
        'case "$ACTION" in diagnose) ;; *) echo "::error::只能是 diagnose\\"; exit 1 ;; esac',
      ),
    ).toContain("unexpected");
  });
});

const JOB_ENV_CONTEXTS = new Set([
  "github",
  "needs",
  "strategy",
  "matrix",
  "vars",
  "secrets",
  "inputs",
]);
const WORKFLOW_ENV_CONTEXTS = new Set(["github", "secrets", "inputs", "vars"]);

function contextsUsed(value) {
  const used = [];
  for (const expression of String(value).matchAll(/\$\{\{([\s\S]*?)\}\}/g)) {
    const stripped = expression[1].replace(/'[^']*'/g, "");
    for (const name of stripped.matchAll(/(?<![\w.])([a-zA-Z_][\w-]*)\s*[.[]/g)) used.push(name[1]);
  }
  return used;
}

function envContextErrors(workflow) {
  const errors = [];
  for (const [key, value] of Object.entries(workflow.env ?? {})) {
    for (const context of contextsUsed(value)) {
      if (!WORKFLOW_ENV_CONTEXTS.has(context)) errors.push(`env.${key} uses ${context}`);
    }
  }
  for (const [jobName, job] of Object.entries(workflow.jobs ?? {})) {
    for (const [key, value] of Object.entries(job.env ?? {})) {
      for (const context of contextsUsed(value)) {
        if (!JOB_ENV_CONTEXTS.has(context))
          errors.push(`jobs.${jobName}.env.${key} uses ${context}`);
      }
    }
  }
  return errors;
}

describe("workflow and job env only use contexts GitHub provides there", () => {
  const files = readdirSync(workflows).filter((file) => /\.ya?ml$/.test(file));

  it.each(files)("%s", (file) => {
    const workflow = parse(readFileSync(path.join(workflows, file), "utf8"));
    expect(envContextErrors(workflow)).toEqual([]);
  });

  it("rejects the runner.temp job env that made deploy-rehearsal.yml invalid on 12-12", () => {
    const expression = (body) => `$\{{ ${body} }}`;
    const workflow = {
      jobs: {
        rehearse: {
          env: {
            HIMAWARI_REHEARSAL_MODEL_CACHE: `${expression("runner.temp")}/rehearsal-model-cache`,
            FROM_GITHUB: expression("github.workspace"),
          },
        },
      },
    };
    expect(envContextErrors(workflow)).toEqual([
      "jobs.rehearse.env.HIMAWARI_REHEARSAL_MODEL_CACHE uses runner",
    ]);
  });
});
