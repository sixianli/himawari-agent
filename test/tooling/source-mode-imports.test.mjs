import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  checkSourceModeImports,
  launchedFromSource,
} from "../../scripts/check-source-mode-imports.mjs";

const roots = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function fixture(files) {
  const root = mkdtempSync(join(tmpdir(), "source-mode-imports-"));
  roots.push(root);
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, name)), { recursive: true });
    writeFileSync(join(root, name), text);
  }
  return root;
}

const entries = ["src/main.ts"];

describe("source-mode import check", () => {
  it("passes when every runtime import names a file that exists", () => {
    const root = fixture({
      "src/main.ts": 'import { a } from "./a.ts";\n',
      "src/a.ts": 'export const a = 1;\nimport "./b.ts";\n',
      "src/b.ts": "export {};\n",
    });
    expect(checkSourceModeImports({ root, entries })).toMatchObject({ passed: true, checked: 3 });
  });

  it("fails on a .js import that only exists as .ts, which Node does not map in source mode", () => {
    const root = fixture({
      "src/main.ts": 'import { a } from "./a.js";\n',
      "src/a.ts": "export const a = 1;\n",
    });
    const result = checkSourceModeImports({ root, entries });
    expect(result.passed).toBe(false);
    expect(result.problems).toEqual([
      { file: "src/main.ts", specifier: "./a.js", reason: "not-found-in-source-mode" },
    ]);
  });

  it("follows imports of imports and multi-line export-from", () => {
    const root = fixture({
      "src/main.ts": 'export {\n  a,\n} from "./a.ts";\n',
      "src/a.ts": 'import { b } from "./b.js";\nexport const a = b;\n',
    });
    const result = checkSourceModeImports({ root, entries });
    expect(result.problems.map((problem) => problem.specifier)).toEqual(["./b.js"]);
  });

  it("ignores type-only imports, which are erased before Node runs the file", () => {
    const root = fixture({
      "src/main.ts": 'import type { A } from "./gone.js";\nexport type { B } from "./gone.js";\n',
    });
    expect(checkSourceModeImports({ root, entries }).passed).toBe(true);
  });

  it("follows imports of the repository's own packages through their exports, subpaths included", () => {
    const root = fixture({
      "packages/store/src/main.ts":
        'import { KINDS, type Kind } from "@app/core";\nimport { SAFE } from "@app/core/safe";\nimport { x } from "@app/core/gone";\nimport type { T } from "@app/core/types-only";\n',
      "packages/core/package.json":
        '{"name":"@app/core","exports":{".":"./src/index.ts","./safe":"./src/safe.ts"}}',
      "packages/core/src/index.ts": 'export * from "./kinds.js";\n',
      "packages/core/src/kinds.ts": "export const KINDS = [];\n",
      "packages/core/src/safe.ts": "export const SAFE = 1;\n",
    });
    const result = checkSourceModeImports({ root, entries: ["packages/store/src/main.ts"] });
    expect(result.problems).toHaveLength(2);
    expect(result.problems).toEqual(
      expect.arrayContaining([
        {
          file: "packages/core/src/index.ts",
          specifier: "./kinds.js",
          reason: "not-found-in-source-mode",
          through: "packages/store/src/main.ts",
        },
        {
          file: "packages/store/src/main.ts",
          specifier: "@app/core/gone",
          reason: "not-exported",
        },
      ]),
    );
  });

  it("still follows packages from the other entries when one entry is only checked for its own files", () => {
    const root = fixture({
      "src/built.ts": 'import { x } from "@app/core";\nimport { y } from "./own.js";\n',
      "src/main.ts": 'import { x } from "@app/core";\n',
      "packages/core/package.json": '{"name":"@app/core","exports":{".":"./src/index.ts"}}',
      "packages/core/src/index.ts": 'export * from "./kinds.js";\n',
    });
    const specifiers = (entries) =>
      checkSourceModeImports({
        root,
        entries,
        packagesNotFollowedFrom: ["src/built.ts"],
      }).problems.map((problem) => problem.specifier);
    expect(specifiers(["src/built.ts"])).toEqual(["./own.js"]);
    expect(specifiers(["src/main.ts", "src/built.ts"]).sort()).toEqual(["./kinds.js", "./own.js"]);
  });

  it("ignores bare package specifiers and node builtins", () => {
    const root = fixture({
      "src/main.ts": 'import { x } from "@scope/pkg";\nimport fs from "node:fs";\n',
    });
    expect(checkSourceModeImports({ root, entries }).passed).toBe(true);
  });

  it("reports an entry file that does not exist", () => {
    const root = fixture({ "src/other.ts": "" });
    expect(checkSourceModeImports({ root, entries }).problems).toEqual([
      { file: "src/main.ts", specifier: null, reason: "missing" },
    ]);
  });

  it("finds the workers and child processes that src starts by swapping the extension, and follows them", () => {
    const root = fixture({
      "packages/store/src/context.ts": `new Worker(new URL(\`./store-worker\${workerExtension}\`, import.meta.url));\nfork(new URL(\n  \`./deep/host.\${extension}\`, import.meta.url));\nnew URL(\`./data/\${name}\`, import.meta.url);\n`,
      "packages/store/src/store-worker.ts": 'import { a } from "./facts.ts";\n',
      "packages/store/src/facts.ts": 'import { PREFIX } from "./prefix.js";\n',
      "packages/store/src/prefix.ts": 'export const PREFIX = "p";\n',
      "packages/store/src/deep/host.ts": "export {};\n",
    });
    expect(launchedFromSource(root)).toEqual([
      "packages/store/src/deep/host.ts",
      "packages/store/src/store-worker.ts",
    ]);
    expect(checkSourceModeImports({ root, entries: launchedFromSource(root) }).problems).toEqual([
      {
        file: "packages/store/src/facts.ts",
        specifier: "./prefix.js",
        reason: "not-found-in-source-mode",
      },
    ]);
  });

  it("covers the database worker and the speech host of the real repository", () => {
    expect(checkSourceModeImports().entries).toEqual(
      expect.arrayContaining([
        "packages/persistence-sqlite/src/sqlite-worker.ts",
        "packages/platform-node/src/speech/speech-host.ts",
      ]),
    );
  });

  it("holds for the real repository: the files Node runs straight from source import real paths", () => {
    expect(checkSourceModeImports().problems).toEqual([]);
  });
});
