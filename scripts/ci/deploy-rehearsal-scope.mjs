import { execFileSync } from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
export const pathTableFile = "ci/deploy-rehearsal-paths.json";

export function globPattern(glob) {
  let source = "";
  for (let index = 0; index < glob.length; index += 1) {
    const character = glob[index];
    if (character === "*" && glob[index + 1] === "*") {
      source += ".*";
      index += 1;
    } else if (character === "*") source += "[^/]*";
    else source += character.replace(/[.+?^${}()|[\]\\]/gu, "\\$&");
  }
  return new RegExp(`^${source}$`, "u");
}

export function readPathTable(root = repositoryRoot) {
  const table = JSON.parse(readFileSync(path.join(root, pathTableFile), "utf8"));
  for (const key of ["rehearse", "replay", "erase"])
    if (!Array.isArray(table[key]) || table[key].length === 0)
      throw new Error(`REHEARSAL_PATH_TABLE_INVALID ${key}`);
  return table;
}

export const matchesAny = (file, globs) => globs.some((glob) => globPattern(glob).test(file));

export function rehearsalScope(files, table) {
  const replay = files.some((file) => matchesAny(file, table.replay));
  const erase = files.some((file) => matchesAny(file, table.erase));
  const run = replay || erase || files.some((file) => matchesAny(file, table.rehearse));
  return { run, replay, erase };
}

export function changedFiles(base, head, root = repositoryRoot) {
  return String(
    execFileSync("git", ["diff", "--name-only", "-z", `${base}...${head}`], { cwd: root }),
  )
    .split("\0")
    .filter(Boolean);
}

export function pullRequestPlan(files, table) {
  const { run, replay, erase } = rehearsalScope(files, table);
  return {
    outputs: [`run=${replay}`, `replay=${replay ? 1 : 0}`, `erase=${erase ? 1 : 0}`],
    log: [
      ...files
        .filter((file) => matchesAny(file, [...table.rehearse, ...table.replay, ...table.erase]))
        .map((file) => `REHEARSAL_PATH_HIT ${file}`),
      ...(run && !replay
        ? [
            "REHEARSAL_ON_CANDIDATE 改了上线会用到的文件：合并队列会在候选上从 main 演练到候选，没过就不合；PR 上不跑",
          ]
        : []),
    ],
  };
}

export function candidatePlan(files, table) {
  const { erase } = rehearsalScope(files, table);
  return {
    outputs: [`erase=${erase ? 1 : 0}`],
    log: files
      .filter((file) => matchesAny(file, table.erase))
      .map((file) => `REHEARSAL_ERASE_HIT ${file}`),
  };
}

export function main(argv = process.argv.slice(2), env = process.env) {
  const [base, head, on = "pull-request"] = argv;
  const plan = { "pull-request": pullRequestPlan, candidate: candidatePlan }[on];
  if (!base || !head || !plan)
    throw new Error("REHEARSAL_SCOPE_USAGE base head [pull-request|candidate]");
  const { outputs, log } = plan(changedFiles(base, head), readPathTable());
  if (env.GITHUB_OUTPUT) appendFileSync(env.GITHUB_OUTPUT, `${outputs.join("\n")}\n`);
  for (const line of [outputs.join(" "), ...log]) process.stdout.write(`${line}\n`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) main();
