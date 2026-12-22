import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

const tests = path.join(path.dirname(fileURLToPath(import.meta.url)), "../../clients/apple/Tests");

function swiftFiles(directory) {
  return readdirSync(directory, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(".swift"))
    .map((entry) => path.join(entry.parentPath, entry.name));
}

it("keeps no Swift unit test behind an iOS-only fence, because swift test runs on macOS and would never compile it", () => {
  const files = swiftFiles(tests);
  expect(files.length).toBeGreaterThan(0);
  const fenced = files.filter((file) => /^#if os\(iOS\)/mu.test(readFileSync(file, "utf8")));
  expect(fenced.map((file) => path.relative(tests, file))).toEqual([]);
});
