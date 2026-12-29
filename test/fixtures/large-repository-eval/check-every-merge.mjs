import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { judgeMerges } from "./judge-merges.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const [checkout, merged, output, python] = process.argv.slice(2).map((name) => path.resolve(name));
if (!checkout || !merged || !output || !python)
  throw new Error(
    "用法：check-every-merge.mjs <旧版代码目录> <每次合并的改动> <放成绩的目录> <固定版本的 python>",
  );

const [question] = JSON.parse(readFileSync(path.join(here, "questions.json"), "utf8")).questions;
const git = (...args) =>
  execFileSync(
    "git",
    [
      "-c",
      "user.name=exam",
      "-c",
      "user.email=exam@example.invalid",
      "-c",
      "core.hooksPath=/dev/null",
      ...args,
    ],
    { cwd: checkout, encoding: "utf8", maxBuffer: 1024 ** 3 },
  );

const merges = [];
for (const patch of readdirSync(merged)
  .filter((name) => name.endsWith(".patch"))
  .sort()) {
  git("checkout", "--quiet", "--force", "--detach", question.from);
  git("clean", "-fdq");
  for (const [name, file] of Object.entries(question.repository)) {
    mkdirSync(path.dirname(path.join(checkout, name)), { recursive: true });
    copyFileSync(path.join(here, file), path.join(checkout, name));
  }
  git("add", "--all");
  if (readFileSync(path.join(merged, patch), "utf8").trim() !== "")
    git("apply", "--index", "--whitespace=nowarn", path.join(merged, patch));
  git("commit", "--quiet", "--message", patch);
  const place = path.join(output, path.basename(patch, ".patch"));
  spawnSync(
    process.execPath,
    [path.join(here, "check-rounds.mjs"), checkout, question.from, place, python],
    { stdio: "inherit" },
  );
  merges.push({
    merge: patch,
    ...JSON.parse(readFileSync(path.join(place, "result.json"), "utf8")),
  });
}
const verdict = judgeMerges(question, merges);
mkdirSync(output, { recursive: true });
writeFileSync(path.join(output, "verdict.json"), `${JSON.stringify(verdict, null, 1)}\n`);
console.log(
  `${verdict.ok ? "过" : "不过"} 隐藏检查 ${verdict.passed}/${verdict.of} ${verdict.reasons.join("；")}`,
);
