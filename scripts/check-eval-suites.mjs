import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { unexaminedJudgments } from "./evals/judged-prompts.mjs";
import { readSuites } from "./evals/suites.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const { suites, errors: suiteErrors } = readSuites(root);
const errors = [...suiteErrors, ...unexaminedJudgments(root, suites)];
for (const error of errors) console.error(error);
if (errors.length > 0) {
  console.error(`EVAL_SUITES failed suites=${suites.length} errors=${errors.length}`);
  process.exit(1);
}
console.log(`EVAL_SUITES passed suites=${suites.length} errors=0`);
