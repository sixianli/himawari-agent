import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { codeOn, codeOnly } from "./check-swift-names.mjs";

const appleRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PLATFORMS = ["iOS", "macOS"];
const TOP_LEVEL_TYPE =
  /^(?:@\w+(?:\([^)\n]*\))?\s+)*(?:\w+\s+)*?(?:struct|class|enum|protocol|actor|typealias)\s+(\w+)/gmu;
const ANY_TYPE =
  /\b(?:struct|class|enum|protocol|actor|typealias|associatedtype|macro)\s+([A-Z]\w*)/gu;
const GENERIC_NAMES = /\b(?:func|init|struct|class|enum|actor|typealias)\b[ \t]*\w*<([^\n>]*)>/gu;
const IMPORT =
  /^[ \t]*((?:@\w+(?:\([^)\n]*\))?[ \t]+|\w+[ \t]+)*)import[ \t]+(?:\w+[ \t]+)?(\w+)/gmu;
const USED_TYPE = /(?<![.\w@$#`])([A-Z]\w*)/gu;

function swiftFiles(directory, found = []) {
  if (!existsSync(directory)) return found;
  for (const name of readdirSync(directory)) {
    const full = path.join(directory, name);
    if (statSync(full).isDirectory()) swiftFiles(full, found);
    else if (name.endsWith(".swift")) found.push(full);
  }
  return found;
}

const moduleOf = (file) => {
  const [root, name] = file.split("/");
  return root === "Sources" ? name : `${root}/${name}`;
};

function add(map, key, value) {
  if (!map.has(key)) map.set(key, new Set());
  map.get(key).add(value);
}

export function findMissingImports(sources) {
  const problems = new Map();
  const cleaned = Object.entries(sources).map(([file, source]) => ({
    file,
    code: codeOnly(source),
  }));
  for (const platform of PLATFORMS) {
    const files = cleaned.map(({ file, code }) => ({
      file,
      module: moduleOf(file),
      code: codeOn(platform, code),
    }));
    const givenBy = new Map();
    const declaredIn = new Map();
    const passedOn = new Map();
    for (const { module, code } of files) {
      for (const [, name] of code.matchAll(TOP_LEVEL_TYPE)) add(givenBy, name, module);
      for (const [, name] of code.matchAll(ANY_TYPE)) add(declaredIn, module, name);
      for (const [, before, name] of code.matchAll(IMPORT))
        if (before.includes("@_exported")) add(passedOn, module, name);
    }
    for (const { file, module, code } of files) {
      const imported = new Set([...code.matchAll(IMPORT)].map((match) => match[2]));
      for (const name of imported) for (const next of passedOn.get(name) ?? []) imported.add(next);
      const own = new Set(declaredIn.get(module));
      for (const [, list] of code.matchAll(GENERIC_NAMES))
        for (const part of list.split(",")) own.add(/[A-Z]\w*/u.exec(part)?.[0]);
      for (const match of code.matchAll(USED_TYPE)) {
        const givers = givenBy.get(match[1]);
        if (!givers || own.has(match[1]) || [...givers].some((giver) => imported.has(giver)))
          continue;
        if ([...givers].every((giver) => giver.includes("/"))) continue;
        const key = `${file} ${match[1]}`;
        if (!problems.has(key))
          problems.set(key, {
            file,
            line: code.slice(0, match.index).split("\n").length,
            name: match[1],
            module: [...givers].join(" / "),
          });
      }
    }
  }
  return [...problems.values()];
}

export function checkSwiftImports(root = appleRoot) {
  return findMissingImports(
    Object.fromEntries(
      ["Sources", "App", "Tests"]
        .flatMap((directory) => swiftFiles(path.join(root, directory)))
        .map((file) => [path.relative(root, file), readFileSync(file, "utf8")]),
    ),
  );
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const problems = checkSwiftImports();
  for (const { file, line, name, module } of problems)
    process.stdout.write(`SWIFT_IMPORT_VIOLATION ${file}:${line} ${name} needs import ${module}\n`);
  if (problems.length > 0) process.exitCode = 1;
  else process.stdout.write("SWIFT_IMPORTS_PASSED\n");
}
