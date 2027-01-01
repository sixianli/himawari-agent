import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const INCIDENT_LIST = "docs/incidents-and-gates.md";
export const INCIDENT_DIRECTORY = "docs/incidents";
export const INCIDENT_STATES = Object.freeze(["已落门槛", "缺门槛", "等 Andy", "仓库外"]);
const HARD_GATE_STATES = new Set(["已落门槛", "等 Andy", "仓库外"]);
const OPEN_STATES = new Set(INCIDENT_STATES.filter((state) => state !== "已落门槛"));
const SHORT_SYMPTOM_LENGTH = 80;
const COLUMNS = ["编号", "日期", "现象", "根因", "次数", "门槛（文件或命令）", "状态"];
const ROW_IN_LIST = /^[ \t]*\|[ \t]*(I-[^|\s]+)[ \t]*\|/gm;
const REPOSITORY_PATH = /`((?:\.?[A-Za-z0-9_-][A-Za-z0-9_.-]*\/)+[A-Za-z0-9_.-]+)`/g;
export const REPEAT_LIMIT = 2;
export const RULE_FILE = "scripts/check-incident-gates.mjs";
export const RULE_MARK = "INCIDENT_TRAILER_MISSING";
export const PREMISE_MARK = "INCIDENT_PREMISE_MISSING";
export const HAND_PICKED_MARK = "INCIDENT_ID_HAND_PICKED";
export const INCIDENT_ID_SOURCE = "I-(?:\\d{6}-[a-z0-9]{4}|\\d{2,})";
export const INCIDENT_ID = new RegExp(`^${INCIDENT_ID_SOURCE}$`);
export const GENERATED_INCIDENT_ID = /^I-\d{6}-[a-z0-9]{4}$/;
const RENUMBER_VALUE = new RegExp(
  `^([0-9a-f]{7,40}) (${INCIDENT_ID_SOURCE}) (${INCIDENT_ID_SOURCE})$`,
);
const INCIDENT_LINE = /^Incident:[ \t]*(.*?)[ \t]*$/gm;
const FOLLOW_UP_LINE = /^Incident-follow-up:[ \t]*(.*?)[ \t]*$/gm;
const RENUMBER_LINE = /^Incident-renumbered:[ \t]*(.*?)[ \t]*$/gm;

const PREMISE_LINE = /^Premise:[ \t]*\S/m;
const AMEND_LINE = /^Incident-amend:[ \t]*(.*?)[ \t]*$/gm;
const AMEND_VALUE =
  /^([0-9a-f]{7,40})[ \t]+((?:Incident|Incident-follow-up|Incident-run|Premise):.*)$/;
const REPLACED_LINE = /^(?:Incident|Incident-follow-up):/;
const RUN_CLAIM_LINE = /^Incident-run:/;
const CLAIM_LINE = /^Incident-run:[ \t]*(.*?)[ \t]*$/gm;
const RUN_ID = /^\d+$/;
const GITHUB_COMMITTER = "noreply@github.com";
const TEST_FILE = /(^|\/)test_[^/]+\.py$|\.test\.[cm]?[jt]sx?$|Tests\.swift$/;
const RUNNER_FILES = ["package.json"];
const RUNNER_DIRECTORIES = ["scripts/git-hooks", ".github/workflows"];

function cells(line) {
  return line
    .trim()
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split("|")
    .map((cell) => cell.trim());
}

export function readIncidents(text) {
  const lines = text.split("\n");
  const header = lines.findIndex((line) => line.startsWith("| 编号 |"));
  if (header < 0) return { incidents: [], errors: ["INCIDENT_TABLE_MISSING"] };
  const errors = [];
  if (cells(lines[header]).join("|") !== COLUMNS.join("|"))
    errors.push(`INCIDENT_TABLE_COLUMNS_CHANGED expected ${COLUMNS.join(" | ")}`);
  const incidents = [];
  let end = header + 2;
  for (; end < lines.length && lines[end].trimStart().startsWith("|"); end += 1) {
    const [id, date, symptom, cause, count, gate, state] = cells(lines[end]);
    incidents.push({ id, date, symptom, cause, count, gate, state });
  }
  for (const line of [...lines.slice(0, header), ...lines.slice(end)])
    if (/^\s*\|\s*I-\d/.test(line)) errors.push(`INCIDENT_ROW_OUTSIDE_TABLE ${cells(line)[0]}`);
  return { incidents, errors };
}

export function readIncidentFile(name, text) {
  const { incidents, errors } = readIncidents(text);
  const expected = name.replace(/\.md$/, "");
  const found = [...errors.map((error) => `INCIDENT_FILE_INVALID ${name} ${error}`)];
  if (incidents.length !== 1) found.push(`INCIDENT_FILE_INVALID ${name} one incident per file`);
  else if (incidents[0].id !== expected)
    found.push(`INCIDENT_FILE_INVALID ${name} the file name must be the incident id`);
  return { incidents, errors: found };
}

function rowsInList(text) {
  return [...text.matchAll(ROW_IN_LIST)].map(
    ([, id]) =>
      `INCIDENT_ROW_IN_LIST ${id} 事故一件一个文件，把这一行搬进 ${INCIDENT_DIRECTORY}/${id}.md`,
  );
}

function combineIncidents(files, table = { incidents: [], errors: [] }) {
  const incidents = [...table.incidents];
  const errors = [...table.errors];
  for (const { name, text } of files) {
    const read = readIncidentFile(name, text);
    incidents.push(...read.incidents);
    errors.push(...read.errors);
  }
  return { incidents, errors };
}

const gitObjects = new Map();

function readObjects(root, objects) {
  const missing = [...new Set(objects)].filter((object) => !gitObjects.has(object));
  if (missing.length > 0) {
    const answer = execFileSync("git", ["cat-file", "--batch"], {
      cwd: root,
      input: `${missing.join("\n")}\n`,
      stdio: ["pipe", "pipe", "pipe"],
      maxBuffer: 1024 * 1024 * 1024,
    });
    let at = 0;
    for (const object of missing) {
      const lineEnd = answer.indexOf(10, at);
      const [found, , size] = answer.toString("utf8", at, lineEnd).split(" ");
      if (found !== object || size === undefined)
        throw new Error(`INCIDENT_BLOB_UNREADABLE ${object}`);
      const end = lineEnd + 1 + Number(size);
      gitObjects.set(object, Buffer.from(answer.subarray(lineEnd + 1, end)));
      at = end + 1;
    }
  }
  return objects.map((object) => gitObjects.get(object));
}

function resolveObjects(root, names) {
  if (names.length === 0) return [];
  return execFileSync("git", ["cat-file", "--batch-check=%(objectname) %(objecttype)"], {
    cwd: root,
    encoding: "utf8",
    input: `${names.join("\n")}\n`,
    stdio: ["pipe", "pipe", "pipe"],
    maxBuffer: 256 * 1024 * 1024,
  })
    .trimEnd()
    .split("\n")
    .map((line) => /^([0-9a-f]{40,64}) (blob|tree)$/.exec(line))
    .map((found) => (found ? { object: found[1], type: found[2] } : null));
}

function treeEntries(tree) {
  const idBytes = 20;
  const entries = [];
  for (let at = 0; at < tree.length; ) {
    const space = tree.indexOf(32, at);
    const nameEnd = tree.indexOf(0, space);
    entries.push({
      directory: tree.toString("utf8", at, space) === "40000",
      name: tree.toString("utf8", space + 1, nameEnd),
      object: tree.toString("hex", nameEnd + 1, nameEnd + 1 + idBytes),
    });
    at = nameEnd + 1 + idBytes;
  }
  return entries;
}

function tableBeforeTheSplit(text) {
  return rowsInList(text).length > 0 ? readIncidents(text) : undefined;
}

export function readIncidentsAtEach(root, refs) {
  const found = resolveObjects(
    root,
    refs.flatMap((ref) => [`${ref}:${INCIDENT_LIST}`, `${ref}:${INCIDENT_DIRECTORY}`]),
  );
  const lists = refs.map((_, index) => found[index * 2]?.object);
  const directories = refs.map((_, index) =>
    found[index * 2 + 1]?.type === "tree" ? found[index * 2 + 1].object : undefined,
  );
  readObjects(root, directories.filter(Boolean));
  const trees = new Map(
    [...new Set(directories.filter(Boolean))].map((object) => [
      object,
      treeEntries(gitObjects.get(object)).filter(
        ({ directory, name }) => !directory && name.endsWith(".md"),
      ),
    ]),
  );
  readObjects(root, [
    ...lists.filter(Boolean),
    ...[...trees.values()].flat().map(({ object }) => object),
  ]);
  const text = (object) => gitObjects.get(object).toString("utf8");
  return refs.map((_, index) =>
    lists[index]
      ? combineIncidents(
          (trees.get(directories[index]) ?? []).map(({ name, object }) => ({
            name,
            text: text(object),
          })),
          tableBeforeTheSplit(text(lists[index])),
        )
      : null,
  );
}

export function readIncidentsAt(root, ref) {
  const [read] = readIncidentsAtEach(root, [ref]);
  if (!read) throw new Error(`INCIDENT_LIST_MISSING ${ref}`);
  return read;
}

function readIncidentFiles(root) {
  const directory = path.join(root, INCIDENT_DIRECTORY);
  if (!existsSync(directory)) return [];
  return readdirSync(directory, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(".md"))
    .sort((left, right) => (left.name < right.name ? -1 : 1))
    .map((entry) => ({
      name: entry.name,
      text: readFileSync(path.join(directory, entry.name), "utf8"),
    }));
}

export function checkIncidentGates({ root = repositoryRoot } = {}) {
  const file = path.join(root, INCIDENT_LIST);
  if (!existsSync(file))
    return { incidents: [], errors: [`INCIDENT_LIST_MISSING ${INCIDENT_LIST}`] };
  let text;
  let files;
  try {
    text = readFileSync(file, "utf8");
    files = readIncidentFiles(root);
  } catch {
    return { incidents: [], errors: [`INCIDENT_LIST_UNREADABLE ${INCIDENT_LIST}`] };
  }
  const { incidents, errors } = combineIncidents(files);
  errors.unshift(...rowsInList(text));
  const runners = runnerText(root);
  for (const incident of incidents) {
    const where = incident.id || "(no id)";
    if (!INCIDENT_ID.test(incident.id ?? "")) errors.push(`INCIDENT_ID_INVALID ${where}`);
    if (!/^\d{4}-\d{2}-\d{2}/.test(incident.date ?? ""))
      errors.push(`INCIDENT_DATE_INVALID ${where}`);
    for (const [name, value] of [
      ["symptom", incident.symptom],
      ["cause", incident.cause],
      ["gate", incident.gate],
    ])
      if (!value) errors.push(`INCIDENT_FIELD_EMPTY ${where} ${name}`);
    const count = Number.parseInt(incident.count ?? "", 10);
    if (!Number.isSafeInteger(count) || count < 1) errors.push(`INCIDENT_COUNT_INVALID ${where}`);
    if (!INCIDENT_STATES.includes(incident.state))
      errors.push(`INCIDENT_STATE_INVALID ${where} ${incident.state}`);
    if (count >= REPEAT_LIMIT && !HARD_GATE_STATES.has(incident.state))
      errors.push(`INCIDENT_REPEAT_WITHOUT_HARD_GATE ${where} count=${count}`);
    const paths = [...(incident.gate ?? "").matchAll(REPOSITORY_PATH)].map((match) => match[1]);
    if (incident.state === "已落门槛" && paths.length === 0)
      errors.push(`INCIDENT_GATE_NOT_NAMED ${where}`);
    for (const relative of paths)
      if (!existsSync(path.join(root, relative)))
        errors.push(`INCIDENT_GATE_PATH_MISSING ${where} ${relative}`);
    if (
      count >= REPEAT_LIMIT &&
      incident.state === "已落门槛" &&
      paths.length > 0 &&
      !paths.some((relative) => runsAutomatically(relative, runners))
    )
      errors.push(`INCIDENT_GATE_NOT_AUTOMATIC ${where}`);
  }
  if (incidents.length === 0) errors.push(`INCIDENT_FILES_MISSING ${INCIDENT_DIRECTORY}`);
  return { incidents, errors };
}

function runnerText(root) {
  const texts = [];
  for (const file of RUNNER_FILES) {
    const full = path.join(root, file);
    if (existsSync(full)) texts.push(readFileSync(full, "utf8"));
  }
  for (const directory of RUNNER_DIRECTORIES) {
    const full = path.join(root, directory);
    if (!existsSync(full)) continue;
    for (const entry of readdirSync(full, { withFileTypes: true }))
      if (entry.isFile()) texts.push(readFileSync(path.join(full, entry.name), "utf8"));
  }
  return texts.join("\n");
}

function runsAutomatically(relative, runners) {
  return TEST_FILE.test(relative) || runners.includes(relative);
}

export function runsAutomaticallyIn(root, relative) {
  return existsSync(path.join(root, relative)) && runsAutomatically(relative, runnerText(root));
}

export function readCommitIncidents(message) {
  const text = message
    .split("\n")
    .filter((line) => !line.startsWith("#"))
    .join("\n");
  const values = [...text.matchAll(INCIDENT_LINE)].map((match) => match[1]);
  const followUps = [...text.matchAll(FOLLOW_UP_LINE)].map((match) => match[1]);
  const renumberLines = [...text.matchAll(RENUMBER_LINE)].map((match) => match[1]);
  const renumbered = renumberLines
    .map((value) => RENUMBER_VALUE.exec(value))
    .filter(Boolean)
    .map(([, commit, from, to]) => ({ commit, from, to }));
  const invalid = [
    ...values.filter((value) => value !== "none" && !INCIDENT_ID.test(value)),
    ...followUps.filter((value) => !INCIDENT_ID.test(value)),
    ...renumberLines.filter((value) => !RENUMBER_VALUE.test(value)),
    ...readAmendments(text).invalid,
  ];
  return {
    premise: PREMISE_LINE.test(text),
    declared: values.length + followUps.length > 0,
    occurrences: [...new Set(values.filter((value) => INCIDENT_ID.test(value)))],
    followUps: [...new Set(followUps.filter((value) => INCIDENT_ID.test(value)))],
    renumbered,
    invalid,
  };
}

export function readRunClaims(message) {
  const claims = [];
  const invalid = [];
  for (const match of message.matchAll(CLAIM_LINE)) {
    const words = match[1].split(/[\s,]+/).filter(Boolean);
    const incident = words.at(-1);
    const runs = words.slice(0, -1);
    if (
      !INCIDENT_ID.test(incident ?? "") ||
      runs.length === 0 ||
      !runs.every((run) => RUN_ID.test(run))
    )
      invalid.push(match[1]);
    else for (const run of runs) claims.push({ run, incident });
  }
  return { claims, invalid };
}

export function readAmendments(message) {
  const amendments = [];
  const invalid = [];
  for (const match of message.matchAll(AMEND_LINE)) {
    const found = AMEND_VALUE.exec(match[1]);
    if (!found) invalid.push(`Incident-amend: ${match[1]}`);
    else amendments.push({ target: found[1], line: found[2] });
  }
  return { amendments, invalid };
}

export function amendedMessage(message, lines) {
  if (lines.length === 0) return message;
  const replaced = [REPLACED_LINE, RUN_CLAIM_LINE].filter((pattern) =>
    lines.some((line) => pattern.test(line)),
  );
  const kept = message
    .split("\n")
    .filter((line) => !replaced.some((pattern) => pattern.test(line)))
    .join("\n");
  return `${kept}\n${lines.join("\n")}\n`;
}

function repeatsWithoutPremise(occurrences, premise, counts) {
  if (premise) return [];
  return occurrences.filter((id) => Number.parseInt(counts.get(id) ?? "", 10) >= REPEAT_LIMIT);
}

export function checkCommitMessage(message, counts) {
  const { declared, occurrences, followUps, renumbered, invalid, premise } =
    readCommitIncidents(message);
  const errors = [];
  if (!declared) errors.push(`${RULE_MARK} commit-msg`);
  for (const value of invalid) errors.push(`INCIDENT_TRAILER_INVALID commit-msg ${value}`);
  for (const value of readRunClaims(message).invalid)
    errors.push(
      `INCIDENT_RUN_CLAIM_INVALID commit-msg ${value}; write Incident-run: <run> <incident>`,
    );
  for (const id of [...occurrences, ...followUps, ...renumbered.map(({ to }) => to)])
    if (!counts.has(id)) errors.push(`INCIDENT_TRAILER_UNKNOWN commit-msg ${id}`);
  for (const id of repeatsWithoutPremise(occurrences, premise, counts))
    errors.push(`${PREMISE_MARK} commit-msg ${id}`);
  return errors;
}

function git(root, args) {
  return execFileSync("git", args, {
    cwd: root,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: 256 * 1024 * 1024,
  });
}

function ruleActivation(root, mark) {
  const found = git(root, ["log", "--reverse", "--format=%H", "-S", mark, "HEAD", "--", RULE_FILE])
    .split("\n")
    .filter(Boolean);
  return found[0] ?? "";
}

function requiredCommits(root, activation) {
  if (!activation) return new Set();
  return new Set(
    git(root, ["rev-list", "--no-merges", "--ancestry-path", `${activation}..HEAD`])
      .split("\n")
      .filter(Boolean)
      .concat(activation),
  );
}

const countsOf = (read) =>
  new Map((read?.incidents ?? []).map((incident) => [incident.id, incident.count]));

function commitsAddingRows(root, ids) {
  const adding = new Map(ids.map((id) => [id, new Set()]));
  if (ids.length === 0) return adding;
  const row = `\\| (${ids.join("|")}) \\|`;
  const history = git(root, [
    "log",
    "-m",
    "-p",
    "-U0",
    "--no-color",
    "--no-ext-diff",
    "--no-textconv",
    "--no-renames",
    "--format=%x1e%H",
    "--extended-regexp",
    "-G",
    row,
    "HEAD",
    "--",
    INCIDENT_LIST,
    INCIDENT_DIRECTORY,
  ]);
  for (const record of history.split("\x1e").slice(1)) {
    const commit = record.slice(0, record.indexOf("\n"));
    for (const file of record.split(/^diff --git /m).slice(1)) {
      const balance = new Map();
      for (const line of file.split("\n")) {
        const sign = line[0] === "+" ? 1 : line[0] === "-" ? -1 : 0;
        if (sign === 0) continue;
        for (const [, id] of line.matchAll(new RegExp(`\\| (${ids.join("|")}) (?=\\|)`, "g")))
          balance.set(id, (balance.get(id) ?? 0) + sign);
      }
      for (const [id, change] of balance) if (change !== 0) adding.get(id).add(commit);
    }
  }
  return adding;
}

export function handPickedIds({ root = repositoryRoot, incidents } = {}) {
  const activation = ruleActivation(root, HAND_PICKED_MARK);
  if (!activation) return [];
  const legacy = countsOf(readIncidentsAtEach(root, [activation])[0]);
  const handPicked = incidents
    .map(({ id }) => id)
    .filter((id) => id && !GENERATED_INCIDENT_ID.test(id) && !legacy.has(id));
  const errors = [];
  const adding = commitsAddingRows(root, handPicked);
  const later = new Set(
    git(root, ["rev-list", "--ancestry-path", `${activation}..HEAD`])
      .split("\n")
      .filter(Boolean)
      .concat(activation),
  );
  for (const id of handPicked) {
    if ([...adding.get(id)].some((commit) => !later.has(commit))) continue;
    errors.push(
      `${HAND_PICKED_MARK} ${id} new incidents take an id from npm run incident:new -- <现象>, so two threads never pick the same number`,
    );
  }
  return errors;
}

export function checkIncidentHistory({ root = repositoryRoot, incidents } = {}) {
  const errors = [];
  try {
    if (git(root, ["rev-parse", "--is-shallow-repository"]).trim() === "true")
      return [
        "INCIDENT_HISTORY_SHALLOW the clone is shallow, so repeat counts cannot be read; run git fetch --unshallow origin",
      ];
  } catch {
    return ["INCIDENT_HISTORY_UNAVAILABLE not a git checkout, so repeat counts cannot be read"];
  }
  const table = new Map(
    incidents.map((incident) => [incident.id, Number.parseInt(incident.count ?? "", 10)]),
  );
  errors.push(...handPickedIds({ root, incidents }));
  const required = requiredCommits(root, ruleActivation(root, RULE_MARK));
  const premiseRequired = requiredCommits(root, ruleActivation(root, PREMISE_MARK));
  const log = git(root, ["log", "--no-merges", "--format=%H%x00%ce%x00%B%x1e", "HEAD"]);
  const records = log
    .split("\x1e")
    .map((record) => record.replace(/^\n/, "").split("\0"))
    .filter(([sha, , message]) => sha && message !== undefined);
  const amended = new Map();
  for (const [sha, committer, message] of records)
    for (const { target, line } of readAmendments(message).amendments) {
      const matches = records.filter(([candidate]) => candidate.startsWith(target));
      if (matches.length === 0 && committer === GITHUB_COMMITTER) continue;
      if (matches.length !== 1) {
        errors.push(
          `INCIDENT_AMEND_TARGET_${matches.length === 0 ? "UNKNOWN" : "AMBIGUOUS"} ${sha.slice(0, 12)} ${target}`,
        );
        continue;
      }
      const full = matches[0][0];
      amended.set(full, [...(amended.get(full) ?? []), line]);
    }
  const counted = [];
  const renumberings = [];
  const commits = records.map(([sha, committer, original]) => ({
    sha,
    committer,
    read: readCommitIncidents(amendedMessage(original, amended.get(sha) ?? [])),
  }));
  const owesPremise = ({ sha, committer, read }) =>
    premiseRequired.has(sha) &&
    committer !== GITHUB_COMMITTER &&
    read.occurrences.length > 0 &&
    !read.premise;
  const owing = commits.filter(owesPremise).map(({ sha }) => sha);
  const listsAt = new Map(
    readIncidentsAtEach(root, owing).map((read, index) => [owing[index], countsOf(read)]),
  );
  for (const { sha, committer, read } of commits) {
    const short = sha.slice(0, 12);
    const { declared, occurrences, followUps, renumbered, invalid, premise } = read;
    if (required.has(sha) && committer !== GITHUB_COMMITTER) {
      if (!declared) errors.push(`${RULE_MARK} ${short}`);
      for (const value of invalid) errors.push(`INCIDENT_TRAILER_INVALID ${short} ${value}`);
    }
    if (listsAt.has(sha))
      for (const id of repeatsWithoutPremise(occurrences, premise, listsAt.get(sha)))
        errors.push(`${PREMISE_MARK} ${short} ${id}`);
    for (const id of [...occurrences, ...followUps, ...renumbered.map(({ to }) => to)])
      if (!table.has(id)) errors.push(`INCIDENT_TRAILER_UNKNOWN ${short} ${id}`);
    for (const id of occurrences) counted.push({ sha, short, id });
    for (const renumbering of renumbered) renumberings.push({ ...renumbering, by: short });
  }
  for (const { commit, from, to, by } of renumberings.reverse()) {
    const target = counted.find((entry) => entry.sha.startsWith(commit) && entry.id === from);
    if (target) target.id = to;
    else errors.push(`INCIDENT_RENUMBER_UNMATCHED ${by} ${commit} ${from}`);
  }
  const seen = new Map();
  for (const { short, id } of counted) seen.set(id, [...(seen.get(id) ?? []), short]);
  for (const [id, commits] of [...seen].sort(([a], [b]) => a.localeCompare(b))) {
    const count = table.get(id);
    if (Number.isSafeInteger(count) && count < commits.length)
      errors.push(
        `INCIDENT_COUNT_BELOW_HISTORY ${id} table=${count} commits=${commits.length} ${commits.join(",")}`,
      );
  }
  return errors;
}

function firstSentence(text) {
  const end = text.search(/[。！？]/);
  const characters = Array.from(end < 0 ? text : text.slice(0, end + 1));
  return characters.length > SHORT_SYMPTOM_LENGTH
    ? `${characters.slice(0, SHORT_SYMPTOM_LENGTH).join("")}…`
    : characters.join("");
}

export function openIncidentLines(incidents) {
  return incidents
    .filter((incident) => OPEN_STATES.has(incident.state))
    .map(
      (incident) =>
        `${incident.id} | ${incident.state} | ${incident.date} | ${firstSentence(incident.symptom ?? "")}`,
    );
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const argumentsGiven = process.argv.slice(2);
  if (argumentsGiven[0] === "--commit-msg" && argumentsGiven.length === 2) {
    let merging = false;
    try {
      merging = existsSync(git(repositoryRoot, ["rev-parse", "--git-path", "MERGE_HEAD"]).trim());
    } catch {}
    if (!merging) {
      const { incidents, errors: listErrors } = checkIncidentGates();
      const counts = new Map(incidents.map((incident) => [incident.id, incident.count]));
      let picked = [];
      try {
        picked = handPickedIds({ incidents });
      } catch {}
      const message = readFileSync(argumentsGiven[1], "utf8");
      const unresolved = readAmendments(message).amendments.filter(({ target }) => {
        try {
          git(repositoryRoot, ["rev-parse", "--verify", "--quiet", `${target}^{commit}`]);
          return false;
        } catch {
          return true;
        }
      });
      const errors = [
        ...listErrors,
        ...picked,
        ...unresolved.map(({ target }) => `INCIDENT_AMEND_TARGET_UNKNOWN commit-msg ${target}`),
        ...checkCommitMessage(message, counts),
      ];
      for (const error of errors) process.stderr.write(`${error}\n`);
      if (errors.length > 0) {
        process.stderr.write(
          "INCIDENT_TRAILER_HELP every commit needs a line `Incident: I-<n>` (this commit fixes one more occurrence of that incident), `Incident-follow-up: I-<n>` (more work on an occurrence already counted) or `Incident: none`; a commit that fixes the second or a later occurrence of an incident also needs a line `Premise: <the assumption that turned out wrong>`; a line missed or wrong in a pushed commit is fixed by a later commit with `Incident-amend: <sha> <the line>`, not by rewriting history; see .claude/rules/incident-gates.md\n",
        );
        process.exit(1);
      }
    }
    process.exit(0);
  }
  const unknown = argumentsGiven.filter((argument) => argument !== "--open");
  if (unknown.length > 0) {
    process.stderr.write(`INCIDENT_ARGUMENT_UNKNOWN ${unknown.join(" ")}\n`);
    process.exit(2);
  }
  const { incidents, errors } = checkIncidentGates();
  if (!process.argv.includes("--open") && errors.length === 0)
    errors.push(...checkIncidentHistory({ incidents }));
  for (const error of errors) process.stderr.write(`${error}\n`);
  if (process.argv.includes("--open") && errors.length > 0) {
    process.stdout.write(`INCIDENT_OPEN unavailable errors=${errors.length}\n`);
  } else if (process.argv.includes("--open")) {
    const lines = openIncidentLines(incidents);
    for (const line of lines) process.stdout.write(`${line}\n`);
    process.stdout.write(`INCIDENT_OPEN count=${lines.length} total=${incidents.length}\n`);
  }
  process.stdout.write(
    `INCIDENT_GATES ${errors.length === 0 ? "passed" : "failed"} incidents=${incidents.length} errors=${errors.length}\n`,
  );
  process.exitCode = errors.length === 0 ? 0 : 1;
}
