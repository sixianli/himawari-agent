import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { agentDescription, BUDGET_BYTES, measure } from "../../scripts/check-agent-text-budget.mjs";

const roots = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function fixture(files) {
  const root = mkdtempSync(join(tmpdir(), "agent-text-"));
  roots.push(root);
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), text);
  }
  return root;
}

describe("always-loaded agent text budget", () => {
  it("counts AGENTS.md, CLAUDE.md, every rule file and only the name and description of agent definitions", () => {
    const root = fixture({
      "AGENTS.md": "abc",
      "CLAUDE.md": "@AGENTS.md",
      ".claude/rules/a.md": "规则",
      ".claude/rules/nested/b.md": "x",
      ".claude/rules/notes.txt": "ignored",
      ".claude/agents/reviewer.md": "---\nname: r\ndescription: d\nmodel: inherit\n---\nbody text",
      ".agents/instructions/long.md": "x".repeat(100_000),
    });
    const { files, total } = measure(root);
    expect(files.map(({ file }) => file)).toEqual([
      "AGENTS.md",
      "CLAUDE.md",
      ".claude/rules/a.md",
      ".claude/rules/nested/b.md",
      ".claude/agents/reviewer.md (name and description)",
    ]);
    expect(total).toBe(3 + 10 + 6 + 1 + Buffer.byteLength("name: r\ndescription: d"));
    expect(agentDescription("no front matter")).toBe("");
  });

  it("passes on this repository and fails with a fix hint when the budget is exceeded", () => {
    const script = join(import.meta.dirname, "../../scripts/check-agent-text-budget.mjs");
    const here = spawnSync(process.execPath, [script], { encoding: "utf8" });
    expect(here.stdout).toContain("AGENT_TEXT_WITHIN_BUDGET");
    expect(here.status).toBe(0);
    const root = fixture({
      "scripts/check-agent-text-budget.mjs": "",
      "AGENTS.md": "x".repeat(BUDGET_BYTES + 1),
    });
    copyFileSync(script, join(root, "scripts/check-agent-text-budget.mjs"));
    const over = spawnSync(process.execPath, [join(root, "scripts/check-agent-text-budget.mjs")], {
      encoding: "utf8",
    });
    expect(over.stderr).toContain(`AGENT_TEXT_OVER_BUDGET total=${BUDGET_BYTES + 1}`);
    expect(over.stderr).toContain("Turn the new rule into a check");
    expect(over.status).toBe(1);
  });
});
