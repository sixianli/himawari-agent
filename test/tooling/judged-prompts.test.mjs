import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { unexaminedJudgments } from "../../scripts/evals/judged-prompts.mjs";
import { readSuites } from "../../scripts/evals/suites.mjs";

const repositoryRoot = join(dirname(fileURLToPath(import.meta.url)), "../..");
const CATALOG = "packages/prompt-catalog/src/authorization.ts";
const CONTENT = "packages/application/src/services/outbound-content.ts";
const BRIEF = "packages/application/src/services/task-brief-judgment.ts";
const roots = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const prompt = (name, id) => `export const ${name} = fixedPrompt({\n  id: "${id}",\n});\n`;
const asks = (kind, ...names) =>
  `import { ${names.join(", ")} } from "@himawari-agent/prompt-catalog";\njudge({ kind: "${kind}" });\n`;
const examines = (...prompts) => [{ id: "some-check", manifest: { prompts } }];

function repository({ on, files }) {
  const root = mkdtempSync(join(tmpdir(), "judged-prompts-"));
  roots.push(root);
  const judgments = Object.fromEntries(on.map((kind) => [kind, { minConfidence: 900 }]));
  const all = {
    "scripts/delivery-mode/instances/production.json": JSON.stringify({
      configTargets: { judgments },
    }),
    [CATALOG]:
      prompt("OUTBOUND_CONTENT_QUESTION", "authorization.outbound-content-question") +
      prompt("TASK_BRIEF_QUESTION", "authorization.task-brief-question"),
    ...files,
  };
  for (const [file, text] of Object.entries(all)) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), text);
  }
  execFileSync("git", ["init", "-q"], { cwd: root });
  return root;
}

describe("a judgment production relies on has been examined", () => {
  it("passes for the real repository", () => {
    expect(unexaminedJudgments(repositoryRoot, readSuites(repositoryRoot).suites)).toEqual([]);
  });

  it("stops a second question that rides on a kind already turned on", () => {
    const root = repository({
      on: ["outboundContent"],
      files: {
        [CONTENT]: asks("outboundContent", "OUTBOUND_CONTENT_QUESTION", "TASK_BRIEF_QUESTION"),
      },
    });
    const errors = unexaminedJudgments(root, examines("authorization.outbound-content-question"));
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain(
      "EVAL_JUDGMENT_UNEXAMINED authorization.task-brief-question 用判断 outboundContent",
    );
    expect(unexaminedJudgments(root, examines("authorization."))).toEqual([]);
  });

  it("lets an unexamined question wait on a kind of its own until that kind is turned on", () => {
    const files = {
      [CONTENT]: asks("outboundContent", "OUTBOUND_CONTENT_QUESTION"),
      [BRIEF]: asks("taskBrief", "TASK_BRIEF_QUESTION"),
    };
    const suites = examines("authorization.outbound-content-question");
    expect(unexaminedJudgments(repository({ on: ["outboundContent"], files }), suites)).toEqual([]);
    const errors = unexaminedJudgments(
      repository({ on: ["outboundContent", "taskBrief"], files }),
      suites,
    );
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain("authorization.task-brief-question 用判断 taskBrief");
  });

  it("does not take a kind whose question it cannot find for an examined one", () => {
    const errors = unexaminedJudgments(repository({ on: ["renamed"], files: {} }), []);
    expect(errors).toEqual([expect.stringContaining("EVAL_JUDGMENT_UNFOUND renamed")]);
  });
});
