import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SOURCE_ROOTS = ["apps", "packages"];
const SKIPPED = new Set(["node_modules", "dist", "build", "coverage", "test", "tests", "Tests"]);
const LEVEL = String.raw`"(?:public|private|sensitive)"`;
const LEGACY = String.raw`"(?:public|sensitive)"`;
const CURRENT = String.raw`"(?:private|restricted)"`;
export const FOLDING_FILE = "packages/domain/src/data-classification.ts";
const LEGACY_HINT =
  "only private and restricted remain; old public and sensitive values are read through @himawari-agent/domain (storedClassification, storedValuesAtMost, isDataClassification) (ADR 0331)";

export const GATE_PATTERNS = Object.freeze([
  {
    code: "DESCRIPTOR_CLASSIFICATION_GATE",
    pattern: /allowedDataClassifications\s*\??\.\s*(?:includes|some|every|indexOf|find)\s*\(/g,
  },
  {
    code: "CLASSIFICATION_LEVEL_COMPARED",
    pattern: new RegExp(
      String.raw`[cC]lassification\??\s*[!=]==\s*${LEVEL}|${LEVEL}\s*[!=]==\s*[\w?.]*[cC]lassification\b`,
      "g",
    ),
  },
  {
    code: "CLASSIFICATIONS_COMPARED",
    pattern: /[cC]lassification\b\s*[!=]==\s*[\w?.]*[cC]lassification\b/g,
    hint: "compare two levels with sameClassification from @himawari-agent/domain, which reads old public and sensitive values as private (ADR 0331)",
  },
  {
    code: "CLASSIFICATION_ALLOW_LIST",
    pattern: /\[\s*"public"\s*,\s*"private"\s*\]/g,
  },
  {
    code: "CLASSIFICATION_LEGACY_LIST",
    pattern: /\[[^[\]]*\]/g,
    accept: (text) => new RegExp(LEGACY).test(text) && new RegExp(CURRENT).test(text),
    hint: LEGACY_HINT,
  },
  {
    code: "CLASSIFICATION_LEGACY_LIST",
    pattern: new RegExp(String.raw`${LEGACY}\s*\|\s*${CURRENT}|${CURRENT}\s*\|\s*${LEGACY}`, "g"),
    hint: LEGACY_HINT,
  },
  {
    code: "CLASSIFICATION_LEGACY_LIST",
    pattern: new RegExp(
      String.raw`[!=]==\s*${LEGACY}\s*(?:\|\||&&)\s*[\w?.]+\s*[!=]==\s*${CURRENT}|[!=]==\s*${CURRENT}\s*(?:\|\||&&)\s*[\w?.]+\s*[!=]==\s*${LEGACY}`,
      "g",
    ),
    hint: LEGACY_HINT,
  },
  {
    code: "CLASSIFICATION_LEGACY_SQL",
    pattern: /'(?:public|sensitive)'/g,
    hint: LEGACY_HINT,
  },
  {
    code: "CLASSIFICATION_LEGACY_VALUE",
    pattern: new RegExp(
      String.raw`[cC]lassification\w*\??\s*(?::|=(?!=)|\?\?)\s*${LEGACY}|\b(?:highestClassification|storedValuesAtMost|classificationRank|storedClassification|sameClassification|isDataClassification|isStoredClassification)\(\s*${LEGACY}`,
      "g",
    ),
    hint: LEGACY_HINT,
  },
]);

function sourceFiles(relative, files) {
  const absolute = path.join(repositoryRoot, relative);
  if (!existsSync(absolute)) return files;
  for (const entry of readdirSync(absolute, { withFileTypes: true })) {
    const child = path.posix.join(relative, entry.name);
    if (entry.isDirectory()) {
      if (!SKIPPED.has(entry.name)) sourceFiles(child, files);
    } else if (
      /\.(?:[cm]?ts|tsx)$/.test(entry.name) &&
      !/\.(?:test|spec)\.[cm]?tsx?$/.test(entry.name)
    )
      files.push(child);
  }
  return files;
}

export function findGates(text) {
  const found = [];
  for (const { code, pattern, hint, accept } of GATE_PATTERNS)
    for (const match of text.matchAll(pattern))
      if (!accept || accept(match[0]))
        found.push({ code, hint, line: text.slice(0, match.index).split("\n").length });
  return found;
}

export function checkClassificationGates({
  files = SOURCE_ROOTS.flatMap((root) => sourceFiles(root, [])),
  read = (file) => readFileSync(path.join(repositoryRoot, file), "utf8"),
} = {}) {
  const errors = [];
  for (const file of files) {
    if (file === FOLDING_FILE) continue;
    for (const gate of findGates(read(file)))
      errors.push(
        `${gate.code} ${file}:${gate.line} ${gate.hint ?? "only passwords and keys may be kept from a model; remove the classification check (Andy 2026-11-28)"}`,
      );
  }
  return errors;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const errors = checkClassificationGates();
  for (const error of errors) console.error(error);
  if (errors.length > 0) {
    console.error(`CLASSIFICATION_GATES failed errors=${errors.length}`);
    process.exit(1);
  }
  console.log("CLASSIFICATION_GATES passed");
}
