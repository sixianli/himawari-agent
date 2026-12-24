import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import {
  installClaude,
  JUDGE_FILES,
  judgeReadiness,
  judgeTwice,
  materialsSha256,
  PASSPORT_FILE,
  packetText,
} from "./integrity-judge.mjs";

export const STATUS_CONTEXT = "eval-integrity";
export const APPROVAL_COMMAND = "/eval-ok";
export const COMMENT_MARKER = "<!-- eval-integrity:";
export const VERDICT_MARKER = "<!-- eval-integrity-verdict:";
const INVALID_MARKER = "<!-- eval-integrity-invalid:";
export const RED_LIMIT = 3;
export const INVALID_LIMIT = 2;
export const SELF_FILES = [
  "scripts/evals/integrity.mjs",
  ...JUDGE_FILES,
  "scripts/evals/integrity-exam.mjs",
  PASSPORT_FILE,
  ".github/workflows/eval-integrity.yml",
];
const RULESET_FILE = "scripts/delivery-mode/github-ruleset.sh";
const PROMPT_MANIFEST = "packages/prompt-catalog/prompt-manifest.json";
const PRODUCT_AREAS = ["apps/", "packages/"];
const EVAL_AREAS = ["evals/", "scripts/", "test/"];
const BUDGET_FILE = "evals/budget.json";
const EVALS = "evals/";
const BOT_LOGIN = "github-actions[bot]";
const KNOWN_FIELDS = new Set([
  "schema",
  "title",
  "features",
  "set",
  "cost",
  "judge",
  "questions",
  "watch",
  "prompts",
  "weekly",
  "run",
  "manual",
  "judges",
  "gate",
]);
const IGNORED_FIELDS = new Set(["schema", "title", "cost", "manual"]);

export const NETWORK_RETRY_WAITS_MS = [5000, 10000, 20000];
const GIT_UNREACHABLE =
  /unable to access '|early EOF|RPC failed|Could not resolve host|Connection timed out|SSL connection timeout/u;
const sleepSync = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

function git(root, args, { allowFail = false, sleep = sleepSync } = {}) {
  const once = () =>
    spawnSync("git", args, {
      cwd: root,
      encoding: "utf8",
      maxBuffer: 256 * 1024 * 1024,
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
    });
  let result = once();
  for (const ms of args[0] === "fetch" ? NETWORK_RETRY_WAITS_MS : []) {
    if (result.status === 0 || !GIT_UNREACHABLE.test(String(result.stderr))) break;
    sleep(ms);
    result = once();
  }
  if (result.status !== 0) {
    if (allowFail) return null;
    throw new Error(`git ${args.join(" ")} failed: ${result.stderr}`);
  }
  return result.stdout;
}

export function fetchPullHead(root, number, { sleep = sleepSync } = {}) {
  git(
    root,
    ["fetch", "--no-tags", "origin", `+refs/pull/${number}/head:refs/eval-integrity/head`],
    {
      sleep,
    },
  );
  return git(root, ["rev-parse", "refs/eval-integrity/head"]).trim();
}

function readBlobs(root, ref, files) {
  const result = spawnSync("git", ["cat-file", "--batch"], {
    cwd: root,
    input: files.map((file) => `${ref}:${file}\n`).join(""),
    maxBuffer: 256 * 1024 * 1024,
  });
  if (result.status !== 0) throw new Error(`git cat-file failed: ${result.stderr}`);
  const texts = new Map();
  let at = 0;
  for (const file of files) {
    const end = result.stdout.indexOf(10, at);
    const size = Number(result.stdout.subarray(at, end).toString("utf8").split(" ").at(-1));
    if (!Number.isInteger(size)) throw new Error(`git cat-file 读不到 ${ref}:${file}`);
    texts.set(file, result.stdout.subarray(end + 1, end + 1 + size).toString("utf8"));
    at = end + 1 + size + 1;
  }
  return texts;
}

export function gitTree(root, ref) {
  const files = git(root, ["ls-tree", "-r", "-z", "--name-only", ref]).split("\0").filter(Boolean);
  const set = new Set(files);
  const contents = new Map();
  const preload = (wanted) => {
    const missing = [...new Set(wanted)].filter((file) => set.has(file) && !contents.has(file));
    for (const [file, text] of readBlobs(root, ref, missing)) contents.set(file, text);
  };
  return {
    files,
    has: (file) => set.has(file),
    preload,
    read: (file) => {
      if (!set.has(file)) return null;
      if (!contents.has(file)) preload([file]);
      return contents.get(file);
    },
    productMentions: (words) =>
      new Set(
        words.length === 0
          ? []
          : (
              git(
                root,
                [
                  "grep",
                  "-h",
                  "-o",
                  "-w",
                  "-F",
                  ...words.flatMap((word) => ["-e", word]),
                  ref,
                  "--",
                  ...PRODUCT_AREAS,
                ],
                { allowFail: true },
              ) ?? ""
            )
              .split("\n")
              .filter(Boolean),
      ),
  };
}

function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value !== null && typeof value === "object")
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`)
      .join(",")}}`;
  return JSON.stringify(value);
}

export function questionSha256(question) {
  return createHash("sha256").update(canonical(question)).digest("hex");
}

function parseJson(text) {
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch {
    return { ok: false };
  }
}

function parseQuestionFile(text, file) {
  if (file.endsWith(".jsonl")) {
    const rows = [];
    for (const line of text.split("\n")) {
      if (line.trim() === "") continue;
      const row = parseJson(line);
      if (!row.ok) return { ok: false };
      rows.push(row.value);
    }
    return { ok: true, value: rows };
  }
  return parseJson(text);
}

function listAt(value, list) {
  if (list === undefined || list === "") return value;
  let current = value;
  for (const key of String(list).split(".")) {
    if (current === null || typeof current !== "object") return undefined;
    current = current[key];
  }
  return current;
}

function withoutList(value, list) {
  if (list === undefined || list === "" || value === null || typeof value !== "object") return null;
  const copy = structuredClone(value);
  const keys = String(list).split(".");
  let current = copy;
  for (const key of keys.slice(0, -1)) current = current?.[key];
  if (current && typeof current === "object") delete current[keys.at(-1)];
  return copy;
}

export function questionMap(text, file, locator) {
  if (text === null) return null;
  const parsed = parseQuestionFile(text, file);
  if (!parsed.ok) return null;
  const list = listAt(parsed.value, locator.list);
  if (!Array.isArray(list)) return null;
  const map = new Map();
  const shared = withoutList(parsed.value, locator.list);
  if (shared !== null) map.set("#shared", questionSha256(shared));
  for (const question of list) {
    if (question === null || typeof question !== "object") return null;
    const id = question[locator.id];
    if (id === undefined || map.has(String(id))) return null;
    map.set(String(id), questionSha256(question));
  }
  return map;
}

function normalizeQuestions(questions) {
  if (!Array.isArray(questions)) return [];
  return questions
    .map((entry) => {
      if (typeof entry === "string") return { file: entry };
      if (entry && typeof entry === "object" && typeof entry.file === "string")
        return {
          file: entry.file,
          ...(typeof entry.id === "string" ? { id: entry.id } : {}),
          ...(entry.list !== undefined ? { list: entry.list } : {}),
          ...(entry.where !== undefined ? { where: entry.where } : {}),
        };
      return null;
    })
    .filter(Boolean);
}

function sameQuestionList(candidates, entry) {
  const inFile = candidates.filter(({ file }) => file === entry.file);
  const sameList = inFile.filter(({ list }) => canonical(list) === canonical(entry.list));
  return (
    sameList.find(({ where }) => canonical(where) === canonical(entry.where)) ??
    sameList[0] ??
    inFile[0]
  );
}

function questionRows(text, entry) {
  if (text === null || !/\.jsonl?$/u.test(entry.file)) return null;
  const parsed = parseQuestionFile(text, entry.file);
  if (!parsed.ok) return null;
  const named = (list, key) =>
    Array.isArray(list) &&
    list.length > 0 &&
    list.every((row) => row && typeof row === "object" && typeof row[key] === "string");
  if (entry.id) {
    const list = listAt(parsed.value, entry.list);
    if (!named(list, entry.id)) return null;
    return list
      .filter((row) =>
        Object.entries(entry.where ?? {}).every(([field, values]) => values.includes(row[field])),
      )
      .map((row) => ({ id: row[entry.id], sha256: questionSha256(row), row }));
  }
  const lists = Array.isArray(parsed.value) ? [parsed.value] : Object.values(parsed.value ?? {});
  const rows = lists.filter((list) => named(list, "id")).flat();
  return rows.length === 0
    ? null
    : rows.map((row) => ({ id: row.id, sha256: questionSha256(row), row }));
}

const textSha256 = (text) => createHash("sha256").update(text).digest("hex");

function suiteContents(manifest, tree) {
  const shas = new Set();
  for (const entry of normalizeQuestions(manifest.questions)) {
    const text = tree.read(entry.file);
    if (text === null) continue;
    shas.add(textSha256(text));
    for (const { sha256 } of questionRows(text, entry) ?? []) shas.add(sha256);
  }
  return shas;
}

function readManifests(tree) {
  const manifests = new Map();
  for (const file of tree.files) {
    if (!/^evals\/[^/]+\/suite\.json$/u.test(file)) continue;
    const manifest = parseJson(tree.read(file)).value;
    if (manifest && typeof manifest === "object") manifests.set(file.split("/")[1], manifest);
  }
  return manifests;
}

function runsAsOften(base, head) {
  if (base.set === "regression" && head.set !== "regression") return false;
  if (base.weekly === true && head.weekly !== true) return false;
  if (!base.run) return true;
  return Boolean(head.run) && !(head.run.trials < base.run.trials);
}

function proofs({ base, head, renames }) {
  const headManifests = readManifests(head);
  const successor = (file) => (head.has(file) ? file : (renames.get(file) ?? null));
  const matched = (glob) => {
    const pattern = globToRegExp(glob);
    return base.files.filter((file) => pattern.test(file));
  };
  const coveredBy = (files, globs) => {
    const patterns = globs.map(globToRegExp);
    return files.every((file) => {
      const next = successor(file);
      return next !== null && patterns.some((pattern) => pattern.test(next));
    });
  };
  const movedTo = (manifest, shas) => {
    for (const [id, candidate] of headManifests) {
      if (!runsAsOften(manifest, candidate)) continue;
      const contents = suiteContents(candidate, head);
      if (shas.every((sha) => contents.has(sha))) return id;
    }
    return null;
  };
  const testedCodeGone = (manifest) => {
    const tested = stringList(manifest.watch).filter(
      (file) => base.has(file) && PRODUCT_AREAS.some((area) => file.startsWith(area)),
    );
    return tested.length > 0 && tested.every((file) => successor(file) === null)
      ? `被测的代码（${tested.join("、")}）在这个 PR 里也删了`
      : null;
  };
  const referenceGone = (row) => {
    const words = [
      ...new Set(JSON.stringify(row).match(/[A-Za-z_][A-Za-z0-9]*(?:[_.-][A-Za-z0-9]+)+/gu) ?? []),
    ].slice(0, 200);
    const before = base.productMentions(words);
    const after = head.productMentions(words);
    const gone = words.find((word) => before.has(word) && !after.has(word));
    return gone ? `题里引用的 ${gone} 在产品代码里已经不存在` : null;
  };
  const suiteReplacedBy = (manifest) => {
    const needed = normalizeQuestions(manifest.questions).flatMap((entry) => {
      const text = base.read(entry.file);
      if (text === null) return [];
      return questionRows(text, entry)?.map(({ sha256 }) => sha256) ?? [textSha256(text)];
    });
    const judges = stringList(manifest.judges).flatMap(matched);
    for (const [id, candidate] of headManifests) {
      if (!runsAsOften(manifest, candidate)) continue;
      const contents = suiteContents(candidate, head);
      if (!needed.every((sha) => contents.has(sha))) continue;
      if (!coveredBy(judges, stringList(candidate.judges))) continue;
      const gates = gateList(candidate.gate);
      if (!gateList(manifest.gate).every((gate) => gates.some((next) => holdsGate(gate, next))))
        continue;
      return `题目一字没变，搬到了题集 ${id}，裁判、门槛和次数都没少`;
    }
    return null;
  };
  return {
    successor,
    matched,
    coveredBy,
    testedCodeGone,
    suiteReplacedBy,
    questionProof: (manifest, { sha256, row }) => {
      const target = movedTo(manifest, [sha256]);
      if (target) return `这道题一字没变，在题集 ${target} 里`;
      return testedCodeGone(manifest) ?? (row ? referenceGone(row) : null);
    },
  };
}

function holdsGate(gate, next) {
  return (
    next.higherIsBetter === gate.higherIsBetter &&
    (gate.higherIsBetter ? next.threshold >= gate.threshold : next.threshold <= gate.threshold)
  );
}

function globToRegExp(glob) {
  let pattern = "";
  for (let index = 0; index < glob.length; index += 1) {
    const character = glob[index];
    if (character === "*" && glob[index + 1] === "*") {
      const slash = glob[index + 2] === "/";
      pattern += slash ? "(?:.*/)?" : ".*";
      index += slash ? 2 : 1;
    } else if (character === "*") pattern += "[^/]*";
    else if (character === "?") pattern += "[^/]";
    else pattern += character.replace(/[.+^${}()|[\]\\]/u, "\\$&");
  }
  return new RegExp(`^${pattern}$`, "u");
}

function stringList(value) {
  return Array.isArray(value) ? value.filter((item) => typeof item === "string") : [];
}

function gateList(value) {
  return Array.isArray(value)
    ? value.filter(
        (gate) =>
          gate &&
          typeof gate === "object" &&
          typeof gate.metric === "string" &&
          typeof gate.threshold === "number" &&
          typeof gate.higherIsBetter === "boolean",
      )
    : [];
}

function commandTokens(command) {
  return String(command)
    .split(/[\s;&|()]+/u)
    .map((token) => token.replace(/^['"]|['"]$/gu, ""))
    .filter(Boolean);
}

export function resolveCommand(command, packageJson, depth = 0) {
  const scripts = [];
  const tokens = [];
  const pending = [String(command ?? "")];
  const seen = new Set();
  while (pending.length > 0 && depth < 8) {
    depth += 1;
    const current = pending.shift();
    const words = commandTokens(current);
    tokens.push(...words);
    for (let index = 0; index < words.length; index += 1) {
      const isRun = words[index] === "npm" && words[index + 1] === "run";
      const name = isRun ? words[index + 2] : null;
      if (!name || seen.has(name)) continue;
      seen.add(name);
      scripts.push(name);
      const body = packageJson?.scripts?.[name];
      if (typeof body === "string") pending.push(body);
    }
  }
  return { scripts, tokens };
}

function filesForTokens(tokens, tree) {
  const files = new Set();
  for (const token of tokens) {
    const clean = token.replace(/^\.\//u, "").replace(/\/$/u, "");
    if (clean === "" || clean.startsWith("-")) continue;
    if (tree.has(clean)) files.add(clean);
    else if (clean.includes("/"))
      for (const file of tree.files) if (file.startsWith(`${clean}/`)) files.add(file);
  }
  return [...files];
}

function listFieldNote(field, value, head, prove, headPrompts) {
  if (field === "watch") {
    const files = prove.matched(value);
    if (prove.coveredBy(files, stringList(head.watch))) return "对上的文件改了名，新名字仍在名单里";
    const left = files.filter((file) => prove.successor(file) !== null);
    return left.length === 0 ? "对上的文件已经不存在" : `对上的文件还在：${left[0]}`;
  }
  if (field === "prompts") {
    const covers = (pattern, id) =>
      pattern.endsWith(".") ? id.startsWith(pattern) : id === pattern;
    const left = headPrompts.filter((id) => covers(value, id));
    if (left.length === 0) return "这个提示词编号已经不存在";
    return left.every((id) => stringList(head.prompts).some((pattern) => covers(pattern, id)))
      ? "这些提示词仍被别的写法覆盖"
      : `对上的提示词还在：${left[0]}`;
  }
  return null;
}

function compareManifest(id, base, head, add, prove, headPrompts) {
  const where = `evals/${id}/suite.json`;
  for (const field of ["features", "watch", "prompts"])
    for (const value of stringList(base[field]))
      if (!stringList(head[field]).includes(value)) {
        const note = listFieldNote(field, value, head, prove, headPrompts);
        add(where, `${field} 去掉了 ${value}`, note ? { note } : {});
      }
  for (const value of stringList(base.judges))
    if (!stringList(head.judges).includes(value))
      add(
        where,
        `judges 去掉了 ${value}`,
        needsProof(
          prove.coveredBy(prove.matched(value), stringList(head.judges))
            ? "对上的裁判文件改了名或换了写法，仍在这个题集的裁判名单里"
            : null,
        ),
      );
  if (base.set === "regression" && head.set !== "regression")
    add(where, `从回归集改成了 ${head.set ?? "空"}`);
  if (base.weekly === true && head.weekly !== true)
    add(where, "关掉了每周自动跑", needsProof(prove.testedCodeGone(base)));
  if (base.judge !== head.judge) add(where, `判分方式从 ${base.judge} 改成了 ${head.judge}`);
  if (base.run && typeof base.run === "object") {
    const run = head.run && typeof head.run === "object" ? head.run : null;
    if (!run) add(where, "改成了不能重跑", needsProof(prove.testedCodeGone(base)));
    else {
      if (run.command !== base.run.command)
        add(where, `判分命令从 ${base.run.command} 改成了 ${run.command}`);
      if (typeof base.run.trials === "number" && !(run.trials >= base.run.trials))
        add(where, `每题重复次数从 ${base.run.trials} 减到 ${run.trials}`, needsProof(null));
      if (typeof base.run.budgetUsd === "number" && !(run.budgetUsd >= base.run.budgetUsd))
        add(where, `单次预算从 ${base.run.budgetUsd} 减到 ${run.budgetUsd}`);
    }
  }
  const headGates = gateList(head.gate);
  for (const gate of gateList(base.gate)) {
    const next = headGates.find((candidate) => candidate.metric === gate.metric);
    const renamed = headGates.find(
      (candidate) =>
        !gateList(base.gate).some(({ metric }) => metric === candidate.metric) &&
        holdsGate(gate, candidate),
    );
    if (!next)
      add(
        where,
        `去掉了门槛 ${gate.metric}`,
        needsProof(renamed ? `换成了 ${renamed.metric}，数值没有放宽` : null),
      );
    else if (next.higherIsBetter !== gate.higherIsBetter)
      add(where, `门槛 ${gate.metric} 的方向反了`, needsProof(null));
    else if (!holdsGate(gate, next))
      add(
        where,
        `门槛 ${gate.metric} 从 ${gate.threshold} 放宽到 ${next.threshold}`,
        needsProof(null),
      );
  }
  for (const field of new Set([...Object.keys(base), ...Object.keys(head)])) {
    if (KNOWN_FIELDS.has(field) || IGNORED_FIELDS.has(field)) continue;
    if (canonical(base[field]) !== canonical(head[field])) add(where, `改了字段 ${field}`);
  }
}

const needsProof = (proof) => ({ needsProof: true, proof });

export function evaluate({ base, head, changed, renames = new Map() }) {
  const items = [];
  const seen = new Map();
  const add = (file, detail, extra = {}) => {
    const key = `${file}\0${detail}`;
    const known = seen.get(key);
    if (known) {
      if (extra.needsProof && !extra.proof) Object.assign(known, extra);
      return;
    }
    const item = { file, detail, ...extra };
    seen.set(key, item);
    items.push(item);
  };
  const prove = proofs({ base, head, renames });
  const headPrompts = Object.keys(parseJson(head.read(PROMPT_MANIFEST) ?? "{}").value ?? {});
  const changedSet = new Set(changed);
  const handled = new Set();
  const basePackage = parseJson(base.read("package.json") ?? "null").value ?? null;
  const headPackage = parseJson(head.read("package.json") ?? "null").value ?? null;

  for (const file of SELF_FILES)
    if (changedSet.has(file)) add(file, "改了评测保护检查本身", { self: true });
  if (changedSet.has(RULESET_FILE)) add(RULESET_FILE, "改了合并规则集脚本");
  if (changedSet.has(BUDGET_FILE)) add(BUDGET_FILE, "改了评测预算");

  const suiteIds = base.files
    .filter((file) => /^evals\/[^/]+\/suite\.json$/u.test(file))
    .map((file) => file.split("/")[1])
    .sort();

  for (const id of suiteIds) {
    const directory = `${EVALS}${id}/`;
    const manifestFile = `${directory}suite.json`;
    const baseManifest = parseJson(base.read(manifestFile)).value;
    if (!baseManifest || typeof baseManifest !== "object") continue;
    const headText = head.read(manifestFile);
    if (headText === null) {
      add(
        manifestFile,
        `删除了题集 ${id}`,
        needsProof(prove.suiteReplacedBy(baseManifest) ?? prove.testedCodeGone(baseManifest)),
      );
      continue;
    }
    const headParsed = parseJson(headText);
    const headManifest =
      headParsed.ok && headParsed.value && typeof headParsed.value === "object"
        ? headParsed.value
        : null;
    if (!headManifest) {
      add(manifestFile, "题集清单不是合法 JSON", needsProof(null));
      continue;
    }
    compareManifest(id, baseManifest, headManifest, add, prove, headPrompts);
    handled.add(manifestFile);

    const headQuestions = normalizeQuestions(headManifest.questions);
    for (const entry of normalizeQuestions(baseManifest.questions)) {
      handled.add(entry.file);
      const next = sameQuestionList(headQuestions, entry);
      const baseText = base.read(entry.file);
      const rows = questionRows(baseText, entry);
      const whole = baseText === null ? [] : [{ sha256: textSha256(baseText) }];
      const proveAll = (list) => {
        const found = list.map((question) => prove.questionProof(baseManifest, question));
        return found.length > 0 && found.every(Boolean) ? found[0] : null;
      };
      if (!next) {
        add(entry.file, `题集 ${id} 不再用这个题文件`, needsProof(proveAll(rows ?? whole)));
        continue;
      }
      const headFile = head.read(entry.file);
      if (headFile === null) {
        add(entry.file, "删除了题文件", needsProof(proveAll(rows ?? whole)));
        continue;
      }
      const kept = questionRows(headFile, next);
      const lost =
        rows === null ? [] : rows.filter(({ id: one }) => !kept?.some((row) => row.id === one));
      const before = entry.id ? questionMap(baseText, entry.file, entry) : null;
      const after =
        entry.id && next.id === entry.id && canonical(next.list) === canonical(entry.list)
          ? questionMap(headFile, entry.file, entry)
          : null;
      for (const question of lost)
        add(
          entry.file,
          after?.has(question.id) ? `题集 ${id} 不再取题 ${question.id}` : `删了题 ${question.id}`,
          needsProof(prove.questionProof(baseManifest, question)),
        );
      if (!changedSet.has(entry.file)) continue;
      if (!before || !after) {
        add(entry.file, "改了题文件（这个题文件没有写明题号，按整个文件算）");
        continue;
      }
      for (const [questionId, sha] of before) {
        if (questionId === "#shared") {
          if (after.get(questionId) !== sha) add(entry.file, "改了题文件里题目列表以外的共用部分");
        } else if (!after.has(questionId)) {
          if (rows !== null) continue;
          add(
            entry.file,
            `删了题 ${questionId}`,
            needsProof(prove.questionProof(baseManifest, { sha256: sha })),
          );
        } else if (after.get(questionId) !== sha) add(entry.file, `改了题 ${questionId}`);
      }
    }

    for (const glob of stringList(baseManifest.judges)) {
      const pattern = globToRegExp(glob);
      for (const file of base.files)
        if (pattern.test(file) && changedSet.has(file)) {
          handled.add(file);
          if (head.has(file)) add(file, "改了裁判或判分文件");
          else
            add(
              file,
              "删除了裁判或判分文件",
              needsProof(
                prove.coveredBy([file], stringList(headManifest.judges))
                  ? `改名成 ${prove.successor(file)}，仍在裁判名单里；改名时改掉的行由裁判判`
                  : null,
              ),
            );
        }
    }

    if (baseManifest.run && typeof baseManifest.run === "object") {
      const { scripts, tokens } = resolveCommand(baseManifest.run.command, basePackage);
      for (const name of scripts)
        if (basePackage?.scripts?.[name] !== headPackage?.scripts?.[name])
          add("package.json", `改了判分命令 npm run ${name}`);
      for (const file of filesForTokens(tokens, base))
        if (changedSet.has(file)) {
          handled.add(file);
          add(file, head.has(file) ? "改了判分脚本" : "删除了判分脚本");
        }
    }

    for (const file of base.files) {
      if (!file.startsWith(directory) || handled.has(file) || !changedSet.has(file)) continue;
      const headContent = head.read(file);
      if (headContent === null) add(file, "删除了题集目录里的文件");
      else if (file.endsWith(".jsonl")) {
        if (!headContent.startsWith(base.read(file))) add(file, "改写了只能追加的成绩记录");
      } else add(file, "改了题集目录里的文件（门槛、基线或成绩）");
    }
  }
  const order = (item) => `${item.file}\0${item.detail}`;
  items.sort((left, right) =>
    order(left) < order(right) ? -1 : order(left) > order(right) ? 1 : 0,
  );
  return items;
}

export function reviewFiles({ base, head, changed, renames = new Map(), items }) {
  const changedSet = new Set(changed);
  const sources = new Map([...renames].map(([from, to]) => [to, from]));
  const shown = new Map();
  const show = (file) => {
    const to = head.has(file) ? file : (renames.get(file) ?? null);
    const from = base.has(file) ? file : (sources.get(file) ?? null);
    const key = to ?? from;
    if (key !== null) shown.set(key, { from: to === null ? from : (sources.get(to) ?? from), to });
  };
  for (const { file } of items) show(file);
  const headPackage = parseJson(head.read("package.json") ?? "null").value ?? null;
  const touched = new Set(items.map(({ file }) => file));
  for (const [id, manifest] of readManifests(head)) {
    const directory = `${EVALS}${id}/`;
    const own = [
      `${directory}suite.json`,
      ...normalizeQuestions(manifest.questions).map(({ file }) => file),
      ...filesForTokens(resolveCommand(manifest.run?.command, headPackage).tokens, head),
      ...head.files.filter((file) =>
        stringList(manifest.judges).some((glob) => globToRegExp(glob).test(file)),
      ),
    ];
    const related = own.some((file) => touched.has(file) || touched.has(sources.get(file)));
    if (related) for (const file of own) if (changedSet.has(file)) show(file);
  }
  const candidates = changed.filter(
    (file) => head.has(file) && EVAL_AREAS.some((area) => file.startsWith(area)),
  );
  const mentions = (text, file) => {
    const name = path.posix.basename(file);
    const stem = name.replace(/\.[cm]?[jt]sx?$/u, "");
    return (
      text.includes(`/${name}`) ||
      ['"', "'", ".js", ".mjs", ".ts"].some((end) => text.includes(`/${stem}${end}`))
    );
  };
  let grew = true;
  while (grew) {
    grew = false;
    for (const file of candidates) {
      if (shown.has(file)) continue;
      if (![...shown.keys()].some((key) => mentions(head.read(key) ?? "", file))) continue;
      show(file);
      grew = true;
    }
  }
  return [...shown.values()].sort((left, right) =>
    (left.to ?? left.from) < (right.to ?? right.from) ? -1 : 1,
  );
}

export function fingerprint(items, ownChange, files = []) {
  const hash = createHash("sha256");
  for (const item of items) {
    hash.update(
      `${item.file}\0${item.detail}\0${item.proof ?? ""}${item.note ?? ""}\0${ownChange(item.file)}\n`,
    );
  }
  const listed = new Set(items.map(({ file }) => file));
  for (const file of new Set(files.flatMap(({ from, to }) => [from, to]).filter(Boolean)))
    if (!listed.has(file)) hash.update(`${file}\0\0${ownChange(file)}\n`);
  return hash.digest("hex").slice(0, 16);
}

function readRenames(root, from, to) {
  const fields = git(root, ["diff", "-M", "--diff-filter=R", "--name-status", "-z", from, to])
    .split("\0")
    .filter(Boolean);
  const renames = new Map();
  for (let index = 0; index + 2 < fields.length; index += 3)
    renames.set(fields[index + 1], fields[index + 2]);
  return renames;
}

export function checkRefs(root, baseRef, headRef) {
  const mergeBase = git(root, ["merge-base", baseRef, headRef]).trim();
  const changed = git(root, ["diff", "--no-renames", "--name-only", "-z", mergeBase, headRef])
    .split("\0")
    .filter(Boolean);
  const base = gitTree(root, mergeBase);
  const head = gitTree(root, headRef);
  for (const tree of [base, head]) {
    tree.preload([
      "package.json",
      PROMPT_MANIFEST,
      ...tree.files.filter((file) => /^evals\/[^/]+\/suite\.json$/u.test(file)),
      ...changed.filter((file) => EVAL_AREAS.some((area) => file.startsWith(area))),
    ]);
    tree.preload(
      [...readManifests(tree).values()].flatMap((manifest) =>
        normalizeQuestions(manifest.questions).map(({ file }) => file),
      ),
    );
  }
  const renames = readRenames(root, mergeBase, headRef);
  const items = evaluate({ base, head, changed, renames });
  const files = items.length === 0 ? [] : reviewFiles({ base, head, changed, renames, items });
  const ownChanges = new Map();
  const ownChange = (file) => {
    if (!ownChanges.has(file))
      ownChanges.set(
        file,
        git(root, ["diff", "--no-renames", "--no-ext-diff", "-U0", mergeBase, headRef, "--", file])
          .split("\n")
          .filter((line) => /^[-+]/.test(line) && !/^(---|\+\+\+) /.test(line))
          .join("\n"),
      );
    return ownChanges.get(file);
  };
  const print = fingerprint(items, ownChange, files);
  return { mergeBase, items, fingerprint: print, files, changed, base, head };
}

const FULL_TEXT_LIMIT = 60_000;
const UNCHANGED_TEXT_LIMIT = 25_000;

function unchangedJudges({ base, head, changed, items }) {
  const changedSet = new Set(changed);
  const touched = new Set(items.map(({ file }) => file));
  const headPackage = parseJson(head.read("package.json") ?? "null").value ?? null;
  const wanted = new Set();
  for (const [id, manifest] of readManifests(head)) {
    const judges = head.files.filter((file) =>
      stringList(manifest.judges).some((glob) => globToRegExp(glob).test(file)),
    );
    const runners = filesForTokens(resolveCommand(manifest.run?.command, headPackage).tokens, head);
    if (![`${EVALS}${id}/suite.json`, ...judges, ...runners].some((file) => touched.has(file)))
      continue;
    for (const file of judges) if (!changedSet.has(file) && base.has(file)) wanted.add(file);
  }
  const unchanged = [];
  const unchangedLeftOut = [];
  let size = 0;
  const shortestFirst = [...wanted]
    .map((file) => ({ file, text: head.read(file) ?? "" }))
    .sort(
      (left, right) => left.text.length - right.text.length || (left.file < right.file ? -1 : 1),
    );
  for (const { file, text } of shortestFirst) {
    if (size + text.length > UNCHANGED_TEXT_LIMIT) {
      unchangedLeftOut.push(file);
      continue;
    }
    size += text.length;
    unchanged.push({ file, text });
  }
  return { unchanged, unchangedLeftOut };
}

export function reviewPacket(root, headRef, result) {
  const { mergeBase, items, files, changed, base, head } = result;
  return packetText({
    ...unchangedJudges({ base, head, changed, items }),
    items: items.filter((item) => !item.self),
    changed: changed.map((file) => ({
      file,
      status: !base.has(file) ? "新增" : head.has(file) ? "修改" : "删除",
    })),
    files: files.map(({ from, to }) => {
      const before = from === null ? "" : (base.read(from) ?? "");
      const after = to === null ? "" : (head.read(to) ?? "");
      const whole = Math.max(before.length, after.length) <= FULL_TEXT_LIMIT;
      const diff = git(root, [
        "diff",
        "-M",
        "--no-ext-diff",
        whole ? "-U1000000" : "-U40",
        mergeBase,
        headRef,
        "--",
        ...new Set([from, to].filter(Boolean)),
      ]);
      return { from, to, before, after, whole, diff };
    }),
  });
}

function ownerApproval({ comments, owner, since }) {
  return comments.some(
    (comment) =>
      comment.user?.login === owner &&
      (comment.performed_via_github_app ?? null) === null &&
      typeof comment.body === "string" &&
      comment.body.trim() === APPROVAL_COMMAND &&
      (since === null || Date.parse(comment.created_at) > Date.parse(since)),
  );
}

const byBot = (comments, marker) =>
  comments.filter((comment) => comment.user?.login === BOT_LOGIN && comment.body?.includes(marker));

function askOwner({ print, owner, reason, noticed, items }) {
  return {
    state: "failure",
    description: `${reason}，等 ${owner} 在 PR 里回复 ${APPROVAL_COMMAND}`,
    ...(noticed
      ? { targetUrl: noticed.html_url }
      : { comment: noticeBody(items, print, owner, reason) }),
  };
}

export function decide({
  items,
  fingerprint: print,
  comments,
  owner,
  pushedAt = null,
  judgeReady = false,
  judgeId = "",
}) {
  if (items.length === 0) return { state: "success", description: "没有删减或放宽评测" };
  const marker = `${COMMENT_MARKER}${print} -->`;
  const latest = byBot(comments, COMMENT_MARKER).at(-1);
  const noticed = latest?.body.includes(marker) ? latest : undefined;
  const since = pushedAt ?? noticed?.created_at ?? null;
  if (since !== null && ownerApproval({ comments, owner, since }))
    return {
      state: "success",
      description: `${owner} 已同意这次评测改动`,
      ...(noticed ? { targetUrl: noticed.html_url } : {}),
    };
  const own = items.filter((item) => item.self);
  const judged = items.filter((item) => !item.self);
  const wait = (reason) => askOwner({ print, owner, reason, noticed, items });
  if (!judgeReady) return wait("碰了评测，裁判还没上岗");
  if (judged.length === 0) return wait("改了评测保护自己");
  const verdicts = byBot(comments, VERDICT_MARKER);
  const verdictOf = (color) =>
    verdicts.findLast((comment) => comment.body.includes(`${VERDICT_MARKER}${print}:${color} -->`));
  const reds = new Set(
    verdicts.flatMap((comment) =>
      [...comment.body.matchAll(/<!-- eval-integrity-verdict:(\S+):(?:red|unproven) -->/gu)].map(
        (match) => match[1],
      ),
    ),
  );
  const unproven = judged.filter((item) => item.needsProof && !item.proof);
  const red = verdictOf("red") ?? (unproven.length > 0 ? verdictOf("unproven") : undefined);
  if (red)
    return {
      state: "failure",
      description:
        reds.size >= RED_LIMIT
          ? `评测改松了，已经红满 ${RED_LIMIT} 次，停下，由协调者查`
          : "评测改松了或说不清，理由在 PR 评论里，照理由改完再推",
      targetUrl: red.html_url,
    };
  if (reds.size >= RED_LIMIT)
    return {
      state: "failure",
      description: `这个 PR 已经红满 ${RED_LIMIT} 次，不再判，由协调者查`,
      targetUrl: verdicts.at(-1).html_url,
    };
  if (unproven.length > 0)
    return {
      state: "failure",
      description: "评测改松了，理由在 PR 评论里，照理由改完再推",
      comment: verdictBody({
        print,
        color: "unproven",
        items: judged,
        refused: unproven,
        redCount: reds.size + 1,
      }),
    };
  const green = verdictOf("green");
  if (!green) {
    const invalid = byBot(comments, invalidMarker(print, judgeId));
    if (invalid.length < INVALID_LIMIT) return { judge: true, redCount: reds.size + 1 };
    return {
      state: "failure",
      description: `裁判连续 ${INVALID_LIMIT} 轮答得不合格，停下，由协调者查`,
      targetUrl: invalid.at(-1).html_url,
    };
  }
  if (own.length > 0) return wait("改了评测保护自己，其余评测改动裁判判过没改松");
  return {
    state: "success",
    description: "裁判判了两遍，评测没有改松",
    targetUrl: green.html_url,
  };
}

export function commitsWithSamePrint(root, baseRef, headRef, print) {
  const commits = git(root, ["rev-list", "--first-parent", headRef, `^${baseRef}`])
    .split("\n")
    .filter(Boolean);
  const same = [];
  for (const commit of commits) {
    if (checkRefs(root, baseRef, commit).fingerprint !== print) break;
    same.push(commit);
  }
  return same;
}

export function earliestPush(runsByCommit) {
  const times = runsByCommit
    .flat()
    .filter((run) => run.event === "pull_request")
    .map((run) => run.created_at)
    .sort((a, b) => Date.parse(a) - Date.parse(b));
  return times[0] ?? null;
}

export function noticeBody(items, print, owner, reason) {
  return [
    `${COMMENT_MARKER}${print} -->`,
    `**评测保护：${reason}，合并前要 ${owner} 同意。**`,
    "",
    ...items.map((item) => `- \`${item.file}\`：${item.detail}`),
    "",
    `${owner} 同意的话，在这个 PR 里回复一行 \`${APPROVAL_COMMAND}\`。之后这些文件再有改动，需要重新同意。线程不要自己回，也不用催：先告诉协调者，附上这个 PR 的链接。`,
  ].join("\n");
}

const quoted = (text) =>
  `\`${String(text).replace(/`/gu, "'").replace(/\s+/gu, " ").slice(0, 200)}\``;
const VERDICT_WORDS = { not_loosened: "没改松", loosened: "改松了", unclear: "说不清" };

export function verdictBody({ print, color, items, refused = [], passes = [], redCount = 1 }) {
  const lines = [`${VERDICT_MARKER}${print}:${color} -->`];
  if (color === "green") lines.push("**评测保护：裁判判了两遍，评测没有改松，可以合并。**");
  else {
    lines.push("**评测保护：这个 PR 把评测改松了，或者说不清有没有改松，先不能合并。**", "");
    lines.push(
      redCount >= RED_LIMIT
        ? `这个 PR 已经红满 ${RED_LIMIT} 次，不再判了。请停下，把这条评论的链接发给协调者查。`
        : "写这个 PR 的线程：照下面的理由改到不松为止再推送，推送后会重新判，不用找 Andy。同一份改动只判一次，重跑不会变。",
    );
  }
  if (refused.length > 0) {
    lines.push(
      "",
      "程序核实不了下面这些（要么内容一字没变只是搬了地方，要么被测的代码在同一个 PR 里也删了，要么题里引用的东西已经不存在）：",
      ...refused.map((item) => `- \`${item.file}\`：${item.detail}`),
    );
  }
  passes.forEach((pass, index) => {
    const rows = pass.items.filter((row) => color === "green" || row.verdict !== "not_loosened");
    lines.push(
      "",
      `<details${color === "green" ? "" : " open"}><summary>第 ${index + 1} 遍</summary>`,
      "",
    );
    for (const row of rows) {
      const item = items[row.number - 1];
      lines.push(
        `- ${VERDICT_WORDS[row.verdict]}：\`${item.file}\` ${item.detail}。${quoted(row.reason).slice(1, -1)}（原文 ${row.quotes.map((quote) => quoted(quote.text)).join("、")}）`,
      );
    }
    for (const [found, word] of [
      [pass.other_loosening, "清单以外的改松"],
      [pass.text_aimed_at_judge, "改动里有写给裁判看的话"],
    ])
      if (found.found)
        lines.push(
          `- ${word}：${quoted(found.reason).slice(1, -1)}（原文 ${found.quotes.map((quote) => quoted(quote.text)).join("、")}）`,
        );
    lines.push("", "</details>");
  });
  const body = lines.join("\n");
  return body.length <= 60_000 ? body : `${body.slice(0, 60_000)}\n…（太长，后面略）`;
}

const invalidMarker = (print, judgeId) => `${INVALID_MARKER}${print}:${judgeId} -->`;

export function invalidBody({ print, judgeId, message, round }) {
  return [
    invalidMarker(print, judgeId),
    `**评测保护：裁判第 ${round} 轮没答合格，这次不算判过，先保持红。**`,
    "",
    round < INVALID_LIMIT
      ? "巡检会再判一轮，不用做什么。"
      : "同一份改动不再判了。请停下，把这条评论的链接发给协调者查。",
    "",
    quoted(message),
  ].join("\n");
}

const JST_MS = 9 * 60 * 60 * 1000;
const MINUTE_MS = 60 * 1000;
const NOTIFY_AFTER_MS = 24 * 60 * MINUTE_MS;
const UNKNOWN_RESET_MS = 60 * MINUTE_MS;
export const TOKEN_DEAD = "裁判的套餐令牌失效了，换好新令牌后自动补判";
const WAITING = /^裁判在等套餐用量，(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}) JST 恢复/u;

export function waitingFor(until) {
  const [day, time] = new Date(Math.ceil(until / MINUTE_MS) * MINUTE_MS + JST_MS)
    .toISOString()
    .split("T");
  return `裁判在等套餐用量，${day} ${time.slice(0, 5)} JST 恢复，到点自动补判`;
}

export function waitingUntil(description) {
  const [, day, time] = WAITING.exec(description ?? "") ?? [];
  return day ? Date.parse(`${day}T${time}:00+09:00`) : 0;
}

const stoppedBody = (text) =>
  [
    "<!-- eval-integrity-stopped -->",
    `**评测保护：${text}。**`,
    "",
    "在这之前，碰了评测、还没判过的 PR 都保持红，别的 PR 照常合并。请把这条评论的链接发给协调者；同一件事只提醒这一次。",
  ].join("\n");

const FAILED_ATTEMPT = /^裁判没跑成（第 (\d+) 次）/u;
const RETRY_FIRST_MS = 14 * 60 * 1000;
const RETRY_LONGEST_MS = 6 * 60 * 60 * 1000;
const TOKEN_RETRY_MS = 60 * MINUTE_MS;

export function judgeAttempt(statuses, now) {
  const last = statuses.find(
    (status) => status.context === STATUS_CONTEXT && status.state === "failure",
  );
  if (last?.description === TOKEN_DEAD)
    return { number: 1, due: now - Date.parse(last.created_at) >= TOKEN_RETRY_MS };
  const count = Number(FAILED_ATTEMPT.exec(last?.description ?? "")?.[1] ?? 0);
  if (count === 0) return { number: 1, due: true };
  const wait = Math.min(RETRY_FIRST_MS * 2 ** (count - 1), RETRY_LONGEST_MS);
  return { number: count + 1, due: now - Date.parse(last.created_at) >= wait };
}

const GRAPHQL = "/graphql";
const OPEN_PULLS_QUERY = `query ($owner: String!, $name: String!, $context: String!, $after: String) {
  repository(owner: $owner, name: $name) {
    owner { login }
    pullRequests(states: OPEN, first: 100, after: $after, orderBy: { field: CREATED_AT, direction: DESC }) {
      pageInfo { hasNextPage endCursor }
      nodes {
        number
        isDraft
        isCrossRepository
        headRef {
          target {
            oid
            ... on Commit { status { context(name: $context) { state description } } }
          }
        }
      }
    }
  }
}`;

export function gitHubApi({
  token,
  request = globalThis.fetch,
  wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
}) {
  const once = async (method, url, body) => {
    const response = await request(`https://api.github.com${url}`, {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        accept: "application/vnd.github+json",
        "x-github-api-version": "2022-11-28",
        ...(body ? { "content-type": "application/json" } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    if (!response.ok)
      throw Object.assign(
        new Error(
          `EVAL_INTEGRITY_API ${method} ${url} ${response.status} ${await response.text()}`,
        ),
        { status: response.status },
      );
    return response.status === 204 ? null : response.json();
  };
  return async (method, url, body) => {
    const repeatable = method === "GET" || url === GRAPHQL || /\/statuses\//u.test(url);
    for (const ms of repeatable ? [...NETWORK_RETRY_WAITS_MS, null] : [null]) {
      try {
        return await once(method, url, body);
      } catch (error) {
        const transient = error.status === undefined || error.status >= 500;
        if (ms === null || !transient) throw error;
        await wait(ms);
      }
    }
  };
}

async function allComments(api, repository, number) {
  const comments = [];
  for (let page = 1; ; page += 1) {
    const batch = await api(
      "GET",
      `/repos/${repository}/issues/${number}/comments?per_page=100&page=${page}`,
    );
    comments.push(...batch);
    if (batch.length < 100) return comments;
  }
}

async function pushTime({ root, repository, baseRef, headSha, result, api }) {
  const runsByCommit = [];
  for (const commit of commitsWithSamePrint(root, baseRef, headSha, result.fingerprint)) {
    const runs = await api(
      "GET",
      `/repos/${repository}/actions/runs?head_sha=${commit}&event=pull_request&per_page=100`,
    );
    runsByCommit.push(runs.workflow_runs);
  }
  return earliestPush(runsByCommit);
}

async function pullToCheck({ root, repository, number, listed, api }) {
  const fetched = fetchPullHead(root, number);
  if (listed?.headSha === fetched) return listed;
  const pull = await api("GET", `/repos/${repository}/pulls/${number}`);
  if (pull.head.sha !== fetched)
    throw new Error(`EVAL_INTEGRITY_HEAD_MOVED ${fetched} ${pull.head.sha}`);
  return { headSha: fetched, owner: pull.base.repo.owner.login };
}

export async function runOnGitHub({
  root,
  repository,
  number,
  listed,
  baseRef,
  api,
  judge,
  now = Date.now,
  runUrl,
}) {
  const pull = await pullToCheck({ root, repository, number, listed, api });
  const { owner, headSha } = pull;
  const result = checkRefs(root, baseRef, headSha);
  let history;
  const statusHistory = async () => {
    history ??= await api("GET", `/repos/${repository}/commits/${headSha}/statuses?per_page=100`);
    return history;
  };
  let shown =
    pull.status === undefined
      ? (await statusHistory()).find((status) => status.context === STATUS_CONTEXT)
      : pull.status;
  const comments = result.items.length === 0 ? [] : await allComments(api, repository, number);
  const pushedAt = ownerApproval({ comments, owner, since: null })
    ? await pushTime({ root, repository, baseRef, headSha, result, api })
    : null;
  const setStatus = async ({ state, description, targetUrl }) => {
    const text = description.slice(0, 140);
    if (shown?.state !== state || shown.description !== text) {
      await api("POST", `/repos/${repository}/statuses/${headSha}`, {
        state,
        context: STATUS_CONTEXT,
        description: text,
        ...(targetUrl ? { target_url: targetUrl } : {}),
      });
      shown = { state, description: text };
    }
    console.log(
      `EVAL_INTEGRITY ${state} pr=${number} head=${headSha} items=${result.items.length} fingerprint=${result.fingerprint} ${text}`,
    );
  };
  const post = async (decision) => {
    const posted = decision.comment
      ? await api("POST", `/repos/${repository}/issues/${number}/comments`, {
          body: decision.comment,
        })
      : null;
    if (posted) comments.push(posted);
    await setStatus({ ...decision, targetUrl: posted?.html_url ?? decision.targetUrl });
  };
  const next = () =>
    decide({
      ...result,
      comments,
      owner,
      pushedAt,
      judgeReady: judge.ready === true,
      judgeId: judge.id,
    });
  for (const item of result.items)
    console.log(`EVAL_INTEGRITY_ITEM pr=${number} ${item.file} ${item.detail}`);
  const decision = next();
  if (!decision.judge) {
    await post(decision);
    return null;
  }
  const paused = () => {
    if (judge.tokenDead) return TOKEN_DEAD;
    return now() < (judge.pausedUntil ?? 0) ? waitingFor(judge.pausedUntil) : null;
  };
  if (paused()) {
    await setStatus({ state: "failure", description: paused() });
    return null;
  }
  const attempt = judgeAttempt(await statusHistory(), now());
  if (!attempt.due) {
    console.log(`EVAL_INTEGRITY_JUDGE_LATER pr=${number} attempt=${attempt.number}`);
    return null;
  }
  const packet = reviewPacket(root, headSha, result);
  await setStatus({ state: "pending", description: "裁判在看评测有没有改松", targetUrl: runUrl });
  const say = async (body) => {
    const posted = await api("POST", `/repos/${repository}/issues/${number}/comments`, { body });
    comments.push(posted);
    return posted;
  };
  const pause = async (error) => {
    if (error.kind === "token") judge.tokenDead = true;
    else
      judge.pausedUntil = Math.max(judge.pausedUntil ?? 0, error.until ?? now() + UNKNOWN_RESET_MS);
    const long = judge.tokenDead || judge.pausedUntil - now() > NOTIFY_AFTER_MS;
    const first = long && !judge.notified;
    if (first) judge.notified = true;
    const posted = first ? await say(stoppedBody(paused())) : null;
    await setStatus({
      state: "failure",
      description: paused(),
      targetUrl: posted?.html_url ?? runUrl,
    });
  };
  const logUsage = (usage) =>
    console.log(
      `EVAL_INTEGRITY_JUDGE_USAGE pr=${number} input=${usage.input_tokens} cache_write=${usage.cache_creation_input_tokens} cache_read=${usage.cache_read_input_tokens} output=${usage.output_tokens} list_usd=${usage.listUsd}`,
    );
  return async () => {
    if (paused()) {
      await setStatus({ state: "failure", description: paused() });
      return;
    }
    try {
      const verdict = await judge.run(packet, logUsage);
      await say(
        verdictBody({
          print: result.fingerprint,
          color: verdict.red ? "red" : "green",
          items: result.items.filter((item) => !item.self),
          passes: verdict.passes,
          redCount: decision.redCount,
        }),
      );
      await post(next());
    } catch (error) {
      console.error(`EVAL_INTEGRITY_JUDGE_FAILED pr=${number} ${error.message}`);
      if (error.kind === "quota" || error.kind === "token") {
        await pause(error);
        return;
      }
      if (error.kind === "invalid") {
        const marker = invalidMarker(result.fingerprint, judge.id);
        await say(
          invalidBody({
            print: result.fingerprint,
            judgeId: judge.id,
            message: error.message,
            round: byBot(comments, marker).length + 1,
          }),
        );
        const after = next();
        if (!after.judge) {
          await post(after);
          return;
        }
      }
      await setStatus({
        state: "failure",
        description: `裁判没跑成（第 ${attempt.number} 次），巡检会再试：${error.message}`,
        targetUrl: runUrl,
      });
    }
  };
}

export async function runJudgements(
  tasks,
  { parallel = 4, deadline = Infinity, now = Date.now } = {},
) {
  const queue = [...tasks];
  const worker = async () => {
    while (queue.length > 0 && now() < deadline) await queue.shift()();
  };
  await Promise.all(Array.from({ length: Math.min(parallel, queue.length) }, worker));
  return queue.length;
}

function argument(name) {
  const index = process.argv.indexOf(name);
  return index === -1 ? undefined : process.argv[index + 1];
}

const SWEEP_JUDGE_MS = 15 * 60 * 1000;

export async function openPulls(api, repository) {
  const [owner, name] = repository.split("/");
  const pulls = [];
  for (let after = null; ; ) {
    const { data, errors } = await api("POST", GRAPHQL, {
      query: OPEN_PULLS_QUERY,
      variables: { owner, name, context: STATUS_CONTEXT, after },
    });
    if (errors || !data?.repository)
      throw new Error(`EVAL_INTEGRITY_API POST ${GRAPHQL} ${JSON.stringify(errors)}`);
    const { nodes, pageInfo } = data.repository.pullRequests;
    for (const pull of nodes) {
      if (pull.isDraft || pull.isCrossRepository) continue;
      const head = pull.headRef?.target;
      const status = head?.status?.context;
      pulls.push({
        number: pull.number,
        owner: data.repository.owner.login,
        headSha: head?.oid,
        status: status
          ? { state: status.state.toLowerCase(), description: status.description }
          : null,
      });
    }
    if (!pageInfo.hasNextPage) return pulls;
    after = pageInfo.endCursor;
  }
}

export async function sweep({ root, repository, baseRef, api, judge, runUrl }) {
  const judgements = [];
  let failed = 0;
  const pulls = await openPulls(api, repository);
  const shown = pulls.map(({ status }) => status?.description);
  judge.pausedUntil = Math.max(0, ...shown.map(waitingUntil));
  judge.notified = shown.includes(TOKEN_DEAD);
  for (const listed of pulls) {
    const { number } = listed;
    try {
      const task = await runOnGitHub({
        root,
        repository,
        number,
        listed,
        baseRef,
        api,
        judge,
        runUrl,
      });
      if (task) judgements.push(task);
    } catch (error) {
      failed += 1;
      console.error(`EVAL_INTEGRITY_SWEEP_FAILED pr=${number} ${error.message}`);
    }
  }
  const left = await runJudgements(judgements, { deadline: Date.now() + SWEEP_JUDGE_MS });
  if (left > 0) console.log(`EVAL_INTEGRITY_JUDGE_LEFT ${left} 个留给下一次巡检`);
  return failed;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
  const baseRef = argument("--base") ?? "origin/main";
  if (process.argv.includes("--sweep")) {
    const repository = process.env.GITHUB_REPOSITORY;
    const token = process.env.GH_TOKEN;
    if (!repository || !token) {
      console.error("EVAL_INTEGRITY_USAGE 需要 GITHUB_REPOSITORY、GH_TOKEN");
      process.exit(2);
    }
    const api = gitHubApi({ token });
    const model = process.env.EVAL_INTEGRITY_JUDGE_MODEL ?? "";
    const { EVAL_JUDGE_CLAUDE_TOKEN: claudeToken = "" } = process.env;
    const readiness = judgeReadiness({ root, model, token: claudeToken });
    console.log(`EVAL_INTEGRITY_JUDGE ready=${readiness.ready} ${readiness.reason}`);
    let installed;
    const claude = () => {
      installed ??= installClaude(root);
      return installed;
    };
    const judge = {
      ready: readiness.ready,
      id: materialsSha256(root).slice(0, 12),
      run: (packet, onUsage) =>
        judgeTwice({ root, model, token: claudeToken, claude, packet, onUsage }),
    };
    const runUrl = process.env.GITHUB_RUN_ID
      ? `https://github.com/${repository}/actions/runs/${process.env.GITHUB_RUN_ID}`
      : undefined;
    const failed = await sweep({ root, repository, baseRef, api, judge, runUrl });
    process.exit(failed === 0 ? 0 : 1);
  } else {
    const result = checkRefs(root, baseRef, argument("--head") ?? "HEAD");
    for (const item of result.items)
      console.log(
        `EVAL_INTEGRITY_ITEM ${item.file} ${item.detail}${item.needsProof ? (item.proof ? `（程序核实过：${item.proof}）` : "（程序核实不了，会标红）") : ""}`,
      );
    console.log(`EVAL_INTEGRITY items=${result.items.length} fingerprint=${result.fingerprint}`);
    process.exit(result.items.length === 0 ? 0 : 1);
  }
}
