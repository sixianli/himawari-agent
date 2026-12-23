import { spawnSync } from "node:child_process";

export function pullRequestBase(root, { baseSha, headSha }) {
  const read = (args) => {
    const result = spawnSync("git", args, { cwd: root, encoding: "utf8" });
    return result.status === 0 ? result.stdout.trim() : null;
  };
  const parents = (read(["show", "-s", "--format=%P", "HEAD"]) ?? "").split(" ");
  const mergedAsTested = parents.length === 2 && parents[1] === headSha;
  return mergedAsTested ? parents[0] : read(["merge-base", baseSha, "HEAD"]);
}
