#!/usr/bin/env node
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const TAG = "BACKGROUND_MEMORY_BUDGET";
export const COMPOSITION = "apps/agent-service/src/production-run-composition.ts";
export const TITLED_RUNTIME = "apps/agent-service/src/production-titled-runtime.ts";
export const PRODUCERS = {
  ProductionMemoryEpisodes: "apps/agent-service/src/production-memory-episodes.ts",
  ProductionMemoryDream: "apps/agent-service/src/production-memory-dream.ts",
  ProductionMemoryCascade: "apps/agent-service/src/production-memory-cascade.ts",
};
export const BACKGROUND_SOURCES = [
  ...Object.values(PRODUCERS),
  "apps/agent-service/src/production-memory-background.ts",
  TITLED_RUNTIME,
];
const RUN_BUDGET = [
  /\bModelInvocationAdmission(?:Port|Resolver|Service)\b/,
  /\bonAdmitted\b/,
  /\bbudgetAccount\b/,
  /\bexecutionLease\b/,
];

function balanced(text, open) {
  let depth = 0;
  for (let index = open; index < text.length; index += 1) {
    const character = text[index];
    if (character === "(" || character === "{") depth += 1;
    if (character === ")" || character === "}") {
      depth -= 1;
      if (depth === 0) return text.slice(open, index + 1);
    }
  }
  return text.slice(open);
}

function block(text, marker) {
  const start = text.indexOf(marker);
  if (start < 0) return undefined;
  const open = text.slice(start).search(/[({]/);
  return open < 0 ? undefined : balanced(text, start + open);
}

function functionBody(text, name) {
  const start = text.search(new RegExp(`function ${name}\\b`));
  if (start < 0) return undefined;
  const open = text.indexOf("{", text.indexOf(")", start));
  return open < 0 ? undefined : balanced(text, open);
}

export function check(readSource) {
  const problems = [];
  for (const file of BACKGROUND_SOURCES) {
    const text = readSource(file);
    if (text === "") problems.push(`${TAG} ${file} is missing`);
    for (const pattern of RUN_BUDGET)
      if (pattern.test(text)) problems.push(`${TAG} ${file} uses a chat turn's budget: ${pattern}`);
  }
  if (/\bmemory(?:Episodes|Dream|Cascade)\b/.test(readSource(TITLED_RUNTIME)))
    problems.push(`${TAG} ${TITLED_RUNTIME} starts background memory work inside a chat turn`);
  const composition = readSource(COMPOSITION);
  const generation = functionBody(composition, "backgroundMemoryGeneration");
  if (!generation) {
    problems.push(`${TAG} ${COMPOSITION} has no backgroundMemoryGeneration`);
  } else {
    if (!generation.includes("memoryBatchAdmission("))
      problems.push(`${TAG} backgroundMemoryGeneration does not charge the claimed memory batch`);
    if (/\badmission\(request\b|\bbudgetAccount\b/.test(generation))
      problems.push(`${TAG} backgroundMemoryGeneration charges a chat turn`);
  }
  for (const producer of Object.keys(PRODUCERS)) {
    const construction = block(composition, `new ${producer}(`);
    if (!construction) {
      problems.push(`${TAG} ${COMPOSITION} does not build ${producer}`);
      continue;
    }
    if (!construction.includes("backgroundMemoryGeneration("))
      problems.push(`${TAG} ${producer} is not given backgroundMemoryGeneration`);
  }
  return problems;
}

function main() {
  const root = process.argv[2] ?? path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const problems = check((file) => {
    try {
      return readFileSync(path.join(root, file), "utf8");
    } catch {
      return "";
    }
  });
  if (problems.length > 0) {
    for (const problem of problems) console.error(problem);
    console.error(
      `${TAG} failed: background memory work (episodes, dream, cascade) must charge its own claimed memory batch, never the chat turn that woke it (ADR 0333, I-261214-dt9k)`,
    );
    process.exit(1);
  }
  console.log(`${TAG} passed producers=${Object.keys(PRODUCERS).length}`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
