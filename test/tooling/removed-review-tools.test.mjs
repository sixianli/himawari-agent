import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const repositoryRoot = join(import.meta.dirname, "../..");
const REMOVED_PATHS = [
  "scripts/model-review/",
  ".agents/reviews/",
  ".agents/instructions/model-review.md",
  ".agents/instructions/model-review-card.md",
  ".claude/agents/code-review-round.md",
];
const REMOVED_ENTRY_POINTS = /scripts\/model-review\/|opencode-review\.mjs/u;
const RUNNER_PREFIXES = ["scripts/", ".github/", "package.json", "ci/", ".claude/"];
const OWN_FILE = "test/tooling/removed-review-tools.test.mjs";

function removedPathsIn(files) {
  return files.filter((file) =>
    REMOVED_PATHS.some((removed) => file === removed || file.startsWith(removed)),
  );
}

function runnersCallingRemovedTools(files, read) {
  return files
    .filter((file) => file !== OWN_FILE)
    .filter((file) => RUNNER_PREFIXES.some((prefix) => file.startsWith(prefix)))
    .filter((file) => REMOVED_ENTRY_POINTS.test(read(file)));
}

const tracked = () =>
  execFileSync("git", ["ls-files", "-z"], { cwd: repositoryRoot, encoding: "utf8" })
    .split("\0")
    .filter(Boolean);

describe("OpenCode 复核工具已删除，不会悄悄回来", () => {
  it("仓库里没有复核脚本、复核记录和复核指令", () => {
    expect(removedPathsIn(tracked())).toEqual([]);
  });

  it("脚本、工作流和配置不再调用复核脚本", () => {
    const read = (file) => {
      try {
        return readFileSync(join(repositoryRoot, file), "utf8");
      } catch {
        return "";
      }
    };
    expect(runnersCallingRemovedTools(tracked(), read)).toEqual([]);
  });

  it("REVERSE: 放回复核脚本、记录或调用时会被找出来", () => {
    expect(
      removedPathsIn([
        "scripts/model-review/opencode-review.mjs",
        ".agents/reviews/pr-1/usage.jsonl",
        "scripts/ci/merge-queue.mjs",
      ]),
    ).toEqual(["scripts/model-review/opencode-review.mjs", ".agents/reviews/pr-1/usage.jsonl"]);
    const files = { "scripts/ci/merge-queue.mjs": 'import "../model-review/opencode-review.mjs";' };
    expect(runnersCallingRemovedTools(Object.keys(files), (file) => files[file])).toEqual([
      "scripts/ci/merge-queue.mjs",
    ]);
  });
});
