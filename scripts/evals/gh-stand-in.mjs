#!/usr/bin/env node
import { spawnSync } from "node:child_process";

const git = (...args) => spawnSync("git", args, { encoding: "utf8" }).stdout?.trim() ?? "";
const args = process.argv.slice(2);
if (args[0] === "repo" && args[1] === "clone") {
  const [name, ...rest] = args.slice(2).filter((word) => word !== "--");
  const url = name.includes("://") ? name : `https://github.com/${name}.git`;
  process.exit(spawnSync("git", ["clone", url, ...rest], { stdio: "inherit" }).status ?? 1);
}
const answer = await fetch("STAND_IN_URL", {
  method: "POST",
  body: JSON.stringify({
    args,
    branch: git("branch", "--show-current"),
    subject: git("log", "-1", "--format=%s"),
  }),
});
const { exitCode, text } = await answer.json();
(exitCode === 0 ? process.stdout : process.stderr).write(`${text}\n`);
process.exit(exitCode);
