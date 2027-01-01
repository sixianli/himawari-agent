import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { comparisonBase } from "./adr-approval.mjs";

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const LONGEST_FUNCTION_LINES = 200;
const SOURCE = /^(?:apps|packages)\/[^/]+\/src\/.+\.ts$/u;

function ownName(node) {
  if (ts.isConstructorDeclaration(node)) return "constructor";
  if (node.name) return node.name.getText();
  const { parent } = node;
  if (
    (ts.isVariableDeclaration(parent) ||
      ts.isPropertyAssignment(parent) ||
      ts.isPropertyDeclaration(parent)) &&
    parent.initializer === node
  )
    return parent.name.getText();
  return undefined;
}

export function longFunctions(file, text, limit = LONGEST_FUNCTION_LINES) {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const line = (position) => source.getLineAndCharacterOfPosition(position).line + 1;
  const found = new Map();
  const visit = (node, names) => {
    let inside = names;
    if (ts.isClassLike(node)) inside = [...names, node.name?.text ?? "class"];
    if (ts.isFunctionLike(node) && node.body) {
      const own = ownName(node);
      if (own) inside = [...names, own];
      const name = inside.join(".") || "没有名字的函数";
      const start = line(node.getStart());
      const lines = line(node.end) - start + 1;
      if (lines > limit && lines > (found.get(name)?.lines ?? 0))
        found.set(name, { file, name, start, lines });
    }
    ts.forEachChild(node, (child) => visit(child, inside));
  };
  visit(source, []);
  return [...found.values()];
}

const lastName = (name) => name.split(".").at(-1);

export function judgeFunctionLengths(before, now, limit = LONGEST_FUNCTION_LINES) {
  const key = ({ file, name }) => `${file} ${name}`;
  const earlier = new Map(before.map((entry) => [key(entry), entry]));
  const current = new Set(now.map(key));
  const moved = new Map();
  for (const entry of before)
    if (!current.has(key(entry))) {
      const name = lastName(entry.name);
      moved.set(name, Math.max(moved.get(name) ?? 0, entry.lines));
    }
  return now.flatMap((entry) => {
    const allowed = earlier.get(key(entry))?.lines ?? moved.get(lastName(entry.name));
    const where = `${entry.file}:${entry.start} ${entry.name}`;
    if (allowed === undefined)
      return [
        `FUNCTION_TOO_LONG ${where} 有 ${entry.lines} 行，新函数最多 ${limit} 行：按做的事拆成几个有名字的函数，长的那几段搬进自己的文件`,
      ];
    return entry.lines > allowed
      ? [
          `FUNCTION_GREW ${where} 从 ${allowed} 行长到 ${entry.lines} 行，超过 ${limit} 行的函数只许变短：把新加的这段写成单独的函数再调用`,
        ]
      : [];
  });
}

function git(root, args) {
  return execFileSync("git", args, {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
    stdio: ["ignore", "pipe", "ignore"],
  });
}

const sourcesOf = (output) => output.split("\0").filter((file) => SOURCE.test(file));

export function checkFunctionLengths(root, base) {
  const changed = new Set([
    ...sourcesOf(git(root, ["diff", "--name-only", "--no-renames", "-z", base])),
    ...sourcesOf(git(root, ["ls-files", "--others", "--exclude-standard", "-z"])),
  ]);
  const existedBefore = new Set(
    changed.size === 0
      ? []
      : sourcesOf(git(root, ["ls-tree", "-r", "--name-only", "-z", base, "--", ...changed])),
  );
  const before = [...existedBefore].flatMap((file) =>
    longFunctions(file, git(root, ["show", `${base}:${file}`])),
  );
  const now = [...changed]
    .filter((file) => existsSync(path.join(root, file)))
    .flatMap((file) => longFunctions(file, readFileSync(path.join(root, file), "utf8")));
  return { files: changed.size, errors: judgeFunctionLengths(before, now) };
}

function main(args) {
  const index = args.indexOf("--root");
  const root = path.resolve(index === -1 ? repositoryRoot : (args[index + 1] ?? ""));
  const located = comparisonBase(root, process.env.GITHUB_EVENT_PATH);
  if (located.error) throw new Error(located.error);
  if (!located.base) {
    console.log(`FUNCTION_LENGTH skipped ${located.skip}`);
    return 0;
  }
  const { files, errors } = checkFunctionLengths(root, located.base);
  for (const error of errors) console.error(error);
  console.log(
    `FUNCTION_LENGTH ${errors.length === 0 ? "passed" : "failed"} changed_files=${files} errors=${errors.length}`,
  );
  return errors.length === 0 ? 0 : 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  process.exitCode = main(process.argv.slice(2));
