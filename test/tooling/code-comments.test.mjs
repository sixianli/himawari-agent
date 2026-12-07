import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { commentsIn, findComments } from "../../scripts/check-code-comments.mjs";

const roots = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function repository(files) {
  const root = mkdtempSync(join(tmpdir(), "code-comments-"));
  roots.push(root);
  for (const [relative, text] of Object.entries(files)) {
    mkdirSync(join(root, dirname(relative)), { recursive: true });
    writeFileSync(join(root, relative), text);
  }
  execFileSync("git", ["init", "-q"], { cwd: root });
  execFileSync("git", ["add", "."], { cwd: root });
  return root;
}

const texts = (path, source) => findComments(path, source).map((comment) => comment.text);

describe("code comments", () => {
  it("finds line and block comments in TypeScript, JavaScript, Swift, Python and shell", () => {
    expect(texts("a.ts", "const a = 1; // why\n/** doc */\nexport { a };\n")).toEqual([
      "// why",
      "/** doc */",
    ]);
    expect(texts("a.mjs", "// lead\nexport const b = 2;\n")).toEqual(["// lead"]);
    expect(texts("a.swift", "let a = 1 // why\n/* outer /* inner */ */\n")).toEqual([
      "// why",
      "/* outer /* inner */ */",
    ]);
    expect(texts("a.py", "x = 1  # why\n")).toEqual(["# why"]);
    expect(texts("a.sh", "#!/bin/sh\n# why\necho hi # trailing\n")).toEqual([
      "# why",
      "# trailing",
    ]);
  });

  it("does not mistake strings, templates, regular expressions or raw strings for comments", () => {
    expect(
      texts("a.ts", "const u = `http://127.0.0.1:$" + '{port}/v1`;\nconst s = "// no";\n'),
    ).toEqual([]);
    expect(texts("a.ts", "const j = `{ /* JSONC */ $" + "{x} }`;\nconst r = /\\/\\/x/;\n")).toEqual(
      [],
    );
    expect(texts("a.swift", 'let j = #"{"u":"https://x.test/a"}"#\nlet s = "// no"\n')).toEqual([]);
    expect(texts("a.py", 's = "# no"\nt = """\n# no\n"""\n')).toEqual([]);
    expect(texts("a.sh", 'echo "$' + '{#list[@]}" "# no" $#\n')).toEqual([]);
  });

  it("keeps tool directives", () => {
    expect(
      texts(
        "a.ts",
        "// biome-ignore lint/x: y\nconst a = 1;\n// @ts-expect-error z\nconst b: number = '';\n// ruleid: rule.id\neval(a);\n",
      ),
    ).toEqual([]);
    expect(texts("Package.swift", "// swift-tools-version: 6.2\n")).toEqual([]);
    expect(texts("a.py", "import x  # noqa: F401\n")).toEqual([]);
  });

  it("skips frozen copies whose bytes are pinned by digest", () => {
    const root = repository({
      "src/a.ts": "// live\nexport {};\n",
      "scripts/delivery-mode/packet-template/b.mjs": "// pinned\n",
      "test/qualification/evidence/c.py": "# record\n",
    });
    expect(commentsIn(root).map(({ file, line }) => `${file}:${line}`)).toEqual(["src/a.ts:1"]);
  });

  it("fails the check with the location when a comment is added and passes on this repository", () => {
    const script = join(import.meta.dirname, "../../scripts/check-code-comments.mjs");
    const clean = spawnSync(process.execPath, [script], { encoding: "utf8" });
    expect(clean.stdout).toContain("CODE_COMMENTS_NONE");
    expect(clean.status).toBe(0);
    const root = repository({ "scripts/check-code-comments.mjs": "", "src/a.ts": "// x\n" });
    const copy = join(root, "scripts/check-code-comments.mjs");
    copyFileSync(script, copy);
    symlinkSync(join(import.meta.dirname, "../../node_modules"), join(root, "node_modules"));
    const dirty = spawnSync(process.execPath, [copy], { cwd: root, encoding: "utf8" });
    expect(dirty.stderr).toContain("CODE_COMMENT src/a.ts:1 // x");
    expect(dirty.stderr).toContain("CODE_COMMENTS_FOUND 1");
    expect(dirty.status).toBe(1);
  });
});
