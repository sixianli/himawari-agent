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
