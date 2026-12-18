import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

export const STATUS_CONTEXT = "eval-integrity";
export const APPROVAL_COMMAND = "/eval-ok";
export const COMMENT_MARKER = "<!-- eval-integrity:";
export const SELF_FILES = [
  "scripts/evals/integrity.mjs",
  "scripts/evals/eval.mjs",
  "scripts/evals/suites.mjs",
  ".github/workflows/eval-integrity.yml",
  "scripts/delivery-mode/github-ruleset.sh",
];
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
  "coverage",
]);
const PRODUCT_ROOTS = ["apps/", "packages/"];
const CODE_FILE = /\.(?:[cm]?[jt]s|[jt]sx)$/u;
const IMPORT_PATTERN =
  /\b(?:import|export)\s+(type\s+)?(?:[^'";]*?\sfrom\s*)?["']([^"']+)["']|\bimport\s*\(\s*["']([^"']+)["']\s*\)|\brequire\s*\(\s*["']([^"']+)["']\s*\)/gu;
const IGNORED_FIELDS = new Set(["schema", "title", "cost", "manual"]);

function git(root, args, { allowFail = false } = {}) {
  const result = spawnSync("git", args, {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
  });
  if (result.status !== 0) {
    if (allowFail) return null;
    throw new Error(`git ${args.join(" ")} failed: ${result.stderr}`);
  }
  return result.stdout;
}

export function gitTree(root, ref) {
  const files = git(root, ["ls-tree", "-r", "-z", "--name-only", ref]).split("\0").filter(Boolean);
  const set = new Set(files);
  return {
    files,
    has: (file) => set.has(file),
    read: (file) => (set.has(file) ? git(root, ["show", `${ref}:${file}`]) : null),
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
        };
      return null;
    })
    .filter(Boolean);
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

const isProduct = (file) => PRODUCT_ROOTS.some((root) => file.startsWith(root));

function importCandidates(importer, specifier) {
  const target = path.posix.normalize(path.posix.join(path.posix.dirname(importer), specifier));
  return [
    target,
    target.replace(/\.js$/u, ".ts"),
    target.replace(/\.mjs$/u, ".mts"),
    target.replace(/\.jsx$/u, ".tsx"),
    ...[".ts", ".mts", ".mjs", ".js", ".json", "/index.ts", "/index.mjs", "/index.js"].map(
      (suffix) => `${target}${suffix}`,
    ),
  ];
}

export function judgingCode(tree, roots) {
  const files = new Map(roots.map((file) => [file, null]));
  const missing = new Map();
  const pending = [...roots];
  while (pending.length > 0) {
    const importer = pending.shift();
    if (!CODE_FILE.test(importer)) continue;
    const text = tree.read(importer) ?? "";
    for (const match of text.matchAll(IMPORT_PATTERN)) {
      if (match[1]) continue;
      const specifier = match[2] ?? match[3] ?? match[4];
      if (!specifier.startsWith(".")) continue;
      const candidates = [...new Set(importCandidates(importer, specifier))];
      const found = candidates.find((candidate) => tree.has(candidate));
      if (!found) {
        for (const candidate of candidates) missing.set(candidate, importer);
        continue;
      }
      if (files.has(found) || isProduct(found)) continue;
      files.set(found, importer);
      pending.push(found);
    }
  }
  return { files, missing };
}

function compareManifest(id, base, head, add) {
  const where = `evals/${id}/suite.json`;
  for (const field of ["features", "watch", "prompts", "judges"])
    for (const value of stringList(base[field]))
      if (!stringList(head[field]).includes(value)) add(where, `${field} 去掉了 ${value}`);
  if (base.set === "regression" && head.set !== "regression")
    add(where, `从回归集改成了 ${head.set ?? "空"}`);
  if (base.weekly === true && head.weekly !== true) add(where, "关掉了每周自动跑");
  if (base.coverage !== undefined && head.coverage !== base.coverage)
    add(where, `成绩核对从 ${base.coverage} 改成了 ${head.coverage ?? "不核对"}`);
  if (base.judge !== head.judge) add(where, `判分方式从 ${base.judge} 改成了 ${head.judge}`);
  if (base.run && typeof base.run === "object") {
    const run = head.run && typeof head.run === "object" ? head.run : null;
    if (!run) add(where, "改成了不能重跑");
    else {
      if (run.command !== base.run.command)
        add(where, `判分命令从 ${base.run.command} 改成了 ${run.command}`);
      if (typeof base.run.trials === "number" && !(run.trials >= base.run.trials))
        add(where, `每题重复次数从 ${base.run.trials} 减到 ${run.trials}`);
      if (typeof base.run.budgetUsd === "number" && !(run.budgetUsd >= base.run.budgetUsd))
        add(where, `单次预算从 ${base.run.budgetUsd} 减到 ${run.budgetUsd}`);
    }
  }
  const headGates = gateList(head.gate);
  for (const gate of gateList(base.gate)) {
    const next = headGates.find((candidate) => candidate.metric === gate.metric);
    if (!next) add(where, `去掉了门槛 ${gate.metric}`);
    else if (next.higherIsBetter !== gate.higherIsBetter)
      add(where, `门槛 ${gate.metric} 的方向反了`);
    else if (
      gate.higherIsBetter ? next.threshold < gate.threshold : next.threshold > gate.threshold
    )
      add(where, `门槛 ${gate.metric} 从 ${gate.threshold} 放宽到 ${next.threshold}`);
  }
  for (const field of new Set([...Object.keys(base), ...Object.keys(head)])) {
    if (KNOWN_FIELDS.has(field) || IGNORED_FIELDS.has(field)) continue;
    if (canonical(base[field]) !== canonical(head[field])) add(where, `改了字段 ${field}`);
  }
}

export function evaluate({ base, head, changed, policy = base }) {
  const items = [];
  const seen = new Set();
  const add = (file, detail) => {
    const key = `${file}\0${detail}`;
    if (seen.has(key)) return;
    seen.add(key);
    items.push({ file, detail });
  };
  const changedSet = new Set(changed);
  const handled = new Set();
  const runners = new Map();
  const declaredChanges = new Set();
  const importedChanges = new Map();
  const basePackage = parseJson(base.read("package.json") ?? "null").value ?? null;
  const headPackage = parseJson(head.read("package.json") ?? "null").value ?? null;

  for (const file of SELF_FILES) if (changedSet.has(file)) add(file, "改了评测保护检查本身");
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
      add(manifestFile, `删除了题集 ${id}`);
      continue;
    }
    const headParsed = parseJson(headText);
    const headManifest =
      headParsed.ok && headParsed.value && typeof headParsed.value === "object"
        ? headParsed.value
        : null;
    if (!headManifest) {
      add(manifestFile, "题集清单不是合法 JSON");
      continue;
    }
    compareManifest(id, baseManifest, headManifest, add);
    handled.add(manifestFile);

    const headQuestions = normalizeQuestions(headManifest.questions);
    for (const entry of normalizeQuestions(baseManifest.questions)) {
      handled.add(entry.file);
      const next = headQuestions.find((candidate) => candidate.file === entry.file);
      if (!next) {
        add(entry.file, `题集 ${id} 不再用这个题文件`);
        continue;
      }
      if (!changedSet.has(entry.file)) continue;
      const headFile = head.read(entry.file);
      if (headFile === null) {
        add(entry.file, "删除了题文件");
        continue;
      }
      const sameLocator =
        entry.id && next.id === entry.id && canonical(next.list) === canonical(entry.list);
      const before = sameLocator ? questionMap(base.read(entry.file), entry.file, entry) : null;
      const after = sameLocator ? questionMap(headFile, entry.file, entry) : null;
      if (!before || !after) {
        add(entry.file, "改了题文件（这个题文件没有写明题号，按整个文件算）");
        continue;
      }
      for (const [questionId, sha] of before) {
        if (questionId === "#shared") {
          if (after.get(questionId) !== sha) add(entry.file, "改了题文件里题目列表以外的共用部分");
        } else if (!after.has(questionId)) add(entry.file, `删了题 ${questionId}`);
        else if (after.get(questionId) !== sha) add(entry.file, `改了题 ${questionId}`);
      }
    }

    const declared = [];
    for (const glob of stringList(baseManifest.judges)) {
      const pattern = globToRegExp(glob);
      for (const file of base.files) if (pattern.test(file)) declared.push(file);
    }
    const judging = judgingCode(base, declared);
    for (const [file, importer] of judging.files)
      if (changedSet.has(file)) {
        handled.add(file);
        if (importer === null) declaredChanges.add(file);
        else if (!importedChanges.has(file)) importedChanges.set(file, importer);
      }
    for (const [file, importer] of judging.missing)
      if (changedSet.has(file)) add(file, `新加了判分代码引用的文件（${importer} 引用它）`);

    if (baseManifest.run && typeof baseManifest.run === "object") {
      const { scripts, tokens } = resolveCommand(baseManifest.run.command, basePackage);
      for (const name of scripts)
        if (basePackage?.scripts?.[name] !== headPackage?.scripts?.[name])
          add("package.json", `改了判分命令 npm run ${name}`);
      for (const file of filesForTokens(tokens, base)) {
        const users = runners.get(file) ?? { checked: [], unchecked: [] };
        const checked =
          parseJson(policy.read(manifestFile) ?? "null").value?.coverage !== undefined;
        users[checked ? "checked" : "unchecked"].push(id);
        runners.set(file, users);
        if (changedSet.has(file)) handled.add(file);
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
  for (const file of declaredChanges)
    add(file, head.has(file) ? "改了裁判或判分文件" : "删除了裁判或判分文件");
  for (const [file, importer] of importedChanges)
    if (!declaredChanges.has(file))
      add(file, `${head.has(file) ? "改了" : "删除了"}判分代码引用的文件（${importer} 引用它）`);
  for (const [file, { unchecked }] of runners)
    if (changedSet.has(file) && unchecked.length > 0)
      add(
        file,
        `${head.has(file) ? "改了" : "删除了"}跑题脚本（题集 ${unchecked.join("、")} 没写 coverage，核对不了成绩，按判分算）`,
      );
  const order = (item) => `${item.file}\0${item.detail}`;
  items.sort((left, right) =>
    order(left) < order(right) ? -1 : order(left) > order(right) ? 1 : 0,
  );
  return items;
}

export function fingerprint(items, ownChange) {
  const hash = createHash("sha256");
  for (const item of items) {
    hash.update(`${item.file}\0${item.detail}\0${ownChange(item.file)}\n`);
  }
  return hash.digest("hex").slice(0, 16);
}

export function checkRefs(root, baseRef, headRef) {
  const mergeBase = git(root, ["merge-base", baseRef, headRef]).trim();
  const changed = git(root, ["diff", "--no-renames", "--name-only", "-z", mergeBase, headRef])
    .split("\0")
    .filter(Boolean);
  const base = gitTree(root, mergeBase);
  const head = gitTree(root, headRef);
  const items = evaluate({ base, head, changed, policy: gitTree(root, baseRef) });
  const print = fingerprint(items, (file) =>
    git(root, ["diff", "--no-renames", "--no-ext-diff", "-U0", mergeBase, headRef, "--", file])
      .split("\n")
      .filter((line) => /^[-+]/.test(line) && !/^(---|\+\+\+) /.test(line))
      .join("\n"),
  );
  return { mergeBase, items, fingerprint: print };
}

export function decide({ items, fingerprint: print, comments, owner, pushedAt = null }) {
  if (items.length === 0)
    return { state: "success", description: "没有删减或放宽评测", postComment: false };
  const marker = `${COMMENT_MARKER}${print} -->`;
  const notices = comments.filter(
    (comment) => comment.user?.login === BOT_LOGIN && comment.body?.includes(COMMENT_MARKER),
  );
  const latest = notices.at(-1);
  const noticed = Boolean(latest?.body.includes(marker));
  const since = pushedAt ?? (noticed ? latest.created_at : null);
  const approved =
    since !== null &&
    comments.some(
      (comment) =>
        comment.user?.login === owner &&
        (comment.performed_via_github_app ?? null) === null &&
        typeof comment.body === "string" &&
        comment.body.trim() === APPROVAL_COMMAND &&
        Date.parse(comment.created_at) > Date.parse(since),
    );
  return {
    state: approved ? "success" : "failure",
    description: approved
      ? `${owner} 已同意这次评测改动`
      : `删减或放宽了评测，等 ${owner} 在 PR 里回复 ${APPROVAL_COMMAND}`,
    postComment: !noticed,
    ...(noticed ? { noticeUrl: latest.html_url } : {}),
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

export function noticeBody(items, print, owner) {
  return [
    `${COMMENT_MARKER}${print} -->`,
    "**评测保护：这个 PR 删减或放宽了评测，合并前要 " + owner + " 同意。**",
    "",
    ...items.map((item) => `- \`${item.file}\`：${item.detail}`),
    "",
    `${owner} 同意的话，在这个 PR 里回复一行 \`${APPROVAL_COMMAND}\`。之后这些文件再有改动，需要重新同意。`,
  ].join("\n");
}

async function api(token, method, url, body) {
  const response = await fetch(`https://api.github.com${url}`, {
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
    throw new Error(
      `EVAL_INTEGRITY_API ${method} ${url} ${response.status} ${await response.text()}`,
    );
  return response.status === 204 ? null : response.json();
}

async function allComments(token, repository, number) {
  const comments = [];
  for (let page = 1; ; page += 1) {
    const batch = await api(
      token,
      "GET",
      `/repos/${repository}/issues/${number}/comments?per_page=100&page=${page}`,
    );
    comments.push(...batch);
    if (batch.length < 100) return comments;
  }
}

async function runOnGitHub({ root, repository, number, baseRef, token }) {
  const pull = await api(token, "GET", `/repos/${repository}/pulls/${number}`);
  const owner = (await api(token, "GET", `/repos/${repository}`)).owner.login;
  const headSha = pull.head.sha;
  git(root, ["fetch", "--no-tags", "origin", `+refs/pull/${number}/head:refs/eval-integrity/head`]);
  const resolvedHead = git(root, ["rev-parse", "refs/eval-integrity/head"]).trim();
  if (resolvedHead !== headSha)
    throw new Error(`EVAL_INTEGRITY_HEAD_MOVED ${resolvedHead} ${headSha}`);
  const result = checkRefs(root, baseRef, headSha);
  const comments = await allComments(token, repository, number);
  let pushedAt = null;
  if (result.items.length > 0) {
    const runsByCommit = [];
    for (const commit of commitsWithSamePrint(root, baseRef, headSha, result.fingerprint)) {
      const runs = await api(
        token,
        "GET",
        `/repos/${repository}/actions/runs?head_sha=${commit}&event=pull_request&per_page=100`,
      );
      runsByCommit.push(runs.workflow_runs);
    }
    pushedAt = earliestPush(runsByCommit);
  }
  const decision = decide({ ...result, comments, owner, pushedAt });
  let targetUrl = decision.noticeUrl;
  if (decision.postComment) {
    const posted = await api(token, "POST", `/repos/${repository}/issues/${number}/comments`, {
      body: noticeBody(result.items, result.fingerprint, owner),
    });
    targetUrl = posted.html_url;
  }
  await api(token, "POST", `/repos/${repository}/statuses/${headSha}`, {
    state: decision.state,
    context: STATUS_CONTEXT,
    description: decision.description.slice(0, 140),
    ...(targetUrl ? { target_url: targetUrl } : {}),
  });
  console.log(
    `EVAL_INTEGRITY ${decision.state} pr=${number} head=${headSha} items=${result.items.length} fingerprint=${result.fingerprint}`,
  );
  for (const item of result.items) console.log(`EVAL_INTEGRITY_ITEM ${item.file} ${item.detail}`);
}

function argument(name) {
  const index = process.argv.indexOf(name);
  return index === -1 ? undefined : process.argv[index + 1];
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
  const baseRef = argument("--base") ?? "origin/main";
  if (process.argv.includes("--github")) {
    const repository = process.env.GITHUB_REPOSITORY;
    const token = process.env.GH_TOKEN;
    const number = argument("--pr");
    if (!repository || !token || (!number && !process.argv.includes("--sweep"))) {
      console.error("EVAL_INTEGRITY_USAGE 需要 GITHUB_REPOSITORY、GH_TOKEN，以及 --pr 或 --sweep");
      process.exit(2);
    }
    if (process.argv.includes("--sweep")) {
      let failed = 0;
      for (let page = 1; ; page += 1) {
        const pulls = await api(
          token,
          "GET",
          `/repos/${repository}/pulls?state=open&per_page=100&page=${page}`,
        );
        for (const pull of pulls) {
          if (pull.draft || pull.head.repo?.full_name !== repository) continue;
          try {
            await runOnGitHub({ root, repository, number: pull.number, baseRef, token });
          } catch (error) {
            failed += 1;
            console.error(`EVAL_INTEGRITY_SWEEP_FAILED pr=${pull.number} ${error.message}`);
          }
        }
        if (pulls.length < 100) break;
      }
      process.exit(failed === 0 ? 0 : 1);
    }
    await runOnGitHub({ root, repository, number, baseRef, token });
  } else {
    const result = checkRefs(root, baseRef, argument("--head") ?? "HEAD");
    for (const item of result.items) console.log(`EVAL_INTEGRITY_ITEM ${item.file} ${item.detail}`);
    console.log(`EVAL_INTEGRITY items=${result.items.length} fingerprint=${result.fingerprint}`);
    process.exit(result.items.length === 0 ? 0 : 1);
  }
}
