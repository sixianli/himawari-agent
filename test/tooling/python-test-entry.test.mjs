import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

function definitionsAfterEntry(text) {
  const entry = /^if __name__ == ['"]__main__['"]:\n\s+unittest\.main\(/m.exec(text);
  if (!entry) return [];
  return text
    .slice(entry.index)
    .split("\n")
    .filter((line) => /^(?:async )?(?:class|def) \w/.test(line));
}

describe("python files that run their own tests", () => {
  it("finds a test class written after the line that runs the tests", () => {
    const text =
      "import unittest\n\n\nif __name__ == '__main__':\n    unittest.main()\n\n\nclass LateTest(unittest.TestCase):\n    pass\n";
    expect(definitionsAfterEntry(text)).toEqual(["class LateTest(unittest.TestCase):"]);
  });

  it("have nothing defined after that line, because it would never run", () => {
    const files = execFileSync("git", ["ls-files", "-z", "--", "*.py"], {
      cwd: repositoryRoot,
      encoding: "utf8",
    })
      .split("\0")
      .filter(Boolean);
    expect(files.length).toBeGreaterThan(0);
    const late = files.flatMap((file) =>
      definitionsAfterEntry(readFileSync(join(repositoryRoot, file), "utf8")).map(
        (line) => `${file}: ${line}`,
      ),
    );
    expect(late).toEqual([]);
  });
});
