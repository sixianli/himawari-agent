import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as catalog from "@himawari-agent/prompt-catalog";
import {
  PROMPT_DOCS_DIRECTORY,
  promptCatalogEntries,
  renderPromptCallSites,
} from "@himawari-agent/prompt-catalog";
import { settleGenerated } from "@himawari-agent/testing/generated-files";
import { describe, expect, it } from "vitest";

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const directory = path.join(repositoryRoot, PROMPT_DOCS_DIRECTORY);

const SENT_BY_THE_INSTALLED_SERVICE = new Set([
  "main-thread-system-prompt.txt",
  "main-thread-system-prompt.coding.txt",
]);

function expectedPromptDocs(): ReadonlyMap<string, string> {
  return renderPromptCallSites(promptCatalogEntries());
}

function promptDocsProblems(
  expected: ReadonlyMap<string, string>,
  actual: ReadonlyMap<string, string>,
): string[] {
  const problems: string[] = [];
  for (const [file, content] of expected) {
    if (!actual.has(file)) problems.push(`PROMPT_DOCS_MISSING ${PROMPT_DOCS_DIRECTORY}/${file}`);
    else if (actual.get(file) !== content)
      problems.push(`PROMPT_DOCS_STALE ${PROMPT_DOCS_DIRECTORY}/${file}`);
  }
  for (const file of actual.keys())
    if (!expected.has(file)) problems.push(`PROMPT_DOCS_ORPHAN ${PROMPT_DOCS_DIRECTORY}/${file}`);
  return problems;
}

function readActual(): Map<string, string> {
  if (!existsSync(directory)) return new Map();
  return new Map(
    readdirSync(directory)
      .filter((file) => file.endsWith(".txt") && !SENT_BY_THE_INSTALLED_SERVICE.has(file))
      .map((file) => [file, readFileSync(path.join(directory, file), "utf8")]),
  );
}

describe("[PROMPT-DOCS] docs/prompts holds the finished text of every call site", () => {
  it("matches what the catalog and the run policy render now", () => {
    const expected = expectedPromptDocs();
    const actual = readActual();
    const files = new Map<string, string | null>(
      [...actual.keys(), ...expected.keys()].map((file) => [
        `${PROMPT_DOCS_DIRECTORY}/${file}`,
        expected.get(file) ?? null,
      ]),
    );
    const stale = settleGenerated(files, {
      root: repositoryRoot,
      write: process.env["PROMPT_DOCS_WRITE"] === "1",
    });
    expect(stale, promptDocsProblems(expected, actual).join("\n")).toEqual([]);
  });

  it.each([...SENT_BY_THE_INSTALLED_SERVICE])(
    "holds the main thread's own rules word for word in %s",
    (file) => {
      const copy = readFileSync(path.join(directory, file), "utf8");
      const missing = catalog.CHAT_IDENTITY.text.split("\n").filter((line) => !copy.includes(line));
      expect(missing, `PROMPT_DOCS_STALE ${PROMPT_DOCS_DIRECTORY}/${file}`).toEqual([]);
      expect(copy).toContain(catalog.CHAT_IDENTITY.text);
    },
  );

  it("includes the entries of every catalog module, so a new module cannot be left out", () => {
    const exported = new Set(
      Object.values(catalog).flatMap((value: unknown) =>
        typeof value === "object" && value !== null && "usedBy" in value && "id" in value
          ? [String(value.id)]
          : [],
      ),
    );
    const listed = new Set(promptCatalogEntries().map((entry) => entry.id));
    expect([...exported].filter((id) => !listed.has(id))).toEqual([]);
  });

  it("covers every call site named by a catalog entry", () => {
    const sites = new Set(promptCatalogEntries().flatMap((entry) => entry.usedBy));
    expect(expectedPromptDocs().size).toBe(sites.size);
  });

  it("REVERSE: reports a changed, a missing and a stray file", () => {
    const expected = new Map([
      ["a.txt", "新"],
      ["b.txt", "同"],
    ]);
    expect(
      promptDocsProblems(
        expected,
        new Map([
          ["a.txt", "旧"],
          ["c.txt", "多"],
        ]),
      ),
    ).toEqual([
      `PROMPT_DOCS_STALE ${PROMPT_DOCS_DIRECTORY}/a.txt`,
      `PROMPT_DOCS_MISSING ${PROMPT_DOCS_DIRECTORY}/b.txt`,
      `PROMPT_DOCS_ORPHAN ${PROMPT_DOCS_DIRECTORY}/c.txt`,
    ]);
    expect(promptDocsProblems(expected, expected)).toEqual([]);
  });
});
