import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");

const CHEVRON = /chevron:\s*true|\.chevronRight\b|\bRowChevron\(/u;
const PRESENTERS = /\.(?:sheet|fullScreenCover|popover)\(\s*(?:isPresented|item):\s*\$(\w+)/gu;

function swiftFiles(directory, found = []) {
  for (const name of readdirSync(directory)) {
    const full = path.join(directory, name);
    if (statSync(full).isDirectory()) swiftFiles(full, found);
    else if (name.endsWith(".swift")) found.push(full);
  }
  return found;
}

function matching(source, openIndex) {
  const open = source[openIndex];
  const close = open === "{" ? "}" : ")";
  let depth = 0;
  for (let index = openIndex; index < source.length; index += 1) {
    if (source[index] === open) depth += 1;
    else if (source[index] === close) {
      depth -= 1;
      if (depth === 0) return index;
    }
  }
  return -1;
}

function nextNonSpace(source, from) {
  let index = from;
  while (index < source.length && /\s/u.test(source[index])) index += 1;
  return index;
}

export function buttonParts(source, start) {
  let cursor = nextNonSpace(source, start + "Button".length);
  let action = "";
  if (source[cursor] === "(") {
    const end = matching(source, cursor);
    if (end < 0) return null;
    action = source.slice(cursor, end + 1);
    cursor = nextNonSpace(source, end + 1);
  }
  if (source[cursor] !== "{") return null;
  const bodyEnd = matching(source, cursor);
  if (bodyEnd < 0) return null;
  const body = source.slice(cursor, bodyEnd + 1);
  const afterBody = nextNonSpace(source, bodyEnd + 1);
  if (source.startsWith("label:", afterBody)) {
    const labelOpen = nextNonSpace(source, afterBody + "label:".length);
    if (source[labelOpen] !== "{") return null;
    const labelEnd = matching(source, labelOpen);
    if (labelEnd < 0) return null;
    return { action: action + body, label: source.slice(labelOpen, labelEnd + 1) };
  }
  return { action, label: body };
}

export function findChevronRowsOpeningModals(source, file) {
  const problems = [];
  const states = new Set([...source.matchAll(PRESENTERS)].map((match) => match[1]));
  if (states.size === 0) return problems;
  for (const match of source.matchAll(/\bButton\b/gu)) {
    const parts = buttonParts(source, match.index);
    if (!parts || !CHEVRON.test(parts.label)) continue;
    for (const state of states) {
      if (new RegExp(`\\b${state}\\s*(?:=|\\.toggle\\b)`, "u").test(parts.action)) {
        const line = source.slice(0, match.index).split("\n").length;
        problems.push(`CHEVRON_ROW_OPENS_MODAL ${file}:${line} ${state}`);
      }
    }
  }
  return problems;
}

export function checkChevronRows(root = repositoryRoot) {
  const sources = path.join(root, "clients/apple/Sources/HimawariManage");
  return swiftFiles(sources).flatMap((file) =>
    findChevronRowsOpeningModals(
      readFileSync(file, "utf8"),
      path.relative(root, file).split(path.sep).join("/"),
    ),
  );
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const problems = checkChevronRows();
  if (problems.length > 0) {
    console.error(problems.join("\n"));
    console.error(
      "带 chevron（右箭头）的行表示往下一层走，必须 push 进同一个 NavigationStack；弹 sheet 的行是动作，不要放 chevron。",
    );
    process.exit(1);
  }
}
