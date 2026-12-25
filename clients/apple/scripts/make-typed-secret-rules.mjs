#!/usr/bin/env node
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { typedRules } from "../../../scripts/operations/typed-secret-count.mjs";

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
export const RULES_PATH = "clients/apple/Sources/HimawariCore/Generated/TypedSecretRules.swift";
const DIGIT_OR_CLASS = /\[((?:\\.|[^\]\\])*)\]|\\d/gu;

export function forApple(pattern) {
  return pattern
    .replace(DIGIT_OR_CLASS, (_found, inside) =>
      inside === undefined ? "[0-9]" : `[${inside.replaceAll("\\d", "0-9")}]`,
    )
    .replace(/\$$/u, "\\z");
}

export function render({ TYPED_SECRET_PATTERNS, TYPED_SECRET_LENGTHS }) {
  const patterns = Object.entries(TYPED_SECRET_PATTERNS).map(
    ([name, pattern]) => `    static let ${name} = ${JSON.stringify(forApple(pattern))}\n`,
  );
  const lengths = Object.entries(TYPED_SECRET_LENGTHS).map(
    ([name, length]) => `    static let ${name} = ${length}\n`,
  );
  return `enum TypedSecretRules {\n${patterns.join("")}${lengths.join("")}}\n`;
}

async function main() {
  const built = mkdtempSync(path.join(tmpdir(), "typed-secret-rules-"));
  try {
    const made = render(await typedRules(repositoryRoot, built));
    const target = path.join(repositoryRoot, RULES_PATH);
    if (process.argv.includes("--check")) {
      if (readFileSync(target, "utf8") === made) return;
      console.error(`${RULES_PATH} 和 packages/sensitive-capture 不一致，去掉 --check 重新生成`);
      process.exitCode = 1;
      return;
    }
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, made);
    console.log(`写好 ${RULES_PATH}`);
  } finally {
    rmSync(built, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
