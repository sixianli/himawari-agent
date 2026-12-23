import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { pullRequestBase } from "./pull-request-base.mjs";

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const ADR_DIRECTORY = "docs/adr";
export const APPROVAL_FIELDS = Object.freeze([
  "approved_version",
  "approval_card",
  "approved_at",
  "approved_choice",
]);
const ADR_FILE = /^\d{4}-[a-z0-9][a-z0-9-]*\.md$/;
const VERSION = /^[0-9a-f]{12}$/;
const CARD = /^cmsg_[A-Za-z0-9]+$/;
const TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?(\.\d+)?Z$/;
const DECISION_HEADING = /^## 决定\s*$/;

function splitFrontmatter(text) {
  const normalized = text.replace(/\r\n/g, "\n");
  const match = /^---\n([\s\S]*?)\n---\n/.exec(normalized);
  if (!match) return { header: null, body: normalized };
  return { header: match[1], body: normalized.slice(match[0].length) };
}

export function frontmatterFields(text) {
  const { header } = splitFrontmatter(text);
  const fields = new Map();
  if (header === null) return fields;
  for (const line of header.split("\n")) {
    const match = /^([a-z_]+):\s*(.*)$/.exec(line);
    if (!match) continue;
    fields.set(match[1], match[2].trim().replace(/^"(.*)"$/, "$1"));
  }
  return fields;
}

export function decisionSection(text) {
  const { body } = splitFrontmatter(text);
  const lines = body.split("\n");
  const start = lines.findIndex((line) => DECISION_HEADING.test(line));
  if (start === -1) return null;
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((line) => /^#{1,2} /.test(line));
  return rest
    .slice(0, end === -1 ? rest.length : end)
    .filter((line) => !/^<a id="[^"]*"><\/a>\s*$/.test(line))
    .map((line) => line.replace(/\s+$/, ""))
    .join("\n")
    .trim();
}

export function decisionVersion(text) {
  const section = decisionSection(text);
  if (section === null || section === "") return null;
  return createHash("sha256").update(section, "utf8").digest("hex").slice(0, 12);
}

function quote(value) {
  return `"${String(value).replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

export function approveAdr(text, { version, card, choice, at }) {
  const current = decisionVersion(text);
  if (current === null)
    return { error: "ADR_APPROVAL_NO_DECISION 这份 ADR 没有“## 决定”一节，没有可同意的内容" };
  if (!VERSION.test(version ?? ""))
    return { error: `ADR_APPROVAL_BAD_VERSION 卡上的版本应是 12 位十六进制，收到 ${version}` };
  if (version !== current)
    return {
      error: `ADR_APPROVAL_STALE_CARD 卡上的版本 ${version} 和当前方案 ${current} 不一致：方案在发卡后改过。撤掉旧卡，按当前方案（npm run adr:version）发新卡，等 Andy 重新同意`,
    };
  if (!CARD.test(card ?? ""))
    return { error: `ADR_APPROVAL_BAD_CARD 卡的编号应是 cmsg_ 开头，收到 ${card}` };
  if (!TIMESTAMP.test(at ?? ""))
    return { error: `ADR_APPROVAL_BAD_TIME 同意时间要写 UTC，如 2026-12-12T04:31:14Z，收到 ${at}` };
  if (!choice?.trim()) return { error: "ADR_APPROVAL_NO_CHOICE 要写 Andy 选的选项原文" };
  const { header, body } = splitFrontmatter(text);
  if (header === null) return { error: "ADR_APPROVAL_NO_FRONTMATTER 这份 ADR 没有开头的字段区" };
  const values = {
    decision_status: "accepted",
    approved_version: version,
    approval_card: card,
    approved_at: at,
    approved_choice: choice.trim(),
  };
  const kept = header
    .split("\n")
    .filter((line) => !Object.keys(values).some((key) => line.startsWith(`${key}:`)));
  const written = Object.entries(values).map(([key, value]) =>
    key === "decision_status" ? `${key}: ${value}` : `${key}: ${quote(value)}`,
  );
  const insertAt = Math.max(0, kept.findIndex((line) => line.startsWith("document_type:")) + 1);
  kept.splice(insertAt, 0, ...written);
  return { text: `---\n${kept.join("\n")}\n---\n${body}` };
}

export function findApprovalProblems(files, addedFiles = new Set()) {
  const errors = [];
  for (const [file, text] of files) {
    const fields = frontmatterFields(text);
    const status = fields.get("decision_status");
    const recorded = APPROVAL_FIELDS.filter((key) => fields.has(key));
    if (status === "proposed")
      errors.push(
        `ADR_APPROVAL_PROPOSED ${file} 还是草稿（decision_status: proposed）。Andy 在写着版本号的卡上同意后，用 npm run adr:approve 记下同意再合并`,
      );
    if (addedFiles.has(file) && recorded.length === 0)
      errors.push(
        `ADR_APPROVAL_MISSING ${file} 是新加的 ADR，但没有记录 Andy 的同意。先写成草稿，用 npm run adr:version 算版本号写到卡上，Andy 同意后跑 npm run adr:approve`,
      );
    if (recorded.length > 0 && recorded.length < APPROVAL_FIELDS.length)
      errors.push(
        `ADR_APPROVAL_INCOMPLETE ${file} 只有 ${recorded.join("、")}，同意记录要有 ${APPROVAL_FIELDS.join("、")}，用 npm run adr:approve 写，不要手填`,
      );
    if (!fields.has("approved_version")) continue;
    if (status !== "accepted")
      errors.push(
        `ADR_APPROVAL_STATUS ${file} 记了同意，decision_status 却是 ${status ?? "（没有）"}`,
      );
    const recordedVersion = fields.get("approved_version");
    const current = decisionVersion(text);
    if (current === null)
      errors.push(`ADR_APPROVAL_NO_DECISION ${file} 记了同意，但没有“## 决定”一节`);
    else if (recordedVersion !== current)
      errors.push(
        `ADR_APPROVAL_STALE ${file} Andy 同意的是版本 ${recordedVersion}，现在“决定”一节是版本 ${current}：同意之后决定改过。按当前方案发新卡，Andy 同意后重新跑 npm run adr:approve`,
      );
    if (fields.has("approval_card") && !CARD.test(fields.get("approval_card")))
      errors.push(`ADR_APPROVAL_BAD_CARD ${file} approval_card 不是 cmsg_ 开头的卡编号`);
    if (fields.has("approved_at") && !TIMESTAMP.test(fields.get("approved_at")))
      errors.push(`ADR_APPROVAL_BAD_TIME ${file} approved_at 不是 UTC 时间`);
  }
  return errors;
}

function git(root, args) {
  return execFileSync("git", args, {
    cwd: root,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
}

function gitMaybe(root, args) {
  try {
    return git(root, args).trim();
  } catch {
    return null;
  }
}

export function comparisonBase(root, eventPath) {
  if (eventPath && existsSync(eventPath)) {
    const event = JSON.parse(readFileSync(eventPath, "utf8"));
    const base = event.pull_request?.base?.sha ?? event.merge_group?.base_sha;
    if (base) {
      const headSha = event.pull_request?.head?.sha;
      const compared = pullRequestBase(root, { baseSha: base, headSha });
      if (compared === null) return { error: `ADR_APPROVAL_BASE_UNREACHABLE ${base}` };
      return { base: compared };
    }
  }
  const mergeBase = gitMaybe(root, ["merge-base", "origin/main", "HEAD"]);
  if (mergeBase === null) {
    if (process.env.GITHUB_ACTIONS === "true")
      return {
        error: "ADR_APPROVAL_BASE_UNKNOWN CI 里找不到 origin/main，没法判断哪些 ADR 是新加的",
      };
    return { skip: "没有 origin/main，不检查哪些 ADR 是新加的" };
  }
  return { base: mergeBase };
}

export function addedAdrs(root, base) {
  return new Set(
    git(root, [
      "diff",
      "--name-status",
      "--no-renames",
      "--diff-filter=A",
      `${base}...HEAD`,
      "--",
      ADR_DIRECTORY,
    ])
      .split("\n")
      .filter(Boolean)
      .map((line) => line.split("\t").at(-1)),
  );
}

export function readAdrs(root) {
  const directory = path.join(root, ADR_DIRECTORY);
  if (!existsSync(directory)) return [];
  return readdirSync(directory)
    .filter((name) => ADR_FILE.test(name))
    .sort()
    .map((name) => [`${ADR_DIRECTORY}/${name}`, readFileSync(path.join(directory, name), "utf8")]);
}

export function checkAdrApprovals({
  root = repositoryRoot,
  eventPath = process.env.GITHUB_EVENT_PATH,
} = {}) {
  const located = comparisonBase(root, eventPath);
  if (located.error) return { errors: [located.error], notes: [] };
  const added = located.base ? addedAdrs(root, located.base) : new Set();
  const adrs = readAdrs(root);
  const errors = findApprovalProblems(adrs, added);
  const notes = located.skip ? [located.skip] : [];
  return { errors, notes, checked: adrs.length, added: added.size };
}

function option(args, name) {
  const index = args.indexOf(`--${name}`);
  return index === -1 ? undefined : args[index + 1];
}

function main(args) {
  const [command, file] = args;
  const root = option(args, "root") ?? repositoryRoot;
  if (command === "version") {
    if (!file) return fail("ADR_APPROVAL_USAGE npm run adr:version -- <ADR 文件>");
    const version = decisionVersion(readFileSync(path.resolve(file), "utf8"));
    if (version === null) return fail(`ADR_APPROVAL_NO_DECISION ${file} 没有“## 决定”一节`);
    console.log(version);
    return 0;
  }
  if (command === "approve") {
    if (!file)
      return fail(
        'ADR_APPROVAL_USAGE npm run adr:approve -- <ADR 文件> --version <卡上的版本> --card <卡编号> --at <UTC 时间> --choice "<选项原文>"',
      );
    const absolute = path.resolve(file);
    const result = approveAdr(readFileSync(absolute, "utf8"), {
      version: option(args, "version"),
      card: option(args, "card"),
      at: option(args, "at"),
      choice: option(args, "choice"),
    });
    if (result.error) return fail(result.error);
    writeFileSync(absolute, result.text);
    console.log(`ADR_APPROVAL_RECORDED ${file} version=${option(args, "version")}`);
    return 0;
  }
  if (command === "check") {
    const { errors, notes, checked, added } = checkAdrApprovals({ root });
    for (const note of notes) console.log(`ADR_APPROVAL_NOTE ${note}`);
    if (errors.length > 0) {
      for (const error of errors) console.error(error);
      return 1;
    }
    console.log(`ADR_APPROVAL_PASSED adrs=${checked} added=${added ?? 0}`);
    return 0;
  }
  return fail("ADR_APPROVAL_USAGE adr-approval.mjs version|approve|check");
}

function fail(message) {
  console.error(message);
  return 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  process.exitCode = main(process.argv.slice(2));
