import { randomInt } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import {
  checkIncidentGates,
  INCIDENT_DIRECTORY,
  readIncidentsAt,
} from "./check-incident-gates.mjs";

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const ALPHABET = "abcdefghijklmnopqrstuvwxyz0123456789";
const SUFFIX_LENGTH = 4;
const JST_OFFSET_MS = 9 * 60 * 60 * 1000;
const ATTEMPTS = 100;

export function jstDate(now = new Date()) {
  return new Date(now.getTime() + JST_OFFSET_MS).toISOString().slice(0, 10);
}

export function nextIncidentId(existing, { now = new Date(), pick = randomInt } = {}) {
  const stamp = jstDate(now).slice(2).replaceAll("-", "");
  for (let attempt = 0; attempt < ATTEMPTS; attempt += 1) {
    const suffix = Array.from({ length: SUFFIX_LENGTH }, () => ALPHABET[pick(ALPHABET.length)]);
    const id = `I-${stamp}-${suffix.join("")}`;
    if (!existing.has(id)) return id;
  }
  throw new Error("INCIDENT_NEW_NO_FREE_ID");
}

const FILE_HEADER =
  "| 编号 | 日期 | 现象 | 根因 | 次数 | 门槛（文件或命令） | 状态 |\n| --- | --- | --- | --- | --- | --- | --- |";

function idsOnMain(root) {
  try {
    return readIncidentsAt(root, "origin/main").incidents.map((incident) => incident.id);
  } catch {
    return [];
  }
}

export function addIncident(symptom, { root = repositoryRoot, now = new Date(), pick } = {}) {
  const text = (symptom ?? "").trim();
  if (!text || /[|\n]/.test(text)) throw new Error("INCIDENT_NEW_SYMPTOM_INVALID");
  const existing = new Set([
    ...checkIncidentGates({ root }).incidents.map(({ id }) => id),
    ...idsOnMain(root),
  ]);
  const id = nextIncidentId(existing, { now, pick });
  const row = `| ${id} | ${jstDate(now)} | ${text} | 待查 | 1 | 待定 | 缺门槛 |`;
  const directory = path.join(root, INCIDENT_DIRECTORY);
  mkdirSync(directory, { recursive: true });
  writeFileSync(path.join(directory, `${id}.md`), `${FILE_HEADER}\n${row}\n`);
  return id;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const symptom = process.argv.slice(2).join(" ");
  try {
    process.stdout.write(`${addIncident(symptom)}\n`);
  } catch (error) {
    process.stderr.write(
      `${error.message}\nUsage: npm run incident:new -- <一句话现象，不含 | 和换行>\n`,
    );
    process.exit(2);
  }
}
