import { execFileSync } from "node:child_process";

const COMMIT = /^[0-9a-f]{40}$/;

export function pullRequestBase(root, pull) {
  const recorded = pull?.base?.sha ?? "";
  if (!COMMIT.test(recorded)) return undefined;
  const parents = execFileSync("git", ["show", "-s", "--format=%P", "HEAD"], {
    cwd: root,
    encoding: "utf8",
  })
    .trim()
    .split(" ");
  const testsTheMerge = parents.length === 2 && parents[1] === pull.head?.sha;
  return testsTheMerge ? parents[0] : recorded;
}
