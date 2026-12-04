import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { PRODUCTION_TOOL_ACTION_ROWS } from "../src/production-tool-actions.js";

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");

describe("[ADR-0322] the new-tool check reads every tool name the registry offers", () => {
  it("finds each registered tool name in the tool list source, literally or through its template", async () => {
    const script = path.join(repositoryRoot, "scripts/check-new-tools.mjs");
    const { toolNames, TOOL_LIST_FILE } = (await import(script)) as {
      toolNames: (source: string) => string[];
      TOOL_LIST_FILE: string;
    };
    const found = toolNames(readFileSync(path.join(repositoryRoot, TOOL_LIST_FILE), "utf8"));
    const templates = found
      .filter((name) => name.includes("${"))
      .map((name) => new RegExp(`^${name.replace(/\$\{[^}]+\}/gu, "[a-z_]+")}$`, "u"));
    const missing = PRODUCTION_TOOL_ACTION_ROWS.map(({ tool }) => tool).filter(
      (tool) => !found.includes(tool) && !templates.some((pattern) => pattern.test(tool)),
    );
    expect(missing).toEqual([]);
    expect(found).toContain("skill");
  });
});
