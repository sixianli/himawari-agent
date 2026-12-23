import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { getJson } from "./check-incident-runs.mjs";
import { pullRequestBase } from "./pull-request-base.mjs";

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const TOOL_LIST_FILE = "apps/agent-service/src/production-tool-actions.ts";
export const NEW_TOOLS_HEADING = /^#{2,3}[ \t]*新增工具[ \t]*$/m;
const TOOL_FIELD = /\btool:\s*(?:"([^"\n]+)"|`([^`\n]+)`)/g;
const TOOL_HELPER = /\bcoding(?:Read|Write)\(\s*"([^"\n]+)"/g;
const BACKTICKED = /`([^`\s]+)`/g;
const WHY_LINE = /^[ \t>*-]*并不进现有工具的原因[：:][ \t]*(\S.*)$/m;
const CONFUSED_LINE = /^[ \t>*-]*容易混的工具[：:][ \t]*(\S.*)$/m;

export function toolNames(source) {
  const names = new Set();
  for (const match of source.matchAll(TOOL_FIELD)) names.add(match[1] ?? match[2]);
  for (const match of source.matchAll(TOOL_HELPER)) names.add(match[1]);
  return [...names].sort();
}

export function addedTools(baseSource, headSource) {
  const before = new Set(toolNames(baseSource ?? ""));
  return toolNames(headSource).filter((name) => !before.has(name));
}

export function newToolsSection(body) {
  const text = (body ?? "").replace(/\r\n/g, "\n");
  const start = text.search(NEW_TOOLS_HEADING);
  if (start < 0) return undefined;
  const rest = text.slice(start).split("\n").slice(1).join("\n");
  const end = rest.search(/^#{1,3}[ \t]/m);
  return (end < 0 ? rest : rest.slice(0, end)).trim();
}

export function judgeNewTools({ added, existing, body }) {
  if (added.length === 0) return [];
  const names = added.join(",");
  const section = newToolsSection(body);
  if (section === undefined || section.length === 0)
    return [`NEW_TOOL_REASON_MISSING tools=${names}`];
  const errors = [];
  const mentioned = new Set([...section.matchAll(BACKTICKED)].map((match) => match[1]));
  const unnamed = added.filter((name) => !mentioned.has(name));
  if (unnamed.length > 0) errors.push(`NEW_TOOL_NOT_NAMED tools=${unnamed.join(",")}`);
  if (!WHY_LINE.test(section)) errors.push(`NEW_TOOL_WHY_MISSING tools=${names}`);
  const confused = CONFUSED_LINE.exec(section);
  const named = confused ? [...confused[1].matchAll(BACKTICKED)].map((match) => match[1]) : [];
  if (!named.some((name) => existing.includes(name)))
    errors.push(
      `NEW_TOOL_CONFUSABLE_MISSING tools=${names} named=${named.length === 0 ? "none" : named.join(",")}`,
    );
  return errors;
}

function showAt(root, commit, file) {
  try {
    return execFileSync("git", ["show", `${commit}:${file}`], {
      cwd: root,
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
      stdio: ["ignore", "pipe", "ignore"],
    });
  } catch {
    return undefined;
  }
}

export async function checkNewTools({
  root = repositoryRoot,
  api = process.env.GITHUB_API_URL ?? "https://api.github.com",
  token = process.env.GH_TOKEN ?? process.env.GITHUB_TOKEN ?? "",
  repository = process.env.GITHUB_REPOSITORY ?? "",
  eventPath = process.env.GITHUB_EVENT_PATH ?? "",
} = {}) {
  let pull;
  try {
    pull = JSON.parse(readFileSync(eventPath, "utf8")).pull_request;
  } catch {
    pull = undefined;
  }
  const recorded = pull?.base?.sha;
  if (!Number.isSafeInteger(pull?.number) || !/^[0-9a-f]{40}$/.test(recorded ?? ""))
    return {
      errors: ["NEW_TOOL_EVENT_MISSING GITHUB_EVENT_PATH has no pull_request with a base commit"],
      notices: [],
    };
  const tip = /^[0-9a-f]{40}$/.test(pull.head?.sha ?? "") ? pull.head.sha : "HEAD";
  const base = pullRequestBase(root, { baseSha: recorded, headSha: tip });
  if (base === null) return { errors: [`NEW_TOOL_BASE_UNREACHABLE ${recorded}`], notices: [] };
  const head = showAt(root, tip, TOOL_LIST_FILE);
  if (head === undefined)
    return { errors: [`NEW_TOOL_LIST_UNREADABLE ${TOOL_LIST_FILE}`], notices: [] };
  const added = addedTools(showAt(root, base, TOOL_LIST_FILE), head);
  if (added.length === 0) return { errors: [], notices: [`NEW_TOOL_NONE pr=${pull.number}`] };
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repository))
    return {
      errors: ["NEW_TOOL_REPOSITORY_MISSING set GITHUB_REPOSITORY to owner/name"],
      notices: [],
    };
  try {
    const fresh = await getJson(api, token, `/repos/${repository}/pulls/${pull.number}`);
    return {
      errors: judgeNewTools({
        added,
        existing: toolNames(head).filter((name) => !added.includes(name)),
        body: fresh.body,
      }),
      notices: [`NEW_TOOL_ADDED pr=${pull.number} tools=${added.join(",")}`],
    };
  } catch (error) {
    return {
      errors: [error.message.replace(/^INCIDENT_RUNS_UNAVAILABLE/, "NEW_TOOL_UNAVAILABLE")],
      notices: [],
    };
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.length > 2) {
    process.stderr.write(`NEW_TOOL_ARGUMENT_UNKNOWN ${process.argv.slice(2).join(" ")}\n`);
    process.exit(2);
  }
  const { errors, notices } = await checkNewTools();
  for (const notice of notices) process.stdout.write(`${notice}\n`);
  for (const error of errors) process.stderr.write(`${error}\n`);
  if (errors.some((error) => /^NEW_TOOL_(REASON|NOT_NAMED|WHY|CONFUSABLE)/.test(error)))
    process.stderr.write(
      `NEW_TOOL_HELP this PR adds a tool to ${TOOL_LIST_FILE}: add a "## 新增工具" section to the PR description that names each new tool in backticks, a line "并不进现有工具的原因：…" and a line "容易混的工具：…" naming in backticks the existing tool it is easiest to confuse with and how the descriptions tell them apart, then re-run the failed ci/required job; see docs/adr/0323-one-skill-tool-reads-skills-written-per-kind-of-task.md\n`,
    );
  process.stdout.write(
    `NEW_TOOL ${errors.length === 0 ? "passed" : "failed"} errors=${errors.length}\n`,
  );
  process.exitCode = errors.length === 0 ? 0 : 1;
}
