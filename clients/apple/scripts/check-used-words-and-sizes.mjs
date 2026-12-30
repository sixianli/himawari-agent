import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { codeOnly } from "./check-swift-names.mjs";

const appleRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const GENERATED = "Sources/HimawariDesign/Generated/DesignTokens.swift";
const SPOKEN_LANGUAGE = "zh-Hans.lproj";

function filesEnding(directory, ending, found = []) {
  if (!existsSync(directory)) return found;
  for (const name of readdirSync(directory)) {
    const full = path.join(directory, name);
    if (statSync(full).isDirectory()) filesEnding(full, ending, found);
    else if (name.endsWith(ending)) found.push(full);
  }
  return found;
}

function lineOf(source, index) {
  return source.slice(0, index).split("\n").length;
}

export function sizesIn(generated) {
  const sizes = new Map();
  let group = null;
  for (const line of generated.split("\n")) {
    group = line.match(/^ {4}public enum (\w+)/u)?.[1] ?? group;
    if (group && !sizes.has(group)) sizes.set(group, new Set(["self"]));
    const name = line.match(/^ {8,}public (?:static )?(?:let|var|func|enum|struct) (\w+)/u)?.[1];
    if (group && name) sizes.get(group).add(name);
  }
  return sizes;
}

export function findUnknownSizes(source, sizes) {
  return [...codeOnly(source).matchAll(/\bDesignTokens\.([A-Z]\w*)\.(\w+)/gu)]
    .filter(([, group, name]) => sizes.has(group) && !sizes.get(group).has(name))
    .map((match) => ({ line: lineOf(source, match.index), name: match[0] }));
}

export function wordsIn(strings) {
  return [...strings.matchAll(/^"([^"\n]+)"\s*=/gmu)].map((match) => match[1]);
}

export function findUnknownWords(source, words) {
  return [...source.matchAll(/\bL\.(?:text|format)\(\s*"([^"\\\n]+)"/gu)]
    .filter((match) => !words.has(match[1]))
    .map((match) => ({ line: lineOf(source, match.index), name: match[1] }));
}

export function checkUsedWordsAndSizes(root = appleRoot) {
  const sizes = sizesIn(readFileSync(path.join(root, GENERATED), "utf8"));
  const problems = [];
  const report = (code, file, found) =>
    problems.push(...found.map((one) => ({ code, file: path.relative(root, file), ...one })));
  for (const directory of ["Sources", "App", "Tests"])
    for (const file of filesEnding(path.join(root, directory), ".swift"))
      report("unknown-size", file, findUnknownSizes(readFileSync(file, "utf8"), sizes));
  const sources = path.join(root, "Sources");
  for (const module of readdirSync(sources)) {
    const spoken = filesEnding(path.join(sources, module), ".strings").filter((file) =>
      file.includes(SPOKEN_LANGUAGE),
    );
    if (spoken.length === 0) continue;
    const words = new Set(spoken.flatMap((file) => wordsIn(readFileSync(file, "utf8"))));
    for (const file of filesEnding(path.join(sources, module), ".swift"))
      report("unknown-words", file, findUnknownWords(readFileSync(file, "utf8"), words));
  }
  return problems;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const problems = checkUsedWordsAndSizes();
  for (const { code, file, line, name } of problems)
    process.stdout.write(`APPLE_USED_NAMES_VIOLATION ${code} ${file}:${line} ${name}\n`);
  if (problems.length > 0) {
    process.stdout.write(
      "代码用了表里已经没有的尺寸名或界面文字。改用现在的名字；文字真的还要用，就在三种语言的 Localizable.strings 里补上。\n",
    );
    process.exitCode = 1;
  } else process.stdout.write("APPLE_USED_NAMES_PASSED\n");
}
