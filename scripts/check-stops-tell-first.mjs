import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SOURCE_ROOTS = ["apps", "packages"];
const SKIPPED = new Set(["node_modules", "dist", "build", "coverage", "test", "tests", "Tests"]);
const NOT_PRODUCT = ["packages/testing/", "packages/persistence-sqlite/"];

export const POLICY_FILE = "packages/application/src/services/action-policy-service.ts";
export const APPROVAL_CREATORS = Object.freeze({
  [POLICY_FILE]: "先看 tellFirst，再决定要不要发同意卡",
  "apps/agent-service/src/owner-policy-authorization.ts":
    "用户立过规则、自动通过的那种，不停下来等",
});
export const WAITING_RESULT_FILE =
  "packages/application/src/services/runtime-tool-authorization.ts";
const OWNER_WAIT_ASK = "hooks.tellBeforeOwnerWait()";
const METHOD_HOLDING_THE_END = /\n {2}(?:async )?#?\w+(?:<[^\n]*>)?\((?![\s\S]*\n {2}\}\n)/;
const NOT_A_TOOL_RESULT = new Set([
  "packages/application/src/ports/intelligence.ts",
  "apps/agent-service/src/production-inbox-delivery.ts",
]);

function sourceFiles(relative, files) {
  const absolute = path.join(repositoryRoot, relative);
  if (!existsSync(absolute)) return files;
  for (const entry of readdirSync(absolute, { withFileTypes: true })) {
    const child = path.posix.join(relative, entry.name);
    if (entry.isDirectory()) {
      if (!SKIPPED.has(entry.name)) sourceFiles(child, files);
    } else if (/\.ts$/.test(entry.name) && !/\.(?:test|d)\.ts$/.test(entry.name)) files.push(child);
  }
  return files;
}

function callText(text, open) {
  let depth = 0;
  for (let index = open; index < text.length; index += 1) {
    if (text[index] === "(") depth += 1;
    else if (text[index] === ")") {
      depth -= 1;
      if (depth === 0) return text.slice(open, index + 1);
    }
  }
  return text.slice(open);
}

export function findSilentStops(file, text) {
  if (NOT_PRODUCT.some((prefix) => file.startsWith(prefix))) return [];
  const found = [];
  const at = (index) => `${file}:${text.slice(0, index).split("\n").length}`;
  if (!(file in APPROVAL_CREATORS))
    for (const match of text.matchAll(/\.createApproval\(/g))
      found.push(
        `STOP_CREATED_OUTSIDE_POLICY ${at(match.index)} 同意卡只能由 ${POLICY_FILE} 发，那里会先看有没有结果还没告诉用户`,
      );
  if (file !== WAITING_RESULT_FILE && !NOT_A_TOOL_RESULT.has(file))
    for (const match of text.matchAll(/outcome:\s*"awaiting_approval"/g))
      found.push(
        `STOP_RESULT_BUILT_ELSEWHERE ${at(match.index)} 停下来等用户的工具结果只能由 ${WAITING_RESULT_FILE} 生成`,
      );
  for (const match of text.matchAll(/\bpolicy\.evaluate\(/gi)) {
    const call = callText(text, match.index + match[0].length - 1);
    if (!/\btellFirst\b/.test(call))
      found.push(
        `STOP_WITHOUT_TELL_FIRST ${at(match.index)} 这次询问没有传 tellFirst，已有的结果不会先告诉用户就停下来等（I-261223-74o2、ADR 0397）`,
      );
  }
  let waited = 0;
  for (const match of text.matchAll(/\.request(?:Release|Code)\(/g)) {
    const method = text.slice(0, match.index).search(METHOD_HOLDING_THE_END);
    const before = text.slice(Math.max(waited, method), match.index);
    waited = match.index;
    if (!before.includes(OWNER_WAIT_ASK))
      found.push(
        `STOP_WAITS_IN_PLACE ${at(match.index)} Face ID 和验证码会当场等用户，每次等之前都要先调用 ${OWNER_WAIT_ASK}`,
      );
  }
  if (file === POLICY_FILE) {
    const held = text.search(/tellFirst\?\.\(\)/);
    const created = text.search(/\.createApproval\(/);
    if (held < 0 || created < 0 || held > created)
      found.push(`STOP_POLICY_DOES_NOT_HOLD ${file} 发同意卡之前没有先看 tellFirst`);
  }
  return found;
}

export function checkStopsTellFirst({
  files = SOURCE_ROOTS.flatMap((root) => sourceFiles(root, [])),
  read = (file) => readFileSync(path.join(repositoryRoot, file), "utf8"),
} = {}) {
  const errors = files.flatMap((file) => findSilentStops(file, read(file)));
  for (const file of [...Object.keys(APPROVAL_CREATORS), WAITING_RESULT_FILE])
    if (!files.includes(file)) errors.push(`STOP_LIST_STALE ${file} 已经不在，更新这份清单`);
  return errors;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const errors = checkStopsTellFirst();
  for (const error of errors) console.error(error);
  if (errors.length > 0) {
    console.error(`STOPS_TELL_FIRST failed errors=${errors.length}`);
    process.exit(1);
  }
  console.log("STOPS_TELL_FIRST passed");
}
