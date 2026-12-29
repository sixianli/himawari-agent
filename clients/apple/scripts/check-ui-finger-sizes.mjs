import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { maskSource, UI_TESTS_DIR } from "../../../scripts/ci/apple-ui-tests.mjs";

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");

const EXACT_FINGER_SIZE =
  /XCTAssertGreaterThanOrEqual\((?:[^,()]|\([^()]*\))+,\s*44\b|\.(?:width|height)\s*>=\s*44\b/gu;

export function findExactFingerSizes(source, file) {
  const masked = maskSource(source);
  return [...masked.matchAll(EXACT_FINGER_SIZE)].map(
    (match) =>
      `FINGER_SIZE_COMPARED_EXACTLY ${file}:${masked.slice(0, match.index).split("\n").length}`,
  );
}

export function checkUiFingerSizes(root = repositoryRoot) {
  return readdirSync(path.join(root, UI_TESTS_DIR))
    .filter((name) => name.endsWith(".swift"))
    .flatMap((name) =>
      findExactFingerSizes(
        readFileSync(path.join(root, UI_TESTS_DIR, name), "utf8"),
        `${UI_TESTS_DIR}${name}`,
      ),
    );
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const problems = checkUiFingerSizes();
  if (problems.length > 0) {
    console.error(problems.join("\n"));
    console.error(
      "系统报的尺寸会是 43.99999999999994，直接和 44 比会误红；用 DemoApp.isFingerSized。",
    );
    process.exit(1);
  }
}
